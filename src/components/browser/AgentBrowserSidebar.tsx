import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Globe, Loader2, RotateCw, SquareTerminal, X } from 'lucide-react';
import AgentTerminalTab from '@/components/browser/AgentTerminalTab';
import { useTranslation } from 'react-i18next';
import BorderToggle from '@/components/ui/BorderToggle';

const OPEN_KEY = 'autonomous.browserPanel.open';
const WIDTH_KEY = 'autonomous.browserPanel.width';
const TAB_KEY = 'autonomous.browserPanel.tab';

type PanelTab = 'browser' | 'terminal';

function readStoredTab(): PanelTab {
  try {
    return localStorage.getItem(TAB_KEY) === 'terminal' ? 'terminal' : 'browser';
  } catch {
    return 'browser';
  }
}
const DEFAULT_WIDTH = 480;
const MIN_WIDTH = 320;
const MAX_RATIO = 0.6;
/** Keep at least this much room for the chat area next to the browser panel. */
const MIN_MAIN_WIDTH = 280;

type AgentBrowserState = Awaited<ReturnType<NonNullable<NonNullable<Window['electronAPI']>['browser']>['status']>>;

function readStoredOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function readStoredWidth(): number {
  try {
    const value = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(value) && value >= MIN_WIDTH ? value : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

function clampWidth(width: number, rowWidth: number): number {
  const max = Math.max(MIN_WIDTH, Math.min(Math.round(rowWidth * MAX_RATIO), rowWidth - MIN_MAIN_WIDTH));
  return Math.round(Math.min(Math.max(width, MIN_WIDTH), max));
}

function isValidIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function resolveOmniboxInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === 'about:blank') return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/\s/.test(trimmed)) {
    return 'https://www.google.com/search?q=' + encodeURIComponent(trimmed);
  }
  if (/^localhost(:\d{1,5})?([/?#].*)?$/i.test(trimmed)) {
    return 'http://' + trimmed;
  }
  if (/^\[[0-9a-fA-F:]+\](:\d{1,5})?([/?#].*)?$/.test(trimmed)) {
    return 'http://' + trimmed;
  }
  const authority = trimmed.split(/[/?#]/, 1)[0];
  const portMatch = authority.match(/^([^:]+):(\d{1,5})$/);
  const host = portMatch ? portMatch[1] : authority;
  const port = portMatch ? Number(portMatch[2]) : null;
  if (port !== null && (port < 1 || port > 65535)) {
    return 'https://www.google.com/search?q=' + encodeURIComponent(trimmed);
  }
  if (isValidIpv4(host)) {
    return 'http://' + trimmed;
  }
  if (host.includes('.') && !host.startsWith('.') && !host.endsWith('.') && !host.includes('..')) {
    const labels = host.split('.');
    const tld = labels[labels.length - 1];
    const validLabels = labels.every((l) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(l));
    const validTld = /^[a-zA-Z]{2,}$/.test(tld) || /^xn--[a-zA-Z0-9-]{2,}$/i.test(tld);
    if (validLabels && validTld) {
      return 'https://' + trimmed;
    }
  }
  return 'https://www.google.com/search?q=' + encodeURIComponent(trimmed);
}

const EMPTY_STATE: AgentBrowserState = { open: false, visible: false, url: '', title: '', canGoBack: false, canGoForward: false, loading: false };

/**
 * Docked Agent Browser panel on the physical right side of the main window.
 * The page itself is a native WebContentsView placed by the main process over the viewport placeholder.
 */
export default function AgentBrowserSidebar() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(readStoredOpen);
  const [width, setWidth] = useState(readStoredWidth);
  const [rowWidth, setRowWidth] = useState(() => window.innerWidth);
  const [dragging, setDragging] = useState(false);
  const [state, setState] = useState<AgentBrowserState>(EMPTY_STATE);
  const [draft, setDraft] = useState<string | null>(null);
  const [tab, setTab] = useState<PanelTab>(readStoredTab);
  const browserShown = open && tab === 'browser';
  const rootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);
  const lastSent = useRef('');

  const effectiveWidth = clampWidth(width, rowWidth);

  // Remember the last open/collapsed state and active tab.
  useEffect(() => {
    store(OPEN_KEY, open ? '1' : '0');
  }, [open]);
  useEffect(() => {
    store(TAB_KEY, tab);
  }, [tab]);

  // Track the row width so the panel never squeezes the chat area.
  useEffect(() => {
    const row = rootRef.current?.parentElement;
    if (!row) return;
    const update = () => setRowWidth(row.getBoundingClientRect().width || window.innerWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);

  // browser_show asks the renderer to expand the panel.
  useEffect(() => {
    const api = window.electronAPI?.browser;
    if (!api) return;
    void api.status().then((s) => s && setState(s)).catch(() => undefined);
    const offState = api.onState((s) => s && setState(s));
    const offOpen = api.onRequestOpen(() => {
      setOpen(true);
      setTab('browser');
    });
    return () => {
      offState();
      offOpen();
    };
  }, []);

  // terminal_show asks the renderer to expand the panel on the Terminal tab.
  useEffect(() => {
    const api = window.electronAPI?.terminal;
    if (!api) return;
    return api.onRequestOpen(() => {
      setOpen(true);
      setTab('terminal');
    });
  }, []);

  // Report the viewport rectangle to the main process so the native page view lines up exactly.
  const report = useCallback(() => {
    const api = window.electronAPI?.browser;
    if (!api) return;
    const el = viewportRef.current;
    let payload = { x: 0, y: 0, width: 0, height: 0, visible: false, dragging: false };
    if (browserShown && el) {
      const rect = el.getBoundingClientRect();
      payload = {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        visible: rect.width > 0 && rect.height > 0,
        dragging,
      };
    }
    const key = JSON.stringify(payload);
    if (key === lastSent.current) return;
    lastSent.current = key;
    void api.setBounds(payload).catch(() => undefined);
  }, [browserShown, dragging]);

  useLayoutEffect(() => {
    report();
    const el = viewportRef.current;
    const observer = new ResizeObserver(report);
    if (el) observer.observe(el);
    window.addEventListener('resize', report);
    // Catch layout shifts that do not resize the viewport itself (e.g. the left sidebar animating).
    const interval = window.setInterval(report, 250);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', report);
      window.clearInterval(interval);
    };
  }, [report, effectiveWidth]);

  // Hide the native view if this panel unmounts.
  useEffect(() => {
    return () => {
      void window.electronAPI?.browser?.setBounds({ x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => undefined);
    };
  }, []);

  const action = (name: string, url?: string) => {
    void window.electronAPI?.browser?.toolbarAction(name, url).then((s) => s && setState(s)).catch(() => undefined);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const target = resolveOmniboxInput(draft ?? '');
    if (target) action('navigate', target);
    setDraft(null);
    (document.activeElement as HTMLElement | null)?.blur();
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !open) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startWidth: effectiveWidth };
    setDragging(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    // The panel is on the physical right, so dragging left widens it.
    setWidth(clampWidth(drag.current.startWidth + (drag.current.startX - event.clientX), rowWidth));
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    store(WIDTH_KEY, String(effectiveWidth));
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  };

  const shownUrl = state.url && state.url !== 'about:blank' ? state.url : '';
  const toggleLabel = open ? t('browserPanel.collapse') : t('browserPanel.expand');
  const navButton =
    'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-text-muted transition hover:bg-white/10 hover:text-text-primary disabled:pointer-events-none disabled:opacity-35';

  return (
    <div
      ref={rootRef}
      className={`relative h-full shrink-0 ${dragging ? '' : 'transition-[width] duration-300 ease-in-out'}`}
      style={{ width: open ? effectiveWidth : 0 }}
    >
      {/* Sits on the divider, fully on the main-area side so the native page view never covers it. */}
      <BorderToggle label={toggleLabel} expanded={open} onClick={() => setOpen((v) => !v)} className="right-full mr-1.5">
        {open ? <ChevronRight size={14} strokeWidth={2} aria-hidden /> : <ChevronLeft size={14} strokeWidth={2} aria-hidden />}
      </BorderToggle>

      <div className="h-full w-full overflow-hidden">
        <aside
          dir="ltr"
          aria-hidden={!open}
          className="flex h-full min-h-0 flex-col border-l border-white/10 bg-[#0e0e16]/80 backdrop-blur-xl"
          style={{ width: effectiveWidth }}
        >
          <div role="tablist" className="flex h-9 shrink-0 items-center gap-1 border-b border-white/10 px-2">
            {(['browser', 'terminal'] as PanelTab[]).map((id) => {
              const selected = tab === id;
              const Icon = id === 'browser' ? Globe : SquareTerminal;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setTab(id)}
                  className={`flex h-6 items-center gap-1.5 rounded-md px-2 text-[12px] transition ${
                    selected ? 'bg-white/10 text-text-primary' : 'text-text-muted hover:bg-white/5 hover:text-text-primary'
                  }`}
                >
                  <Icon size={13} strokeWidth={1.8} aria-hidden />
                  {t(id === 'browser' ? 'browserPanel.tabBrowser' : 'terminalPanel.tabTerminal')}
                </button>
              );
            })}
          </div>
          {tab === 'browser' ? (
          <>
          <div className="flex h-11 shrink-0 items-center gap-1 border-b border-white/10 px-2">
            <button type="button" className={navButton} disabled={!state.canGoBack} onClick={() => action('back')} aria-label={t('browserPanel.back')} title={t('browserPanel.back')}>
              <ArrowLeft size={15} strokeWidth={1.8} aria-hidden />
            </button>
            <button type="button" className={navButton} disabled={!state.canGoForward} onClick={() => action('forward')} aria-label={t('browserPanel.forward')} title={t('browserPanel.forward')}>
              <ArrowRight size={15} strokeWidth={1.8} aria-hidden />
            </button>
            <button type="button" className={navButton} onClick={() => action('reload')} aria-label={state.loading ? t('browserPanel.stop') : t('browserPanel.reload')} title={state.loading ? t('browserPanel.stop') : t('browserPanel.reload')}>
              {state.loading ? <X size={15} strokeWidth={1.8} aria-hidden /> : <RotateCw size={14} strokeWidth={1.8} aria-hidden />}
            </button>
            <form onSubmit={submit} className="relative ms-1 flex min-w-0 flex-1 items-center">
              <Globe size={13} strokeWidth={1.8} aria-hidden className="pointer-events-none absolute left-2.5 text-text-muted/70" />
              <input
                type="text"
                dir="ltr"
                spellCheck={false}
                autoComplete="off"
                value={draft ?? shownUrl}
                placeholder={state.title && shownUrl ? state.title : t('browserPanel.urlPlaceholder')}
                onChange={(event) => setDraft(event.target.value)}
                onFocus={(event) => {
                  setDraft(shownUrl);
                  const input = event.currentTarget;
                  requestAnimationFrame(() => input.select());
                }}
                onBlur={() => setDraft(null)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setDraft(null);
                    event.currentTarget.blur();
                  }
                }}
                aria-label={t('browserPanel.urlPlaceholder')}
                className="h-7 w-full min-w-0 rounded-full border border-white/10 bg-black/30 pl-7 pr-7 text-[12.5px] text-text-primary outline-none transition placeholder:text-text-muted/60 focus:border-accent-purple/70 focus:bg-black/40"
              />
              {state.loading ? (
                <Loader2 size={13} strokeWidth={2} aria-hidden className="pointer-events-none absolute right-2.5 animate-spin text-accent-purple" />
              ) : null}
            </form>
          </div>
          {state.loading ? <div className="h-0.5 w-full shrink-0 overflow-hidden bg-accent-purple/15"><div className="h-full w-1/3 animate-pulse bg-accent-purple/80" /></div> : <div className="h-0.5 shrink-0" />}
          {/* Viewport placeholder: the native page view is drawn exactly over this box. */}
          <div ref={viewportRef} className="min-h-0 flex-1 bg-white/[0.02]" />
          </>
          ) : (
            <AgentTerminalTab active={open && tab === 'terminal'} />
          )}
        </aside>
      </div>

      {open ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('browserPanel.resize')}
          title={t('sidebar.resizeHint')}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={() => {
            setWidth(DEFAULT_WIDTH);
            store(WIDTH_KEY, String(DEFAULT_WIDTH));
          }}
          className={`group absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize touch-none ${dragging ? 'bg-accent-purple/30' : ''}`}
        >
          <div className={`mx-auto h-full w-px transition ${dragging ? 'bg-accent-purple/70' : 'bg-transparent group-hover:bg-accent-purple/50'}`} />
        </div>
      ) : null}

      {/* While resizing, a transparent overlay keeps pointer events away from the native page view. */}
      {dragging ? <div className="fixed inset-0 z-50 cursor-col-resize" /> : null}
    </div>
  );
}
