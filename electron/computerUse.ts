import { withoutVirtualCursor, destroyVirtualCursor } from './virtualCursor';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { desktopCapturer, nativeImage, screen } from 'electron';
import { clamp, isString, toNumber } from 'lodash-es';

export interface ComputerUseResult {
  ok: boolean;
  error?: string;
  active?: boolean;
  image?: string;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
}

let helper: ChildProcessWithoutNullStreams | null = null;
let active = false;
let buffer = '';
let stderrText = '';
const pendingLines: string[] = [];
let waiter: ((line: string) => void) | null = null;

function helperName(): string {
  if (process.platform === 'darwin') return 'mac-input.js';
  if (process.platform === 'linux') return 'linux-input.py';
  return 'win-input.ps1';
}

function scriptFile(): string {
  const name = helperName();
  const candidates = [
    path.join(process.cwd(), 'electron', name),
    path.join(process.resourcesPath, name),
  ];
  return candidates.find((file) => existsSync(file)) ?? candidates[0];
}

/** Command and arguments that run the platform's input helper. */
function helperCommand(file: string): { exe: string; args: string[] } {
  if (process.platform === 'darwin') return { exe: '/usr/bin/osascript', args: ['-l', 'JavaScript', file] };
  if (process.platform === 'linux') return { exe: 'python3', args: ['-u', file] };
  return {
    exe: 'powershell.exe',
    args: ['-NoProfile', '-NoLogo', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
  };
}

let selectedDisplayId: number | null = null;

export function currentDisplay(): Electron.Display {
  const displays = screen.getAllDisplays();
  return displays.find((d) => d.id === selectedDisplayId) ?? screen.getPrimaryDisplay();
}

export function orderedDisplays(): Electron.Display[] {
  const primary = screen.getPrimaryDisplay();
  return [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)];
}

function screenBounds(): { x: number; y: number; width: number; height: number } {
  return currentDisplay().bounds;
}

export function computerUseStatus(): ComputerUseResult {
  const bounds = screenBounds();
  return {
    ok: true,
    active,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
  };
}

export function isComputerUseActive(): boolean {
  return active;
}

/** True while the user has Computer use switched on in this session (until they switch it off or quit). */
let sessionWanted = false;

export function setComputerUseSessionWanted(wanted: boolean): void {
  sessionWanted = wanted;
}

export const COMPUTER_USE_OFF =
  'Computer use is off. Ask the user to turn on the Computer use switch in the sidebar footer of the Autonomous window (it is not in Settings), then try again.';

let restarting: Promise<boolean> | null = null;

/**
 * Computer use must not disappear silently in the middle of a task. If the user left it on but the
 * input helper died, start it again. Only an explicit switch-off (or quitting) leaves it off.
 */
export async function ensureComputerUseRunning(): Promise<boolean> {
  if (active && helper) return true;
  if (!sessionWanted || !computerUseSupported()) return false;
  if (!restarting) {
    restarting = startComputerUse()
      .then((result) => Boolean(result.ok) && active)
      .catch(() => false)
      .finally(() => {
        restarting = null;
      });
  }
  return restarting;
}

function stopped(): ComputerUseResult {
  return { ok: false, error: 'Computer use is stopped', active: false };
}

function pushLine(line: string): void {
  if (!line) return;
  if (waiter) {
    const resolve = waiter;
    waiter = null;
    resolve(line);
    return;
  }
  pendingLines.push(line);
}

function takeLine(timeoutMs = 8000): Promise<string> {
  const queued = pendingLines.shift();
  if (queued) return Promise.resolve(queued);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      waiter = null;
      reject(new Error(stderrText.trim() || 'Computer use helper timed out'));
    }, timeoutMs);
    waiter = (line) => {
      clearTimeout(timeout);
      resolve(line);
    };
  });
}

function onStdout(chunk: Buffer): void {
  buffer += chunk.toString('utf8');
  let newline = buffer.indexOf('\n');
  while (newline >= 0) {
    const line = buffer.slice(0, newline).replace(/\r$/, '').trim();
    buffer = buffer.slice(newline + 1);
    pushLine(line);
    newline = buffer.indexOf('\n');
  }
}

// The helper answers one line at a time, so commands run strictly one after another.
let commandChain: Promise<unknown> = Promise.resolve();

async function sendCommand(line: string, timeoutMs: number): Promise<string> {
  if (!helper || !active) throw new Error('Computer use is stopped');
  const child = helper!;
  pendingLines.length = 0; // drop any late reply from an earlier timed-out command
  child.stdin.write(line + '\n');
  let reply: string;
  try {
    reply = await takeLine(timeoutMs);
  } catch (error) {
    // A late reply would be paired with the next command. Restart the helper instead.
    if (helper === child) {
      helper = null;
      active = false;
      try {
        child.stdin.write('RELEASE\nQUIT\n');
        child.kill();
      } catch {}
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message + '. The input helper will restart on the next action; check the screen before repeating the action.');
  }
  if (reply.startsWith('ERR')) throw new Error('The input helper could not run that action (' + (reply.slice(4).trim() || 'error') + ')');
  return reply;
}

type RealInputListener = (kind: 'input' | 'restore') => () => void;
let realInputListener: RealInputListener | null = null;
let inputModeListener: ((mode: InputMode) => void) | null = null;
const REAL_INPUT_COMMANDS = new Set(['MOVE', 'CLICK', 'TYPE', 'PATH', 'DRAG', 'SCROLL', 'KEY']);

export function setRealInputListener(listener: RealInputListener | null): void {
  realInputListener = listener;
}

export function setInputModeListener(listener: ((mode: InputMode) => void) | null): void {
  inputModeListener = listener;
}

/** Shows the pill for a real-input action, or an Auto-mode fallback to one. */
export function beginRealInput(kind: 'input' | 'restore' = 'input'): () => void {
  if (!active || !realInputListener) return () => undefined;
  try {
    return realInputListener(kind);
  } catch {
    return () => undefined;
  }
}

function command(line: string, timeoutMs = 8000): Promise<string> {
  const name = line.split(' ', 1)[0];
  const end = REAL_INPUT_COMMANDS.has(name)
    ? beginRealInput('input')
    : name === 'SETPOS'
      ? beginRealInput('restore')
      : () => undefined;
  const run = commandChain.then(() => sendCommand(line, timeoutMs)).finally(end);
  commandChain = run.catch(() => undefined);
  return run;
}

