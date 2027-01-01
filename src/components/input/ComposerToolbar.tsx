import { useEffect, useState } from 'react';
import { Brain, Briefcase, Lock, Folder, FolderOpen, X } from 'lucide-react';
import PermissionSelect from '@/components/input/PermissionSelect';
import { chooseFolder } from '@/lib/runChat';
import { useTranslation } from 'react-i18next';
import { useThinkingOffSupported } from '@/lib/thinkingSupport';
import { useChat, type ChatSession } from '@/store/chatStore';
import { useSettings } from '@/store/settingsStore';

const NO_SESSION: ChatSession = { id: '', title: 'New Chat', messages: [], createdAt: 0, updatedAt: 0, workMode: false };

/** Left side of the composer toolbar: work mode, working folder and permission level. */
export default function ComposerToolbar() {
  const sessions = useChat((state) => state.sessions);
  const activeSessionId = useChat((state) => state.activeSessionId);
  const activeRun = useChat((state) => state.activeRun);
  const session = sessions.find((item) => item.id === activeSessionId) ?? null;
  if (!session) return (
    <div className="flex min-w-0 items-center gap-2">
      <PermissionSelect session={NO_SESSION} disabled={false} />
      <DeepThinkingToggle />
    </div>
  );
  const runningHere = activeRun !== null && activeRun.sessionId === session.id;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <WorkModeControls session={session} disabled={runningHere} />
      <DeepThinkingToggle />
    </div>
  );
}

/** Global Deep thinking switch (persisted, default on). Off asks the provider to skip reasoning. */
export function DeepThinkingToggle() {
  const { t } = useTranslation();
  const on = useSettings((state) => state.deepThinking !== false);
  const setDeepThinking = useSettings((state) => state.setDeepThinking);
  const canTurnOff = useThinkingOffSupported();
  if (!canTurnOff) return null;
  return (
    <button
      type="button"
      onClick={() => setDeepThinking(!on)}
      aria-pressed={on}
      aria-label={t('thinking.label')}
      title={on ? t('thinking.onHint') : t('thinking.offHint')}
      className={`group/ctl flex h-7 shrink-0 items-center justify-center rounded-full px-1.5 transition ${on ? 'bg-accent-purple/20 text-accent-purple ring-1 ring-accent-purple/40' : 'text-text-muted hover:bg-white/[0.06] hover:text-text-primary'}`}
    >
      <Brain size={15} strokeWidth={1.8} aria-hidden className="shrink-0" />
      <span className="max-w-0 overflow-hidden whitespace-nowrap text-[11px] font-medium opacity-0 transition-all duration-200 ease-out group-hover/ctl:ms-1.5 group-hover/ctl:max-w-[12rem] group-hover/ctl:opacity-100 group-focus-visible/ctl:ms-1.5 group-focus-visible/ctl:max-w-[12rem] group-focus-visible/ctl:opacity-100">{t('thinking.label')}</span>
    </button>
  );
}

