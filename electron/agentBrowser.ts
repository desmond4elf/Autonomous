import { BrowserWindow, WebContentsView, session, type WebContents } from 'electron';
import { recordAgentVisit } from './chromeHistory';

const PARTITION = 'persist:agent-browser';
const MAX_SHOT_EDGE = 1280;
const THUMB_WIDTH = 360;
// Size used while the panel is collapsed, so pages keep a desktop layout for the browser tools.
const BACKGROUND_WIDTH = 1200;
const BACKGROUND_HEIGHT = 800;

export interface BrowserState {
  /** The page view has been created. */
  open: boolean;
  /** The docked browser panel is expanded in the main window. */
  visible: boolean;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

export interface BrowserElement {
  ref: string;
  tag: string;
  type: string;
  label: string;
  value: string;
  href: string;
}

export interface BrowserPageData {
  url: string;
  title: string;
  text: string;
  elements: BrowserElement[];
  truncatedText: boolean;
  truncatedElements: boolean;
}

export interface BrowserShot {
  dataUrl: string;
  thumb: string;
  width: number;
  height: number;
}

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  /** True while the user drags the panel divider: the page is hidden so the drag keeps receiving mouse moves. */
  dragging: boolean;
}

let hostWindow: BrowserWindow | null = null;
let pageView: WebContentsView | null = null;
let panelVisible = false;
let panelBounds: BrowserBounds | null = null;
/** Set when browser_show asked to open the panel before the renderer could receive it. */
let pendingOpenRequest = false;
/** True once the current main-window renderer has reported browser panel bounds. */
let rendererReady = false;


