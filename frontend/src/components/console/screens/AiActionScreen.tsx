/**
 * AiActionScreen — covers 11 of the 13 work-series sub-items.
 *
 * Two layout variants (stored in ctx.aiLayout):
 *   'workbench' (default) — form left, streaming result right, both visible.
 *   'forge'               — 3-phase stepper: Setup → Stream → Artifact.
 *
 * Port of:
 *   _canonical_source/screens-series-helpers.jsx  (AiFormControl, AiStreamBody)
 *   _canonical_source/screens-series-data.jsx     (ACTION_PRESETS, useAiRun)
 *   _canonical_source/screens-series-forge.jsx    (AiActionForge)
 *   _canonical_source/screens-series-workbench.jsx (AiActionWorkbench)
 */

import * as React from 'react';
import type { ScreenProps } from '../ScreenRouter';
import { Icon, AiTag, SlowTag, Spinner } from '../atoms';
import { useConsoleData } from '../ConsoleContext';
import type { ConsoleData } from '../ConsoleContext';
import {
  enqueueJob, fetchJob, jobResult, resolveJob, useJobPolling, JOB_TYPES,
} from '../../../utils/aiJobs';
import { storyAwaitsReview } from '../../layout/ActivityContext';
import type { AiJob, JobState } from '../../../utils/aiJobs';
import {
  AGENT_NAME, HANDOFF_CAN_OPEN, HANDOFF_CAN_RUN, fetchHandoffRun, handoffCommand, openHandoff,
  readRunner, startHandoffRun, useHandoffRunProgress, useRunner,
} from '../../../utils/handoff';
import type { HandoffRunEvent } from '../../../utils/handoff';
import { npcsNamedIn } from '../../../utils/npcMentions';
import { splitStoryHooks } from '../../../utils/storyHooks';
import { refreshAndReload } from '../../../utils/refreshContent';
import type { NpcRecord, PartyMember } from '../../../utils/storyPrompt';

/* ─────────────────────────────────────────────────────────────
   Types
───────────────────────────────────────────────────────────── */

type InputKind = 'select' | 'textarea' | 'segment' | 'text' | 'static' | 'spotlight' | 'party';

interface InputSpec {
  id: string;
  label: string;
  kind: InputKind;
  options?: string[];
  rows?: number;
  placeholder?: string;
  default?: string;
  maxFixed?: number;
  scores?: Record<string, number>;
  /** Offer "Import from FGU" under this textarea, for this campaign and party. */
  fgu?: { campaign: string; party: string[] };
}

interface SpotlightValue {
  fixed: string[];
  random: string | null;
  locked: boolean;
}

interface ModelSpec {
  name: string;
  task: string;
  tone: string;
}

interface TargetSpec {
  kind: string;
  path: string;
}

interface EventEntry {
  t: string;
  msg: string;
}

interface ActionPreset {
  label: string;
  group: string;
  blurb: string;
  model: ModelSpec;
  duration: number;
  inputs: InputSpec[];
  outputKind: 'narrative' | 'analysis' | 'suggestions';
  slow?: boolean;
  mock?: string;
  target: TargetSpec | null;
  eventsLog?: EventEntry[];
}

/* ─────────────────────────────────────────────────────────────
   Mock outputs
───────────────────────────────────────────────────────────── */

const MOCK_NARRATIVE = `The party reached the foot of Weathertop just as the wind began to pull at their cloaks. **Aragorn** crouched low beside the cairn-stones, one gloved hand pressed flat to the earth as though listening for footsteps the rest of them could not feel.

"We rest here," he said. "Not above."

**Pippin** opened his mouth — to protest, by the look of him — and **Sam** caught his elbow without saying anything. **Frodo** stood a little apart, fingers worrying at the chain beneath his shirt. He had not spoken since the river.

### The watchfire and what answered it

They made a low fire in the bowl below the summit, ringed it with stones, and ate cold pork and apples. *Strider* would not eat. He sat on the lip of the dell, eyes fixed northward, and one by one the hobbits dropped into uneasy sleep.

It was Merry who saw them first — five shapes that were a different kind of dark than the night around them, moving in single file along the ridge. He did not cry out. He simply touched Aragorn's wrist, and Aragorn was already on his feet, sword drawn.

### A wound that did not bleed

Frodo did not mean to. He would say so afterwards, to anyone who would listen, and Gandalf would say *I know, my lad, I know* — but the truth he could feel even as the chain slid from his neck, was that the Ring had wanted to be put on. And he had let it.

The world went grey, and the riders had faces.`;

const MOCK_ANALYSIS = `### Consistency check

**Cross-references scanned:** 3 stories, 3 character profiles, 2 NPC files.

#### Findings

**1. Character consistency.** Aragorn is consistently written as decisive and watchful across all three story files. No naming drift detected.

**2. Foreshadowing threads.** The letter from Bree (introduced in 001) is explicitly referenced in 002 and resolves in 003. The map fragment (002) is unresolved — flagged for next session.

#### Themes (frequency, last 3 sessions)

- \`silence\` — 8 mentions, dominant
- \`bell\` — 11 mentions, central
- \`ring\` — 14 mentions, accelerating

#### Pace

Series is averaging **1,600 words / session**. Last session (003) ran longer at 2,400 words — typical of a campaign approaching a mid-arc reveal.`;

const MOCK_SUGGESTIONS = `Three directions for the next session:

**1. The letter is answered.** Gandalf receives a reply to the Bree letter — in a hand none of them recognise, written in a script that the paper seems to absorb rather than hold. Cheapest to run: a quiet moment at camp. Forces the party into a decision before morning.

**2. The map fragment leads somewhere.** The bone whistle found on the goblin captain resonates when held near the map fragment. It points east. This is the most dramatic option — you will need a destination and what waits there.

**3. The ring goes quiet.** For exactly one night, Frodo cannot feel the Ring at all. No weight, no whisper, no pull. He tells no one. It starts again at dawn. Strongest if the players are clever — they will know something changed, and so will you.

My read: **(1)** if the party needs direction, **(2)** if they are restless, **(3)** if you trust them with ambiguity.`;

const MOCK_DC = `**Situation:** Pippin attempting to lift a keyring off a sleeping cave troll.

Recommended check: **DEX (Sleight of Hand)** — DC **18** *(hard)*.

**Why this DC:** A cave troll has passive perception 8 (sleeping: reduced to 6). The keyring is iron and heavy. Pippin's Thief subclass nets +9 — a DC 18 means roughly 65% success, appropriate for "possible but not certain."

**Failure consequences:**
- *Fail by 1–4:* keys jingle; troll stirs but does not wake. One round to retreat before a DC 12 WIS check from the troll.
- *Fail by 5+:* troll wakes mid-grab. Combat begins; troll has advantage on first attack.

**Critical success:** Pippin lifts the keys and finds a bone whistle on the same ring — one rune carved into it (*si-*, Quenya for "silence").`;

/* ─────────────────────────────────────────────────────────────
   Story generation helpers
───────────────────────────────────────────────────────────── */

function targetWords(length: string | undefined): number {
  if (length?.includes('800')) return 800;
  if (length?.includes('1600')) return 1600;
  return 3000;
}

