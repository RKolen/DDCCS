<?php

declare(strict_types=1);

namespace Drupal\dnd_content\Service;

use Drupal\Core\Entity\EntityTypeManagerInterface;
use Drupal\Core\Session\AccountInterface;
use Drupal\taxonomy\TermInterface;
use GraphQL\Error\UserError;

/**
 * Reads and writes the world a campaign plays in.
 *
 * Lore is looked up in three tiers, most specific first:
 *
 * 1. World notes: the table's own version of a place, faction or topic,
 *    where it departs from published lore. A note is a locations, factions
 *    or lore_tags term with field_lore_context filled in and the campaigns it
 *    applies to in field_world_campaigns.
 * 2. The campaign's lore wiki (field_lore_wiki_url), unless the campaign is
 *    flagged as having no wiki (field_no_lore_wiki).
 * 3. The machine's default wiki (RAG_WIKI_BASE_URL), applied by the caller
 *    when the campaign sets no URL of its own.
 *
 * This service owns tiers 1 and 2. Records are flat arrays, so the GraphQL
 * types read them with a key lookup.
 */
final class CampaignWorld {

  /**
   * The note kinds the console offers, and the vocabulary each is stored in.
   */
  public const NOTE_VOCABULARIES = [
    'location' => 'locations',
    'faction' => 'factions',
    'topic' => 'lore_tags',
  ];

  /**
   * The longest wiki URL the fields hold.
   */
  private const MAX_URL_LENGTH = 512;

  /**
   * Constructs a CampaignWorld service.
   *
   * @param \Drupal\Core\Entity\EntityTypeManagerInterface $entityTypeManager
   *   The entity type manager.
   */
  public function __construct(
    private readonly EntityTypeManagerInterface $entityTypeManager,
  ) {}

  /**
   * Find a campaign by its UUID or its exact name.
   *
   * @param string $campaign
   *   The campaign term UUID or name.
   *
   * @return \Drupal\taxonomy\TermInterface|null
   *   The campaign term, or NULL when none matches.
   */
  public function findCampaign(string $campaign): ?TermInterface {
    $campaign = trim($campaign);
    if ($campaign === '') {
      return NULL;
    }
    $storage = $this->entityTypeManager->getStorage('taxonomy_term');
    foreach (['uuid', 'name'] as $key) {
      $terms = $storage->loadByProperties([$key => $campaign, 'vid' => 'campaign']);
      $term = reset($terms);
      if ($term instanceof TermInterface) {
        return $term;
      }
    }
    return NULL;
  }

  /**
   * Describe a campaign's world: its wiki settings and its notes.
   *
   * @param \Drupal\taxonomy\TermInterface $campaign
   *   The campaign term.
   * @param \Drupal\Core\Session\AccountInterface $account
   *   The account reading it; notes it may not view are left out.
   *
   * @return array<string, mixed>
   *   The world record.
   */
  public function describe(TermInterface $campaign, AccountInterface $account): array {
    return [
      'id' => (string) $campaign->uuid(),
      'name' => (string) $campaign->label(),
      'loreWikiUrl' => $this->stringValue($campaign, 'field_lore_wiki_url'),
      'rulesWikiUrl' => $this->stringValue($campaign, 'field_rules_wiki_url'),
      'noLoreWiki' => (bool) $campaign->get('field_no_lore_wiki')->value,
      'notes' => $this->notesFor($campaign, $account),
    ];
  }

  /**
   * Write a campaign's wiki settings from a partial patch.
   *
   * @param \Drupal\taxonomy\TermInterface $campaign
   *   The campaign term.
   * @param array<string, mixed> $patch
   *   Any of loreWikiUrl, rulesWikiUrl (strings; empty clears) and
   *   noLoreWiki (bool). Other keys are refused.
   *
   * @throws \GraphQL\Error\UserError
   *   When a key is unknown or a URL is not an http(s) address.
   */
  public function saveSettings(TermInterface $campaign, array $patch): void {
    $fields = [
      'loreWikiUrl' => 'field_lore_wiki_url',
      'rulesWikiUrl' => 'field_rules_wiki_url',
    ];
    foreach ($patch as $key => $value) {
      if (isset($fields[$key])) {
        $campaign->set($fields[$key], $this->wikiUrl((string) $value));
      }
      elseif ($key === 'noLoreWiki') {
        $campaign->set('field_no_lore_wiki', (bool) $value);
      }
      else {
        throw new UserError(sprintf('Unknown campaign world setting "%s".', $key));
      }
    }
    $campaign->save();
  }

