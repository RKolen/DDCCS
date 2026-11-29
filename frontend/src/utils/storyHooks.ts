/**
 * Proposed plot hooks: plot decisions a story writer made that the beats did
 * not, returned beside the story instead of becoming canon unseen.
 *
 * The prompt asks the writer to end with a `PROPOSED HOOKS:` line followed by
 * one `- hook` line per decision. The console splits that section off, shows
 * each hook in review to keep or drop, and saves the kept ones to the story's
 * field_story_hooks. The story body is saved without the section.
 */

/** The line that opens the hooks section, as the prompt asks for it. */
export const HOOKS_MARKER = 'PROPOSED HOOKS:';

/**
 * The marker line, tolerating what models add around it: heading hashes, bold
 * asterisks, a missing colon, other letter case.
 */
const MARKER_LINE = /^[ \t]*(?:#+[ \t]*)?\**[ \t]*proposed hooks[ \t]*:?[ \t]*\**[ \t]*$/im;

/** A list item: "-", "*", "+" or "1." then the hook. */
const ITEM_LINE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(.+?)[ \t]*$/;

/** Answers a writer gives when it made no plot decisions. */
const NONE_ANSWERS = new Set(['none', 'none.', 'n/a', 'no hooks', 'no hooks.']);

export interface StoryWithHooks {
  /** The story text, without the hooks section. */
  story: string;
  /** The proposed hooks, in the order written. */
  hooks: string[];
}

/**
 * Split a generated story into its text and its proposed hooks.
 *
 * Uses the last marker line, so a story that happens to say "proposed hooks"
 * in its own text keeps it. Text without a marker is all story.
 *
 * @param text The generated text, as the writer returned it.
 * @returns The story and the hooks.
 */
export function splitStoryHooks(text: string): StoryWithHooks {
  const matches = [...text.matchAll(new RegExp(MARKER_LINE.source, 'gim'))];
  const last = matches.length > 0 ? matches[matches.length - 1] : undefined;
  if (last?.index === undefined) return { story: text.trim(), hooks: [] };

  const story = text.slice(0, last.index).replace(/\s*(?:-{3,}|\*{3,})\s*$/, '').trim();
  const hooks = text
    .slice(last.index + last[0].length)
    .split('\n')
    .map(line => ITEM_LINE.exec(line)?.[1]?.replace(/^\*\*(.+)\*\*$/, '$1').trim() ?? '')
    .filter(hook => hook !== '' && !NONE_ANSWERS.has(hook.toLowerCase()));
  return { story, hooks };
}

/**
 * The prompt lines that ask for the hooks section.
 *
 * @returns The instruction, one string per line.
 */
export function hooksInstruction(): string[] {
  return [
    'Where the beats leave a plot gap - an assignment, a motive, a new NPC, a reveal, a place\'s ' +
    'significance - you may fill it, but list every such decision as a proposed hook so the DM can ' +
    'decide what becomes canon. Also list any new lore or behaviour that a cryptic hint implies.',
    `After the story, add a line reading exactly "${HOOKS_MARKER}" followed by one line per hook, ` +
    'each starting with "- " and stated in one sentence. If you made no such decisions, leave the ' +
    'section out.',
  ];
}
