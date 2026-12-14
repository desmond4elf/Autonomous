import { useEffect, useState } from 'react';
import { Brain, Briefcase, Folder, FolderOpen, X } from 'lucide-react';
import PermissionSelect from '@/components/input/PermissionSelect';
import { chooseFolder } from '@/lib/runChat';
import { useTranslation } from 'react-i18next';
import { useChat, type ChatSession } from '@/store/chatStore';
import { useSettings } from '@/store/settingsStore';

/** Left side of the composer toolbar: work mode, working folder and permission level. */
export default function ComposerToolbar() {
  const sessions = useChat((state) => state.sessions);
  const activeSessionId = useChat((state) => state.activeSessionId);
  const activeRun = useChat((state) => state.activeRun);
  const session = sessions.find((item) => item.id === activeSessionId) ?? null;
  if (!session) return <div className="flex min-w-0 items-center"><DeepThinkingToggle /></div>;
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
  return (
    <button
      type="button"
      onClick={() => setDeepThinking(!on)}
      aria-pressed={on}
      aria-label={t('thinking.label')}
      title={on ? t('thinking.onHint') : t('thinking.offHint')}
      className={`flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 transition ${on ? 'bg-accent-purple/20 text-accent-purple ring-1 ring-accent-purple/40' : 'text-text-muted hover:bg-white/[0.06] hover:text-text-primary'}`}
    >
      <Brain size={15} strokeWidth={1.8} aria-hidden />
      <span className="text-[11px] font-medium">{t('thinking.label')}</span>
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
      await chooseFolder(session.id, directory);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('input.pickerFailed'));
    } finally {
      setBusy(false);
    }
  };

  const toggle = () => {
    const next = !on;
    setWorkMode(session.id, next);
    if (next && !directory) void pick();
  };

  const name = directory ? directory.split(/[\\/]/).filter(Boolean).pop() || directory : '';

  return (
    <div className="relative flex min-w-0 items-center gap-2">
      <button
        type="button"
        onClick={toggle}
        disabled={disabled}
        aria-pressed={on}
        aria-label={t('work.toggle')}
        title={on ? t('work.onHint') : t('work.offHint')}
        className={`flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-full transition disabled:opacity-50 ${
          on
            ? 'bg-accent-blue/20 px-2.5 text-accent-blue ring-1 ring-accent-blue/40'
            : 'w-7 text-text-muted hover:bg-white/[0.06] hover:text-text-primary'
        }`}
      >
        <Briefcase size={15} strokeWidth={1.8} aria-hidden />
        {on ? <span className="text-[11px] font-medium">{t('work.label')}</span> : null}
      </button>
      {on ? (
        <div
          className={`flex h-7 min-w-0 items-center rounded-full transition ${
            directory ? 'bg-white/[0.05] text-text-primary' : 'text-amber-100 ring-1 ring-amber-300/40'
          }`}
        >
          <button
            type="button"
            onClick={() => void pick()}
            disabled={busy || disabled}
            aria-label={directory ? t('work.folderHint', { path: directory }) : t('work.chooseFolder')}
            title={directory ? t('work.folderHint', { path: directory }) : t('work.chooseFolder')}
            className={`flex h-7 min-w-0 items-center gap-1.5 rounded-full text-xs transition hover:bg-white/[0.06] disabled:opacity-50 ${
              directory ? 'ps-2 pe-1 text-text-muted hover:text-text-primary' : 'px-2.5'
            }`}
          >
            {directory ? (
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
          {directory ? (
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
      {on ? <PermissionSelect session={session} disabled={disabled} /> : null}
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
