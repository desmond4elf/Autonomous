import type { ToolOutput } from './shared';
import { existsSync, statSync } from 'node:fs';
import { executeComputerTool, latestSnapshotId, type ComputerToolContext } from './computerTools';
import { executeUiaTool } from './uiaTools';
import {
  foregroundWindow, desktopWindowInfo, isComputerUseActive, computerGeometry,
  captureZoomForModel, screenImagesChanged, beginDeferredCursorRestore, finishDeferredCursorRestore,
  activeDesktopDialog, dialogBlocksPoint, listDesktopWindows, type DesktopDialog,
} from './computerUse';

type Args = Record<string, unknown>;

const ACTIONS: Record<string, string> = {
  screenshot: 'computer_screenshot',
  click: 'computer_click',
  double_click: 'computer_double_click',
  right_click: 'computer_right_click',
  move: 'computer_move',
  drag: 'computer_drag',
  type: 'computer_type',
  key: 'computer_key',
  scroll: 'computer_scroll',
  wait: 'computer_wait',
};

export function isUnifiedComputerTool(name: string): boolean {
  return name === 'computer' || name === 'window' || name === 'read_ui';
}

function number(value: unknown): number {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error('Coordinates must be numbers in pixels of the latest screenshot.');
  return n;
}

function pair(value: unknown): [number, number] {
  if (Array.isArray(value) && value.length >= 2) return [number(value[0]), number(value[1])];
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const p = value as Args;
    return [number(p.x), number(p.y)];
  }
  throw new Error('path must contain at least two [x, y] points.');
}

