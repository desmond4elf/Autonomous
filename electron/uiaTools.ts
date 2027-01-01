import { showTargetHighlight, type HighlightRect } from './virtualCursor';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ToolOutput } from './shared';
import {
  announceComputerAction,
  computerGeometry,
  ensureComputerUseRunning,
  COMPUTER_USE_OFF,
  isComputerUseActive,
  physicalClick,
  pressKeys,
  typeChunk,
  selectDisplayForPoint,
  desktopWindowInfo,
  trackInputTarget,
  showCoveredWindow,
  desktopWindowAt,
} from './computerUse';
import { computerErrorHint } from './snapshotLogic';

let targetWindow = '';

/** Remember the app window the agent is working with, independently of which window is in front. */
export function setUiaTarget(id: string): void {
  targetWindow = id;
}

export async function findAccessibilityElement(
  window: string,
  element: string,
  signal: AbortSignal,
): Promise<boolean> {
  const request: Record<string, unknown> = { op: 'read', window, depth: 20, max: 400 };
  if (!window && targetWindow && process.platform === 'win32') request.targetHandle = targetWindow;
  const reply = await runUia(request, signal);
  if (!reply.ok) return false;
  const want = element.toLowerCase();
  return ((reply.items as UiaItem[] | undefined) ?? []).some(
    (item) => (item.name || '').toLowerCase().includes(want) || String(item.value ?? '').toLowerCase().includes(want),
  );
}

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
  handle?: string;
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
  return runUiaProcess(request, signal).then((reply) => {
    rememberElements(reply);
    return reply;
  });
}

function runUiaProcess(request: Record<string, unknown>, signal: AbortSignal): Promise<UiaReply> {
  return new Promise((resolve) => {
    const launch = helperCommand(scriptFile());
    const child = spawn(launch.exe, launch.args, {
      windowsHide: true,
      env: { ...process.env, EA_UIA_REQUEST: JSON.stringify(request), PYTHONIOENCODING: 'utf-8' },
    });
    let out = '';
    let err = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8');
    });
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 25000);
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
      if (signal.aborted || timedOut) {
        resolve({ ok: false, error: timedOut
          ? 'The accessibility reader timed out because the app did not respond.'
          : 'Aborted' });
        return;
      }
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

const knownElements = new Map<string, { name: string; type: string; handle: string }>();

let cachedElements: { rect: HighlightRect; handle: string; at: number }[] = [];

function cacheElementBounds(reply: UiaReply): void {
  if (!reply.ok) return;
  const now = Date.now();
  const items = Array.isArray(reply.items) ? reply.items : [];
  if (items.length) {
    cachedElements = items
      .filter((item) => item.w > 0 && item.h > 0 && !['Window', 'Pane', 'Document', 'Custom'].includes(item.type))
      .map((item) => ({ rect: { x: item.x - item.w / 2, y: item.y - item.h / 2, w: item.w, h: item.h }, handle: String(reply.handle ?? ''), at: now }));
  }
  if (reply.element && reply.element.w > 0 && reply.element.h > 0) {
    const e = reply.element;
    cachedElements.push({ rect: { x: e.x - e.w / 2, y: e.y - e.h / 2, w: e.w, h: e.h }, handle: String(reply.handle ?? ''), at: now });
  }
}

/** The smallest recently read accessibility control containing a physical point. */
export function accessibilityHighlightAt(x: number, y: number): HighlightRect | null {
  const now = Date.now();
  let best: HighlightRect | null = null;
  for (const item of cachedElements) {
    const r = item.rect;
    if (now - item.at > 15000) continue;
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h && r.w <= 700 && r.h <= 400) {
      if (!best || r.w * r.h < best.w * best.h) best = r;
    }
  }
  return best;
}

const VISUAL_ONLY_MESSAGE =
  'This is a pixel-only window, which is normal. Act directly on what you see in the returned screenshot using its pixel coordinates; use computer action zoom for small targets.';

