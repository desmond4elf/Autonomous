import { spawn } from 'node:child_process';
import { shell as electronShell } from 'electron';
import type { ToolOutput } from './shared';
import {
  announceComputerAction,
  captureForModel,
  COMPUTER_USE_UNSUPPORTED,
  computerGeometry,
  computerUseSupported,
  isComputerUseActive,
  physicalClick,
  physicalDrag,
  physicalMove,
  physicalScroll,
  pressKeys,
  toPhysical,
  typeChunk,
  type ShotGeometry,
} from './computerUse';

const MAX_TYPE_CHARS = 4000;
const TYPE_CHUNK = 80;
/** Pause after an action so the screen can update before the next screenshot. */
const SETTLE_MS = 180;

export interface ComputerToolContext {
  /** True once the API rejected images: screenshots then go to the UI only. */
  noVision: boolean;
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
  try {
    const geometry = await computerGeometry();
    const settle = () => sleep(SETTLE_MS, signal);
    switch (name) {
      case 'computer_screenshot': {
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
        return { ok: true, output: `${message} Take a screenshot to see it.` };
      }
      case 'computer_wait': {
        const seconds = Math.min(30, Math.max(0.1, num(args.seconds) ?? 1));
        announceComputerAction('wait');
        await sleep(Math.round(seconds * 1000), signal);
        return { ok: true, output: `Waited ${seconds} second(s).` };
      }
      default:
        return { ok: false, output: `Unknown tool: ${name}` };
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'Aborted') throw error;
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
}
