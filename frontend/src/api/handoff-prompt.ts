import type { GatsbyFunctionRequest, GatsbyFunctionResponse } from 'gatsby';
import { buildPrompt, targetWords } from '../utils/storyPrompt';
import type { GenerateStoryBody } from '../utils/storyPrompt';

/**
 * The prompt a hand-off job should be worked from.
 *
 * POST `{ type, request }` -> `{ prompt, targetWords, result }`.
 *
 * A job handed off to an agent is worked outside the console, but it must be
 * worked from the same prompt the local runner would have used, or a hand-off
 * story and a local one would drift apart. This returns exactly that prompt,
 * built by the same helper, so there is one source for it.
 *
 * `result` holds the fields the job type's own processor stores alongside the
 * generated text (for a story: campaignId, storyNumber). The hand-off helper
 * adds the text and completes the job with it, so a completed hand-off has the
 * same result shape as a local one.
 *
 * Pure: reads nothing, writes nothing, calls no model.
 */

/** Job type plugin ids this endpoint can build a prompt for. */
const STORY_JOB = 'dnd_story_generation';

/**
 * Local-model control lines that mean nothing to an agent. `/no_think`
 * switches Qwen's reasoning off; sent to an agent it would just be stray text.
 */
const LOCAL_ONLY_LINES = new Set(['/no_think']);

interface HandoffBody {
  /** The job type plugin id. */
  type:    string;
  /** The job's request: its payload as enqueued, from the job's `request` field. */
  request: Record<string, unknown>;
}

interface HandoffPrompt {
  /** The prompt, as the local runner would have sent it. */
  prompt:      string;
  /** The target length in words. */
  targetWords: number;
  /** Result fields the job type stores besides the generated text. */
  result:      Record<string, unknown>;
}

/**
 * Drop the lines that only steer a local model.
 *
 * @param prompt The prompt as built for the local runner.
 * @returns The prompt without local-only control lines.
 */
function forAgent(prompt: string): string {
  return prompt
    .split('\n')
    .filter(line => !LOCAL_ONLY_LINES.has(line.trim()))
    .join('\n')
    .trim();
}

/**
 * Build the hand-off prompt for a story generation job.
 *
 * @param request The job request; the story parameters sit under `story`.
 * @returns The prompt, or an error message when the request is unusable.
 */
function storyPrompt(request: Record<string, unknown>): HandoffPrompt | string {
  const story = request.story;
  if (!story || typeof story !== 'object') {
    return 'The job request has no story parameters.';
  }
  const body = story as GenerateStoryBody;
  if (!body.beats?.trim()) {
    return 'The story request has no beats.';
  }

  return {
    prompt:      forAgent(buildPrompt(body)),
    targetWords: targetWords(body.length ?? ''),
    result:      {
      campaignId:  request.campaignId ?? null,
      storyNumber: request.storyNumber ?? null,
      // Same marker the local story job stores: the result waits for review.
      review:      'pending',
    },
  };
}

export default function handler(
  req: GatsbyFunctionRequest,
  res: GatsbyFunctionResponse,
): void {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const body = req.body as HandoffBody;
  if (!body?.type?.trim() || !body.request || typeof body.request !== 'object') {
    res.status(400).json({ error: 'type and request are required' });
    return;
  }

  const type = body.type.trim();
  if (type !== STORY_JOB) {
    res.status(400).json({ error: `Hand-off is not available for job type "${type}" yet.` });
    return;
  }

  const built = storyPrompt(body.request);
  if (typeof built === 'string') {
    res.status(400).json({ error: built });
    return;
  }

  res.status(200).json(built);
}
