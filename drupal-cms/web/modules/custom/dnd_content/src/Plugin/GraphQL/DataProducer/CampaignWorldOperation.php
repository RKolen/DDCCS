<?php

declare(strict_types=1);

namespace Drupal\dnd_content\Plugin\GraphQL\DataProducer;

use Drupal\Core\Entity\EntityTypeManagerInterface;
use Drupal\Core\Plugin\ContainerFactoryPluginInterface;
use Drupal\Core\Plugin\Context\ContextDefinition;
use Drupal\Core\Session\AccountInterface;
use Drupal\Core\StringTranslation\TranslatableMarkup;
use Drupal\dnd_content\Service\CampaignWorld;
use Drupal\graphql\Attribute\DataProducer;
use Drupal\graphql\GraphQL\Execution\FieldContext;
use Drupal\graphql\Plugin\GraphQL\DataProducer\DataProducerPluginBase;
use Drupal\taxonomy\TermInterface;
use GraphQL\Error\UserError;
use Symfony\Component\DependencyInjection\ContainerInterface;

/**
 * Reads a campaign's world, or writes its wiki settings and world notes.
 *
 * One producer serves the campaignWorld query and the three world mutations;
 * the schema passes which operation it is. See the CampaignWorld service for
 * the three lore tiers this backs.
 */
#[DataProducer(
  id: "campaign_world_operation",
  name: new TranslatableMarkup("Campaign World Operation"),
  description: new TranslatableMarkup("Reads or writes a campaign's wiki settings and world notes."),
  produces: new ContextDefinition(
    data_type: "any",
    label: new TranslatableMarkup("The world, the note, or whether a note was cleared"),
  ),
  consumes: [
    "operation" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("read, settings, save_note or clear_note"),
    ),
    "campaign" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("Campaign term UUID or name"),
      required: FALSE,
    ),
    "payload" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("JSON-encoded settings patch"),
      required: FALSE,
    ),
    "id" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("World note UUID"),
      required: FALSE,
    ),
    "kind" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("location, faction or topic"),
      required: FALSE,
    ),
    "name" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("Note name"),
      required: FALSE,
    ),
    "text" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("Note text"),
      required: FALSE,
    ),
    "campaign_ids" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("Campaign UUIDs the note applies to"),
      multiple: TRUE,
      required: FALSE,
    ),
  ],
)]
final class CampaignWorldOperation extends DataProducerPluginBase implements ContainerFactoryPluginInterface {

  /**
   * The campaign world service.
   *
   * @var \Drupal\dnd_content\Service\CampaignWorld
   */
  protected CampaignWorld $world;

  /**
   * The current user.
   *
   * @var \Drupal\Core\Session\AccountInterface
   */
  protected AccountInterface $currentUser;

  /**
   * The entity type manager.
   *
   * @var \Drupal\Core\Entity\EntityTypeManagerInterface
   */
  protected EntityTypeManagerInterface $entityTypeManager;

  /**
   * {@inheritdoc}
   *
   * @param \Symfony\Component\DependencyInjection\ContainerInterface $container
   *   The service container.
   * @param array<string, mixed> $configuration
   *   Plugin configuration.
   * @param string $plugin_id
   *   The plugin ID.
   * @param mixed $plugin_definition
   *   The plugin definition.
   */
  public static function create(
    ContainerInterface $container,
    array $configuration,
    $plugin_id,
    $plugin_definition,
  ): self {
    $instance = new self($configuration, $plugin_id, $plugin_definition);
    $instance->world = $container->get('dnd_content.campaign_world');
    $instance->currentUser = $container->get('current_user');
    $instance->entityTypeManager = $container->get('entity_type.manager');
    return $instance;
  }

  /**
   * Run the operation.
   *
   * @param string $operation
   *   One of "read", "settings", "save_note" or "clear_note".
   * @param string|null $campaign
   *   The campaign UUID or name, for "read" and "settings".
   * @param string|null $payload
   *   The JSON-encoded settings patch, for "settings".
   * @param string|null $id
   *   The note UUID, for "save_note" (NULL for a new note) and "clear_note".
   * @param string|null $kind
   *   The note kind, for "save_note".
   * @param string|null $name
   *   The note name, for "save_note".
   * @param string|null $text
   *   The note text, for "save_note".
   * @param string[]|null $campaign_ids
   *   The campaigns the note applies to, for "save_note".
   * @param \Drupal\graphql\GraphQL\Execution\FieldContext $context
   *   The GraphQL field execution context.
   *
   * @return array<string, mixed>|bool|null
   *   The world record ("read", "settings"; NULL when "read" finds no
   *   campaign), the note record ("save_note"), or TRUE ("clear_note").
   *
   * @throws \GraphQL\Error\UserError
   *   When the input is invalid or permission is denied.
   */
  public function resolve(
    string $operation,
    ?string $campaign,
    ?string $payload,
    ?string $id,
    ?string $kind,
    ?string $name,
    ?string $text,
    ?array $campaign_ids,
    FieldContext $context,
  ): array|bool|null {
    $context->addCacheableDependency($this->currentUser);
    $context->mergeCacheMaxAge(0);

    return match ($operation) {
      'read' => $this->read((string) $campaign),
      'settings' => $this->settings((string) $campaign, (string) $payload),
      'save_note' => $this->saveNote($id, (string) $kind, (string) $name, (string) $text, $campaign_ids ?? []),
      'clear_note' => $this->clearNote((string) $id),
      default => throw new UserError(sprintf('Unknown campaign world operation "%s".', $operation)),
    };
  }