export const COMPUTER_USE_UNSUPPORTED = 'Computer use is not supported on this system.';

export function computerUseSupported(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux';
}

export async function startComputerUse(): Promise<ComputerUseResult> {
  if (!computerUseSupported()) return { ok: false, active: false, error: COMPUTER_USE_UNSUPPORTED };
  if (active && helper) {
    return computerUseStatus();
  }
  stderrText = '';
  buffer = '';
  // An exited helper leaves its last error here; a new helper must start with a clean queue.
  pendingLines.length = 0;
  const file = scriptFile();
  if (!existsSync(file)) return { ok: false, error: 'Input helper is missing' };

  const launch = helperCommand(file);
  const child = spawn(launch.exe, launch.args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: process.platform === 'linux' ? { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' } :
      process.platform === 'win32' && process.versions.electron ? { ...process.env, EA_OWNER_PID: String(process.pid) } : process.env,
  });
  helper = child;
  child.on('error', (error: Error) => {
    stderrText = `${stderrText}${error.message}`.slice(-500);
    if (helper !== child) return;
    helper = null;
    active = false;
    pushLine(`ERR ${error.message}`);
  });
  child.stdin.on('error', () => {
    // The helper closed its input; the exit handler reports the failure.
  });
  child.stdout.on('data', (chunk: Buffer) => {
    if (helper === child) onStdout(chunk);
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderrText = `${stderrText}${chunk.toString('utf8')}`.slice(-500);
  });
  child.on('exit', () => {
    if (helper !== child) return;
    helper = null;
    active = false;
    const detail = stderrText.trim().replace(/\s+/g, ' ');
    pushLine('ERR The input helper exited unexpectedly' + (detail ? ': ' + detail : '') +
      '. It will restart on the next action; check the screen before repeating this action.');
  });

  try {
    const ready = await takeLine();
    if (ready !== 'READY') throw new Error(ready);
    active = true;
    const pong = await command('PING');
    if (pong !== 'PONG') throw new Error(pong);
    return computerUseStatus();
  } catch (error) {
    stopComputerUse();
    const message = error instanceof Error ? error.message : 'Computer use failed to start';
    return { ok: false, error: stderrText.trim() || message };
  }
}

export function stopComputerUse(): ComputerUseResult {
  active = false;
  destroyVirtualCursor();
  const child = helper;
  helper = null;
  waiter = null;
  buffer = '';
  pendingLines.length = 0;
  if (child && !child.killed) {
    try {
      // Release any held mouse button or modifier before the helper exits.
      child.stdin.write('RELEASE\n');
      child.stdin.write('QUIT\n');
    } catch {
      // The helper is already closing.
    }
    child.kill();
  }
  return { ok: true, active: false };
}

function pointInScreen(rawX: unknown, rawY: unknown): { x: number; y: number } | ComputerUseResult {
  const x = toNumber(rawX);
  const y = toNumber(rawY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { ok: false, error: 'X and Y need to be numbers', active };
  }
  const bounds = screenBounds();
  const dip = {
    x: clamp(Math.round(x), bounds.x, bounds.x + bounds.width - 1),
    y: clamp(Math.round(y), bounds.y, bounds.y + bounds.height - 1),
  };
  const physical = screen.dipToScreenPoint(dip);
  return { x: Math.round(physical.x), y: Math.round(physical.y) };
}

export async function moveMouse(rawX: unknown, rawY: unknown): Promise<ComputerUseResult> {
  if (!active) return stopped();
  const point = pointInScreen(rawX, rawY);
  if ('ok' in point) return point;
  await command(`MOVE ${point.x} ${point.y}`);
  return { ok: true, active: true, x: point.x, y: point.y };
}

export async function clickMouse(rawX: unknown, rawY: unknown, button: unknown): Promise<ComputerUseResult> {
  if (!active) return stopped();
  const name = button === 'right' ? 'right' : button === 'left' ? 'left' : '';
  if (!name) return { ok: false, error: 'Choose left or right click', active: true };
  const point = pointInScreen(rawX, rawY);
  if ('ok' in point) return point;
  await command(`CLICK ${point.x} ${point.y} ${name}`);
  return { ok: true, active: true, x: point.x, y: point.y };
}

export async function typeText(raw: unknown): Promise<ComputerUseResult> {
  if (!active) return stopped();
  if (!isString(raw)) return { ok: false, error: 'Text is required', active: true };
  const text = raw.slice(0, 2000);
  if (text.length === 0) return { ok: false, error: 'Nothing to type', active: true };
  const encoded = Buffer.from(text, 'utf8').toString('base64');
  await command(`TYPE ${encoded}`);
  return { ok: true, active: true };
}

export async function captureScreen(): Promise<ComputerUseResult> {
  if (!active) return stopped();
  const bounds = screenBounds();
  const scale = Math.min(1, 1600 / bounds.width);
  const sources = await withoutVirtualCursor(() => desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.max(1, Math.round(bounds.width * scale)),
      height: Math.max(1, Math.round(bounds.height * scale)),
    },
  }));
  const source = sources[0];
  if (!source) return { ok: false, error: 'No screen was found', active: true };
  const image = source.thumbnail;
  if (image.isEmpty()) return { ok: false, error: 'The screenshot was empty', active: true };
  return {
    ok: true,
    active: true,
    image: `data:image/png;base64,${image.toPNG().toString('base64')}`,
    width: image.getSize().width,
    height: image.getSize().height,
  };
}

// ---------------------------------------------------------------------------
// Model-facing computer use: screenshot + actions in screenshot coordinates.
// ---------------------------------------------------------------------------

/** Longest edge of the screenshot sent to the model; keeps image cost and latency low. */
const MAX_SHOT_EDGE = 1280;
const THUMB_WIDTH = 360;

export interface ShotGeometry {
  /** Physical pixels of the primary display (what the input helper uses). */
  physW: number;
  physH: number;
  /** Top-left of the primary display in the helper's global coordinates (non-zero only with several monitors). */
  originX: number;
  originY: number;
  /** Size of the image the model sees. */
  imgW: number;
  imgH: number;
  displayId?: number;
}

