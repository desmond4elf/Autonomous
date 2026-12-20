import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ToolOutput } from './shared';
import {
  announceComputerAction,
  computerGeometry,
  isComputerUseActive,
  isComputerUsePaused,
  physicalClick,
  pressKeys,
  typeChunk,
} from './computerUse';

const NOT_SUPPORTED = 'Reading the screen through accessibility is not supported on this system.';

interface UiaItem {
  id: string;
  rid: string;
  depth: number;
  type: string;
  name: string;
  value: string | null;
  enabled: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface UiaReply {
  ok: boolean;
  error?: string;
  window?: { title: string; type: string };
  items?: UiaItem[] | UiaItem;
  truncated?: boolean;
  element?: UiaItem;
  done?: string;
}

function scriptFile(): string {
  const name = process.platform === 'darwin' ? 'mac-uia.js' : process.platform === 'linux' ? 'linux-uia.py' : 'win-uia.ps1';
  const candidates = [path.join(process.cwd(), 'electron', name), path.join(process.resourcesPath ?? '', name)];
  return candidates.find((file) => existsSync(file)) ?? candidates[0];
}

function helperCommand(file: string): { exe: string; args: string[] } {
  if (process.platform === 'darwin') return { exe: '/usr/bin/osascript', args: ['-l', 'JavaScript', file] };
  if (process.platform === 'linux') return { exe: 'python3', args: ['-u', file] };
  return { exe: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file] };
}

function accessibilitySupported(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux';
}

