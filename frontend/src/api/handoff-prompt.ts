import { spawnSync } from 'child_process';
import path from 'path';
import type { GatsbyFunctionRequest, GatsbyFunctionResponse } from 'gatsby';
import {
  ILLUSTRATION_JOB, PORTRAIT_JOB, portraitBrief, sceneBrief,
  type ImageReference,
} from '../utils/imageBrief';
import { drupalCredentials, runDrupalMutation } from '../utils/drupalMutation';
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
 * Story and image prompts are built from the request alone. Finding events
 * reads the story body from Drupal, because that text is not on the job.
 */

/** Job type plugin ids this endpoint can build a prompt for. */
const STORY_JOB = 'dnd_story_generation';
const EVENTS_JOB = 'dnd_story_events';

/** How many moments an agent is asked for. A skim, not the local chunk pass. */
const MAX_EVENTS = 6;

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
  /** The target length in words. Zero for an image, which has no word target. */
  targetWords: number;
  /** Result fields the job type stores besides the generated text or image. */
  result:      Record<string, unknown>;
  /** Portraits the agent may pass to its image tool. Empty for a story. */
  references:  ImageReference[];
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
    references:  [],
  };
}

/** The story body, read when a hand-off job is finding events. */
const STORY_QUERY = `
  query StoryBody($id: ID!) {
    node(id: $id) {
      ... on NodeStory { title body { processed } }
    }
  }
`;

/**
 * Plain prose from a Drupal story body.
 *
 * @param body Processed HTML or text.
 * @returns The text with tags and extra space removed.
 */
