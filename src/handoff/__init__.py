"""Hand-off of console AI jobs to an agent CLI.

The console can queue a job for the ``agent`` runner instead of the local job
loop. An agent CLI on this machine (tested with Claude Code) works those jobs through
this package: claim a job, read the prompt the local runner would have used,
write the result, and complete the job so the console can review it.
"""