export interface ComputerShot {
  /** JPEG data URL for the model. */
  dataUrl: string;
  /** Small JPEG data URL for the UI. */
  thumb: string;
  width: number;
  height: number;
}

type ActionListener = (kind: string, detail?: string) => void;
let actionListener: ActionListener | null = null;

/** The main process uses this to show the current action in the overlay window. */
export function setComputerActionListener(listener: ActionListener | null): void {
  actionListener = listener;
}

export function announceComputerAction(kind: string, detail?: string): void {
  markModelDesktopAction();
  try {
    actionListener?.(kind, detail);
  } catch {
    // the overlay is cosmetic
  }
}

let modelActionUntil = 0;

/** Marks that the model is driving the desktop, so a close request is treated as model-driven. */
export function markModelDesktopAction(ms = 2500): void {
  modelActionUntil = Math.max(modelActionUntil, Date.now() + ms);
}

export function isModelDesktopActionActive(): boolean {
  return Date.now() < modelActionUntil;
}

/** Combos that close the focused window. The model must not send these to Autonomous. */
export function isWindowCloseCombo(combo: string): boolean {
  const parts = combo
    .trim()
    .toLowerCase()
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);
  const key = parts[parts.length - 1] ?? '';
  const mods = new Set(parts.slice(0, -1));
  if ((mods.has('alt') || mods.has('option')) && key === 'f4') return true;
  if ((mods.has('ctrl') || mods.has('control') || mods.has('cmd') || mods.has('meta')) && (key === 'w' || key === 'f4')) return true;
  if ((mods.has('alt') || mods.has('option')) && key === 'space') return true;
  // macOS: Cmd+Q quits the app.
  if (process.platform === 'darwin' && (mods.has('cmd') || mods.has('command') || mods.has('meta')) && key === 'q') return true;
  return false;
}

/**
 * Sizes of the primary display in physical pixels and of the screenshot the model sees.
 * The helper is DPI aware, so its coordinates are physical pixels; the screenshot is
 * downscaled and clicks are mapped back with the same ratio (see toPhysical).
 */
let geometryCache: { at: number; value: ShotGeometry } | null = null;

export async function computerGeometry(): Promise<ShotGeometry> {
  if (geometryCache && Date.now() - geometryCache.at < 5000) return geometryCache.value;
  const value = await readGeometry();
  geometryCache = { at: Date.now(), value };
  return value;
}

export function displayPhysicalBounds(display: Electron.Display): { x: number; y: number; width: number; height: number } {
  if (process.platform === 'darwin') return { ...display.bounds };
  let x = Math.round(display.bounds.x * display.scaleFactor);
  let y = Math.round(display.bounds.y * display.scaleFactor);
  try {
    const origin = screen.dipToScreenPoint({ x: display.bounds.x, y: display.bounds.y });
    x = Math.round(origin.x);
    y = Math.round(origin.y);
  } catch {}
  return {
    x, y,
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor),
  };
}

export function selectDisplay(index: number): void {
  const displays = orderedDisplays();
  const d = displays[index - 1];
  if (!d) throw new Error('Display ' + index + ' does not exist. Available displays: 1 to ' + displays.length + '.');
  selectedDisplayId = d.id;
  geometryCache = null;
}

/** Switch coordinates to the display containing most of a window. Returns true if the display changed. */
export function selectDisplayForPoint(x: number, y: number): boolean {
  const displays = orderedDisplays();
  let found: Electron.Display | undefined;
  for (const d of displays) {
    const b = displayPhysicalBounds(d);
    if (x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height) { found = d; break; }
  }
  if (!found || found.id === currentDisplay().id) return false;
  selectedDisplayId = found.id;
  geometryCache = null;
  lastActionMark = null;
  return true;
}

export function displayListText(): string {
  return orderedDisplays().map((d, i) => {
    const b = displayPhysicalBounds(d);
    const ratio = Math.min(1, MAX_SHOT_EDGE / Math.max(b.width, b.height));
    const imgW = Math.max(1, Math.round(b.width * ratio));
    const imgH = Math.max(1, Math.round(b.height * ratio));
    return (i + 1) + (i === 0 ? ' (primary)' : '') + ': screen ' + b.width + 'x' + b.height +
      ' physical pixels at ' + b.x + ',' + b.y + ', image ' + imgW + 'x' + imgH + (d.id === currentDisplay().id ? ', current' : '');
  }).join('; ');
}

/** Explain how image pixels map to physical screen pixels. */
export function coordinateMappingText(geometry: ShotGeometry): string {
  const sx = geometry.physW / geometry.imgW;
  const sy = geometry.physH / geometry.imgH;
  const factor = (n: number) => String(Math.round(n * 1000) / 1000);
  const head = 'Image ' + geometry.imgW + 'x' + geometry.imgH;
  const screenSize = geometry.physW + 'x' + geometry.physH;
  let text: string;
  if (geometry.imgW === geometry.physW && geometry.imgH === geometry.physH) {
    text = head + ' is the same size as the ' + screenSize + ' screen (factor 1). ';
  } else if (Math.abs(sx - sy) < 0.001) {
    const kind = sx > 1 ? 'a downscale' : 'a resized copy';
    text = head + ' is ' + kind + ' of the ' + screenSize + ' screen (factor ' + factor(sx) + '). ';
  } else {
    text = head + ' is a resized copy of the ' + screenSize + ' screen (horizontal factor ' + factor(sx) +
      ', vertical factor ' + factor(sy) + '). ';
  }
  return text + 'Give coordinates in IMAGE pixels; the tool converts. Do not multiply or convert the coordinates yourself.' +
    (orderedDisplays().length > 1 ? ' Displays: ' + displayListText() + '.' : '');
}

