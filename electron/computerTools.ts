import { spawn, spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import * as pathModule from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, clipboard, shell as electronShell } from 'electron';
import type { ToolOutput } from './shared';
import { showVirtualCursor, showTargetHighlight } from './virtualCursor';
import {
  announceComputerAction,
  captureForModel,
  COMPUTER_USE_UNSUPPORTED,
  computerGeometry,
  coordinateMappingText,
  windowForVisualDescription,
  markLastAction,
  computerUseSupported,
  isComputerUseActive,
  ensureComputerUseRunning,
  COMPUTER_USE_OFF,
  isWindowCloseCombo,
  physicalClick,
  physicalDrag,
  dragDestinationChanged,
  physicalMove,
  physicalPath,
  physicalCursor,
  physicalScroll,
  pressKeys,
  toPhysical,
  typeChunk,
  backgroundClick,
  backgroundMove,
  backgroundDrag,
  backgroundScroll,
  backgroundType,
  backgroundKey,
  backgroundInputSupported,
  foregroundWindow,
  getInputMode,
  regionSample,
  restoreCursor,
  beginRealInput,
  sampleDifference,
  type ShotGeometry,
  listDesktopWindows,
  desktopWindowInfo,
  desktopWindowAt,
  manageDesktopWindow,
  keyboardClickPoint,
  forgetInputTarget,
  selectDisplay,
  selectDisplayForPoint,
  displayListText,
  displayPhysicalBounds,
  clearOwnWindows,
  lastReceivedWindow,
  revealDesktopWindow,
  showCoveredWindow,
  revealDescribedWindow,
  currentDisplay,
  orderedDisplays,
  type DesktopWindow,
} from './computerUse';
import { accessibilityHighlightAt, isUiaTool, executeUiaTool, foregroundSummary, setUiaTarget, findAccessibilityElement } from './uiaTools';
import { staleReason, staleMessage, windowAt, targetStaleReason, computerErrorHint, type Snapshot, type StaleReason } from './snapshotLogic';
import { waitForCondition } from './computerWait';
import { encodedWindowsLaunch, normalizeOpenTarget } from './windowsLaunch';
import { runBatchSteps, normalizeWindowStep, SWITCH_ACTIONS, normalizeBatchStep, isChangeWait, prepareChangeWaits } from './batchPlan';

const MAX_TYPE_CHARS = 4000;
const TYPE_CHUNK = 80;
/** Pause after an action so the screen can update before the next screenshot. */
const SETTLE_MS = 80;
const MAX_BATCH_ACTIONS = 60;
const MAX_PATH_POINTS = 400;

export interface ScreenReadState {
  /** computer_read_screen was called in this run. */
  attempted: boolean;
  /** The last read_screen came back empty or failed. */
  unhelpful: boolean;
}

export interface ComputerToolContext {
  /** True once the API rejected images: screenshots then go to the UI only. */
  noVision: boolean;
  /** Per-run read_screen state (Windows gate for computer_screenshot). */
  screenRead?: ScreenReadState;
}


let consecutiveClickMisses = 0;
function noteClickMiss(): void {
  consecutiveClickMisses += 1;
  if (consecutiveClickMisses >= 2) announceComputerAction('error', 'Two clicks in a row missed the target window.');
}
function noteClickHit(): void {
  consecutiveClickMisses = 0;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function num(value: unknown): number | undefined {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

function point(geometry: ShotGeometry, rawX: unknown, rawY: unknown, label = ''): { x: number; y: number } {
  const x = num(rawX);
  const y = num(rawY);
  if (x === undefined || y === undefined) throw new Error(`${label}x and y must be numbers`);
  // A few pixels of slack for edge clicks; anything further is a model mistake worth reporting.
  if (x < -2 || y < -2 || x > geometry.imgW + 2 || y > geometry.imgH + 2) {
    throw new Error(
      `${label}(${Math.round(x)}, ${Math.round(y)}) is outside the screenshot (0..${geometry.imgW - 1} x 0..${geometry.imgH - 1}). Take a new screenshot and use its coordinates.`,
    );
  }
  return toPhysical(geometry, x, y);
}

/**
 * macOS / Linux: open an app, file or folder. Arguments are passed as an array (never through a shell),
 * so the target cannot inject commands. "open" on macOS; xdg-open, gtk-launch or the program itself on Linux.
 */
function openOnUnix(target: string, url: string | undefined, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const has = (bin: string) => spawnSync('which', [bin], { stdio: 'ignore' }).status === 0;
    let exe: string;
    let args: string[];
    let detached = false;
    if (process.platform === 'darwin') {
      exe = 'open';
      // App names go through -a; paths to files, folders or .app bundles are opened directly.
      const isPath = /[\\/]/.test(target) || target.startsWith('~') || target.startsWith('.');
      args = isPath ? [target] : ['-a', target];
      if (url !== undefined) args.push(url);
    } else if (url === undefined && /^[\w.+-]+$/.test(target) && has(target)) {
      exe = target;
      args = [];
      detached = true;
    } else if (url === undefined && /^[\w.+-]+\.desktop$/.test(target) && has('gtk-launch')) {
      exe = 'gtk-launch';
      args = [target];
    } else if (url !== undefined && /^[\w.+-]+$/.test(target) && has(target)) {
      exe = target;
      args = [url];
      detached = true;
    } else {
      exe = 'xdg-open';
      args = [url ?? target];
    }
    const child = spawn(exe, args, { detached, stdio: detached ? 'ignore' : ['ignore', 'ignore', 'pipe'] });
    if (detached) {
      child.on('error', reject);
      child.unref();
      resolve(`Opened ${target}${url ? ` with ${url}` : ''}.`);
      return;
    }
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const timer = setTimeout(() => child.kill(), 15000);
    const onAbort = () => child.kill();
    signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (code === 0) resolve(`Opened ${target}${url ? ` with ${url}` : ''}.`);
      else reject(new Error(stderr.trim().split(/\r?\n/)[0] || `Could not open ${target}`));
    });
  });
}

function localDocument(value: string): boolean {
  try {
    return pathModule.isAbsolute(value) && existsSync(value) && (statSync(value).isFile() || statSync(value).isDirectory());
  } catch { return false; }
}

function openTarget(target: string, url: string | undefined, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const isUrl = /^https?:\/\//i.test(target);
    if (isUrl) {
      electronShell.openExternal(target).then(() => resolve(`Opened ${target} in the default browser.`), reject);
      return;
    }
    if (url !== undefined && !/^https?:\/\//i.test(url) && !localDocument(url)) {
      reject(new Error('url must be an http/https address or the absolute path of an existing local file. To open a local file, you can also pass its path as target.'));
      return;
    }
    if (process.platform !== 'win32') {
      openOnUnix(target, url, signal).then(resolve, reject);
      return;
    }
    // The target goes through environment variables, never through the command line, so it can't inject PowerShell.
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedWindowsLaunch()], {
      windowsHide: true,
      env: { ...process.env, EA_OPEN_TARGET: target, EA_OPEN_URL: url ?? '' },
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 20000);
    const onAbort = () => child.kill();
    signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (code === 0) resolve(`Opened ${target}${url ? ` with ${url}` : ''}.`);
      else if (timedOut) reject(new Error('Opening ' + target + ' timed out. A security prompt may be waiting for the user, or the app may still be starting. Check computer_window with action list before trying again.'));
      else {
        const detail = stderr.trim();
        const xml = [...detail.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map((m) => m[1]).join(' ')
          .replace(/_x000[AD]_/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        const first = detail.startsWith('#< CLIXML') ? xml.replace(/\s+/g, ' ').trim() : detail.split(/\r?\n/)[0];
        reject(new Error('Could not open ' + target + (first ? ': ' + first : '.') +
          ' For a file, pass only its absolute path as target to open it with its default app.'));
      }
    });
  });
}


/** Maps a physical screen point back to screenshot pixels (what the model uses). */
function toImage(geometry: ShotGeometry, x: number, y: number): { x: number; y: number } {
  return {
    x: Math.round(((x - geometry.originX) * geometry.imgW) / geometry.physW),
    y: Math.round(((y - geometry.originY) * geometry.imgH) / geometry.physH),
  };
}

export interface PointerInfo {
  width: number;
  height: number;
  cursor: { x: number; y: number } | null;
}

/** Screen size (in the coordinate space of the computer_* tools) and the current cursor position. */
export async function pointerInfo(): Promise<PointerInfo | null> {
  if (!computerUseSupported() || !isComputerUseActive()) return null;
  try {
    const geometry = await computerGeometry();
    const cursor = await physicalCursor();
    return {
      width: geometry.imgW,
      height: geometry.imgH,
      cursor: cursor ? toImage(geometry, cursor.x, cursor.y) : null,
    };
  } catch {
    return null;
  }
}

const ACTION_ALIASES: Record<string, string> = {
  move: 'computer_move',
  move_mouse: 'computer_move',
  click: 'computer_click',
  left_click: 'computer_click',
  double_click: 'computer_double_click',
  right_click: 'computer_right_click',
  drag: 'computer_drag',
  scroll: 'computer_scroll',
  type: 'computer_type',
  key: 'computer_key',
  press: 'computer_key',
  wait: 'computer_wait',
  wait_for_change: 'computer_wait',
  open: 'computer_open',
  screenshot: 'computer_screenshot',
  mouse_path: 'computer_mouse_path',
  path: 'computer_mouse_path',
  cursor_position: 'computer_cursor_position',
  window: 'computer_window',
  clipboard: 'computer_clipboard',
};

function actionName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase().replace(/^computer_/, '');
  return ACTION_ALIASES[key] ?? null;
}

