/**
 * The brief a handed-off portrait or scene is drawn from.
 *
 * ComfyUI is not on this path, so the brief is prose: who is in frame, where
 * they stand, and which portraits to treat as a hint. It does not carry a
 * pose skeleton, a region mask, a seed, or an IPAdapter weight.
 */

import {
  ANGLE_OPTIONS, FACING_OPTIONS, POSE_OPTIONS, SHOT_OPTIONS, TIME_OPTIONS,
} from './storyImage';

/** One portrait the image tool may look at. A hint, not a locked face. */
export interface ImageReference {
  name: string;
  url:  string;
  /** Empty when the record does not name one. Printed on the file, and used to keep similar faces apart. */
  species?: string;
  lineage?: string;
}

/** What the hand-off prompt route returns for an image job, besides length. */
export interface ImageHandoff {
  prompt:      string;
  result:      Record<string, unknown>;
  references:  ImageReference[];
}

/** Job type plugin ids this builder knows. */
export const PORTRAIT_JOB = 'dnd_portrait';
export const ILLUSTRATION_JOB = 'dnd_story_illustration';

/** Marker stored on an image result so review does not describe a ComfyUI run. */
const AGENT = 'agent';

/**
 * Caption terms shared with the Stable Diffusion negatives.
 *
 * The agent image tool has no separate negative channel, so the claim
 * prompt carries the same ban. A scene title drawn as a subtitle is what
 * these words are there to stop.
 */
const CAPTION_NEGATIVE = 'subtitle, title, caption, caption bar, lettering, watermark, signature';

/**
 * Species that read as a different height, longest name first so "half-orc"
 * is not also matched as "orc". Phrases only: this path has no pixel box.
 */
const HEIGHT_PHRASES: ReadonlyArray<readonly [string, string]> = [
  ['half-orc', 'about a head taller than a human'],
  ['dragonborn', 'about a head and shoulders taller than a human'],
  ['goliath', 'about a third taller than a human'],
  ['firbolg', 'about a third taller than a human'],
  ['centaur', 'about a third taller than a human'],
  ['halfling', 'a short adult, about three-fifths the height of a human, not a child'],
  ['kobold', 'a short adult, a little over half the height of a human, not a child'],
  ['gnome', 'a short adult, about three-fifths the height of a human, not a child'],
  ['goblin', 'a short adult, about three-fifths the height of a human, not a child'],
  ['dwarf', 'a short adult, about three-quarters the height of a human, not a child'],
  ['orc', 'a head taller than a human'],
];

/** Where the eyes go, when the operator set it. Empty leaves the excerpt. */
const GAZE_PHRASES: Readonly<Record<string, string>> = {
  at: 'looking at the others',
  past: 'looking past the others, not at their faces',
  away: 'looking away from the others',
};

/**
 * Read a trimmed string, or empty when the value is not one.
 *
 * @param value Anything a job payload might hold.
 * @returns The trimmed string, or empty.
 */
function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Rewrite placement words that would leave a listed person out of the picture.
 *
 * The cast list is who is drawn. A story line about lingering behind is
 * rewritten before the prompt is built, and the same line always rewrites
 * the same way.
 *
 * @param excerpt The story sentences for this moment.
 * @returns The excerpt with those placements kept in the group.
 */
function keptInGroup(excerpt: string): string {
  return excerpt
    .replace(
      /\b(?:lingers?|remains?|stays?|waits?|hangs)\s+(?:just\s+)?(?:far\s+enough\s+)?behind(?:\s+to\s+remain\s+inconspicuous)?\b/gi,
      'stands with the group',
    )
    .replace(/\bjust far enough behind\b/gi, 'with the group')
    .replace(/\binconspicuous\b/gi, 'among the others');
}

/**
 * Read a finite number, or null.
 *
 * @param value Anything a job payload might hold.
 * @returns The number, or null.
 */
function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * The label a staging option shows, when the value is one of the known ones.
 *
 * @param options The option list.
 * @param value The stored value.
 * @returns The label, or empty when the value is blank or unknown.
 */
function label(options: ReadonlyArray<{ value: string; label: string }>, value: string): string {
  if (value === '') return '';
  return options.find(option => option.value === value)?.label ?? '';
}