  /**
   * Read a campaign's world.
   *
   * @param string $campaign
   *   The campaign UUID or name.
   *
   * @return array<string, mixed>|null
   *   The world record, or NULL when there is no such campaign.
   *
   * @throws \GraphQL\Error\UserError
   *   When the user may not view the campaign.
   */
  private function read(string $campaign): ?array {
    $term = $this->world->findCampaign($campaign);
    if ($term === NULL) {
      return NULL;
    }
    if (!$term->access('view', $this->currentUser)) {
      throw new UserError('You do not have permission to view this campaign.');
    }
    return $this->world->describe($term, $this->currentUser);
  }

  /**
   * Write a campaign's wiki settings.
   *
   * @param string $campaign
   *   The campaign UUID or name.
   * @param string $payload
   *   The JSON-encoded patch.
   *
   * @return array<string, mixed>
   *   The updated world record.
   *
   * @throws \GraphQL\Error\UserError
   *   When the campaign is missing, the patch is malformed, or permission is
   *   denied.
   */
  private function settings(string $campaign, string $payload): array {
    $term = $this->editableCampaign($campaign);
    $patch = json_decode($payload, TRUE);
    if (!is_array($patch) || array_is_list($patch)) {
      throw new UserError('The campaign world settings must be a JSON-encoded object.');
    }
    $this->world->saveSettings($term, $patch);
    return $this->world->describe($term, $this->currentUser);
  }

  /**
   * Create or update a world note.
   *
   * @param string|null $id
   *   The note UUID, or NULL for a new note.
   * @param string $kind
   *   The note kind.
   * @param string $name
   *   The note name.
   * @param string $text
   *   The note text.
   * @param string[] $campaign_ids
   *   The campaigns it applies to.
   *
   * @return array<string, mixed>
   *   The note record.
   *
   * @throws \GraphQL\Error\UserError
   *   When the note is invalid or permission is denied.
   */
  private function saveNote(?string $id, string $kind, string $name, string $text, array $campaign_ids): array {
    foreach ($campaign_ids as $campaign_id) {
      $this->editableCampaign($campaign_id);
    }
    $existing = $id !== NULL && trim($id) !== '' ? $this->world->loadNote(trim($id)) : NULL;
    if ($existing !== NULL && !$existing->access('update', $this->currentUser)) {
      throw new UserError('You do not have permission to edit this note.');
    }
    $vocabulary = CampaignWorld::NOTE_VOCABULARIES[$kind] ?? '';
    $handler = $this->entityTypeManager->getAccessControlHandler('taxonomy_term');
    if ($existing === NULL && $vocabulary !== '' && !$handler->createAccess($vocabulary, $this->currentUser)) {
      throw new UserError('You do not have permission to add world notes.');
    }
    return $this->world->describeNote($this->world->saveNote($id, $kind, $name, $text, $campaign_ids));
  }

  /**
   * Clear a world note.
   *
   * @param string $id
   *   The note UUID.
   *
   * @return bool
   *   TRUE once the note is gone.
   *
   * @throws \GraphQL\Error\UserError
   *   When there is no such note or permission is denied.
   */
  private function clearNote(string $id): bool {
    $term = $this->world->loadNote(trim($id));
    if ($term === NULL) {
      throw new UserError('World note not found.');
    }
    if (!$term->access('update', $this->currentUser)) {
      throw new UserError('You do not have permission to edit this note.');
    }
    $this->world->clearNote(trim($id));
    return TRUE;
  }

  /**
   * Load a campaign the current user may edit.
   *
   * @param string $campaign
   *   The campaign UUID or name.
   *
   * @return \Drupal\taxonomy\TermInterface
   *   The campaign term.
   *
   * @throws \GraphQL\Error\UserError
   *   When it does not exist or may not be edited.
   */
  private function editableCampaign(string $campaign): TermInterface {
    $term = $this->world->findCampaign($campaign);
    if ($term === NULL) {
      throw new UserError(sprintf('Campaign "%s" not found.', $campaign));
    }
    if (!$term->access('update', $this->currentUser)) {
      throw new UserError('You do not have permission to update this campaign.');
    }
    return $term;
  }

}
