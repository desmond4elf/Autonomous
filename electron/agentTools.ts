import { spawn } from 'node:child_process';
import { launchedKind, hasGuiDescendant, explicitlyWaits, reportsServerReady, type LaunchKind } from './commandLaunch';
import { existsSync, realpathSync } from 'node:fs';
import { synthesizesInput } from './inputGuard';
import { resolveCommandFolder, folderExists, MISSING_WORK_FOLDER } from './commandFolder';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isComputerTool, WRITE_TOOLS } from './agentPrompt';
import { executeMcpTool, isMcpToolName } from './mcpClient';
import { executeComputerTool } from './computerTools';
import { executeUnifiedComputerTool, isUnifiedComputerTool } from './unifiedComputer';
import { executeUiaTool, isUiaTool } from './uiaTools';
import { withForegroundSummary, type ScreenReadState } from './computerTools';
import type { ToolOutput } from './shared';

export type { ToolOutput };

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.vite', '.next', 'dist-electron', '.yarn', 'coverage', 'target']);
const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 60000;

export function needsApproval(name: string): boolean {
  return (WRITE_TOOLS as readonly string[]).includes(name);
}

function truncate(text: string, max = MAX_OUTPUT_CHARS): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.7);
  const tail = max - head;
  return `${text.slice(0, head)}\n\n… [${text.length - max} characters truncated] …\n\n${text.slice(-tail)}`;
}