function runUia(request: Record<string, unknown>, signal: AbortSignal): Promise<UiaReply> {
  return new Promise((resolve) => {
    const launch = helperCommand(scriptFile());
    const child = spawn(launch.exe, launch.args, {
      windowsHide: true,
      env: { ...process.env, EA_UIA_REQUEST: JSON.stringify(request), PYTHONIOENCODING: 'utf-8' },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8');
    });
    const timer = setTimeout(() => child.kill(), 25000);
    const onAbort = () => child.kill();
    signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, error: error.message });
    });
    child.on('close', () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      const start = out.indexOf('{');
      try {
        const parsed = JSON.parse(out.slice(start)) as UiaReply;
        if (parsed.items && !Array.isArray(parsed.items)) parsed.items = [parsed.items];
        resolve(parsed);
      } catch {
        resolve({ ok: false, error: (err.trim().split(/\r?\n/)[0] || 'The accessibility reader returned no data.').slice(0, 300) });
      }
    });
  });
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Runs computer_read_screen, computer_click_element or computer_set_text. */
export async function executeUiaTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutput> {
  if (!accessibilitySupported()) return { ok: false, output: NOT_SUPPORTED };
  if (!isComputerUseActive()) {
    return { ok: false, output: 'Computer use is off. Ask the user to turn it on in Settings > Computer use, then try again.' };
  }
  if (isComputerUsePaused()) {
    return { ok: false, output: 'Computer use is paused. The user can still chat. Do not use the mouse, keyboard, or screen until they resume computer use.' };
  }
  const geometry = await computerGeometry();
  const sx = geometry.imgW / geometry.physW;
  const sy = geometry.imgH / geometry.physH;
  const toImg = (x: number, y: number) => Math.round(x * sx) + ',' + Math.round(y * sy);
  const windowArg = text(args.window);

  if (name === 'computer_read_screen') {
    announceComputerAction('read_screen');
    const depth = typeof args.depth === 'number' ? Math.min(12, Math.max(1, Math.round(args.depth))) : undefined;
    const max = typeof args.max === 'number' ? Math.min(120, Math.max(5, Math.round(args.max))) : 60;
    const reply = await runUia({ op: 'read', window: windowArg, depth, max }, signal);
    if (!reply.ok) return { ok: false, output: reply.error ?? 'Could not read the screen.' };
    const items = (reply.items as UiaItem[] | undefined) ?? [];
    if (!items.length) {
      return { ok: true, output: 'The accessibility tree is empty for this window.' };
    }
    const lines = items.map((item) => {
      const indent = '  '.repeat(Math.min(item.depth, 8));
      const value = item.value ? ' = "' + item.value + '"' : '';
      const disabled = item.enabled ? '' : ' disabled';
      const bounds = ' [' + toImg(item.x - item.w / 2, item.y - item.h / 2) + ' ' + Math.round(item.w * sx) + 'x' + Math.round(item.h * sy) + ']';
      return indent + '[' + item.id + '] ' + item.type + (item.name ? ' "' + item.name + '"' : '') + value + disabled + ' @' + toImg(item.x, item.y) + bounds;
    });
    let body = lines.join('\n');
    if (body.length > 6000) body = body.slice(0, 6000) + '\n... (truncated)';
    const head =
      (windowArg === 'desktop' ? 'Top-level windows' : 'Window: "' + (reply.window?.title ?? '') + '"') +
      '. Format: [id] role "name" = "value" @center x,y [left,top WxH].' +
      (reply.truncated ? ' List truncated; narrow with depth or a window name.' : '');
    return { ok: true, output: head + '\n' + body };
  }

  const id = text(args.id);
  const elName = text(args.name);
  if (!id && !elName) return { ok: false, output: 'Give id (from computer_read_screen) or name, optionally with type.' };
  const set = name === 'computer_set_text';
  if (set && typeof args.text !== 'string') return { ok: false, output: 'text is required' };
  const reply = await runUia(
    { op: 'find', window: windowArg, id, name: elName, type: text(args.type), set, text: set ? args.text : undefined, depth: 12, max: 400 },
    signal,
  );
  if (!reply.ok || !reply.element) return { ok: false, output: reply.error ?? 'Element not found.' };
  const el = reply.element;
  const label = el.type + (el.name ? ' "' + el.name + '"' : '') + ' [' + el.id + ']';

  if (set) {
    if (reply.done === 'value') {
      announceComputerAction('type');
      return { ok: true, output: 'Set the text of ' + label + '.' };
    }
    // No writable Value pattern: focus/click it, select all and type.
    announceComputerAction('type');
    if (reply.done !== 'focused') await physicalClick(el.x, el.y, 'left', 1);
    await pressKeys(process.platform === 'darwin' ? 'cmd+a' : 'ctrl+a');
    const value = String(args.text);
    for (let i = 0; i < value.length; i += 80) await typeChunk(value.slice(i, i + 80));
    return { ok: true, output: 'Typed the text into ' + label + ' at @' + toImg(el.x, el.y) + '.' };
  }

  if (reply.done) {
    announceComputerAction('click', label);
    return { ok: true, output: 'Activated ' + label + ' (' + reply.done + ').' };
  }
  announceComputerAction('click', label);
  await physicalClick(el.x, el.y, 'left', 1);
  return { ok: true, output: 'Clicked ' + label + ' at @' + toImg(el.x, el.y) + '.' };
}

/**
 * Short UI Automation summary of the foreground window (Windows), appended to action results
 * instead of taking a screenshot after each action. Returns '' when unavailable.
 */
export async function foregroundSummary(signal: AbortSignal): Promise<string> {
  if (!accessibilitySupported() || !isComputerUseActive()) return '';
  try {
    const reply = await runUia({ op: 'read', window: '', depth: 3, max: 25 }, signal);
    if (!reply.ok) return '';
    const items = ((reply.items as UiaItem[] | undefined) ?? []).slice(0, 25);
    if (!items.length) return '';
    const names = items
      .filter((item) => item.name)
      .map((item) => '[' + item.id + '] ' + item.type + ' "' + item.name.slice(0, 60) + '"');
    return 'Foreground window "' + (reply.window?.title ?? '') + '" now: ' + (names.join('; ') || items.length + ' unnamed controls') + '.';
  } catch {
    return '';
  }
}

export function isUiaTool(name: string): boolean {
  return name === 'computer_read_screen' || name === 'computer_click_element' || name === 'computer_set_text';
}
