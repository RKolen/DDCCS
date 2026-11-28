---
name: ddccs-inbox
description: Work an AI job the DDCCS console handed off to an agent - claim it, write the result from the prompt the console built, and send it back for review in the console. Use when the user runs /ddccs-inbox, optionally with a job id.
argument-hint: "[job id]"
---

# DDCCS hand-off inbox

Read `docs/HANDOFF_WORKER.md` in the project root and follow it, step by
step, for this job.

Job id: `$ARGUMENTS` (empty means: work every waiting hand-off job, as the
guide describes).

The guide is agent-neutral, so other agent CLIs can follow the same steps;
this skill only connects it to Claude Code's `/ddccs-inbox` command.
