---
name: ddccs-image
description: Work a DDCCS portrait, scene, or event-finding hand-off job. For finding events, claim the job and skim the story in one pass, then send a short JSON list back. For a portrait or a scene, draw one image. Use when the prompt says to follow docs/HANDOFF_WORKER.md for a DDCCS hand-off job.
argument-hint: "[job id]"
---

# DDCCS image hand-off

Claim the job first. Do not read `docs/HANDOFF_WORKER.md` before the claim.

```text
.venv/Scripts/python.exe -m src.handoff claim <id>
```

On Linux or macOS that is `.venv/bin/python -m src.handoff claim <id>`.
Run it from the DDCCS project root. Then look at `job.type`.

## Finding events (`dnd_story_events`)

Skim the story once. Do not edit the repository. Do not create any file
except one JSON file in the temp folder the starting instruction names,
or in the system temp directory when it names none.

At most 6 obvious moments. Each excerpt is one or two copied sentences.
When the story has established the hour, set `time` to dawn, morning,
afternoon, dusk, evening, or night. Omit it when the story never says.
Complete with `--text-file` and stop. Do not draw anything.

## Portrait or scene

Only the session that claimed the job draws it. If this session did not
claim the job, stop. Do not download portraits and do not draw.

For `dnd_portrait` or `dnd_story_illustration`, read the **Image jobs**
section of `docs/HANDOFF_WORKER.md` and follow it. For a scene, look up
the place in the story title or the opening before drawing, even when
the excerpt does not repeat it. Draw only the people the prompt lists,
and follow the excerpt for what they are doing and where they look.
Draw one picture and send it. Pass the claim prompt to the image tool
unchanged. Do not describe the people yourself. Do not open the picture
and do not draw another. Review happens in the console.
Draw listed heights, the named hour, and each person's gaze. A short
person is a short adult, not a child. Looking past the others is not
eye contact.

Before drawing, run `python -m src.handoff references <id>`. Pass every
path it prints, in that order, and no other portrait. It prints at most
five files. A longer cast is already packed, and the last file holds the
remaining faces side by side, left to right, in the order its name
lists. Those files are the faces. The sex written for each person stays
as written: a man stays a man. Do not draw the picture without those
files when any path was printed. Only a portrait the command skipped is
drawn from the fields. The command prints the name and species on
each file. A file does not change species or height. Do not debug
certificates, downloads, or the hand-off code,
and do not edit the repository.

Job id: `$ARGUMENTS` (when the prompt already names a job, work that job).