function cleanChromeUserAgent(raw: string): string {
  return raw
    .replace(/\s*Electron\/[^\s]+/gi, '')
    .replace(/\s*Autonomous\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function liveHost(): BrowserWindow | null {
  return hostWindow && !hostWindow.isDestroyed() ? hostWindow : null;
}

function liveView(): WebContentsView | null {
  return pageView && !pageView.webContents.isDestroyed() ? pageView : null;
}

/** Places the page view: over the React viewport placeholder when the panel is open, hidden otherwise. */
function layoutView(): void {
  const host = liveHost();
  const view = liveView();
  if (!host || !view) return;
  const show =
    panelVisible &&
    panelBounds !== null &&
    panelBounds.visible &&
    !panelBounds.dragging &&
    panelBounds.width > 0 &&
    panelBounds.height > 0;
  if (!show || !panelBounds) {
    view.setVisible(false);
    // Keep a desktop-sized viewport so navigate/read/click/type/screenshot work while collapsed.
    // Parked off to the left so it can never sit over, or catch clicks meant for, the app UI.
    view.setBounds({ x: -BACKGROUND_WIDTH, y: 0, width: BACKGROUND_WIDTH, height: BACKGROUND_HEIGHT });
    return;
  }
  const [contentWidth, contentHeight] = host.getContentSize();
  const zoom = host.webContents.getZoomFactor() || 1;
  const left = Math.max(0, Math.round(panelBounds.x * zoom));
  const top = Math.max(0, Math.round(panelBounds.y * zoom));
  const right = Math.min(contentWidth, Math.round((panelBounds.x + panelBounds.width) * zoom));
  const bottom = Math.min(contentHeight, Math.round((panelBounds.y + panelBounds.height) * zoom));
  if (right - left < 1 || bottom - top < 1) {
    view.setVisible(false);
    return;
  }
  view.setBounds({ x: left, y: top, width: right - left, height: bottom - top });
  view.setVisible(true);
}

export function agentBrowserStatus(): BrowserState {
  const view = liveView();
  if (!view) {
    return { open: false, visible: false, url: '', title: '', canGoBack: false, canGoForward: false, loading: false };
  }
  const wc = view.webContents;
  const nav = wc.navigationHistory;
  return {
    open: true,
    visible: panelVisible,
    url: wc.getURL(),
    title: wc.getTitle(),
    canGoBack: nav ? nav.canGoBack() : false,
    canGoForward: nav ? nav.canGoForward() : false,
    loading: wc.isLoading(),
  };
}

function broadcastState(): void {
  const host = liveHost();
  if (!host || host.webContents.isDestroyed()) return;
  host.webContents.send('browser:state', agentBrowserStatus());
}

function requestPanelOpen(): void {
  const host = liveHost();
  // Remember the request until the renderer reports its panel bounds, which proves it is mounted and listening.
  pendingOpenRequest = true;
  if (!host || host.webContents.isDestroyed() || host.webContents.isLoading() || !rendererReady) return;
  pendingOpenRequest = false;
  host.webContents.send('browser:requestOpen');
}

function deliverPendingOpen(): void {
  if (!pendingOpenRequest || !rendererReady) return;
  const host = liveHost();
  if (!host || host.webContents.isDestroyed() || host.webContents.isLoading()) return;
  pendingOpenRequest = false;
  host.webContents.send('browser:requestOpen');
}

/** The main window that hosts the docked browser panel. Called for every new main window. */
export function setAgentBrowserHost(win: BrowserWindow): void {
  hostWindow = win;
  const existing = liveView();
  if (existing) {
    try {
      win.contentView.addChildView(existing);
    } catch {
      // ignore
    }
    layoutView();
  }
  win.webContents.on('did-finish-load', () => {
    if (hostWindow === win) {
      rendererReady = false;
      // The renderer reports bounds right after mounting; deliver any early request shortly after.
      setTimeout(() => deliverPendingOpen(), 1500);
    }
    broadcastState();
  });
  win.on('resize', layoutView);
  win.on('closed', () => {
    if (hostWindow === win) {
      destroyAgentBrowser();
      hostWindow = null;
      rendererReady = false;
    }
  });
}

/** Renderer reports the viewport placeholder rectangle (CSS pixels) and whether the panel is expanded. */
export function setAgentBrowserBounds(raw: unknown): BrowserState {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Partial<BrowserBounds>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  rendererReady = true;
  panelBounds = {
    x: num(b.x),
    y: num(b.y),
    width: Math.max(0, num(b.width)),
    height: Math.max(0, num(b.height)),
    visible: b.visible === true,
    dragging: b.dragging === true,
  };
  const wasVisible = panelVisible;
  panelVisible = panelBounds.visible;
  if (panelVisible) ensureAgentBrowser();
  layoutView();
  if (wasVisible !== panelVisible) broadcastState();
  if (pendingOpenRequest) setTimeout(() => deliverPendingOpen(), 100);
  return agentBrowserStatus();
}

/** Ensures the persistent Agent Browser page view exists, docked in the main window. */
export function ensureAgentBrowser(): WebContents {
  const existing = liveView();
  if (existing) {
    return existing.webContents;
  }
  const host = liveHost();
  if (!host) throw new Error('The main window is not available for the Agent Browser.');
  const ses = session.fromPartition(PARTITION);
  const ua = cleanChromeUserAgent(ses.getUserAgent());
  if (ua) ses.setUserAgent(ua);

  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  try {
    view.setBackgroundColor('#ffffff');
  } catch {
    // optional
  }

  pageView = view;
  view.setVisible(false);
  host.contentView.addChildView(view);
  layoutView();

  const wc = view.webContents;
  if (ua) wc.setUserAgent(ua);
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void wc.loadURL(url).catch(() => undefined);
    return { action: 'deny' };
  });
  wc.on('did-start-loading', broadcastState);
  wc.on('did-stop-loading', broadcastState);
  wc.on('did-navigate', (_e, url) => {
    recordAgentVisit(url, wc.getTitle());
    broadcastState();
  });
  wc.on('did-navigate-in-page', (_e, url) => {
    recordAgentVisit(url, wc.getTitle());
    broadcastState();
  });
  wc.on('page-title-updated', (_e, title) => {
    recordAgentVisit(wc.getURL(), title);
    broadcastState();
  });

  return wc;
}

/** Expands the docked Agent Browser panel in the main window so the user can watch or sign in. */
export function openAgentBrowser(): BrowserState {
  ensureAgentBrowser();
  requestPanelOpen();
  broadcastState();
  return agentBrowserStatus();
}

export function destroyAgentBrowser(): void {
  const view = pageView;
  pageView = null;
  panelVisible = false;
  if (!view) return;
  const host = liveHost();
  if (host) {
    try {
      host.contentView.removeChildView(view);
    } catch {
      // ignore
    }
  }
  try {
    if (!view.webContents.isDestroyed()) view.webContents.close();
  } catch {
    // ignore
  }
}