/**
 * A height phrase for a species named in the text, or empty.
 *
 * @param description Appearance tags, or a species field.
 * @returns The phrase, or empty when no listed species is named.
 */
function heightPhrase(description: string): string {
  const haystack = description.toLowerCase();
  const found = HEIGHT_PHRASES.find(([name]) => haystack.includes(name));
  return found ? found[1] : '';
}

/**
 * Where one figure stands, in words. Lateral is 0 at the left edge and 1 at
 * the right; depth 1 is the foreground and larger is further back.
 *
 * @param lateral Position across the frame.
 * @param depth Position away from the viewer.
 * @returns A short place, such as "left foreground".
 */
function place(lateral: number | null, depth: number | null): string {
  const side = lateral === null ? ''
    : lateral < 0.34 ? 'left'
    : lateral > 0.66 ? 'right'
    : 'centre';
  const distance = depth === null ? ''
    : depth <= 1.4 ? 'foreground'
    : depth >= 2.2 ? 'further back'
    : 'middle distance';
  return [side, distance].filter(Boolean).join(' ');
}

/**
 * One person, as a sentence. Dragged joints are ignored: nothing here can
 * pin a wrist.
 *
 * @param person One in-frame person from the job payload.
 * @param placement Their staging row, when the canvas sent one.
 * @param includePlace Whether left/right and depth are part of the sentence.
 * @returns The sentence, or empty when they have no name.
 */
function personSentence(
  person: Record<string, unknown>,
  placement: Record<string, unknown> | undefined,
  includePlace = true,
): string {
  const name = text(person.name);
  if (name === '') return '';
  const pose = label(POSE_OPTIONS, text(placement?.pose));
  const facing = label(FACING_OPTIONS, text(placement?.facing));
  const toward = text(placement?.toward);
  const turned = facing !== '' && (toward === 'left' || toward === 'right')
    ? `turned to the ${toward}`
    : '';
  const stood = includePlace ? place(number(placement?.lateral), number(placement?.depth)) : '';
  const species = text(person.species);
  const lineage = text(person.lineage);
  const height = heightPhrase([species, lineage].join(' '));
  const sex = text(person.gender);
  const role = text(person.character_class);
  const action = text(person.action);
  const gaze = GAZE_PHRASES[text(person.gaze)] ?? '';
  const traits = [stood, pose, facing, turned].filter(Boolean).join(', ');
  const lines = [`${name}${traits === '' ? '' : `, ${traits}`}.`];
  if (species !== '') lines.push(`Species: ${species}.`);
  if (lineage !== '') lines.push(`Lineage: ${lineage}.`);
  const skin = text(person.skin);
  if (skin !== '') lines.push(`Skin: ${skin}.`);
  const hair = text(person.hair);
  if (hair !== '') lines.push(`Hair: ${hair}.`);
  if (height !== '') lines.push(`Height: ${height}.`);
  if (sex !== '') lines.push(`Sex: ${sex}.`);
  if (role !== '') lines.push(`Class: ${role}.`);
  if (action !== '') lines.push(`Doing: ${action}.`);
  if (gaze !== '') lines.push(`Gaze: ${gaze}.`);
  return lines.join(' ');
}

/**
 * Portraits the operator marked for likeness.
 *
 * @param people The in-frame people.
 * @returns One reference per marked portrait URL.
 */
function likenessReferences(people: unknown[]): ImageReference[] {
  const references: ImageReference[] = [];
  for (const person of people) {
    if (!person || typeof person !== 'object') continue;
    const row = person as Record<string, unknown>;
    const url = text(row.portrait_url);
    const marked = row.use_likeness === true && url !== '';
    if (!marked) continue;
    references.push({
      name: text(row.name) || 'a character',
      url,
      species: text(row.species),
      lineage: text(row.lineage),
    });
  }
  return references;
}

/**
 * The review line for a picture an agent drew.
 *
 * @param names Portraits that were handed over as references.
 * @returns The sentence the review screen shows.
 */
export function agentImageReviewLine(names: readonly string[]): string {
  const kept = names.map(name => name.trim()).filter(Boolean);
  if (kept.length === 0) return 'Drawn from the character record. No portrait reference.';
  const listed = kept.length === 1 ? kept[0]
    : `${kept.slice(0, -1).join(', ')} and ${kept[kept.length - 1]}`;
  return `Portraits of ${listed} were the faces to follow. They do not set height or clothes.`;
}