async function readGeometry(): Promise<ShotGeometry> {
  // The selected display (initially primary). Capture, accessibility and input all use this geometry.
  const display = currentDisplay();
  const b = displayPhysicalBounds(display);
  let physW = b.width;
  let physH = b.height;
  if (process.platform === 'win32' && display.id === screen.getPrimaryDisplay().id && helper && active) {
    try {
      const [w, h] = (await command('SCREEN')).split(' ').map(Number);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) { physW = w; physH = h; }
    } catch {}
  }
  const ratio = Math.min(1, MAX_SHOT_EDGE / Math.max(physW, physH));
  return {
    physW,
    physH,
    originX: b.x,
    originY: b.y,
    imgW: Math.max(1, Math.round(physW * ratio)),
    imgH: Math.max(1, Math.round(physH * ratio)),
    displayId: display.id,
  };
}

/** Maps a point in screenshot pixels to physical screen pixels. */
export function toPhysical(geometry: ShotGeometry, x: number, y: number): { x: number; y: number } {
  return {
    x: geometry.originX + Math.min(geometry.physW - 1, Math.max(0, Math.round((x * geometry.physW) / geometry.imgW))),
    y: geometry.originY + Math.min(geometry.physH - 1, Math.max(0, Math.round((y * geometry.physH) / geometry.imgH))),
  };
}

/** Last pointer action in model-image pixels, drawn as a small ring on the next image so the model can check where it landed. */
let lastActionMark: { x: number; y: number; kind: 'click' | 'drag'; x2?: number; y2?: number } | null = null;

export function markLastAction(mark: { x: number; y: number; kind: 'click' | 'drag'; x2?: number; y2?: number } | null): void {
  lastActionMark = mark;
}

function drawRing(bitmap: Buffer, width: number, height: number, cx: number, cy: number, radius: number, color: [number, number, number]): void {
  const put = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    // NativeImage bitmaps are BGRA.
    bitmap[i] = color[2];
    bitmap[i + 1] = color[1];
    bitmap[i + 2] = color[0];
    bitmap[i + 3] = 255;
  };
  for (let a = 0; a < 360; a += 3) {
    const rad = (a * Math.PI) / 180;
    for (const r of [radius, radius + 1]) {
      put(Math.round(cx + r * Math.cos(rad)), Math.round(cy + r * Math.sin(rad)));
    }
  }
}

function drawLine(bitmap: Buffer, width: number, height: number, x1: number, y1: number, x2: number, y2: number): void {
  const steps = Math.max(1, Math.round(Math.hypot(x2 - x1, y2 - y1)));
  for (let i = 0; i <= steps; i += 2) {
    const x = Math.round(x1 + ((x2 - x1) * i) / steps);
    const y = Math.round(y1 + ((y2 - y1) * i) / steps);
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const k = (y * width + x) * 4;
    bitmap[k] = 80;
    bitmap[k + 1] = 80;
    bitmap[k + 2] = 255;
    bitmap[k + 3] = 255;
  }
}

/** Crops the region from a full-resolution capture and enlarges it for precise aiming. */
export async function captureZoomForModel(geometry: ShotGeometry, region: [number, number, number, number]): Promise<ComputerShot & { region: [number, number, number, number] }> {
  const display = currentDisplay();
  const sources = await withoutVirtualCursor(() => desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: geometry.physW, height: geometry.physH },
  }));
  const source = sources.find((item) => item.display_id === String(display.id)) ??
    (display.id === screen.getPrimaryDisplay().id ? sources[0] : undefined);
  if (!source || source.thumbnail.isEmpty()) throw new Error('The screenshot was empty');
  const [x1, y1, x2, y2] = region;
  if (x1 < 0 || y1 < 0 || x2 > geometry.imgW || y2 > geometry.imgH || x2 - x1 < 2 || y2 - y1 < 2) {
    throw new Error('zoom region must be [x1, y1, x2, y2] inside the main screenshot (' + geometry.imgW + 'x' + geometry.imgH + ').');
  }
  const left = Math.floor(x1), top = Math.floor(y1), right = Math.ceil(x2), bottom = Math.ceil(y2);
  const native = source.thumbnail;
  const size = native.getSize();
  const cx = Math.floor(left * size.width / geometry.imgW);
  const cy = Math.floor(top * size.height / geometry.imgH);
  const cr = Math.min(size.width, Math.ceil(right * size.width / geometry.imgW));
  const cb = Math.min(size.height, Math.ceil(bottom * size.height / geometry.imgH));
  const crop = native.crop({ x: cx, y: cy, width: Math.max(1, cr - cx), height: Math.max(1, cb - cy) });
  // The returned mapping uses the actual captured crop, which can differ by rounding.
  const actual: [number, number, number, number] = [
    cx * geometry.imgW / size.width,
    cy * geometry.imgH / size.height,
    cr * geometry.imgW / size.width,
    cb * geometry.imgH / size.height,
  ];
  const scale = 1024 / Math.max(cr - cx, cb - cy, 1);
  const width = Math.max(1, Math.round((cr - cx) * scale));
  const height = Math.max(1, Math.round((cb - cy) * scale));
  const enlarged = crop.resize({ width, height, quality: 'best' });
  return {
    dataUrl: 'data:image/jpeg;base64,' + enlarged.toJPEG(75).toString('base64'),
    thumb: 'data:image/jpeg;base64,' + enlarged.resize({ width: 320, height: Math.max(1, Math.round(320 * height / width)), quality: 'good' }).toJPEG(60).toString('base64'),
    width, height, region: actual,
  };
}