export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('URL is required.');
  if (trimmed === 'about:blank') return trimmed;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : 'https://' + trimmed;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Invalid URL: ' + trimmed);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }
  return parsed.toString();
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function waitForLoad(wc: WebContents, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    let settled = false;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      wc.removeListener('dom-ready', onDom);
      wc.removeListener('did-finish-load', onFinish);
      wc.removeListener('did-fail-load', onFail);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };
    const onDom = () => {
      setTimeout(() => done(), 300);
    };
    const onFinish = () => done();
    const onFail = (_e: Electron.Event, code: number, desc: string, _url: string, isMainFrame: boolean) => {
      // -3 is ERR_ABORTED (often triggered by SPA redirects).
      if (!isMainFrame || code === -3) return;
      done(new Error('Page failed to load: ' + (desc || String(code))));
    };
    const onAbort = () => done(new Error('Aborted'));
    const timer = setTimeout(() => done(), timeoutMs);
    wc.on('dom-ready', onDom);
    wc.on('did-finish-load', onFinish);
    wc.on('did-fail-load', onFail);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function handleToolbarAction(action: string, url?: string): Promise<BrowserState> {
  const wc = ensureAgentBrowser();
  const nav = wc.navigationHistory;
  if (action === 'back' && nav?.canGoBack()) nav.goBack();
  else if (action === 'forward' && nav?.canGoForward()) nav.goForward();
  else if (action === 'reload') {
    if (wc.isLoading()) wc.stop();
    else wc.reload();
  } else if (action === 'navigate' && typeof url === 'string' && url.trim()) {
    try {
      const target = normalizeUrl(url);
      void wc.loadURL(target).catch(() => undefined);
    } catch {
      // Ignore invalid manual URL in toolbar.
    }
  }
  broadcastState();
  return agentBrowserStatus();
}

export async function browserNavigate(rawUrl: string, signal?: AbortSignal): Promise<BrowserPageData> {
  const url = normalizeUrl(rawUrl);
  const wc = ensureAgentBrowser();
  const waiter = waitForLoad(wc, 20000, signal);
  try {
    await wc.loadURL(url);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code !== 'ERR_ABORTED') {
      await waiter.catch(() => undefined);
      throw error;
    }
  }
  await waiter;
  await sleep(250, signal);
  recordAgentVisit(wc.getURL(), wc.getTitle());
  broadcastState();
  return browserRead();
}

export async function browserHistoryNav(action: 'back' | 'forward' | 'reload', signal?: AbortSignal): Promise<BrowserPageData> {
  const wc = ensureAgentBrowser();
  const nav = wc.navigationHistory;
  if (action === 'back') {
    if (!nav?.canGoBack()) throw new Error('Cannot go back: no previous page.');
    const waiter = waitForLoad(wc, 15000, signal);
    nav.goBack();
    await waiter;
  } else if (action === 'forward') {
    if (!nav?.canGoForward()) throw new Error('Cannot go forward: no next page.');
    const waiter = waitForLoad(wc, 15000, signal);
    nav.goForward();
    await waiter;
  } else {
    const waiter = waitForLoad(wc, 15000, signal);
    wc.reload();
    await waiter;
  }
  await sleep(200, signal);
  broadcastState();
  return browserRead();
}

