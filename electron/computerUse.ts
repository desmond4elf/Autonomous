import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { desktopCapturer, screen } from 'electron';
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
let paused = false;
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

function screenBounds(): { x: number; y: number; width: number; height: number } {
  return screen.getPrimaryDisplay().bounds;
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

export function isComputerUsePaused(): boolean {
  return active && paused;
}

/** Pause or resume desktop control without stopping the chat. */
export function setComputerUsePaused(value: boolean): boolean {
  paused = Boolean(value) && active;
  return paused;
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
  pendingLines.length = 0; // drop any late reply from an earlier timed-out command
  helper.stdin.write(`${line}\n`);
  const reply = await takeLine(timeoutMs);
  if (reply.startsWith('ERR')) throw new Error(`The input helper could not run that action (${reply.slice(4).trim() || 'error'})`);
  return reply;
}

function command(line: string, timeoutMs = 8000): Promise<string> {
  const run = commandChain.then(() => sendCommand(line, timeoutMs));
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
    paused = false;
    return computerUseStatus();
  }
  stderrText = '';
  buffer = '';
  const file = scriptFile();
  if (!existsSync(file)) return { ok: false, error: 'Input helper is missing' };

  const launch = helperCommand(file);
  const child = spawn(launch.exe, launch.args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: process.platform === 'linux' ? { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' } : process.env,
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
  child.stdout.on('data', onStdout);
  child.stderr.on('data', (chunk: Buffer) => {
    stderrText = `${stderrText}${chunk.toString('utf8')}`.slice(-500);
  });
  child.on('exit', () => {
    if (helper !== child) return;
    helper = null;
    active = false;
    pushLine(stderrText.trim() || 'ERR exit');
  });

  try {
    const ready = await takeLine();
    if (ready !== 'READY') throw new Error(ready);
    active = true;
    paused = false;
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
  paused = false;
  const child = helper;
  helper = null;
  waiter = null;
  buffer = '';
  pendingLines.length = 0;
  if (child && !child.killed) {
    try {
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
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.max(1, Math.round(bounds.width * scale)),
      height: Math.max(1, Math.round(bounds.height * scale)),
    },
  });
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
  /** Size of the image the model sees. */
  imgW: number;
  imgH: number;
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

async function readGeometry(): Promise<ShotGeometry> {
  let physW = 0;
  let physH = 0;
  try {
    const [w, h] = (await command('SCREEN')).split(' ').map(Number);
    physW = w;
    physH = h;
  } catch {
    // fall back to Electron's numbers below
  }
  if (!(physW > 0 && physH > 0)) {
    const display = screen.getPrimaryDisplay();
    if (process.platform === 'darwin') {
      // macOS input (CGEvent) and accessibility use logical points, not Retina pixels.
      physW = Math.round(display.bounds.width);
      physH = Math.round(display.bounds.height);
    } else {
      physW = Math.round(display.size.width * display.scaleFactor);
      physH = Math.round(display.size.height * display.scaleFactor);
    }
  }
  const ratio = Math.min(1, MAX_SHOT_EDGE / Math.max(physW, physH));
  return { physW, physH, imgW: Math.max(1, Math.round(physW * ratio)), imgH: Math.max(1, Math.round(physH * ratio)) };
}

/** Maps a point in screenshot pixels to physical screen pixels. */
export function toPhysical(geometry: ShotGeometry, x: number, y: number): { x: number; y: number } {
  return {
    x: Math.min(geometry.physW - 1, Math.max(0, Math.round((x * geometry.physW) / geometry.imgW))),
    y: Math.min(geometry.physH - 1, Math.max(0, Math.round((y * geometry.physH) / geometry.imgH))),
  };
}

export async function captureForModel(geometry: ShotGeometry): Promise<ComputerShot> {
  const display = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: geometry.physW, height: geometry.physH },
  });
  const source = sources.find((item) => item.display_id === String(display.id)) ?? sources[0];
  if (!source || source.thumbnail.isEmpty()) throw new Error('The screenshot was empty');
  const full = source.thumbnail.resize({ width: geometry.imgW, height: geometry.imgH, quality: 'good' });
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

export async function physicalDrag(x1: number, y1: number, x2: number, y2: number): Promise<void> {
  await command(`DRAG ${x1} ${y1} ${x2} ${y2}`, 15000);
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