/** True when a computer_actions batch only moves the pointer or waits (never needs approval). */
export function batchIsPassive(argsJson: string): boolean {
  try {
    const parsed = JSON.parse(argsJson || '{}') as { actions?: unknown };
    const actions = Array.isArray(parsed.actions) ? parsed.actions : [];
    return actions.every((a) => {
      if (!a || typeof a !== 'object') return false;
      const name = actionName((a as Record<string, unknown>).action ?? (a as Record<string, unknown>).type);
      return (
        name === 'computer_move' ||
        name === 'computer_wait' ||
        name === 'computer_screenshot' ||
        name === 'computer_mouse_path' ||
        name === 'computer_cursor_position'
      );
    });
  } catch {
    return false;
  }
}

function figureEightPoints(cx: number, cy: number, width: number, height: number, loops: number): { x: number; y: number }[] {
  const per = 48;
  const pts: { x: number; y: number }[] = [];
  const total = per * loops;
  for (let i = 0; i <= total; i += 1) {
    const t = (i / per) * Math.PI * 2;
    // Lemniscate of Gerono: starts at the centre heading right, crosses itself at the centre.
    pts.push({ x: cx + (width / 2) * Math.sin(t), y: cy + (height / 2) * Math.sin(t) * Math.cos(t) });
  }
  return pts;
}

function circlePoints(cx: number, cy: number, radius: number, loops: number): { x: number; y: number }[] {
  const per = 48;
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i <= per * loops; i += 1) {
    const t = (i / per) * Math.PI * 2 - Math.PI / 2;
    pts.push({ x: cx + radius * Math.cos(t), y: cy + radius * Math.sin(t) });
  }
  return pts;
}


// ---------------------------------------------------------------------------
// Snapshots and hybrid (background first, real cursor fallback) input.
// ---------------------------------------------------------------------------

const snapshots = new Map<string, Snapshot>();
export function latestSnapshotId(): string {
  let last = "";
  for (const id of snapshots.keys()) last = id;
  return last;
}
let snapshotCounter = 0;

async function rememberSnapshot(geometry: ShotGeometry): Promise<string> {
  snapshotCounter += 1;
  const id = 's' + snapshotCounter;
  let windows: DesktopWindow[] | undefined;
  if (process.platform === 'win32') {
    try { windows = await listDesktopWindows(); } catch { windows = undefined; }
  }
  snapshots.set(id, {
    id, at: Date.now(),
    window: process.platform === 'win32' ? null : await foregroundWindow(),
    windows: windows?.filter((w) => w.state !== 'minimized'),
    displayId: geometry.displayId,
    imgW: geometry.imgW, imgH: geometry.imgH,
  });
  if (snapshots.size > 20) {
    const oldest = snapshots.keys().next().value;
    if (oldest) snapshots.delete(oldest);
  }
  return id;
}

const COORDINATE_TOOLS = new Set([
  'computer_click',
  'computer_double_click',
  'computer_right_click',
  'computer_move',
  'computer_drag',
  'computer_scroll',
  'computer_mouse_path',
  'computer_type',
  'computer_key',
]);

async function checkSnapshot(name: string, args: Record<string, unknown>, geometry: ShotGeometry): Promise<string | null> {
  if (!COORDINATE_TOOLS.has(name)) return null;
  const id = typeof args.snapshot_id === 'string' ? args.snapshot_id.trim() : '';
  if (!id) return null;
  const snapshot = snapshots.get(id);
  if (snapshot && process.platform === 'win32') {
    if (snapshot.imgW !== geometry.imgW || snapshot.imgH !== geometry.imgH ||
        (snapshot.displayId !== undefined && snapshot.displayId !== geometry.displayId)) return staleMessage(id, 'screen');
    const raw: unknown[][] = name === 'computer_drag'
      ? [[args.x1, args.y1], [args.x2, args.y2]]
      : [[args.x ?? args.cx, args.y ?? args.cy]];
    for (const [rx, ry] of raw) {
      const x = num(rx), y = num(ry);
      if (x === undefined || y === undefined) continue;
      const p = toPhysical(geometry, x, y);
      const before = windowAt(snapshot.windows ?? [], p.x, p.y);
      if (!before) continue;
      let current: DesktopWindow | null;
      try { current = await desktopWindowInfo(before.id); } catch { continue; }
      let reason: StaleReason | null = targetStaleReason(before, current);
      if (!reason) {
        let now: DesktopWindow | undefined;
        try {
          now = windowAt((await listDesktopWindows()).filter((w) => w.state !== 'minimized'), p.x, p.y);
        } catch { now = undefined; }
        // Only a change at this point matters. A different foreground window elsewhere does not.
        if (now && now.id !== before.id) {
          const original = snapshot.windows?.find((w) => w.id === before.id) as DesktopWindow | undefined;
          const sameAppPopup = original && original.process === now.process &&
            (now.cls === '#32768' || now.cls === 'ComboLBox' || /popup|DropDown|tooltips/i.test(now.cls));
          if (!sameAppPopup) {
            // Another app appeared above an unchanged target. Bring the original target back
            // above it without changing keyboard focus, then check the point again.
            let uncovered = false;
            if (original && original.process !== now.process &&
                original.cls !== 'Progman' && original.cls !== 'WorkerW') {
              try {
                await revealDesktopWindow(original.id);
                const at = await desktopWindowAt(p.x, p.y);
                uncovered = Boolean(at && at.id === original.id);
              } catch {}
            }
            if (!uncovered) reason = 'window';
          }
        }
        }
      if (reason) return staleMessage(id, reason);
    }
    return null;
  }
  const current = snapshot && process.platform !== 'win32' ? await foregroundWindow() : null;
  const reason = staleReason(snapshot, current, geometry.imgW, geometry.imgH);
  return reason ? staleMessage(id, reason) : null;
}

function describeBounds(w: DesktopWindow, geometry: ShotGeometry): string {
  const p = toImage(geometry, w.x, w.y);
  const right = toImage(geometry, w.x + w.w, w.y + w.h);
  return '(bounds in image pixels: x ' + p.x + '..' + right.x + ', y ' + p.y + '..' + right.y + ')';
}

function describeWindow(w: DesktopWindow, geometry: ShotGeometry): string {
  const p = toImage(geometry, w.x, w.y);
  const width = Math.round((w.w * geometry.imgW) / geometry.physW);
  const height = Math.round((w.h * geometry.imgH) / geometry.physH);
  return 'id:' + w.id + ' "' + w.title + '" (' + w.process + ', ' + w.state + ')' +
    (w.state === 'minimized' ? '' : ' [' + p.x + ',' + p.y + ' ' + width + 'x' + height + ']');
}

async function chooseWindowDisplay(w: DesktopWindow | 'closed'): Promise<void> {
  if (w === 'closed') return;
  setUiaTarget(w.id);
  if (w.state !== 'minimized') selectDisplayForPoint(w.x + w.w / 2, w.y + w.h / 2);
}

