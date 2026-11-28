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

Run `PY -m src.handoff claim <id>`. It prints JSON with the job, `targetWords`
and `prompt`. If it fails, report the error and stop: a job that is already
processing is being worked elsewhere.

## 3. Do the work

Only `dnd_story_generation` jobs can be handed off for now.

Write the story the `prompt` asks for, following it exactly: the beats in
order, the point of view, the formatting rules, and roughly `targetWords`
words. The prompt is the same one the local model gets, so do not add a title
or anything it does not ask for.

The campaign content in the prompt belongs to the user's real game. Never
write it, or the story, into any file inside the repository. Put the story in
a temporary file outside the project (the system temp directory), UTF-8
encoded.

## 4. Check with the user, when there is one

If you are in a conversation with the user, show the story and ask whether to
send it to the console or change something first; revise as asked. A
completed job cannot be completed again, so iterate before step 5. If you are
running without a conversation, go straight to step 5: the user reviews the
result in the console.

## 5. Send it back

```text
PY -m src.handoff complete <id> --text-file <temp file> --message "<one line summary>"
```

Then delete the temporary file and say the story is waiting for review in the
console.

If the work cannot be done - the prompt is unusable, or the user asks to give
up - run `PY -m src.handoff fail <id> --reason "<why>"` instead. The console
then offers to retry it on the local models.

## Rules

- Never commit, and never write campaign content into the repository.
- Only run the hand-off commands above; nothing else is needed.
- One job at a time: finish or fail a claimed job before claiming another.
