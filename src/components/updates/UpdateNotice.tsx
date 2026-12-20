import { useState } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useUpdates } from '@/store/updateStore';
import { useSettings } from '@/store/settingsStore';

/** Phases in which an update is waiting: found, downloading, or downloaded and not installed yet. */
export function updatePending(phase: string | undefined): boolean {
  return phase === 'available' || phase === 'downloading' || phase === 'ready';
}

/** Small dismissible card in the corner of the main window when an update is available, downloading or ready. */
export default function UpdateNotice() {
  const { t } = useTranslation();
  const state = useUpdates((s) => s.state);
  const [dismissed, setDismissed] = useState('');
  const [failed, setFailed] = useState(false);
  // Inside Settings, the General tab's Updates section is the only place that shows update status.
  const settingsOpen = useSettings((s) => s.panel === 'settings');

  if (settingsOpen || !state || state.mode === 'dev' || !updatePending(state.phase)) return null;
  const key = state.latestVersion ?? '';
  if (dismissed === key) return null;

  const ready = state.phase === 'ready';
  const downloading = state.phase === 'downloading';
  const version = state.latestVersion ?? '';
  const percent = state.progress;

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

  // Inno and Squirrel install only when the user clicks Install; macOS and Linux open the download.
  const canInstall = ready && state.mode !== 'manual';
  const showDownload = !ready && !downloading && state.mode !== 'inno' && state.mode !== 'squirrel';

  return (
    <div
      role="status"
      aria-live="polite"
      className="glass-bubble-assistant fixed end-4 top-14 z-50 flex w-[20rem] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-xl py-2.5 ps-3 pe-2 text-xs text-text-primary shadow-lg shadow-black/40"
    >
      <div className="flex items-center gap-2.5">
        <span className="min-w-0 flex-1 leading-snug">
          {ready ? t('updates.noticeReady', { version }) : t('updates.noticeAvailable', { version })}
          {downloading ? (
            <span className="block text-text-muted">
              {percent === null ? t('updates.statusDownloadingUnknown', { version }) : t('updates.statusDownloading', { version, percent })}
            </span>
          ) : null}
          {failed ? <span className="block text-amber-200">{t('updates.installFailed')}</span> : null}
        </span>
        {canInstall || showDownload ? (
          <button
            type="button"
            onClick={() => void act()}
            className="flex shrink-0 items-center gap-1.5 rounded-lg bg-gradient-to-r from-accent-purple to-accent-blue px-2.5 py-1 font-semibold text-white transition hover:brightness-110"
          >
            {canInstall ? <RefreshCw size={12} strokeWidth={2} aria-hidden /> : <Download size={12} strokeWidth={2} aria-hidden />}
            {canInstall ? t('updates.install') : t('updates.download')}
          </button>
        ) : null}
        {canInstall ? (
          <button
            type="button"
            onClick={() => setDismissed(key)}
            className="shrink-0 rounded-lg px-2 py-1 font-medium text-text-muted transition hover:bg-white/10 hover:text-text-primary"
          >
            {t('updates.later')}
          </button>
        ) : null}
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
      {downloading && percent !== null ? (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="me-1 h-1.5 overflow-hidden rounded-full bg-white/10"
        >
          <div className="h-full rounded-full bg-gradient-to-r from-accent-purple to-accent-blue transition-[width]" style={{ width: percent + '%' }} />
        </div>
      ) : null}
    </div>
  );
}
