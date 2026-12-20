import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { parseAnsi } from '@/components/browser/ansi';
import { Eraser, RotateCcw, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';

type TerminalEntry = { id: number; stream: 'stdout' | 'stderr' | 'input' | 'system'; text: string; time: number };
type TerminalSnapshot = {
  running: boolean;
  cwd: string;
  shell: string;
  exitCode: number | null;
  gitBranch: string | null;
  gitDirty: boolean;
  lastStatus: number | null;
  home: string;
  entries: TerminalEntry[];
  lastId: number;
};

const STREAM_CLASS: Record<TerminalEntry['stream'], string> = {
  stdout: 'text-[#d6dae8]',
  stderr: 'text-red-300',
  input: 'text-emerald-300',
  system: 'text-text-muted/80 italic',
};

type TerminalViewState = {
  running: boolean;
  cwd: string;
  shell: string;
  gitBranch: string | null;
  gitDirty: boolean;
  lastStatus: number | null;
  home: string;
};

const EMPTY_VIEW: TerminalViewState = { running: false, cwd: '', shell: '', gitBranch: null, gitDirty: false, lastStatus: null, home: '' };

function viewOf(s: Partial<TerminalViewState> & { running: boolean; cwd: string; shell: string }): TerminalViewState {
  return {
    running: s.running,
    cwd: s.cwd,
    shell: s.shell,
    gitBranch: s.gitBranch ?? null,
    gitDirty: Boolean(s.gitDirty),
    lastStatus: typeof s.lastStatus === 'number' ? s.lastStatus : null,
    home: s.home ?? '',
  };
}

/** Shortens the home folder to ~ and uses forward slashes, like an Oh My Zsh prompt. */
function shortPath(cwd: string, home: string): string {
  if (!cwd) return '';
  let value = cwd;
  const norm = (p: string) => p.replace(/[\\/]+$/, '');
  if (home) {
    const h = norm(home);
    const caseInsensitive = /^[a-zA-Z]:/.test(h);
    const a = caseInsensitive ? cwd.toLowerCase() : cwd;
    const b = caseInsensitive ? h.toLowerCase() : h;
    if (a === b) return '~';
    if (a.startsWith(b + '/') || a.startsWith(b + '\\')) value = '~' + cwd.slice(h.length);
  }
  return value.replace(/\\/g, '/');
}

/** Oh My Zsh-style prompt: ~/path git:(branch) ✗ ❯ */
function Prompt({ state, className = '' }: { state: TerminalViewState; className?: string }) {
  const failed = state.lastStatus !== null && state.lastStatus !== 0;
  return (
    <span className={`inline-flex min-w-0 items-baseline gap-1.5 whitespace-nowrap font-mono ${className}`} dir="ltr">
      <span className="truncate text-cyan-300" title={state.cwd}>
        {shortPath(state.cwd, state.home) || '~'}
      </span>
      {state.gitBranch ? (
        <span className="shrink-0 text-fuchsia-300">
          git:(<span className="text-red-300">{state.gitBranch}</span>)
          {state.gitDirty ? <span className="text-yellow-300"> ✗</span> : null}
        </span>
      ) : null}
      <span className={`shrink-0 font-semibold ${failed ? 'text-red-400' : 'text-emerald-400'}`}>❯</span>
    </span>
  );
}

/** Interactive terminal view for the shared persistent shell (also used by the agent's terminal_* tools). */
export default function AgentTerminalTab({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<TerminalEntry[]>([]);
  const [state, setState] = useState<TerminalViewState>(EMPTY_VIEW);
  const parsed = useMemo(() => entries.map((entry) => ({ entry, spans: parseAnsi(entry.text) })), [entries]);
  const [value, setValue] = useState('');
  const history = useRef<string[]>([]);
  const historyIndex = useRef<number>(-1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const stickToBottom = useRef(true);
  const lastId = useRef(0);

  const loadSnapshot = (snap: TerminalSnapshot | undefined) => {
    if (!snap) return;
    setEntries(snap.entries);
    lastId.current = snap.lastId;
    setState(viewOf(snap));
  };

  useEffect(() => {
    const api = window.electronAPI?.terminal;
    if (!api) return;
    void api.status().then(loadSnapshot).catch(() => undefined);
    const offOutput = api.onOutput((entry) => {
      if (!entry || entry.id <= lastId.current) return;
      lastId.current = entry.id;
      setEntries((prev) => {
        const next = [...prev, entry];
        return next.length > 4000 ? next.slice(-3000) : next;
      });
    });
    const offState = api.onState((s) => s && setState(viewOf(s)));
    const offCleared = api.onCleared(() => setEntries([]));
    const offReset = api.onReset(loadSnapshot);
    return () => {
      offOutput();
      offState();
      offCleared();
      offReset();
    };
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [entries, active]);

  useEffect(() => {
    if (active) inputRef.current?.focus();
  }, [active]);

  const api = () => window.electronAPI?.terminal;

  const send = () => {
    const command = value;
    if (!command.trim()) return;
    history.current = [...history.current.filter((h) => h !== command), command].slice(-200);
    historyIndex.current = -1;
    setValue('');
    stickToBottom.current = true;
    void api()?.write(command).catch(() => undefined);
  };

  const interrupt = () => {
    void api()?.interrupt().catch(() => undefined);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      send();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const list = history.current;
      if (!list.length) return;
      historyIndex.current = historyIndex.current === -1 ? list.length - 1 : Math.max(0, historyIndex.current - 1);
      setValue(list[historyIndex.current]);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      const list = history.current;
      if (historyIndex.current === -1) return;
      if (historyIndex.current >= list.length - 1) {
        historyIndex.current = -1;
        setValue('');
      } else {
        historyIndex.current += 1;
        setValue(list[historyIndex.current]);
      }
    } else if (event.key.toLowerCase() === 'c' && event.ctrlKey && !event.shiftKey && !event.altKey && value === '') {
      event.preventDefault();
      interrupt();
    } else if (event.key.toLowerCase() === 'l' && event.ctrlKey) {
      event.preventDefault();
      void api()?.clear().catch(() => undefined);
    }
  };

  const iconButton =
    'flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-muted transition hover:bg-white/10 hover:text-text-primary';

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#0a0a10]" dir="ltr">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-white/10 px-2.5 text-[11px]">
        <span className={`h-2 w-2 shrink-0 rounded-full ${state.running ? 'bg-emerald-400' : 'bg-white/25'}`} aria-hidden />
        <span className="shrink-0 font-medium text-text-primary">{state.shell || t('terminalPanel.title')}</span>
        <span className="min-w-0 flex-1 truncate text-text-muted" title={state.cwd}>
          {state.cwd}
        </span>
        <button type="button" className={iconButton} onClick={interrupt} aria-label={t('terminalPanel.interrupt')} title={t('terminalPanel.interrupt')}>
          <Square size={11} strokeWidth={2} fill="currentColor" aria-hidden />
        </button>
        <button
          type="button"
          className={iconButton}
          onClick={() => void api()?.clear().catch(() => undefined)}
          aria-label={t('terminalPanel.clear')}
          title={t('terminalPanel.clear')}
        >
          <Eraser size={13} strokeWidth={1.8} aria-hidden />
        </button>
        <button
          type="button"
          className={iconButton}
          onClick={() => {
            stickToBottom.current = true;
            void api()?.restart().then((s) => s && loadSnapshot(s)).catch(() => undefined);
          }}
          aria-label={t('terminalPanel.restart')}
          title={t('terminalPanel.restart')}
        >
          <RotateCcw size={13} strokeWidth={1.8} aria-hidden />
        </button>
      </div>
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const el = event.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        onClick={() => {
          if (!window.getSelection()?.toString()) inputRef.current?.focus();
        }}
        className="min-h-0 flex-1 select-text overflow-auto px-3 py-2 font-mono text-[12px] leading-[1.45]"
      >
        {entries.length === 0 ? (
          <div className="text-text-muted/60">{t('terminalPanel.empty')}</div>
        ) : (
          parsed.map(({ entry, spans }) => (
            <span key={entry.id} className={`whitespace-pre-wrap break-words ${STREAM_CLASS[entry.stream]}`}>
              {spans.map((span, index) => (
                <Fragment key={index}>
                  {Object.keys(span.style).length ? <span style={span.style}>{span.text}</span> : span.text}
                </Fragment>
              ))}
            </span>
          ))
        )}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
        className="flex shrink-0 items-center gap-2 border-t border-white/10 bg-black/20 px-3 py-1.5"
      >
        <Prompt state={state} className="max-w-[60%] shrink text-[12px]" />
        <input
          ref={inputRef}
          type="text"
          dir="ltr"
          spellCheck={false}
          autoComplete="off"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t('terminalPanel.placeholder')}
          aria-label={t('terminalPanel.placeholder')}
          className="h-7 min-w-0 flex-1 bg-transparent font-mono text-[12px] text-text-primary outline-none placeholder:text-text-muted/50"
        />
      </form>
    </div>
  );
}
