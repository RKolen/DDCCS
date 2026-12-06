/**
 * Server-only: start a hidden agent CLI session on a hand-off job, and read
 * how it is getting on.
 *
 * The console starts one session per job, after the operator agreed in its
 * confirmation popup. The session runs in the project root with no window,
 * on the operator's own agent plan, and works the job the way
 * `docs/HANDOFF_WORKER.md` describes: claim it, write the result, send it
 * back. The console then reviews the result like any other.
 *
 * Which CLI runs is a per-machine choice: `AGENT_CLI` names an adapter below
 * (only `claude` - Claude Code - exists and has been tested), `AGENT_CLI_PATH`
 * overrides where its executable is, and `AGENT_MODEL` picks its model. These
 * are server-side settings in the root `.env`, never `GATSBY_` ones: the
 * browser never chooses what runs on this machine.
 *
 * Permissions are passed to the session explicitly, not read from anyone's
 * settings: it may run the hand-off CLI and write files in this module's run
 * folder, nothing else. A headless session refuses anything not allowed, so
 * it cannot edit the repository even if a prompt asked it to.
 *
 * Each run writes into the OS temp folder: `job-<id>.jsonl` (the CLI's
 * streamed output), `job-<id>.err.log`, and `job-<id>.exit` once it ended.
 * The progress route reads those, so a run survives a page reload.
 */

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** One line of progress, as the console shows it. */
export interface RunEvent {
  /** What happened, in plain words. */
  text: string;
  /** True for something that went wrong. */
  problem?: boolean;
}

/** How a run is getting on. */
export interface RunProgress {
  /** Whether a run was ever started for this job. */
  started: boolean;
  /** Whether its process is still going. */
  running: boolean;
  /** The process exit code, once it ended. */
  exitCode: number | null;
  events: RunEvent[];
}

/** How to drive one agent CLI. */
interface AgentAdapter {
  /** The executable when `AGENT_CLI_PATH` is not set (found on PATH). */
  command: string;
  /** The arguments that work one job headless. */
  args: (prompt: string, settingsFile: string, model: string) => string[];
  /** Permissions file contents for a run, given the run folder. */
  settings: (runDir: string) => Record<string, unknown>;
  /** How this CLI must run the hand-off commands, for the instruction. */
  commandHint: string;
  /** Turn one line of the CLI's output into progress, or null to skip it. */
  parse: (line: string) => RunEvent[];
}

/** The project's Python, spelled as a session must run it (forward slashes). */
const PYTHON = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';

/**
 * The hand-off CLI, as a session may run it: through Bash only. On Windows
 * Claude Code's PowerShell tool splits `.venv\Scripts\python.exe ...` into
 * several operations, so no PowerShell rule can allow it (tested with three
 * spellings); the session is told to use Bash instead.
 */
const HANDOFF_COMMANDS = [`Bash(${PYTHON} -m src.handoff *)`];

/**
 * A path as a Claude Code permission rule spells an absolute path: `//`, then
 * the path with forward slashes, and on Windows the drive as a lowercase
 * letter without its colon (`C:\Temp` -> `//c/Temp`). Tested on Windows; the
 * other spellings were refused.
 */
function rulePath(dir: string): string {
  const forward = path.resolve(dir).replace(/\\/g, '/');
  const drive = /^([A-Za-z]):(.*)$/.exec(forward);
  return drive ? `//${drive[1].toLowerCase()}${drive[2]}` : `/${forward}`;
}

