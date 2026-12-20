import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';

/**
 * Persistent interactive terminal shared by the user (Terminal tab in the right panel) and the agent
 * (terminal_* tools). Uses plain child_process pipes, so no native modules are needed on any platform.
 */

export type TerminalStream = 'stdout' | 'stderr' | 'input' | 'system';

export interface TerminalEntry {
  id: number;
  stream: TerminalStream;
  text: string;
  time: number;
}

export interface TerminalState {
  running: boolean;
  cwd: string;
  shell: string;
  exitCode: number | null;
  /** Current git branch of cwd (short hash when detached), or null outside a repository. */
  gitBranch: string | null;
  /** True when the git working tree has uncommitted changes. */
  gitDirty: boolean;
  /** Exit status of the last finished command, when known. */
  lastStatus: number | null;
  home: string;
}

export interface TerminalSnapshot extends TerminalState {
  entries: TerminalEntry[];
  lastId: number;
}

const MAX_BUFFER_CHARS = 200 * 1024;
const isWin = process.platform === 'win32';

let hostWindow: BrowserWindow | null = null;
let child: ChildProcess | null = null;
let shellName = '';
let cwd = os.homedir();
let exitCode: number | null = null;
let entries: TerminalEntry[] = [];
let bufferChars = 0;
let nextId = 1;
let generation = 0;
let gitBranch: string | null = null;
let gitDirty = false;
let lastStatus: number | null = null;
let probeTimer: NodeJS.Timeout | null = null;
let probeSeq = 0;
/** Recent raw output tail, used to spot hidden probe replies and clear sequences split across chunks. */
let scanTail = '';

function send(channel: string, payload: unknown): void {
  if (!hostWindow || hostWindow.isDestroyed() || hostWindow.webContents.isDestroyed()) return;
  hostWindow.webContents.send(channel, payload);
}

export function setAgentTerminalHost(win: BrowserWindow): void {
  hostWindow = win;
  win.on('closed', () => {
    if (hostWindow === win) {
      destroyAgentTerminal();
      hostWindow = null;
    }
  });
}

function unixShell(): string {
  const fromEnv = process.env.SHELL;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  if (existsSync('/bin/bash')) return '/bin/bash';
  return '/bin/sh';
}

function isRunning(): boolean {
  return Boolean(child && child.exitCode === null && !child.killed);
}

export function terminalState(): TerminalState {
  return {
    running: isRunning(),
    cwd,
    shell: shellName || (isWin ? 'PowerShell' : path.basename(unixShell())),
    exitCode,
    gitBranch,
    gitDirty,
    lastStatus,
    home: os.homedir(),
  };
}

const MARKER_LINE = /[^\n]*__AUTO_DONE_[^\n]*\n?/g;
const CWD_LINE = /[^\n]*(?:__AUTO_CWD_|__AUTO_SRC)[^\n]*\n?/g;

/** Entries as shown to the user: completion markers used by terminal_run are removed. */
function visibleEntries(): TerminalEntry[] {
  const out: TerminalEntry[] = [];
  for (const e of entries) {
    if (e.stream !== 'input' && (e.text.includes('__AUTO_DONE_') || (e.text.includes('__AUTO_CWD_') || e.text.includes('__AUTO_SRC')))) {
      const text = e.text.replace(MARKER_LINE, '').replace(CWD_LINE, '');
      if (text) out.push({ ...e, text });
    } else {
      out.push(e);
    }
  }
  return out;
}

export function terminalSnapshot(): TerminalSnapshot {
  return { ...terminalState(), entries: visibleEntries(), lastId: nextId - 1 };
}

function broadcastState(): void {
  send('terminal:state', terminalState());
}

function push(stream: TerminalStream, text: string): void {
  if (!text) return;
  const entry: TerminalEntry = { id: nextId++, stream, text, time: Date.now() };
  entries.push(entry);
  bufferChars += text.length;
  while (bufferChars > MAX_BUFFER_CHARS && entries.length > 1) {
    const removed = entries.shift();
    if (removed) bufferChars -= removed.text.length;
  }
  if (stream !== 'input' && (text.includes('__AUTO_DONE_') || (text.includes('__AUTO_CWD_') || text.includes('__AUTO_SRC')))) {
    const visible = text.replace(MARKER_LINE, '').replace(CWD_LINE, '');
    if (visible) send('terminal:output', { ...entry, text: visible });
    return;
  }
  send('terminal:output', entry);
}


