/**
 * CampaignWorldScreen — `stories/world`.
 *
 * The world a campaign plays in. Campaigns play in different worlds, so lore
 * is looked up per campaign, most specific first:
 *
 * 1. World notes — the table's own version of a place, faction or topic, where
 *    it departs from published lore. A note wins over the wiki.
 * 2. The campaign's lore wiki, or none for a homebrew world.
 * 3. The machine default (`RAG_WIKI_BASE_URL`) when the campaign sets none.
 *
 * The rules wiki has the same override without notes. Everything is read and
 * written live through `api/campaign-world`, so a change is used by the next
 * lookup without a rebuild. "Try a lookup" runs the same lookup a hand-off
 * session runs.
 */

import * as React from 'react';
import type { ScreenProps } from '../ScreenRouter';
import { useConsoleData } from '../ConsoleContext';
import { useTopbar } from '../../layout/TopbarContext';

type NoteKind = 'location' | 'faction' | 'topic';

interface WorldNote {
  id:          string;
  kind:        NoteKind;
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

interface WorldDefaults {
  loreWikiUrl:  string;
  rulesWikiUrl: string;
}

interface LookupResult {
  world_note: { name: string; kind: string; text: string } | null;
  wiki:       string;
  title:      string;
  url:        string;
  sections:   Array<{ title: string; content: string }>;
}

const KIND_LABELS: Record<NoteKind, string> = {
  location: 'Place',
  faction:  'Faction',
  topic:    'Topic',
};

/** Call the campaign-world function; throws with its error message. */
async function callWorld<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch('/api/campaign-world', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/* ── Wikis ─────────────────────────────────────────────────── */

interface WikiFormProps {
  world:    CampaignWorld;
  defaults: WorldDefaults;
  onSaved:  (world: CampaignWorld) => void;
}

function WikiForm({ world, defaults, onSaved }: WikiFormProps): React.ReactElement {
  const [lore, setLore] = React.useState(world.loreWikiUrl);
  const [rules, setRules] = React.useState(world.rulesWikiUrl);
  const [noWiki, setNoWiki] = React.useState(world.noLoreWiki);
  const [status, setStatus] = React.useState<{ text: string; problem: boolean } | null>(null);
  const [saving, setSaving] = React.useState(false);

  const dirty = lore !== world.loreWikiUrl || rules !== world.rulesWikiUrl || noWiki !== world.noLoreWiki;

  const save = (): void => {
    setSaving(true);
    setStatus(null);
    callWorld<{ world: CampaignWorld }>({
      action: 'settings',
      campaign: world.id,
      settings: { loreWikiUrl: lore, rulesWikiUrl: rules, noLoreWiki: noWiki },
    })
      .then(({ world: saved }) => {
        onSaved(saved);
        setLore(saved.loreWikiUrl);
        setRules(saved.rulesWikiUrl);
        setStatus({ text: 'Saved.', problem: false });
      })
      .catch((err: unknown) => { setStatus({ text: errorText(err), problem: true }); })
      .finally(() => { setSaving(false); });
  };

  return (
    <section className="world-section">
      <h3>Wikis</h3>
      <div className="config-form">
        <div className="form-grid">
          <label className="form-row">
            <span>Lore wiki</span>
            <input
              type="text"
              value={lore}
              disabled={noWiki}
              onChange={(e) => { setLore(e.target.value); }}
              placeholder={defaults.loreWikiUrl ? `Default: ${defaults.loreWikiUrl}` : 'e.g. https://<world>.fandom.com/wiki'}
            />
            <small>The /wiki address of this world&apos;s wiki. Empty uses the default.</small>
          </label>
          <label className="form-row toggle-row">
            <span>No wiki</span>
            <input type="checkbox" checked={noWiki} onChange={(e) => { setNoWiki(e.target.checked); }} />
            <small>A homebrew world: only the world notes below are used, never a wiki.</small>
          </label>
          <label className="form-row">
            <span>Rules wiki</span>
            <input
              type="text"
              value={rules}
              onChange={(e) => { setRules(e.target.value); }}
              placeholder={defaults.rulesWikiUrl ? `Default: ${defaults.rulesWikiUrl}` : 'Default rules wiki'}
            />
            <small>Only for a campaign on other rules. Empty uses the default.</small>
          </label>
        </div>
        <div className="world-actions">
          <button type="button" className="primary-btn" disabled={!dirty || saving} onClick={save}>
            {saving ? 'Saving...' : 'Save wikis'}
          </button>
          {status && <span className={status.problem ? 'world-status problem' : 'world-status'}>{status.text}</span>}
        </div>
      </div>
    </section>
  );
}

/* ── World notes ───────────────────────────────────────────── */

interface NoteDraft {
  id:          string;
  kind:        NoteKind;
  name:        string;
  text:        string;
  campaignIds: string[];
}

interface NoteEditorProps {
  draft:     NoteDraft;
  campaigns: Array<{ id: string; name: string }>;
  onChange:  (draft: NoteDraft) => void;
  onSave:    () => void;
  onCancel:  () => void;
  saving:    boolean;
}

function NoteEditor({ draft, campaigns, onChange, onSave, onCancel, saving }: NoteEditorProps): React.ReactElement {
  const toggleCampaign = (id: string, on: boolean): void => {
    const ids = on ? [...draft.campaignIds, id] : draft.campaignIds.filter(c => c !== id);
    onChange({ ...draft, campaignIds: ids });
  };
  const ready = draft.name.trim() !== '' && draft.text.trim() !== '' && draft.campaignIds.length > 0;
  return (
    <div className="world-note-editor config-form">
      <div className="form-grid">
        <label className="form-row">
          <span>Kind</span>
          <select
            value={draft.kind}
            disabled={draft.id !== ''}
            onChange={(e) => { onChange({ ...draft, kind: e.target.value as NoteKind }); }}
          >
            {(Object.keys(KIND_LABELS) as NoteKind[]).map(kind => (
              <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>
            ))}
          </select>
        </label>
        <label className="form-row">
          <span>Name</span>
          <input
            type="text"
            value={draft.name}
            onChange={(e) => { onChange({ ...draft, name: e.target.value }); }}
            placeholder="As the wiki titles it"
          />
        </label>
        <label className="form-row">
          <span>In your world</span>
          <textarea
            rows={5}
            value={draft.text}
            onChange={(e) => { onChange({ ...draft, text: e.target.value }); }}
            placeholder="How it differs from the published lore. This wins over the wiki."
          />
        </label>
        <div className="form-row">
          <span>Applies to</span>
          <div className="world-note-campaigns">
            {campaigns.map(c => (
              <label key={c.id}>
                <input
                  type="checkbox"
                  checked={draft.campaignIds.includes(c.id)}
                  onChange={(e) => { toggleCampaign(c.id, e.target.checked); }}
                />
                {c.name}
              </label>
            ))}
          </div>
        </div>
      </div>
      <div className="world-actions">
        <button type="button" className="primary-btn" disabled={!ready || saving} onClick={onSave}>
          {saving ? 'Saving...' : 'Save note'}
        </button>
        <button type="button" className="ghost-btn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

interface NotesProps {
  world:     CampaignWorld;
  campaigns: Array<{ id: string; name: string }>;
  onChanged: () => void;
}

function WorldNotes({ world, campaigns, onChanged }: NotesProps): React.ReactElement {
  const [draft, setDraft] = React.useState<NoteDraft | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const startNew = (): void => {
    setError(null);
    setDraft({ id: '', kind: 'location', name: '', text: '', campaignIds: [world.id] });
  };

  const save = (): void => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    callWorld<{ note: WorldNote }>({ action: 'save-note', note: draft })
      .then(() => { setDraft(null); onChanged(); })
      .catch((err: unknown) => { setError(errorText(err)); })
      .finally(() => { setSaving(false); });
  };

  const remove = (note: WorldNote): void => {
    if (!window.confirm(`Remove the note on ${note.name}? The wiki's version is used again.`)) return;
    setError(null);
    callWorld<{ cleared: boolean }>({ action: 'clear-note', id: note.id })
      .then(() => { onChanged(); })
      .catch((err: unknown) => { setError(errorText(err)); });
  };

  return (
    <section className="world-section">
      <div className="world-section-head">
        <h3>World notes</h3>
        {!draft && <button type="button" className="ghost-btn" onClick={startNew}>Add note</button>}
      </div>
      <p className="world-hint">
        Your table&apos;s own version of a place, faction or topic, where it departs from the
        published lore. Story writing reads a note before the wiki, and the note wins.
      </p>
      {error && <p className="world-status problem">{error}</p>}
      {draft && (
        <NoteEditor
          draft={draft}
          campaigns={campaigns}
          onChange={setDraft}
          onSave={save}
          onCancel={() => { setDraft(null); }}
          saving={saving}
        />
      )}
      {world.notes.length === 0 && !draft ? (
        <p className="world-hint"><em>No notes yet: everything comes from the wiki as published.</em></p>
      ) : (
        <ul className="world-notes">
          {world.notes.map(note => (
            <li key={note.id} className="world-note">
              <div className="world-note-head">
                <span className="world-note-kind">{KIND_LABELS[note.kind] ?? note.kind}</span>
                <strong>{note.name}</strong>
                {note.campaignIds.length > 1 && (
                  <span className="world-note-shared">shared with {note.campaignIds.length - 1} other campaign(s)</span>
                )}
                <span className="world-note-actions">
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => { setError(null); setDraft({ ...note }); }}
                  >
                    Edit
                  </button>
                  <button type="button" className="ghost-btn" onClick={() => { remove(note); }}>Remove</button>
                </span>
              </div>
              <p>{note.text}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ── Try a lookup ──────────────────────────────────────────── */

function LoreProbe({ world }: { world: CampaignWorld }): React.ReactElement {
  const [page, setPage] = React.useState('');
  const [result, setResult] = React.useState<LookupResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const run = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!page.trim()) return;
    setBusy(true);
    setError(null);
    setResult(null);
    callWorld<LookupResult>({ action: 'lookup', campaign: world.id, page: page.trim() })
      .then(setResult)
      .catch((err: unknown) => { setError(errorText(err)); })
      .finally(() => { setBusy(false); });
  };

  return (
    <section className="world-section">
      <h3>Try a lookup</h3>
      <p className="world-hint">What a story written for {world.name} would learn about a place.</p>
      <form className="world-probe" onSubmit={run}>
        <input
          type="text"
          value={page}
          onChange={(e) => { setPage(e.target.value); }}
          placeholder="A place, faction or topic"
        />
        <button type="submit" className="ghost-btn" disabled={busy || !page.trim()}>
          {busy ? 'Looking...' : 'Look up'}
        </button>
      </form>
      {error && <p className="world-status problem">{error}</p>}
      {result && (
        <div className="world-probe-result">
          {result.world_note && (
            <div className="world-probe-note">
              <span className="reader-eyebrow">Your world note (wins)</span>
              <p>{result.world_note.text}</p>
            </div>
          )}
          {result.url ? (
            <div>
              <span className="reader-eyebrow">
                Wiki: <a href={result.url} target="_blank" rel="noreferrer">{result.title}</a>
              </span>
              {result.sections.map(section => (
                <p key={section.title}>{section.content}</p>
              ))}
            </div>
          ) : (
            <p className="world-hint"><em>The wiki has no page for it; only the note is used.</em></p>
          )}
        </div>
      )}
    </section>
  );
}

/* ── Screen ────────────────────────────────────────────────── */

export function CampaignWorldScreen({ ctx }: ScreenProps): React.ReactElement {
  const data = useConsoleData();
  const { campaigns, onSwitchCampaign } = useTopbar();
  const campaignName = (ctx.activeCampaignName as string | null | undefined) ?? data.campaigns[0]?.name ?? null;
  const campaign = data.campaigns.find(c => c.name === campaignName) ?? null;
  const campaignId = campaign?.id ?? null;

  const [world, setWorld] = React.useState<CampaignWorld | null>(null);
  const [defaults, setDefaults] = React.useState<WorldDefaults>({ loreWikiUrl: '', rulesWikiUrl: '' });
  const [error, setError] = React.useState<string | null>(null);
  const [reloads, setReloads] = React.useState(0);

  React.useEffect(() => {
    if (!campaignId) return undefined;
    let cancelled = false;
    setError(null);
    callWorld<{ world: CampaignWorld; defaults: WorldDefaults }>({ action: 'read', campaign: campaignId })
      .then((res) => {
        if (cancelled) return;
        setWorld(res.world);
        setDefaults(res.defaults);
      })
      .catch((err: unknown) => { if (!cancelled) setError(errorText(err)); });
    return () => { cancelled = true; };
  }, [campaignId, reloads]);

  const allCampaigns = data.campaigns.map(c => ({ id: c.id, name: c.name }));

  return (
    <div className="screen-world">
      <header className="series-head">
        <div>
          <span className="reader-eyebrow">Campaign world</span>
          <h2>{campaignName ?? 'No campaign selected'}</h2>
        </div>
        <div className="series-head-actions">
          <select
            className="ghost-btn"
            value={campaignName ?? ''}
            onChange={(e) => { onSwitchCampaign(e.target.value); }}
            aria-label="Switch campaign"
            disabled={campaigns.length < 2}
          >
            {campaigns.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
          </select>
        </div>
      </header>

      {!campaign && <p className="world-hint">Pick a campaign to set up its world.</p>}
      {error && <p className="world-status problem">{error}</p>}
      {campaign && !world && !error && <p className="world-hint">Loading...</p>}
      {world && world.id === campaignId && (
        <>
          <WikiForm key={`wikis-${world.id}`} world={world} defaults={defaults} onSaved={setWorld} />
          <WorldNotes world={world} campaigns={allCampaigns} onChanged={() => { setReloads(n => n + 1); }} />
          <LoreProbe key={`probe-${world.id}`} world={world} />
        </>
      )}
    </div>
  );
}