  /**
   * Create or update a world note.
   *
   * Without an id, a term of that kind with the same name is reused when one
   * exists (a location the stories already reference, say), so a note never
   * duplicates a place.
   *
   * @param string|null $id
   *   The note's term UUID, or NULL for a new note.
   * @param string $kind
   *   One of the NOTE_VOCABULARIES keys.
   * @param string $name
   *   The place, faction or topic, as the wiki would title it.
   * @param string $text
   *   The table's version of it.
   * @param string[] $campaign_ids
   *   UUIDs of the campaigns it applies to.
   *
   * @return \Drupal\taxonomy\TermInterface
   *   The note's term.
   *
   * @throws \GraphQL\Error\UserError
   *   When the kind, name, text or campaigns are invalid.
   */
  public function saveNote(?string $id, string $kind, string $name, string $text, array $campaign_ids): TermInterface {
    $vocabulary = self::NOTE_VOCABULARIES[$kind] ?? NULL;
    if ($vocabulary === NULL) {
      throw new UserError(sprintf('A note is a location, faction or topic, not "%s".', $kind));
    }
    $name = trim($name);
    $text = trim($text);
    if ($name === '' || $text === '') {
      throw new UserError('A world note needs a name and some text.');
    }
    $campaigns = $this->campaignTargets($campaign_ids);

    $id = trim((string) $id);
    $term = $id !== '' ? $this->loadNote($id) : $this->noteByName($vocabulary, $name);
    if ($id !== '' && $term === NULL) {
      throw new UserError('World note not found.');
    }
    if ($term !== NULL && $term->bundle() !== $vocabulary) {
      throw new UserError('A note cannot change its kind; delete it and add it again.');
    }
    if ($term === NULL) {
      $term = $this->entityTypeManager->getStorage('taxonomy_term')->create(['vid' => $vocabulary]);
    }

    $term->setName($name);
    $term->set('field_lore_context', ['value' => $text, 'format' => 'plain_text']);
    $term->set('field_world_campaigns', $campaigns);
    $term->save();
    return $term;
  }

  /**
   * Remove a world note.
   *
   * The term itself stays: a location may be referenced by stories. Only the
   * note text and its campaigns are cleared, which is what makes it a note.
   *
   * @param string $id
   *   The note's term UUID.
   *
   * @return \Drupal\taxonomy\TermInterface|null
   *   The cleared term, or NULL when there is no such note.
   */
  public function clearNote(string $id): ?TermInterface {
    $term = $this->loadNote($id);
    if ($term === NULL) {
      return NULL;
    }
    $term->set('field_lore_context', NULL);
    $term->set('field_world_campaigns', []);
    $term->save();
    return $term;
  }

  /**
   * Load a note term by UUID, from the note vocabularies only.
   *
   * @param string $id
   *   The term UUID.
   *
   * @return \Drupal\taxonomy\TermInterface|null
   *   The term, or NULL when none of the note vocabularies holds it.
   */
  public function loadNote(string $id): ?TermInterface {
    $terms = $this->entityTypeManager->getStorage('taxonomy_term')
      ->loadByProperties(['uuid' => $id, 'vid' => array_values(self::NOTE_VOCABULARIES)]);
    $term = reset($terms);
    return $term instanceof TermInterface ? $term : NULL;
  }

  /**
   * Find an existing term of a note vocabulary by its exact name.
   *
   * @param string $vocabulary
   *   The vocabulary id.
   * @param string $name
   *   The term name.
   *
   * @return \Drupal\taxonomy\TermInterface|null
   *   The term, or NULL when there is none.
   */
  private function noteByName(string $vocabulary, string $name): ?TermInterface {
    $terms = $this->entityTypeManager->getStorage('taxonomy_term')
      ->loadByProperties(['name' => $name, 'vid' => $vocabulary]);
    $term = reset($terms);
    return $term instanceof TermInterface ? $term : NULL;
  }