export function screenImagesChanged(before: string, after: string, mode: 'pointer' | 'text' = 'pointer', typedText = ''): boolean | null {
  try {
    const decode = (url: string) => nativeImage.createFromBuffer(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
    const a = decode(before);
    const b = decode(after);
    if (a.isEmpty() || b.isEmpty()) return null;
    const size = a.getSize(), other = b.getSize();
    if (size.width !== other.width || size.height !== other.height) return true;
    const x = a.toBitmap(), y = b.toBitmap();
    if (!x.length || x.length !== y.length) return null;
    const w = size.width, h = size.height;
    const threshold = mode === 'text' ? 22 : 35;
    const mask = new Uint8Array(w * h);
    let any = false;
    for (let p = 0, i = 0; p < mask.length && i + 2 < x.length; p++, i += 4) {
      if (Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2])) > threshold) {
        mask[p] = 1;
        any = true;
      }
    }
    if (!any) return false;

    // Join nearby pixels into small regions so isolated compression noise can be ignored.
    const tile = 3;
    const tw = Math.ceil(w / tile), th = Math.ceil(h / tile);
    const grid = new Uint8Array(tw * th);
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        if (mask[yy * w + xx]) grid[Math.floor(yy / tile) * tw + Math.floor(xx / tile)] = 1;
      }
    }
    const seen = new Uint8Array(w * h);
    for (let start = 0; start < mask.length; start++) {
      if (!mask[start] || seen[start]) continue;
      const sx = start % w, sy = Math.floor(start / w);
      const tileQueue: number[] = [];
      const first = Math.floor(sy / tile) * tw + Math.floor(sx / tile);
      tileQueue.push(first);
      grid[first] = 0;
      let count = 0, minX = w, minY = h, maxX = -1, maxY = -1;
      for (let q = 0; q < tileQueue.length; q++) {
        const t = tileQueue[q], tx = t % tw, ty = Math.floor(t / tw);
        for (let yy = ty * tile; yy < Math.min(h, (ty + 1) * tile); yy++) {
          for (let xx = tx * tile; xx < Math.min(w, (tx + 1) * tile); xx++) {
            const p = yy * w + xx;
            if (!mask[p] || seen[p]) continue;
            seen[p] = 1;
            count++;
            if (xx < minX) minX = xx;
            if (xx > maxX) maxX = xx;
            if (yy < minY) minY = yy;
            if (yy > maxY) maxY = yy;
          }
        }
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = tx + dx, ny = ty + dy;
            if (nx < 0 || ny < 0 || nx >= tw || ny >= th) continue;
            const n = ny * tw + nx;
            if (grid[n]) { grid[n] = 0; tileQueue.push(n); }
          }
        }
        if (count >= 250 && maxX - minX > 6) return true;
      }
      if (!count) continue;
      const width = maxX - minX + 1, height = maxY - minY + 1;
      if (mode === 'text') {
        const caret = width <= 3 && height >= 8 && height <= 40;
        const narrowInput = typedText.length > 0 && /^[\s.,'!:;|ilI1\-]+$/.test(typedText);
        if (caret && !narrowInput) continue;
        if (count >= 3) return true;
        continue;
      }
      // A blinking text caret is a narrow vertical stroke.
      if (width <= 4 && height <= 40) continue;
      if (count < 6 || (width <= 3 && height <= 3)) continue;
      return true;
    }
    return false;
  } catch {
    return null;
  }
}

export async function captureForModel(geometry: ShotGeometry, options: { plain?: boolean } = {}): Promise<ComputerShot> {
  // A transient capture failure is retried; if it keeps failing the caller reports a tool error.
  // Computer use itself stays on.
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await captureOnce(geometry, options);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error('Could not read the screen image after 3 attempts (' + message + '). Computer use is still on; try again.');
}

async function captureOnce(geometry: ShotGeometry, options: { plain?: boolean } = {}): Promise<ComputerShot> {
  const display = currentDisplay();
  const sources = await withoutVirtualCursor(() => desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: geometry.physW, height: geometry.physH },
  }));
  const source = sources.find((item) => item.display_id === String(display.id)) ??
    (display.id === screen.getPrimaryDisplay().id ? sources[0] : undefined);
  if (!source || source.thumbnail.isEmpty()) throw new Error('The screenshot was empty');
  let full = source.thumbnail.resize({ width: geometry.imgW, height: geometry.imgH, quality: 'good' });
  // The click marker is not drawn into the image the model sees; it was mistaken for board state.
  if (lastActionMark && !options.plain && process.env.AUTONOMOUS_DRAW_ACTION_MARK === '1') {
    try {
      const size = full.getSize();
      const bitmap = Buffer.from(full.toBitmap());
      if (lastActionMark.kind === 'drag' && lastActionMark.x2 !== undefined && lastActionMark.y2 !== undefined) {
        drawLine(bitmap, size.width, size.height, lastActionMark.x, lastActionMark.y, lastActionMark.x2, lastActionMark.y2);
        drawRing(bitmap, size.width, size.height, lastActionMark.x2, lastActionMark.y2, 7, [255, 80, 80]);
      }
      drawRing(bitmap, size.width, size.height, lastActionMark.x, lastActionMark.y, 9, [255, 60, 60]);
      full = nativeImage.createFromBitmap(bitmap, { width: size.width, height: size.height });
    } catch {
      // The marker is only a hint; send the plain image if drawing fails.
    }
    lastActionMark = null;
  }
  const thumbHeight = Math.max(1, Math.round((THUMB_WIDTH * geometry.imgH) / geometry.imgW));
  const thumb = full.resize({ width: THUMB_WIDTH, height: thumbHeight, quality: 'good' });
  return {
    dataUrl: `data:image/jpeg;base64,${full.toJPEG(70).toString('base64')}`,
    thumb: `data:image/jpeg;base64,${thumb.toJPEG(60).toString('base64')}`,
    width: geometry.imgW,
    height: geometry.imgH,
  };
}

export async function physicalClick(x: number, y: number, button: 'left' | 'right' | 'middle', count: number): Promise<void> {
  await command(`CLICK ${x} ${y} ${button} ${count}`);
}

export async function physicalMove(x: number, y: number): Promise<void> {
  // The helper animates the move (about 100-400 ms).
  await command(`MOVE ${x} ${y}`, 15000);
}

/** Moves smoothly through physical points in one helper call. */
export async function physicalPath(points: { x: number; y: number }[]): Promise<void> {
  if (!points.length) return;
  await command(`PATH ${points.map((pt) => `${pt.x} ${pt.y}`).join(' ')}`, 30000);
}

/** Current cursor position in physical pixels. */
export async function physicalCursor(): Promise<{ x: number; y: number } | null> {
  try {
    const [x, y] = (await command('POS')).split(' ').map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
  } catch {
    // fall through
  }
  return null;
}

let lastDragWindowChanged = false;
export function dragDestinationChanged(): boolean { return lastDragWindowChanged; }