function extractStoryTitle(text: string, fallback: string): string {
  const m = text.match(/^###\s+(.+)$/m);
  return m?.[1]?.trim() ?? fallback;
}

function mockForAction(id: string, preset: ActionPreset): string {
  if (preset.mock) return preset.mock;
  if (id === 's-dc') return MOCK_DC;
  if (preset.outputKind === 'analysis') return MOCK_ANALYSIS;
  if (preset.outputKind === 'suggestions') return MOCK_SUGGESTIONS;
  return MOCK_NARRATIVE;
}

/* ─────────────────────────────────────────────────────────────
   ACTION_PRESETS — one entry per work-series AI action
───────────────────────────────────────────────────────────── */

const ACTION_PRESETS: Record<string, ActionPreset> = {
  's-add': {
    label: 'Add new story to series', group: 'Authoring',
    blurb: 'Drafts a session-shaped story from a list of beats. Lands as the next numbered file in the series.',
    model: { name: process.env.GATSBY_AI_MODEL ?? '', task: 'story_generation', tone: 'creative' },
    duration: 16000,
    inputs: [
      {
        id: 'series', label: 'Series', kind: 'select',
        options: ['Whispers of the Sundered Crown', 'The Ironroot Pact', 'Mistveil Quest']
      },
      {
        id: 'order', label: 'Slot in series', kind: 'select',
        options: ['006 — next story', '003 — between Trollshaws and Weathertop', '— end of series']
      },
      {
        id: 'beats', label: 'Story beats (one per line)', kind: 'textarea', rows: 7,
        placeholder: '- Party reaches Weathertop at dusk\n- Aragorn refuses the summit; they camp in the dell\n- Five riders cross the ridge\n- Frodo puts on the Ring; Morgul wound\n- Aragorn drives them back with fire'
      },
      {
        id: 'length', label: 'Length', kind: 'segment',
        options: ['Short (800)', 'Medium (1600)', 'Long (3000)'], default: 'Long (3000)'
      },
      {
        id: 'pov', label: 'POV', kind: 'segment',
        options: ['Omniscient', 'Per-character', 'DM voice'], default: 'Omniscient'
      },
    ],
    outputKind: 'narrative',
    target: { kind: 'node--story', path: 'campaigns/example/006_weathertop.md' },
    eventsLog: [
      { t: '00:01', msg: 'Loaded series context (3 stories)' },
      { t: '00:02', msg: 'Loaded party state' },
      { t: '00:03', msg: 'Activated profile: Sonnet · Narrative' },
      { t: '00:04', msg: 'Streaming first paragraph...' },
      { t: '00:07', msg: 'Beat 2/5 covered' },
    ],
  },
  's-session': {
    label: 'Generate session results', group: 'Generation',
    blurb: 'Reads raw session notes and produces a polished session writeup with combat resolution, key events, and per-character development hooks.',
    model: { name: 'Sonnet · Narrative', task: 'story_generation', tone: 'creative' },
    duration: 14000,
    inputs: [
      {
        id: 'series', label: 'Series', kind: 'select',
        options: ['Whispers of the Sundered Crown', 'The Ironroot Pact', 'Mistveil Quest']
      },
      {
        id: 'session', label: 'Session #', kind: 'select',
        options: ['003 — Trollshaws', '002 — Bree', '001 — Start']
      },
      {
        id: 'rawnotes', label: 'Raw session notes', kind: 'textarea', rows: 6,
        placeholder: 'rough notes, bullet points, dice results, who said what...'
      },
      {
        id: 'tone', label: 'Tone', kind: 'segment',
        options: ['Dark', 'Heroic', 'Mystery', 'Comic'], default: 'Dark'
      },
    ],
    outputKind: 'narrative',
    target: { kind: 'node--story', path: 'campaigns/example/003_end.md' },
  },
  's-chardev': {
    label: 'Generate character development', group: 'Generation',
    blurb: 'Drafts an arc-aware character development note: how they changed this session, what they fear, what they want next.',
    model: { name: 'Sonnet · Narrative', task: 'character_development', tone: 'creative' },
    duration: 10000,
    inputs: [
      {
        id: 'char', label: 'Character', kind: 'select',
        options: ['Aragorn', 'Frodo', 'Gandalf']
      },
      {
        id: 'session', label: 'Session', kind: 'select',
        options: ['003 — Trollshaws', '002 — Bree', '001 — Start']
      },
      {
        id: 'focus', label: 'Focus', kind: 'segment',
        options: ['Inner change', 'Relationships', 'Goals', 'Trauma'], default: 'Inner change'
      },
    ],
    outputKind: 'narrative',
    target: { kind: 'node--character_development', path: 'campaigns/example/dev/003-frodo.md' },
  },
  's-combat': {
    label: 'Combat to narrative', group: 'Generation',
    blurb: 'Turns a fight into prose - typed, or imported from the FGU chat log. Who hit, who missed and who fell stay exactly as logged.',
    model: { name: process.env.GATSBY_AI_MODEL ?? '', task: 'combat_narrative', tone: 'creative' },
    duration: 9000,
    inputs: [
      {
        id: 'log', label: 'Combat log (one entry per line)', kind: 'textarea', rows: 10,
        placeholder: 'Round 1:\n- Aragorn hits the orc captain with his longsword\n- Frodo misses with Sting\n...\nor use Import from FGU below'
      },
      {
        id: 'style', label: 'Style', kind: 'segment',
        options: ['Tight', 'Cinematic', 'Pulpy'], default: 'Cinematic'
      },
      {
        id: 'length', label: 'Length', kind: 'segment',
        options: ['Short (800)', 'Medium (1600)', 'Long (3000)'], default: 'Medium (1600)'
      },
    ],
    outputKind: 'narrative',
    target: { kind: 'node--story', path: '' },
  },
  's-dc': {
    label: 'DC suggestions', group: 'Consult',
    blurb: 'Recommends a difficulty class for an open situation, with rationale and failure consequences.',
    model: { name: 'Haiku · Analysis', task: 'dc_evaluation', tone: 'fast' },
    duration: 6000,
    inputs: [
      {
        id: 'situation', label: 'Situation', kind: 'textarea', rows: 5,
        placeholder: 'Pippin wants to lift a key off a sleeping cave troll...'
      },
      {
        id: 'ability', label: 'Suggested ability', kind: 'segment',
        options: ['Auto', 'STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'], default: 'Auto'
      },
    ],
    outputKind: 'analysis',
    target: null,
  },
  's-dm': {
    label: 'DM narrative suggestions', group: 'Consult',
    blurb: 'Three beats you could play this scene as, with cost-of-running notes for each.',
    model: { name: 'Sonnet · Narrative', task: 'dm_narrative', tone: 'creative' },
    duration: 8000,
    inputs: [
      {
        id: 'scene', label: 'Scene', kind: 'textarea', rows: 5,
        placeholder: 'The party has just returned to Bree; the gate is unguarded...'
      },
      {
        id: 'mood', label: 'Mood', kind: 'segment',
        options: ['Tense', 'Eerie', 'Hopeful', 'Comedic'], default: 'Eerie'
      },
    ],
    outputKind: 'suggestions',
    target: null,
  },
  's-suggest': {
    label: 'AI story suggestions', group: 'Consult',
    blurb: 'Three plot directions the campaign could take next session, each with a cheap and a dramatic version.',
    model: { name: 'Sonnet · Narrative', task: 'story_suggestion', tone: 'creative' },
    duration: 8000,
    inputs: [
      {
        id: 'series', label: 'Series', kind: 'select',
        options: ['Whispers of the Sundered Crown', 'The Ironroot Pact', 'Mistveil Quest']
      },
      {
        id: 'mood', label: 'Where the party left off', kind: 'segment',
        options: ['Restless', 'Tired', 'Clever', 'Wounded'], default: 'Restless'
      },
    ],
    outputKind: 'suggestions',
    target: null,
  },
  's-analyze': {
    label: 'Analyze single story', group: 'Analysis',
    blurb: 'Pulls themes, character beats, and consistency notes out of one story file.',
    model: { name: 'Haiku · Analysis', task: 'story_analysis', tone: 'fast' },
    duration: 7000,
    inputs: [
      {
        id: 'story', label: 'Story', kind: 'select',
        options: ['003 — Trollshaws', '002 — Bree', '001 — Start']
      },
      {
        id: 'depth', label: 'Depth', kind: 'segment',
        options: ['Shallow', 'Standard', 'Deep'], default: 'Standard'
      },
    ],
    outputKind: 'analysis',
    target: { kind: 'node--analysis_report', path: 'cache/analysis/003_end.json' },
  },
  's-story-anal': {
    label: 'Series consistency analysis', group: 'Analysis', slow: true,
    blurb: 'Reads every story in the series and looks for naming drift, contradictions, unresolved foreshadowing, and theme drift.',
    model: { name: 'Sonnet · Deep Arc', task: 'series_analysis', tone: 'deep' },
    duration: 22000,
    inputs: [
      {
        id: 'series', label: 'Series', kind: 'select',
        options: ['Whispers of the Sundered Crown', 'The Ironroot Pact', 'Mistveil Quest']
      },
      {
        id: 'scope', label: 'Scope', kind: 'segment',
        options: ['Last 5', 'Last 10', 'All'], default: 'All'
      },
    ],
    outputKind: 'analysis',
    target: { kind: 'node--series_report', path: 'cache/analysis/example-series.json' },
  },
  's-char-anal': {
    label: 'Character analysis', group: 'Analysis', slow: true,
    blurb: 'Builds an arc report across every appearance: how they have changed, what they want, where the player has driven them.',
    model: { name: 'Sonnet · Deep Arc', task: 'character_analysis', tone: 'deep' },
    duration: 24000,
    inputs: [
      {
        id: 'char', label: 'Character', kind: 'select',
        options: ['Aragorn', 'Frodo', 'Gandalf']
      },
      {
        id: 'scope', label: 'Scope', kind: 'segment',
        options: ['Recent arc', 'Full campaign'], default: 'Full campaign'
      },
    ],
    outputKind: 'analysis',
    target: { kind: 'node--character_report', path: 'cache/analysis/frodo-arc.json' },
  },
  's-amend': {
    label: 'Amend story actions', group: 'Authoring',
    blurb: 'Edit who did what in a session — change a name, correct a roll, swap a beat. AI can rewrite affected prose to match.',
    model: { name: 'Sonnet · Narrative', task: 'story_amend', tone: 'creative' },
    duration: 9000,
    inputs: [
      {
        id: 'story', label: 'Story', kind: 'select',
        options: ['003 — Trollshaws', '002 — Bree', '001 — Start']
      },
      {
        id: 'find', label: 'Find', kind: 'textarea', rows: 3,
        placeholder: 'It was Sam who saw them first'
      },
      {
        id: 'change', label: 'Change to', kind: 'textarea', rows: 3,
        placeholder: 'It was Merry who saw them first'
      },
      {
        id: 'sweep', label: 'AI rewrite sweep', kind: 'segment',
        options: ['None', 'Affected paragraph', 'Whole scene'], default: 'Affected paragraph'
      },
    ],
    outputKind: 'narrative',
    target: { kind: 'node--story', path: 'campaigns/example/003_end.md' },
  },
};

/**
 * Actions written by the story pipeline and saved as a story: the beats or
 * combat log become the prompt's beats, and review, hooks and saving are the
 * same for both. Every other action is still a design mock.
 */
const STORY_ACTIONS = new Set(['s-add', 's-combat']);

/** The textarea each story action takes its beats from; Import from FGU fills it. */
const BEATS_INPUT: Record<string, string> = { 's-add': 'beats', 's-combat': 'log' };

/**
 * Attach "Import from FGU" to a story action's beats box, with the campaign
 * and its party (the party tells the beat sheet who the player characters
 * are when the GM rolled everyone's initiative).
 */
function attachFgu(
  inputs: InputSpec[], actionId: string, campaignName: string, data: ConsoleData,
): InputSpec[] {
  const target = BEATS_INPUT[actionId];
  if (!target || !campaignName) return inputs;
  const ids = data.campaigns.find(c => c.name === campaignName)?.currentPartyIds ?? [];
  const party = data.characters
    .filter(c => ids.includes(c.id) && c.characterType !== false)
    .map(c => c.title);
  return inputs.map(i => (i.id === target ? { ...i, fgu: { campaign: campaignName, party } } : i));
}

/**
 * The story's beats: Add new story's beats box, or Combat to narrative's
 * combat log (often an imported FGU beat sheet). `||`, not `??`: an emptied
 * box is an empty string, not a missing one.
 */
function storyBeats(fv: Record<string, string>): string {
  return fv.beats || fv.log || '';
}

/**
 * The form values with each untouched input's default filled in. A segment
 * shows its default as selected but stores nothing until clicked, so without
 * this Combat to narrative's "Medium (1600)" was sent as no length at all.
 */
function withDefaults(
  fv: Record<string, string>, preset: ActionPreset | undefined,
): Record<string, string> {
  const filled = { ...fv };
  for (const input of preset?.inputs ?? []) {
    if (filled[input.id] === undefined && input.default !== undefined) {
      filled[input.id] = input.default;
    }
  }
  return filled;
}

/* ─────────────────────────────────────────────────────────────
   useAiRun — real streaming for the story actions, mock for all others
───────────────────────────────────────────────────────────── */

type RunPhase = 'setup' | 'running' | 'done';

/** A story handed off to the agent, while the console waits for it. */
interface HandoffRun {
  /** The hand-off job id. */
  jobId: string;
  /** The job's state as last polled: queued until the agent claims it. */
  state: JobState;
  /** Why the console could not start its hidden session, if it tried. */
  runError: string | null;
}

interface AiRunState {
  phase: RunPhase;
  streamed: string;
  progress: number;
  elapsed: number;
  tokens: number;
  tokensPerSec: number;
  events: EventEntry[];
  errorMsg: string | null;
  /** Set while a hand-off to the agent is in flight; null otherwise. */
  handoff: HandoffRun | null;
  /** True when Run will hand the story off instead of streaming it locally. */
  handsOff: boolean;
  /**
   * The queued job the shown text came from (a hand-off, or a finished story
   * reopened from the activity bar), with the campaign and story number it was
   * written for. Null for a story streamed on this screen.
   */
  resultJob: ResultJob | null;
  /** What a hidden agent session is about to do, while the popup asks. */
  confirm: HandoffConfirmation | null;
  start: () => void;
  /**
   * What the Run buttons call: asks for confirmation first when the console
   * will start a hidden agent session, otherwise starts at once.
   */
  requestStart: () => void;
  /** The popup's Agree: start the run it described. */
  confirmStart: () => void;
  /** The popup's Decline: nothing is queued or started. */
  cancelConfirm: () => void;
  cancel: () => void;
  reset: () => void;
  /** Throw the result away; a queued result is marked discarded. */
  discard: () => void;
  /**
   * Whether the session that wrote the result in review can be asked for
   * changes: a hand-off result, hidden runs set up here, and its session known.
   */
  canRevise: boolean;
  /** The change request in flight, or null. */
  revision: RevisionState | null;
  /** Resume the result's session and ask it for these changes. */
  requestChanges: (notes: string) => void;
}

/** An "Ask for changes" request on a result in review. */
interface RevisionState {
  /** Counts requests, so each one follows its own run. */
  round: number;
  /** starting: asking the server; running: the session works; failed: see error. */
  phase: 'starting' | 'running' | 'failed';
  error: string | null;
  /** What the resumed session has done so far. */
  events: HandoffRunEvent[];
}

/** One hidden session the console is about to start, for the popup. */
interface HandoffConfirmation {
  action: string;
  campaign: string;
  storyNumber: number;
  length: string;
  characters: string[];
}

/** A finished story job whose text is in review. */
interface ResultJob {
  id: string;
  campaignId: string | null;
  storyNumber: number | null;
  /** True when an agent session wrote it (a hand-off job). */
  agent: boolean;
  /** How many times the agent has rewritten it on request. */
  revisions: number;
}

/** What one story run asks for, the same whichever runner writes it. */
interface StoryRequest {
  body: {
    campaignName: string;
    campaignId: string;
    beats: string;
    length: string;
    pov: string;
    storyNumber: number;
    partyNames: string[];
    partyMembers: PartyMember[];
    npcs: NpcRecord[];
    style: string;
    location: string;
    recentStoryTitles: string[];
  };
  /** Upper bound on the story's length in characters, for the progress bar. */
  maxChars: number;
}

/**
 * Build the story request from the form and the console data.
 *
 * Shared by the local stream and the agent hand-off. The cast is chosen
 * differently: a local run takes the spotlight selection, capped at five so a
 * small model's prompt stays manageable; an agent run takes every party member
 * left ticked in the party picker, with no cap.
 *
 * @param fv    The form values.
 * @param cd    The console data.
 * @param agent True when the story is handed off to the agent.
 * @returns The request body and its expected length.
 */
function buildStoryRequest(fv: Record<string, string>, cd: ConsoleData, agent: boolean): StoryRequest {
  const campaignName = fv.series || cd.campaigns[0]?.name || '';
  const campaign = cd.campaigns.find(c => c.name === campaignName);
  const partyIds = campaign?.currentPartyIds ?? [];
  const allPartyChars = cd.characters.filter(c => partyIds.includes(c.id) && c.characterType !== false);
  const campaignStories = cd.stories.filter(s => s.campaign === campaignName);
  const allNums = campaignStories.map(s => s.storyNumber ?? 0);
  const nextNum = allNums.length > 0 ? Math.max(...allNums) + 1 : 1;

  // Agent: the whole party minus anyone unticked. Local: the spotlight
  // selection, falling back to the first 5 party characters when unset.
  const sv = parseSpotlight(fv.spotlight ?? '');
  const excluded = parseExcluded(fv.party ?? '');
  const spotlightNames = agent
    ? allPartyChars.map(c => c.title).filter(name => !excluded.includes(name))
    : sv.fixed.length > 0 || sv.random !== null
      ? [...sv.fixed, ...(sv.random !== null ? [sv.random] : [])]
      : allPartyChars.slice(0, 5).map(c => c.title);

  const spotlightChars = spotlightNames
    .map(name => allPartyChars.find(c => c.title === name))
    .filter((c): c is typeof allPartyChars[0] => c !== undefined);

  const partyMembers: PartyMember[] = spotlightChars.map(c => ({
    name:              c.title,
    characterClass:    c.characterClass,
    role:              c.role ?? null,
    pronouns:          c.pronouns,
    species:           c.species ?? null,
    lineage:           c.lineage ?? null,
    background:        c.background ?? null,
    bonds:             c.bonds ?? [],
    personalityTraits: c.personalityTraits ?? [],
    majorPlotActions:  c.majorPlotActions ?? [],
    crypticInsight:    c.crypticInsight,
  }));
  const beats = storyBeats(fv);

  return {
    body: {
      campaignName,
      campaignId: campaign?.id ?? '',
      beats,
      length: fv.length ?? 'Long (3000)',
      pov: fv.pov ?? 'Omniscient',
      storyNumber: nextNum,
      partyNames: spotlightNames,
      partyMembers,
      npcs: npcsNamedIn(beats, cd.characters, campaignName),
      style: fv.style ?? '',
      location: fv.location ?? '',
      recentStoryTitles: campaignStories.slice(-3).map(s => s.title),
    },
    maxChars: targetWords(fv.length) * 5,
  };
}

function useAiRun(
  actionId: string,
  formValuesRef: React.MutableRefObject<Record<string, string>>,
  consoleDataRef: React.MutableRefObject<ConsoleData>,
  reviewJobId: string | null,
): AiRunState {
  const preset = ACTION_PRESETS[actionId];
  const totalDuration = preset?.duration ?? 10000;
  const fullText = preset ? mockForAction(actionId, preset) : MOCK_NARRATIVE;
  const tickMs = 50;
  const isReal = STORY_ACTIONS.has(actionId);

  const [phase, setPhase] = React.useState<RunPhase>('setup');
  const [streamed, setStreamed] = React.useState('');
  const [progress, setProgress] = React.useState(0);
  const [elapsed, setElapsed] = React.useState(0);
  const [tokens, setTokens] = React.useState(0);
  const [tokensPerSec, setTPS] = React.useState(0);
  const [events, setEvents] = React.useState<EventEntry[]>([]);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [handoffId, setHandoffId] = React.useState<string | null>(null);
  const [resultJob, setResultJob] = React.useState<ResultJob | null>(null);
  const [confirm, setConfirm] = React.useState<HandoffConfirmation | null>(null);
  const [runError, setRunError] = React.useState<string | null>(null);
  const timerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  const [runner] = useRunner();
  const handsOff = isReal && runner === 'agent';

  const stopTimer = (): void => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
  };

  React.useEffect(() => stopTimer, []);

  // A hand-off finishes when the agent completes or fails the job. The text
  // then lands exactly where a local stream would have left it, so review and
  // saving are the same screen either way.
  const onHandoffFinish = React.useCallback((job: AiJob): void => {
    stopTimer();
    setHandoffId(null);
    if (job.state === 'failure') {
      setErrorMsg(`${AGENT_NAME} could not finish the story: ${job.message ?? 'no reason given'}`);
      setPhase('setup');
      return;
    }
    const result = jobResult<{
      text?: string; campaignId?: string; storyNumber?: number; revisions?: number;
    }>(job);
    const text = result?.text?.trim() ?? '';
    if (text === '') {
      setErrorMsg(`${AGENT_NAME} finished the job but returned no story text.`);
      setPhase('setup');
      return;
    }
    setResultJob({
      id: job.id,
      campaignId: result?.campaignId ?? null,
      storyNumber: typeof result?.storyNumber === 'number' ? result.storyNumber : null,
      agent: job.runner === 'agent',
      revisions: typeof result?.revisions === 'number' ? result.revisions : 0,
    });
    setStreamed(text);
    setTokens(Math.floor(text.length / 4.5));
    setProgress(1);
    setPhase('done');
  }, []);

  const handoffJob = useJobPolling(handoffId, onHandoffFinish);

  // A story finished while this screen was closed comes back through the
  // activity bar's "Review result", which opens the screen with the job id.
  // Load it once; a job already saved or discarded is left alone.
  const loadedReviewRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!isReal || !reviewJobId || loadedReviewRef.current === reviewJobId) return undefined;
    loadedReviewRef.current = reviewJobId;
    let alive = true;
    void fetchJob(reviewJobId).then((job) => {
      if (alive && job !== null && storyAwaitsReview(job)) onHandoffFinish(job);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [isReal, reviewJobId, onHandoffFinish]);
  const handoff: HandoffRun | null = handoffId === null
    ? null
    : { jobId: handoffId, state: handoffJob?.state ?? 'queued', runError };

  const start = React.useCallback((): void => {
    stopTimer();
    setHandoffId(null);
    setResultJob(null);
    setRevision(null);
    // A story needs beats; without them a hand-off queues a job no agent can
    // work and a local run writes something from nothing.
    if (isReal && !storyBeats(formValuesRef.current).trim()) {
      setErrorMsg(actionId === 's-combat'
        ? 'Add the combat log first: type it, or use Import from FGU.'
        : 'Add the story beats first.');
      setPhase('setup');
      return;
    }
    setPhase('running');
    setStreamed('');
    setProgress(0);
    setElapsed(0);
    setTokens(0);
    setTPS(0);
    setEvents([]);
    setErrorMsg(null);

    if (isReal && runner === 'agent') {
      const t0 = Date.now();
      const { body } = buildStoryRequest(
        withDefaults(formValuesRef.current, preset), consoleDataRef.current, true,
      );
      timerRef.current = setInterval(() => {
        setElapsed((Date.now() - t0) / 1000);
      }, 100);

      enqueueJob(
        JOB_TYPES.story,
        `Story: ${body.campaignName} #${body.storyNumber}`,
        { story: body, campaignId: body.campaignId, storyNumber: body.storyNumber },
        'agent',
      ).then((job) => {
        setHandoffId(job.id);
        setRunError(null);
        if (!HANDOFF_CAN_RUN) {
          openHandoff(job.id);
          return;
        }
        // The operator agreed in the popup: start the hidden session. If it
        // cannot start, the job stays queued and the waiting view offers the
        // command to run it by hand.
        startHandoffRun(job.id).catch((runErr: unknown) => {
          setRunError(runErr instanceof Error ? runErr.message : String(runErr));
          openHandoff(job.id);
        });
      }).catch((err: unknown) => {
        stopTimer();
        setErrorMsg(`Could not hand the story off: ${err instanceof Error ? err.message : String(err)}`);
        setPhase('setup');
      });
      return;
    }

    if (isReal) {
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const t0 = Date.now();
      const { body, maxChars } = buildStoryRequest(
        withDefaults(formValuesRef.current, preset), consoleDataRef.current, false,
      );

      const intervalId = setInterval(() => {
        setElapsed((Date.now() - t0) / 1000);
      }, 100);
      timerRef.current = intervalId;

      fetch('/api/generate-story', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      }).then(async (res) => {
        if (!res.ok) {
          clearInterval(intervalId);
          timerRef.current = null;
          const errText = await res.text();
          setErrorMsg(`Server error ${res.status}: ${errText}`);
          setPhase('setup');
          return;
        }

        const reader = res.body?.getReader();
        if (!reader) {
          clearInterval(intervalId);
          timerRef.current = null;
          setPhase('setup');
          return;
        }

        const decoder = new TextDecoder();
        let accumulated = '';

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = decoder.decode(value, { stream: true });
            for (const line of chunk.split('\n')) {
              if (!line.startsWith('data: ')) continue;
              const payload = line.slice(6).trim();
              if (payload === '[DONE]') continue;
              try {
                const parsed = JSON.parse(payload) as { text?: string; error?: string };
                if (parsed.error) {
                  setErrorMsg(parsed.error as string);
                } else if (parsed.text) {
                  accumulated += parsed.text;
                  setStreamed(accumulated);
                  const toks = Math.floor(accumulated.length / 4.5);
                  setTokens(toks);
                  const eSec = (Date.now() - t0) / 1000;
                  setTPS(eSec > 0.1 ? Math.floor(toks / eSec) : 0);
                  setProgress(Math.min(0.98, accumulated.length / maxChars));
                }
              } catch {
                // skip non-JSON SSE lines
              }
            }
          }
        } finally {
          reader.releaseLock();
        }

        clearInterval(intervalId);
        timerRef.current = null;
        setProgress(1);
        setPhase('done');
      }).catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        if (timerRef.current !== null) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setErrorMsg(`Error: ${String(err)}`);
        setPhase('setup');
      });

    } else {
      // Mock streaming for all non-s-add actions
      const t0 = Date.now();
      const presetEvents = (preset?.eventsLog ?? []).slice();

      timerRef.current = setInterval(() => {
        const eMs = Date.now() - t0;
        const eSec = eMs / 1000;
        setElapsed(eSec);
        const p = Math.min(1, eMs / totalDuration);
        setProgress(p);
        const target = Math.floor(p * fullText.length);
        setStreamed(fullText.slice(0, target));
        const toks = Math.floor(target / 4.5);
        setTokens(toks);
        setTPS(eSec > 0.1 ? Math.floor(toks / eSec) : 0);

        while (presetEvents.length > 0) {
          const next = presetEvents[0];
          const [mm, ss] = next.t.split(':').map(Number);
          if ((mm ?? 0) * 60 + (ss ?? 0) <= eSec) {
            presetEvents.shift();
            setEvents(ev => [...ev, next]);
          } else {
            break;
          }
        }

        if (p >= 1) {
          stopTimer();
          setPhase('done');
        }
      }, tickMs);
    }
  }, [isReal, actionId, runner, formValuesRef, consoleDataRef, fullText, preset, totalDuration, tickMs]);

  // Cancelling a hand-off only stops this screen waiting. The job stays in the
  // activity bar, where the agent can still finish it for later review.
  const cancel = React.useCallback((): void => {
    stopTimer();
    setHandoffId(null);
    setPhase('setup');
    setStreamed('');
    setProgress(0);
    setElapsed(0);
    setTokens(0);
    setTPS(0);
    setErrorMsg(null);
  }, []);

  const reset = React.useCallback((): void => {
    stopTimer();
    setHandoffId(null);
    setResultJob(null);
    setRevision(null);
    setPhase('setup');
    setStreamed('');
    setErrorMsg(null);
  }, []);

  // "Ask for changes": a hand-off result can go back to the session that
  // wrote it, which remembers the job and its own text. The run folder holds
  // the session id, so it is only offered when this machine has it.
  const [resumable, setResumable] = React.useState(false);
  const [revision, setRevision] = React.useState<RevisionState | null>(null);
  const resultJobId = resultJob?.agent === true ? resultJob.id : null;
  React.useEffect(() => {
    setResumable(false);
    if (resultJobId === null || !HANDOFF_CAN_RUN) return undefined;
    let alive = true;
    void fetchHandoffRun(resultJobId).then((run) => {
      if (alive) setResumable(run?.resumable === true);
    });
    return () => { alive = false; };
  }, [resultJobId]);

  const requestChanges = React.useCallback((notes: string): void => {
    if (resultJob === null || notes.trim() === '') return;
    const round = (revision?.round ?? 0) + 1;
    setRevision({ round, phase: 'starting', error: null, events: [] });
    startHandoffRun(resultJob.id, notes.trim()).then(
      () => { setRevision(r => (r?.round === round ? { ...r, phase: 'running' } : r)); },
      (err: unknown) => {
        const error = err instanceof Error ? err.message : String(err);
        setRevision(r => (r?.round === round ? { ...r, phase: 'failed', error } : r));
      },
    );
  }, [resultJob, revision]);

  // Follow the resumed session only once the server has started it, so the
  // previous run's finished files are never mistaken for this one's end.
  const revisionProgress = useHandoffRunProgress(
    revision?.phase === 'running' && resultJob !== null ? resultJob.id : null,
    revision?.round ?? 0,
  );
  React.useEffect(() => {
    if (revisionProgress === null || revision?.phase !== 'running' || resultJob === null) return undefined;
    const round = revision.round;
    if (revisionProgress.running || !revisionProgress.started) {
      setRevision(r => (r?.round === round ? { ...r, events: revisionProgress.events } : r));
      return undefined;
    }
    // The session ended: the job holds the rewrite if it sent one back.
    let alive = true;
    const before = resultJob.revisions;
    void fetchJob(resultJob.id).then((job) => {
      if (!alive) return;
      const revised = job !== null && storyAwaitsReview(job)
        && (jobResult<{ revisions?: number }>(job)?.revisions ?? 0) > before;
      if (revised) {
        setRevision(null);
        onHandoffFinish(job);
        return;
      }
      const problem = [...revisionProgress.events].reverse().find(e => e.problem);
      setRevision(r => (r?.round === round ? {
        ...r,
        phase: 'failed',
        events: revisionProgress.events,
        error: problem?.text ?? `${AGENT_NAME}'s session ended without sending a revision back.`,
      } : r));
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [revisionProgress, revision?.phase, revision?.round, resultJob, onHandoffFinish]);

  // Discarding a queued result marks it discarded, so the activity bar stops
  // offering it. Best effort: the screen clears either way.
  const discard = React.useCallback((): void => {
    if (resultJob !== null) void resolveJob(resultJob.id, false).catch(() => undefined);
    reset();
  }, [resultJob, reset]);

  // A hidden agent session runs on the operator's plan and counts against its
  // usage, so the console says what it is about to start and waits for an
  // Agree. Declining queues nothing.
  const requestStart = React.useCallback((): void => {
    if (!(isReal && runner === 'agent' && HANDOFF_CAN_RUN)) {
      start();
      return;
    }
    const fv = withDefaults(formValuesRef.current, preset);
    if (!storyBeats(fv).trim()) {
      start(); // refuses with the "add beats" message
      return;
    }
    const { body } = buildStoryRequest(fv, consoleDataRef.current, true);
    setConfirm({
      action: preset?.label ?? 'Story',
      campaign: body.campaignName,
      storyNumber: body.storyNumber,
      length: body.length,
      characters: body.partyNames,
    });
  }, [isReal, runner, formValuesRef, consoleDataRef, preset, start]);

  const confirmStart = React.useCallback((): void => {
    setConfirm(null);
    start();
  }, [start]);

  const cancelConfirm = React.useCallback((): void => { setConfirm(null); }, []);

  return {
    phase, streamed, progress, elapsed, tokens, tokensPerSec, events, errorMsg,
    handoff, handsOff, resultJob, confirm, start, requestStart, confirmStart, cancelConfirm,
    cancel, reset, discard,
    canRevise: resumable && phase === 'done', revision, requestChanges,
  };
}

/**
 * The status line over the result pane.
 *
 * @param run The run state.
 * @returns What the run is doing, in words.
 */
function runStatusLabel(run: AiRunState): string {
  if (run.handoff !== null) {
    return run.handoff.state === 'processing' ? `${AGENT_NAME} working` : `Waiting for ${AGENT_NAME}`;
  }
  if (run.phase === 'running') return 'Streaming';
  return run.phase === 'done' ? 'Complete' : 'Ready';
}

/* ─────────────────────────────────────────────────────────────
   AskForChanges — send a hand-off result back to its session
───────────────────────────────────────────────────────────── */

/** The longest change request; the run route refuses more. */
const MAX_CHANGE_NOTES = 2000;

interface AskForChangesProps {
  run: AiRunState;
}

/**
 * Under a hand-off result in review: type what to change, and the session
 * that wrote it rewrites it. The rewrite replaces the text in review, so edits
 * made in the review box are lost - the hint says so.
 */
function AskForChanges({ run }: AskForChangesProps): React.ReactElement | null {
  const [notes, setNotes] = React.useState('');
  const revision = run.revision;
  const busy = revision !== null && revision.phase !== 'failed';
  const wasBusy = React.useRef(false);
  React.useEffect(() => {
    // A finished revision clears the box; a failed one keeps it for a retry.
    if (wasBusy.current && revision === null) setNotes('');
    wasBusy.current = busy;
  }, [busy, revision]);

  if (!run.canRevise && revision === null) return null;

  const send = (): void => { run.requestChanges(notes); };
  const recent = (revision?.events ?? []).slice(-6);

  return (
    <div className="ask-changes">
      <h4>Ask {AGENT_NAME} for changes</h4>
      {busy ? (
        <div className="ask-changes-busy">
          <p><Spinner /> {revision.phase === 'starting'
            ? `Resuming ${AGENT_NAME}'s session...`
            : `${AGENT_NAME} is rewriting the story. It replaces the text above when it is done.`}
          </p>
          {recent.length > 0 && (
            <ul className="handoff-progress">
              {recent.map((event, i) => (
                <li key={`${String(i)}-${event.text}`} className={event.problem ? 'is-problem' : undefined}>
                  {event.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          <p className="ai-form-tip">
            The same session rewrites it, remembering the prompt and what it wrote. The
            rewrite replaces the text above, including any edits made here; nothing is saved
            until you accept it.
          </p>
          <textarea
            className="ask-changes-notes"
            rows={3}
            maxLength={MAX_CHANGE_NOTES}
            value={notes}
            placeholder="e.g. Give Gandalf more to say at the gate, and end on the ride to Rivendell."
            onChange={(e) => { setNotes(e.target.value); }}
          />
          {revision?.phase === 'failed' && revision.error !== null && (
            <p className="fgu-import-error">{revision.error}</p>
          )}
          <div className="ask-changes-foot">
            <button type="button" className="ghost-btn" onClick={send} disabled={notes.trim() === ''}>
              <Icon name="sparkle" size={11} /> Ask for changes
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────
   HandoffWaiting — shown while the agent works a hand-off
───────────────────────────────────────────────────────────── */

interface HandoffWaitingProps {
  handoff: HandoffRun;
}

/**
 * What the result pane shows while a story is with the agent.
 *
 * Where the agent has an open link (GATSBY_AGENT_OPEN_URL), the console
 * opened it already; the command is always shown too, for agents without a
 * link and for when the link does nothing (Claude Code's VS Code handler is
 * not documented, so an update may change it).
 */
function HandoffWaiting({ handoff }: HandoffWaitingProps): React.ReactElement {
  const command = handoffCommand(handoff.jobId);
  const [copied, setCopied] = React.useState(false);
  const copy = (): void => {
    void navigator.clipboard.writeText(command).then(() => { setCopied(true); });
  };
  const working = handoff.state === 'processing';
  const hidden = HANDOFF_CAN_RUN && handoff.runError === null;
  const progress = useHandoffRunProgress(hidden ? handoff.jobId : null);

  if (hidden) {
    // The console started a hidden session: show what it is doing. If it
    // ended while the job is still open, it did not finish - offer the
    // command so the job can still be worked by hand.
    const ended = progress !== null && progress.started && !progress.running;
    const recent = (progress?.events ?? []).slice(-8);
    return (
      <div className="ai-result-empty">
        <span className="glyph">{ended ? <Icon name="close" size={22} /> : <Spinner />}</span>
        <h4>
          {ended
            ? `${AGENT_NAME}'s session ended without finishing`
            : working ? `${AGENT_NAME} is writing the story` : `Starting ${AGENT_NAME}`}
        </h4>
        <p>
          {ended
            ? 'The job is still open. Run the command below in an agent session to finish it, or cancel.'
            : `Running in the background, on your ${AGENT_NAME} plan. The story appears here when it is done; nothing is saved until you accept it.`}
        </p>
        {recent.length > 0 && (
          <ul className="handoff-progress">
            {recent.map((event, i) => (
              <li key={`${String(i)}-${event.text}`} className={event.problem ? 'is-problem' : undefined}>
                {event.text}
              </li>
            ))}
          </ul>
        )}
        {ended && (
          <>
            <p className="mono">{command}</p>
            <p>
              <button type="button" className="ghost-btn" onClick={copy}>
                {copied ? 'Copied' : 'Copy command'}
              </button>
            </p>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="ai-result-empty">
      <span className="glyph">{working ? <Spinner /> : <Icon name="sparkle" size={22} />}</span>
      <h4>{working ? `${AGENT_NAME} is writing the story` : `Waiting for ${AGENT_NAME}`}</h4>
      {handoff.runError !== null && (
        <p className="fgu-import-error">Could not start {AGENT_NAME} in the background: {handoff.runError}</p>
      )}
      <p>
        {working
          ? `The story appears here as soon as ${AGENT_NAME} finishes. Nothing is saved until you accept it.`
          : HANDOFF_CAN_OPEN
            ? <>{AGENT_NAME} should have opened with the command ready. Press <b>Enter</b> there to start.</>
            : <>Give {AGENT_NAME} this command to start.</>}
      </p>
      <p className="mono">{command}</p>
      <p>
        <button type="button" className="ghost-btn" onClick={copy}>
          {copied ? 'Copied' : 'Copy command'}
        </button>
        {HANDOFF_CAN_OPEN && (
          <>
            {' '}
            <button type="button" className="ghost-btn" onClick={() => { openHandoff(handoff.jobId); }}>
              Open {AGENT_NAME} again
            </button>
          </>
        )}
      </p>
    </div>
  );
}

interface HandoffConfirmProps {
  run: AiRunState;
}

/**
 * The popup before a hidden agent session starts: what it will do, for
 * which campaign and characters, and that it runs on the operator's plan.
 * Agree starts it; Decline (or a click outside) queues nothing.
 */
function HandoffConfirm({ run }: HandoffConfirmProps): React.ReactElement | null {
  const c = run.confirm;
  if (c === null) return null;
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => { if (e.target === e.currentTarget) run.cancelConfirm(); }}
    >
      <div
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="handoff-confirm-title"
        style={{ width: 480 }}
      >
        <h2 className="modal-title" id="handoff-confirm-title">
          Start 1 {AGENT_NAME} session?
        </h2>
        <p className="ai-form-tip">
          The console is about to start a {AGENT_NAME} session in the background, with no
          window. It runs on your own {AGENT_NAME} plan and counts against its usage limits.
        </p>
        <dl className="ai-model-readout">
          <dt>Action</dt><dd>{c.action}</dd>
          <dt>Campaign</dt><dd>{c.campaign} &middot; story {c.storyNumber}</dd>
          <dt>Length</dt><dd>{c.length}</dd>
          <dt>Characters</dt><dd>{c.characters.join(', ') || 'none'}</dd>
        </dl>
        <div className="modal-actions">
          <button type="button" className="ghost-btn" onClick={run.cancelConfirm}>Decline</button>
          <button type="button" className="primary-btn" onClick={run.confirmStart}>Agree</button>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────
   SpotlightPicker — 4 pinned + 1 random character selector
───────────────────────────────────────────────────────────── */

const EMPTY_SPOTLIGHT: SpotlightValue = { fixed: [], random: null, locked: false };

function parseSpotlight(raw: string): SpotlightValue {
  if (!raw) return EMPTY_SPOTLIGHT;
  try {
    return JSON.parse(raw) as SpotlightValue;
  } catch {
    return EMPTY_SPOTLIGHT;
  }
}

function scoreColor(score: number): string {
  if (score <= 0) return 'var(--ink-faint)';
  if (score < 40) return 'var(--brass-dim)';
  if (score < 70) return 'var(--brass)';
  return 'var(--brass-bright)';
}

/**
 * Read the party picker's value: the names left out of the story.
 *
 * The picker stores who is unticked rather than who is ticked, so an untouched
 * picker - an empty value - means the whole party.
 *
 * @param raw The stored JSON array, or an empty string.
 * @returns The excluded character names.
 */
function parseExcluded(raw: string): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === 'string') : [];
  } catch {
    return [];
  }
}

/* ─────────────────────────────────────────────────────────────
   PartyPicker — the whole party, no cap (agent hand-off only)
───────────────────────────────────────────────────────────── */

interface PartyPickerProps {
  options: string[];
  value: string;
  onChange: (v: string) => void;
}

/**
 * Pick the story's cast from the whole party, with no cap.
 *
 * Replaces the spotlight picker when the story is handed off to an agent: the
 * five-character cap and spotlight weighting exist to keep a small local
 * model's prompt manageable, which an agent does not need. Everyone starts
 * ticked; untick anyone to leave them out.
 */
function PartyPicker({ options, value, onChange }: PartyPickerProps): React.ReactElement {
  const excluded = parseExcluded(value);
  const emit = (next: string[]): void => { onChange(JSON.stringify(next)); };
  const toggle = (name: string): void => {
    emit(excluded.includes(name) ? excluded.filter(n => n !== name) : [...excluded, name]);
  };
  const included = options.filter(n => !excluded.includes(n)).length;

  return (
    <div className="spotlight-picker">
      <div className="spotlight-chars">
        {options.map(name => {
          const on = !excluded.includes(name);
          return (
            <button
              key={name}
              type="button"
              className={`spotlight-char${on ? ' is-pinned' : ''}`}
              onClick={() => { toggle(name); }}
              title={on ? 'Click to leave out' : 'Click to include'}
            >
              {name}
            </button>
          );
        })}
      </div>
      <div className="spotlight-random-row">
        <button type="button" className="spotlight-roll" onClick={() => { emit([]); }}>
          All
        </button>
        <button type="button" className="spotlight-roll" onClick={() => { emit(options); }}>
          None
        </button>
        <span className="spotlight-count">{included} / {options.length}</span>
      </div>
    </div>
  );
}

interface SpotlightPickerProps {
  options: string[];
  maxFixed: number;
  scores: Record<string, number>;
  value: string;
  onChange: (v: string) => void;
}

function SpotlightPicker({ options, maxFixed, scores, value, onChange }: SpotlightPickerProps): React.ReactElement {
  const sv = parseSpotlight(value);

  const emit = (next: SpotlightValue): void => { onChange(JSON.stringify(next)); };

  const toggleFixed = (name: string): void => {
    if (sv.fixed.includes(name)) {
      emit({ ...sv, fixed: sv.fixed.filter(n => n !== name) });
    } else if (sv.fixed.length < maxFixed) {
      const newRandom = sv.random === name ? null : sv.random;
      emit({ ...sv, fixed: [...sv.fixed, name], random: newRandom, locked: sv.random === name ? false : sv.locked });
    }
  };

  const rollRandom = (): void => {
    const pool = options.filter(n => !sv.fixed.includes(n));
    if (pool.length === 0) return;
    const hasScores = pool.some(n => (scores[n] ?? 0) > 0);
    let picked: string;
    if (hasScores) {
      const weights = pool.map(n => Math.max(1, scores[n] ?? 0));
      const total = weights.reduce((a, b) => a + b, 0);
      let rand = Math.random() * total;
      picked = pool[pool.length - 1] ?? '';
      for (let i = 0; i < pool.length; i++) {
        rand -= weights[i] ?? 0;
        if (rand <= 0) { picked = pool[i] ?? ''; break; }
      }
    } else {
      const others = pool.filter(n => n !== sv.random);
      const src = others.length > 0 ? others : pool;
      picked = src[Math.floor(Math.random() * src.length)] ?? '';
    }
    emit({ ...sv, random: picked, locked: false });
  };

  const toggleLock = (): void => { emit({ ...sv, locked: !sv.locked }); };
  const clearRandom = (): void => { emit({ ...sv, random: null, locked: false }); };

  const totalSelected = sv.fixed.length + (sv.random !== null ? 1 : 0);
  const maxTotal = maxFixed + 1;
  const canAddFixed = sv.fixed.length < maxFixed;
  const canRoll = options.filter(n => !sv.fixed.includes(n)).length > 0;

  const sorted = [...options].sort((a, b) => (scores[b] ?? 0) - (scores[a] ?? 0));

  return (
    <div className="spotlight-picker">
      <div className="spotlight-chars">
        {sorted.map(name => {
          const isPinned = sv.fixed.includes(name);
          const isRandom = sv.random === name;
          const score = scores[name] ?? 0;
          return (
            <button
              key={name}
              type="button"
              className={`spotlight-char${isPinned ? ' is-pinned' : isRandom ? ' is-random' : ''}`}
              onClick={() => { toggleFixed(name); }}
              disabled={!isPinned && !canAddFixed}
              title={isPinned ? 'Click to unpin' : canAddFixed ? 'Click to pin' : `Max ${maxFixed} pinned`}
            >
              <span className="spotlight-char-dot" style={{ background: scoreColor(score) }} />
              {name}
            </button>
          );
        })}
      </div>

      <div className="spotlight-random-row">
        <span className="spotlight-random-label">Random</span>
        {sv.random !== null ? (
          <>
            <span className={`spotlight-random-name${sv.locked ? ' is-locked' : ''}`}>{sv.random}</span>
            {!sv.locked && (
              <button type="button" className="spotlight-roll" onClick={rollRandom} title="Re-roll">
                <Icon name="sparkle" size={10} /> Re-roll
              </button>
            )}
            <button
              type="button"
              className={`spotlight-lock-btn${sv.locked ? ' is-locked' : ''}`}
              onClick={toggleLock}
              title={sv.locked ? 'Unlock random slot' : 'Pin this pick'}
            >
              {sv.locked ? 'Pinned' : 'Pin'}
            </button>
            <button type="button" className="spotlight-clear" onClick={clearRandom} title="Remove random slot">
              <Icon name="close" size={9} />
            </button>
          </>
        ) : (
          <button type="button" className="spotlight-roll" onClick={rollRandom} disabled={!canRoll} title="Add a random character">
            <Icon name="sparkle" size={10} /> Roll
          </button>
        )}
        <span className="spotlight-count">{totalSelected} / {maxTotal}</span>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────
   AiFormControl — select / textarea / segment / text / spotlight
───────────────────────────────────────────────────────────── */

interface FguSession {
  date: string;
  fights: number;
  scenes: number;
  events: number;
}

interface FguImportProps {
  campaign: string;
  party: string[];
  /** Receives the beat sheet; it replaces the box's text. */
  onImport: (text: string) => void;
}

/** POST to the FGU import route; throws the route's error message. */
async function fguRequest<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch('/api/fgu-import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `FGU import failed (${res.status})`);
  return data;
}

/**
 * "Import from FGU": pick a session from the campaign's FGU chat log, and the
 * whole session or one fight, and drop its beat sheet into the box. The FGU
 * campaign folder is the one named like the console campaign.
 */
function FguImport({ campaign, party, onImport }: FguImportProps): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const [sessions, setSessions] = React.useState<FguSession[] | null>(null);
  const [date, setDate] = React.useState('');
  const [fight, setFight] = React.useState('all');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = async (): Promise<void> => {
    setOpen(true);
    setBusy(true);
    setError(null);
    try {
      const data = await fguRequest<{ sessions: FguSession[] }>({ action: 'sessions', campaign });
      setSessions(data.sessions);
      const first = data.sessions[0];
      setDate(first?.date ?? '');
      setFight(first && first.fights > 0 ? '1' : 'all');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const insert = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const data = await fguRequest<{ beatSheet: string }>({
        action: 'beat-sheet', campaign, date, party,
        fight: fight === 'all' ? null : Number(fight),
      });
      onImport(data.beatSheet);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button type="button" className="ghost-btn ghost-small fgu-import-btn" onClick={() => { void load(); }}>
        <Icon name="scroll" size={11} /> Import from FGU
      </button>
    );
  }

  const current = sessions?.find(s => s.date === date);
  return (
    <div className="fgu-import">
      <span className="fgu-import-title">FGU chat log &middot; {campaign}</span>
      {busy && sessions === null && <p className="ai-form-tip">Reading the chat log...</p>}
      {error !== null && <p className="fgu-import-error">{error}</p>}
      {sessions !== null && sessions.length === 0 && (
        <p className="ai-form-tip">The chat log has no played sessions yet.</p>
      )}
      {sessions !== null && sessions.length > 0 && (
        <div className="fgu-import-row">
          <select
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              const picked = sessions.find(s => s.date === e.target.value);
              setFight(picked && picked.fights > 0 ? '1' : 'all');
            }}
            aria-label="Session"
          >
            {sessions.map(s => (
              <option key={s.date} value={s.date}>
                {s.date} - {s.fights} {s.fights === 1 ? 'fight' : 'fights'}
              </option>
            ))}
          </select>
          <select value={fight} onChange={(e) => { setFight(e.target.value); }} aria-label="Part">
            <option value="all">Whole session</option>
            {Array.from({ length: current?.fights ?? 0 }, (_, i) => (
              <option key={i + 1} value={String(i + 1)}>Fight {i + 1}</option>
            ))}
          </select>
        </div>
      )}
      <div className="fgu-import-row">
        {sessions !== null && sessions.length > 0 && (
          <button type="button" className="ghost-btn ghost-small" disabled={busy || !date}
            onClick={() => { void insert(); }}>
            {busy ? 'Importing...' : 'Insert beat sheet'}
          </button>
        )}
        <button type="button" className="ghost-btn ghost-small" onClick={() => { setOpen(false); }}>
          Cancel
        </button>
      </div>
      <p className="ai-form-tip">Replaces the text above. DM whispers and table talk are never imported.</p>
    </div>
  );
}

interface FormControlProps {
  input: InputSpec;
  value: string | undefined;
  onChange: (v: string) => void;
}

function AiFormControl({ input, value, onChange }: FormControlProps): React.ReactElement {
  if (input.kind === 'static') {
    return <span className="ai-form-static">{value ?? ''}</span>;
  }

  if (input.kind === 'party') {
    return (
      <PartyPicker
        options={input.options ?? []}
        value={value ?? ''}
        onChange={onChange}
      />
    );
  }

  if (input.kind === 'spotlight') {
    return (
      <SpotlightPicker
        options={input.options ?? []}
        maxFixed={input.maxFixed ?? 4}
        scores={input.scores ?? {}}
        value={value ?? ''}
        onChange={onChange}
      />
    );
  }

  if (input.kind === 'select') {
    const opts = input.options ?? [];
    return (
      <select
        value={value ?? opts[0] ?? ''}
        onChange={e => { onChange(e.target.value); }}
      >
        {opts.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }

  if (input.kind === 'textarea') {
    const box = (
      <textarea
        rows={input.rows ?? 4}
        placeholder={input.placeholder}
        value={value ?? ''}
        onChange={e => { onChange(e.target.value); }}
      />
    );
    if (!input.fgu) return box;
    return (
      <>
        {box}
        <FguImport campaign={input.fgu.campaign} party={input.fgu.party} onImport={onChange} />
      </>
    );
  }

  if (input.kind === 'segment') {
    const opts = input.options ?? [];
    const active = value ?? input.default ?? opts[0] ?? '';
    return (
      <div className="seg-control">
        {opts.map(o => (
          <button
            key={o}
            type="button"
            className={`seg${active === o ? ' active' : ''}`}
            onClick={() => { onChange(o); }}
          >
            {o}
          </button>
        ))}
      </div>
    );
  }

  return (
    <input
      type="text"
      value={value ?? ''}
      onChange={e => { onChange(e.target.value); }}
      placeholder={input.placeholder}
    />
  );
}

/* ─────────────────────────────────────────────────────────────
   AiStreamBody — renders markdown-ish streamed text
───────────────────────────────────────────────────────────── */

interface StreamBodyProps {
  text: string;
  caret: boolean;
}

function renderInline(s: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`/g;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(s)) !== null) {
    if (m.index > last) parts.push(s.slice(last, m.index));
    if (m[1] !== undefined) parts.push(<strong key={parts.length}>{m[1]}</strong>);
    else if (m[2] !== undefined) parts.push(<em key={parts.length}>{m[2]}</em>);
    else if (m[3] !== undefined) parts.push(<span key={parts.length} className="ai-mono">{m[3]}</span>);
    last = re.lastIndex;
  }
  if (last < s.length) parts.push(s.slice(last));
  return parts;
}

interface HookReviewState {
  /** The story text without its proposed-hooks section. */
  story: string;
  /** The hooks the writer proposed. */
  hooks: string[];
  /** The hooks the user ticked to keep. */
  kept: string[];
  toggle: (hook: string) => void;
}

/**
 * Split a finished result into story and proposed hooks, and track which
 * hooks the user keeps. Nothing is kept until ticked, so no plot decision the
 * writer made becomes canon by default; a new result starts unticked again.
 */
function useHookReview(text: string): HookReviewState {
  const { story, hooks } = React.useMemo(() => splitStoryHooks(text), [text]);
  const [kept, setKept] = React.useState<string[]>([]);
  React.useEffect(() => { setKept([]); }, [text]);
  const toggle = (hook: string): void => {
    setKept(k => (k.includes(hook) ? k.filter(h => h !== hook) : [...k, hook]));
  };
  return { story, hooks, kept, toggle };
}

interface HookReviewProps {
  review: HookReviewState;
}

/** The proposed hooks, each with a box to keep it as a story hook. */
function HookReview({ review }: HookReviewProps): React.ReactElement | null {
  if (review.hooks.length === 0) return null;
  return (
    <div className="hook-review">
      <h4>Proposed hooks</h4>
      <p className="ai-form-tip">
        Plot gaps the writer filled. Tick the ones to keep as story hooks for later sessions;
        the rest are dropped. The story text itself is saved as written.
      </p>
      {review.hooks.map(hook => (
        <label key={hook}>
          <input
            type="checkbox"
            checked={review.kept.includes(hook)}
            onChange={() => { review.toggle(hook); }}
          />
          <span>{hook}</span>
        </label>
      ))}
    </div>
  );
}

function AiStreamBody({ text, caret }: StreamBodyProps): React.ReactElement {
  const blocks = text.split(/\n{2,}/).filter(Boolean);
  return (
    <div className="ai-stream">
      {blocks.map((blk, i) => {
        const isLast = i === blocks.length - 1;
        if (blk.startsWith('### ')) {
          return (
            <h3 key={i}>
              {renderInline(blk.slice(4))}
              {caret && isLast && <span className="caret" />}
            </h3>
          );
        }
        if (blk.startsWith('#### ')) {
          return (
            <h3 key={i} style={{ fontSize: 12 }}>
              {renderInline(blk.slice(5))}
              {caret && isLast && <span className="caret" />}
            </h3>
          );
        }
        return (
          <p key={i}>
            {renderInline(blk)}
            {caret && isLast && <span className="caret" />}
          </p>
        );
      })}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────
   AiActionWorkbench — V1: form left, streaming result right
───────────────────────────────────────────────────────────── */

interface ActionScreenProps {
  actionId: string;
  ctx: ScreenProps['ctx'];
  setCtx: ScreenProps['setCtx'];
  entry: string;
}

function AiActionWorkbench({ actionId, ctx, setCtx, entry }: ActionScreenProps): React.ReactElement {
  const preset = ACTION_PRESETS[actionId];
  const data = useConsoleData();
  const activeCampaignName = (ctx.activeCampaignName as string | undefined) ?? '';

  const [formValues, setFormValues] = React.useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    if (STORY_ACTIONS.has(actionId) && activeCampaignName) init.series = activeCampaignName;
    return init;
  });
  const [toast, setToast] = React.useState<{ tag: string; path: string } | null>(null);
  const [accepting, setAccepting] = React.useState(false);
  const [spotlightScores, setScores] = React.useState<Record<string, number>>({});
  const formValuesRef = React.useRef(formValues);
  formValuesRef.current = formValues;
  const consoleDataRef = React.useRef(data);
  consoleDataRef.current = data;
  const run = useAiRun(
    actionId, formValuesRef, consoleDataRef,
    typeof ctx.reviewJobId === 'string' ? ctx.reviewJobId : null,
  );
  const review = useHookReview(run.phase === 'done' ? run.streamed : '');
  const revising = run.revision !== null && run.revision.phase !== 'failed';

  React.useEffect(() => {
    if (STORY_ACTIONS.has(actionId) && activeCampaignName) {
      setFormValues(o => ({ ...o, series: activeCampaignName }));
    }
  }, [actionId, activeCampaignName]);

  React.useEffect(() => {
    // An agent hand-off has no spotlight, so it never asks for scores. The
    // stored runner is read here as well: useRunner starts as "local" until
    // after mount, and that first render used to fire the request anyway.
    if (actionId !== 's-add' || !activeCampaignName || run.handsOff || readRunner() === 'agent') {
      return;
    }
    const partyIds = data.campaigns.find(c => c.name === activeCampaignName)?.currentPartyIds ?? [];
    const partyNames = data.characters
      .filter(c => partyIds.includes(c.id) && c.characterType !== false)
      .map(c => c.title);
    if (partyNames.length === 0) return;
    void fetch('/api/spotlight', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ campaignName: activeCampaignName, characterNames: partyNames }),
    }).then(async (res: Response) => {
      if (!res.ok) return;
      const payload = (await res.json()) as { scores: Record<string, number> };
      setScores(payload.scores ?? {});
    }).catch(() => undefined);
  }, [actionId, activeCampaignName, data.campaigns, data.characters, run.handsOff]);

  const resolvedInputs = React.useMemo((): InputSpec[] => {
    if (actionId !== 's-add') {
      return attachFgu(preset?.inputs ?? [], actionId, formValues.series || activeCampaignName, data);
    }
    const selectedName = formValues.series || activeCampaignName;
    const storyNums = data.stories
      .filter(s => s.campaign === selectedName)
      .map(s => s.storyNumber ?? 0);
    const nextNum = storyNums.length > 0 ? Math.max(...storyNums) + 1 : 1;
    const nextSlot = `${String(nextNum).padStart(3, '0')} — next story`;
    const partyIds = data.campaigns.find(c => c.name === selectedName)?.currentPartyIds ?? [];
    const partyNames = data.characters
      .filter(c => partyIds.includes(c.id) && c.characterType !== false)
      .map(c => c.title);

    const result: InputSpec[] = [];
    for (const inp of preset?.inputs ?? []) {
      if (inp.id === 'series') {
        result.push({ ...inp, kind: 'static' as InputKind });
      } else if (inp.id === 'order') {
        result.push({ ...inp, options: [nextSlot], default: nextSlot });
      } else if (inp.id === 'beats') {
        // Handed off to an agent: the whole party, no cap and no spotlight.
        result.push(run.handsOff
          ? { id: 'party', label: 'Featured characters', kind: 'party' as InputKind, options: partyNames }
          : {
            id: 'spotlight', label: 'Featured characters', kind: 'spotlight' as InputKind,
            options: partyNames, maxFixed: 4, scores: spotlightScores,
          });
        result.push({
          id: 'location', label: 'Location', kind: 'text' as InputKind,
          placeholder: 'Enter the location of the session (optional)',
        });
        result.push(inp);
      } else {
        result.push(inp);
      }
    }
    return attachFgu(result, actionId, selectedName, data);
  }, [
    actionId, data,
    data.campaigns, data.characters, data.stories, formValues.series,
    activeCampaignName, preset, spotlightScores, run.handsOff,
  ]);

  if (preset === undefined) {
    return <div className="screen-blurb">Unknown action: {actionId}</div>;
  }

  const setField = (id: string, v: string): void => {
    setFormValues(o => ({ ...o, [id]: v }));
  };

  const goBack = (): void => {
    setCtx({ ...ctx, workSeriesAction: null });
  };

  const onAccept = async (): Promise<void> => {
    if (!STORY_ACTIONS.has(actionId) || preset.target === null) {
      setToast({ tag: 'Saved to Drupal', path: preset.target?.path ?? 'campaigns/example/' });
      setTimeout(() => { setToast(null); }, 4200);
      return;
    }
    const fv = formValuesRef.current;
    const cd = consoleDataRef.current;
    // A queued result is saved to the campaign and number it was written for,
    // whatever the form shows now; a story streamed here follows the form.
    const job = run.resultJob;
    const campaign = job?.campaignId
      ? cd.campaigns.find(c => c.id === job.campaignId)
      : cd.campaigns.find(c => c.name === (fv.series || activeCampaignName));
    const campaignName = campaign?.name ?? (fv.series || activeCampaignName);
    if (!campaign?.id) {
      setToast({ tag: 'Error: campaign not found', path: '' });
      setTimeout(() => { setToast(null); }, 4200);
      return;
    }
    const storyNums = cd.stories.filter(s => s.campaign === campaignName).map(s => s.storyNumber ?? 0);
    const nextNum = job?.storyNumber ?? (storyNums.length > 0 ? Math.max(...storyNums) + 1 : 1);
    const storyTitle = extractStoryTitle(review.story, `Session ${nextNum}`);
    setAccepting(true);
    try {
      const res = await fetch('/api/create-story', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campaignId: campaign.id,
          title: storyTitle,
          body: review.story,
          hooks: review.kept,
          storyNumber: nextNum,
          sessionDate: new Date().toISOString().slice(0, 10),
        }),
      });
      if (!res.ok) {
        const errText = await res.text();
        setToast({ tag: `Error: ${errText}`, path: '' });
        setTimeout(() => { setToast(null); }, 4200);
      } else {
        const story = (await res.json()) as { id: string; title: string; path: string | null };
        // Mark the queued result saved so the activity bar stops offering it.
        if (job !== null) await resolveJob(job.id, true).catch(() => undefined);
        setToast({ tag: `Saved: ${storyTitle}`, path: story.path ?? `campaigns/${campaignName}/` });
        void refreshAndReload(2000);
      }
    } catch (err: unknown) {
      setToast({ tag: `Error: ${String(err)}`, path: '' });
      setTimeout(() => { setToast(null); }, 4200);
    } finally {
      setAccepting(false);
    }
  };

  const statusClass = run.phase === 'running' ? 'running' : run.phase === 'done' ? 'done' : 'idle';
  const statusLabel = runStatusLabel(run);

  return (
    <div className="screen-aiaction">
      <div className="action-back-row">
        <button type="button" className="action-back" onClick={goBack}>
          <Icon name="chevronLeft" size={11} /> Back to series workspace
        </button>
        <span className="action-entry-pip">
          <span className="dot" />
          Opened from {entry === 'session' ? 'Session Reader - End of chronicle' : 'Series workspace'}
        </span>
      </div>

      <header className="screen-head" style={{ marginBottom: 16, paddingBottom: 12 }}>
        <div>
          <span className="reader-eyebrow">
            {preset.group} <AiTag />
          </span>
          <h2>
            {preset.label}
            {preset.slow === true && <SlowTag />}
          </h2>
          <p className="screen-blurb">{preset.blurb}</p>
        </div>
      </header>

      <div className="ai-workbench">
        <aside className="ai-form-pane">
          <h3><Icon name="gear" size={11} /> Setup</h3>

          {resolvedInputs.map(inp => (
            <div key={inp.id} className="ai-form-row">
              <label>{inp.label}</label>
              <AiFormControl
                input={inp}
                value={formValues[inp.id]}
                onChange={v => { setField(inp.id, v); }}
              />
            </div>
          ))}

          <dl className="ai-model-readout">
            {preset.model.name !== '' && <><dt>Model</dt><dd>{preset.model.name}</dd></>}
            <dt>Task</dt><dd><em>{preset.model.task}</em></dd>
            {preset.target !== null && <><dt>Lands as</dt><dd>{preset.target.kind}</dd></>}
            {preset.target !== null && !STORY_ACTIONS.has(actionId) && (
              <><dt>Path</dt><dd className="mono">{preset.target.path}</dd></>
            )}
          </dl>

          <div className="ai-form-foot">
            {run.phase === 'setup' && (
              <button type="button" className="ai-run-btn" onClick={run.requestStart}>
                <Icon name="sparkle" size={11} /> {run.handsOff ? `Hand off to ${AGENT_NAME}` : 'Run'}
              </button>
            )}
            {run.phase === 'running' && (
              <button
                type="button"
                className="ai-run-btn"
                onClick={run.cancel}
                style={{ background: 'var(--color-danger)', borderColor: 'var(--color-danger)', color: 'var(--parchment)' }}
              >
                <Icon name="close" size={11} /> Cancel
              </button>
            )}
            {run.phase === 'done' && (
              <button type="button" className="ai-run-btn" onClick={run.requestStart}>
                <Icon name="sparkle" size={11} /> Re-run with same inputs
              </button>
            )}
            <p className="ai-form-tip">
              Edits to inputs apply on next run. Result is not saved until you accept it.
            </p>
          </div>
        </aside>

        <section className="ai-result-pane">
          <div className="ai-result-bar">
            <div className="ai-result-status">
              <span className={`ai-status-dot ${statusClass}`} />
              <span className="ai-status-label">{statusLabel}</span>
            </div>
            <div className="ai-status-meta">
              {run.phase !== 'setup' && <span>elapsed <b>{run.elapsed.toFixed(1)}s</b></span>}
              {run.phase !== 'setup' && <span>tokens <b>{run.tokens.toLocaleString()}</b></span>}
              {run.phase === 'running' && <span><b>{run.tokensPerSec}</b>/s</span>}
              {run.phase === 'running' && <span>progress <b>{Math.round(run.progress * 100)}%</b></span>}
            </div>
          </div>

          <div className="ai-result-canvas">
            {run.phase === 'setup' ? (
              run.errorMsg !== null ? (
                <div className="ai-result-error">
                  <span className="glyph"><Icon name="close" size={22} /></span>
                  <h4>Generation failed</h4>
                  <p className="mono">{run.errorMsg}</p>
                </div>
              ) : (
                <div className="ai-result-empty">
                  <span className="glyph"><Icon name="sparkle" size={22} /></span>
                  <h4>Ready when you are</h4>
                  <p>
                    Fill the form on the left and hit <b>Run</b>. The result will stream in here.
                    Nothing is written to your campaign until you accept it.
                  </p>
                </div>
              )
            ) : run.handoff !== null ? (
              <HandoffWaiting handoff={run.handoff} />
            ) : run.phase === 'done' ? (
              <>
                <AiStreamBody text={review.story} caret={false} />
                <HookReview review={review} />
                <AskForChanges run={run} />
              </>
            ) : (
              <AiStreamBody text={run.streamed} caret />
            )}
          </div>

          {run.phase === 'done' && (
            <div className="ai-result-foot">
              <div className="ai-result-foot-left">
                <span className="ai-result-foot-target">
                  {preset.target !== null
                    ? <>Will save as <b>{preset.target.kind}</b>{STORY_ACTIONS.has(actionId) ? <> &middot; {formValues.series || activeCampaignName}</> : <> &middot; <span className="mono">{preset.target.path}</span></>}</>
                    : 'Consult-only — not saved to Drupal'}
                </span>
                <span className="ai-result-foot-hint">
                  {preset.target !== null
                    ? 'Discard to throw it away. Accept to push to Drupal and add to the chronicle.'
                    : 'You can copy this into your notes.'}
                </span>
              </div>
              <div className="ai-result-foot-right">
                <button type="button" className="ghost-btn" onClick={run.discard}>Discard</button>
                <button type="button" className="ghost-btn" onClick={run.requestStart} disabled={revising}>
                  <Icon name="sparkle" size={11} /> Regenerate
                </button>
                {preset.target !== null && (
                  <button
                    type="button"
                    className="ai-accept-btn"
                    onClick={() => { void onAccept(); }}
                    disabled={accepting || revising || !review.story.trim()}
                  >
                    {accepting ? <Spinner /> : <Icon name="plus" size={11} />}
                    {accepting ? ' Saving…' : ' Accept & save'}
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      <HandoffConfirm run={run} />

      {toast !== null && (
        <div className="ai-toast">
          <span className="toast-tag">&#10003; {toast.tag}</span>
          <span className="toast-path">{toast.path}</span>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────
   AiActionForge — V2: 3-phase stepper (Setup / Stream / Artifact)
───────────────────────────────────────────────────────────── */

function AiActionForge({ actionId, ctx, setCtx, entry }: ActionScreenProps): React.ReactElement {
  const preset = ACTION_PRESETS[actionId];
  const data = useConsoleData();
  const activeCampaignName = (ctx.activeCampaignName as string | undefined) ?? '';

  const [formValues, setFormValues] = React.useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    if (STORY_ACTIONS.has(actionId) && activeCampaignName) init.series = activeCampaignName;
    return init;
  });
  const [toast, setToast] = React.useState<{ tag: string; path: string } | null>(null);
  const [accepting, setAccepting] = React.useState(false);
  const [spotlightScores, setScores] = React.useState<Record<string, number>>({});
  const formValuesRef = React.useRef(formValues);
  formValuesRef.current = formValues;
  const consoleDataRef = React.useRef(data);
  consoleDataRef.current = data;
  const run = useAiRun(
    actionId, formValuesRef, consoleDataRef,
    typeof ctx.reviewJobId === 'string' ? ctx.reviewJobId : null,
  );
  const review = useHookReview(run.phase === 'done' ? run.streamed : '');
  const revising = run.revision !== null && run.revision.phase !== 'failed';

  React.useEffect(() => {
    if (STORY_ACTIONS.has(actionId) && activeCampaignName) {
      setFormValues(o => ({ ...o, series: activeCampaignName }));
    }
  }, [actionId, activeCampaignName]);

  React.useEffect(() => {
    // An agent hand-off has no spotlight, so it never asks for scores. The
    // stored runner is read here as well: useRunner starts as "local" until
    // after mount, and that first render used to fire the request anyway.
    if (actionId !== 's-add' || !activeCampaignName || run.handsOff || readRunner() === 'agent') {
      return;
    }
    const partyIds = data.campaigns.find(c => c.name === activeCampaignName)?.currentPartyIds ?? [];
    const partyNames = data.characters
      .filter(c => partyIds.includes(c.id) && c.characterType !== false)
      .map(c => c.title);
    if (partyNames.length === 0) return;
    void fetch('/api/spotlight', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ campaignName: activeCampaignName, characterNames: partyNames }),
    }).then(async (res: Response) => {
      if (!res.ok) return;
      const payload = (await res.json()) as { scores: Record<string, number> };
      setScores(payload.scores ?? {});
    }).catch(() => undefined);
  }, [actionId, activeCampaignName, data.campaigns, data.characters, run.handsOff]);

  const resolvedInputs = React.useMemo((): InputSpec[] => {
    if (actionId !== 's-add') {
      return attachFgu(preset?.inputs ?? [], actionId, formValues.series || activeCampaignName, data);
    }
    const selectedName = formValues.series || activeCampaignName;
    const storyNums = data.stories
      .filter(s => s.campaign === selectedName)
      .map(s => s.storyNumber ?? 0);
    const nextNum = storyNums.length > 0 ? Math.max(...storyNums) + 1 : 1;
    const nextSlot = `${String(nextNum).padStart(3, '0')} — next story`;
    const partyIds = data.campaigns.find(c => c.name === selectedName)?.currentPartyIds ?? [];
    const partyNames = data.characters
      .filter(c => partyIds.includes(c.id) && c.characterType !== false)
      .map(c => c.title);

    const result: InputSpec[] = [];
    for (const inp of preset?.inputs ?? []) {
      if (inp.id === 'series') {
        result.push({ ...inp, kind: 'static' as InputKind });
      } else if (inp.id === 'order') {
        result.push({ ...inp, options: [nextSlot], default: nextSlot });
      } else if (inp.id === 'beats') {
        // Handed off to an agent: the whole party, no cap and no spotlight.
        result.push(run.handsOff
          ? { id: 'party', label: 'Featured characters', kind: 'party' as InputKind, options: partyNames }
          : {
            id: 'spotlight', label: 'Featured characters', kind: 'spotlight' as InputKind,
            options: partyNames, maxFixed: 4, scores: spotlightScores,
          });
        result.push({
          id: 'location', label: 'Location', kind: 'text' as InputKind,
          placeholder: 'Enter location of this session',
        });
        result.push(inp);
      } else {
        result.push(inp);
      }
    }
    return attachFgu(result, actionId, selectedName, data);
  }, [
    actionId, data,
    data.campaigns, data.characters, data.stories, formValues.series,
    activeCampaignName, preset, spotlightScores, run.handsOff,
  ]);

  if (preset === undefined) {
    return <div className="screen-blurb">Unknown action: {actionId}</div>;
  }

  const setField = (id: string, v: string): void => {
    setFormValues(o => ({ ...o, [id]: v }));
  };

  const goBack = (): void => {
    setCtx({ ...ctx, workSeriesAction: null });
  };

  const onAccept = async (): Promise<void> => {
    if (!STORY_ACTIONS.has(actionId) || preset.target === null) {
      setToast({ tag: 'Saved to Drupal', path: preset.target?.path ?? 'campaigns/example/' });
      setTimeout(() => { setToast(null); }, 4200);
      return;
    }
    const fv = formValuesRef.current;
    const cd = consoleDataRef.current;
    // A queued result is saved to the campaign and number it was written for,
    // whatever the form shows now; a story streamed here follows the form.
    const job = run.resultJob;
    const campaign = job?.campaignId
      ? cd.campaigns.find(c => c.id === job.campaignId)
      : cd.campaigns.find(c => c.name === (fv.series || activeCampaignName));
    const campaignName = campaign?.name ?? (fv.series || activeCampaignName);
    if (!campaign?.id) {
      setToast({ tag: 'Error: campaign not found', path: '' });
      setTimeout(() => { setToast(null); }, 4200);
      return;
    }
    const storyNums = cd.stories.filter(s => s.campaign === campaignName).map(s => s.storyNumber ?? 0);
    const nextNum = job?.storyNumber ?? (storyNums.length > 0 ? Math.max(...storyNums) + 1 : 1);
    const storyTitle = extractStoryTitle(review.story, `Session ${nextNum}`);
    setAccepting(true);
    try {
      const res = await fetch('/api/create-story', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campaignId: campaign.id,
          title: storyTitle,
          body: review.story,
          hooks: review.kept,
          storyNumber: nextNum,
          sessionDate: new Date().toISOString().slice(0, 10),
        }),
      });
      if (!res.ok) {
        const errText = await res.text();
        setToast({ tag: `Error: ${errText}`, path: '' });
        setTimeout(() => { setToast(null); }, 4200);
      } else {
        const story = (await res.json()) as { id: string; title: string; path: string | null };
        // Mark the queued result saved so the activity bar stops offering it.
        if (job !== null) await resolveJob(job.id, true).catch(() => undefined);
        setToast({ tag: `Saved: ${storyTitle}`, path: story.path ?? `campaigns/${campaignName}/` });
        void refreshAndReload(2000);
      }
    } catch (err: unknown) {
      setToast({ tag: `Error: ${String(err)}`, path: '' });
      setTimeout(() => { setToast(null); }, 4200);
    } finally {
      setAccepting(false);
    }
  };

  const stepClass = (id: 'setup' | 'stream' | 'result'): string => {
    if (run.phase === 'setup') return id === 'setup' ? 'is-active' : '';
    if (run.phase === 'running') {
      if (id === 'setup') return 'is-done';
      if (id === 'stream') return 'is-active';
      return '';
    }
    if (id === 'setup') return 'is-done';
    if (id === 'stream') return 'is-done';
    return 'is-active';
  };

  return (
    <div className="screen-aiaction">
      <div className="action-back-row">
        <button type="button" className="action-back" onClick={goBack}>
          <Icon name="chevronLeft" size={11} /> Back to series workspace
        </button>
        <span className="action-entry-pip">
          <span className="dot" />
          Opened from {entry === 'session' ? 'Session Reader - End of chronicle' : 'Series workspace'}
        </span>
      </div>

      <header className="screen-head" style={{ marginBottom: 12, paddingBottom: 10 }}>
        <div>
          <span className="reader-eyebrow">
            {preset.group} <AiTag />
          </span>
          <h2>
            {preset.label}
            {preset.slow === true && <SlowTag />}
          </h2>
          <p className="screen-blurb">{preset.blurb}</p>
        </div>
      </header>

      <div className="ai-forge">
        <div className="forge-stepper">
          <div className={`forge-step ${stepClass('setup')}`}><span className="num">1</span> Setup</div>
          <div className="step-rule" />
          <div className={`forge-step ${stepClass('stream')}`}><span className="num">2</span> Generate</div>
          <div className="step-rule" />
          <div className={`forge-step ${stepClass('result')}`}><span className="num">3</span> Review &amp; accept</div>
        </div>

        <div className="forge-canvas">
          {run.phase === 'setup' && (
            <div className="forge-setup">
              <span className="reader-eyebrow">Step 1 &middot; {preset.group}</span>
              <h3>{preset.label}</h3>
              <p className="forge-blurb">{preset.blurb}</p>

              {resolvedInputs.map(inp => (
                <div key={inp.id} className="ai-form-row">
                  <label>{inp.label}</label>
                  <AiFormControl
                    input={inp}
                    value={formValues[inp.id]}
                    onChange={v => { setField(inp.id, v); }}
                  />
                </div>
              ))}

              <dl className="ai-model-readout" style={{ marginTop: 8 }}>
                {preset.model.name !== '' && <><dt>Model</dt><dd>{preset.model.name}</dd></>}
                <dt>Task</dt><dd><em>{preset.model.task}</em></dd>
                {preset.target !== null && (
                  <><dt>Lands as</dt><dd>
                    {preset.target.kind}
                    {!STORY_ACTIONS.has(actionId) && <> &middot; <span className="mono">{preset.target.path}</span></>}
                  </dd></>
                )}
              </dl>

              {run.errorMsg !== null && (
                <div className="ai-result-error">
                  <h4>Generation failed</h4>
                  <p className="mono">{run.errorMsg}</p>
                </div>
              )}

              <div className="forge-launch">
                <p className="ai-form-tip" style={{ margin: 0 }}>
                  The model is chosen automatically by task. Result is not saved until you accept it.
                </p>
                <button type="button" className="ai-run-btn" onClick={run.requestStart}>
                  <Icon name="sparkle" size={12} /> {run.handsOff ? `Hand off to ${AGENT_NAME}` : 'Forge'}
                </button>
              </div>
            </div>
          )}

          {run.phase === 'running' && (
            <div className="forge-stream">
              <div className="forge-stream-body">
                {run.handoff !== null
                  ? <HandoffWaiting handoff={run.handoff} />
                  : <AiStreamBody text={run.streamed} caret />}
              </div>
              <aside className="forge-meter">
                <h4>Live</h4>
                <div className="meter-row">
                  <span className="meter-label">Progress</span>
                  <div className="meter-progress">
                    <span className="meter-progress-fill" style={{ width: `${Math.round(run.progress * 100)}%` }} />
                  </div>
                  <span className="meter-sub">{Math.round(run.progress * 100)}% &middot; {run.elapsed.toFixed(1)}s</span>
                </div>
                <div className="meter-row">
                  <span className="meter-label">Tokens</span>
                  <span className="meter-val">{run.tokens.toLocaleString()}</span>
                  <span className="meter-sub">{run.tokensPerSec}/s</span>
                </div>
                <div className="meter-row">
                  <span className="meter-label">Model</span>
                  <span className="meter-sub" style={{ color: 'var(--color-gold-bright)', fontSize: 12 }}>
                    {preset.model.name}
                  </span>
                </div>
                <h4 style={{ marginTop: 6 }}>Events</h4>
                <ul className="meter-events">
                  {run.events.length === 0 && (
                    <li style={{ fontStyle: 'italic' }}><span className="t">—</span> waiting on first token...</li>
                  )}
                  {run.events.map((ev, i) => (
                    <li key={i}><span className="t">{ev.t}</span>{ev.msg}</li>
                  ))}
                </ul>
                <button type="button" className="meter-cancel" onClick={run.cancel}>Cancel run</button>
              </aside>
            </div>
          )}

          {run.phase === 'done' && (
            <div className="forge-artifact">
              <header className="forge-artifact-head">
                <div>
                  <span className="reader-eyebrow">Step 3 &middot; Ready to review</span>
                  <h3>{preset.label}</h3>
                  <div className="forge-artifact-meta">
                    <span><b>{run.tokens.toLocaleString()}</b> tokens</span>
                    <span><b>{run.elapsed.toFixed(1)}s</b> elapsed</span>
                    <span>model &middot; <b>{preset.model.name}</b></span>
                    {preset.target !== null && <span>target &middot; <b>{preset.target.kind}</b></span>}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <button type="button" className="ghost-btn ghost-small" onClick={run.reset}>Edit inputs</button>
                </div>
              </header>
              <div className="forge-artifact-body">
                <AiStreamBody text={review.story} caret={false} />
                <HookReview review={review} />
                <AskForChanges run={run} />
              </div>
              <div className="ai-result-foot">
                <div className="ai-result-foot-left">
                  <span className="ai-result-foot-target">
                    {preset.target !== null
                      ? <>Will save as <b>{preset.target.kind}</b>{STORY_ACTIONS.has(actionId) ? <> &middot; {formValues.series || activeCampaignName}</> : <> &middot; <span className="mono">{preset.target.path}</span></>}</>
                      : 'Consult-only — not saved to Drupal'}
                  </span>
                  <span className="ai-result-foot-hint">
                    {preset.target !== null
                      ? 'Discard to throw it away. Accept to push to Drupal and add to the chronicle.'
                      : 'You can copy this into your notes.'}
                  </span>
                </div>
                <div className="ai-result-foot-right">
                  <button type="button" className="ghost-btn" onClick={run.discard}>Discard</button>
                  <button type="button" className="ghost-btn" onClick={run.requestStart} disabled={revising}>
                    <Icon name="sparkle" size={11} /> Regenerate
                  </button>
                  {preset.target !== null && (
                    <button
                      type="button"
                      className="ai-accept-btn"
                      onClick={() => { void onAccept(); }}
                      disabled={accepting || revising || !review.story.trim()}
                    >
                      {accepting ? <Spinner /> : <Icon name="plus" size={11} />}
                      {accepting ? ' Saving…' : ' Accept & save'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <HandoffConfirm run={run} />

      {toast !== null && (
        <div className="ai-toast">
          <span className="toast-tag">&#10003; {toast.tag}</span>
          <span className="toast-path">{toast.path}</span>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────
   AiActionScreen — dispatcher (chooses variant from ctx.aiLayout)
───────────────────────────────────────────────────────────── */

export function AiActionScreen({ ctx, setCtx }: ScreenProps): React.ReactElement {
  const actionId = (ctx.workSeriesAction as string | undefined) ?? 's-session';
  const variant = (ctx.aiLayout as string | undefined) ?? 'workbench';
  const entry = (ctx._entryFrom as string | undefined) ?? 'workspace';

  if (variant === 'forge') {
    return <AiActionForge actionId={actionId} ctx={ctx} setCtx={setCtx} entry={entry} />;
  }
  return <AiActionWorkbench actionId={actionId} ctx={ctx} setCtx={setCtx} entry={entry} />;
}