  /**
   * Describe one note.
   *
   * @param \Drupal\taxonomy\TermInterface $term
   *   The note's term.
   *
   * @return array<string, mixed>
   *   The note record.
   */
  public function describeNote(TermInterface $term): array {
    $campaigns = [];
    foreach ($term->get('field_world_campaigns')->referencedEntities() as $campaign) {
      $campaigns[] = (string) $campaign->uuid();
    }
    return [
      'id' => (string) $term->uuid(),
      'kind' => (string) array_search($term->bundle(), self::NOTE_VOCABULARIES, TRUE),
      'name' => (string) $term->label(),
      'text' => (string) $term->get('field_lore_context')->value,
      'campaignIds' => $campaigns,
    ];
  }

  /**
   * The notes that apply to a campaign, by name.
   *
   * @param \Drupal\taxonomy\TermInterface $campaign
   *   The campaign term.
   * @param \Drupal\Core\Session\AccountInterface $account
   *   The account reading them.
   *
   * @return array<int, array<string, mixed>>
   *   The note records.
   */
  private function notesFor(TermInterface $campaign, AccountInterface $account): array {
    $storage = $this->entityTypeManager->getStorage('taxonomy_term');
    $ids = $storage->getQuery()
      ->accessCheck(TRUE)
      ->condition('vid', array_values(self::NOTE_VOCABULARIES), 'IN')
      ->condition('field_world_campaigns', $campaign->id())
      ->exists('field_lore_context')
      ->sort('name')
      ->execute();
    $notes = [];
    foreach ($storage->loadMultiple($ids) as $term) {
      if ($term->access('view', $account)) {
        $notes[] = $this->describeNote($term);
      }
    }
    return $notes;
  }

  /**
   * Turn campaign UUIDs into reference values.
   *
   * @param string[] $campaign_ids
   *   Campaign term UUIDs.
   *
   * @return array<int, array{target_id: int}>
   *   The field values.
   *
   * @throws \GraphQL\Error\UserError
   *   When none is given or one is not a campaign.
   */
  private function campaignTargets(array $campaign_ids): array {
    $targets = [];
    foreach (array_unique($campaign_ids) as $uuid) {
      $campaign = $this->findCampaign((string) $uuid);
      if ($campaign === NULL) {
        throw new UserError(sprintf('No campaign with id %s.', $uuid));
      }
      $targets[] = ['target_id' => (int) $campaign->id()];
    }
    if ($targets === []) {
      throw new UserError('A world note must belong to at least one campaign.');
    }
    return $targets;
  }

  /**
   * Check a wiki URL, without its trailing slash.
   *
   * @param string $url
   *   The URL; empty clears the setting.
   *
   * @return string|null
   *   The URL, or NULL to clear the field.
   *
   * @throws \GraphQL\Error\UserError
   *   When it is not an http(s) address or is too long.
   */
  private function wikiUrl(string $url): ?string {
    $url = rtrim(trim($url), '/');
    if ($url === '') {
      return NULL;
    }
    $scheme = parse_url($url, PHP_URL_SCHEME);
    if (!in_array($scheme, ['http', 'https'], TRUE) || parse_url($url, PHP_URL_HOST) === NULL) {
      throw new UserError(sprintf('"%s" is not a web address.', $url));
    }
    if (strlen($url) > self::MAX_URL_LENGTH) {
      throw new UserError('A wiki URL may be at most 512 characters.');
    }
    return $url;
  }

  /**
   * Read a single string field.
   *
   * @param \Drupal\taxonomy\TermInterface $term
   *   The term.
   * @param string $field
   *   The field name.
   *
   * @return string
   *   The value, or an empty string.
   */
  private function stringValue(TermInterface $term, string $field): string {
    return (string) ($term->get($field)->value ?? '');
  }

}