function isInside(base: string, target: string): boolean {
  // Windows paths are case-insensitive; compare them that way.
  if (process.platform === 'win32') {
    base = base.toLowerCase();
    target = target.toLowerCase();
  }
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/** Resolves a user/model supplied path and rejects anything outside the working folder (symlinks included). */
export function resolveInside(root: string, input: unknown): string {
  const base = path.resolve(root);
  const raw = typeof input === 'string' && input.trim() ? input.trim() : '.';
  const target = path.resolve(base, raw);
  if (!isInside(base, target)) throw new Error(`Path is outside the chat folder: ${raw}`);
  try {
    const realBase = realpathSync.native(base);
    let probe = target;
    while (!existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
    const realProbe = realpathSync.native(probe);
    if (!isInside(realBase, realProbe)) throw new Error(`Path is outside the chat folder: ${raw}`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Path is outside')) throw error;
  }
  return target;
}

function rel(root: string, target: string): string {
  return path.relative(path.resolve(root), target).split(path.sep).join('/') || '.';
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function int(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : undefined;
}

async function listDir(root: string, args: Record<string, unknown>): Promise<string> {
  const dir = resolveInside(root, args.path);
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  const lines: string[] = [];
  for (const entry of entries.slice(0, 500)) {
    if (entry.isDirectory()) {
      lines.push(`${entry.name}/`);
    } else {
      let size = '';
      try {
        size = ` (${(await stat(path.join(dir, entry.name))).size} bytes)`;
      } catch {
        // ignore
      }
      lines.push(entry.name + size);
    }
  }
  if (entries.length > 500) lines.push(`… ${entries.length - 500} more entries`);
  return `${rel(root, dir)}/ (${entries.length} entries)\n${lines.join('\n') || '(empty)'}`;
}

async function readTextFile(root: string, args: Record<string, unknown>): Promise<string> {
  const file = resolveInside(root, args.path);
  const info = await stat(file);
  if (info.isDirectory()) throw new Error('That path is a folder. Use list_dir.');
  if (info.size > MAX_READ_BYTES) throw new Error(`File is too large to read (${info.size} bytes).`);
  const buffer = await readFile(file);
  if (buffer.includes(0)) throw new Error('That looks like a binary file.');
  const lines = buffer.toString('utf8').split(/\r?\n/);
  const start = Math.max(1, int(args.start_line) ?? 1);
  const end = Math.min(lines.length, int(args.end_line) ?? lines.length);
  const width = String(end).length;
  const body = lines
    .slice(start - 1, end)
    .map((line, i) => `${String(start + i).padStart(width, ' ')}| ${line}`)
    .join('\n');
  return truncate(`${rel(root, file)} (lines ${start}-${end} of ${lines.length})\n${body}`);
}

function globToRegExp(patterns: string): RegExp[] {
  return patterns
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i'));
}

async function searchFiles(root: string, args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
  const query = str(args.query);
  if (!query) throw new Error('query is required');
  const start = resolveInside(root, args.path);
  const flags = args.case_sensitive === true ? '' : 'i';
  const pattern = args.regex === true ? new RegExp(query, flags) : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
  const include = str(args.include) ? globToRegExp(str(args.include) as string) : [];
  const matches: string[] = [];
  let filesScanned = 0;
  const stack = [start];
  while (stack.length && matches.length < 200 && filesScanned < 5000) {
    if (signal.aborted) throw new Error('Aborted');
    const dir = stack.pop() as string;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (include.length && !include.some((re) => re.test(entry.name))) continue;
      filesScanned += 1;
      try {
        const info = await stat(full);
        if (info.size > 1024 * 1024) continue;
        const buffer = await readFile(full);
        if (buffer.includes(0)) continue;
        const lines = buffer.toString('utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length && matches.length < 200; i += 1) {
          if (pattern.test(lines[i])) {
            matches.push(`${rel(root, full)}:${i + 1}: ${lines[i].trim().slice(0, 300)}`);
          }
        }
      } catch {
        // unreadable file
      }
    }
  }
  if (!matches.length) return `No matches for "${query}" (${filesScanned} files searched).`;
  const more = matches.length >= 200 ? '\n… stopped at 200 matches' : '';
  return truncate(`${matches.length} matches (${filesScanned} files searched):\n${matches.join('\n')}${more}`);
}

async function writeTextFile(root: string, args: Record<string, unknown>): Promise<string> {
  const file = resolveInside(root, args.path);
  const content = str(args.content);
  if (content === undefined) throw new Error('content is required');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, 'utf8');
  return `Wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${rel(root, file)}.`;
}

async function editTextFile(root: string, args: Record<string, unknown>): Promise<string> {
  const file = resolveInside(root, args.path);
  const oldString = str(args.old_string);
  const newString = str(args.new_string);
  if (!oldString) throw new Error('old_string is required and cannot be empty');
  if (newString === undefined) throw new Error('new_string is required');
  const original = await readFile(file, 'utf8');
  let count = original.split(oldString).length - 1;
  let text = original;
  let oldUsed = oldString;
  let newUsed = newString;
  // Tolerate LF vs CRLF differences between the model and the file.
  if (count === 0 && original.includes('\r\n') && !oldString.includes('\r\n')) {
    oldUsed = oldString.replace(/\n/g, '\r\n');
    newUsed = newString.replace(/\r?\n/g, '\r\n');
    count = original.split(oldUsed).length - 1;
  }
  if (count === 0) throw new Error('old_string was not found in the file. Read the file again and copy the exact text.');
  if (count > 1 && args.replace_all !== true) {
    throw new Error(`old_string matches ${count} times. Add more surrounding context or set replace_all.`);
  }
  text = args.replace_all === true ? original.split(oldUsed).join(newUsed) : original.replace(oldUsed, () => newUsed);
  await writeFile(file, text, 'utf8');
  return `Edited ${rel(root, file)} (${args.replace_all === true ? count : 1} replacement${count > 1 && args.replace_all === true ? 's' : ''}).`;
}

/** The user's login shell on macOS/Linux (SHELL env, falling back to bash, then sh). */
function userShell(): string {
  const fromEnv = process.env.SHELL;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  if (existsSync('/bin/bash')) return '/bin/bash';
  return '/bin/sh';
}

function commandWouldCloseApp(command: string): boolean {
  const text = command.toLowerCase();
  const kills = /\b(taskkill|stop-process|kill|pkill|killall)\b/.test(text);
  if (!kills) return false;
  if (/\b(autonomous|electron)\b/.test(text)) return true;
  if (text.includes(String(process.pid))) return true;
  return false;
}

function runCommand(root: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutput> {
  const command = str(args.command);
  if (!command || !command.trim()) return Promise.resolve({ ok: false, output: 'command is required' });
  if (commandWouldCloseApp(command)) {
    return Promise.resolve({ ok: false, output: 'Not done: the model cannot close or kill the Autonomous app.' });
  }
  const timeout = Math.min(600000, Math.max(1000, int(args.timeout_ms) ?? 120000));
  const isWin = process.platform === 'win32';
  return new Promise((resolve) => {
    const child = isWin
      ? spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $OutputEncoding=[Text.Encoding]::UTF8; ${command}`,
          ],
          { cwd: path.resolve(root), windowsHide: true },
        )
      : spawn(userShell(), ['-lc', command], { cwd: path.resolve(root), detached: true });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let finished = false;
    const cap = 400000;
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < cap) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < cap) stderr += chunk.toString('utf8');
    });
    child.stdin?.end();
    const kill = () => {
      if (child.exitCode !== null || child.pid === undefined) return;
      if (isWin) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      } else {
        // Kill the whole process group started with detached: true.
        try {
          if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeout);
    const onAbort = () => {
      aborted = true;
      kill();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();

    let launchTimer: ReturnType<typeof setTimeout> | undefined;
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    let initialKind: LaunchKind | null = null;
    try {
      initialKind = args.background === true ? 'process' : args.wait === true ? null : launchedKind(command, path.resolve(root));
    } catch {}
    const mustWait = args.wait === true || (args.background !== true && explicitlyWaits(command));

    const detach = (kind: LaunchKind) => {
      if (finished || timedOut || aborted) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(launchTimer);
      clearTimeout(exitTimer);
      signal.removeEventListener('abort', onAbort);
      const status = kind === 'app'
        ? 'Application started. The application was left running; continue with the desktop tools or the next step. Do not launch it again.'
        : 'Process started. It is still running in the background. Continue with the next step; do not launch it again.';
      const parts = [status + (child.pid !== undefined ? ' (PID ' + child.pid + ')' : '')];
      if (stdout.trim()) parts.push('--- stdout ---\n' + truncate(stdout.trimEnd(), 20000));
      if (stderr.trim()) parts.push('--- stderr ---\n' + truncate(stderr.trimEnd(), 10000));
      // Keep draining output so a later write cannot terminate or block the detached application.
      child.stdout?.removeAllListeners('data');
      child.stderr?.removeAllListeners('data');
      child.stdout?.resume();
      child.stderr?.resume();
      (child.stdout as (NodeJS.ReadableStream & { unref?: () => void }) | null)?.unref?.();
      (child.stderr as (NodeJS.ReadableStream & { unref?: () => void }) | null)?.unref?.();
      child.unref();
      resolve({ ok: true, output: parts.join('\n') });
    };

    const started = Date.now();
    const checkLaunch = async () => {
      if (finished || timedOut || aborted) return;
      try {
        if (initialKind) {
          detach(initialKind);
          return;
        }
        if (reportsServerReady(stdout + '\n' + stderr)) {
          detach('process');
          return;
        }
        if (child.pid !== undefined && await hasGuiDescendant(child.pid)) {
          detach('app');
          return;
        }
      } catch {}
      if (!finished && !timedOut && !aborted) {
        const elapsed = Date.now() - started;
        launchTimer = setTimeout(checkLaunch, isWin ? (elapsed < 15000 ? 4000 : 10000) : (elapsed < 15000 ? 2000 : 5000));
      }
    };
    if (!mustWait) {
      launchTimer = setTimeout(checkLaunch, Math.max(200, Math.min(initialKind ? 2000 : 3000, timeout - 300)));
    }

    // A background child can inherit stdout/stderr and keep them open after the shell exits.
    child.on('exit', (code) => {
      if (finished) return;
      exitTimer = setTimeout(() => {
        if (finished) return;
        if (!mustWait && code === 0) detach(initialKind ?? 'process');
        else {
          finish(code);
          child.stdout?.destroy();
          child.stderr?.destroy();
        }
      }, 1000);
    });

    const finish = (code: number | null, error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(launchTimer);
      clearTimeout(exitTimer);
      signal.removeEventListener('abort', onAbort);
      const status = error
        ? `failed to start: ${error.message}`
        : `exit code ${code ?? 'unknown'}${timedOut ? ` (timed out after ${timeout} ms)` : ''}${aborted ? ' (stopped because the chat was stopped or the run was aborted, not because of the command itself)' : ''}`;
      const parts = [status];
      if (stdout.trim()) parts.push('--- stdout ---\n' + truncate(stdout.trimEnd(), 20000));
      if (stderr.trim()) parts.push('--- stderr ---\n' + truncate(stderr.trimEnd(), 10000));
      resolve({ ok: !error && code === 0 && !timedOut && !aborted, output: parts.join('\n') });
    };
    child.on('error', (error) => finish(null, error));
    child.on('close', (code) => finish(code));
  });
}

export async function executeTool(
  name: string,
  rawArgs: string,
  root: string,
  signal: AbortSignal,
  options: { noVision?: boolean; screenRead?: ScreenReadState; workMode?: boolean } = {},
): Promise<ToolOutput> {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = rawArgs && rawArgs.trim() ? JSON.parse(rawArgs) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, output: 'The tool arguments were not valid JSON. Next: send the call again with a valid JSON object containing the required arguments.' };
  }
  if (isMcpToolName(name)) return executeMcpTool(name, args, signal);
  if (isUnifiedComputerTool(name)) {
    return executeUnifiedComputerTool(name, args, signal, { noVision: options.noVision === true, screenRead: options.screenRead });
  }
  if (isUiaTool(name)) {
    const result = await executeUiaTool(name, args, signal);
    if (name === 'computer_read_screen' && options.screenRead) {
      options.screenRead.attempted = true;
      const text = result.output;
      options.screenRead.unhelpful =
        !result.ok || /empty|not supported|could not read/i.test(text) || text.split('\n').filter((line) => line.trim()).length <= 2;
    }
    return withForegroundSummary(name, result, signal);
  }
  if (isComputerTool(name)) {
    const result = await executeComputerTool(name, args, signal, { noVision: options.noVision === true, screenRead: options.screenRead });
    return withForegroundSummary(name, result, signal);
  }
  const fileTools = ['list_dir', 'read_file', 'search_files', 'write_file', 'edit_file'];
  if (options.workMode && (name === 'run_command' || fileTools.includes(name)) && !folderExists(root)) {
    return { ok: false, output: MISSING_WORK_FOLDER + (root ? ' Working folder: ' + root : '') };
  }
  if (name === 'run_command') {
    // Chat mode always runs in the home folder. Work mode runs in its existing folder; never recreate it.
    const folder = resolveCommandFolder(root, {}, Boolean(options.workMode));
    if (folder.missing) return { ok: false, output: folder.note };
    const commandText = typeof args.command === 'string' ? args.command : '';
    if (synthesizesInput(commandText)) {
      return { ok: false, output: 'Not run: mouse and keyboard input must go through the computer tool. Use the click action with coordinates from the latest screenshot.' };
    }
    const result = await runCommand(folder.dir, args, signal);
    return folder.note ? { ...result, output: result.output + '\n(' + folder.note + ' Working folder: ' + folder.dir + ')' } : result;
  }
  if (fileTools.includes(name) && !folderExists(root)) {
    return { ok: false, output: MISSING_WORK_FOLDER + (root ? ' Working folder: ' + root : '') };
  }
  try {
    switch (name) {
      case 'list_dir':
        return { ok: true, output: await listDir(root, args) };
      case 'read_file':
        return { ok: true, output: await readTextFile(root, args) };
      case 'search_files':
        return { ok: true, output: await searchFiles(root, args, signal) };
      case 'write_file':
        return { ok: true, output: await writeTextFile(root, args) };
      case 'edit_file':
        return { ok: true, output: await editTextFile(root, args) };
      case 'run_command':
        return await runCommand(root, args, signal);
      default:
        return { ok: false, output: `Unknown tool: ${name}` };
    }
  } catch (error) {
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
}