export async function physicalDrag(x1: number, y1: number, x2: number, y2: number, path?: { x: number; y: number }[]): Promise<void> {
  lastDragWindowChanged = false;
  const reply = path && path.length > 2
    ? await command('DRAG ' + path.map((p) => Math.round(p.x) + ' ' + Math.round(p.y)).join(' '), 30000)
    : await command('DRAG ' + x1 + ' ' + y1 + ' ' + x2 + ' ' + y2, 15000);
  lastDragWindowChanged = reply === 'DRAG_WINDOW_CHANGED';
}

export async function physicalScroll(x: number, y: number, dx: number, dy: number): Promise<void> {
  await command(`SCROLL ${x} ${y} ${dx} ${dy}`, 15000);
}

export async function pressKeys(combo: string): Promise<void> {
  markModelDesktopAction();
  await command(`KEY ${Buffer.from(combo, 'utf8').toString('base64')}`);
}

export async function typeChunk(text: string): Promise<void> {
  await command(`TYPE ${Buffer.from(text, 'utf8').toString('base64')}`, 20000);
}

// ---------------------------------------------------------------------------
// Background input, cursor restore and foreground window info.
// ---------------------------------------------------------------------------

export type InputMode = 'auto' | 'background' | 'real';
let inputMode: InputMode = 'auto';

export function setInputMode(mode: unknown): void {
  inputMode = mode === 'background' || mode === 'real' ? mode : 'auto';
  inputModeListener?.(inputMode);
}

export function getInputMode(): InputMode {
  return inputMode;
}

/** Linux defaults to real input: XSendEvent is ignored by most apps and Wayland has no equivalent. */
export function backgroundInputSupported(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin';
}

async function backgroundCommand(line: string): Promise<boolean> {
  if (!backgroundInputSupported()) return false;
  try {
    await command(line, 15000);
    return true;
  } catch {
    return false;
  }
}

export interface DesktopWindow extends ForegroundWindow {
  state: string;
  active: boolean;
  title: string;
  process: string;
  cls: string;
}

function parseDesktopWindow(entry: string): DesktopWindow | null {
  const p = entry.split(',');
  if (p.length < 10) return null;
  const dec = (v: string) => Buffer.from(v, 'base64').toString('utf8');
  const [x, y, w, h] = p.slice(1, 5).map(Number);
  if ([x, y, w, h].some((v) => !Number.isFinite(v))) return null;
  return {
    id: p[0], x, y, w, h, state: p[5], active: p[6] === '1',
    title: dec(p[7]), process: dec(p[8]), cls: dec(p[9]),
  };
}

export async function listDesktopWindows(): Promise<DesktopWindow[]> {
  if (process.platform !== 'win32') return [];
  const reply = await command('WINDOWS');
  if (!reply || reply === 'NONE') return [];
  return reply.split(';').map(parseDesktopWindow).filter((w): w is DesktopWindow => w !== null);
}

export async function desktopWindowInfo(id: string): Promise<DesktopWindow | null> {
  const reply = await command('WINDOWINFO ' + id);
  return reply === 'NONE' ? null : parseDesktopWindow(reply);
}

export async function desktopWindowAt(x: number, y: number): Promise<DesktopWindow | null> {
  try {
    const reply = await command('WINDOWAT ' + Math.round(x) + ' ' + Math.round(y));
    return reply === 'NONE' ? null : parseDesktopWindow(reply);
  } catch {
    return null;
  }
}


export interface DesktopDialog {
  id: string;
  title: string;
  x: number; y: number; w: number; h: number;
  controls: { role: string; name: string; value: string; x: number; y: number; focused: boolean; enabled: boolean }[];
}

/** Native Windows dialog currently in use, including its editable fields and buttons. */
export async function activeDesktopDialog(): Promise<DesktopDialog | null> {
  if (process.platform !== 'win32' || !isComputerUseActive()) return null;
  try {
    const reply = await command('DIALOG');
    if (!reply || reply === 'NONE') return null;
    const g = await computerGeometry();
    const dec = (v: string | undefined) => Buffer.from(v ?? '', 'base64').toString('utf8');
    const ix = (x: number) => Math.round((x - g.originX) * g.imgW / g.physW);
    const iy = (y: number) => Math.round((y - g.originY) * g.imgH / g.physH);
    const rows = reply.split(';').map((r) => r.split(','));
    const d = rows[0];
    if (!d || d[0] !== 'D' || d.length < 7) return null;
    const left = ix(Number(d[2])), top = iy(Number(d[3]));
    const dialog: DesktopDialog = {
      id: d[1], title: dec(d[6]), x: left, y: top,
      w: ix(Number(d[2]) + Number(d[4])) - left,
      h: iy(Number(d[3]) + Number(d[5])) - top,
      controls: [],
    };
    const seen = new Set<string>();
    for (const c of rows.slice(1)) {
      if (c[0] !== 'C' || c.length < 10) continue;
      const control = {
        role: dec(c[6]), name: dec(c[7]).replace(/&(?!&)/g, ''), value: dec(c[8]),
        x: ix(Number(c[2]) + Number(c[4]) / 2),
        y: iy(Number(c[3]) + Number(c[5]) / 2),
        focused: c[9] === '1', enabled: c[10] === '1',
      };
      const key = control.role + '|' + control.name + '|' + control.x + '|' + control.y;
      if (!seen.has(key)) { seen.add(key); dialog.controls.push(control); }
    }
    return dialog;
  } catch {
    return null;
  }
}

export async function dialogBlocksPoint(x: number, y: number): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  try {
    const g = await computerGeometry();
    const p = toPhysical(g, x, y);
    return await command('DIALOGBLOCK ' + p.x + ' ' + p.y) === 'BLOCKED';
  } catch {
    return false;
  }
}

export async function manageDesktopWindow(
  action: string, window: string, x = 0, y = 0, w = 0, h = 0,
): Promise<DesktopWindow | 'closed'> {
  const coords = [x, y, w, h].map((v) => Math.round(v)).join(',');
  const reply = await command('WINDOW ' + action + ' ' + coords + ' ' + Buffer.from(window, 'utf8').toString('base64'));
  if (reply === 'CLOSED') return 'closed';
  const parsed = parseDesktopWindow(reply);
  if (!parsed) throw new Error('The window helper returned no window information.');
  return parsed;
}

