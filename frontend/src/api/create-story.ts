import type { GatsbyFunctionRequest, GatsbyFunctionResponse } from 'gatsby';

/**
 * Persist a finished story, then queue its session summary.
 *
 * POST `{ campaignId, title, body, storyNumber, sessionDate?, hooks? }` ->
 * Drupal `createStory` -> `{ id, title, path, summaryJobId, summaryWarning }`.
 *
 * The session recap and the campaign's story so far used to be written here,
 * inline, which kept Accept & save waiting minutes on two local-model calls.
 * They are now a `dnd_session_summary` job (run by the host queue through
 * `api/store-session-summary.ts`), so this returns as soon as the story
 * exists and the summary shows up in the activity drawer. Failing to queue it
 * never fails the save: the story is already written.
 */

interface CreateStoryBody {
  campaignId:   string;
  title:        string;
  body:         string;
  storyNumber:  number;
  sessionDate?: string;
  /** Proposed hooks the user kept in review; stored in field_story_hooks. */
  hooks?:       string[];
}

interface StoryResult {
  id:    string;
  title: string;
  path:  string | null;
}

interface GraphQlResponse {
  data?:   { createStory: StoryResult | null };
  errors?: Array<{ message: string }>;
}

interface EnqueueResponse {
  data?:   { enqueueAiJob: { id: string } | null };
  errors?: Array<{ message: string }>;
}

/** The queue job type that summarises a saved session. */
const SUMMARY_JOB_TYPE = 'dnd_session_summary';

const ENQUEUE_MUTATION = `
  mutation EnqueueAiJob($type: String!, $payload: String!, $label: String!) {
    enqueueAiJob(type: $type, payload: $payload, label: $label) { id }
  }
`;

/**
 * Queue the summary job for a saved story.
 *
 * @returns The job id, or an error message when it could not be queued.
 */
async function queueSessionSummary(
  drupalUrl: string,
  token: string,
  body: CreateStoryBody,
): Promise<{ jobId: string } | { error: string }> {
  try {
    const res = await fetch(`${drupalUrl}/graphql`, {
      method:  'POST',
      headers: {
        Authorization:  `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept:         'application/json',
      },
      body: JSON.stringify({
        query:     ENQUEUE_MUTATION,
        variables: {
          type:    SUMMARY_JOB_TYPE,
          label:   `Summary: ${body.title}`,
          payload: JSON.stringify({
            campaignId:  body.campaignId,
            storyNumber: body.storyNumber,
            storyBody:   body.body,
          }),
        },
      }),
    });
    const payload = (await res.json()) as EnqueueResponse;
    if (payload.errors && payload.errors.length > 0) {
      return { error: payload.errors[0].message };
    }
    const id = payload.data?.enqueueAiJob?.id;
    return id ? { jobId: id } : { error: 'The queue returned no job' };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

const CREATE_STORY_MUTATION = `
  mutation CreateStory(
    $campaignId:  ID!
    $title:       String!
    $body:        String!
    $storyNumber: Int!
    $sessionDate: String
    $hooks:       [String!]
  ) {
    createStory(
      campaignId:  $campaignId
      title:       $title
      body:        $body
      storyNumber: $storyNumber
      sessionDate: $sessionDate
      hooks:       $hooks
    ) {
      id
      title
      path
    }
  }
`;

export default async function handler(
  req: GatsbyFunctionRequest,
  res: GatsbyFunctionResponse,
): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const body = req.body as CreateStoryBody;
  if (!body?.campaignId || !body?.title || !body?.body) {
    res.status(400).json({ error: 'campaignId, title, and body are required' });
    return;
  }

  const drupalUrl = (
    process.env.GATSBY_DRUPAL_BASE_URL ??
    process.env.DRUPAL_BASE_URL ??
    ''
  ).replace(/\/$/, '');

  const token = process.env.DRUPAL_GRAPHQL_TOKEN ?? '';

  if (!drupalUrl || !token) {
    res.status(500).json({ error: 'Drupal credentials not configured' });
    return;
  }

  let drupalRes: Response;
  try {
    drupalRes = await fetch(`${drupalUrl}/graphql`, {
      method:  'POST',
      headers: {
        Authorization:  `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept:         'application/json',
      },
      body: JSON.stringify({
        query:     CREATE_STORY_MUTATION,
        variables: {
          campaignId:  body.campaignId,
          title:       body.title,
          body:        body.body,
          storyNumber: body.storyNumber,
          sessionDate: body.sessionDate ?? new Date().toISOString().slice(0, 10),
          hooks:       (body.hooks ?? []).map(h => String(h).trim()).filter(Boolean),
        },
      }),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(502).json({ error: `Failed to reach Drupal: ${message}` });
    return;
  }

  if (!drupalRes.ok) {
    const text = await drupalRes.text();
    res.status(drupalRes.status).json({ error: text });
    return;
  }

  const payload = (await drupalRes.json()) as GraphQlResponse;

  if (payload.errors && payload.errors.length > 0) {
    res.status(400).json({ error: payload.errors[0].message });
    return;
  }

  const story = payload.data?.createStory ?? null;
  if (!story) {
    res.status(500).json({ error: 'Mutation returned no data' });
    return;
  }

  // The recap and overview run on the host queue; never block the save on it.
  const queued = await queueSessionSummary(drupalUrl, token, body);
  res.status(200).json({
    ...story,
    summaryJobId:   'jobId' in queued ? queued.jobId : null,
    summaryWarning: 'error' in queued ? queued.error : null,
  });
}