export function translateComputerCall(name: string, args: Args): { name: string; args: Args } {
  if (name === 'read_ui') {
    return {
      name: 'computer_read_screen',
      args: {
        ...(typeof args.window === 'string' ? { window: args.window } : {}),
        ...(typeof args.query === 'string' ? { query: args.query } : {}),
        max: 40,
      },
    };
  }
  if (name === 'window') {
    const action = typeof args.action === 'string' ? args.action : 'list';
    if (action === 'open') {
      const target = args.target ?? args.window;
      if (typeof target !== 'string' || !target.trim()) throw new Error('window open requires target: an app name, file path or URL.');
      if (process.platform === 'win32' && !/^https?:\/\//i.test(target.trim())) {
        const text = target.trim();
        const at = text.search(/\s(?:"?[A-Za-z]:\\)/);
        if (at > 0) {
          let document = text.slice(at).trim();
          if (document.startsWith('"') && document.endsWith('"')) document = document.slice(1, -1);
          let appName = text.slice(0, at).trim();
          if (appName.startsWith('"') && appName.endsWith('"')) appName = appName.slice(1, -1);
          try {
            if (!existsSync(text) && existsSync(document) && statSync(document).isFile()) {
              return { name: 'computer_open', args: { target: appName, url: document } };
            }
          } catch {}
        }
      }
      return { name: 'computer_open', args: { target } };
    }
    if (!['list', 'raise', 'minimize', 'restore', 'maximize'].includes(action)) throw new Error('Unknown window action: ' + action);
    return {
      name: 'computer_window',
      args: { action: action === 'raise' ? 'switch' : action, ...(args.window !== undefined ? { window: args.window } : {}) },
    };
  }
  const action = typeof args.action === 'string' ? args.action : '';
  const internal = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : '';
  if (!internal) throw new Error('Unknown computer action. Use one of: ' + Object.keys(ACTIONS).join(', ') + '.');
  const out: Args = {};
  if (['click', 'double_click', 'right_click', 'move', 'scroll'].includes(action)) {
    if (args.x !== undefined || args.y !== undefined || action !== 'scroll') {
      out.x = number(args.x);
      out.y = number(args.y);
    }
  }
  if (action === 'drag') {
    let path: [number, number][];
    if (args.path !== undefined) {
      if (!Array.isArray(args.path) || args.path.length < 2 || args.path.length > 100) throw new Error('path must contain 2 to 100 [x, y] points.');
      path = args.path.map(pair);
    } else {
      path = [pair([args.x1, args.y1]), pair([args.x2, args.y2])];
    }
    out.x1 = path[0][0];
    out.y1 = path[0][1];
    out.x2 = path[path.length - 1][0];
    out.y2 = path[path.length - 1][1];
    if (path.length > 2) out.path = path;
  }
  if (action === 'type') {
    if (typeof args.text !== 'string' || !args.text.length) throw new Error('type requires text.');
    out.text = args.text;
    if (args.x !== undefined || args.y !== undefined) {
      out.x = number(args.x);
      out.y = number(args.y);
    }
    if (args.replace === true) out.clear = true;
  }
  if (action === 'key') {
    const keys = typeof args.keys === 'string' ? args.keys : typeof args.key === 'string' ? args.key : typeof args.text === 'string' ? args.text : '';
    if (!keys.trim()) throw new Error('key requires keys, for example "enter" or "ctrl+a".');
    out.keys = keys;
  }
  if (action === 'scroll') {
    if (args.dy !== undefined) out.dy = number(args.dy);
    if (args.dx !== undefined) out.dx = number(args.dx);
  }
  if (action === 'wait') {
    const seconds = args.seconds === undefined ? 1 : number(args.seconds);
    out.seconds = Math.min(30, Math.max(0.1, seconds));
  }
  if (action === 'screenshot' && args.display !== undefined) out.display = number(args.display);
  return { name: internal, args: out };
}

interface ZoomMapping {
  left: number;
  top: number;
  width: number;
  height: number;
  imageWidth: number;
  imageHeight: number;
  displayId?: number;
}
let lastZoom: ZoomMapping | null = null;
let lastMainImage: string | null = null;

function decodePair(value: unknown): [number, number] {
  return pair(value);
}

async function mapZoomArguments(args: Args): Promise<Args> {
  if (args.use_zoom !== true) return args;
  const z = lastZoom;
  if (!z) throw new Error('No zoom image is available. Use zoom first or use coordinates from the main screenshot.');
  const g = await computerGeometry();
  if (z.displayId !== g.displayId) throw new Error('The display changed since the zoom image. Take a new screenshot.');
  const map = (value: unknown): [number, number] => {
    const [x, y] = decodePair(value);
    if (x < 0 || y < 0 || x > z.imageWidth || y > z.imageHeight) throw new Error('Coordinates are outside the zoom image.');
    return [
      Math.min(g.imgW - 1, Math.round(z.left + x * z.width / z.imageWidth)),
      Math.min(g.imgH - 1, Math.round(z.top + y * z.height / z.imageHeight)),
    ];
  };
  const out = { ...args };
  if (args.x !== undefined || args.y !== undefined) [out.x, out.y] = map([args.x, args.y]);
  if (Array.isArray(args.path)) out.path = args.path.map(map);
  else if (args.action === 'drag') {
    [out.x1, out.y1] = map([args.x1, args.y1]);
    [out.x2, out.y2] = map([args.x2, args.y2]);
  }
  return out;
}

export function modernComputerMessage(text: string): string {
  return text.replace(/\bcomputer_(screenshot|double_click|right_click|click_element|click|move|drag|scroll|type|key|open|wait|actions|mouse_path|cursor_position|read_screen|set_text|batch|window|clipboard)\b/g,
    (_, action: string) => {
      if (action === 'read_screen' || action === 'click_element' || action === 'set_text') return 'read_ui';
      if (action === 'window' || action === 'open') return 'window';
      if (action === 'actions' || action === 'batch' || action === 'cursor_position' || action === 'clipboard' || action === 'mouse_path') return 'computer';
      return 'computer (' + action + ')';
    }).replace(/computer_\*/g, 'computer');
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function summarize(name: string, translated: { name: string; args: Args }, result: ToolOutput, keyboardWindow: string): string {
  const raw = result.output.split('\nNext:')[0];
  if (!result.ok) {
    return 'Failed: ' + oneLine(modernComputerMessage(raw.replace(/\s*Next:[\s\S]*$/, '')));
  }
  if (name === 'read_ui') {
    // Keep accessibility results readable, but preserve them as text for the model.
    return modernComputerMessage(result.output);
  }
  if (name === 'window') {
    if (translated.args.action === 'list') return modernComputerMessage(result.output);
    if (translated.name === 'computer_open') {
      return oneLine(result.output.split(/ Read that window with | No new window was detected/)[0]);
    }
    return oneLine(modernComputerMessage(result.output.split('. Click directly on the control')[0].split('. Observe the screen')[0])) + '.';
  }
  const action = translated.name.replace(/^computer_/, '');
  let line = raw.split('\n')[0];
  const received = raw.match(/Input went to (?:"([^"]*)"|(the Windows desktop))/);
  const under = raw.match(/Window under the (?:cursor|point): "([^"]*)"/);
  const start = raw.match(/Start window: "([^"]*)"/);
  const destination = raw.match(/Destination window: "([^"]*)"/);
  let window = received?.[1] || received?.[2] || under?.[1] || start?.[1] || keyboardWindow;
  if (window === 'none') window = '';

  if (['click', 'double_click', 'right_click'].includes(action)) {
    line = line.match(/^(.*? at \([^)]*\)\.)/)?.[1] ?? line;
  } else if (action === 'drag') {
    line = line.match(/^(Dragged from .*? to \([^)]*\)\.)/)?.[1] ?? line;
  } else {
    line = line.replace(/\s+Input:.*$/, '').split(' Input went to ')[0];
    if (action === 'move') line = line.split(' Input:')[0];
  }
  line = oneLine(line).replace(/\.$/, '');
  if (window) line += ' on window "' + window.replace(/"/g, "'") + '"';
  line += '.';
  if (action === 'drag') {
    if (destination?.[1] && destination[1] !== window) line += ' Ended on window "' + destination[1] + '".';
    if (raw.includes('No change was detected')) line += ' No screen change detected; check the screenshot.';
  }
  if (result.output.includes('truncated to')) line += ' Text was truncated to 4000 characters.';
  return modernComputerMessage(line);
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

export async function takeComputerScreenshot(context: ComputerToolContext, signal: AbortSignal, display?: unknown): Promise<ToolOutput> {
  const shot = await executeComputerTool('computer_screenshot', display === undefined ? {} : { display }, signal, context);
  if (!shot.ok) return { ...shot, output: modernComputerMessage(shot.output) };
  if (shot.modelImage) {
    lastMainImage = shot.modelImage.url;
    lastZoom = null;
  }
  const size = shot.modelImage;
  const monitor = shot.output.match(/^Screenshot of display (\d+), (\d+)x(\d+)/);
  const text = monitor
    ? 'Screenshot of display ' + monitor[1] + ', ' + monitor[2] + 'x' + monitor[3] + ' px.'
    : size ? 'Screenshot, ' + size.width + 'x' + size.height + ' px.' : 'Screenshot.';
  return {
    ...shot,
    output: text + (context.noVision ? ' This model cannot view images.' : ''),
  };
}


function short(value: string, max = 120): string {
  const v = oneLine(value);
  return v.length > max ? v.slice(0, max) + '...' : v;
}

function describeDialog(d: DesktopDialog): string {
  const labels = new Set(d.controls.filter((c) => c.role === 'Edit' || c.role === 'ComboBox').map((c) => c.name));
  const controls = d.controls
    .filter((c) => c.role !== 'Text' || !labels.has(c.name))
    .slice(0, 18)
    .map((c) => c.role + (c.name ? ' "' + short(c.name, 160) + '"' : '') +
      (c.role === 'Edit' || c.role === 'ComboBox' ? ' = "' + short(c.value, 200) + '"' : '') +
      ' @' + c.x + ',' + c.y + (c.focused ? ' (focused)' : '') + (!c.enabled ? ' (disabled)' : ''));
  return 'Dialog "' + short(d.title) + '" is open at [' + d.x + ',' + d.y + ',' + (d.x + d.w) + ',' + (d.y + d.h) + '].' +
    (controls.length ? ' Controls (main screenshot pixels): ' + controls.join('; ') + '.' : '');
}

function isObject(v: unknown): v is Args {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

async function foregroundDetails(): Promise<{ id: string; process: string; title: string } | null> {
  if (process.platform !== 'win32') return null;
  try {
    const fg = await foregroundWindow();
    const info = fg ? await desktopWindowInfo(fg.id) : null;
    return info ? { id: info.id, process: info.process, title: info.title } : null;
  } catch {
    return null;
  }
}

const BATCH_ACTIONS = ['click', 'double_click', 'right_click', 'move', 'drag', 'type', 'key', 'scroll', 'wait', 'screenshot'];

function isClipboardKey(key: string): boolean {
  return ['ctrl+c', 'ctrl+insert', 'cmd+c'].includes(key);
}

let batchCursors = false;

/** Executes the public desktop tools through the existing low-level input implementation. */
export async function executeUnifiedComputerTool(name: string, args: Args, signal: AbortSignal, context: ComputerToolContext): Promise<ToolOutput> {
  if (!isComputerUseActive()) return { ok: false, output: 'Computer use is off.' };
  if (signal.aborted) throw new Error('Aborted');
  if (!isObject(args)) return { ok: false, output: 'Tool arguments must be an object.' };
  if (name === 'computer' && args.action === 'batch') return runBatch(args, signal, context);
  if (name === 'computer' && args.actions !== undefined) {
    return { ok: false, output: 'Use action "batch" to send an actions array. No input was sent.' };
  }
  return runUnified(name, args, signal, context, false);
}



async function runBatch(args: Args, signal: AbortSignal, context: ComputerToolContext): Promise<ToolOutput> {
  let list: unknown = args.actions;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { return { ok: false, output: 'actions must be an array of computer actions. No input was sent.' }; }
  }
  if (!Array.isArray(list) || !list.length || list.length > 40) {
    return { ok: false, output: 'batch requires actions: an array of 1 to 40 computer actions. No input was sent.' };
  }
  const steps: Args[] = [];
  try {
    for (let i = 0; i < list.length; i++) {
      const raw = list[i];
      if (!isObject(raw) || typeof raw.action !== 'string' || !BATCH_ACTIONS.includes(raw.action)) {
        throw new Error('Step ' + (i + 1) + ' is not a supported batch action. Use ' + BATCH_ACTIONS.join(', ') + '.');
      }
      const step = await mapZoomArguments(raw);
      delete step.use_zoom;
      translateComputerCall('computer', step);
      steps.push(step);
    }
  } catch (error) {
    return { ok: false, output: (error instanceof Error ? error.message : String(error)) + '. No input was sent.' };
  }

  if (!lastMainImage) await takeComputerScreenshot(context, signal);
  const before = lastMainImage;
  let dialogId = (await activeDesktopDialog())?.id ?? '';
  let expected = await foregroundDetails();
  const lines: string[] = [];
  let ok = true;
  let sent = 0;
  let typed = false;
  let lastKey = '';
  beginDeferredCursorRestore();
  batchCursors = true;
  try {
    for (let i = 0; i < steps.length; i++) {
      if (signal.aborted) throw new Error('Aborted');
      if (!isComputerUseActive()) {
        ok = false;
        lines.push('Stopped: computer use is off. Remaining actions were not sent.');
        break;
      }
      const step = steps[i];
      const action = String(step.action);
      if (action === 'screenshot') continue;

      // Check immediately before keyboard input so a late focus change cannot receive the text.
      if (sent > 0 && (action === 'type' || action === 'key') && process.platform === 'win32') {
        const d = await activeDesktopDialog();
        const fg = await foregroundDetails();
        if ((d?.id ?? '') !== dialogId ||
            (expected && fg && expected.process.toLowerCase() !== fg.process.toLowerCase())) {
          ok = false;
          lines.push('Stopped before step ' + (i + 1) + ': the active window or dialog changed. ' +
            (steps.length - i) + ' remaining action(s) were not sent.');
          break;
        }
      }

      const result = await runUnified('computer', step, signal, context, true);
      sent++;
      lines.push((i + 1) + '. ' + result.output);
      if (action === 'type') typed = true;
      lastKey = action === 'key' ? String(step.keys ?? step.key ?? step.text ?? '').toLowerCase().trim() : '';
      if (!result.ok) {
        ok = false;
        if (i + 1 < steps.length) lines.push('Stopped after a failed step; ' + (steps.length - i - 1) + ' remaining action(s) were not sent.');
        break;
      }
      await delay(100, signal);
      if (process.platform === 'win32' && i + 1 < steps.length) {
        const d = await activeDesktopDialog();
        const fg = await foregroundDetails();
        if ((d?.id ?? '') !== dialogId) {
          ok = false;
          lines.push('Stopped before step ' + (i + 2) + ': ' +
            (d ? 'the dialog "' + d.title + '" opened' : 'the previous dialog closed') + '. ' +
            (steps.length - i - 1) + ' remaining action(s) were not sent. Check the screenshot before continuing.');
          break;
        }
        dialogId = d?.id ?? '';
        if (expected && fg && expected.process.toLowerCase() !== fg.process.toLowerCase() &&
            (action === 'type' || action === 'key')) {
          ok = false;
          lines.push('Stopped before step ' + (i + 2) + ': keyboard input moved focus to "' + (fg.title || fg.process) +
            '". ' + (steps.length - i - 1) + ' remaining action(s) were not sent.');
          break;
        }
        // After a click, keyboard input must go to a window of the application that received the click.
        if (['click', 'double_click'].includes(action) && fg) {
          const received = /on window "(.*)"\.$/.exec(result.output)?.[1];
          const next = steps.slice(i + 1).find((s) => s.action !== 'wait' && s.action !== 'screenshot');
          if (received && next && (next.action === 'type' || next.action === 'key') &&
              !(next.action === 'type' && next.x !== undefined)) {
            const target = await foregroundDetails();
            if (target && target.title !== received && target.title.replace(/"/g, "'") !== received) {
              const windows = await listDesktopWindows();
              const clicked = windows.find((w) => w.title.replace(/"/g, "'") === received);
              if (clicked && clicked.process.toLowerCase() !== target.process.toLowerCase()) {
                ok = false;
                lines.push('Stopped before typing or pressing keys: the click went to "' + received +
                  '", but keyboard focus is on "' + (target.title || target.process) + '". Remaining actions were not sent.');
                break;
              }
            }
          }
        }
        expected = fg ?? expected;
      }
    }
    if (!isComputerUseActive()) return { ok: false, output: lines.join('\n') || 'Computer use is off.' };
    if (signal.aborted) throw new Error('Aborted');
    if (sent) await delay(250, signal);
    let shot = await takeComputerScreenshot(context, signal);
    const meaningful = steps.some((s) => !['screenshot', 'move', 'wait'].includes(String(s.action)));
    if (ok && sent && meaningful && before && shot.ok && shot.modelImage) {
      const mode = typed ? 'text' : 'pointer';
      const typedText = steps.slice(0, sent).filter((s) => s.action === 'type').map((s) => String(s.text ?? '')).join('');
      let changed = screenImagesChanged(before, shot.modelImage.url, mode, typedText);
      if (changed === false) {
        await delay(300, signal);
        const again = await takeComputerScreenshot(context, signal);
        if (again.ok && again.modelImage) {
          shot = again;
          changed = screenImagesChanged(before, again.modelImage.url, mode, typedText);
        }
      }
      if (changed === false && !isClipboardKey(lastKey)) {
        ok = false;
        lines.push('No visible change after the batch (input was sent). Check this screenshot before repeating anything.');
      }
    }
    if (shot.ok) {
      lines.push(shot.output);
      const d = await activeDesktopDialog();
      if (d) lines.push(describeDialog(d));
    } else {
      lines.push('Screenshot unavailable; the result could not be verified: ' + oneLine(shot.output));
      ok = false;
    }
    return { ok, output: lines.join('\n'), thumb: shot.thumb, modelImage: shot.modelImage };
  } finally {
    batchCursors = false;
    await finishDeferredCursorRestore();
  }
}

async function runUnified(name: string, args: Args, signal: AbortSignal, context: ComputerToolContext, deferred: boolean): Promise<ToolOutput> {
  if (!isComputerUseActive()) return { ok: false, output: 'Computer use is off.' };
  if (signal.aborted) throw new Error('Aborted');
  if (name === 'computer' && args.action === 'zoom') {
    try {
      if (!Array.isArray(args.region) || args.region.length !== 4) throw new Error('zoom requires region [x1, y1, x2, y2] in pixels of the main screenshot.');
      const g = await computerGeometry();
      const region = args.region.map(number) as [number, number, number, number];
      // A zoom taken from another zoom uses main-screenshot coordinates as well; require them directly.
      const shot = await captureZoomForModel(g, region);
      const [left, top, right, bottom] = shot.region;
      lastZoom = { left, top, width: right - left, height: bottom - top, imageWidth: shot.width, imageHeight: shot.height, displayId: g.displayId };
      const text = 'Zoom of main screenshot region [' + shot.region.map((n) => Math.round(n * 10) / 10).join(', ') + '], returned image ' +
        shot.width + 'x' + shot.height + ' px. main_x = ' + (Math.round(left * 10) / 10) + ' + zoom_x * ' +
        (Math.round((right - left) / shot.width * 10000) / 10000) + '; main_y = ' + (Math.round(top * 10) / 10) + ' + zoom_y * ' +
        (Math.round((bottom - top) / shot.height * 10000) / 10000) +
        '. Use main screenshot coordinates, or send these zoom coordinates with use_zoom: true.';
      return { ok: true, output: text, thumb: shot.thumb, ...(context.noVision ? {} : { modelImage: { url: shot.dataUrl, width: shot.width, height: shot.height } }) };
    } catch (error) {
      return { ok: false, output: error instanceof Error ? error.message : String(error) };
    }
  }
  let translated: { name: string; args: Args };
  try {
    translated = translateComputerCall(name, name === 'computer' && args.action !== 'screenshot' ? await mapZoomArguments(args) : args);
  } catch (error) {
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }

  if (translated.name === 'computer_screenshot') return takeComputerScreenshot(context, signal, translated.args.display);

  let keyboardWindow = '';
  if (process.platform === 'win32' && (translated.name === 'computer_type' || translated.name === 'computer_key')) {
    try {
      const fg = await foregroundWindow();
      const info = fg ? await desktopWindowInfo(fg.id) : null;
      if (info) keyboardWindow = info.title || info.process;
    } catch {}
  }

  if (translated.name === 'computer_scroll' && translated.args.x === undefined) {
    const g = await computerGeometry();
    translated.args.x = Math.floor(g.imgW / 2);
    translated.args.y = Math.floor(g.imgH / 2);
  }

  const snapshot = latestSnapshotId();
  if (snapshot && ['computer_click', 'computer_double_click', 'computer_right_click', 'computer_move', 'computer_drag', 'computer_scroll'].includes(translated.name)) {
    translated.args.snapshot_id = snapshot;
  }

  const pointer = ['computer_click', 'computer_double_click', 'computer_right_click', 'computer_drag'].includes(translated.name);
  const typing = translated.name === 'computer_type';
  const checkChange = !deferred && (pointer || typing);
  if (checkChange && !lastMainImage) await takeComputerScreenshot(context, signal);
  const before = checkChange ? lastMainImage : null;
  const dialogBefore = !deferred ? await activeDesktopDialog() : null;

  if (process.platform === 'win32' && (pointer || typing)) {
    const points: [unknown, unknown][] = translated.name === 'computer_drag'
      ? [[translated.args.x1, translated.args.y1], [translated.args.x2, translated.args.y2]]
      : [[translated.args.x, translated.args.y]];
    for (const [x, y] of points) {
      if (typeof x === 'number' && typeof y === 'number' && await dialogBlocksPoint(x, y)) {
        const d = await activeDesktopDialog();
        const message = 'Failed: (' + x + ', ' + y + ') is outside the active dialog, on its disabled parent window. No input was sent.' +
          (d ? ' ' + describeDialog(d) : '');
        if (deferred) return { ok: false, output: message };
        const shot = await takeComputerScreenshot(context, signal);
        return { ok: false, output: message + ' ' + shot.output, thumb: shot.thumb, modelImage: shot.modelImage };
      }
    }
  }

  if (!deferred) beginDeferredCursorRestore();
  try {
    let result: ToolOutput;
    if (translated.name === 'computer_read_screen') result = await executeUiaTool(translated.name, translated.args, signal);
    else result = await executeComputerTool(translated.name, translated.args, signal, context);
    if (signal.aborted) throw new Error('Aborted');

    let output = summarize(name, translated, result, keyboardWindow);
    if (!isComputerUseActive()) return { ok: result.ok, output };
    if (deferred) return { ok: result.ok && !(typing && output.includes('Text was truncated')), output };

    const textOnly = translated.name === 'computer_read_screen' || (translated.name === 'computer_window' && translated.args.action === 'list');
    if (!textOnly) await delay(translated.name === 'computer_open' ? 700 : 300, signal);
    if (signal.aborted) throw new Error('Aborted');
    if (!isComputerUseActive()) return { ok: result.ok, output };
    let shot = await takeComputerScreenshot(context, signal);
    let dialogAfter = await activeDesktopDialog();
    const dialogChanged = (dialogBefore?.id ?? '') !== (dialogAfter?.id ?? '') ||
      JSON.stringify(dialogBefore?.controls.map((c) => [c.role, c.name, c.value]) ?? null) !==
      JSON.stringify(dialogAfter?.controls.map((c) => [c.role, c.name, c.value]) ?? null);
    const mode = typing ? 'text' : 'pointer';
    const typedText = typing ? String(translated.args.text ?? '') : '';
    let unchanged = Boolean(before && result.ok && shot.modelImage && !dialogChanged && screenImagesChanged(before, shot.modelImage.url, mode, typedText) === false);
    if (unchanged) {
      await delay(300, signal);
      if (signal.aborted) throw new Error('Aborted');
      if (!isComputerUseActive()) return { ok: false, output };
      const again = await takeComputerScreenshot(context, signal);
      if (again.ok && again.modelImage) {
        shot = again;
        dialogAfter = await activeDesktopDialog();
        const changedDialog = (dialogBefore?.id ?? '') !== (dialogAfter?.id ?? '') ||
          JSON.stringify(dialogBefore?.controls.map((c) => [c.role, c.name, c.value]) ?? null) !==
          JSON.stringify(dialogAfter?.controls.map((c) => [c.role, c.name, c.value]) ?? null);
        unchanged = !changedDialog && screenImagesChanged(before!, again.modelImage.url, mode, typedText) === false;
      }
    }
    if (signal.aborted) throw new Error('Aborted');
    if (!shot.ok) {
      output += ' Screenshot unavailable; the result could not be verified: ' + oneLine(shot.output);
      if (dialogAfter) output += '\n' + describeDialog(dialogAfter);
      return { ok: result.ok, output };
    }
    if (unchanged) {
      output = 'No visible change after the action (input was sent). ' +
        output.replace(' No screen change detected; check the screenshot.', '') +
        ' Check this screenshot before deciding whether to repeat or try another method.';
    }
    if (dialogAfter) output += '\n' + describeDialog(dialogAfter);
    return {
      ok: result.ok && !unchanged,
      output: output + (textOnly ? String.fromCharCode(10) : ' ') + shot.output,
      thumb: shot.thumb,
      modelImage: shot.modelImage,
    };
  } finally {
    if (!deferred && !batchCursors) await finishDeferredCursorRestore();
  }
}
