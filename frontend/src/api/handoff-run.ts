import type { GatsbyFunctionRequest, GatsbyFunctionResponse } from 'gatsby';
import {
  canRunAgent, canRunImageAgent, readAgentRun,
  startAgentRevision, startAgentRun, startImageAgentRun,
} from '../utils/agentRun';
import type { ImageRunRole } from '../utils/agentRun';

/**
 * Start, or follow, a hidden agent session on a hand-off job.
 *
 * POST `{ jobId }` -> `{ started: true }` starts one session on the job (the
 * console calls this only after the operator agreed in its popup).
 * POST `{ jobId, notes }` resumes the session that wrote the job's result
 * and asks it for the changes in `notes` ("Ask for changes" in review).
 * GET `?id=<jobId>` -> `{ started, running, exitCode, events, resumable }`
 * reports how it is getting on, rebuilt from the run's files, so it survives
 * a reload. GET with no id -> `{ available }`: whether this machine can run
 * sessions.
 *
 * Only a job id and the operator's notes cross this route, never a command:
 * what runs is fixed by the configured adapter (see utils/agentRun.ts), and
 * the notes only ever reach the session as text to act on.
 */

const JOB_ID = /^\d{1,10}$/;

/** The longest change request the review box accepts. */
const MAX_NOTES = 2000;

export default function handler(req: GatsbyFunctionRequest, res: GatsbyFunctionResponse): void {
  if (req.method === 'GET') {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    if (!id) {
      res.status(200).json({ available: canRunAgent() });
      return;
    }
    if (!JOB_ID.test(id)) {
      res.status(400).json({ error: 'id must be a job id' });
      return;
    }
    res.status(200).json(readAgentRun(id));
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const body = (req.body ?? {}) as { jobId?: unknown; notes?: unknown; imageRole?: unknown };
  const jobId = String(body.jobId ?? '');
  if (!JOB_ID.test(jobId)) {
    res.status(400).json({ error: 'jobId must be a job id' });
    return;
  }
  const imageRole: ImageRunRole | null = body.imageRole === 'events' || body.imageRole === 'picture'
    ? body.imageRole
    : null;
  if (body.imageRole !== undefined && imageRole === null) {
    res.status(400).json({ error: 'imageRole must be events or picture' });
    return;
  }
  const notes = typeof body.notes === 'string' ? body.notes.trim() : null;
  if (body.notes !== undefined && (notes === null || notes === '' || notes.length > MAX_NOTES)) {
    res.status(400).json({ error: `notes must be text of 1 to ${MAX_NOTES} characters` });
    return;
  }
  if (imageRole !== null) {
    if (!canRunImageAgent()) {
      res.status(503).json({
        error: 'Set AGENT_IMAGE_CLI and AGENT_IMAGE_CLI_PATH to start a hidden image session.',
      });
      return;
    }
    try {
      startImageAgentRun(jobId, imageRole);
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    res.status(200).json({ started: true });
    return;
  }
  if (!canRunAgent()) {
    res.status(503).json({ error: 'No agent CLI is configured here (set AGENT_CLI in the root .env).' });
    return;
  }
  try {
    if (notes === null) {
      startAgentRun(jobId);
    } else {
      startAgentRevision(jobId, notes);
    }
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  res.status(200).json({ started: true });
}