const CLEAR_SEQUENCE = /\[(?:2|3)J|/g;

/** Output from the shell: watch for hidden cwd probe replies and clear-screen sequences. */
function handleOutput(stream: TerminalStream, chunk: string): void {
  scanTail = (scanTail + chunk).slice(-4000);
  const probes = [...scanTail.matchAll(/__AUTO_CWD_(\d+)__:(-?\d*)\|([^\r\n|\u0001]*)\u0001([ua])[^\r\n]*\r?\n/g)];
  if (probes.length) {
    const last = probes[probes.length - 1];
    scanTail = scanTail.slice((last.index ?? 0) + last[0].length);
    applyProbe(last[2], last[3], probes.some((x) => x[4] === 'u'));
  }
  CLEAR_SEQUENCE.lastIndex = 0;
  let cut = -1;
  let m: RegExpExecArray | null;
  while ((m = CLEAR_SEQUENCE.exec(chunk))) cut = m.index + m[0].length;
  if (cut >= 0) {
    terminalClear();
    const rest = chunk.slice(cut).replace(/^(?:\[[0-9;]*[Hf])+/g, '');
    if (rest.trim()) push(stream, rest);
    return;
  }
  push(stream, chunk);
}

function applyProbe(status: string, dir: string, fromUser: boolean): void {
  // Agent runs add a marker command that resets $?, so only trust the status reported after user input.
  if (fromUser && status !== '' && Number.isFinite(Number(status))) lastStatus = Number(status);
  const next = validDir(dir.trim());
  if (next) cwd = next;
  broadcastState();
  void refreshGit();
}

function runCapture(cmd: string, args: string[], timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    let proc: ChildProcess;
    try {
      proc = spawn(cmd, args, { windowsHide: true, cwd: validDir(cwd) ?? os.homedir() });
    } catch {
      resolve(null);
      return;
    }
    const finish = (value: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      finish(null);
    }, timeoutMs);
    proc.stdout?.on('data', (c: Buffer) => (out += c.toString('utf8')));
    proc.on('error', () => finish(null));
    proc.on('exit', (code) => finish(code === 0 ? out : null));
  });
}

let gitCheck = 0;
async function refreshGit(): Promise<void> {
  const ticket = ++gitCheck;
  const branch = await runCapture('git', ['rev-parse', '--abbrev-ref', 'HEAD'], 800);
  let name = branch ? branch.trim() : '';
  if (name === 'HEAD') {
    const hash = await runCapture('git', ['rev-parse', '--short', 'HEAD'], 800);
    name = hash ? hash.trim() : 'HEAD';
  }
  let dirty = false;
  if (name) {
    const status = await runCapture('git', ['status', '--porcelain'], 800);
    dirty = Boolean(status && status.trim());
  }
  if (ticket !== gitCheck) return;
  const nextBranch = name || null;
  if (nextBranch !== gitBranch || dirty !== gitDirty) {
    gitBranch = nextBranch;
    gitDirty = dirty;
  }
  broadcastState();
}

/**
 * Asks the shell for its current folder and last exit status with a hidden marker line.
 * Only sent while the shell has no child processes, so the probe never becomes input to a running program.
 */
function scheduleProbe(delayMs: number, attempt = 0): void {
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = setTimeout(() => {
    probeTimer = null;
    void probeCwd(attempt);
  }, delayMs);
}

async function probeCwd(attempt: number): Promise<void> {
  if (!isRunning() || !child || child.pid === undefined) return;
  const kids = isWin ? await windowsChildPids(child.pid) : await unixChildPids(child.pid);
  if (kids.length) {
    // A program is still running; try again later (up to ~2 minutes).
    if (attempt < 60) scheduleProbe(2000, attempt + 1);
    return;
  }
  probeSeq += 1;
  const tag = '__AUTO_CWD_' + probeSeq + '__:';
  const line = isWin
    ? 'Write-Output ("' + tag + '" + $(if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } elseif ($?) { 0 } else { 1 }) + "|" + (Get-Location).Path + [char]1 + $(if ($__AUTO_SRC) { $__AUTO_SRC } else { "u" }))'
    : 'printf "\\n' + tag + '%s|%s\\1%s\\n" "$?" "$PWD" "${__AUTO_SRC:-u}"';
  writeStdin(line + '\n');
}

function validDir(dir: unknown): string | null {
  if (typeof dir !== 'string' || !dir.trim()) return null;
  try {
    return existsSync(dir) ? path.resolve(dir) : null;
  } catch {
    return null;
  }
}