/** What the hand-off CLI call in a command was doing. */
function describeHandoffCommand(command: string): RunEvent | null {
  const match = /-m src\.handoff (\w+)(.*)$/.exec(command);
  if (!match) return null;
  const [, verb, rest] = match;
  const detail = rest.replace(/--\S+/g, '').replace(/["']/g, '').trim();
  switch (verb) {
    case 'claim': return { text: 'Claimed the job and read the prompt' };
    case 'lore': return { text: `Looked up lore: ${detail}` };
    case 'complete': return { text: 'Sent the result back for review' };
    case 'fail': return { text: 'Gave up on the job', problem: true };
    case 'list': return { text: 'Checked the open hand-off jobs' };
    default: return { text: `Ran the hand-off command: ${verb}` };
  }
}

interface StreamContent {
  type?: string;
  name?: string;
  text?: string;
  input?: { command?: string; file_path?: string };
}

interface StreamLine {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  message?: { content?: StreamContent[] | string };
  permission_denials?: Array<{ tool_name?: string }>;
}

/** Claude Code's `--output-format stream-json` lines, as progress. */
function parseClaudeLine(line: string): RunEvent[] {
  let data: StreamLine;
  try {
    data = JSON.parse(line) as StreamLine;
  } catch {
    return [];
  }
  if (data.type === 'system' && data.subtype === 'init') {
    return [{ text: 'Session started' }];
  }
  if (data.type === 'result') {
    const events: RunEvent[] = [];
    for (const denial of data.permission_denials ?? []) {
      events.push({ text: `Blocked: ${denial.tool_name ?? 'a tool'} is not allowed`, problem: true });
    }
    events.push(data.is_error
      ? { text: `The session ended with an error: ${(data.result ?? '').slice(0, 200)}`, problem: true }
      : { text: 'Session finished' });
    return events;
  }
  if (data.type !== 'assistant' || !Array.isArray(data.message?.content)) return [];
  const events: RunEvent[] = [];
  for (const block of data.message.content) {
    if (block.type !== 'tool_use') continue;
    const command = block.input?.command ?? '';
    if (block.name === 'Bash' || block.name === 'PowerShell') {
      events.push(describeHandoffCommand(command) ?? { text: 'Ran a command' });
    } else if (block.name === 'Write') {
      events.push({ text: 'Wrote the result file' });
    } else if (block.name === 'Read') {
      events.push({ text: `Read ${path.basename(block.input?.file_path ?? 'a file')}` });
    }
  }
  return events;
}

const ADAPTERS: Record<string, AgentAdapter> = {
  claude: {
    command: 'claude',
    args: (prompt, settingsFile, model) => [
      '-p', prompt,
      '--output-format', 'stream-json', '--verbose',
      '--settings', settingsFile,
      ...(model ? ['--model', model] : []),
    ],
    settings: runDir => ({
      permissions: { allow: [...HANDOFF_COMMANDS, `Edit(${rulePath(runDir)}/**)`] },
    }),
    commandHint: `Run every hand-off command with the Bash tool, exactly as ${PYTHON} -m src.handoff ...`,
    parse: parseClaudeLine,
  },
};

/** The run folder: per machine, outside the repository. */
export function runDir(): string {
  return path.join(os.tmpdir(), 'ddccs-handoff');
}

/** The configured adapter, or null when hidden runs are not set up here. */
function adapter(): AgentAdapter | null {
  const name = process.env.AGENT_CLI?.trim().toLowerCase() ?? '';
  return ADAPTERS[name] ?? null;
}

/** Whether this machine can start hidden agent sessions. */
export function canRunAgent(): boolean {
  return adapter() !== null;
}

function jobFile(jobId: string, ext: string): string {
  return path.join(runDir(), `job-${jobId}.${ext}`);
}

/** Process ids of runs this server started and that have not ended yet. */
const live = new Map<string, number>();

/**
 * The instruction a session gets: the worker guide, the job, and where it
 * may write. A headless session has nobody to ask, so it is told to finish
 * or fail the job either way.
 */
function runPrompt(jobId: string, dir: string, agent: AgentAdapter): string {
  return [
    `Follow docs/HANDOFF_WORKER.md to work DDCCS hand-off job ${jobId}.`,
    'This is a headless run started from the console: there is no one to ask,',
    'so finish the job or fail it with a reason.',
    `${agent.commandHint} (only these commands are allowed).`,
    `Write the result file as ${path.join(dir, `job-${jobId}.md`)}; you may write nowhere else.`,
  ].join(' ');
}

/**
 * Start a hidden session on a hand-off job.
 *
 * @param jobId A hand-off job id (digits only; checked by the caller).
 * @returns Nothing; throws when no agent is configured or a run is going.
 */
export function startAgentRun(jobId: string): void {
  const agent = adapter();
  if (agent === null) {
    throw new Error('No agent CLI is configured here (set AGENT_CLI in the root .env).');
  }
  if (live.has(jobId)) {
    throw new Error(`A session is already working on job ${jobId}.`);
  }
  const dir = runDir();
  fs.mkdirSync(dir, { recursive: true });
  const settingsFile = path.join(dir, 'agent-settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify(agent.settings(dir), null, 2));
  for (const ext of ['jsonl', 'err.log', 'exit']) {
    fs.rmSync(jobFile(jobId, ext), { force: true });
  }

  const out = fs.openSync(jobFile(jobId, 'jsonl'), 'a');
  const err = fs.openSync(jobFile(jobId, 'err.log'), 'a');
  // The project root: Gatsby runs from frontend/.
  const projectRoot = path.resolve(process.cwd(), '..');
  const executable = process.env.AGENT_CLI_PATH?.trim() || agent.command;
  const child = spawn(
    executable,
    agent.args(runPrompt(jobId, dir, agent), settingsFile, process.env.AGENT_MODEL?.trim() ?? ''),
    { cwd: projectRoot, windowsHide: true, stdio: ['ignore', out, err] },
  );
  live.set(jobId, child.pid ?? -1);
  const finish = (code: number | null): void => {
    live.delete(jobId);
    fs.writeFileSync(jobFile(jobId, 'exit'), String(code ?? -1));
    fs.closeSync(out);
    fs.closeSync(err);
    // The result file holds campaign content and is in Drupal by now; the
    // session may not delete files itself.
    fs.rmSync(jobFile(jobId, 'md'), { force: true });
  };
  child.on('exit', finish);
  child.on('error', (error: Error) => {
    fs.appendFileSync(jobFile(jobId, 'err.log'), `${error.message}\n`);
    finish(-1);
  });
}

/**
 * Read how a job's hidden session is getting on.
 *
 * @param jobId The hand-off job id.
 * @returns The progress, rebuilt from the run's files.
 */
export function readAgentRun(jobId: string): RunProgress {
  const stream = jobFile(jobId, 'jsonl');
  if (!fs.existsSync(stream)) {
    return { started: false, running: false, exitCode: null, events: [] };
  }
  const agent = adapter();
  const events = agent === null ? [] : fs.readFileSync(stream, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap(line => agent.parse(line));
  const exitPath = jobFile(jobId, 'exit');
  const exitCode = fs.existsSync(exitPath) ? Number(fs.readFileSync(exitPath, 'utf8')) : null;
  if (exitCode !== null && exitCode !== 0) {
    const stderr = fs.readFileSync(jobFile(jobId, 'err.log'), 'utf8').trim();
    if (stderr) events.push({ text: stderr.split('\n').slice(-1)[0].slice(0, 200), problem: true });
  }
  return { started: true, running: exitCode === null, exitCode, events };
}
