import type { GatsbyFunctionRequest, GatsbyFunctionResponse } from 'gatsby';
import { summariseAndStore } from '../utils/campaignSummary';

/**
 * Summarise a session, store it, and refresh the campaign overview, for the
 * queued summary job.
 *
 * POST `{ campaignId, storyNumber, storyBody }` -> `{ summary, overviewError }`.
 * `api/create-story.ts` queues the `dnd_session_summary` job after saving a
 * story, and the job calls this. The worker has nothing to hand back to a
 * browser mid-flight, so everything is persisted as soon as it exists. A
 * failed overview refresh is reported in `overviewError` but does not fail the
 * call: the recap, the part that must land, is stored.
 */

interface StoreSummaryBody {
  campaignId:  string;
  storyNumber: number;
  storyBody:   string;
}

export default async function handler(
  req: GatsbyFunctionRequest,
  res: GatsbyFunctionResponse,
): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const body = req.body as StoreSummaryBody;
  if (!body?.storyBody?.trim() || !body?.campaignId?.trim()) {
    res.status(400).json({ error: 'campaignId and storyBody are required' });
    return;
  }
  if (typeof body.storyNumber !== 'number') {
    res.status(400).json({ error: 'storyNumber is required' });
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

  try {
    const stored = await summariseAndStore(drupalUrl, token, {
      campaignId:  body.campaignId,
      storyNumber: body.storyNumber,
      storyBody:   body.storyBody,
    });
    res.status(200).json(stored);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(502).json({ error: message });
  }
}