export async function keyboardClickPoint(): Promise<{ x: number; y: number } | null> {
  if (process.platform !== 'win32') return null;
  const reply = await command('KROUTE');
  const m = /^click (-?\d+) (-?\d+)$/.exec(reply);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

export async function forgetInputTarget(): Promise<void> {
  if (process.platform === 'win32') {
    try { await command('FORGET'); } catch {}
  }
}

export async function trackInputTarget(id: string, x: number, y: number): Promise<void> {
  if (process.platform === 'win32') {
    try { await command('TRACK ' + Math.round(x) + ' ' + Math.round(y) + ' ' + id); } catch {}
  }
}

export async function clearOwnWindows(onlyFirst = false): Promise<void> {
  if (process.platform !== 'win32' || !process.versions.electron || !active || !helper) return;
  if (onlyFirst && ownerCleared) return;
  try { await command('CLEAROWNER'); ownerCleared = true; } catch {}
}
let ownerCleared = false;

export function resetOwnWindowsClearing(): void {
  ownerCleared = false;
}

export async function lastReceivedWindow(): Promise<DesktopWindow | null> {
  if (process.platform !== 'win32' || !active || !helper) return null;
  try {
    const reply = await command('RECEIVED');
    return reply === 'NONE' ? null : parseDesktopWindow(reply);
  } catch { return null; }
}

export async function revealDesktopWindow(id: string): Promise<void> {
  if (process.platform === 'win32') await command('REVEAL ' + id);
}

/** Makes a covered window visible as part of reading or acting on it, without activating it. */
export async function showCoveredWindow(id: string): Promise<boolean> {
  if (process.platform !== 'win32' || !id) return false;
  try {
    const all = await listDesktopWindows();
    const index = all.findIndex((w) => w.id === id);
    if (index < 0) return false;
    const w = all[index];
    if (w.state === 'minimized' || ['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd'].includes(w.cls)) return false;
    if (w.process.toLowerCase() === 'autonomous') return false;
    // Do not raise a window over its own open menu or dialog.
    if (all.slice(0, index).some((o) => o.process === w.process &&
        (o.state !== 'minimized') &&
        (o.cls === '#32768' || o.cls === '#32770' || /popup|dropdown/i.test(o.cls) || o.title === 'PopupHost'))) return false;
    let total = 0, covered = 0;
    for (const fx of [0.2, 0.5, 0.8]) {
      for (const fy of [0.2, 0.5, 0.8]) {
        const x = w.x + w.w * fx, y = w.y + w.h * fy;
        if (!orderedDisplays().some((d) => {
          const b = displayPhysicalBounds(d);
          return x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height;
        })) continue;
        total++;
        if (all.slice(0, index).some((o) => o.state !== 'minimized' &&
            (o.process !== w.process ||
              // Separate main windows of the same application can cover each other too.
              Boolean(o.title && o.cls === w.cls && o.w >= 300 && o.h >= 200)) &&
            o.cls !== 'Progman' && o.cls !== 'WorkerW' &&
            o.x <= x && x < o.x + o.w && o.y <= y && y < o.y + o.h)) covered++;
      }
    }
    if (!total || covered < Math.ceil(total / 2)) return false;
    await revealDesktopWindow(w.id);
    return true;
  } catch { return false; }
}

/** Identify the app window named in a visual description, preferring the first one mentioned. */
export function windowForVisualDescription(description: string, all: DesktopWindow[]): DesktopWindow | null {
  const d = description.toLowerCase();
  if (!d.trim()) return null;
  const windows = all.filter((w) => w.title && w.process.toLowerCase() !== 'autonomous' &&
    !['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd'].includes(w.cls));
  const word = (c: string | undefined): boolean => Boolean(c && /[\p{L}\p{N}]/u.test(c));
  const position = (phrase: string): number => {
    const p = phrase.toLowerCase().trim();
    if (p.length < 3) return -1;
    let from = 0;
    while (from <= d.length) {
      const i = d.indexOf(p, from);
      if (i < 0) return -1;
      if (!word(d[i - 1]) && !word(d[i + p.length])) return i;
      from = i + 1;
    }
    return -1;
  };
  const matches: { w: DesktopWindow; pos: number; score: number }[] = [];
  for (const w of windows) {
    const title = w.title.replace(/^\*+/, '');
    const phrases = [title];
    for (const part of title.split(/\s+[-–—|•]\s+/)) {
      if (part.trim().length >= 5) phrases.push(part.trim());
    }
    for (const phrase of phrases) {
      const pos = position(phrase);
      if (pos >= 0) matches.push({ w, pos, score: 100 + phrase.length });
    }
    const processName = w.process.toLowerCase().replace(/\.exe$/, '');
    if (processName && !['explorer', 'applicationframehost', 'searchhost'].includes(processName)) {
      const pos = position(processName);
      if (pos >= 0) matches.push({ w, pos, score: 10 });
    }
  }
  if (!matches.length) return null;
  matches.sort((a, b) => a.pos - b.pos || b.score - a.score);
  let best = matches[0];
  const specific = matches.find((m) => m.score >= 100);
  if (best.score < 100 && specific && specific.w.process.toLowerCase() === best.w.process.toLowerCase()) best = specific;
  const chosen = best;
  const equal = matches.filter((m) => m.pos === chosen.pos && m.score === chosen.score);
  return new Set(equal.map((m) => m.w.id)).size === 1 ? best.w : null;
}

export async function revealDescribedWindow(description: string): Promise<{ window: DesktopWindow; revealed: boolean } | null> {
  if (process.platform !== 'win32' || !description) return null;
  try {
    const w = windowForVisualDescription(description, await listDesktopWindows());
    if (!w) return null;
    if (w.state === 'minimized') {
      await manageDesktopWindow('restore', 'id:' + w.id);
      await revealDesktopWindow(w.id);
      return { window: w, revealed: true };
    }
    return { window: w, revealed: await showCoveredWindow(w.id) };
  } catch { return null; }
}

/** Detect a pointer action whose coordinates fall outside the application explicitly named for it. */
export async function describedWindowMismatch(description: string, x: number, y: number): Promise<string | null> {
  if (process.platform !== 'win32' || !description) return null;
  try {
    // Only enforce an explicit leading window or application name.
    const prefix = /^([^:]+):\s*(.+)$/.exec(description);
    if (!prefix) return null;
    const all = await listDesktopWindows();
    const expected = windowForVisualDescription(prefix[1], all);
    if (!expected || expected.state === 'minimized') return null;
    const g = await computerGeometry();
    const px = g.originX + x * g.physW / g.imgW;
    const py = g.originY + y * g.physH / g.imgH;
    if (px >= expected.x && py >= expected.y && px < expected.x + expected.w && py < expected.y + expected.h) {
      const covering = await desktopWindowAt(px, py);
      if (covering && covering.id !== expected.id && covering.process !== expected.process) {
        await showCoveredWindow(expected.id);
        await revealDesktopWindow(expected.id);
        await new Promise((resolve) => setTimeout(resolve, 120));
        const again = await desktopWindowAt(px, py);
        if (again && again.id !== expected.id && again.process !== expected.process && again.process.toLowerCase() !== 'autonomous') {
          return 'Not done: "' + expected.title + '" is covered at this point by "' + (again.title || again.process) +
            '". No input was sent. Use computer_window with action raise and the window id to bring it forward, then click again.';
        }
      }
      return null;
    }
    const actual = await desktopWindowAt(px, py);
    // Menus and dialogs of the same application may extend beyond its main window.
    if (actual && actual.process.toLowerCase() === expected.process.toLowerCase() &&
        (actual.id === expected.id || actual.cls !== expected.cls || !actual.title)) return null;
    return 'Not done: the pointer coordinates are outside "' + expected.title + '", the window named for this action' +
      (actual ? ', and are instead on "' + (actual.title || actual.process) + '"' : '') +
      '. No input was sent. Use the new screen image to choose a point inside the intended window, or use computer_read_screen to find the named control.';
  } catch { return null; }
}

export async function checkInputDesktop(): Promise<void> {
  if (process.platform === 'win32') await command('DESKTOP');
}

export const backgroundClick = (x: number, y: number, button: string, count: number) => backgroundCommand(`BGCLICK ${x} ${y} ${button} ${count}`);
export const backgroundMove = (x: number, y: number) => backgroundCommand(`BGMOVE ${x} ${y}`);
export const backgroundDrag = (x1: number, y1: number, x2: number, y2: number) => backgroundCommand(`BGDRAG ${x1} ${y1} ${x2} ${y2}`);
export const backgroundScroll = (x: number, y: number, dx: number, dy: number) => backgroundCommand(`BGSCROLL ${x} ${y} ${dx} ${dy}`);
export const backgroundType = (text: string) => backgroundCommand(`BGTYPE ${Buffer.from(text, 'utf8').toString('base64')}`);
export const backgroundKey = (combo: string) => backgroundCommand(`BGKEY ${Buffer.from(combo, 'utf8').toString('base64')}`);

let deferCursorRestore = false;
let deferredCursor: { original: { x: number; y: number }; left: { x: number; y: number } | null } | null = null;

export function beginDeferredCursorRestore(): void {
  deferCursorRestore = true;
}

export async function finishDeferredCursorRestore(): Promise<void> {
  deferCursorRestore = false;
  const pending = deferredCursor;
  deferredCursor = null;
  if (!pending) return;
  const current = await physicalCursor();
  // Keep the user's position if they moved the mouse themselves.
  if (current && pending.left && Math.hypot(current.x - pending.left.x, current.y - pending.left.y) > 8) return;
  await restoreCursor(pending.original);
}

/** Puts the real cursor back instantly (no animation). */
export async function restoreCursor(point: { x: number; y: number } | null): Promise<void> {
  if (!point) return;
  if (deferCursorRestore) {
    const left = await physicalCursor();
    deferredCursor = { original: deferredCursor?.original ?? point, left };
    return;
  }
  try {
    await command(`SETPOS ${Math.round(point.x)} ${Math.round(point.y)}`);
  } catch {
    // restoring the cursor is best effort
  }
}

export interface ForegroundWindow {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export async function foregroundWindow(): Promise<ForegroundWindow | null> {
  try {
    const reply = await command('FGINFO');
    if (!reply || reply === 'NONE') return null;
    const [id, , x, y, w, h] = reply.split(' ');
    const nums = [x, y, w, h].map(Number);
    if (!id || nums.some((n) => !Number.isFinite(n))) return null;
    return { id, x: nums[0], y: nums[1], w: nums[2], h: nums[3] };
  } catch {
    return null;
  }
}

/** Small grayscale sample of the primary screen around a model-image point, for change detection. */
export async function regionSample(geometry: ShotGeometry, points: { x: number; y: number }[], radius = 60): Promise<Uint8Array | null> {
  try {
    const display = currentDisplay();
    const sources = await withoutVirtualCursor(() => desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: geometry.physW, height: geometry.physH } }));
    const source = sources.find((item) => item.display_id === String(display.id)) ??
    (display.id === screen.getPrimaryDisplay().id ? sources[0] : undefined);
    if (!source || source.thumbnail.isEmpty()) return null;
    const image = source.thumbnail.resize({ width: geometry.imgW, height: geometry.imgH, quality: 'good' });
    const size = image.getSize();
    const bitmap = image.toBitmap();
    const out: number[] = [];
    for (const pt of points) {
      const left = Math.max(0, Math.round(pt.x) - radius);
      const top = Math.max(0, Math.round(pt.y) - radius);
      const right = Math.min(size.width, Math.round(pt.x) + radius);
      const bottom = Math.min(size.height, Math.round(pt.y) + radius);
      for (let y = top; y < bottom; y += 3) {
        for (let x = left; x < right; x += 3) {
          const i = (y * size.width + x) * 4;
          out.push((bitmap[i] + bitmap[i + 1] + bitmap[i + 2]) / 3);
        }
      }
    }
    return Uint8Array.from(out);
  } catch {
    return null;
  }
}

/** Fraction of sampled pixels that changed noticeably (0..1). */
export function sampleDifference(a: Uint8Array | null, b: Uint8Array | null): number {
  if (!a || !b || a.length !== b.length || !a.length) return 1;
  let changed = 0;
  for (let i = 0; i < a.length; i += 1) if (Math.abs(a[i] - b[i]) > 12) changed += 1;
  return changed / a.length;
}
