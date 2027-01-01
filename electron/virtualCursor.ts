// Visible "virtual cursor": a small click-through overlay that shows where the agent acts
// while input is sent in the background, so the user's own pointer can stay where it is.
// Electron only, so it works on Windows, macOS and Linux.
import { AsyncLocalStorage } from 'node:async_hooks';
import os from 'node:os';
import { BrowserWindow, screen } from 'electron';

const SIZE = 96;
/** Tip of the arrow inside the window, in CSS pixels; the ripple is centered on the same point. */
const CENTER = SIZE / 2;
const MOVE_MS = 150;

// accent.purple (#6c5ce7) from tailwind.config.cjs.
const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;pointer-events:none}
#anchor{position:absolute;left:50%;top:50%;width:0;height:0}
#cloud{position:absolute;left:-11px;top:-5px;width:44px;height:46px;border-radius:50%;background:radial-gradient(ellipse at 48% 45%,rgba(30,20,65,.36) 0%,rgba(62,43,135,.28) 32%,rgba(108,92,231,.16) 58%,rgba(108,92,231,0) 76%);filter:blur(5px);transform:translate(2px,5px);z-index:0;pointer-events:none}
#arrow{position:absolute;left:0;top:0;overflow:visible;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.45));transform-origin:0 0;z-index:1}
.sparks{z-index:1;position:absolute;left:0;top:0;overflow:visible;opacity:0;transform-origin:0 0;filter:drop-shadow(0 0 1px rgba(255,255,255,.8)) drop-shadow(0 1px 1.5px rgba(0,0,0,.35))}
</style></head><body>
<div id="anchor">
<div id="cloud" aria-hidden="true"></div>
<svg class="sparks" id="rp" width="24" height="24" viewBox="0 0 24 24"><path d="M -7.42 3.15 L -10.62 2.91 M -5.63 -6.76 L -3.52 -4.29 M 4.74 -10.04 L 4.49 -6.84" fill="none" stroke="rgba(108,92,231,.95)" stroke-width="2.39" stroke-linecap="round"/></svg>
<svg id="arrow" width="24" height="24" viewBox="0 0 24 24"><path d="M 0.17 -0.12 Q 0.76 -0.50 1.46 -0.38 Q 2.15 -0.26 2.78 0.09 Q 3.41 0.44 4.04 0.80 Q 4.66 1.16 5.29 1.51 Q 5.92 1.87 6.54 2.22 Q 7.17 2.58 7.80 2.93 Q 8.42 3.29 9.05 3.65 Q 9.67 4.00 10.30 4.36 Q 10.93 4.71 11.56 5.07 Q 12.18 5.42 12.81 5.78 Q 13.44 6.13 14.06 6.49 Q 14.69 6.85 15.32 7.20 Q 15.94 7.55 16.57 7.91 Q 17.20 8.27 17.82 8.62 Q 18.45 8.98 19.02 9.40 Q 19.59 9.83 19.77 10.51 Q 19.95 11.19 19.61 11.81 Q 19.28 12.44 18.62 12.69 Q 17.95 12.94 17.24 13.07 Q 16.53 13.20 15.82 13.33 Q 15.11 13.46 14.41 13.60 Q 13.70 13.73 12.99 13.87 Q 12.28 14.00 11.58 14.14 Q 10.87 14.28 10.30 14.70 Q 9.73 15.12 9.35 15.73 Q 8.98 16.35 8.60 16.96 Q 8.22 17.58 7.85 18.19 Q 7.47 18.81 7.10 19.42 Q 6.72 20.04 6.35 20.65 Q 5.98 21.27 5.49 21.78 Q 4.99 22.29 4.29 22.35 Q 3.59 22.40 3.03 21.96 Q 2.48 21.53 2.31 20.83 Q 2.13 20.14 2.02 19.43 Q 1.91 18.71 1.80 18.00 Q 1.68 17.29 1.58 16.58 Q 1.47 15.87 1.36 15.15 Q 1.24 14.44 1.13 13.73 Q 1.02 13.02 0.91 12.31 Q 0.79 11.60 0.68 10.88 Q 0.57 10.17 0.46 9.46 Q 0.35 8.75 0.24 8.04 Q 0.13 7.32 0.02 6.61 Q -0.09 5.90 -0.21 5.19 Q -0.32 4.48 -0.43 3.77 Q -0.54 3.05 -0.65 2.34 Q -0.76 1.63 -0.59 0.94 Q -0.42 0.26 0.17 -0.12 Z" fill="rgba(108,92,231,.9)" stroke="rgba(255,255,255,.95)" stroke-width="1.1" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>
</div>
<script>
(function(){
 var arrow=document.getElementById('arrow'), rp=document.getElementById('rp');
 window.eaOffset=function(x,y){document.getElementById('anchor').style.transform='translate('+x+'px,'+y+'px)';};
 window.eaReset=function(){arrow.getAnimations().forEach(function(a){a.cancel();});rp.getAnimations().forEach(function(a){a.cancel();});};
 window.eaRipple=function(){
   window.eaReset();
   arrow.animate([
     {transform:'scale(1)',offset:0,easing:'ease-out'},
     {transform:'scale(.9)',offset:.35,easing:'ease-out'},
     {transform:'scale(1)',offset:1}
   ],{duration:300});
   rp.animate([
     {opacity:0,transform:'scale(.4)',offset:0,easing:'ease-out'},
     {opacity:1,transform:'scale(.85)',offset:.25,easing:'ease-out'},
     {opacity:1,transform:'scale(1)',offset:.55,easing:'ease-in'},
     {opacity:0,transform:'scale(1.15)',offset:1}
   ],{duration:300});
 };
})();
<\/script></body></html>`;

interface Point {
  x: number;
  y: number;
}

interface CursorRun {
  ended: boolean;
}

const runContext = new AsyncLocalStorage<CursorRun>();

let win: BrowserWindow | null = null;
let windowReady = false;
let captureExcluded = false;
let hiddenForCapture = false;
let visible = false;
let owner: CursorRun | null = null;
let current: Point | null = null;
let target: Point | null = null;
let moveTimer: NodeJS.Timeout | null = null;
let pendingClick = false;

function supportsCaptureExclusion(): boolean {
  if (process.platform === 'darwin') return true;
  if (process.platform !== 'win32') return false;
  // WDA_EXCLUDEFROMCAPTURE is available from Windows 10 2004 (build 19041).
  const [major = 0, , build = 0] = (process.getSystemVersion() || os.release()).split('.').map(Number);
  return major > 10 || (major === 10 && build >= 19041);
}

function protect(w: BrowserWindow): void {
  try {
    w.setContentProtection(true);
    captureExcluded = supportsCaptureExclusion();
  } catch {
    captureExcluded = false;
  }
}

function js(w: BrowserWindow, code: string): void {
  if (!windowReady || w.isDestroyed()) return;
  void w.webContents.executeJavaScript(code).catch(() => undefined);
}

function ensureWindow(): BrowserWindow {
  if (win && !win.isDestroyed()) return win;
  const w = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    ...(process.platform === 'win32' ? { type: 'toolbar' as const, roundedCorners: false } : {}),
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win = w;
  windowReady = false;
  w.setIgnoreMouseEvents(true, { forward: true });
  w.setAlwaysOnTop(true, 'screen-saver');
  protect(w);
  if (process.platform !== 'win32') w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  w.webContents.on('did-finish-load', () => {
    if (win !== w || w.isDestroyed()) return;
    windowReady = true;
    sendOffset(w);
    if (pendingClick && visible && !moveTimer) playClick(w);
  });
  void w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(HTML));
  w.on('closed', () => {
    if (win !== w) return;
    win = null;
    windowReady = false;
  });
  return w;
}

function sendOffset(w: BrowserWindow): void {
  if (!current) return;
  // Browser windows use whole DIPs; shift the arrow by the remainder so its tip is exact.
  const dx = Number((current.x - Math.round(current.x)).toFixed(3));
  const dy = Number((current.y - Math.round(current.y)).toFixed(3));
  js(w, 'window.eaOffset && window.eaOffset(' + dx + ',' + dy + ')');
}

function place(w: BrowserWindow, p: Point): void {
  current = p;
  w.setBounds({ x: Math.round(p.x) - CENTER, y: Math.round(p.y) - CENTER, width: SIZE, height: SIZE });
  sendOffset(w);
  followCursor(p);
}

function stopMoving(): void {
  if (moveTimer) clearInterval(moveTimer);
  moveTimer = null;
}

function playClick(w: BrowserWindow): void {
  if (!windowReady) return;
  pendingClick = false;
  js(w, 'window.eaRipple && window.eaRipple()');
}

/** Ties cursor visibility to one chat run. Stop hides it immediately. */
export function createVirtualCursorRun(signal: AbortSignal): {
  use<T>(fn: () => T): T;
  end(): void;
} {
  const run: CursorRun = { ended: false };
  const end = () => {
    if (run.ended) return;
    run.ended = true;
    signal.removeEventListener('abort', end);
    if (owner === run) {
      try {
        hideVirtualCursor();
      } catch {
        // The virtual cursor is only a visual hint.
      }
    } else if (highlightOwner === run) {
      try { hideTargetHighlight(); } catch { /* Visual indicator only. */ }
    }
  };
  if (signal.aborted) run.ended = true;
  else signal.addEventListener('abort', end, { once: true });
  return {
    use<T>(fn: () => T): T {
      return runContext.run(run, fn);
    },
    end,
  };
}

/** Moves the virtual cursor to a physical screen point. ripple plays the click animation. */
export function showVirtualCursor(physX: number, physY: number, ripple = false): void {
  try {
    const run = runContext.getStore() ?? null;
    // A late result from a finished or stopped run must not bring the cursor back.
    if (run?.ended) return;
    const w = ensureWindow();
    const dip = process.platform === 'win32' ? screen.screenToDipPoint({ x: Math.round(physX), y: Math.round(physY) }) : { x: physX, y: physY };
    const next = { x: dip.x, y: dip.y };
    const animate = visible && current !== null;
    stopMoving();
    owner = run;
    target = next;
    if (ripple) pendingClick = true;
    else if (!animate) pendingClick = false;

    if (animate && current && Math.hypot(next.x - current.x, next.y - current.y) >= 0.5) {
      const from = current;
      const started = Date.now();
      moveTimer = setInterval(() => {
        try {
          if (win !== w || w.isDestroyed() || !visible) {
            stopMoving();
            return;
          }
          const t = Math.min(1, (Date.now() - started) / MOVE_MS);
          const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
          place(w, t >= 1 ? next : { x: from.x + (next.x - from.x) * e, y: from.y + (next.y - from.y) * e });
          if (t >= 1) {
            stopMoving();
            if (pendingClick) playClick(w);
          }
        } catch {
          stopMoving();
        }
      }, 16);
    } else {
      place(w, next);
    }
    visible = true;
    if (!hiddenForCapture && !w.isVisible()) {
      w.showInactive();
      // Showing can reset native styles; keep the cursor transparent to pointer input.
      w.setIgnoreMouseEvents(true, { forward: true });
      // Reapply after showing so the native window keeps its capture exclusion.
      protect(w);
    }
    if (!moveTimer && pendingClick) playClick(w);
  } catch {
    // The virtual cursor is only a visual hint.
  }
}

export function hideVirtualCursor(): void {
  hideTargetHighlight();
  visible = false;
  stopMoving();
  owner = null;
  current = null;
  target = null;
  pendingClick = false;
  if (win && !win.isDestroyed()) {
    win.hide();
    js(win, 'window.eaReset && window.eaReset()');
  }
}

export function destroyVirtualCursor(): void {
  if (highlightOwner) highlightOwner.ended = true;
  hideTargetHighlight();
  const h = highlightWin;
  highlightWin = null;
  highlightReady = false;
  if (h && !h.isDestroyed()) h.destroy();
  // Prevent in-flight actions of the current run from reopening the cursor after Computer use stops.
  if (owner) owner.ended = true;
  hideVirtualCursor();
  const w = win;
  win = null;
  windowReady = false;
  if (w && !w.isDestroyed()) w.destroy();
}

// Brief highlight showing where the agent is looking. It shares the cursor's lifecycle.
const HIGHLIGHT_PAD = 24;
const HIGHLIGHT_HTML = "<!doctype html><html><head><meta charset='utf-8'><style>" +
  'html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;pointer-events:none}' +
  '#h{position:absolute;inset:18px;border:1.5px solid rgba(108,92,231,.72);border-radius:12px;' +
  'background:rgba(108,92,231,.09);box-shadow:0 0 14px rgba(108,92,231,.42),inset 0 0 12px rgba(108,92,231,.2);' +
  'opacity:0;transition:opacity 150ms ease}' +
  '#h.circle{border-radius:50%;background:radial-gradient(circle,rgba(108,92,231,.10) 0%,rgba(108,92,231,.22) 100%)}' +
  '#h.on{opacity:1}' +
  '</style></head><body><div id=h></div><script>' +
  'var h=document.getElementById("h"),raf=0;' +
  'window.eaHighlight=function(circle){cancelAnimationFrame(raf);h.classList.remove("on");h.classList.toggle("circle",circle);void h.offsetWidth;raf=requestAnimationFrame(function(){raf=requestAnimationFrame(function(){h.classList.add("on");});});};' +
  'window.eaHighlightOff=function(){cancelAnimationFrame(raf);h.classList.remove("on");};' +
  '</' + 'script></body></html>';

export interface HighlightRect { x: number; y: number; w: number; h: number }
let highlightWin: BrowserWindow | null = null;
let highlightReady = false;
let highlightVisible = false;
let highlightFade: NodeJS.Timeout | null = null;
let highlightHide: NodeJS.Timeout | null = null;
let highlightBounds: { x: number; y: number; width: number; height: number } | null = null;
let highlightCircle = false;
let highlightFollow = false;
let highlightAnchor: Point | null = null;
let highlightOwner: CursorRun | null = null;

function dipPoint(x: number, y: number): Point {
  return process.platform === 'win32' ? screen.screenToDipPoint({ x: Math.round(x), y: Math.round(y) }) : { x, y };
}

function highlightJs(code: string): void {
  const h = highlightWin;
  if (!h || h.isDestroyed() || !highlightReady) return;
  void h.webContents.executeJavaScript(code).catch(() => undefined);
}

function protectHighlight(h: BrowserWindow): void {
  try { h.setContentProtection(true); } catch { /* Captures hide unprotected overlays. */ }
}

function clearHighlightTimers(): void {
  if (highlightFade) clearTimeout(highlightFade);
  if (highlightHide) clearTimeout(highlightHide);
  highlightFade = null;
  highlightHide = null;
}

function revealHighlight(): void {
  const h = highlightWin;
  if (!h || h.isDestroyed() || !highlightVisible || hiddenForCapture) return;
  if (!h.isVisible()) {
    h.showInactive();
    h.setIgnoreMouseEvents(true, { forward: true });
    protectHighlight(h);
    // Keep the agent's pointer above the highlight.
    if (win && !win.isDestroyed() && win.isVisible()) win.setAlwaysOnTop(true, 'screen-saver');
  }
  highlightJs('window.eaHighlight && window.eaHighlight(' + (highlightCircle ? 'true' : 'false') + ')');
}

function ensureHighlight(): BrowserWindow {
  if (highlightWin && !highlightWin.isDestroyed()) return highlightWin;
  const h = new BrowserWindow({
    width: 100, height: 100, show: false, frame: false, transparent: true,
    resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, hasShadow: false, focusable: false,
    ...(process.platform === 'win32' ? { type: 'toolbar' as const, roundedCorners: false } : {}),
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  highlightWin = h;
  highlightReady = false;
  h.setIgnoreMouseEvents(true, { forward: true });
  h.setAlwaysOnTop(true, 'screen-saver');
  protectHighlight(h);
  if (process.platform !== 'win32') h.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  h.webContents.on('did-finish-load', () => {
    if (highlightWin !== h || h.isDestroyed()) return;
    highlightReady = true;
    if (highlightVisible) revealHighlight();
  });
  void h.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(HIGHLIGHT_HTML));
  h.on('closed', () => {
    if (highlightWin !== h) return;
    highlightWin = null;
    highlightReady = false;
  });
  return h;
}

/** Show a soft highlight around an element/window, or a circle at a physical screen point. */
export function showTargetHighlight(point: Point, rect?: HighlightRect | null, follow = true): void {
  try {
    if (!['win32', 'darwin', 'linux'].includes(process.platform)) return;
    if (![point.x, point.y].every(Number.isFinite)) return;
    const run = runContext.getStore() ?? null;
    if (run?.ended) return;
    const h = ensureHighlight();
    const p = dipPoint(point.x, point.y);
    const valid = Boolean(rect && [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) && rect.w > 0 && rect.h > 0);
    let bounds: { x: number; y: number; width: number; height: number };
    if (valid && rect) {
      const a = dipPoint(rect.x, rect.y);
      const b = dipPoint(rect.x + rect.w, rect.y + rect.h);
      bounds = {
        x: Math.round(a.x) - HIGHLIGHT_PAD,
        y: Math.round(a.y) - HIGHLIGHT_PAD,
        width: Math.max(48, Math.round(b.x - a.x) + HIGHLIGHT_PAD * 2),
        height: Math.max(48, Math.round(b.y - a.y) + HIGHLIGHT_PAD * 2),
      };
    } else {
      bounds = { x: Math.round(p.x) - 46, y: Math.round(p.y) - 46, width: 92, height: 92 };
    }
    clearHighlightTimers();
    highlightBounds = bounds;
    highlightCircle = !valid;
    highlightFollow = follow;
    highlightAnchor = null;
    highlightOwner = run;
    highlightVisible = true;
    h.setBounds(bounds);

    // Move the virtual cursor to the target first; the action itself plays any click sparks.
    if (follow) showVirtualCursor(point.x, point.y, false);
    highlightAnchor = follow ? p : null;
    revealHighlight();
    highlightFade = setTimeout(() => {
      highlightFade = null;
      highlightJs('window.eaHighlightOff && window.eaHighlightOff()');
      highlightHide = setTimeout(() => {
        highlightHide = null;
        hideTargetHighlight();
      }, 170);
    }, 1000);
  } catch {
    // The highlight is only a visual indicator.
  }
}

function followCursor(p: Point): void {
  try {
    if (!highlightVisible || !highlightFollow || !highlightCircle || !highlightAnchor || !highlightBounds) return;
    const h = highlightWin;
    if (!h || h.isDestroyed()) return;
    const a = highlightAnchor;
    // Remove the previous translation by using the target itself as the anchor.
    const dx = p.x - a.x, dy = p.y - a.y;
    h.setBounds({ ...highlightBounds, x: Math.round(highlightBounds.x + dx), y: Math.round(highlightBounds.y + dy) });
  } catch {
    // Visual indicator only.
  }
}

export function hideTargetHighlight(): void {
  clearHighlightTimers();
  highlightVisible = false;
  highlightAnchor = null;
  highlightBounds = null;
  highlightOwner = null;
  if (highlightWin && !highlightWin.isDestroyed()) {
    highlightJs('window.eaHighlightOff && window.eaHighlightOff()');
    highlightWin.hide();
  }
}
let captureQueue: Promise<unknown> = Promise.resolve();

/** Leaves the cursor alone where the OS excludes it from captures; otherwise hides it briefly. */
export async function withoutVirtualCursor<T>(capture: () => Promise<T>): Promise<T> {
  if (supportsCaptureExclusion() && (captureExcluded || !win || win.isDestroyed())) {
    const h = highlightWin;
    const w = win;
    if (!w || w.isDestroyed() || captureExcluded) {
      if (!h || h.isDestroyed() || supportsCaptureExclusion()) return capture();
    }
  }
  const w = win;
  const cursorShown = Boolean(visible && w && !w.isDestroyed() && w.isVisible());
  const highlightShown = Boolean(highlightVisible && highlightWin && !highlightWin.isDestroyed() && highlightWin.isVisible());
  if (!hiddenForCapture && !cursorShown && !highlightShown) return capture();

  if (captureExcluded && w && !w.isDestroyed()) return capture();

  const run = async (): Promise<T> => {
    const overlay = win;
    const highlight = highlightWin;
    const hideCursor = Boolean(visible && overlay && !overlay.isDestroyed() && overlay.isVisible());
    const hideHighlight = Boolean(highlightVisible && highlight && !highlight.isDestroyed() && highlight.isVisible());
    if (!hideCursor && !hideHighlight) return capture();
    if (captureExcluded && overlay && !overlay.isDestroyed()) return capture();
    hiddenForCapture = true;
    if (hideCursor && overlay) overlay.hide();
    if (hideHighlight && highlight) highlight.hide();
    try {
      // One frame is enough for the compositor on Linux.
      await new Promise((resolve) => setTimeout(resolve, process.platform === 'linux' ? 16 : 40));
      return await capture();
    } finally {
      hiddenForCapture = false;
      if (highlightVisible && highlightWin && !highlightWin.isDestroyed()) {
        highlightWin.showInactive();
        highlightWin.setIgnoreMouseEvents(true, { forward: true });
      }
      if (visible && win && !win.isDestroyed()) {
        if (!moveTimer && target) place(win, target);
        win.showInactive();
      }
    }
  };
  const result = captureQueue.then(run, run);
  captureQueue = result.catch(() => undefined);
  return result;
}
