import type { GatsbyFunctionRequest, GatsbyFunctionResponse } from 'gatsby';
import { sidecarBaseUrl, sidecarHeaders } from '../utils/sidecar';

/**
 * "Import from FGU": list a campaign's FGU sessions, or fetch one beat sheet.
 *
 * POST `{ action: 'sessions', campaign }` -> `{ sessions: [{ date, fights, scenes, events }] }`
 * POST `{ action: 'beat-sheet', campaign, date, fight?, party? }` -> `{ beatSheet }`
 *
 * Forwards to the Python sidecar (`/fgu/sessions`, `/fgu/beat-sheet`), which
 * reads the chat log of the FGU campaign folder named like the console
 * campaign under FGU_CAMPAIGNS_DIR. The beat sheet never includes DM whispers.
 * Errors come back as `{ error }` with the sidecar's reason, e.g. a campaign
 * with no FGU folder of that name.
 */

interface ImportBody {
  action:    'sessions' | 'beat-sheet';
  campaign:  string;
  date?:     string;
  fight?:    number | null;
  party?:    string[];
}

/** POST to a sidecar route and pass its answer or its error back. */
async function forward(
  res: GatsbyFunctionResponse,
  path: string,
  payload: Record<string, unknown>,
  pick: (data: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  const base = sidecarBaseUrl();
  if (!base) {
    res.status(503).json({ error: 'The sidecar is not configured (SIDECAR_HOST / SIDECAR_PORT).' });
    return;
  }
  let sidecarRes: Response;
  try {
    sidecarRes = await fetch(`${base}${path}`, {
      method: 'POST', headers: sidecarHeaders(), body: JSON.stringify(payload),
    });
  } catch (err) {
    res.status(502).json({ error: `The sidecar is not reachable: ${err instanceof Error ? err.message : String(err)}` });
    return;
  }
  let data: Record<string, unknown>;
  try {
    data = (await sidecarRes.json()) as Record<string, unknown>;
  } catch {
    res.status(502).json({ error: `The sidecar answered ${sidecarRes.status} with no JSON.` });
    return;
  }
  if (!sidecarRes.ok) {
    res.status(sidecarRes.status).json({ error: String(data.detail ?? data.error ?? 'FGU import failed') });
    return;
  }
  res.status(200).json(pick(data));
}

export default async function handler(
  req: GatsbyFunctionRequest,
  res: GatsbyFunctionResponse,
): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const body = req.body as ImportBody;
  const campaign = body?.campaign?.trim();
  if (!campaign) {
    res.status(400).json({ error: 'campaign is required' });
    return;
  }
  if (body.action === 'sessions') {
    await forward(res, '/fgu/sessions', { campaign }, data => ({ sessions: data.sessions ?? [] }));
    return;
  }
  if (body.action === 'beat-sheet') {
    if (!body.date?.trim()) {
      res.status(400).json({ error: 'date is required' });
      return;
    }
    await forward(res, '/fgu/beat-sheet', {
      campaign,
      date:  body.date.trim(),
      fight: typeof body.fight === 'number' ? body.fight : null,
      party: (body.party ?? []).filter(name => typeof name === 'string' && name.trim()),
    }, data => ({ beatSheet: data.beat_sheet ?? '' }));
    return;
  }
  res.status(400).json({ error: 'action must be "sessions" or "beat-sheet"' });
}
