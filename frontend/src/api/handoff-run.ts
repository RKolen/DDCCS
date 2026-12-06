import type { GatsbyFunctionRequest, GatsbyFunctionResponse } from 'gatsby';
import { canRunAgent, readAgentRun, startAgentRun } from '../utils/agentRun';

/**
 * Start, or follow, a hidden agent session on a hand-off job.
 *
 * POST `{ jobId }` -> `{ started: true }` starts one session on the job (the
 * console calls this only after the operator agreed in its popup).
 * GET `?id=<jobId>` -> `{ started, running, exitCode, events }` reports how
 * it is getting on, rebuilt from the run's files, so it survives a reload.
 * GET with no id -> `{ available }`: whether this machine can run sessions.
 *
 * Only a job id crosses this route, never a prompt or a command: what runs
 * is fixed by the configured adapter (see utils/agentRun.ts).
 */

const JOB_ID = /^\d{1,10}$/;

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
  const jobId = String((req.body as { jobId?: unknown } | undefined)?.jobId ?? '');
  if (!JOB_ID.test(jobId)) {
    res.status(400).json({ error: 'jobId must be a job id' });
    return;
  }
  if (!canRunAgent()) {
    res.status(503).json({ error: 'No agent CLI is configured here (set AGENT_CLI in the root .env).' });
    return;
  }
  try {
    startAgentRun(jobId);
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  res.status(200).json({ started: true });
}
