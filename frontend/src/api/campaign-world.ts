import type { GatsbyFunctionRequest, GatsbyFunctionResponse } from 'gatsby';
import { drupalCredentials, runDrupalMutation } from '../utils/drupalMutation';
import { sidecarBaseUrl, sidecarHeaders } from '../utils/sidecar';

/**
 * A campaign's world: the wikis it reads and the table's own world notes.
 *
 * POST `{ action: 'read', campaign }` -> `{ world, defaults }`
 * POST `{ action: 'settings', campaign, settings: { loreWikiUrl?, rulesWikiUrl?, noLoreWiki? } }` -> `{ world }`
 * POST `{ action: 'save-note', note: { id?, kind, name, text, campaignIds } }` -> `{ note }`
 * POST `{ action: 'clear-note', id }` -> `{ cleared: true }`
 * POST `{ action: 'lookup', campaign, page }` -> what the world says about a page
 *
 * `campaign` is the campaign term's UUID or exact name. Lore is looked up in
 * three tiers: the world notes, then the campaign's lore wiki, then the
 * machine default (`RAG_WIKI_BASE_URL`, returned as `defaults` so the screen
 * can show what an empty field falls back to). Reads and writes go to Drupal;
 * `lookup` asks the sidecar's `/lore/lookup`, the same lookup a hand-off
 * session runs.
 */

interface WorldNote {
  id:          string;
  kind:        string;
  name:        string;
  text:        string;
  campaignIds: string[];
}

interface CampaignWorld {
  id:           string;
  name:         string;
  loreWikiUrl:  string;
  rulesWikiUrl: string;
  noLoreWiki:   boolean;
  notes:        WorldNote[];
}

interface WorldBody {
  action:    'read' | 'settings' | 'save-note' | 'clear-note' | 'lookup';
  campaign?: string;
  settings?: Record<string, unknown>;
  note?:     Partial<WorldNote>;
  id?:       string;
  page?:     string;
}

const WORLD_FIELDS = 'id name loreWikiUrl rulesWikiUrl noLoreWiki notes { id kind name text campaignIds }';
const NOTE_FIELDS = 'id kind name text campaignIds';

const READ = `query($campaign: String!) { campaignWorld(campaign: $campaign) { ${WORLD_FIELDS} } }`;
const SETTINGS = `mutation($campaign: String!, $payload: String!) {
  updateCampaignWorld(campaign: $campaign, payload: $payload) { ${WORLD_FIELDS} }
}`;
const SAVE_NOTE = `mutation($id: String, $kind: String!, $name: String!, $text: String!, $campaignIds: [String!]!) {
  saveWorldNote(id: $id, kind: $kind, name: $name, text: $text, campaignIds: $campaignIds) { ${NOTE_FIELDS} }
}`;
const CLEAR_NOTE = 'mutation($id: String!) { clearWorldNote(id: $id) }';

/** The settings a patch may carry; anything else is dropped before Drupal. */
const SETTING_KEYS = ['loreWikiUrl', 'rulesWikiUrl', 'noLoreWiki'];

/** Ask the sidecar what the campaign's world says about a page. */
async function lookup(res: GatsbyFunctionResponse, campaign: string, page: string): Promise<void> {
  const base = sidecarBaseUrl();
  if (!base) {
    res.status(503).json({ error: 'The sidecar is not configured (SIDECAR_HOST / SIDECAR_PORT).' });
    return;
  }
  try {
    const answer = await fetch(`${base}/lore/lookup`, {
      method: 'POST', headers: sidecarHeaders(), body: JSON.stringify({ campaign, page }),
    });
    const data = (await answer.json()) as Record<string, unknown>;
    if (!answer.ok) {
      res.status(answer.status).json({ error: String(data.detail ?? 'The lookup failed') });
      return;
    }
    res.status(200).json(data);
  } catch (err) {
    res.status(502).json({ error: `The sidecar is not reachable: ${err instanceof Error ? err.message : String(err)}` });
  }
}

export default async function handler(
  req: GatsbyFunctionRequest,
  res: GatsbyFunctionResponse,
): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const body = (req.body ?? {}) as WorldBody;
  const campaign = body.campaign?.trim() ?? '';

  if (body.action === 'lookup') {
    const page = body.page?.trim() ?? '';
    if (!campaign || !page) {
      res.status(400).json({ error: 'campaign and page are required' });
      return;
    }
    await lookup(res, campaign, page);
    return;
  }

  const creds = drupalCredentials();
  if (!creds) {
    res.status(500).json({ error: 'Drupal credentials not configured' });
    return;
  }

  try {
    switch (body.action) {
      case 'read': {
        if (!campaign) {
          res.status(400).json({ error: 'campaign is required' });
          return;
        }
        const data = await runDrupalMutation<{ campaignWorld: CampaignWorld | null }>(creds, READ, { campaign });
        if (!data.campaignWorld) {
          res.status(404).json({ error: `No campaign named "${campaign}"` });
          return;
        }
        res.status(200).json({
          world: data.campaignWorld,
          defaults: {
            loreWikiUrl:  process.env.RAG_WIKI_BASE_URL ?? '',
            rulesWikiUrl: process.env.RAG_RULES_BASE_URL ?? '',
          },
        });
        return;
      }
      case 'settings': {
        const patch = Object.fromEntries(
          Object.entries(body.settings ?? {}).filter(([key]) => SETTING_KEYS.includes(key)),
        );
        if (!campaign || Object.keys(patch).length === 0) {
          res.status(400).json({ error: 'campaign and at least one setting are required' });
          return;
        }
        const data = await runDrupalMutation<{ updateCampaignWorld: CampaignWorld }>(
          creds, SETTINGS, { campaign, payload: JSON.stringify(patch) },
        );
        res.status(200).json({ world: data.updateCampaignWorld });
        return;
      }
      case 'save-note': {
        const note = body.note ?? {};
        const data = await runDrupalMutation<{ saveWorldNote: WorldNote }>(creds, SAVE_NOTE, {
          id:          note.id?.trim() || null,
          kind:        note.kind ?? '',
          name:        note.name ?? '',
          text:        note.text ?? '',
          campaignIds: (note.campaignIds ?? []).filter(id => typeof id === 'string' && id.trim()),
        });
        res.status(200).json({ note: data.saveWorldNote });
        return;
      }
      case 'clear-note': {
        if (!body.id?.trim()) {
          res.status(400).json({ error: 'id is required' });
          return;
        }
        await runDrupalMutation<{ clearWorldNote: boolean }>(creds, CLEAR_NOTE, { id: body.id.trim() });
        res.status(200).json({ cleared: true });
        return;
      }
      default:
        res.status(400).json({ error: 'action must be read, settings, save-note, clear-note or lookup' });
    }
  } catch (err) {
    // Drupal's UserErrors ("... is not a web address.") are worth showing as-is.
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
}
