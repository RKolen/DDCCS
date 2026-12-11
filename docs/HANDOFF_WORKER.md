# Hand-off worker guide

Instructions for an AI agent working a DDCCS hand-off job. Written to be
followed by any agent CLI that can run shell commands; tested with Claude Code,
where the `/ddccs-inbox` skill (`.claude/skills/ddccs-inbox/`) points here.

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
`campaign`, `targetWords` and `prompt`. If it fails, report the error and
stop: a job that is already processing is being worked elsewhere.

## 3. Do the work

Only `dnd_story_generation` jobs can be handed off for now.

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

```text
PY -m src.handoff complete <id> --text-file <temp file> --message "<one line summary>"
```

Then delete the temporary file and say the story is waiting for review in the
console. In a session the console started, leave the file: the console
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

## Rules

- Never commit, and never write campaign content into the repository.
- Only run the hand-off commands above (including `lore`); nothing else is
  needed.
- One job at a time: finish or fail a claimed job before claiming another.
