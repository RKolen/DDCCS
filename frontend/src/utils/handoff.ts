import * as React from 'react';
import type { JobRunner } from './aiJobs';

/**
 * Handing AI work off to an agent CLI.
 *
 * With the "Write with <agent>" switch on, a job is queued for the `agent`
 * runner instead of the local job loop. Nothing in Drupal processes those
 * jobs: an agent CLI on this machine, running on the operator's own plan,
 * claims the job, does the work and writes the result back. The console picks
 * it up on its next poll and reviews it like any local result.
 *
 * Which agent is used is a per-machine choice, made entirely in
 * `.env.development`: its name, the command that works a job, and the link
 * that opens the agent on it. Nothing vendor-specific is in this code. Only
 * Claude Code has been tested; another agent CLI that can run a shell command
 * should work with small changes.
 *
 * The switch only exists where `GATSBY_AGENT_HANDOFF=true` is set. Everywhere
 * else every job runs locally, as before.
 */

/** Whether this machine offers the hand-off at all. */
export const HANDOFF_AVAILABLE = process.env.GATSBY_AGENT_HANDOFF === 'true';

/**
 * The agent's display name in the console ("Write with Claude"), from
 * `GATSBY_AGENT_NAME`. Falls back to a generic word, never to a vendor.
 */
export const AGENT_NAME = process.env.GATSBY_AGENT_NAME?.trim() || 'agent';

/**
 * The command that works one job, from `GATSBY_AGENT_COMMAND`, with `{job}`
 * standing for the job id (Claude Code: `/ddccs-inbox {job}`). Without one,
 * a plain instruction any agent can follow: the worker guide in the repo.
 */
const COMMAND_TEMPLATE = process.env.GATSBY_AGENT_COMMAND?.trim()
  || 'Follow docs/HANDOFF_WORKER.md to work DDCCS hand-off job {job}.';

/**
 * The link that opens the agent on a job, from `GATSBY_AGENT_OPEN_URL`, with
 * `{prompt}` standing for the URL-encoded command. Empty means the agent has
 * no such link: the console only shows the command to copy.
 */
const OPEN_URL_TEMPLATE = process.env.GATSBY_AGENT_OPEN_URL?.trim() ?? '';

/** Whether the console can open the agent on a job, or only show the command. */
export const HANDOFF_CAN_OPEN = OPEN_URL_TEMPLATE.includes('{prompt}');

/**
 * Whether the console starts hidden agent sessions itself (`AGENT_CLI` in the
 * root `.env`, bridged as `GATSBY_AGENT_RUN`). Then a hand-off asks for
 * confirmation and runs without any window; otherwise the console falls back
 * to opening the agent or showing the command.
 */
export const HANDOFF_CAN_RUN = HANDOFF_AVAILABLE && process.env.GATSBY_AGENT_RUN === 'true';

/** One line of a hidden session's progress. */
export interface HandoffRunEvent {
  text: string;
  problem?: boolean;
}

/** How a hidden session is getting on. */
export interface HandoffRunProgress {
  started: boolean;
  running: boolean;
  exitCode: number | null;
  events: HandoffRunEvent[];
  /** Whether the session that worked the job can be resumed for changes. */
  resumable: boolean;
}

/**
 * Start a hidden session on a queued hand-off job, or, with notes, resume
 * the session that wrote a result in review and ask it for those changes.
 *
 * @param jobId The hand-off job id.
 * @param notes What to change in the result; omit for a first run.
 * @throws When the server refuses (no agent configured, one already going,
 *   no session to resume).
 */
export async function startHandoffRun(jobId: string, notes?: string): Promise<void> {
  const res = await fetch('/api/handoff-run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(notes === undefined ? { jobId } : { jobId, notes }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Could not start the session (${res.status})`);
  }
}

/**
 * Read a job's hidden-session progress once.
 *
 * @param jobId The hand-off job id.
 * @returns The progress, or null when it could not be read.
 */
export async function fetchHandoffRun(jobId: string): Promise<HandoffRunProgress | null> {
  try {
    const res = await fetch(`/api/handoff-run?id=${encodeURIComponent(jobId)}`);
    return res.ok ? (await res.json()) as HandoffRunProgress : null;
  } catch {
    return null;
  }
}

