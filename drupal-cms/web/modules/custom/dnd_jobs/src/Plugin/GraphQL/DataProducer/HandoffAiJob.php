<?php

declare(strict_types=1);

namespace Drupal\dnd_jobs\Plugin\GraphQL\DataProducer;

use Drupal\Core\Plugin\ContainerFactoryPluginInterface;
use Drupal\Core\Plugin\Context\ContextDefinition;
use Drupal\Core\StringTranslation\TranslatableMarkup;
use Drupal\dnd_jobs\Service\JobQueue;
use Drupal\graphql\Attribute\DataProducer;
use Drupal\graphql\Plugin\GraphQL\DataProducer\DataProducerPluginBase;
use GraphQL\Error\UserError;
use Symfony\Component\DependencyInjection\ContainerInterface;

/**
 * Claims, completes or fails a job handed off to the agent.
 *
 * The hand-off queue has no processor in Drupal. An agent CLI on the
 * operator's machine (tested with Claude Code) takes the processor's place:
 * it claims the job,
 * does the work, and writes the result back here, where a local job type would
 * have stored it. When the operator asks for changes in review, the same
 * session rewrites the text and revises the job. One producer serves all four
 * mutations; the schema passes which operation it is.
 */
#[DataProducer(
  id: "handoff_ai_job",
  name: new TranslatableMarkup("Hand-off AI Job"),
  description: new TranslatableMarkup("Claims, completes or fails a job handed off to the agent."),
  produces: new ContextDefinition(
    data_type: "any",
    label: new TranslatableMarkup("The hand-off job"),
  ),
  consumes: [
    "operation" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("claim, complete, revise or fail"),
    ),
    "id" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("Job id"),
    ),
    "result" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("JSON-encoded result object, or the revised text"),
      required: FALSE,
    ),
    "message" => new ContextDefinition(
      data_type: "string",
      label: new TranslatableMarkup("Success summary or failure reason"),
      required: FALSE,
    ),
  ],
)]
final class HandoffAiJob extends DataProducerPluginBase implements ContainerFactoryPluginInterface {

  /**
   * The summary shown when the agent completes a job without giving one.
   */
  private const DEFAULT_MESSAGE = 'Completed by the agent.';

  /**
   * The summary shown when the agent revises a job without giving one.
   */
  private const REVISED_MESSAGE = 'Revised by the agent.';

  /**
   * The AI job queue.
   *
   * @var \Drupal\dnd_jobs\Service\JobQueue
   */
  protected JobQueue $jobQueue;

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
    $instance->jobQueue = $container->get('dnd_jobs.job_queue');

    return $instance;
  }

  /**
   * Run the hand-off operation.
   *
   * @param string $operation
   *   One of "claim", "complete", "revise" or "fail".
   * @param string $id
   *   The job id.
   * @param string|null $result
   *   The JSON-encoded result object for "complete", or the rewritten text
   *   for "revise".
   * @param string|null $message
   *   The summary for "complete" and "revise", or the reason for "fail".
   *
   * @return array<string, mixed>
   *   The job record after the operation.
   *
   * @throws \GraphQL\Error\UserError
   *   When the job is not in a state the operation applies to, or the input is
   *   missing or malformed.
   */
  public function resolve(string $operation, string $id, ?string $result = NULL, ?string $message = NULL): array {
    $id = trim($id);
    $message = trim((string) $message);

    $job = match ($operation) {
      'claim' => $this->jobQueue->claimHandoff($id),
      'revise' => $this->jobQueue->reviseHandoff(
        $id,
        $this->requireText($result),
        $message === '' ? self::REVISED_MESSAGE : $message,
      ),
      'complete' => $this->jobQueue->completeHandoff(
        $id,
        $this->decodeResult($result),
        $message === '' ? self::DEFAULT_MESSAGE : $message,
      ),
      'fail' => $this->jobQueue->failHandoff($id, $this->requireReason($message)),
      default => throw new UserError(sprintf('Unknown hand-off operation "%s".', $operation)),
    };

    if ($job === NULL) {
      throw new UserError($this->refusal($operation, $id));
    }

    return $job;
  }

  /**
   * Decode the result the agent sends back.
   *
   * @param string|null $result
   *   The JSON-encoded result.
   *
   * @return array<string, mixed>
   *   The decoded result object.
   *
   * @throws \GraphQL\Error\UserError
   *   When the result is not a non-empty JSON object.
   */
  private function decodeResult(?string $result): array {
    $decoded = json_decode((string) $result, TRUE);
    if (!is_array($decoded) || $decoded === [] || array_is_list($decoded)) {
      throw new UserError('A hand-off result must be a non-empty JSON-encoded object.');
    }

    return $decoded;
  }

  /**
   * Require the rewritten text for a revision.
   *
   * @param string|null $text
   *   The revised text.
   *
   * @return string
   *   The trimmed text.
   *
   * @throws \GraphQL\Error\UserError
   *   When the text is empty.
   */
  private function requireText(?string $text): string {
    $text = trim((string) $text);
    if ($text === '') {
      throw new UserError('A revised hand-off needs the rewritten text.');
    }

    return $text;
  }

  /**
   * Require a reason for a failed hand-off.
   *
   * @param string $reason
   *   The trimmed reason.
   *
   * @return string
   *   The reason.
   *
   * @throws \GraphQL\Error\UserError
   *   When no reason was given.
   */
  private function requireReason(string $reason): string {
    if ($reason === '') {
      throw new UserError('A failed hand-off needs a reason for the activity bar.');
    }

    return $reason;
  }

  /**
   * Explain why an operation matched no job, in terms of what to check.
   *
   * @param string $operation
   *   The operation that was refused.
   * @param string $id
   *   The job id.
   *
   * @return string
   *   The error message.
   */
  private function refusal(string $operation, string $id): string {
    $job = $this->jobQueue->load($id);
    if ($job === NULL) {
      return sprintf('No job found with id %s.', $id);
    }
    if (($job['runner'] ?? NULL) !== JobQueue::RUNNER_AGENT) {
      return sprintf('Job %s is not a hand-off job; it runs on the local queue.', $id);
    }
    if ($operation === 'revise') {
      return sprintf(
        'Job %s is not waiting for review; only a finished hand-off result that has not been saved or discarded can be revised.',
        $id,
      );
    }
    $expected = $operation === 'claim' ? 'queued' : 'processing (claimed)';

    return sprintf(
      'Job %s is %s; it must be %s to %s it.',
      $id,
      (string) ($job['state'] ?? 'unknown'),
      $expected,
      $operation,
    );
  }

}
