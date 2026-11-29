/**
 * Find the NPCs on record that a story's beats mention by name.
 *
 * The story writer otherwise portrays a named NPC from the beats alone, so a
 * recurring NPC's pronouns, role and manner are guessed. Matching runs on the
 * console's character list, so it costs no request.
 */

import type { DrupalCharacter } from '../components/console/ConsoleContext';
import type { NpcRecord } from './storyPrompt';

/** Most NPC records one prompt carries; beats rarely name more. */
const MAX_NPCS = 8;

/** Prose personality is clipped to this many characters per NPC. */
const PERSONALITY_CHARS = 300;

/** Shorter name parts match too many ordinary words. */
const MIN_NAME_LENGTH = 3;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The names an NPC may be mentioned by: the full title, the first name and
 * the nickname. Matching is case-sensitive, so a name that is also a word
 * ("Will") only matches when capitalised.
 */
function namesFor(c: DrupalCharacter): string[] {
  return [c.title, c.firstName, c.nickname]
    .filter((n): n is string => typeof n === 'string' && n.trim().length >= MIN_NAME_LENGTH)
    .map(n => n.trim());
}

function mentions(text: string, name: string): boolean {
  return new RegExp(`(^|[^\\p{L}])${escapeRegExp(name)}($|[^\\p{L}])`, 'u').test(text);
}

function clip(text: string | null, limit: number): string | null {
  const t = text?.trim();
  if (!t) return null;
  return t.length <= limit ? t : `${t.slice(0, limit).replace(/\s+\S*$/, '')}...`;
}

/**
 * Return the records of NPCs the beats name, in the campaign or unassigned.
 *
 * @param beats        The story beats as typed.
 * @param characters   Every character the console loaded (PCs and NPCs).
 * @param campaignName The campaign the story belongs to.
 * @returns At most MAX_NPCS records, in roster order.
 */
export function npcsNamedIn(
  beats: string,
  characters: DrupalCharacter[],
  campaignName: string,
): NpcRecord[] {
  if (!beats.trim()) return [];
  return characters
    .filter(c => c.characterType === false)
    .filter(c => c.campaign === null || c.campaign === campaignName)
    .filter(c => namesFor(c).some(name => mentions(beats, name)))
    .slice(0, MAX_NPCS)
    .map(c => ({
      name: c.title,
      role: c.role ?? null,
      pronouns: c.pronouns,
      species: c.species,
      personalityTraits: c.personalityTraits,
      keyTraits: c.keyTraits.map(t => t.name),
      personality: clip(c.personality, PERSONALITY_CHARS),
    }));
}