/** How often a hidden session's progress is re-read. */
const RUN_POLL_MS = 3000;

/**
 * Follow a hidden session's progress while it runs.
 *
 * @param jobId The job to follow, or null for none.
 * @param round Bump to follow a new run on the same job (a revision); the
 *   poll otherwise stops for good once a run has ended.
 * @returns The latest progress, or null before the first read.
 */
export function useHandoffRunProgress(jobId: string | null, round = 0): HandoffRunProgress | null {
  const [progress, setProgress] = React.useState<HandoffRunProgress | null>(null);
  React.useEffect(() => {
    if (!jobId || !HANDOFF_CAN_RUN) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async (): Promise<void> => {
      try {
        const res = await fetch(`/api/handoff-run?id=${encodeURIComponent(jobId)}`);
        if (res.ok && !cancelled) {
          const next = (await res.json()) as HandoffRunProgress;
          setProgress(next);
          if (next.started && !next.running) return;
        }
      } catch {
        /* A missed read is retried on the next tick. */
      }
      if (!cancelled) timer = setTimeout(() => void poll(), RUN_POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [jobId, round]);
  return progress;
}

/** Where the switch is remembered, per browser. */
const RUNNER_KEY = 'ddccs.runner';

/** Fired in this tab when the switch changes, so every reader updates. */
const RUNNER_EVENT = 'ddccs:runner';

/**
 * Read the stored runner.
 *
 * @returns The runner new jobs should use; always `local` when the hand-off
 *   is not available or nothing is stored.
 */
export function readRunner(): JobRunner {
  if (!HANDOFF_AVAILABLE || typeof window === 'undefined') return 'local';
  try {
    return window.localStorage.getItem(RUNNER_KEY) === 'agent' ? 'agent' : 'local';
  } catch {
    return 'local';
  }
}

/**
 * Store the runner and tell every reader in this tab.
 *
 * @param runner The runner new jobs should use.
 */
export function writeRunner(runner: JobRunner): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RUNNER_KEY, runner);
  } catch {
    /* A blocked store only loses the preference; jobs still run locally. */
  }
  window.dispatchEvent(new Event(RUNNER_EVENT));
}

/**
 * The runner new jobs should use, kept in step with the switch.
 *
 * Re-reads on a change in this tab (the custom event) and in other tabs (the
 * `storage` event), so the banner and every screen agree.
 *
 * @returns The current runner and a setter that stores a new one.
 */
export function useRunner(): [JobRunner, (runner: JobRunner) => void] {
  // Start local on the server render and the first client render alike, then
  // read the stored value after mount, so hydration never mismatches.
  const [runner, setRunner] = React.useState<JobRunner>('local');

  React.useEffect(() => {
    const sync = (): void => { setRunner(readRunner()); };
    sync();
    window.addEventListener(RUNNER_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(RUNNER_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return [runner, writeRunner];
}

/**
 * The command that works one hand-off job, for the configured agent.
 *
 * @param jobId The hand-off job id.
 * @returns The command to give the agent.
 */
export function handoffCommand(jobId: string): string {
  return COMMAND_TEMPLATE.split('{job}').join(jobId);
}

/**
 * The link that opens the agent with the command filled in.
 *
 * For Claude Code in VS Code this is the extension's URI handler, which fills
 * the prompt without sending it, so nothing runs until the operator presses
 * Enter. That handler is not in the extension's documentation, which is why
 * the console always shows the command to copy as well.
 *
 * @param jobId The hand-off job id.
 * @returns The link, or null when no open link is configured.
 */
export function handoffLink(jobId: string): string | null {
  if (!HANDOFF_CAN_OPEN) return null;
  const prompt = encodeURIComponent(handoffCommand(jobId));
  return OPEN_URL_TEMPLATE.split('{prompt}').join(prompt);
}

/**
 * Open the agent on a hand-off job, when an open link is configured.
 *
 * Done through a throwaway anchor rather than `window.location`, so a browser
 * that has no handler for the scheme leaves the console page where it is.
 *
 * @param jobId The hand-off job id.
 */
export function openHandoff(jobId: string): void {
  const link = handoffLink(jobId);
  if (link === null || typeof document === 'undefined') return;
  const anchor = document.createElement('a');
  anchor.href = link;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
