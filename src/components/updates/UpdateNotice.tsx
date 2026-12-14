import { useState } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useUpdates } from '@/store/updateStore';

/** Small dismissible card in the corner of the main window when an update is ready or available. */
export default function UpdateNotice() {
  const { t } = useTranslation();
  const state = useUpdates((s) => s.state);
  const [dismissed, setDismissed] = useState('');
  const [failed, setFailed] = useState(false);

  if (!state || (state.phase !== 'ready' && state.phase !== 'available')) return null;
  const key = `${state.phase}:${state.latestVersion ?? ''}`;
  if (dismissed === key) return null;

  const ready = state.phase === 'ready';
  const version = state.latestVersion ?? '';

  const act = async () => {
    setFailed(false);
    const api = window.electronAPI?.updates;
    if (!api) return;
    if (ready) {
      const result = await api.install();
      if (!result.ok) setFailed(true);
    } else {
      await api.openRelease();
    }
  };

  return (
    <div
      role="status"
      className="glass-bubble-assistant fixed end-4 top-14 z-50 flex max-w-[20rem] items-center gap-2.5 rounded-xl py-2 ps-3 pe-2 text-xs text-text-primary shadow-lg shadow-black/40"
    >
      <span className="min-w-0 flex-1 leading-snug">
        {ready ? t('updates.noticeReady', { version }) : t('updates.noticeAvailable', { version })}
        {failed ? <span className="block text-amber-200">{t('updates.installFailed')}</span> : null}
      </span>
      <button
        type="button"
        onClick={() => void act()}
        className="flex shrink-0 items-center gap-1.5 rounded-lg bg-gradient-to-r from-accent-purple to-accent-blue px-2.5 py-1 font-semibold text-white transition hover:brightness-110"
      >
        {ready ? <RefreshCw size={12} strokeWidth={2} aria-hidden /> : <Download size={12} strokeWidth={2} aria-hidden />}
        {ready ? t('updates.restart') : t('updates.download')}
      </button>
      <button
        type="button"
        onClick={() => setDismissed(key)}
        aria-label={t('updates.dismiss')}
        title={t('updates.dismiss')}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-muted transition hover:bg-white/10 hover:text-text-primary"
      >
        <X size={13} strokeWidth={1.8} aria-hidden />
      </button>
    </div>
  );
}
