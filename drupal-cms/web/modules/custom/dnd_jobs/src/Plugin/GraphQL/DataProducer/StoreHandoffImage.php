<?php

declare(strict_types=1);

namespace Drupal\dnd_jobs\Plugin\GraphQL\DataProducer;

use Drupal\Core\Entity\EntityTypeManagerInterface;
use Drupal\Core\File\FileUrlGeneratorInterface;
use Drupal\Core\Plugin\ContainerFactoryPluginInterface;
use Drupal\Core\Plugin\Context\ContextDefinition;
use Drupal\Core\StringTranslation\TranslatableMarkup;
use Drupal\dnd_content\Service\IllustrationWriter;
use Drupal\dnd_content\Service\PortraitWriter;
use Drupal\dnd_jobs\Service\JobQueue;
use Drupal\file\FileInterface;
use Drupal\graphql\Attribute\DataProducer;
use Drupal\graphql\Plugin\GraphQL\DataProducer\DataProducerPluginBase;
use Drupal\media\MediaInterface;
use Drupal\node\NodeInterface;
use GraphQL\Error\UserError;
use Symfony\Component\DependencyInjection\ContainerInterface;

/**
 * Stores a handed-off PNG in the media library without attaching it.
 *
 * The agent draws the picture. This is the half the local job type does
 * after ComfyUI returns: decode the bytes, store the media, and hand back
 * the ids the review screen already understands. It does not set a portrait
 * or append an illustration.
 */
#[DataProducer(
  id: "store_handoff_image",
  name: new TranslatableMarkup("Store hand-off image"),
  description: new TranslatableMarkup("Stores a handed-off PNG without attaching it."),
  produces: new ContextDefinition(
    data_type: "any",
    label: new TranslatableMarkup("The stored image"),
  ),
  consumes: [
    "id" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("Job id"),
    ),
    "image_base64" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("Base64-encoded PNG"),
    ),
  ],
)]
final class StoreHandoffImage extends DataProducerPluginBase implements ContainerFactoryPluginInterface {

  /**
   * PNG signature. Anything else is refused.
   */
  private const PNG_MAGIC = "\x89PNG\r\n\x1a\n";

  /**
   * Which job type stores with which writer, and on which node bundle.
   */
  private const KINDS = [
    'dnd_portrait' => ['bundle' => 'character', 'key' => 'characterId', 'alt' => 'Portrait of %s'],
    'dnd_story_illustration' => ['bundle' => 'story', 'key' => 'storyId', 'alt' => 'Illustration of %s'],
  ];

  /**
   * Constructs a StoreHandoffImage producer.
   *
   * @param array<string, mixed> $configuration
   *   Plugin configuration.
   * @param string $plugin_id
   *   The plugin id.
   * @param mixed $plugin_definition
   *   The plugin definition.
   * @param \Drupal\dnd_jobs\Service\JobQueue $jobQueue
   *   The job queue.
   * @param \Drupal\Core\Entity\EntityTypeManagerInterface $entityTypeManager
   *   The entity type manager.
   * @param \Drupal\dnd_content\Service\PortraitWriter $portraitWriter
   *   The portrait writer.
   * @param \Drupal\dnd_content\Service\IllustrationWriter $illustrationWriter
   *   The illustration writer.
   * @param \Drupal\Core\File\FileUrlGeneratorInterface $fileUrlGenerator
   *   The file URL generator.
   */
  public function __construct(
    array $configuration,
    $plugin_id,
    $plugin_definition,
    protected JobQueue $jobQueue,
    protected EntityTypeManagerInterface $entityTypeManager,
    protected PortraitWriter $portraitWriter,
    protected IllustrationWriter $illustrationWriter,
    protected FileUrlGeneratorInterface $fileUrlGenerator,
  ) {
    parent::__construct($configuration, $plugin_id, $plugin_definition);
  }

