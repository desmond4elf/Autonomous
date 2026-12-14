import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { isEmpty, sortBy, trim } from 'lodash-es';
import { MessageSquare, Monitor, PanelLeftClose, Plus, PanelLeftOpen, Settings, Trash, Workflow } from 'lucide-react';
import { SIDEBAR_RAIL_WIDTH } from '@/store/settingsStore';
import { useChat, type ChatSession } from '@/store/chatStore';
import { useSettings } from '@/store/settingsStore';
import { useComputer } from '@/store/computerUseStore';
import { useTranslation } from 'react-i18next';
import { useUpdates } from '@/store/updateStore';
import { updatePending } from '@/components/updates/UpdateNotice';

interface DateGroup {
  key: string;
  label: string;
  sessions: ChatSession[];
}

function startOfDay(time: number): number {
  const d = new Date(time);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function dateLabel(time: number, now: number, locale: string, t: (key: string) => string): string {
  const day = 24 * 60 * 60 * 1000;
  const diff = Math.round((startOfDay(now) - startOfDay(time)) / day);
  if (diff <= 0) return t('sidebar.today');
  if (diff === 1) return t('sidebar.yesterday');
  const date = new Date(time);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

function groupByDate(sessions: ChatSession[], locale: string, t: (key: string) => string): DateGroup[] {
  const now = Date.now();
  const groups: DateGroup[] = [];
  for (const session of sessions) {
    const stamp = session.updatedAt || session.createdAt || now;
    const key = String(startOfDay(stamp));
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.sessions.push(session);
    else groups.push({ key, label: dateLabel(stamp, now, locale, t), sessions: [session] });
  }
  return groups;
}

export default function ChatSidebar({ collapsed = false, width }: { collapsed?: boolean; width?: number }) {
  const { t, i18n } = useTranslation();
  const updatePhase = useUpdates((state) => state.state?.phase);
  const updateBadge = updatePending(updatePhase);
  const sessions = useChat((state) => state.sessions);
  const activeSessionId = useChat((state) => state.activeSessionId);
  const createSession = useChat((state) => state.createSession);
  const deleteSession = useChat((state) => state.deleteSession);
  const renameSession = useChat((state) => state.renameSession);
  const setActiveSession = useChat((state) => state.setActiveSession);
  const panel = useSettings((state) => state.panel);
  const showChat = useSettings((state) => state.showChat);
  const showSettings = useSettings((state) => state.showSettings);
  const showWorkflows = useSettings((state) => state.showWorkflows);
  const toggleSidebar = useSettings((state) => state.toggleSidebar);
  const [editingId, setEditingId] = useState<string | null>(null);
  const version = useAppVersion();
  const ordered = sortBy(sessions, (session) => -(session.updatedAt || session.createdAt || 0));
  const groups = groupByDate(ordered, i18n.language === 'fa' ? 'fa-IR' : 'en-US', (key) => t(key));
  const shortcut = window.electronAPI?.platform === 'darwin' ? '⌘B' : 'Ctrl+B';

  if (collapsed) {
    return (
      <aside className="glass-panel flex h-full min-h-0 flex-col items-center gap-1 py-3" style={{ width: SIDEBAR_RAIL_WIDTH }}>
        <button
          type="button"
          onClick={() => {
            createSession();
            showChat();
          }}
          aria-label={t('sidebar.newChat')}
          title={t('sidebar.newChat')}
          className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 text-text-muted transition hover:bg-white/5 hover:text-text-primary"
        >
          <Plus size={17} strokeWidth={1.8} aria-hidden />
        </button>
        <div className="my-1 h-px w-7 bg-white/10" />
        <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto px-1">
          {ordered.map((session) => {
            const active = session.id === activeSessionId;
            return (
              <button
                key={session.id}
                type="button"
                title={session.title === 'New Chat' ? t('chat.newChat') : session.title}
                aria-label={session.title === 'New Chat' ? t('chat.newChat') : session.title}
                aria-current={active ? 'true' : undefined}
                onClick={() => {
                  setActiveSession(session.id);
                  showChat();
                }}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition ${
                  active
                    ? 'border-accent-purple/50 bg-accent-purple/20 text-accent-purple'
                    : 'border-transparent text-text-muted/70 hover:border-white/10 hover:bg-white/5 hover:text-text-primary'
                }`}
              >
                <MessageSquare size={15} strokeWidth={1.8} aria-hidden />
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => (panel === 'workflows' ? showChat() : showWorkflows())}
          aria-pressed={panel === 'workflows'}
          aria-label={t('sidebar.workflows')}
          title={t('sidebar.workflows')}
          className={`mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition ${
            panel === 'workflows'
              ? 'border-accent-purple/50 bg-accent-purple/20 text-text-primary'
              : 'border-transparent text-text-muted hover:bg-white/5 hover:text-text-primary'
          }`}
        >
          <Workflow size={17} strokeWidth={1.8} aria-hidden />
        </button>
        <ComputerUseToggle collapsed />
        <button
          type="button"
          onClick={() => (panel === 'settings' ? showChat() : showSettings())}
          aria-pressed={panel === 'settings'}
          aria-label={t('sidebar.settings')}
          title={t('sidebar.settings')}
          className={`relative mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition ${
            panel === 'settings'
              ? 'border-accent-purple/50 bg-accent-purple/20 text-text-primary'
              : 'border-white/10 text-text-muted hover:bg-white/5 hover:text-text-primary'
          }`}
        >
          <Settings size={17} strokeWidth={1.8} aria-hidden />
          {updateBadge ? (
            <span
              aria-label={t('updates.badge')}
              title={t('updates.badge')}
              className="absolute -end-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-accent-blue ring-2 ring-[#0f0d16]"
            />
          ) : null}
        </button>
        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={t('sidebar.expand')}
          title={t('sidebar.expandHint', { shortcut })}
          className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-text-muted transition hover:bg-white/5 hover:text-text-primary"
        >
          <PanelLeftOpen size={17} strokeWidth={1.8} aria-hidden className="rtl:-scale-x-100" />
        </button>
      </aside>
    );
  }

  return (
    <aside className="glass-panel flex h-full min-h-0 shrink-0 flex-col" style={{ width: width ?? 288 }}>
      <div className="flex items-center px-3 pb-1 pt-3">
        <button
          type="button"
          onClick={() => {
            createSession();
            showChat();
          }}
          aria-label={t('sidebar.newChat')}
          title={t('sidebar.newChat')}
          className="ms-auto flex h-8 items-center gap-1.5 rounded-xl border border-transparent px-3 text-sm text-text-muted transition hover:border-white/10 hover:bg-white/5 hover:text-text-primary"
        >
          <Plus size={15} strokeWidth={1.8} aria-hidden />
          {t('sidebar.chatShort')}
        </button>
      </div>
      <div className="px-3 pb-2">
        <button
          type="button"
          onClick={() => (panel === 'workflows' ? showChat() : showWorkflows())}
          aria-pressed={panel === 'workflows'}
          className={`flex w-full items-center gap-2 rounded-xl border px-3 py-1.5 text-sm transition ${
            panel === 'workflows'
              ? 'border-accent-purple/50 bg-accent-purple/20 text-text-primary'
              : 'border-transparent text-text-muted hover:border-white/10 hover:bg-white/5 hover:text-text-primary'
          }`}
        >
          <Workflow size={15} strokeWidth={1.8} aria-hidden className="text-accent-purple" />
          {t('sidebar.workflows')}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {isEmpty(ordered) ? (
          <div className="flex flex-col items-center gap-2 px-2 py-8 text-center">
            <MessageSquare size={22} strokeWidth={1.6} className="text-text-muted/60" aria-hidden />
            <p className="text-xs leading-relaxed text-text-muted">
              {t('sidebar.empty')}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {groups.map((group) => (
              <section key={group.key} className="flex flex-col gap-1">
                <h2 className="px-2 pb-0.5 pt-1 text-[10px] font-normal uppercase tracking-wider text-text-muted/50">
                  {group.label}
                </h2>
                <ul className="flex flex-col gap-1">
                  {group.sessions.map((session) => {
                    const active = session.id === activeSessionId;
                    const editing = editingId === session.id;
                    return (
                      <li key={session.id}>
                        <div
                          className={`group flex items-center gap-1 rounded-xl border px-2 py-1.5 transition ${
                            active
                              ? 'border-accent-purple/50 bg-accent-purple/20 shadow-lg shadow-accent-purple/10'
                              : 'border-transparent hover:border-white/10 hover:bg-white/5'
                          }`}
                        >
                          <MessageSquare
                            size={14}
                            strokeWidth={1.8}
                            aria-hidden
                            className={`shrink-0 ${active ? 'text-accent-purple' : 'text-text-muted/70'}`}
                          />
                          {editing ? (
                            <RenameInput
                              initial={session.title}
                              onSave={(title) => {
                                renameSession(session.id, title);
                                setEditingId(null);
                              }}
                              onCancel={() => setEditingId(null)}
                            />
                          ) : (
                            <button
                              type="button"
                              title={t('sidebar.renameHint')}
                              onClick={() => {
                                setActiveSession(session.id);
                                showChat();
                              }}
                              onDoubleClick={() => setEditingId(session.id)}
                              className="min-w-0 flex-1 truncate px-1 py-0.5 text-start text-sm text-text-primary"
                            >
                              <span dir="auto">{session.title === 'New Chat' ? t('chat.newChat') : session.title}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label={t('sidebar.deleteNamed', { title: session.title === 'New Chat' ? t('chat.newChat') : session.title })}
                            title={t('sidebar.deleteChat')}
                            onClick={() => deleteSession(session.id)}
                            className="rounded-md p-1.5 text-text-muted opacity-0 transition hover:bg-red-500/20 hover:text-red-200 focus:opacity-100 group-hover:opacity-100"
                          >
                            <Trash size={14} strokeWidth={1.8} aria-hidden />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
      <div className="shrink-0 border-t border-white/10 px-3 pt-2">
        <ComputerUseToggle />
      </div>
      <div className="flex shrink-0 items-center gap-2.5 px-3 pb-2.5 pt-1.5">
        <button
          type="button"
          onClick={() => (panel === 'settings' ? showChat() : showSettings())}
          aria-pressed={panel === 'settings'}
          aria-label={t('sidebar.settings')}
          title={t('sidebar.settings')}
          className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition ${
            panel === 'settings'
              ? 'border-accent-purple/50 bg-accent-purple/20 text-text-primary'
              : 'border-white/10 text-text-muted hover:bg-white/5 hover:text-text-primary'
          }`}
        >
          <Settings size={17} strokeWidth={1.8} aria-hidden />
          {updateBadge ? (
            <span
              aria-label={t('updates.badge')}
              title={t('updates.badge')}
              className="absolute -end-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-accent-blue ring-2 ring-[#0f0d16]"
            />
          ) : null}
        </button>
        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={t('sidebar.collapse')}
          title={t('sidebar.collapseHint', { shortcut })}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-text-muted transition hover:bg-white/5 hover:text-text-primary"
        >
          <PanelLeftClose size={17} strokeWidth={1.8} aria-hidden className="rtl:-scale-x-100" />
        </button>
        <div className="ms-auto flex min-w-0 flex-col items-end text-end text-[10px] font-light leading-tight text-text-muted/50">
          {version ? <span className="tabular-nums">v{version}</span> : null}
          <span className="truncate">{t('sidebar.poweredBy')}</span>
        </div>
      </div>
    </aside>
  );
}

let cachedVersion = '';

function useAppVersion(): string {
  const [version, setVersion] = useState(cachedVersion);
  useEffect(() => {
    if (cachedVersion || typeof window.electronAPI?.getVersion !== 'function') return;
    void window.electronAPI
      .getVersion()
      .then((value) => {
        cachedVersion = value;
        setVersion(value);
      })
      .catch(() => undefined);
  }, []);
  return version;
}

/** Sidebar toggle for computer use. Drives the same on/off state as the overlay Stop button. */
function ComputerUseToggle({ collapsed = false }: { collapsed?: boolean }) {
  const { t } = useTranslation();
  const on = useComputer((state) => state.active);
  const setActive = useComputer((state) => state.setActive);
  const unsupported = window.electronAPI?.platform !== undefined && window.electronAPI.platform !== 'win32';
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    if (busy || unsupported) return;
    setBusy(true);
    try {
      const result = on ? await window.electronAPI?.computerUse.stop() : await window.electronAPI?.computerUse.start();
      if (result && result.active !== undefined) setActive(result.active);
    } finally {
      setBusy(false);
    }
  };
  const label = t('sidebar.computerUse');
  const hint = unsupported ? t('computer.windowsOnly') : on ? t('sidebar.computerUseOn') : t('sidebar.computerUseOff');
  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={busy || unsupported}
        aria-pressed={on}
        aria-label={label}
        title={label + ' · ' + hint}
        className={`mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition disabled:opacity-40 ${
          on
            ? 'border-emerald-400/50 bg-emerald-400/15 text-emerald-300'
            : 'border-transparent text-text-muted hover:bg-white/5 hover:text-text-primary'
        }`}
      >
        <Monitor size={17} strokeWidth={1.8} aria-hidden />
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={busy || unsupported}
      aria-pressed={on}
      title={hint}
      className={`flex w-full items-center gap-2 rounded-xl border px-3 py-1.5 text-sm transition disabled:opacity-40 ${
        on
          ? 'border-emerald-400/50 bg-emerald-400/15 text-text-primary'
          : 'border-transparent text-text-muted hover:border-white/10 hover:bg-white/5 hover:text-text-primary'
      }`}
    >
      <Monitor size={15} strokeWidth={1.8} aria-hidden className={on ? 'text-emerald-300' : 'text-text-muted'} />
      <span className="truncate">{label}</span>
      <span
        aria-hidden
        className={`ms-auto h-2 w-2 shrink-0 rounded-full ${on ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]' : 'bg-white/15'}`}
      />
    </button>
  );
}

function RenameInput({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (title: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const save = () => {
    if (done.current) return;
    done.current = true;
    if (trim(value)) onSave(trim(value));
    else onCancel();
  };

  const cancel = () => {
    if (done.current) return;
    done.current = true;
    onCancel();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      save();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
  };

  return (
    <input
      ref={ref}
      dir="auto"
      value={value}
      aria-label={t('sidebar.chatTitle')}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={save}
      onClick={(event) => event.stopPropagation()}
      className="min-w-0 flex-1 rounded-md border border-accent-purple/60 bg-black/30 px-1.5 py-0.5 text-sm text-text-primary outline-none"
    />
  );
}