const READ_PAGE_SCRIPT = [
  '(() => {',
  '  const clip = (s, n) => {',
  '    const t = String(s || "").replace(/\\s+/g, " ").trim();',
  '    return t.length > n ? t.slice(0, n) + "..." : t;',
  '  };',
  '  const visible = (el) => {',
  '    if (!el || !el.getBoundingClientRect) return false;',
  '    const r = el.getBoundingClientRect();',
  '    if (r.width <= 0 || r.height <= 0) return false;',
  '    const st = window.getComputedStyle(el);',
  '    if (st.visibility === "hidden" || st.display === "none" || Number(st.opacity) === 0) return false;',
  '    return true;',
  '  };',
  '  for (const el of document.querySelectorAll("[data-autonomous-ref]")) el.removeAttribute("data-autonomous-ref");',
  '  const sel = "a[href], button, input, textarea, select, [role=button], [role=link], [role=textbox], [role=combobox], [contenteditable=true]";',
  '  const nodes = Array.from(document.querySelectorAll(sel));',
  '  const elements = [];',
  '  let truncatedElements = false;',
  '  let idx = 0;',
  '  for (const el of nodes) {',
  '    if (!visible(el)) continue;',
  '    const tag = el.tagName.toLowerCase();',
  '    if (tag === "input" && (el.type || "").toLowerCase() === "hidden") continue;',
  '    if (elements.length >= 80) { truncatedElements = true; break; }',
  '    idx += 1;',
  '    const ref = "b" + idx;',
  '    el.setAttribute("data-autonomous-ref", ref);',
  '    const type = tag === "input" ? (el.type || "text").toLowerCase() : (el.getAttribute("role") || "");',
  '    const label = clip(el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || el.innerText || el.textContent || el.getAttribute("name") || "", 80);',
  '    let value = "";',
  '    if (tag === "input" || tag === "textarea" || tag === "select") {',
  '      if ((el.type || "").toLowerCase() !== "password") value = clip(el.value || "", 80);',
  '    } else if (el.isContentEditable) {',
  '      value = clip(el.innerText || "", 80);',
  '    }',
  '    const href = tag === "a" ? clip(el.getAttribute("href") || "", 120) : "";',
  '    elements.push({ ref, tag, type, label, value, href });',
  '  }',
  '  const rawText = (document.body ? document.body.innerText : "") || "";',
  '  const cleaned = rawText.replace(/\\r/g, "").replace(/\\n{3,}/g, "\\n\\n").trim();',
  '  const MAX_TEXT = 6000;',
  '  const truncatedText = cleaned.length > MAX_TEXT;',
  '  return {',
  '    url: location.href,',
  '    title: document.title || "",',
  '    text: truncatedText ? cleaned.slice(0, MAX_TEXT) + "\\n... (truncated)" : cleaned,',
  '    elements,',
  '    truncatedText,',
  '    truncatedElements,',
  '  };',
  '})()',
].join('\n');

/** Extracts visible text + numbered interactive elements (tagged with data-autonomous-ref). */
export async function browserRead(): Promise<BrowserPageData> {
  const wc = ensureAgentBrowser();
  return (await wc.executeJavaScript(READ_PAGE_SCRIPT, true)) as BrowserPageData;
}

export async function browserClick(
  ref: string | undefined,
  selector: string | undefined,
  signal?: AbortSignal,
): Promise<{ clicked: string; page: BrowserPageData }> {
  const wc = ensureAgentBrowser();
  const targetRef = (ref ?? '').trim();
  const targetSelector = (selector ?? '').trim();
  if (!targetRef && !targetSelector) throw new Error('Give ref (e.g. "b3") or a CSS selector.');

  const script = [
    '((ref, sel) => {',
    '  const el = ref ? document.querySelector("[data-autonomous-ref=\\"" + CSS.escape(ref) + "\\"]") : document.querySelector(sel);',
    '  if (!el) return { ok: false, error: "Element not found: " + (ref || sel) };',
    '  el.scrollIntoView({ block: "center", inline: "center" });',
    '  if (typeof el.focus === "function") el.focus();',
    '  el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));',
    '  el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));',
    '  if (typeof el.click === "function") el.click();',
    '  else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));',
    '  const label = (el.getAttribute("aria-label") || el.innerText || el.textContent || el.tagName).replace(/\\s+/g, " ").trim().slice(0, 60);',
    '  return { ok: true, label };',
    '})(' + JSON.stringify(targetRef) + ', ' + JSON.stringify(targetSelector) + ')',
  ].join('\n');

  const res = (await wc.executeJavaScript(script, true)) as { ok: boolean; error?: string; label?: string };
  if (!res.ok) throw new Error(res.error || 'Element not found.');

  if (wc.isLoading()) {
    await waitForLoad(wc, 15000, signal);
  } else {
    await sleep(450, signal);
    if (wc.isLoading()) await waitForLoad(wc, 15000, signal);
  }
  recordAgentVisit(wc.getURL(), wc.getTitle());
  broadcastState();
  const page = await browserRead();
  return { clicked: res.label || targetRef || targetSelector, page };
}

