<?php

declare(strict_types=1);

namespace Drupal\dnd_jobs\Plugin\GraphQL\SchemaExtension;

use Drupal\Core\StringTranslation\TranslatableMarkup;
use Drupal\graphql\Attribute\SchemaExtension;
use Drupal\graphql\GraphQL\ResolverBuilder;
use Drupal\graphql\GraphQL\ResolverRegistryInterface;
use Drupal\graphql\Plugin\GraphQL\SchemaExtension\SdlSchemaExtensionPluginBase;
use GraphQL\Language\Source;

/**
 * Extends the GraphQL Compose schema with the AI job queue surface.
 *
 * The console enqueues work and gets a job id back instantly rather than
 * holding a request open for the minutes a CPU model run takes, polls for the
 * outcome, and then accepts or discards what the job produced. Nothing a job
 * generates reaches the content without that last step.
 *
 * A job runs locally or is handed off to the agent. The hand-off mutations
 * (claim, complete, fail) are how the agent takes the processor's place.
 */
#[SchemaExtension(
  id: "dnd_jobs",
  name: new TranslatableMarkup("D&D AI Jobs"),
  description: new TranslatableMarkup("Enqueue and poll the queued heavy AI jobs."),
  schema: "graphql_compose",
  priority: 0,
)]
class JobsSchemaExtension extends SdlSchemaExtensionPluginBase {

  /**
   * {@inheritdoc}
   *
   * No base SDL file - this extension only adds to the composed schema.
   */
  public function getBaseDefinition(): ?Source {
    return NULL;
  }

  /**
   * {@inheritdoc}
   */
  public function registerResolvers(ResolverRegistryInterface $registry): void {
    $builder = new ResolverBuilder();

    $registry->addFieldResolver(
      'Mutation',
      'enqueueAiJob',
      $builder->produce('enqueue_ai_job')
        ->map('type', $builder->fromArgument('type'))
        ->map('payload', $builder->fromArgument('payload'))
        ->map('label', $builder->fromArgument('label'))
        ->map('runner', $builder->fromArgument('runner')),
    );

    $registry->addFieldResolver(
      'Mutation',
      'resolveAiJob',
      $builder->produce('resolve_ai_job')
        ->map('id', $builder->fromArgument('id'))
        ->map('decision', $builder->fromArgument('decision')),
    );

    $registry->addFieldResolver(
      'Mutation',
      'requeueAiJob',
      $builder->produce('requeue_ai_job')
        ->map('id', $builder->fromArgument('id'))
        ->map('runner', $builder->fromArgument('runner')),
    );

    // The four hand-off mutations share one producer; the operation is fixed
    // per field, "fail" passes its reason through the message slot, and
    // "revise" its text through the result slot.
    $registry->addFieldResolver(
      'Mutation',
      'claimHandoffJob',
      $builder->produce('handoff_ai_job')
        ->map('operation', $builder->fromValue('claim'))
        ->map('id', $builder->fromArgument('id')),
    );

    $registry->addFieldResolver(
      'Mutation',
      'completeHandoffJob',
      $builder->produce('handoff_ai_job')
        ->map('operation', $builder->fromValue('complete'))
        ->map('id', $builder->fromArgument('id'))
        ->map('result', $builder->fromArgument('result'))
        ->map('message', $builder->fromArgument('message')),
    );

    $registry->addFieldResolver(
      'Mutation',
      'reviseHandoffJob',
      $builder->produce('handoff_ai_job')
        ->map('operation', $builder->fromValue('revise'))
        ->map('id', $builder->fromArgument('id'))
        ->map('result', $builder->fromArgument('text'))
        ->map('message', $builder->fromArgument('message')),
    );

    $registry->addFieldResolver(
      'Mutation',
      'storeHandoffImage',
      $builder->produce('store_handoff_image')
        ->map('id', $builder->fromArgument('id'))
        ->map('image_base64', $builder->fromArgument('imageBase64')),
    );

    $registry->addFieldResolver(
      'Mutation',
      'failHandoffJob',
      $builder->produce('handoff_ai_job')
        ->map('operation', $builder->fromValue('fail'))
        ->map('id', $builder->fromArgument('id'))
        ->map('message', $builder->fromArgument('reason')),
    );

    $registry->addFieldResolver(
      'Mutation',
      'clearAiJobs',
      $builder->produce('clear_ai_jobs')
        ->map('states', $builder->fromArgument('states')),
    );

    $registry->addFieldResolver(
      'Query',
      'aiJob',
      $builder->produce('ai_job')
        ->map('id', $builder->fromArgument('id')),
    );

    $registry->addFieldResolver(
      'Query',
      'aiJobs',
      $builder->produce('ai_jobs')
        ->map('states', $builder->fromArgument('states'))
        ->map('limit', $builder->fromArgument('limit')),
    );

    // Job records are plain arrays from the queue service, so every field is a
    // key lookup on the parent. The clear-result counts are the same shape, so
    // they go through the same producer.
    $shapes = [
      'AiJob' => [
        'id', 'type', 'runner', 'state', 'label', 'message', 'request', 'result',
        'subjectId', 'stalled', 'created', 'processed',
      ],
      'AiJobClearResult' => ['cleared', 'kept'],
      'HandoffStoredImage' => ['mediaId', 'imageUrl', 'alt'],
    ];
    foreach ($shapes as $type => $fields) {
      foreach ($fields as $field) {
        $registry->addFieldResolver(
          $type,
          $field,
          $builder->produce('ai_job_field')
            ->map('job', $builder->fromParent())
            ->map('field', $builder->fromValue($field)),
        );
      }
    }
  }

}
