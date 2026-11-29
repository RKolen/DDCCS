/**
 * Story-generation prompt building, shared by the streaming and queued paths.
 *
 * `generate-story.ts` streams a story to the console; `generate-story-text.ts`
 * produces the same story in one non-streaming call for the queued job, which
 * has no browser to stream to. Both must build the identical prompt, so it
 * lives here rather than in either endpoint.
 */

import { hooksInstruction } from './storyHooks';

export interface PartyMember {
  name: string;
  characterClass: string | null;
  role: string | null;
  pronouns: string | null;
  species: string | null;
  lineage: string | null;
  background: string | null;
  bonds: string[];
  personalityTraits: string[];
  majorPlotActions: string[];
  /** Licence to drop cryptic hints about others' secrets (field_cryptic_insight). */
  crypticInsight?: boolean;
}

/**
 * An NPC on record whom the beats name, so the writer portrays them from their
 * record instead of inventing them from the beats alone.
 */
export interface NpcRecord {
  name: string;
  role: string | null;
  pronouns: string | null;
  species: string | null;
  personalityTraits: string[];
  keyTraits: string[];
  /** Prose summary, already clipped to a short length. */
  personality: string | null;
}

export interface GenerateStoryBody {
  campaignName: string;
  campaignId: string;
  beats: string;
  length: string;
  pov: string;
  storyNumber: number;
  partyNames: string[];
  partyMembers?: PartyMember[];
  /** NPCs on record that the beats mention by name. */
  npcs?: NpcRecord[];
  /** Combat to narrative's style: Tight, Cinematic or Pulpy. */
  style?: string;
  location?: string;
  recentStoryTitles: string[];
}

export function targetWords(length: string): number {
  if (length.includes('800')) return 800;
  if (length.includes('1600')) return 1600;
  return 3000;
}

function buildMemberBlock(m: PartyMember): string {
  const speciesPart = [m.lineage, m.species].filter(Boolean).join(' ');
  const classPart = [speciesPart || null, m.characterClass].filter(Boolean).join(' ');
  const header = [m.name, classPart || null, m.role || null, m.pronouns ? `(${m.pronouns})` : null]
    .filter(Boolean).join(' · ');

  const lines = [header];
  if (m.background) lines.push(`  Background: ${m.background}`);
  if (m.personalityTraits.length > 0) lines.push(`  Traits: ${m.personalityTraits.join(', ')}`);
  if (m.bonds.length > 0) lines.push(`  Bonds: ${m.bonds.join(', ')}`);
  if (m.majorPlotActions.length > 0) lines.push(`  Current goals: ${m.majorPlotActions.join(', ')}`);
  return lines.join('\n');
}

function buildPartyLine(body: GenerateStoryBody): string {
  if (body.partyMembers && body.partyMembers.length > 0) {
    const blocks = body.partyMembers.map(buildMemberBlock).join('\n\n');
    return `Characters featured this session (${body.partyMembers.length}):\n\n${blocks}`;
  }
  if (body.partyNames.length > 0) {
    return `Characters featured this session: ${body.partyNames.join(', ')}.`;
  }
  return 'Party composition unknown.';
}

function buildNpcBlock(n: NpcRecord): string {
  const header = [n.name, n.species, n.role, n.pronouns ? `(${n.pronouns})` : null]
    .filter(Boolean).join(' · ');
  const lines = [header];
  if (n.personalityTraits.length > 0) lines.push(`  Traits: ${n.personalityTraits.join(', ')}`);
  if (n.keyTraits.length > 0) lines.push(`  Key traits: ${n.keyTraits.join(', ')}`);
  if (n.personality) lines.push(`  Personality: ${n.personality}`);
  return lines.join('\n');
}

function buildNpcLine(body: GenerateStoryBody): string {
  const npcs = body.npcs ?? [];
  if (npcs.length === 0) return '';
  return `NPCs on record that the beats mention (portray them from these records):\n\n${npcs.map(buildNpcBlock).join('\n\n')}`;
}

/**
 * The rules on what the writer may make up.
 *
 * Named characters and named places get nothing beyond their records: a vague
 * bond in a record became a named wife and child once, which then reads as
 * canon. Knowledge stays in character too, except for characters whose record
 * grants cryptic insight - they may hint, and a hint establishes no fact.
 */