/**
 * Build the hand-off brief for a portrait job.
 *
 * @param request The job payload.
 * @returns The brief, or an error message when the request is unusable.
 */
export function portraitBrief(request: Record<string, unknown>): ImageHandoff | string {
  const characterId = text(request.characterId);
  if (characterId === '') return 'The portrait request has no character.';
  const name = text(request.name) || 'the character';
  const profile = request.profile && typeof request.profile === 'object'
    ? request.profile as Record<string, unknown>
    : {};
  const species = text(profile.species);
  const details = [
    species && `Species: ${species}.`,
    text(profile.lineage) && `Lineage: ${text(profile.lineage)}.`,
    text(profile.skin) && `Skin: ${text(profile.skin)}.`,
    text(profile.hair) && `Hair: ${text(profile.hair)}.`,
    text(profile.gender) && `Sex: ${text(profile.gender)}.`,
    text(profile.character_class) && `Class: ${text(profile.character_class)}.`,
    text(profile.pronouns) && `Pronouns: ${text(profile.pronouns)}.`,
    text(profile.background) && `Background: ${text(profile.background)}.`,
    heightPhrase(species) && `${name} is ${heightPhrase(species)}.`,
  ].filter(Boolean);
  const url = text(request.referenceImageUrl);
  const references = url === '' ? [] : [{
    name,
    url,
    species,
    lineage: text(profile.lineage),
  }];
  const prompt = [
    'Draw one character portrait. Aspect ratio 3:4.',
    'Use the fields below and the portrait file. There is no image-prompt note.',
    '',
    `Subject: ${name}.`,
    ...details,
    '',
    'One person. Do not draw a skeleton or a diagram.',
    ...(references.length > 0
      ? [
        'A portrait file is this person\'s head. Draw that person.',
        'Horns, ears, and skin are part of the head.',
        'Pass that file to the image tool. It does not change species or height.',
      ]
      : ['No portrait file was listed. Draw from the fields above. Do not invent features.']),
    '',
    `Negative: ${CAPTION_NEGATIVE}.`,
  ].join('\n');

  return {
    prompt,
    references,
    result: {
      characterId,
      alt: `Portrait of ${name}`,
      seed: null,
      usedReference: false,
      review: 'pending',
      generator: AGENT,
      referenceNames: references.map(reference => reference.name),
    },
  };
}

/**
 * Build the hand-off brief for a story-scene job.
 *
 * @param request The job payload.
 * @returns The brief, or an error message when the request is unusable.
 */