function storyToText(body: string): string {
  return body
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

interface EventsStoryNode {
  title?: string;
  body?: { processed?: string } | null;
}

/**
 * Build the hand-off prompt for finding moments worth a picture.
 *
 * The local extractor chunks the story because a small model cannot hold it.
 * An agent reads the whole text and returns the same event shape.
 *
 * @param request The job payload. It carries `storyId`, not the body.
 * @returns The prompt, or an error message when the story cannot be read.
 */
async function eventsPrompt(request: Record<string, unknown>): Promise<HandoffPrompt | string> {
  const storyId = typeof request.storyId === 'string' ? request.storyId.trim() : '';
  if (storyId === '') return 'The job request has no storyId.';
  const creds = drupalCredentials();
  if (creds == null) return 'Drupal credentials are not configured.';

  let title = '';
  let prose = '';
  try {
    const data = await runDrupalMutation<{ node: EventsStoryNode | null }>(
      creds, STORY_QUERY, { id: storyId },
    );
    if (data.node == null) return 'Story not found.';
    title = data.node.title?.trim() || 'the story';
    prose = storyToText(data.node.body?.processed ?? '');
  } catch (err) {
    return err instanceof Error ? err.message : 'The story could not be read.';
  }
  if (prose === '') return 'This story has no text to illustrate.';

  const prompt = [
    'Skim this story once and name the obvious moments worth a picture.',
    'Arrivals, confrontations, discoveries, fights, bargains. Skip travel',
    'and recap. Do not look up lore. Do not explore the repository.',
    'Do not draw a picture. One pass, then stop.',
    '',
    `Story: ${title}`,
    '',
    prose,
    '',
    `Write JSON only. At most ${MAX_EVENTS} events. None is correct.`,
    'Each excerpt is one or two sentences copied from the story,',
    'not a paraphrase.',
    'If the story has established the hour by that moment, set time to one of',
    'dawn, morning, afternoon, dusk, evening, night. The hour may be earlier',
    'than the sentences you copy. Omit time when the story never says.',
    '{"events":[{"title":"<short title>",'
      + '"one_line":"<one sentence>",'
      + '"excerpt":"<one or two copied sentences>",'
      + '"time":"<hour or omit>"}]}',
  ].join('\n');

  return {
    prompt,
    targetWords: 0,
    result: { review: 'pending', storyId, title, events: [] },
    references: [],
  };
}

const ANCESTRY_QUERY = `
  query CharacterAncestry($id: ID!) {
    node(id: $id) {
      ... on NodeCharacter {
        species { ... on TermSpecies { name } }
        lineage { ... on TermLineage { name } }
      }
    }
  }
`;

interface AncestryNode {
  species?: { name?: string | null } | null;
  lineage?: { name?: string | null } | null;
}

/**
 * Write the live species and lineage onto one payload row.
 *
 * The job copies those fields when it is queued. A console that has not
 * reloaded still has the old species, and that word is what the picture
 * follows. The character record wins.
 *
 * @param row A person or a portrait profile.
 * @param node The character as Drupal reports it now.
 */
function applyAncestry(row: Record<string, unknown>, node: AncestryNode): void {
  const species = node.species?.name?.trim() ?? '';
  if (species !== '') row.species = species;
  row.lineage = node.lineage?.name?.trim() ?? '';
}

/**
 * Replace species and lineage on the job with the character records.
 *
 * @param request The job payload.
 * @returns The same payload, with ancestry taken from Drupal where it could be read.
 */
async function withLiveAncestry(
  request: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const creds = drupalCredentials();
  if (creds === null) return request;
  const next: Record<string, unknown> = { ...request };

  const people = Array.isArray(request.people) ? request.people : null;
  if (people !== null) {
    next.people = await Promise.all(people.map(async person => {
      if (!person || typeof person !== 'object') return person;
      const row = { ...(person as Record<string, unknown>) };
      const id = typeof row.character_id === 'string' ? row.character_id.trim() : '';
      if (id === '') return row;
      try {
        const data = await runDrupalMutation<{ node: AncestryNode | null }>(
          creds, ANCESTRY_QUERY, { id },
        );
        if (data.node) applyAncestry(row, data.node);
      } catch {
        // A missed read keeps the copy queued with the job.
      }
      return row;
    }));
  }

  const characterId = typeof request.characterId === 'string' ? request.characterId.trim() : '';
  if (characterId !== '' && request.profile && typeof request.profile === 'object') {
    try {
      const data = await runDrupalMutation<{ node: AncestryNode | null }>(
        creds, ANCESTRY_QUERY, { id: characterId },
      );
      if (data.node) {
        const profile = { ...(request.profile as Record<string, unknown>) };
        applyAncestry(profile, data.node);
        next.profile = profile;
      }
    } catch {
      // A missed read keeps the profile queued with the job.
    }
  }
  return next;
}

/**
 * Name the skin colour in each listed portrait.
 *
 * The colour is sampled from the picture. A missed sample leaves the row
 * without a skin line, rather than inventing one.
 *
 * @param urls Portrait URLs, already de-duplicated.
 * @returns Colour name by URL. Empty when the sampler cannot run.
 */
function coloursByUrl(urls: string[]): Record<string, { skin: string; hair: string }> {
  if (urls.length === 0) return {};
  const root = path.resolve(process.cwd(), '..');
  const python = path.join(
    root,
    process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python',
  );
  const result = spawnSync(python, ['-m', 'src.handoff.skin_color', ...urls], {
    cwd: root,
    encoding: 'utf8',
    timeout: 90000,
    windowsHide: true,
  });
  const raw = result.stdout ?? '';
  const line = raw.split('\n').filter(part => part.trim().startsWith('{')).pop() ?? '';
  if (result.status !== 0 || line === '') return {};
  try {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    const colours: Record<string, { skin: string; hair: string }> = {};
    for (const [url, phrase] of Object.entries(parsed)) {
      if (!phrase || typeof phrase !== 'object') continue;
      const row = phrase as Record<string, unknown>;
      const skin = typeof row.skin === 'string' ? row.skin.trim() : '';
      const hair = typeof row.hair === 'string' ? row.hair.trim() : '';
      if (skin !== '' || hair !== '') colours[url] = { skin, hair };
    }
    return colours;
  } catch {
    return {};
  }
}

/**
 * Write sampled skin and hair onto each person who has a portrait.
 *
 * @param request The job payload, ancestry already applied.
 * @returns The same payload, with `skin` and `hair` set where a portrait could be read.
 */
function withPortraitSkin(request: Record<string, unknown>): Record<string, unknown> {
  const people = Array.isArray(request.people) ? request.people : [];
  const urls: string[] = [];
  for (const person of people) {
    if (!person || typeof person !== 'object') continue;
    const url = (person as Record<string, unknown>).portrait_url;
    if (typeof url === 'string' && url.startsWith('http') && !urls.includes(url)) urls.push(url);
  }
  const reference = typeof request.referenceImageUrl === 'string' ? request.referenceImageUrl : '';
  if (reference.startsWith('http') && !urls.includes(reference)) urls.push(reference);
  const colours = coloursByUrl(urls);
  if (Object.keys(colours).length === 0) return request;
  const next: Record<string, unknown> = { ...request };
  if (Array.isArray(request.people)) {
    next.people = people.map(person => {
      if (!person || typeof person !== 'object') return person;
      const row = { ...(person as Record<string, unknown>) };
      const url = typeof row.portrait_url === 'string' ? row.portrait_url : '';
      const sampled = colours[url];
      if (sampled?.skin) row.skin = sampled.skin;
      if (sampled?.hair) row.hair = sampled.hair;
      return row;
    });
  }
  const sampled = colours[reference];
  if (sampled && request.profile && typeof request.profile === 'object') {
    const profile = { ...(request.profile as Record<string, unknown>) };
    if (sampled.skin) profile.skin = sampled.skin;
    if (sampled.hair) profile.hair = sampled.hair;
    next.profile = profile;
  }
  return next;
}

/**
 * Build the hand-off brief for a portrait or a scene.
 *
 * Species and lineage are read from Drupal first, so a species copied onto
 * the job when it was queued cannot outlive a correction on the character.
 * Skin and hair are sampled from each portrait, so the claim prompt names them.
 *
 * @param request The job payload.
 * @param kind Which image job this is.
 * @returns The brief, or an error message when the request is unusable.
 */
async function imagePrompt(
  request: Record<string, unknown>,
  kind: typeof PORTRAIT_JOB | typeof ILLUSTRATION_JOB,
): Promise<HandoffPrompt | string> {
  const current = withPortraitSkin(await withLiveAncestry(request));
  const built = kind === PORTRAIT_JOB ? portraitBrief(current) : sceneBrief(current);
  if (typeof built === 'string') return built;
  return {
    prompt: built.prompt,
    targetWords: 0,
    result: built.result,
    references: built.references,
  };
}

export default async function handler(
  req: GatsbyFunctionRequest,
  res: GatsbyFunctionResponse,
): Promise<void> {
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
  let built: HandoffPrompt | string;
  if (type === STORY_JOB) {
    built = storyPrompt(body.request);
  } else if (type === PORTRAIT_JOB) {
    built = await imagePrompt(body.request, PORTRAIT_JOB);
  } else if (type === ILLUSTRATION_JOB) {
    built = await imagePrompt(body.request, ILLUSTRATION_JOB);
  } else if (type === EVENTS_JOB) {
    built = await eventsPrompt(body.request);
  } else {
    built = `Hand-off is not available for job type "${type}" yet.`;
  }
  if (typeof built === 'string') {
    res.status(400).json({ error: built });
    return;
  }

  res.status(200).json(built);
}