/** An imported FGU beat sheet opens with its session line. */
const BEAT_SHEET_HEADER = /^SESSION \d{4}-\d{2}-\d{2}\s*$/m;

/** Style choices for Combat to narrative, as an instruction. */
const STYLE_LINES: Record<string, string> = {
  Tight: 'Keep the prose tight and fast: short paragraphs, clear action, little ornament.',
  Cinematic: 'Make it cinematic: vivid staging, momentum and a sense of scale.',
  Pulpy: 'Make it pulpy: bold, punchy, larger-than-life heroics.',
};

/**
 * The rule for a story written from what happened at the table.
 *
 * An imported beat sheet is the game log: the writer may decide how a blow
 * lands, never whether it did, who fell or who won.
 */
function buildFidelityRules(body: GenerateStoryBody): string[] {
  if (!BEAT_SHEET_HEADER.test(body.beats)) return [];
  return [
    'The beats are the game log of what happened at the table. The outcomes are fixed: who acted, ' +
    'who hit and who missed, who was hurt, who fell and who won must match the beats exactly. ' +
    'Invent how things happen, never whether they happen, and add no combatants, spells or items ' +
    'that are not in the beats. Do not mention dice, numbers, rounds or game terms in the prose.',
  ];
}

function buildInventionRules(body: GenerateStoryBody): string[] {
  const rules = [
    'Stay true to the records above. Do not invent family members, past events, relationships or ' +
    'history for the named characters and NPCs beyond what is given; where a record is silent, stay ' +
    'vague. Unnamed extras, passers-by and scenery are fine.',
    'Do not invent named places, streets, organisations or officials beyond those given here or in ' +
    'the setting\'s published lore; describe anything else in general, unnamed terms.',
    'Characters know only what they could plausibly know. No one states another character\'s secrets, ' +
    'hidden nature or private history.',
  ];
  const seers = (body.partyMembers ?? []).filter(m => m.crypticInsight).map(m => m.name);
  if (seers.length > 0) {
    rules.push(
      `Exception: ${seers.join(', ')} may drop cryptic hints about others' secrets and mysteries - an ` +
      'oblique remark that unsettles or intrigues. A hint never states a concrete fact, and no one else ' +
      'has this licence.',
    );
  }
  return rules;
}

export function buildPrompt(body: GenerateStoryBody): string {
  const words = targetWords(body.length);
  const partyLine = buildPartyLine(body);
  const npcLine = buildNpcLine(body);
  const locationLine = body.location?.trim()
    ? `Setting for this session: ${body.location.trim()}.`
    : '';
  const contextLine = body.recentStoryTitles.length > 0
    ? `Previous sessions in this campaign: ${body.recentStoryTitles.join('; ')}.`
    : '';
  const povLine =
    body.pov === 'Per-character' ? 'Write from a rotating close third-person perspective, one character per scene.' :
      body.pov === 'DM voice' ? 'Write in DM voice — present tense, directed at the players as "you".' :
        'Write in omniscient third-person narrator voice.';

  const lines = [
    `You are a D&D session narrative writer. Write a ${words}-word story for session ${body.storyNumber} of the campaign "${body.campaignName}".`,
    '',
    partyLine,
  ];
  if (npcLine) lines.push('', npcLine, '');
  if (locationLine) lines.push(locationLine);
  if (contextLine) lines.push(contextLine);
  lines.push('', povLine);
  const styleLine = body.style ? STYLE_LINES[body.style] : undefined;
  if (styleLine) lines.push(styleLine);
  lines.push('');
  lines.push(
    'Use the following story beats as your structure (cover all of them):',
    body.beats,
    '',
    ...buildFidelityRules(body),
    ...buildInventionRules(body),
    '',
    ...hooksInstruction(),
    '',
    'Write a compelling, immersive narrative in the style of high fantasy literary fiction. ' +
    'Use markdown headers (### Heading) to separate major scene breaks. ' +
    'Bold character names on first appearance in each scene (**Name**). ' +
    'Italicise in-world proper nouns (*name*). ' +
    'Do not include a title at the top — begin the narrative directly with the first scene. ' +
    `Target approximately ${words} words. Do not cut off mid-sentence.`,
    '/no_think',
  );

  return lines.join('\n');
}