export function sceneBrief(request: Record<string, unknown>): ImageHandoff | string {
  const storyId = text(request.storyId);
  if (storyId === '') return 'The scene request has no story.';
  const excerpt = text(request.excerpt);
  if (excerpt === '') return 'The scene request has no excerpt.';
  const title = text(request.title) || 'the scene';
  const people = Array.isArray(request.people) ? request.people : [];
  const placements = Array.isArray(request.placements) ? request.placements : [];
  const byName = new Map<string, Record<string, unknown>>();
  for (const row of placements) {
    if (!row || typeof row !== 'object') continue;
    const placement = row as Record<string, unknown>;
    const name = text(placement.name);
    if (name !== '') byName.set(name, placement);
  }
  const includePlace = request.staged !== false;
  const rows = people
    .filter((person): person is Record<string, unknown> => !!person && typeof person === 'object');
  const figures = rows
    .map(person => personSentence(person, byName.get(text(person.name)), includePlace))
    .filter(Boolean);
  const scaled = rows.some(person => heightPhrase(
    [text(person.species), text(person.lineage)].join(' '),
  ) !== '');
  const references = likenessReferences(people);
  const campaign = text(request.campaignName);
  const storyName = text(request.storyTitle);
  const opening = text(request.opening);
  const moment = text(request.oneLine);
  const setting = text(request.setting);
  const mood = text(request.mood);
  const time = label(TIME_OPTIONS, text(request.time));
  const shot = label(SHOT_OPTIONS, text(request.shot)) || 'Full';
  const angle = label(ANGLE_OPTIONS, text(request.angle));
  const framing = [`Shot: ${shot}.${angle === '' ? '' : ` Camera: ${angle}.`}`];
  if (campaign !== '') framing.push(`Campaign: ${campaign}.`);
  if (setting !== '') {
    framing.push(`Setting hint: ${setting}. A place named in the excerpt wins over this.`);
  }
  if (time !== '') framing.push(`Time of day: ${time}. Draw that light.`);
  else {
    framing.push('Time of day comes from the story.');
    framing.push('If it is dusk, evening, or night, draw that light. Do not default to daylight.');
  }
  if (mood !== '') framing.push(`Mood: ${mood}.`);
  const cast = figures.length === 0
    ? ['Who is in frame is not listed. Do not invent named people.']
    : [
      `Who is in frame (${rows.length}). Draw each of these people once, and nobody else:`,
      ...figures.map(figure => `- ${figure}`),
      'A blank pose means the excerpt decides what they are doing.',
      'A blank gaze means the excerpt decides who looks where.',
      'Someone addressing the group faces them. That is not invented eye contact.',
      'Looking past the others means the eyes go beyond the group, not onto a face.',
      'Species, lineage, and sex above are the character record.',
      'The references command prints that name and species on each portrait file.',
      'Pass this prompt to the image tool unchanged. Do not describe anyone yourself.',
      ...(scaled
        ? ['Stand them on the same ground and draw the listed heights.',
          'A short height is a short adult, not a child.',
          'A portrait file does not set that height. Do not make them the same size.']
        : []),
    ];
  const hint = references.length === 0
    ? [
      'No portrait files were listed. Draw from the species, lineage, and sex above.',
      'Do not invent hair, clothes, or a face.',
    ]
    : [
      'Run references and pass every path it prints, in that order.',
      'Each file is that person\'s head, with their name printed under it.',
      'Draw that person. Horns, ears, and skin are part of the head.',
      'It prints at most five files. A human, an elf, and a tiefling each get',
      'their own file when there is room. A shared file lists its people left',
      'to right in the order of that file\'s name.',
      'Do not pass any other portrait. A file does not change species, sex, or height.',
      'Do not draw this picture without those files.',
    ];
  const lookup = campaign === ''
    ? 'python -m src.handoff lore "<place>"'
    : `python -m src.handoff lore "<place>" --campaign "${campaign}"`;
  const place = [
    ...(storyName !== '' ? [`Story: ${storyName}.`] : []),
    ...(opening !== '' ? [`Opening: ${opening}`] : []),
    ...(moment !== '' ? [`Moment: ${moment}`] : []),
  ];
  const prompt = [
    'Draw one scene. Aspect ratio 16:9. One picture.',
    'Do not split the cast into separate pictures, and do not draw a skeleton.',
    'The excerpt decides the action and who looks at whom.',
    'Someone who speaks to the group, catches them, or addresses them',
    'faces them, body and eyes. That is the scene, not invented eye contact.',
    'A person who approaches is still approaching: the others are not turned',
    'to watch them unless the excerpt says they look.',
    'If they are walking, they walk as a group. Do not march them past the',
    'camera in single file, and do not turn every face into a small profile.',
    'The place and the hour may be in the story title, the opening, or the',
    'moment line. The excerpt often does not repeat them. Look that place up,',
    'and any place the excerpt names:',
    lookup,
    'Draw the place that lookup describes. A city stays a city.',
    'Do not replace it with a forest clearing or any other stock landscape.',
    'When the lookup has nothing, keep the place general.',
    '',
    ...place,
    ...(place.length > 0 ? [''] : []),
    ...framing,
    '',
    'Excerpt:',
    keptInGroup(excerpt),
    '',
    ...cast,
    '',
    `Negative: ${CAPTION_NEGATIVE}.`,
    '',
    ...hint,
  ].join('\n');

  return {
    prompt,
    references,
    result: {
      storyId,
      alt: `Illustration of ${title}`,
      seed: null,
      prompt,
      usedIpadapter: 0,
      leadFaces: [],
      swappedFaces: [],
      regions: false,
      review: 'pending',
      generator: AGENT,
      referenceNames: references.map(reference => reference.name),
    },
  };
}