  /**
   * {@inheritdoc}
   *
   * @param \Symfony\Component\DependencyInjection\ContainerInterface $container
   *   The service container.
   * @param array<string, mixed> $configuration
   *   Plugin configuration.
   * @param string $plugin_id
   *   The plugin id.
   * @param mixed $plugin_definition
   *   The plugin definition.
   */
  public static function create(
    ContainerInterface $container,
    array $configuration,
    $plugin_id,
    $plugin_definition,
  ): self {
    return new self(
      $configuration,
      $plugin_id,
      $plugin_definition,
      $container->get('dnd_jobs.job_queue'),
      $container->get('entity_type.manager'),
      $container->get('dnd_content.portrait_writer'),
      $container->get('dnd_content.illustration_writer'),
      $container->get('file_url_generator'),
    );
  }

  /**
   * Store the PNG for a claimed portrait or scene hand-off.
   *
   * @param string $id
   *   The job id.
   * @param string $image_base64
   *   The PNG, base64-encoded.
   *
   * @return array<string, string|null>
   *   The media id, public URL and alt text.
   *
   * @throws \GraphQL\Error\UserError
   *   When the job cannot take an image, or the bytes are not a PNG.
   */
  public function resolve(string $id, string $image_base64): array {
    $job = $this->jobQueue->load(trim($id));
    if ($job === NULL) {
      throw new UserError(sprintf('No job found with id %s.', trim($id)));
    }
    if (($job['runner'] ?? NULL) !== JobQueue::RUNNER_AGENT || ($job['state'] ?? NULL) !== 'processing') {
      throw new UserError(sprintf('Job %s must be a claimed hand-off before an image can be stored.', trim($id)));
    }
    $kind = self::KINDS[$job['type'] ?? ''] ?? NULL;
    if ($kind === NULL) {
      throw new UserError(sprintf('Job %s is not a portrait or a scene.', trim($id)));
    }

    $data = base64_decode($image_base64, TRUE);
    if (!is_string($data) || !str_starts_with($data, self::PNG_MAGIC)) {
      throw new UserError('The hand-off image must be a base64-encoded PNG.');
    }

    $request = json_decode((string) ($job['request'] ?? ''), TRUE);
    $request = is_array($request) ? $request : [];
    $uuid = $request[$kind['key']] ?? NULL;
    if (!is_string($uuid) || trim($uuid) === '') {
      throw new UserError(sprintf('Job %s has no %s.', trim($id), $kind['key']));
    }

    $node = $this->loadNode(trim($uuid), $kind['bundle']);
    $alt = sprintf($kind['alt'], $node->label());
    try {
      $media = $kind['bundle'] === 'character'
        ? $this->portraitWriter->store($node, $data, $alt, (int) $node->getOwnerId())
        : $this->illustrationWriter->store($node, $data, $alt, (int) $node->getOwnerId());
    }
    catch (\RuntimeException $exception) {
      throw new UserError($exception->getMessage(), 0, $exception);
    }

    return [
      'mediaId' => $media->uuid(),
      'imageUrl' => $this->imageUrl($media),
      'alt' => $alt,
    ];
  }

  /**
   * Load a node of the expected bundle by UUID.
   *
   * @param string $uuid
   *   The node UUID.
   * @param string $bundle
   *   The expected content type.
   *
   * @return \Drupal\node\NodeInterface
   *   The node.
   *
   * @throws \GraphQL\Error\UserError
   *   When no node of that bundle matches the UUID.
   */
  private function loadNode(string $uuid, string $bundle): NodeInterface {
    $nodes = $this->entityTypeManager
      ->getStorage('node')
      ->loadByProperties(['uuid' => $uuid, 'type' => $bundle]);
    $node = reset($nodes);
    if (!$node instanceof NodeInterface) {
      throw new UserError(sprintf('No %s node found for id %s.', $bundle, $uuid));
    }

    return $node;
  }

  /**
   * Resolve the public URL of a media entity's image file.
   *
   * @param \Drupal\media\MediaInterface $media
   *   The image media entity.
   *
   * @return string|null
   *   The absolute file URL, or NULL when the file cannot be resolved.
   */
  private function imageUrl(MediaInterface $media): ?string {
    if (!$media->hasField('field_media_image')) {
      return NULL;
    }
    $file = $media->get('field_media_image')->entity;
    if (!$file instanceof FileInterface) {
      return NULL;
    }

    return $this->fileUrlGenerator->generateAbsoluteString($file->getFileUri());
  }

}