function quoteUnix(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function quotePowerShell(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'";
}

function cdCommand(dir: string): string {
  return isWin ? 'Set-Location -LiteralPath ' + quotePowerShell(dir) : 'cd -- ' + quoteUnix(dir);
}

/** Starts the shell if it is not running. defaultCwd is only used when the shell is (re)started. */
export function ensureTerminal(defaultCwd?: string | null): void {
  if (isRunning()) return;
  startShell(validDir(defaultCwd) ?? validDir(cwd) ?? os.homedir());
}

function startShell(dir: string): void {
  generation += 1;
  const gen = generation;
  cwd = dir;
  exitCode = null;
  // Ask git, ls, yarn, node, etc. to emit ANSI colors; the Terminal tab renders them.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    FORCE_COLOR: '1',
    CLICOLOR: '1',
    CLICOLOR_FORCE: '1',
    PYTHONIOENCODING: 'utf-8',
  };
  delete env.NO_COLOR;
  scanTail = '';
  if (!isWin && !env.LANG) env.LANG = 'en_US.UTF-8';
  let proc: ChildProcess;
  if (isWin) {
    shellName = 'PowerShell';
    proc = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NoExit', '-Command', '-'], {
      cwd: dir,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } else {
    const shell = unixShell();
    shellName = path.basename(shell);
    proc = spawn(shell, [], { cwd: dir, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  }
  child = proc;
  proc.stdout?.setEncoding('utf8');
  proc.stderr?.setEncoding('utf8');
  proc.stdout?.on('data', (chunk: string) => {
    if (gen === generation) handleOutput('stdout', chunk);
  });
  proc.stderr?.on('data', (chunk: string) => {
    if (gen === generation) handleOutput('stderr', chunk);
  });
  proc.stdin?.on('error', () => undefined);
  proc.on('error', (error) => {
    if (gen !== generation) return;
    push('system', 'Could not start the shell: ' + error.message + '\n');
    child = null;
    broadcastState();
  });
  proc.on('exit', (code, signal) => {
    if (gen !== generation) return;
    exitCode = code;
    child = null;
    push('system', '\n[shell exited' + (code !== null ? ' with code ' + code : signal ? ' (' + signal + ')' : '') + ']\n');
    broadcastState();
  });
  push('system', '[' + shellName + ' started in ' + dir + ']\n');
  scheduleProbe(300);
  if (isWin) {
    proc.stdin?.write('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8\r\n');
  }
  broadcastState();
}

function killTree(proc: ChildProcess | null): void {
  if (!proc || proc.exitCode !== null || proc.pid === undefined) return;
  if (isWin) {
    spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true });
  } else {
    try {
      process.kill(-proc.pid, 'SIGKILL');
    } catch {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }
}

function writeStdin(text: string): boolean {
  if (!child || !child.stdin || child.stdin.destroyed) return false;
  child.stdin.write(isWin ? text.replace(/\r?\n/g, '\r\n') : text);
  return true;
}

const CLEAR_COMMANDS = new Set(['clear', 'cls', 'clear-host']);

/** Writes a line (a command) to the shell and echoes it into the log. */
export function terminalWrite(command: string, defaultCwd?: string | null): TerminalState {
  ensureTerminal(defaultCwd);
  const line = command.replace(/[\r\n]+$/, '');
  // Without a TTY, clear/cls/Clear-Host fail or print escape codes: clear the buffer ourselves.
  if (CLEAR_COMMANDS.has(line.trim().toLowerCase())) {
    terminalClear();
    return terminalState();
  }
  push('input', '> ' + line + '\n');
  writeStdin(isWin ? '$__AUTO_SRC = "u"\n' : '__AUTO_SRC=u\n');
  if (!writeStdin(line + '\n')) push('system', '[terminal is not running]\n');
  trackCd(line);
  scheduleProbe(500);
  return terminalState();
}

/** Sends raw text to the running process (adds a newline when missing). */
export function terminalSend(text: string, defaultCwd?: string | null): TerminalState {
  ensureTerminal(defaultCwd);
  const payload = /\r?\n$/.test(text) ? text : text + '\n';
  push('input', payload);
  if (!writeStdin(payload)) push('system', '[terminal is not running]\n');
  scheduleProbe(800);
  return terminalState();
}

/** Best-effort cwd tracking for simple cd commands typed by the user or the agent. */
function trackCd(line: string): void {
  const m = line.trim().match(/^(?:cd|chdir|sl|set-location)(?:\s+(?:-literalpath|-path))?\s+(.+)$/i);
  if (!m) {
    if (/^(?:cd|chdir)\s*$/i.test(line.trim()) && !isWin) cwd = os.homedir();
    return;
  }
  let target = m[1].trim().replace(/^['"]|['"]$/g, '');
  if (!target || target === '~') target = os.homedir();
  else if (target.startsWith('~/') || target.startsWith('~\\')) target = path.join(os.homedir(), target.slice(2));
  const resolved = path.isAbsolute(target) ? target : path.resolve(cwd, target);
  if (validDir(resolved)) {
    cwd = resolved;
    broadcastState();
  }
}

/** Lists descendant process ids of pid on Windows (children first is not required; taskkill /T handles trees). */
function windowsChildPids(pid: number): Promise<number[]> {
  return new Promise((resolve) => {
    const ps = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process -Filter "ParentProcessId=' + pid + '" | Select-Object -ExpandProperty ProcessId'],
      { windowsHide: true },
    );
    let out = '';
    ps.stdout?.on('data', (c: Buffer) => (out += c.toString('utf8')));
    ps.on('error', () => resolve([]));
    ps.on('exit', () => resolve(out.split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 0)));
  });
}

/** Direct child process ids of pid (macOS and Linux). */
function unixChildPids(pid: number): Promise<number[]> {
  return new Promise((resolve) => {
    const ps = spawn('ps', ['-A', '-o', 'pid=,ppid=']);
    let out = '';
    ps.stdout?.on('data', (c: Buffer) => (out += c.toString('utf8')));
    ps.on('error', () => resolve([]));
    ps.on('exit', () => {
      const kids: number[] = [];
      for (const line of out.split('\n')) {
        const parts = line.trim().split(/\s+/).map(Number);
        if (parts.length === 2 && parts[1] === pid && parts[0] > 0) kids.push(parts[0]);
      }
      resolve(kids);
    });
  });
}

/** Ctrl+C: interrupts the foreground command without closing the shell when possible. */
export async function terminalInterrupt(): Promise<TerminalState> {
  if (!isRunning() || !child || child.pid === undefined) return terminalState();
  push('input', '^C\n');
  if (isWin) {
    // Pipes have no console, so Ctrl+C cannot be delivered; stop the shell's child processes instead.
    const kids = await windowsChildPids(child.pid);
    for (const pid of kids) spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    if (!kids.length) push('system', '[nothing to interrupt]\n');
  } else {
    // Without a tty the shell itself dies on SIGINT, so interrupt only its child processes.
    const kids = await unixChildPids(child.pid);
    for (const pid of kids) {
      try {
        process.kill(pid, 'SIGINT');
      } catch {
        // already gone
      }
    }
    if (!kids.length) push('system', '[nothing to interrupt]\n');
  }
  return terminalState();
}

export function terminalClear(): TerminalState {
  entries = [];
  bufferChars = 0;
  send('terminal:cleared', { lastId: nextId - 1 });
  return terminalState();
}

export function terminalRestart(dir?: unknown, defaultCwd?: string | null): TerminalState {
  const old = child;
  generation += 1; // silence exit messages from the old shell
  child = null;
  killTree(old);
  const target = validDir(dir) ?? validDir(cwd) ?? validDir(defaultCwd) ?? os.homedir();
  push('system', '\n[restarting terminal]\n');
  startShell(target);
  return terminalState();
}

export function terminalSetCwd(dir: unknown, defaultCwd?: string | null): TerminalState {
  const target = validDir(dir);
  if (!target) return terminalState();
  ensureTerminal(defaultCwd);
  push('input', '> cd ' + target + '\n');
  writeStdin(cdCommand(target) + '\n');
  cwd = target;
  broadcastState();
  void refreshGit();
  return terminalState();
}

export function destroyAgentTerminal(): void {
  const old = child;
  generation += 1;
  child = null;
  killTree(old);
}

/** Called when the agent starts a run, so its terminal commands use the workspace folder in Work mode. */
export function setTerminalDefaultCwd(dir: string | null): void {
  if (!isRunning() && !entries.length) cwd = validDir(dir) ?? os.homedir();
}

function stripAnsi(input: string): string {
  return input
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/[\u001b\u009b][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/[^\n]\r/g, '');
}

function textSince(afterId: number): string {
  return stripAnsi(
    entries
      .filter((e) => e.id > afterId)
      .map((e) => e.text)
      .join(''),
  );
}

export function terminalRecentText(maxChars = 20000): string {
  const all = stripAnsi(visibleEntries().map((e) => e.text).join(''));
  return all.length > maxChars ? '... (earlier output omitted)\n' + all.slice(-maxChars) : all;
}

function markerFor(id: string): RegExp {
  return new RegExp('__AUTO_DONE_' + id + '__:(-?\\d*)');
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface TerminalRunResult {
  output: string;
  done: boolean;
  exitCode: number | null;
  shellExited: boolean;
}

/**
 * Runs a command in the shared terminal and waits for a hidden completion marker, a timeout,
 * or the shell exiting. The marker lines are kept out of the visible log.
 */
export async function terminalRun(
  command: string,
  options: { timeoutMs?: number; cwd?: string | null; defaultCwd?: string | null; signal?: AbortSignal } = {},
): Promise<TerminalRunResult> {
  ensureTerminal(options.defaultCwd);
  if (CLEAR_COMMANDS.has(command.trim().toLowerCase())) {
    terminalClear();
    return { output: '(terminal cleared)', done: true, exitCode: 0, shellExited: false };
  }
  if (options.cwd && validDir(options.cwd) && validDir(options.cwd) !== cwd) {
    terminalSetCwd(options.cwd);
    await sleep(300, options.signal);
  }
  const startId = nextId - 1;
  const gen = generation;
  const id = Math.random().toString(36).slice(2, 10);
  const marker = markerFor(id);
  push('input', '> ' + command.trim() + '\n');
  trackCd(command);
  const markerLine = isWin
    ? 'Write-Output ("__AUTO_DONE_' + id + '__:" + $(if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } elseif ($?) { 0 } else { 1 }))'
    : 'printf "\\n__AUTO_DONE_' + id + '__:%s\\n" "$?"';
  writeStdin((isWin ? '$__AUTO_SRC = "a"\n' : '__AUTO_SRC=a\n') + command.replace(/[\r\n]+$/, '') + '\n' + markerLine + '\n');

  const timeout = Math.min(600000, Math.max(500, options.timeoutMs ?? 30000));
  const started = Date.now();
  let code: number | null = null;
  let done = false;
  for (;;) {
    await sleep(150, options.signal);
    const raw = entries.filter((e) => e.id > startId && e.stream !== 'input').map((e) => e.text).join('');
    const m = raw.match(marker);
    if (m) {
      done = true;
      code = m[1] ? Number(m[1]) : null;
      // Give trailing output a moment to arrive.
      await sleep(100, options.signal);
      break;
    }
    if (gen !== generation || !isRunning()) break;
    if (Date.now() - started >= timeout) break;
  }
  // Remove marker echoes/lines from the visible buffer.
  let removed = 0;
  entries = entries.filter((e) => {
    const hit = e.stream !== 'input' && e.text.includes('__AUTO_DONE_' + id + '__');
    if (hit && !new RegExp('^\\s*__AUTO_DONE_' + id + '__:-?\\d*\\s*$').test(e.text)) {
      // Chunk contains other output too: strip only the marker lines.
      const cleaned = e.text.replace(new RegExp('[^\\n]*__AUTO_DONE_' + id + '__[^\\n]*\\n?', 'g'), '');
      bufferChars -= e.text.length - cleaned.length;
      e.text = cleaned;
      return cleaned.length > 0;
    }
    if (hit) removed += e.text.length;
    return !hit;
  });
  bufferChars -= removed;
  if (removed) send('terminal:reset', terminalSnapshot());

  let output = textSince(startId).replace(new RegExp('[^\\n]*__AUTO_DONE_' + id + '__[^\\n]*\\n?', 'g'), '');
  // Drop the echoed marker command if the shell echoed stdin.
  output = output.replace(new RegExp('[^\\n]*Write-Output \\("__AUTO_DONE_' + id + '[^\\n]*\\n?', 'g'), '');
  output = output.replace(new RegExp('[^\\n]*printf "\\\\\\\\n__AUTO_DONE_' + id + '[^\\n]*\\n?', 'g'), '');
  if (output.length > 20000) output = '... (earlier output omitted)\n' + output.slice(-20000);
  if (done && code !== null) lastStatus = code;
  scheduleProbe(300);
  return { output: output.trim(), done, exitCode: code, shellExited: !isRunning() };
}
