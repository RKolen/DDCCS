# Hand-off worker guide

Instructions for an AI agent working a DDCCS hand-off job. Written to be
followed by any agent CLI that can run shell commands. Story jobs were tested
with Claude Code, where the `/ddccs-inbox` skill
(`.claude/skills/ddccs-inbox/`) points here. Portrait and scene jobs are the
**Image jobs** section; a session that draws them follows
`.claude/skills/ddccs-image/` and uses its own image tool.

## What a hand-off job is

The DDCCS console can hand an AI job to an agent instead of its local models.
The job waits on Drupal's hand-off queue (`dnd_handoff`) until an agent works
it. The agent writes the result back; the user then reviews it in the console
and decides whether it is saved. Nothing is written to the campaign from the
agent's side.

## 0. Check where this is running

Run everything from the DDCCS project root. If the working directory does not
contain both `src/handoff/` and `drupal-cms/`, stop and say that this job
belongs to the DDCCS project.

Use the project's virtualenv Python:

- Windows: `.venv\Scripts\python.exe`
- Linux / macOS: `.venv/bin/python`

Below, `PY` stands for that interpreter.

## 1. Pick the job

- Given a job id: work that job.
- Given none: run `PY -m src.handoff list`. If the list is empty, say there is
  nothing waiting and stop. Otherwise work the queued jobs one at a time,
  oldest first, finishing one before claiming the next.

## 2. Claim it

Run `PY -m src.handoff claim <id>`. It prints JSON with the job, its
`campaign`, `targetWords`, `prompt`, and `references` (portrait URLs for an
image job; empty for a story). If it fails, report the error and stop: a
job that is already processing is being worked elsewhere.

## 3. Do the work

Look at `job.type` in the claim output.

- `dnd_story_events`: follow **Finding events** below. Skip the rest of
  this section.
- `dnd_portrait` or `dnd_story_illustration`: follow **Image jobs** below.
  Skip the rest of this section.
- `dnd_story_generation`: write the story, as follows.
- Anything else: the job cannot be worked. Fail it with that reason.

Write the story the `prompt` asks for, following it exactly: the beats in
order, the point of view, and the formatting rules. The prompt is the same one
the local model gets, so do not add a title or anything it does not ask for.

Look setting lore up before describing it. Campaigns play in different
worlds, so always pass the job's `campaign` from the claim output. For every
named place the prompt mentions, run
`PY -m src.handoff lore "<place>" --campaign "<campaign>"`: it prints the
table's own note on it, if there is one, then the wiki page's summary and the
titles of its sections. Ask for more as needed, as often as needed:

- `... lore "<place>" --campaign "<campaign>" --query "<words>"` for the
  sections that match, e.g. a district or a street the story visits;
- `... lore "<a place the page names>" --campaign "<campaign>"` for nearby
  places;
- `--all` for the whole page.

A `worldNote` is how this table's world differs from the published lore: where
it and the wiki disagree, the note wins. Use the districts, landmarks, people
in charge and customs the lookups give.
Where they say nothing, keep the description general and unnamed rather than
inventing named places, streets, history or officials. An unnamed tavern
keeper or a gull on a roof is fine; a named quay is not. A lookup that reports
no page means neither the notes nor the wiki cover it, and a world with no wiki
answers from its notes alone: treat both the same way. Only the page title
reaches the wiki, never campaign content.

The prompt asks for a `PROPOSED HOOKS:` section after the story, listing the
plot decisions you made that the beats did not. Include it in the result
file as asked: the console splits it off and lets the user pick which hooks
to keep. Anything you invented because a lookup came up empty belongs there
too.

`targetWords` is a guide to the story's scale, not a limit. Write the story at
about that length in one pass, and do not count words, trim, or rewrite it
afterwards to hit the number: a story somewhat over or under is fine, and the
user decides in the console whether it works.

The campaign content in the prompt belongs to the user's real game. Never
write it, or the story, into any file inside the repository. Put the story in
a temporary file outside the project (the system temp directory), UTF-8
encoded. When the instruction that started you names a folder for the result
file - the console does this for the sessions it starts - write it there:
such a session may write nowhere else.

A session the console started runs headless: nobody reads its chat. Do not
ask questions or wait for an answer; finish the job, or fail it with a
reason.

## 4. Send it back

Do not ask the user to approve the result first. Review happens in the
console, where the user accepts, discards or regenerates it; asking here as
well only makes them accept it twice.

A story:

```text
PY -m src.handoff complete <id> --text-file <temp file> --message "<one line summary>"
```

A portrait or a scene uses `--image-file`, as **Image jobs** describes.

Then delete the temporary file and say the result is waiting for review in
the console. In a session the console started, leave the file: the console
removes it when the session ends.

If the work cannot be done - the prompt is unusable, or the user asks to give
up - run `PY -m src.handoff fail <id> --reason "<why>"` instead. The console
then offers to retry it on the local models.

## 5. Changes asked for in review

The console can resume a session it started and pass on the operator's notes
on the result it wrote ("Ask for changes"). The job is then already in review:
do not claim, complete or fail it. Rewrite the whole result with the changes,
keeping everything the notes do not mention, write it to the file the
instruction names, and send it back with:

```text
PY -m src.handoff revise <id> --text-file <temp file>
```