function rememberElements(reply: UiaReply): void {
  cacheElementBounds(reply);
  if (process.platform !== 'win32' || !reply.ok || !reply.items || !Array.isArray(reply.items)) return;
  for (const item of reply.items) {
    const handle = reply.handle && reply.handle !== '0' ? reply.handle : item.id.startsWith('h') && item.type === 'Window' ? item.id.slice(1) : '';
    knownElements.delete(item.id);
    knownElements.set(item.id, { name: item.name ?? '', type: item.type, handle });
  }
  while (knownElements.size > 1500) {
    const first = knownElements.keys().next().value;
    if (first === undefined) break;
    knownElements.delete(first);
  }
}

/** Games and canvas apps often expose only the window frame and a generic content pane. */
function isVisualOnly(items: UiaItem[]): boolean {
  return items.every((item) => {
    const type = item.type || '';
    if (['Window', 'Pane', 'Custom', 'TitleBar', 'Group', 'Image'].includes(type)) return true;
    if (type === 'Button' && /^(minimize|maximize|restore|close)( |$)/i.test(item.name || '')) return true;
    if ((type === 'MenuBar' || type === 'MenuItem') && /^system$/i.test(item.name || '')) return true;
    return false;
  });
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Runs computer_read_screen, computer_click_element or computer_set_text. */
export async function executeUiaTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutput> {
  try {
    const result = await executeUiaToolInner(name, args, signal);
    return result.ok ? result : { ...result, output: computerErrorHint(result.output) };
  } catch (error) {
    if ((error instanceof Error && error.message === 'Aborted') || signal.aborted) throw error;
    return { ok: false, output: computerErrorHint(error instanceof Error ? error.message : String(error)) };
  }
}

async function executeUiaToolInner(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutput> {
  if (!accessibilitySupported()) return { ok: false, output: NOT_SUPPORTED };
  if (!(await ensureComputerUseRunning())) {
    return { ok: false, output: COMPUTER_USE_OFF };
  }
  let geometry = await computerGeometry();
  const toImg = (x: number, y: number) =>
    Math.round(((x - geometry.originX) * geometry.imgW) / geometry.physW) + ',' +
    Math.round(((y - geometry.originY) * geometry.imgH) / geometry.physH);
  const windowArg = text(args.window);

  async function defaultTarget(): Promise<string | undefined> {
    if (process.platform !== 'win32' || windowArg || !targetWindow) return undefined;
    const w = await desktopWindowInfo(targetWindow);
    if (!w) { targetWindow = ''; return undefined; }
    return targetWindow;
  }

  async function useWindow(reply: UiaReply, remember: boolean): Promise<boolean> {
    if (process.platform !== 'win32' || !reply.ok || !reply.handle || reply.handle === '0' || windowArg === 'desktop') return false;
    if (remember) setUiaTarget(reply.handle);
    const w = await desktopWindowInfo(reply.handle);
    if (w && w.state !== 'minimized') {
      const el = reply.element;
      const changed = el ? selectDisplayForPoint(el.x, el.y) : selectDisplayForPoint(w.x + w.w / 2, w.y + w.h / 2);
      if (changed) geometry = await computerGeometry();
      return changed;
    }
    return false;
  }

  if (name === 'computer_read_screen') {
    announceComputerAction('read_screen');
    const depth = typeof args.depth === 'number' ? Math.min(40, Math.max(1, Math.round(args.depth))) : 12;
    const max = typeof args.max === 'number' ? Math.min(200, Math.max(5, Math.round(args.max))) : 60;
    let query = typeof args.query === 'string' ? args.query.trim() : '';
    const reply = await runUia({ op: 'read', window: windowArg, targetHandle: await defaultTarget(), depth, max: query ? 400 : max,
      defaultDepth: typeof args.depth !== 'number', query: query || undefined }, signal);
    if (!reply.ok) return { ok: false, output: reply.error ?? 'Could not read the screen.' };
    const changedDisplay = await useWindow(reply, true);
    const revealed = windowArg !== 'desktop' && Boolean(windowArg) && Boolean(reply.handle) && await showCoveredWindow(String(reply.handle));
    if (windowArg !== 'desktop' && isComputerUseActive()) {
      try {
        if (reply.handle && reply.handle !== '0' && process.platform === 'win32') {
          const w = await desktopWindowInfo(reply.handle);
          if (w && w.state !== 'minimized') {
            let rect = { x: w.x, y: w.y, w: w.w, h: w.h };
            const q = query.toLowerCase();
            const matches = q && Array.isArray(reply.items)
              ? reply.items.filter((item) => (item.name || '').toLowerCase().includes(q) || String(item.value ?? '').toLowerCase().includes(q))
              : [];
            if (matches.length === 1 && matches[0].w > 0 && matches[0].h > 0) {
              const m = matches[0];
              rect = { x: m.x - m.w / 2, y: m.y - m.h / 2, w: m.w, h: m.h };
            }
            showTargetHighlight({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 }, rect, false);
          }
        } else if (Array.isArray(reply.items)) {
          const root = reply.items.find((item) => item.type === 'Window' && item.w > 0 && item.h > 0);
          if (root) showTargetHighlight({ x: root.x, y: root.y }, { x: root.x - root.w / 2, y: root.y - root.h / 2, w: root.w, h: root.h }, false);
        }
      } catch {
        // The highlight is optional.
      }
    }
    query = query.toLowerCase();
    const allItems = (reply.items as UiaItem[] | undefined) ?? [];
    const items = query
      ? allItems.filter((item) => (item.name || '').toLowerCase().includes(query) || String(item.value ?? '').toLowerCase().includes(query) || item.type.toLowerCase() === query).slice(0, max)
      : allItems;
    if (!items.length && !query) {
      return { ok: true, output: VISUAL_ONLY_MESSAGE + (revealed ? ' The window is now visible above the other windows.' : '') };
    }
    if (!items.length && windowArg !== 'desktop' && isVisualOnly(allItems)) {
      return { ok: true, output: 'No matching elements are listed for this window. ' + VISUAL_ONLY_MESSAGE + (revealed ? ' The window is now visible above the other windows.' : '') };
    }
    if (!items.length) {
      return { ok: true, output: 'No matching elements are listed for this window. Use computer_screenshot and act visually: click or drag at the pixel coordinates of what you see in the image.' + (revealed ? ' The window is now visible above the other windows.' : '') };
    }
    const lines = items.map((item) => {
      const indent = '  '.repeat(Math.min(item.depth, 8));
      const value = item.value ? ' = "' + item.value + '"' : '';
      const disabled = item.enabled ? '' : ' disabled';
      const bounds = ' [' + toImg(item.x - item.w / 2, item.y - item.h / 2) + ' ' + Math.round((item.w * geometry.imgW) / geometry.physW) + 'x' + Math.round((item.h * geometry.imgH) / geometry.physH) + ']';
      return indent + '[' + item.id + '] ' + item.type + (item.name ? ' "' + item.name + '"' : '') + value + disabled + ' @' + toImg(item.x, item.y) + bounds;
    });
    let body = lines.join('\n');
    if (body.length > 6000) body = body.slice(0, 6000) + '\n... (truncated)';
    const head =
      (windowArg === 'desktop' ? 'Top-level windows' : 'Window: "' + (reply.window?.title ?? '') + '"') +
      '. Format: [id] role "name" = "value" @center x,y [left,top WxH].' +
      (reply.truncated ? ' List truncated; use query, depth, max or a window name.' : '') +
      (changedDisplay ? ' Coordinates now refer to the display containing this window.' : '');
    const visual = windowArg !== 'desktop' && isVisualOnly(allItems)
      ? VISUAL_ONLY_MESSAGE
      : '';
    const shown = revealed ? String.fromCharCode(10) + 'This window was covered and is now visible above the other windows. Take computer_screenshot to see its current contents.' : '';
    return { ok: true, output: head + String.fromCharCode(10) + body + (visual ? String.fromCharCode(10) + visual : '') + shown };
  }

  const id = text(args.id);
  const elName = text(args.name);
  if (!id && !elName) return { ok: false, output: 'Give id (from computer_read_screen) or name, optionally with type.' };
  const set = name === 'computer_set_text';
  if (set && typeof args.text !== 'string') return { ok: false, output: 'text is required' };
  let preferred = await defaultTarget();
  const known = process.platform === 'win32' && id ? knownElements.get(id) : undefined;
  if (known && known.handle && !windowArg && known.handle !== preferred) {
    const owner = await desktopWindowInfo(known.handle);
    if (owner) preferred = known.handle;
  }
  const reply = await runUia(
    { op: 'find', window: windowArg, targetHandle: preferred, id, name: elName, type: text(args.type), set, text: set ? args.text : undefined, depth: 20, max: 600,
      expected: known ? { name: known.name, type: known.type } : undefined },
    signal,
  );
  if (signal.aborted) throw new Error('Aborted');
  if (!reply.ok || !reply.element) return { ok: false, output: reply.error ?? 'Element not found.' };
  const el = reply.element;
  await useWindow(reply, true);
  if (isComputerUseActive()) showTargetHighlight({ x: el.x, y: el.y }, { x: el.x - el.w / 2, y: el.y - el.h / 2, w: el.w, h: el.h });
  if (reply.handle && reply.handle !== '0') await trackInputTarget(reply.handle, el.x, el.y);
  const label = el.type + (el.name ? ' "' + el.name + '"' : '') + ' [' + el.id + ']';

  if (set) {
    if (reply.done === 'value') {
      announceComputerAction('type');
      return { ok: true, output: 'Set the text of ' + label + '.' };
    }
    // No writable Value pattern: click the field, select all and type.
    announceComputerAction('type');
    await physicalClick(el.x, el.y, 'left', 1);
    await pressKeys(process.platform === 'darwin' ? 'cmd+a' : 'ctrl+a');
    const value = String(args.text);
    if (!value.length) await pressKeys('backspace');
    for (let i = 0; i < value.length; ) {
      let end = Math.min(value.length, i + 80);
      const last = value.charCodeAt(end - 1);
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end += 1;
      await typeChunk(value.slice(i, end));
      i = end;
    }
    return { ok: true, output: 'Typed the text into ' + label + ' at @' + toImg(el.x, el.y) + '.' };
  }

  if (reply.done) {
    announceComputerAction('click', label);
    return { ok: true, output: 'Clicked ' + label + ' (' + reply.done + ').' };
  }
  announceComputerAction('click', label);
  await physicalClick(el.x, el.y, 'left', 1);
  return { ok: true, output: 'Clicked ' + label + ' at @' + toImg(el.x, el.y) + '.' };
}

/**
 * Short UI Automation summary of the foreground window (Windows), appended to action results
 * instead of taking a screenshot after each action. Returns '' when unavailable.
 */
/** A short accessibility summary of the window the agent last acted on. */
export async function foregroundSummary(signal: AbortSignal): Promise<string> {
  if (!accessibilitySupported() || !isComputerUseActive()) return '';
  try {
    let w = process.platform === 'win32' && targetWindow ? await desktopWindowInfo(targetWindow) : null;
    const request: Record<string, unknown> = { op: 'read', window: '', depth: 4, max: 25, summary: true };
    if (w) {
      // If the action opened a dialog in the same app, describe that dialog.
      const reply = await runUia({ ...request, window: 'id:' + w.id }, signal);
      if (!reply.ok) return '';
      const items = ((reply.items as UiaItem[] | undefined) ?? []).slice(0, 25);
      const names = items
        .filter((item) => item.name)
        .map((item) => '[' + item.id + '] ' + item.type + ' "' + item.name.slice(0, 60) + '"');
      if (w.cls === 'Progman' || w.cls === 'WorkerW') return '';
      if (w.state === 'minimized') return 'Window "' + w.title + '" is minimized. Restore it with computer_window action restore if you need it.';
      if (isVisualOnly(items)) return 'Window "' + (w.title || w.process) + '" draws its content visually. Check the result with computer_screenshot.';
      return 'Window acted on "' + w.title + '" (id:' + w.id + '): ' +
        (names.join('; ') || items.length + ' unnamed controls') + '.';
    }
    if (process.platform === 'win32') return 'The previous target window is closed. Use computer_window with action list or computer_read_screen to see the current windows.';
    w = null;
    const reply = await runUia(request, signal);
    if (!reply.ok) return '';
    const items = ((reply.items as UiaItem[] | undefined) ?? []).slice(0, 25);
    if (!items.length) return '';
    const names = items
      .filter((item) => item.name)
      .map((item) => '[' + item.id + '] ' + item.type + ' "' + item.name.slice(0, 60) + '"');
    return 'Window "' + (reply.window?.title ?? '') + '" now: ' + (names.join('; ') || items.length + ' unnamed controls') + '.';
  } catch {
    return '';
  }
}

/** Resolve an explicit visual description to a uniquely named control in the current target window. */
export async function locateAccessibleTargets(
  targets: { description: string; action: string; gridDescription?: string }[],
  signal: AbortSignal,
): Promise<({ x: number; y: number } | null)[]> {
  const result: ({ x: number; y: number } | null)[] = targets.map(() => null);
  const eligible = targets.map((t) => Boolean(t.description) && !t.gridDescription &&
    /^(click|double_click|right_click|type)(\s|$)/.test(t.action));
  if (process.platform !== 'win32' || !targetWindow || !eligible.some(Boolean)) return result;
  const window = await desktopWindowInfo(targetWindow);
  if (!window || window.state === 'minimized' || ['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd'].includes(window.cls)) return result;

  const normalize = (v: string): string => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const simplify = (v: string): string => normalize(v)
    .replace(/^the /, '')
    .replace(/\s+(link|hyperlink|button|text field|input field|text box|textbox|field|search box|menu item|menu|tab)$/u, '')
    .trim();

  const chromium = window.cls.startsWith('Chrome_WidgetWin');
  const reply = await runUiaProcess({ op: 'read', window: 'id:' + window.id, depth: chromium ? 40 : 10, max: chromium ? 400 : 150, defaultDepth: true }, signal);
  if (!reply.ok || !Array.isArray(reply.items)) return result;
  const interactive = reply.items.filter((item) => item.enabled && item.name &&
    ['Hyperlink', 'Button', 'Edit', 'ComboBox', 'MenuItem', 'TabItem', 'CheckBox', 'RadioButton', 'ListItem'].includes(item.type));
  const geometry = await computerGeometry();

  for (let i = 0; i < targets.length; i++) {
    if (!eligible[i]) continue;
    let rawDescription = targets[i].description;
    // Descriptions may begin with the name of the application or window.
    const prefix = /^([^:]+):\s*(.+)$/.exec(rawDescription);
    if (prefix && (normalize(window.title).includes(normalize(prefix[1])) ||
        normalize(prefix[1]).includes(normalize(window.process)))) {
      rawDescription = prefix[2];
    }
    const description = normalize(rawDescription);
    const simplified = simplify(rawDescription);
    let matches = interactive.filter((item) => normalize(item.name) === description);
    if (!matches.length) {
      matches = interactive.filter((item) => {
        const name = normalize(item.name);
        return name.length >= 3 && (name === simplified ||
          (simplify(item.name) === simplified && simplify(item.name).length >= 3));
      });
    }
    if (!matches.length && /\bsearch\b/.test(description) && /\b(box|field|bar|input)\b/.test(description)) {
      matches = interactive.filter((item) => ['Edit', 'ComboBox'].includes(item.type) && /^search\b/.test(normalize(item.name)));
    }
    if (!matches.length && /\bsearch\b/.test(description) && /\b(box|field|bar|input)\b/.test(description)) {
      matches = interactive.filter((item) => ['Hyperlink', 'Button'].includes(item.type) &&
        /^(search|open search|show search)$/.test(normalize(item.name)));
    }
    if (matches.length !== 1) continue;
    const item = matches[0];
    const at = await desktopWindowAt(item.x, item.y);
    if (!at || at.id !== window.id) continue;
    const x = Math.round((item.x - geometry.originX) * geometry.imgW / geometry.physW);
    const y = Math.round((item.y - geometry.originY) * geometry.imgH / geometry.physH);
    if (x >= 0 && y >= 0 && x < geometry.imgW && y < geometry.imgH) result[i] = { x, y };
  }
  return result;
}

export function isUiaTool(name: string): boolean {
  return name === 'computer_read_screen' || name === 'computer_click_element' || name === 'computer_set_text';
}