export function WorkModeControls({ session, disabled }: { session: ChatSession; disabled: boolean }) {
  const { t } = useTranslation();
  const setWorkMode = useChat((state) => state.setWorkMode);
  const setWorkingDirectory = useChat((state) => state.setWorkingDirectory);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const directory = session.workingDirectory ?? '';
  const on = Boolean(session.workMode);

  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(''), 6000);
    return () => window.clearTimeout(timer);
  }, [error]);

  const pick = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const picked = await chooseFolder(session.id, directory);
      // Cancelling the picker while Work mode has no folder turns Work mode back off,
      // so the chat is not left in Work mode with sending blocked.
      const current = useChat.getState().sessions.find((item) => item.id === session.id);
      if (!picked && current && !current.workingDirectory) {
        setWorkMode(session.id, false);
      }
    } catch (err) {
      const current = useChat.getState().sessions.find((item) => item.id === session.id);
      if (current && !current.workingDirectory) setWorkMode(session.id, false);
      setError(err instanceof Error ? err.message : t('input.pickerFailed'));
    } finally {
      setBusy(false);
    }
  };

  // Once Work mode is on and the chat has messages, it stays on for this chat.
  const locked = on && session.messages.length > 0;
  const folderLocked = locked && Boolean(directory);
  const toggle = async () => {
    if (locked || busy) return;
    if (on) {
      setWorkMode(session.id, false);
      return;
    }
    if (directory) {
      setWorkMode(session.id, true);
      return;
    }
    // Without a folder, stay in Chat mode until the user picks one.
    setBusy(true);
    setError('');
    try {
      const picked = await chooseFolder(session.id, '');
      const current = useChat.getState().sessions.find((item) => item.id === session.id);
      if (current) setWorkMode(session.id, Boolean(picked && current.workingDirectory));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('input.pickerFailed'));
    } finally {
      setBusy(false);
    }
  };

  const name = directory ? directory.split(/[\\/]/).filter(Boolean).pop() || directory : '';

  return (
    <div className="relative flex min-w-0 items-center gap-2">
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={disabled || busy}
        aria-pressed={on}
        aria-disabled={locked || undefined}
        aria-label={t('work.toggle')}
        title={locked ? t('work.locked') : on ? t('work.onHint') : t('work.offHint')}
        className={`group/ctl flex h-7 shrink-0 items-center justify-center rounded-full px-1.5 transition disabled:opacity-50 ${locked ? 'cursor-default' : ''} ${
          on
            ? 'bg-accent-blue/20 text-accent-blue ring-1 ring-accent-blue/40'
            : 'text-text-muted hover:bg-white/[0.06] hover:text-text-primary'
        }`}
      >
        {locked ? <Lock size={13} strokeWidth={1.8} aria-hidden className="shrink-0" /> : <Briefcase size={15} strokeWidth={1.8} aria-hidden className="shrink-0" />}
        <span
          className={
            on
              ? 'max-w-0 overflow-hidden whitespace-nowrap text-[11px] font-medium opacity-0 transition-all duration-200 ease-out group-hover/ctl:ms-1.5 group-hover/ctl:max-w-[12rem] group-hover/ctl:opacity-100 group-focus-visible/ctl:ms-1.5 group-focus-visible/ctl:max-w-[12rem] group-focus-visible/ctl:opacity-100'
              : 'ms-1.5 max-w-[12rem] overflow-hidden whitespace-nowrap text-[11px] font-medium opacity-100 transition-all duration-200 ease-out'
          }
        >
          {on ? t('work.label') : t('work.toggle')}
        </span>
      </button>
      {on ? (
        <div
          className={`flex h-7 min-w-0 items-center rounded-full transition ${
            directory ? 'bg-white/[0.05] text-text-primary' : 'bg-red-500/10 text-red-300 ring-1 ring-red-400/70'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              if (folderLocked) {
                void window.electronAPI?.openFolder?.(directory);
                return;
              }
              void pick();
            }}
            disabled={busy || (disabled && !folderLocked)}
            aria-label={folderLocked ? t('work.folderLocked', { path: directory }) : directory ? t('work.folderHint', { path: directory }) : t('work.folderRequired')}
            title={folderLocked ? t('work.folderLocked', { path: directory }) : directory ? t('work.folderHint', { path: directory }) : t('work.folderRequired')}
            className={`flex h-7 min-w-0 items-center gap-1.5 rounded-full text-xs transition hover:bg-white/[0.06] disabled:opacity-50 ${
              directory ? 'ps-2 pe-1 text-text-muted hover:text-text-primary' : 'px-2.5'
            }`}
          >
            {folderLocked ? (
              <Lock size={12} strokeWidth={1.8} aria-hidden className="shrink-0" />
            ) : directory ? (
              <FolderOpen size={14} strokeWidth={1.8} aria-hidden className="shrink-0" />
            ) : (
              <Folder size={14} strokeWidth={1.8} aria-hidden className="shrink-0" />
            )}
            {directory ? (
              <span className="max-w-[120px] truncate text-[11px]" dir="ltr">
                {name}
              </span>
            ) : (
              <span className="text-[11px]">{t('work.setFolder')}</span>
            )}
          </button>
          {directory && !folderLocked ? (
            <button
              type="button"
              onClick={() => setWorkingDirectory(session.id, '')}
              disabled={disabled}
              aria-label={t('work.clearFolder')}
              title={t('work.clearFolder')}
              className="me-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-text-muted transition hover:bg-white/10 hover:text-text-primary disabled:opacity-50"
            >
              <X size={12} strokeWidth={1.8} aria-hidden />
            </button>
          ) : null}
        </div>
      ) : null}
      {/* Access level applies in both Chat mode and Work mode. */}
      <PermissionSelect session={session} disabled={false} />
      {error ? (
        <div
          role="alert"
          className="absolute bottom-full start-0 z-50 mb-2 w-72 rounded-xl border border-amber-300/30 bg-[#1a1622] p-2.5 text-xs leading-relaxed text-amber-100 shadow-2xl"
        >
          {error}
        </div>
      ) : null}
    </div>
  );
}
