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
 * The progress route reads those, so a run survives a page reload. When a run
 * ends its session id is kept in `job-<id>.session`: "Ask for changes" in
 * review resumes that session, which remembers the job and what it wrote.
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
  /** Whether the session that worked the job can be resumed for changes. */
  resumable: boolean;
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
  /** The session id one line of output reports, or null. */
  sessionId: (line: string) => string | null;
  /** The arguments that carry on an earlier session instead of a new one. */
  resumeArgs: (sessionId: string) => string[];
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
    case 'revise': return { text: 'Sent the revised result back for review' };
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
  session_id?: string;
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

/** A session id as Claude Code reports it: a UUID. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The session id Claude Code's init line reports. */
function claudeSessionId(line: string): string | null {
  try {
    const data = JSON.parse(line) as StreamLine;
    if (data.type === 'system' && data.subtype === 'init' && SESSION_ID.test(data.session_id ?? '')) {
      return data.session_id ?? null;
    }
  } catch {
    /* Not a JSON line. */
  }
  return null;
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
    sessionId: claudeSessionId,
    resumeArgs: sessionId => ['--resume', sessionId],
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

/**
 * Process ids of runs this server started and that have not ended yet.
 *
 * A dev recompile evaluates this module again, and separate route bundles
 * can each get their own copy. The map lives on globalThis so those copies
 * share one set of runs.
 */
const runGlobal = globalThis as typeof globalThis & {
  __ddccsAgentRuns?: Map<string, number>;
};
const live = runGlobal.__ddccsAgentRuns ?? new Map<string, number>();
runGlobal.__ddccsAgentRuns = live;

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
 * The instruction a resumed session gets: the operator's notes on the result
 * it wrote, and how to send the rewrite back. The session remembers the job,
 * the prompt and its own text, so none of that is repeated.
 */
function revisionPrompt(jobId: string, dir: string, agent: AgentAdapter, notes: string): string {
  const file = path.join(dir, `job-${jobId}.md`);
  return [
    `The operator reviewed the result you wrote for DDCCS hand-off job ${jobId} and asks for changes.`,
    'Their notes, between the markers:',
    '<<<NOTES',
    notes,
    'NOTES>>>',
    'Rewrite the whole result with those changes, keeping everything they did not ask to change.',
    `Write it as ${file}; you may write nowhere else.`,
    `Then send it back with: ${PYTHON} -m src.handoff revise ${jobId} --text-file ${file}`,
    '(the job is already in review: do not claim, complete or fail it).',
    `${agent.commandHint} (only these commands are allowed).`,
    'This is a headless run: there is no one to ask. If the notes cannot be followed,',
    'say why in your final message and send nothing back.',
  ].join('\n');
}

/**
 * The session that last worked a job: the id saved when its run ended, or,
 * for a run from before that was saved, the one its output reported.
 */
function sessionIdOf(jobId: string, agent: AgentAdapter): string | null {
  const saved = jobFile(jobId, 'session');
  if (fs.existsSync(saved)) {
    const id = fs.readFileSync(saved, 'utf8').trim();
    if (SESSION_ID.test(id)) return id;
  }
  const stream = jobFile(jobId, 'jsonl');
  if (!fs.existsSync(stream)) return null;
  for (const line of fs.readFileSync(stream, 'utf8').split('\n')) {
    const id = agent.sessionId(line);
    if (id !== null) return id;
  }
  return null;
}

/** The configured adapter, or an error saying how to configure one. */
function requireAdapter(jobId: string): AgentAdapter {
  const agent = adapter();
  if (agent === null) {
    throw new Error('No agent CLI is configured here (set AGENT_CLI in the root .env).');
  }
  if (live.has(jobId)) {
    throw new Error(`A session is already working on job ${jobId}.`);
  }
  return agent;
}

/**
 * Spawn one hidden session for a job, with its output in the run's files.
 *
 * Starting clears the previous run's progress files, so the console follows
 * only this one. When it ends, the session id is saved for a later revision
 * and the result file is deleted.
 */
function launch(jobId: string, agent: AgentAdapter, prompt: string, extra: string[]): void {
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
    [...agent.args(prompt, settingsFile, process.env.AGENT_MODEL?.trim() ?? ''), ...extra],
    { cwd: projectRoot, windowsHide: true, stdio: ['ignore', out, err] },
  );
  live.set(jobId, child.pid ?? -1);
  let finished = false;
  const finish = (code: number | null): void => {
    if (finished) return;
    finished = true;
    live.delete(jobId);
    fs.closeSync(out);
    fs.closeSync(err);
    const sessionId = sessionIdOf(jobId, agent);
    if (sessionId !== null) fs.writeFileSync(jobFile(jobId, 'session'), sessionId);
    fs.writeFileSync(jobFile(jobId, 'exit'), String(code ?? -1));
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
 * Start a hidden session on a hand-off job.
 *
 * @param jobId A hand-off job id (digits only; checked by the caller).
 * @returns Nothing; throws when no agent is configured or a run is going.
 */
export function startAgentRun(jobId: string): void {
  const agent = requireAdapter(jobId);
  launch(jobId, agent, runPrompt(jobId, runDir(), agent), []);
}

/**
 * Resume the session that wrote a job's result, to rewrite it from the
 * operator's notes. The session sends the rewrite back with `revise`, so the
 * result stays in review.
 *
 * @param jobId A hand-off job id (digits only; checked by the caller).
 * @param notes What the operator wants changed (checked by the caller).
 * @returns Nothing; throws when no agent is configured, a run is going, or
 *   no earlier session for the job is known on this machine.
 */
export function startAgentRevision(jobId: string, notes: string): void {
  const agent = requireAdapter(jobId);
  const sessionId = sessionIdOf(jobId, agent);
  if (sessionId === null) {
    throw new Error(`No session that worked job ${jobId} is known on this machine, so it cannot be resumed.`);
  }
  // Saved before launch() clears the output the id may only be in.
  fs.writeFileSync(jobFile(jobId, 'session'), sessionId);
  launch(jobId, agent, revisionPrompt(jobId, runDir(), agent, notes), agent.resumeArgs(sessionId));
}

/**
 * Read how a job's hidden session is getting on.
 *
 * @param jobId The hand-off job id.
 * @returns The progress, rebuilt from the run's files.
 */
export function readAgentRun(jobId: string): RunProgress {
  const stream = jobFile(jobId, 'jsonl');
  const agent = adapter();
  const resumable = agent !== null && sessionIdOf(jobId, agent) !== null;
  if (!fs.existsSync(stream)) {
    return { started: false, running: false, exitCode: null, events: [], resumable };
  }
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
  return { started: true, running: exitCode === null, exitCode, events, resumable };
}