export async function browserType(
  ref: string | undefined,
  selector: string | undefined,
  text: string,
  clear = true,
  submit = false,
  signal?: AbortSignal,
): Promise<{ typed: string; page: BrowserPageData }> {
  const wc = ensureAgentBrowser();
  const targetRef = (ref ?? '').trim();
  const targetSelector = (selector ?? '').trim();
  if (!targetRef && !targetSelector) throw new Error('Give ref (e.g. "b2") or a CSS selector.');

  const script = [
    '((ref, sel, value, doClear) => {',
    '  const el = ref ? document.querySelector("[data-autonomous-ref=\\"" + CSS.escape(ref) + "\\"]") : document.querySelector(sel);',
    '  if (!el) return { ok: false, error: "Element not found: " + (ref || sel) };',
    '  el.scrollIntoView({ block: "center", inline: "center" });',
    '  if (typeof el.focus === "function") el.focus();',
    '  const tag = el.tagName.toLowerCase();',
    '  if (tag === "input" || tag === "textarea") {',
    '    const proto = tag === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;',
    '    const desc = Object.getOwnPropertyDescriptor(proto, "value");',
    '    const next = doClear ? value : (el.value || "") + value;',
    '    if (desc && desc.set) desc.set.call(el, next);',
    '    else el.value = next;',
    '    el.dispatchEvent(new Event("input", { bubbles: true }));',
    '    el.dispatchEvent(new Event("change", { bubbles: true }));',
    '  } else if (el.isContentEditable) {',
    '    el.textContent = doClear ? value : (el.textContent || "") + value;',
    '    el.dispatchEvent(new Event("input", { bubbles: true }));',
    '  } else {',
    '    return { ok: false, error: "Element is not editable: " + tag };',
    '  }',
    '  const label = (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name") || tag).slice(0, 60);',
    '  return { ok: true, label };',
    '})(' + JSON.stringify(targetRef) + ', ' + JSON.stringify(targetSelector) + ', ' + JSON.stringify(text) + ', ' + JSON.stringify(clear) + ')',
  ].join('\n');

  const res = (await wc.executeJavaScript(script, true)) as { ok: boolean; error?: string; label?: string };
  if (!res.ok) throw new Error(res.error || 'Could not type into element.');

  if (submit) {
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    wc.sendInputEvent({ type: 'char', keyCode: 'Return' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await sleep(450, signal);
    if (wc.isLoading()) await waitForLoad(wc, 15000, signal);
  } else {
    await sleep(150, signal);
  }
  broadcastState();
  const page = await browserRead();
  return { typed: res.label || targetRef || targetSelector, page };
}

export async function browserScroll(direction: 'down' | 'up' | 'top' | 'bottom', amount?: number): Promise<{ y: number; maxY: number }> {
  const wc = ensureAgentBrowser();
  const px = typeof amount === 'number' && Number.isFinite(amount) && amount > 0 ? Math.round(amount) : 600;
  const script = [
    '((dir, amt) => {',
    '  const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);',
    '  if (dir === "top") window.scrollTo(0, 0);',
    '  else if (dir === "bottom") window.scrollTo(0, maxY);',
    '  else if (dir === "up") window.scrollBy(0, -amt);',
    '  else window.scrollBy(0, amt);',
    '  return { y: Math.round(window.scrollY), maxY: Math.round(maxY) };',
    '})(' + JSON.stringify(direction) + ', ' + JSON.stringify(px) + ')',
  ].join('\n');
  return (await wc.executeJavaScript(script, true)) as { y: number; maxY: number };
}

export async function captureBrowserPage(): Promise<BrowserShot> {
  const wc = ensureAgentBrowser();
  const image = await wc.capturePage();
  if (image.isEmpty()) throw new Error('The browser page image was empty.');
  const size = image.getSize();
  const ratio = Math.min(1, MAX_SHOT_EDGE / Math.max(size.width, size.height, 1));
  const width = Math.max(1, Math.round(size.width * ratio));
  const height = Math.max(1, Math.round(size.height * ratio));
  const full = ratio < 1 ? image.resize({ width, height, quality: 'good' }) : image;
  const thumbHeight = Math.max(1, Math.round((THUMB_WIDTH * height) / width));
  const thumb = full.resize({ width: THUMB_WIDTH, height: thumbHeight, quality: 'good' });
  return {
    dataUrl: 'data:image/jpeg;base64,' + full.toJPEG(70).toString('base64'),
    thumb: 'data:image/jpeg;base64,' + thumb.toJPEG(60).toString('base64'),
    width,
    height,
  };
}