The rewrite replaces the text in review. If the notes cannot be followed, say
why and send nothing back; the console shows the result unchanged.

## Finding events

`dnd_story_events` is a skim of one story, not a writing job. Do this in one
pass. Do not look up lore, do not open the story in the editor, and do not
read the story-writing steps above. Do not draw anything.

The `prompt` is the story. Pick at most 6 obvious moments worth a picture.
Skip travel and recap. Write the JSON as the one result file the starting
instruction names. When it names none, use a single file in the system temp
directory. Do not create any other file, and do not edit the repository.
Each excerpt is one or two sentences copied from the story, not a paraphrase.

When the story has established the hour by that moment, set `time` to one
of dawn, morning, afternoon, dusk, evening, night. The hour may sit earlier
than the sentences you copy. Omit `time` when the story never says.

```text
{"events":[{"title":"<short scene title>","one_line":"<one sentence>",
"excerpt":"<one or two copied sentences>","time":"evening"}]}
```

Returning no events is correct when the story has nothing to illustrate.
Then:

```text
PY -m src.handoff complete <id> --text-file <temp file> --message "<one line>"
```

Delete the file and say the moments are waiting in the console.

## Image jobs

`dnd_portrait` and `dnd_story_illustration` are pictures, not stories. The
`prompt` from `claim` is who is in the picture, the shot, and the aspect
(3:4 for a portrait, 16:9 for a scene). Draw that one picture. Do not draw
a second, and do not split it into regions.

For a scene, look up the place named in the story title, the opening, or
the moment line before you draw. The excerpt is often only the spoken
line and does not repeat the street or the hour. Draw the hour that line
names, and do not turn a night street into daylight. Also look up any
place the excerpt names. The claim output includes `campaign`. For each
place:

```text
PY -m src.handoff lore "<place>" --campaign "<campaign>"
```

Draw the place that lookup describes. A city stays a city. Do not swap it
for a forest clearing or any other stock landscape. When the lookup has
nothing, keep the place general and unnamed.

Draw only the people the prompt lists, and draw all of them. The cast
count is how many are in the picture. The prompt has already rewritten
a line about lingering behind so that person stays in the group. Do not
add anyone else, even someone who travels with them. The excerpt decides
the action and who looks at whom. A person who approaches is still
approaching: the others are not turned to watch them unless the excerpt
says they look. If they
are walking, draw them walking as a group. Do not march them past
the camera in single file, and do not turn every face into a small
profile. A blank pose means the same thing.

Draw the time of day the prompt names. When it says the hour comes from
the story, use the hour the excerpt establishes and do not default to
daylight.

Draw the heights the prompt lists. A short species stays a short adult
beside a taller one, on the same ground, not a child. A portrait file
does not set that height.

There is no image-prompt note. Species and lineage are read from
Drupal when the job is claimed. Skin and hair are sampled from that
person's portrait, and the prompt names them. The references command
prints that name and species on each portrait file, and a human, an
elf, and a tiefling each get their own file when there is room. Pass
the claim prompt to the image tool unchanged, including its negative.
Do not describe the people yourself, and do not draw a title, a
subtitle, or the printed label into the scene.

Gaze is per person. Looking past the others means the eyes go beyond
the group, not onto a face. A blank gaze follows the excerpt. Someone
who speaks to the group, catches them, or addresses them faces them,
body and eyes. That is the scene, not invented eye contact. Only a
gaze of past or away turns a face aside.

The portrait file is that person. Do not redraw them as a generic
member of their species, and do not give two of one species the same
face.

When `references` in the claim output is not empty, download them before
drawing:

```text
PY -m src.handoff references <id>
```

Only the session that claimed the job runs that command. It writes a
small copy of each portrait into a folder under the system temp
directory, outside the repository, and prints `{ name, path }` for each
file to pass. Each picture is that person's head, with the name
printed under it. Draw that person. Horns, ears, and skin are part
of the head. A familiar that stood beside them is not in the file
and is not a person in the scene. Match the person to the printed
name. The image tool accepts five
files and rejects a sixth, so a longer list is packed into five and
every person is still in them. The last file holds the remaining
faces left to right, with a gap, in the order its name lists. Who
shares that file is decided by the command, from the species field.
Pass every printed path, and no other
portrait. Each file is that person's head, and the sex
written in the prompt stays as written: a man stays a man. The file
does not change species or height. Do not draw the picture without
those files when any path was printed. Only a portrait the command
skipped, or an empty `references` list, is drawn from the fields.
Do not investigate a failed download, and do not change any code.

Do not call ComfyUI. Do not draw a skeleton, and do not attach one to the
picture. Do not invent a seed.

Draw one picture. Do not open it, do not judge it, and do not draw
another. Write the PNG only in the system temp directory, outside the
repository, and send that file back. Review happens in the console.

```text
PY -m src.handoff complete <id> --image-file <temp png> --message "<one line>"
```

Then delete the PNG and the reference folder, and say the picture is
waiting for review in the console.

If the brief is unusable, fail the job as in section 4 instead of drawing.

## Rules

- Never commit, and never write campaign content into the repository.
- Only run the hand-off commands above (`list`, `claim`, `complete`,
  `revise`, `references`, `fail`, `lore`); nothing else is needed.
- One job at a time: finish or fail a claimed job before claiming another.