async function unixWindow(
  action: string,
  window: string,
  geometry: ShotGeometry,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<ToolOutput> {
  const run = (exe: string, argv: string[]): Promise<string> => new Promise((resolve, reject) => {
    const child = spawn(exe, argv, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString('utf8'); });
    const stop = () => child.kill();
    const timer = setTimeout(stop, 10000);
    signal.addEventListener('abort', stop, { once: true });
    child.on('error', (e) => { clearTimeout(timer); signal.removeEventListener('abort', stop); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (code === 0) resolve(out.trim());
      else reject(new Error(err.trim() || 'Window command failed.'));
    });
  });

  const x = num(args.x), y = num(args.y), width = num(args.width), height = num(args.height);
  const dx = x === undefined ? undefined : Math.round((x * geometry.physW) / geometry.imgW + geometry.originX);
  const dy = y === undefined ? undefined : Math.round((y * geometry.physH) / geometry.imgH + geometry.originY);
  const dw = width === undefined ? undefined : Math.max(100, Math.round((width * geometry.physW) / geometry.imgW));
  const dh = height === undefined ? undefined : Math.max(80, Math.round((height * geometry.physH) / geometry.imgH));

  if (process.platform === 'darwin') {
    const script = `function run(argv) {
      var se = Application('System Events');
      var action = argv[0], want = argv[1].toLowerCase();
      var ps = se.applicationProcesses.whose({backgroundOnly: false})();
      var lines = [];
      for (var i = 0; i < ps.length; i++) {
        var p = ps[i];
        try {
          var ws = p.windows();
          for (var j = 0; j < ws.length; j++) {
            var w = ws[j], title = String(w.name()), app = String(p.name());
            var id = 'id:' + i + '-' + j;
            if (action === 'list') { lines.push(id + ' "' + title + '" (' + app + ')'); continue; }
            if ((want.indexOf('id:') === 0 ? want !== id : title.toLowerCase().indexOf(want) < 0 && app.toLowerCase() !== want)) continue;
            if (action === 'close') {
              if (app === 'Autonomous') throw new Error('The model cannot close the Autonomous app.');
              var close = w.buttons.whose({subrole: 'AXCloseButton'})();
              if (close.length) close[0].actions.byName('AXPress').perform();
            } else if (action === 'minimize') {
              w.attributes.byName('AXMinimized').value = true;
            } else if (action !== 'info') {
              try { w.attributes.byName('AXMinimized').value = false; } catch(e) {}
              try { w.actions.byName('AXRaise').perform(); } catch(e) {}
              if (action === 'move' || action === 'bounds') w.position = [Number(argv[2]), Number(argv[3])];
              if (action === 'resize' || action === 'bounds') w.size = [Number(argv[4]), Number(argv[5])];
              if (action === 'maximize') {
                var z = w.buttons.whose({subrole: 'AXZoomButton'})();
                if (z.length) z[0].actions.byName('AXPress').perform();
              }
            }
            return 'Window ' + action + ': ' + title;
          }
        } catch(e) {
          if (String(e).indexOf('cannot close') >= 0) throw e;
        }
      }
      if (action === 'list') return lines.join(String.fromCharCode(10)) || 'No open windows.';
      throw new Error('No open window matches ' + argv[1] + '.');
    }`;
    const result = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, action, window,
      String(dx ?? 0), String(dy ?? 0), String(dw ?? 0), String(dh ?? 0)]);
    return { ok: true, output: result };
  }

  // Linux: wmctrl talks to the window manager without moving the pointer.
  let listing: string;
  try {
    listing = await run('wmctrl', ['-l', '-p', '-G']);
  } catch {
    if (action === 'list') return executeUiaTool('computer_read_screen', { window: 'desktop' }, signal);
    throw new Error('Window management with wmctrl is unavailable on this Linux system. Use computer_read_screen with the window title, or take a screenshot and click the target directly.');
  }
  const rows = listing.split(String.fromCharCode(10)).filter(Boolean).map((line) => {
    const m = /^(\S+)\s+(\S+)\s+(\S+)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+\S+\s*(.*)$/.exec(line);
    return m ? { id: m[1], pid: Number(m[3]), x: Number(m[4]), y: Number(m[5]), w: Number(m[6]), h: Number(m[7]), title: m[8] } : null;
  }).filter((v): v is { id: string; pid: number; x: number; y: number; w: number; h: number; title: string } => v !== null);
  if (action === 'list') {
    return { ok: true, output: rows.map((w) => 'id:' + w.id + ' "' + w.title + '" [' + toImage(geometry, w.x, w.y).x + ',' + toImage(geometry, w.x, w.y).y + ']').join(String.fromCharCode(10)) || 'No open windows.' };
  }
  const wanted = window.toLowerCase();
  const found = rows.find((w) => wanted === 'id:' + w.id.toLowerCase() || w.title.toLowerCase() === wanted) ??
    rows.find((w) => !wanted.startsWith('id:') && w.title.toLowerCase().includes(wanted));
  if (!found) throw new Error('No open window matches "' + window + '". Use computer_window with action list.');
  if (action === 'close') {
    if (found.pid === process.pid || found.title === 'Autonomous') throw new Error('The model cannot close the Autonomous app.');
    await run('wmctrl', ['-i', '-c', found.id]);
  } else if (action === 'move' || action === 'resize' || action === 'bounds') {
    await run('wmctrl', ['-i', '-r', found.id, '-b', 'remove,maximized_vert,maximized_horz']);
    await run('wmctrl', ['-i', '-r', found.id, '-e', [
      0, action === 'resize' ? -1 : dx, action === 'resize' ? -1 : dy,
      action === 'move' ? -1 : dw, action === 'move' ? -1 : dh,
    ].join(',')]);
  } else if (action === 'maximize') {
    await run('wmctrl', ['-i', '-r', found.id, '-b', 'add,maximized_vert,maximized_horz']);
  } else if (action === 'restore' || action === 'switch') {
    if (action === 'restore') await run('wmctrl', ['-i', '-r', found.id, '-b', 'remove,maximized_vert,maximized_horz']);
    try {
      await run('xdotool', ['windowmap', found.id]);
      await run('xdotool', ['windowraise', found.id]);
    } catch {
      // The window can still be controlled through accessibility when xdotool is absent.
      return executeUiaTool('computer_read_screen', { window: found.title }, signal);
    }
  } else if (action === 'minimize') {
    try { await run('xdotool', ['windowminimize', found.id]); }
    catch { throw new Error('Minimizing this window requires xdotool. Use the window title bar or leave the window open.'); }
  }
  return { ok: true, output: 'Window ' + action + ': "' + found.title + '". Observe the screen before the next action.' };
}

async function clickBeforeInput(
  geometry: ShotGeometry,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<boolean> {
  if (args.x === undefined && args.y === undefined) return false;
  const p = point(geometry, args.x, args.y);
  await hybrid(
    geometry,
    [{ x: Number(args.x), y: Number(args.y) }],
    () => backgroundClick(p.x, p.y, 'left', 1),
    () => physicalClick(p.x, p.y, 'left', 1),
    signal,
  );
  await sleep(120, signal);
  return true;
}

interface HybridOutcome {
  /** 'background' when the background attempt was kept, 'real' when real input was used. */
  mode: 'background' | 'real';
  note: string;
  cursor?: { x: number; y: number } | null;
  cursorWindow?: DesktopWindow | null;
}


let pointerProbe: { cursor: { x: number; y: number } | null; window: DesktopWindow | null } | null = null;
let lastClickSample: {
  geometry: ShotGeometry;
  points: { x: number; y: number }[];
  before: Uint8Array | null;
  consumed?: boolean;
} | null = null;

/** Record GetCursorPos at the moment of the click, before the user's cursor is restored. */
async function realPointerInput(real: () => Promise<void>): Promise<void> {
  await real();
  const probe = pointerProbe;
  if (!probe) return;
  try {
    probe.cursor = await physicalCursor();
    probe.window = probe.cursor ? await desktopWindowAt(probe.cursor.x, probe.cursor.y).catch(() => null) : null;
  } catch {
    probe.cursor = null;
  }
}

function enabled(value: unknown): boolean {
  return value === true || value === 'true';
}

const CLICK_TOOLS = new Set(['computer_click', 'computer_double_click', 'computer_right_click']);

async function waitForSampleChange(
  geometry: ShotGeometry,
  points: { x: number; y: number }[],
  before: Uint8Array | null,
  timeout: number,
  signal: AbortSignal,
): Promise<{ changed: boolean; output: string }> {
  if (!before) return { changed: false, output: ' Could not read the screen before the action to wait for a change. Observe the screen before continuing.' };
  const began = Date.now();
  while (true) {
    const current = await regionSample(geometry, points, 100);
    const elapsed = Date.now() - began;
    if (current && current.length === before.length && sampleDifference(before, current) > 0.002) {
      return { changed: true, output: ' The screen around the click changed after ' + (elapsed / 1000).toFixed(1) + ' s.' };
    }
    if (elapsed >= timeout * 1000) break;
    await sleep(Math.min(150, Math.max(1, timeout * 1000 - elapsed)), signal);
  }
  return {
    changed: false,
    output: ' No screen change was detected around the click within ' + timeout +
      ' s; later dependent steps should not run. Observe the screen before clicking again.',
  };
}

function changeTimeout(value: unknown): number {
  return Math.min(10, Math.max(0.3, num(value) ?? 2));
}

/**
 * Tries background input first (Auto / Background only), checks whether the screen around the
 * target changed, and falls back to real cursor input in Auto mode when nothing changed.
 */
async function hybrid(
  geometry: ShotGeometry,
  points: { x: number; y: number }[],
  background: () => Promise<boolean>,
  real: () => Promise<void>,
  signal: AbortSignal,
  kind: 'click' | 'move' | 'keyboard' = 'click',
  forceReal = false,
  skipKeyboardClick = false,
): Promise<HybridOutcome> {
  const mode = getInputMode();
  if ((process.platform === 'win32' || process.platform === 'darwin') && (forceReal || (mode === 'auto' && kind !== 'move'))) {
    if (mode === 'background' && forceReal) {
      throw new Error('Real input was requested, but Input mode is Background only. Set Input mode to Auto in the app, or use background input.');
    }
    let clicked = false;
    if (kind === 'keyboard') {
      const target = skipKeyboardClick ? null : await keyboardClickPoint();
      if (target) {
        const end = beginRealInput();
        try {
          const cursor = await physicalCursor();
          await physicalClick(target.x, target.y, 'left', 1);
          await restoreCursor(cursor);
        } finally { end(); }
        clicked = true;
        await sleep(120, signal);
      }
      await real();
      return { mode: 'real', note: clicked ? ' Input: clicked the target, then typed.' : '' };
    }
    const end = beginRealInput();
    try {
      const cursor = await physicalCursor();
      try { await realPointerInput(real); }
      finally { await restoreCursor(cursor); }
    } finally { end(); }
    if (points.length) {
      const p = toPhysical(geometry, points[points.length - 1].x, points[points.length - 1].y);
      showVirtualCursor(p.x, p.y, kind !== 'move');
    }
    return { mode: 'real', note: '' };
  }
  if (mode === 'real' || !backgroundInputSupported()) {
    const before = mode === 'real' ? await physicalCursor() : null;
    await realPointerInput(real);
    if (before) await restoreCursor(before);
    return { mode: 'real', note: ' Input: real pointer (Input mode is Real cursor).' };
  }
  // Keyboard input in the background is ignored by some apps (Chromium ignores posted key messages),
  // and real key presses do not move the user's pointer, so keyboard actions keep the effect check.
  const checkEffect = kind === 'keyboard';
  const beforeSample = checkEffect ? await regionSample(geometry, points) : null;
  const beforeWindow = checkEffect ? await foregroundWindow() : null;
  const sent = await background();
  if (points.length && kind !== 'keyboard') {
    const p = toPhysical(geometry, points[points.length - 1].x, points[points.length - 1].y);
    showVirtualCursor(p.x, p.y, kind !== 'move');
  }
  if (sent && checkEffect) {
    await sleep(250, signal);
    const afterSample = await regionSample(geometry, points);
    const afterWindow = await foregroundWindow();
    const diff = sampleDifference(beforeSample, afterSample);
    const windowChanged = Boolean(beforeWindow && afterWindow && (beforeWindow.id !== afterWindow.id || beforeWindow.x !== afterWindow.x || beforeWindow.y !== afterWindow.y));
    if (diff > 0.01 || windowChanged) return { mode: 'background', note: ' Input: background.' };
    if (mode === 'background') return { mode: 'background', note: ' Input: background, but no visible change was detected. Input mode is Background only, so real input was not used.' };
  } else if (sent) {
    // An unchanged picture is not evidence that background input failed: many successful clicks
    // (selecting an item, focusing a field) change few or no pixels. Repeating the action with the
    // real pointer would move the user's own mouse and could click twice. So a delivered
    // background action is kept, and the model checks the result on the next fresh image.
    return { mode: 'background', note: ' Input: background (the real pointer was not moved). Check the effect on the next fresh screen image.' };
  }
  if (mode === 'background') {
    throw new Error('Background input is not available here, and Input mode is Background only.');
  }
  const endRealInput = beginRealInput();
  try {
    const cursor = await physicalCursor();
    await realPointerInput(real);
    await restoreCursor(cursor);
  } finally {
    endRealInput();
  }
  return { mode: 'real', note: checkEffect && sent ? ' Input: real keyboard, because background input had no visible effect.' : ' Input: real pointer, because background input was not available here.' };
}

/** Runs one computer_* tool call. Always resolves with a ToolOutput; errors become ok:false results. */
export async function executeComputerTool(
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  context: ComputerToolContext,
): Promise<ToolOutput> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
  try {
    let before: DesktopWindow | null = null;
    if (process.platform === 'win32' && isComputerUseActive() &&
        (COORDINATE_TOOLS.has(name) || ['computer_screenshot','computer_actions','computer_batch'].includes(name))) {
      await clearOwnWindows();
    }
    if (process.platform === 'win32' && isComputerUseActive()) {
      try {
        const g = await computerGeometry();
        const drag = name === 'computer_drag';
        const x = num(drag ? args.x1 : args.x ?? args.cx);
        const y = num(drag ? args.y1 : args.y ?? args.cy);
        if (x !== undefined && y !== undefined && ['computer_click','computer_double_click','computer_right_click','computer_drag','computer_scroll','computer_type','computer_key'].includes(name)) {
          const p = toPhysical(g, x, y);
          before = await desktopWindowAt(p.x, p.y);
        }
      } catch {}
    }
    let result = await executeComputerToolInner(name, args, signal, context);
    if (result.ok && process.platform === 'win32' && ['computer_click','computer_double_click','computer_right_click','computer_drag'].includes(name)) {
      let received = before;
      try {
        if (getInputMode() !== 'background') received = (await lastReceivedWindow()) ?? before;
      } catch {}
      if (received) {
        const g = await computerGeometry();
        const desktop = received.cls === 'Progman' || received.cls === 'WorkerW';
        const label = desktop ? 'the Windows desktop' : '"' + (received.title || received.process) + '"';
        result = { ...result, output: result.output + ' Input went to ' + label +
          (desktop ? '.' : ' ' + describeBounds(received, g) + '.') };
        if (desktop) {
          result = { ...result, output: result.output +
            ' If you intended to use an app, these coordinates were outside that app. Use the window bounds in a new screenshot and choose coordinates inside the app; changing the foreground window does not change where a click lands.' };
        }
        if (received.title) setUiaTarget(received.id);
      }
    }
    if (result.ok && before && !['computer_click','computer_double_click','computer_right_click','computer_drag'].includes(name)) {
      let target = before;
      try {
        // If the click opened a dialog, describe that dialog.
        const fg = await foregroundWindow();
        if (fg && fg.id !== before.id) {
          const f = await desktopWindowInfo(fg.id);
          if (f && f.process === before.process && f.title && f.cls === '#32770') target = f;
        }
      } catch {}
      if (target.title) setUiaTarget(target.id);
    }
    if (!result.ok && name !== 'computer_actions' && name !== 'computer_batch') {
      result = { ...result, output: computerErrorHint(result.output) };
    } else if (!result.ok && !result.output.includes('Next:')) {
      result = { ...result, output: computerErrorHint(result.output) };
    }
    return result;
  } catch (error) {
    if (error instanceof Error && error.message === 'Aborted') throw error;
    return { ok: false, output: computerErrorHint(error instanceof Error ? error.message : String(error)) };
  }
}

