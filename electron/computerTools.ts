import { spawn, spawnSync } from 'node:child_process';
import { BrowserWindow, shell as electronShell } from 'electron';
import type { ToolOutput } from './shared';
import {
  announceComputerAction,
  captureForModel,
  COMPUTER_USE_UNSUPPORTED,
  computerGeometry,
  computerUseSupported,
  isComputerUseActive,
  isComputerUsePaused,
  isWindowCloseCombo,
  physicalClick,
  physicalDrag,
  physicalMove,
  physicalPath,
  physicalCursor,
  physicalScroll,
  pressKeys,
  toPhysical,
  typeChunk,
  type ShotGeometry,
} from './computerUse';
import { foregroundSummary } from './uiaTools';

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

function openTarget(target: string, url: string | undefined, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const isUrl = /^https?:\/\//i.test(target);
    if (isUrl) {
      electronShell.openExternal(target).then(() => resolve(`Opened ${target} in the default browser.`), reject);
      return;
    }
    if (url !== undefined && !/^https?:\/\//i.test(url)) {
      reject(new Error('url must start with http:// or https://'));
      return;
    }
    if (process.platform !== 'win32') {
      openOnUnix(target, url, signal).then(resolve, reject);
      return;
    }
    // The target goes through environment variables, never through the command line, so it can't inject PowerShell.
    const script = url !== undefined
      ? 'Start-Process -FilePath $env:EA_OPEN_TARGET -ArgumentList $env:EA_OPEN_URL'
      : 'Start-Process -FilePath $env:EA_OPEN_TARGET';
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true,
      env: { ...process.env, EA_OPEN_TARGET: target, EA_OPEN_URL: url ?? '' },
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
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


/** Maps a physical screen point back to screenshot pixels (what the model uses). */
function toImage(geometry: ShotGeometry, x: number, y: number): { x: number; y: number } {
  return {
    x: Math.round((x * geometry.imgW) / geometry.physW),
    y: Math.round((y * geometry.imgH) / geometry.physH),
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
  open: 'computer_open',
  screenshot: 'computer_screenshot',
  mouse_path: 'computer_mouse_path',
  path: 'computer_mouse_path',
  cursor_position: 'computer_cursor_position',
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

/** Runs one computer_* tool call. Always resolves with a ToolOutput; errors become ok:false results. */
export async function executeComputerTool(
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  context: ComputerToolContext,
): Promise<ToolOutput> {
  if (!computerUseSupported()) return { ok: false, output: COMPUTER_USE_UNSUPPORTED };
  if (!isComputerUseActive()) {
    return { ok: false, output: 'Computer use is off. Ask the user to turn it on in Settings > Computer use, then try again.' };
  }
  if (isComputerUsePaused()) {
    return { ok: false, output: 'Computer use is paused. The user can still chat. Do not use the mouse, keyboard, or screen until they resume computer use.' };
  }
  try {
    const geometry = await computerGeometry();
    const settle = () => sleep(SETTLE_MS, signal);
    switch (name) {
      case 'computer_screenshot': {
        if (computerUseSupported()) {
          const state = context.screenRead;
          const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
          const allowed = Boolean(reason) || Boolean(state?.attempted && state.unhelpful);
          if (!allowed) {
            return {
              ok: false,
              output: state?.attempted
                ? 'Not done: computer_read_screen already described the screen. Use it and computer_click_element / computer_set_text. If you really need pixels, call this again with a short reason.'
                : 'Not done: use computer_read_screen first (window "desktop" lists the open windows). Only if it comes back empty or fails, or you give a reason, is this allowed.',
            };
          }
        }
        announceComputerAction('screenshot');
        const shot = await captureForModel(geometry);
        const base = `Screenshot of the primary screen, ${shot.width}x${shot.height} pixels. Coordinates for the other computer_* tools are pixels in this image.`;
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
        await physicalMove(p.x, p.y);
        return { ok: true, output: `Moved the pointer to (${Math.round(Number(args.x))}, ${Math.round(Number(args.y))}).` };
      }
      case 'computer_click':
      case 'computer_double_click':
      case 'computer_right_click': {
        const p = point(geometry, args.x, args.y);
        const given = typeof args.button === 'string' ? args.button.toLowerCase() : 'left';
        const button: 'left' | 'right' | 'middle' =
          name === 'computer_right_click' ? 'right' : given === 'right' || given === 'middle' ? given : 'left';
        const count = name === 'computer_double_click' ? 2 : 1;
        const at = `(${Math.round(Number(args.x))}, ${Math.round(Number(args.y))})`;
        announceComputerAction(name === 'computer_double_click' ? 'double_click' : button === 'right' ? 'right_click' : 'click', at);
        await physicalClick(p.x, p.y, button, count);
        await settle();
        return { ok: true, output: `${count === 2 ? 'Double-clicked' : button === 'right' ? 'Right-clicked' : button === 'middle' ? 'Middle-clicked' : 'Clicked'} at ${at}.` };
      }
      case 'computer_drag': {
        const a = point(geometry, args.x1, args.y1, 'Start ');
        const b = point(geometry, args.x2, args.y2, 'End ');
        announceComputerAction('drag');
        await physicalDrag(a.x, a.y, b.x, b.y);
        await settle();
        return { ok: true, output: `Dragged from (${Math.round(Number(args.x1))}, ${Math.round(Number(args.y1))}) to (${Math.round(Number(args.x2))}, ${Math.round(Number(args.y2))}).` };
      }
      case 'computer_scroll': {
        const p = point(geometry, args.x, args.y);
        const dy = Math.round(num(args.dy) ?? (num(args.dx) === undefined ? 3 : 0));
        const dx = Math.round(num(args.dx) ?? 0);
        announceComputerAction('scroll');
        await physicalScroll(p.x, p.y, dx, dy);
        await settle();
        return { ok: true, output: `Scrolled ${dy} notch(es) vertically and ${dx} horizontally at (${Math.round(Number(args.x))}, ${Math.round(Number(args.y))}).` };
      }
      case 'computer_type': {
        if (typeof args.text !== 'string' || args.text.length === 0) return { ok: false, output: 'text is required' };
        const text = args.text.slice(0, MAX_TYPE_CHARS);
        announceComputerAction('type');
        // Type in short chunks so Stop takes effect quickly.
        for (let i = 0; i < text.length; i += TYPE_CHUNK) {
          if (signal.aborted) throw new Error('Aborted');
          let end = Math.min(text.length, i + TYPE_CHUNK);
          // Never split a surrogate pair (emoji) across chunks.
          const last = text.charCodeAt(end - 1);
          if (end < text.length && last >= 0xd800 && last <= 0xdbff) end += 1;
          await typeChunk(text.slice(i, end));
          i = end - TYPE_CHUNK;
        }
        await settle();
        const cut = args.text.length > MAX_TYPE_CHARS ? ` (truncated to ${MAX_TYPE_CHARS} characters)` : '';
        return { ok: true, output: `Typed ${text.length} character(s).${cut}` };
      }
      case 'computer_key': {
        const keys = typeof args.keys === 'string' ? args.keys.trim() : '';
        if (!keys) return { ok: false, output: 'keys is required, for example "enter" or "ctrl+l".' };
        announceComputerAction('key', keys.slice(0, 40));
        for (const combo of keys.split(/\s+/).slice(0, 20)) {
          if (signal.aborted) throw new Error('Aborted');
          if (isWindowCloseCombo(combo) && BrowserWindow.getFocusedWindow()) {
            return { ok: false, output: 'Not done: the model cannot close the Autonomous app. Leave the app open.' };
          }
          await pressKeys(combo);
        }
        await settle();
        return { ok: true, output: `Pressed ${keys}.` };
      }
      case 'computer_open': {
        const target = typeof args.target === 'string' ? args.target.trim() : '';
        if (!target) return { ok: false, output: 'target is required' };
        const url = typeof args.url === 'string' && args.url.trim() ? args.url.trim() : undefined;
        announceComputerAction('open', target.slice(0, 40));
        const message = await openTarget(target, url, signal);
        await sleep(1500, signal); // give the window time to appear
        return { ok: true, output: `${message} Use computer_read_screen to see what opened.` };
      }
      case 'computer_wait': {
        const seconds = Math.min(30, Math.max(0.1, num(args.seconds) ?? 1));
        announceComputerAction('wait');
        await sleep(Math.round(seconds * 1000), signal);
        return { ok: true, output: `Waited ${seconds} second(s).` };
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
          const tool = actionName(item.action ?? item.type);
          if (!tool) {
            allOk = false;
            lines.push((i + 1) + '. Unknown action ' + JSON.stringify(item.action ?? item.type) + '. Use move, click, double_click, right_click, drag, scroll, type, key, wait, open or screenshot.');
            break;
          }
          if (tool === 'computer_wait') {
            const ms = num(item.ms);
            if (ms !== undefined) item.seconds = ms / 1000;
          }
          const result = await executeComputerTool(tool, item, signal, context);
          lines.push((i + 1) + '. ' + result.output);
          if (result.modelImage || result.thumb) shot = result;
          if (!result.ok) {
            allOk = false;
            lines.push('Stopped the batch here.');
            break;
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