async function executeComputerToolInner(
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  context: ComputerToolContext,
): Promise<ToolOutput> {
  if (!computerUseSupported()) return { ok: false, output: COMPUTER_USE_UNSUPPORTED };
  if (!(await ensureComputerUseRunning())) {
    return { ok: false, output: COMPUTER_USE_OFF };
  }
  try {
    let geometry = await computerGeometry();
    const stale = await checkSnapshot(name, args, geometry);
    if (stale) return { ok: false, output: stale };
    const settle = () => sleep(SETTLE_MS, signal);
    if (isComputerUseActive()) {
      try {
        const drag = name === 'computer_drag';
        const x = num(drag ? args.x1 : args.x);
        const y = num(drag ? args.y1 : args.y);
        const targeted = ['computer_click', 'computer_double_click', 'computer_right_click', 'computer_drag', 'computer_type', 'computer_scroll'].includes(name);
        if (targeted && x !== undefined && y !== undefined && x >= -2 && y >= -2 && x <= geometry.imgW + 2 && y <= geometry.imgH + 2) {
          const p = toPhysical(geometry, x, y);
          showTargetHighlight(p, accessibilityHighlightAt(p.x, p.y));
        } else if (name === 'computer_type' && process.platform === 'win32') {
          const target = await keyboardClickPoint();
          if (target) showTargetHighlight(target, accessibilityHighlightAt(target.x, target.y));
          else {
            const fg = await foregroundWindow();
            if (fg && fg.w > 0 && fg.h > 0) showTargetHighlight({ x: fg.x + fg.w / 2, y: fg.y + fg.h / 2 }, fg, false);
          }
        }
      } catch {
        // The highlight is optional and never prevents an action.
      }
    }
    switch (name) {
      case 'computer_screenshot': {
        if (process.platform === 'win32' && typeof args.window === 'string' && args.window.trim() && args.window.trim().toLowerCase() !== 'desktop') {
          try {
            const selected = await manageDesktopWindow('info', args.window.trim());
            if (selected !== 'closed') {
              if (selected.state === 'minimized') await manageDesktopWindow('restore', 'id:' + selected.id);
              else await showCoveredWindow(selected.id);
              await chooseWindowDisplay(selected);
              geometry = await computerGeometry();
            }
          } catch (error) {
            return { ok: false, output: error instanceof Error ? error.message : String(error) };
          }
        }
        if (args.display !== undefined) {
          const display = num(args.display);
          if (display === undefined || !Number.isInteger(display)) return { ok: false, output: 'display must be a whole number starting at 1. Use computer_window with action list to see the displays.' };
          selectDisplay(display);
          geometry = await computerGeometry();
        }
        announceComputerAction('screenshot');
        const shot = await captureForModel(geometry);
        const snapshotId = await rememberSnapshot(geometry);
        let visible = '';
        if (process.platform === 'win32') {
          const list = (snapshots.get(snapshotId)?.windows ?? []) as DesktopWindow[];
          const apps = list.filter((w) => w.cls !== 'Progman' && w.cls !== 'WorkerW').slice(0, 8);
          if (apps.length) visible = ' Windows (top to bottom): ' + apps.map((w) => '"' + w.title.slice(0, 80) + '" ' + describeBounds(w, geometry)).join('; ') + '.';
        }
        const base = `Screenshot of display ${orderedDisplays().findIndex((d) => d.id === currentDisplay().id) + 1}, ${shot.width}x${shot.height} pixels. snapshot_id: ${snapshotId}. Coordinates for the other computer_* tools are pixels in this image; pass snapshot_id with coordinate actions so out-of-date coordinates are rejected. Use absolute pixels in the stated image size, not percentages or normalized coordinates. ${coordinateMappingText(geometry)}${visible}`;
        if (context.noVision) {
          return {
            ok: true,
            output: `${base} NOTE: the selected model/API does not accept images, so you cannot see it; the user can. Use keyboard-only steps (computer_open, computer_key, computer_type) and ask the user to describe the screen if needed.`,
            thumb: shot.thumb,
          };
        }
        return {
          ok: true,
          output: `${base} The image follows in the next message.`,
          thumb: shot.thumb,
          modelImage: { url: shot.dataUrl, width: shot.width, height: shot.height },
        };
      }
      case 'computer_move': {
        const p = point(geometry, args.x, args.y);
        announceComputerAction('move', `(${Math.round(Number(args.x))}, ${Math.round(Number(args.y))})`);
        const hover = await hybrid(geometry, [{ x: Number(args.x), y: Number(args.y) }], () => backgroundMove(p.x, p.y), () => physicalMove(p.x, p.y), signal, 'move');
        return { ok: true, output: `Moved the pointer to (${Math.round(Number(args.x))}, ${Math.round(Number(args.y))}).${hover.note}` };
      }
      case 'computer_click':
      case 'computer_double_click':
      case 'computer_right_click': {
        const p = point(geometry, args.x, args.y);
        const given = typeof args.button === 'string' ? args.button.toLowerCase() : 'left';
        const button: 'left' | 'right' | 'middle' =
          name === 'computer_right_click' ? 'right' : given === 'right' || given === 'middle' ? given : 'left';
        const count = name === 'computer_double_click' ? 2 : 1;
        const requested = { x: Number(args.x), y: Number(args.y) };
        const at = '(' + Math.round(requested.x) + ', ' + Math.round(requested.y) + ')';
        announceComputerAction(name === 'computer_double_click' ? 'double_click' : button === 'right' ? 'right_click' : 'click', at);
        const waitChange = enabled(args.wait_for_change);
        const beforeChange = waitChange ? await regionSample(geometry, [requested], 100) : null;
        const probe: NonNullable<typeof pointerProbe> = { cursor: null, window: null };
        pointerProbe = probe;
        let outcome: HybridOutcome;
        try {
          outcome = await hybrid(geometry, [requested], () => backgroundClick(p.x, p.y, button, count), () => physicalClick(p.x, p.y, button, count), signal);
        } finally {
          pointerProbe = null;
        }
        await settle();
        markLastAction({ x: Math.round(requested.x), y: Math.round(requested.y), kind: 'click' });
        lastClickSample = { geometry, points: [requested], before: beforeChange };
        let changeNote = '';
        let changeMissed = false;
        if (waitChange) {
          const change = await waitForSampleChange(geometry, [requested], beforeChange, changeTimeout(args.change_timeout), signal);
          changeNote = change.output;
          changeMissed = !change.changed;
          lastClickSample.consumed = true;
        }
        const real = outcome.mode === 'real';
        let actual = real ? probe.cursor : null;
        let hit: DesktopWindow | null = real ? probe.window : null;
        if (process.platform === 'win32' && !real) hit = await desktopWindowAt(p.x, p.y).catch(() => null);
        let under = '';
        let missed = false;
        if (actual) {
          const image = toImage(geometry, actual.x, actual.y);
          const dx = image.x - requested.x, dy = image.y - requested.y;
          under = ' Actual cursor position at the click (GetCursorPos): image (' + image.x + ', ' + image.y +
            '), screen (' + Math.round(actual.x) + ', ' + Math.round(actual.y) + '). Requested image ' + at +
            ', screen (' + Math.round(p.x) + ', ' + Math.round(p.y) + '). Delta from requested: (' +
            Math.round(dx * 10) / 10 + ', ' + Math.round(dy * 10) / 10 + ') image px, (' +
            Math.round(actual.x - p.x) + ', ' + Math.round(actual.y - p.y) + ') screen px; distance ' +
            Math.hypot(dx, dy).toFixed(1) + ' image px. Use image coordinates only.';
        } else if (real) {
          under = ' The actual cursor position could not be read. Requested image ' + at +
            ', screen (' + Math.round(p.x) + ', ' + Math.round(p.y) + ').';
        } else {
          under = ' Background click delivered to image ' + at + ', screen (' + Math.round(p.x) + ', ' + Math.round(p.y) +
            '); the cursor was not moved. Delta from requested: (0, 0) image px, (0, 0) screen px.';
        }
        if (process.platform === 'win32') {
          const named = typeof args.visual_target === 'string' ? args.visual_target : '';
          const expected = named ? windowForVisualDescription(named.split(':')[0], await listDesktopWindows().catch(() => [])) : null;
          under += ' Window under the ' + (actual ? 'cursor' : 'point') + ': ' + (hit ? '"' + (hit.title || hit.process) + '"' : 'none') + '.';
          if (expected && hit && hit.id !== expected.id && hit.process !== expected.process && hit.process.toLowerCase() !== 'autonomous') {
            missed = true;
            under += ' Not the named target "' + expected.title + '".';
          }
        }
        if (missed) {
          noteClickMiss();
          return { ok: false, output: 'The click was sent, but the point is not on the named target.' + under + changeNote };
        }
        noteClickHit();
        return { ok: !changeMissed, output: (count === 2 ? 'Double-clicked' : button === 'right' ? 'Right-clicked' : button === 'middle' ? 'Middle-clicked' : 'Clicked') +
          ' at ' + at + '.' + outcome.note + under + changeNote };
      }
      case 'computer_drag': {
        const a = point(geometry, args.x1, args.y1, 'Start ');
        const b = point(geometry, args.x2, args.y2, 'End ');
        const path = Array.isArray(args.path) && args.path.length > 2
          ? args.path.map((p: unknown) => {
              const pair = p as unknown[];
              return point(geometry, pair?.[0], pair?.[1], 'Path point ');
            })
          : undefined;
        if (path && (process.platform !== 'win32' || getInputMode() === 'background')) {
          return { ok: false, output: 'Not done: drags with intermediate points require real Windows input. Use a path with only the start and end points.' };
        }
        announceComputerAction('drag');
        const dragPoints = [{ x: Number(args.x1), y: Number(args.y1) }, { x: Number(args.x2), y: Number(args.y2) }];
        const windows = process.platform === 'win32';
        const startWindow = windows ? await desktopWindowAt(a.x, a.y).catch(() => null) : null;
        const endWindow = windows ? await desktopWindowAt(b.x, b.y).catch(() => null) : null;
        const beforeDrag = await regionSample(geometry, dragPoints, 100);
        const dragOutcome = await hybrid(
          geometry,
          dragPoints,
          () => path ? Promise.resolve(false) : backgroundDrag(a.x, a.y, b.x, b.y),
          () => physicalDrag(a.x, a.y, b.x, b.y, path),
          signal,
        );
        await settle();
        markLastAction({
          x: Math.round(Number(args.x1)),
          y: Math.round(Number(args.y1)),
          kind: 'drag',
          x2: Math.round(Number(args.x2)),
          y2: Math.round(Number(args.y2)),
        });
        let note = '';
        if (windows) {
          note += ' Start window: "' + (startWindow ? startWindow.title || startWindow.process : 'none') +
            '". Destination window: "' + (endWindow ? endWindow.title || endWindow.process : 'none') + '".';
          if (startWindow && endWindow && startWindow.id !== endWindow.id) note += ' The start and destination are on different windows.';
          if (dragOutcome.mode === 'real' && dragDestinationChanged()) note += ' The window under the destination changed during the drag.';
        }
        let afterDrag = beforeDrag ? await regionSample(geometry, dragPoints, 100) : null;
        if (beforeDrag && afterDrag && sampleDifference(beforeDrag, afterDrag) <= 0.002) {
          await sleep(250, signal);
          afterDrag = await regionSample(geometry, dragPoints, 100);
        }
        if (beforeDrag && afterDrag && beforeDrag.length === afterDrag.length && sampleDifference(beforeDrag, afterDrag) <= 0.002) {
          note += ' No change was detected on the screen after the drag; the app may not have registered it. Try clicking the start point, waiting for the UI to react, and then clicking the destination (click, then click).';
        }
        return { ok: true, output: 'Dragged from (' + Math.round(Number(args.x1)) + ', ' + Math.round(Number(args.y1)) + ') to (' +
          Math.round(Number(args.x2)) + ', ' + Math.round(Number(args.y2)) + ').' + dragOutcome.note + note };
      }
      case 'computer_scroll': {
        const p = point(geometry, args.x, args.y);
        const dy = Math.round(num(args.dy) ?? (num(args.dx) === undefined ? 3 : 0));
        const dx = Math.round(num(args.dx) ?? 0);
        announceComputerAction('scroll');
        const scrollOutcome = await hybrid(geometry, [{ x: Number(args.x), y: Number(args.y) }], () => backgroundScroll(p.x, p.y, dx, dy), () => physicalScroll(p.x, p.y, dx, dy), signal);
        await settle();
        return { ok: true, output: `Scrolled ${dy} notch(es) vertically and ${dx} horizontally at (${Math.round(Number(args.x))}, ${Math.round(Number(args.y))}).${scrollOutcome.note}` };
      }
      case 'computer_type': {
        if (typeof args.text !== 'string' || args.text.length === 0) return { ok: false, output: 'text is required' };
        const text = args.text.split(String.fromCharCode(13, 10)).join(String.fromCharCode(10)).slice(0, MAX_TYPE_CHARS);
        // Validate coordinates before sending any input.
        if (args.x !== undefined || args.y !== undefined) point(geometry, args.x, args.y);
        const clickedTarget = await clickBeforeInput(geometry, args, signal);
        announceComputerAction('type');
        const typeReal = async () => {
        for (let i = 0; i < text.length; i += TYPE_CHUNK) {
          if (signal.aborted) throw new Error('Aborted');
          let end = Math.min(text.length, i + TYPE_CHUNK);
          // Never split a surrogate pair (emoji) across chunks.
          const last = text.charCodeAt(end - 1);
          if (end < text.length && last >= 0xd800 && last <= 0xdbff) end += 1;
          await typeChunk(text.slice(i, end));
          i = end - TYPE_CHUNK;
        }
        };
        const typeOutcome = await hybrid(
          geometry,
          [{ x: geometry.imgW / 2, y: geometry.imgH / 2 }],
          async () => {
            if (args.clear === true && !(await backgroundKey(process.platform === 'darwin' ? 'cmd+a' : 'ctrl+a'))) return false;
            return backgroundType(text);
          },
          async () => {
            if (args.clear === true) await pressKeys(process.platform === 'darwin' ? 'cmd+a' : 'ctrl+a');
            await typeReal();
          },
          signal,
          'keyboard',
          false,
          clickedTarget,
        );
        await settle();
        const cut = args.text.length > MAX_TYPE_CHARS ? ` (truncated to ${MAX_TYPE_CHARS} characters)` : '';
        return { ok: true, output: `Typed ${text.length} character(s).${cut}${typeOutcome.note}` };
      }
      case 'computer_key': {
        const keys = typeof args.keys === 'string' ? args.keys.trim() : '';
        if (!keys) return { ok: false, output: 'keys is required, for example "enter" or "ctrl+l".' };
        announceComputerAction('key', keys.slice(0, 40));
        const combos = keys.split(/\s+/).slice(0, 20);
        for (const combo of combos) {
          if (isWindowCloseCombo(combo) && BrowserWindow.getFocusedWindow()) {
            return { ok: false, output: 'Not done: the model cannot close the Autonomous app. Leave the app open.' };
          }
        }
        const clickedForKey = await clickBeforeInput(geometry, args, signal);
        const globalKey = /^(win|windows|cmd)([+]|$)/i.test(keys) && process.platform === 'win32' || /^alt[+]tab$/i.test(keys);
        const keyOutcome = await hybrid(
          geometry,
          [{ x: geometry.imgW / 2, y: geometry.imgH / 2 }],
          async () => {
            for (const combo of combos) if (!(await backgroundKey(combo))) return false;
            return true;
          },
          async () => {
            for (const combo of combos) {
              if (signal.aborted) throw new Error('Aborted');
              await pressKeys(combo);
            }
          },
          signal,
          'keyboard',
          false,
          clickedForKey || globalKey,
        );
        await settle();
        return { ok: true, output: `Pressed ${keys}.${keyOutcome.note}` };
      }
      case 'computer_open': {
        const rawTarget = typeof args.target === 'string' ? args.target : typeof args.url === 'string' ? args.url : '';
        const target = normalizeOpenTarget(rawTarget);
        if (!target) return { ok: false, output: 'target is required: an app name, a file or folder path, or an http/https URL.' };
        const document = typeof args.url === 'string' && args.url.trim() ? args.url :
          typeof args.file === 'string' ? args.file : typeof args.path === 'string' ? args.path : '';
        let url = typeof args.target === 'string' && document.trim() ? normalizeOpenTarget(document) : undefined;
        if (url && /^file:\/\//i.test(url)) {
          try { url = fileURLToPath(url); } catch { return { ok: false, output: 'Invalid file URL.' }; }
        }
        announceComputerAction('open', target.slice(0, 40));
        let before: DesktopWindow[] = [];
        if (process.platform === 'win32') {
          try { before = await listDesktopWindows(); } catch {}
          await forgetInputTarget();
        }
        const message = await openTarget(target, url, signal);
        if (process.platform !== 'win32') {
          await sleep(1000, signal);
          return { ok: true, output: message + ' Use computer_read_screen to see what opened.' };
        }
        const old = new Set(before.map((w) => w.id));
        let found: DesktopWindow | null = null;
        let simple = target.split(String.fromCharCode(92)).pop()?.toLowerCase() ?? '';
        if (simple.endsWith('.exe')) simple = simple.slice(0, -4);
        const web = /^https?:\/\//i.test(target) || Boolean(url && /^https?:\/\//i.test(url));
        const documentTarget = url && !/^https?:\/\//i.test(url) ? url :
          !web && /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(target) ? target : '';
        const documentName = documentTarget.split(/[\\/]/).pop()?.toLowerCase() ?? '';
        const documentStem = documentName.includes('.') ? documentName.slice(0, documentName.lastIndexOf('.')) : documentName;
        const matchesDocument = (w: DesktopWindow): boolean => {
          if (!documentName) return false;
          const title = w.title.toLowerCase();
          return title.includes(documentName) || (documentStem.length >= 3 && title.includes(documentStem));
        };
        const browser = /(^|[^a-z])(chrome|msedge|firefox|brave|opera|vivaldi)([^a-z]|$)/i;
        const openStarted = Date.now();
        const previous = new Map(before.map((w) => [w.id, w]));
        await waitForCondition(async () => {
          const now = await listDesktopWindows();
          const fresh = now.filter((w) => !old.has(w.id) && w.state !== 'minimized' && w.title && w.process.toLowerCase() !== 'autonomous');
          const elapsed = Date.now() - openStarted;
          const existing = now.filter((w) => w.state !== 'minimized' && w.process.toLowerCase() !== 'autonomous');
          const matches = (w: DesktopWindow) => web
            ? browser.test(w.process)
            : simple.length > 0 && (w.process.toLowerCase() === simple || w.title.toLowerCase().includes(simple) || matchesDocument(w));

          if (documentName) {
            const doc = existing.find((w) => matchesDocument(w) && (!old.has(w.id) || previous.get(w.id)?.title !== w.title || w.active));
            if (doc) { found = doc; return true; }
            if (elapsed < 3000) { found = null; return false; }
          }

          found = fresh.find((w) => matches(w) && w.active) ??
            fresh.find((w) => matches(w)) ??
            fresh.find((w) => w.active) ??
            fresh[0] ?? null;
          if (!found) {
            found = existing.find((w) => {
              if (!matches(w)) return false;
              const prior = previous.get(w.id);
              return Boolean(prior && (prior.title !== w.title || (!prior.active && w.active)) && (w.active || web));
            }) ?? null;
          }
          if (!found && elapsed >= 3000) {
            // The app may already have been open and showing the requested content.
            found = existing.find((w) => w.active && matches(w)) ?? null;
          }
          return found !== null;
        }, 6000, (ms) => sleep(ms, signal), 300);
        let opened = found as DesktopWindow | null;
        if (!opened) {
          try {
            const now = await listDesktopWindows();
            opened = now.find((w) => w.state !== 'minimized' && w.process.toLowerCase() !== 'autonomous' && matchesDocument(w)) ?? null;
            if (!opened && !web && !documentName) {
              opened = now.find((w) => w.state !== 'minimized' && w.process.toLowerCase() !== 'autonomous' &&
                simple.length > 0 && (w.process.toLowerCase() === simple || w.title.toLowerCase() === simple)) ?? null;
            }
          } catch { opened = null; }
        }
        if (opened) {
          let focused = true;
          if (process.platform === 'win32') {
            try {
              const fg = await foregroundWindow();
              if (!fg || fg.id !== opened.id) await manageDesktopWindow('switch', 'id:' + opened.id);
              else await showCoveredWindow(opened.id);
              const now = await foregroundWindow();
              focused = Boolean(now && now.id === opened.id);
            } catch {
              focused = false;
              await showCoveredWindow(opened.id);
            }
          } else {
            await showCoveredWindow(opened.id);
          }
          await chooseWindowDisplay(opened);
          await sleep(200, signal);
          return { ok: true, output: message + ' Window id:' + opened.id + ' "' + opened.title + '".' +
              (focused ? '' : ' This window is not focused; click inside it before typing.') +
              ' Read that window with computer_read_screen, or click directly in it.' };
        }
        setUiaTarget('');
        return { ok: true, output: message + ' No new window was detected yet; the app may still be loading or may have reused an existing window. Use computer_wait with window set to the app name, or computer_window with action list.' };
      }
      case 'computer_wait': {
        announceComputerAction('wait');
        if (String(args.action ?? '').toLowerCase().replace(/^computer_/, '') === 'wait_for_change' || args.until === 'change_since_click') {
          const previous = lastClickSample;
          const timeout = changeTimeout(args.change_timeout ?? args.timeout ?? args.seconds);
          if (previous?.before && !previous.consumed) {
            previous.consumed = true;
            const change = await waitForSampleChange(previous.geometry, previous.points, previous.before, timeout, signal);
            return { ok: change.changed, output: change.output.trim() };
          }
          const pt = args.x !== undefined && args.y !== undefined
            ? { x: Number(args.x), y: Number(args.y) }
            : previous?.points[0];
          if (pt) {
            point(geometry, pt.x, pt.y);
            const baseline = await regionSample(geometry, [pt], 100);
            const change = await waitForSampleChange(geometry, [pt], baseline, timeout, signal);
            return { ok: change.changed, output: change.output.trim() };
          }
        }
        const element = typeof args.element === 'string' ? args.element.trim() : '';
        const windowName = typeof args.window === 'string' ? args.window.trim() : '';
        const gone = args.gone === true || args.gone === 'true';
        const conditional = Boolean(element || windowName) || args.until === 'change' || args.until === 'stable' || args.seconds === undefined;
        if (!conditional) {
          const seconds = Math.min(30, Math.max(0.1, num(args.seconds) ?? 1));
          await sleep(Math.round(seconds * 1000), signal);
          return { ok: true, output: 'Waited ' + seconds + ' second(s).' };
        }
        const timeout = Math.min(30, Math.max(0.1, num(args.timeout) ?? num(args.seconds) ?? 10));
        const region = args.x !== undefined || args.y !== undefined
          ? [{ x: Number(args.x), y: Number(args.y) }]
          : [];
        if (region.length) point(geometry, args.x, args.y);
        const fullPoints: { x: number; y: number }[] = [];
        for (let row = 0; row < 4; row++) for (let col = 0; col < 6; col++) {
          fullPoints.push({ x: (geometry.imgW * (col + 0.5)) / 6, y: (geometry.imgH * (row + 0.5)) / 4 });
        }
        const samplePoints = region.length ? region : fullPoints;
        let baseline: Uint8Array | null = null;
        if (!element && !windowName) {
          baseline = await regionSample(geometry, samplePoints);
          if (!baseline) return { ok: false, output: 'Could not read the screen to wait for a visual change. Use computer_wait with element or window, or computer_read_screen.' };
        }
        let stableCount = 0;
        const result = await waitForCondition(async () => {
          if (windowName) {
            let exists = false;
            if (process.platform === 'win32') {
              const list = await listDesktopWindows();
              const q = windowName.toLowerCase();
              exists = list.some((w) => ('id:' + w.id).toLowerCase() === q || w.title.toLowerCase().includes(q) || w.process.toLowerCase() === q);
            } else {
              const read = await executeUiaTool('computer_read_screen', { window: 'desktop', max: 200 }, signal);
              exists = read.ok && read.output.toLowerCase().includes(windowName.toLowerCase());
            }
            if (!element) return gone ? !exists : exists;
            if (!exists) return gone;
          }
          if (element) {
            const exists = await findAccessibilityElement(windowName, element, signal);
            return gone ? !exists : exists;
          }
          const current = await regionSample(geometry, samplePoints);
          if (!current) throw new Error('Could not read the screen.');
          const diff = sampleDifference(baseline, current);
          if (args.until === 'stable') {
            baseline = current;
            stableCount = diff < 0.003 ? stableCount + 1 : 0;
            return stableCount >= 2;
          }
          return diff > 0.002;
        }, timeout * 1000, (ms) => sleep(ms, signal), 400);
        if (result.found) {
          return { ok: true, output: 'Wait condition met after ' + (result.elapsedMs / 1000).toFixed(1) + ' second(s). Observe the screen and continue.' };
        }
        return {
          ok: true,
          output: 'Wait timed out after ' + (result.elapsedMs / 1000).toFixed(1) + ' second(s); the condition was not observed.' +
            (result.error ? ' Last error: ' + result.error + '.' : '') +
            ' Next: check the current state with computer_read_screen or computer_screenshot; if the app is still loading, wait again. A small visual change may not have been detected.',
        };
      }
      case 'computer_window': {
        let action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : 'list';
        if (action === 'raise' || action === 'show' || action === 'raise_window') action = 'switch';
        if (action === 'skip_switch' || action === 'activate' || action === 'focus' ||
            (SWITCH_ACTIONS.has(action) && action !== 'switch')) {
          const selected = typeof args.window === 'string' ? args.window.trim() :
            typeof args.window === 'number' ? 'id:' + args.window : '';
          let restored = false;
          if (selected && process.platform === 'win32') {
            try {
              let w = await manageDesktopWindow('info', selected);
              if (w !== 'closed') {
                if (w.state === 'minimized') {
                  await manageDesktopWindow('restore', 'id:' + w.id);
                  restored = true;
                } else {
                  // A covered window is raised without clicking or changing anything inside it.
                  const d = displayPhysicalBounds(currentDisplay());
                  const left=Math.max(w.x,d.x), right=Math.min(w.x+w.w,d.x+d.width);
                  const top=Math.max(w.y,d.y), bottom=Math.min(w.y+w.h,d.y+d.height);
                  if (right > left && bottom > top) {
                    const at = await desktopWindowAt(Math.round((left+right)/2), Math.round((top+bottom)/2));
                    if (at && at.id !== w.id && at.process !== w.process) {
                      await manageDesktopWindow('switch','id:'+w.id);
                    }
                  }
                }
                w = await manageDesktopWindow('info','id:'+w.id);
              }
            } catch {}
          } else if (selected) {
            // On other systems the next click or drag itself reaches the visible window.
          }
          return { ok: true, output: (restored ? 'Restored the minimized window. ' : 'Skipped the window step. ') +
            'Click directly on the target at its screen coordinates; clicks and drags reach the visible window under that point.' };
        }
        const allowed = ['list', 'info', 'switch', 'restore', 'minimize', 'maximize', 'move', 'resize', 'bounds', 'close'];
        if (!allowed.includes(action)) return { ok: false, output: 'Unknown window action. Use one of: ' + allowed.join(', ') + '.' };
        const window = typeof args.window === 'string' ? args.window.trim() : typeof args.window === 'number' ? 'id:' + args.window : '';
        if (action !== 'list' && !window) return { ok: false, output: 'window is required: use a window title, app name, or id from computer_window action list.' };
        const x = num(args.x), y = num(args.y), width = num(args.width), height = num(args.height);
        if ((action === 'move' || action === 'bounds') && (x === undefined || y === undefined)) return { ok: false, output: 'Moving a window requires x and y (the new top-left corner in screen image pixels).' };
        if ((action === 'resize' || action === 'bounds') && (width === undefined || height === undefined || width <= 0 || height <= 0)) return { ok: false, output: 'Resizing a window requires positive width and height in screen image pixels.' };
        if (action !== 'list') announceComputerAction('move');

        if (process.platform !== 'win32') return unixWindow(action, window, geometry, args, signal);

        if (action === 'list') {
          const list = await listDesktopWindows();
          return { ok: true, output: 'Displays: ' + displayListText() + '.' + String.fromCharCode(10) +
            (list.length ? list.map((w) => describeWindow(w, geometry)).join(String.fromCharCode(10)) : 'No open windows.') };
        }
        const px = x === undefined ? 0 : geometry.originX + (x * geometry.physW) / geometry.imgW;
        const py = y === undefined ? 0 : geometry.originY + (y * geometry.physH) / geometry.imgH;
        const pw = width === undefined ? 0 : (width * geometry.physW) / geometry.imgW;
        const ph = height === undefined ? 0 : (height * geometry.physH) / geometry.imgH;
        const result = await manageDesktopWindow(action, window, px, py, pw, ph);
        if (result === 'closed') {
          setUiaTarget('');
          await forgetInputTarget();
          return { ok: true, output: 'Closed window "' + window + '".' };
        }
        await chooseWindowDisplay(result);
        geometry = await computerGeometry();
        if (action === 'close') return { ok: true, output: 'Close was requested, but the window is still open: ' + describeWindow(result, geometry) + '. It may be asking to save changes; read the window or its dialog.' };
        return { ok: true, output: 'Window ' + action + ': ' + describeWindow(result, geometry) +
          '. Click directly on the control you want, then type if needed.' };
      }
      case 'computer_clipboard': {
        const action = typeof args.action === 'string' ? args.action.toLowerCase() : 'read';
        if (action === 'read') {
          const value = clipboard.readText();
          return { ok: true, output: value ? 'Clipboard text:' + String.fromCharCode(10) + value.slice(0, 8000) + (value.length > 8000 ? ' ...(truncated)' : '') : 'The clipboard contains no text.' };
        }
        if (action !== 'write' && action !== 'paste') return { ok: false, output: 'computer_clipboard action must be read, write or paste.' };
        if (action === 'write' || args.text !== undefined) {
          if (typeof args.text !== 'string') return { ok: false, output: 'text is required to write to the clipboard.' };
          if (args.text.length > 100000) return { ok: false, output: 'Clipboard text is too long (maximum 100000 characters).' };
          clipboard.writeText(args.text);
        }
        if (action === 'write') return { ok: true, output: 'Wrote text to the clipboard.' };
        const paste = process.platform === 'darwin' ? 'cmd+v' : 'ctrl+v';
        return executeComputerTool('computer_key', {
          keys: args.clear === true ? (process.platform === 'darwin' ? 'cmd+a ' : 'ctrl+a ') + paste : paste,
          ...(args.x !== undefined || args.y !== undefined ? { x: args.x, y: args.y } : {}),
          ...(args.snapshot_id !== undefined ? { snapshot_id: args.snapshot_id } : {}),
        }, signal, context);
      }
      case 'computer_cursor_position': {
        const cursor = await physicalCursor();
        const c = cursor ? toImage(geometry, cursor.x, cursor.y) : null;
        return {
          ok: true,
          output: 'Screen size: ' + geometry.imgW + 'x' + geometry.imgH + ' pixels (coordinate space of the computer_* tools).' + (c ? ' Cursor position: (' + c.x + ', ' + c.y + ').' : ''),
        };
      }
      case 'computer_mouse_path': {
        let pts: { x: number; y: number }[] = [];
        let label = '';
        const shape = typeof args.shape === 'string' ? args.shape.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
        if (shape === 'figure8' || shape === 'figureeight' || shape === 'eight' || shape === 'infinity') {
          const cx = num(args.cx) ?? num(args.x) ?? geometry.imgW / 2;
          const cy = num(args.cy) ?? num(args.y) ?? geometry.imgH / 2;
          const width = num(args.width) ?? geometry.imgW * 0.4;
          const height = num(args.height) ?? Math.min(geometry.imgH * 0.4, width / 2);
          const loops = Math.min(5, Math.max(1, Math.round(num(args.loops) ?? 1)));
          pts = figureEightPoints(cx, cy, width, height, loops);
          label = 'a figure 8';
        } else if (shape === 'circle') {
          const cx = num(args.cx) ?? num(args.x) ?? geometry.imgW / 2;
          const cy = num(args.cy) ?? num(args.y) ?? geometry.imgH / 2;
          const radius = num(args.radius) ?? Math.min(geometry.imgW, geometry.imgH) * 0.2;
          const loops = Math.min(5, Math.max(1, Math.round(num(args.loops) ?? 1)));
          pts = circlePoints(cx, cy, radius, loops);
          label = 'a circle';
        } else {
          if (!Array.isArray(args.points) || args.points.length === 0) {
            return { ok: false, output: 'computer_mouse_path needs points: [{x, y}, ...] or shape: "figure8" or "circle".' };
          }
          for (const raw of args.points.slice(0, MAX_PATH_POINTS)) {
            const pt = Array.isArray(raw) ? { x: raw[0], y: raw[1] } : (raw as Record<string, unknown>);
            if (!pt || typeof pt !== 'object') continue;
            pts.push(point(geometry, (pt as Record<string, unknown>).x, (pt as Record<string, unknown>).y, 'Path point '));
          }
          label = 'a path of ' + pts.length + ' points';
          pts = pts.map((q) => q); // already physical
          announceComputerAction('move');
          await physicalPath(pts);
          const last = pts[pts.length - 1];
          const li = toImage(geometry, last.x, last.y);
          return { ok: true, output: 'Moved the pointer smoothly along ' + label + ', ending at (' + li.x + ', ' + li.y + ').' };
        }
        const physical = pts.map((q) => point(geometry, q.x, q.y, 'Path point '));
        announceComputerAction('move');
        await physicalPath(physical);
        const end = toImage(geometry, physical[physical.length - 1].x, physical[physical.length - 1].y);
        return { ok: true, output: 'Moved the pointer smoothly along ' + label + ', ending at (' + end.x + ', ' + end.y + ').' };
      }
      case 'computer_actions': {
        if (!Array.isArray(args.actions) || args.actions.length === 0) {
          return { ok: false, output: 'computer_actions needs a non-empty actions array, for example [{"action":"click","x":100,"y":200}].' };
        }
        const list = args.actions.slice(0, MAX_BATCH_ACTIONS) as unknown[];
        const lines: string[] = [];
        let shot: ToolOutput | null = null;
        let allOk = true;
        for (let i = 0; i < list.length; i += 1) {
          if (signal.aborted) throw new Error('Aborted');
          const raw = list[i];
          const item: Record<string, unknown> =
            raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : typeof raw === 'string' ? { action: raw } : {};
          const windowStep = normalizeWindowStep(item);
          const tool = windowStep ? windowStep.tool : actionName(item.action ?? item.type);
          if (windowStep) {
            for (const key of Object.keys(item)) delete item[key];
            Object.assign(item, windowStep.args);
          }
          if (!tool) {
            allOk = false;
            lines.push((i + 1) + '. Unknown action ' + JSON.stringify(item.action ?? item.type) + '. Use move, click, double_click, right_click, drag, scroll, type, key, wait, open or screenshot.');
            break;
          }
          if (tool === 'computer_wait') {
            const ms = num(item.ms);
            if (ms !== undefined) item.seconds = ms / 1000;
            if (String(item.action ?? item.type ?? '').toLowerCase().replace(/^computer_/, '') === 'wait_for_change') item.until = 'change_since_click';
          }
          if (CLICK_TOOLS.has(tool) && i + 1 < list.length) {
            const next = normalizeBatchStep(typeof list[i + 1] === 'string' ? { action: list[i + 1] } : list[i + 1]);
            const laterAction = list.slice(i + 1).some((later) => {
              const raw = typeof later === 'string' ? { action: later } : later;
              const n = normalizeBatchStep(raw);
              return n !== null && n.tool !== 'computer_wait' && n.tool !== 'computer_screenshot';
            });
            if ((enabled(args.wait_for_change) && laterAction && item.wait_for_change === undefined) ||
                (next?.tool === 'computer_wait' && isChangeWait(typeof list[i + 1] === 'string' ? { action: list[i + 1] } : list[i + 1]))) {
              if (next?.tool === 'computer_wait' && isChangeWait(typeof list[i + 1] === 'string' ? { action: list[i + 1] } : list[i + 1])) {
                item.wait_for_change = true;
                const t = next.args.change_timeout ?? next.args.timeout ?? next.args.seconds;
                if (t !== undefined) item.change_timeout = t;
              } else {
                item.wait_for_change = true;
                if (item.change_timeout === undefined && args.change_timeout !== undefined) item.change_timeout = args.change_timeout;
              }
            }
          }
          const described = typeof item.visual_target === 'string' ? item.visual_target :
            typeof item.visual_start === 'string' ? item.visual_start : '';
          if (i > 0 && process.platform === 'win32' && described) {
            const revealed = await revealDescribedWindow(described);
            if (revealed?.revealed) {
              setUiaTarget(revealed.window.id);
              lines.push('Stopped the batch before action ' + (i + 1) + '. The window "' + revealed.window.title +
                '" is now visible above the other windows. Earlier actions are complete; do not repeat them. Continue with the remaining actions using the current screen.');
              try {
                const current = await executeComputerTool('computer_screenshot', {}, signal, context);
                if (current.ok) shot = current;
              } catch {}
              break;
            }
          }
          let browserBefore: DesktopWindow[] = [];
          const watchNavigation = process.platform === 'win32' && i + 1 < list.length &&
            ['computer_click', 'computer_double_click', 'computer_key'].includes(tool) &&
            list.slice(i + 1).some((later) => {
              if (!later || typeof later !== 'object') return false;
              const s = later as Record<string, unknown>;
              return typeof s.visual_target === 'string' || typeof s.visual_start === 'string' ||
                /^(click|double_click|type|drag|scroll)$/.test(String(s.action ?? s.type ?? '').replace(/^computer_/, ''));
            });
          if (watchNavigation) {
            try {
              browserBefore = (await listDesktopWindows()).filter((w) => /^(chrome|msedge|firefox|brave|opera|vivaldi)$/i.test(w.process));
            } catch {}
          }
          const pairedWait = tool === 'computer_wait' && item.until === 'change_since_click' && i > 0 &&
            lastClickSample?.consumed && CLICK_TOOLS.has(actionName((() => {
              const prev = list[i - 1];
              return typeof prev === 'string' ? prev : prev && typeof prev === 'object'
                ? (prev as Record<string, unknown>).action ?? (prev as Record<string, unknown>).type ?? (prev as Record<string, unknown>).tool
                : '';
            })()) ?? '');
          if (pairedWait) {
            lines.push((i + 1) + '. Already waited for the screen change after the previous click.');
            continue;
          }
          const result = await executeComputerTool(tool, item, signal, context);
          lines.push((i + 1) + '. ' + result.output);
          if (result.modelImage || result.thumb) shot = result;
          if (!result.ok) {
            allOk = false;
            lines.push('Stopped the batch here.');
            break;
          }
          if (browserBefore.length) {
            try {
              await sleep(350, signal);
              const received = await lastReceivedWindow();
              const after = await listDesktopWindows();
              const changed = browserBefore.find((w) => {
                const now = after.find((n) => n.id === w.id);
                return now && now.title !== w.title && (received ? received.id === w.id : now.active);
              });
              if (changed) {
                const now = after.find((n) => n.id === changed.id)!;
                lines.push('Stopped the batch because the browser page changed to "' + now.title +
                  '". The completed actions above will not be repeated. Observe the current page and continue with the remaining actions using its current layout.');
                const current = await executeComputerTool('computer_screenshot', {}, signal, context);
                if (current.ok) shot = current;
                break;
              }
            } catch (error) {
              if (signal.aborted) throw error;
            }
          }
        }
        if (args.actions.length > MAX_BATCH_ACTIONS) lines.push('Only the first ' + MAX_BATCH_ACTIONS + ' actions were run.');
        return {
          ok: allOk,
          output: lines.join('\n'),
          ...(shot?.thumb ? { thumb: shot.thumb } : {}),
          ...(shot?.modelImage ? { modelImage: shot.modelImage } : {}),
        };
      }
      case 'computer_batch': {
        const rawSteps = Array.isArray(args.steps) ? args.steps : null;
        if (!rawSteps || rawSteps.length === 0) {
          return { ok: false, output: 'computer_batch needs a non-empty steps array, for example [{"tool":"computer_click","args":{"x":100,"y":200}}].' };
        }
        const stopOnError = args.stop_on_error !== false && args.stop_on_error !== 'false';
        const steps = prepareChangeWaits(rawSteps.slice(0, MAX_BATCH_ACTIONS), args.wait_for_change, args.change_timeout);
        const batch = await runBatchSteps(steps, stopOnError, async (step) =>
          isUiaTool(step.tool)
            ? executeUiaTool(step.tool, step.args, signal)
            : step.args.skip_change_wait === true
              ? Promise.resolve({ ok: true, output: 'Already waited for the screen change after the previous click.' })
              : executeComputerTool(step.tool, step.args, signal, context),
        );
        const lines = batch.lines;
        if (rawSteps.length > MAX_BATCH_ACTIONS) lines.push(`Only the first ${MAX_BATCH_ACTIONS} steps were run.`);
        try {
          await sleep(200, signal);
          const fresh = await computerGeometry();
          const shot = await captureForModel(fresh);
          const snapshotId = await rememberSnapshot(fresh);
          lines.push('Fresh screen image ' + shot.width + 'x' + shot.height + ' px, snapshot_id: ' + snapshotId + '. It follows in the next message.');
          return {
            ok: batch.ok,
            output: lines.join(String.fromCharCode(10)),
            thumb: shot.thumb,
            ...(context.noVision ? {} : { modelImage: { url: shot.dataUrl, width: shot.width, height: shot.height } }),
          };
        } catch (error) {
          if (error instanceof Error && error.message === 'Aborted') throw error;
          lines.push('The final screen image could not be read: ' + (error instanceof Error ? error.message : String(error)) + '. The steps above already ran; do not repeat them blindly. Next: use computer_read_screen to check their result.');
          return { ok: batch.ok, output: lines.join(String.fromCharCode(10)) };
        }
      }
      default:
        return { ok: false, output: `Unknown tool: ${name}` };
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'Aborted') throw error;
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
}

const SUMMARIZE_AFTER = new Set([
  'computer_click',
  'computer_double_click',
  'computer_right_click',
  'computer_drag',
  'computer_scroll',
  'computer_type',
  'computer_key',
  'computer_open',
  'computer_actions',
  'computer_click_element',
  'computer_set_text',
]);

/**
 * Windows: after an action, add a short UI Automation summary of the foreground window instead of
 * an automatic screenshot. Other systems are unchanged.
 */
export async function withForegroundSummary(name: string, output: ToolOutput, signal: AbortSignal): Promise<ToolOutput> {
  if (!computerUseSupported() || !output.ok || !SUMMARIZE_AFTER.has(name) || output.modelImage) return output;
  const summary = await foregroundSummary(signal);
  return summary ? { ...output, output: output.output + '\n' + summary } : output;
}
