import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Minus, Pause, Play, Square, X } from 'lucide-react';
import logo from '@/assets/logo.png';
import ChatArea from '@/components/chat/ChatArea';
import SidebarFrame from '@/components/sidebar/SidebarFrame';
import SettingsView from '@/components/settings/SettingsView';
import WorkflowsView from '@/components/workflows/WorkflowsView';
import UpdateNotice from '@/components/updates/UpdateNotice';
import { useUpdates } from '@/store/updateStore';
import { useTranslation } from 'react-i18next';
import { useComputer } from '@/store/computerUseStore';
import { useSettings } from '@/store/settingsStore';
import { initPersistence } from '@/lib/persistence';

// The overlay window must be transparent from the first paint, before React renders.
if (window.location.hash === '#computer-indicator') document.documentElement.classList.add('computer-indicator');

export default function App() {
  if (window.location.hash === '#computer-indicator') return <ComputerUseIndicator />;
  return <MainApp />;
}

const isMac = window.electronAPI?.platform === 'darwin';

function MainApp() {
  const { t } = useTranslation();
  const panel = useSettings((state) => state.panel);
  const setActive = useComputer((state) => state.setActive);
  const autoUpdate = useSettings((state) => state.autoUpdate);
  const initUpdates = useUpdates((state) => state.init);

  useEffect(() => {
    initUpdates();
  }, [initUpdates]);

  // The main process owns the update timers; tell it the saved preference at startup and on every change.
  useEffect(() => {
    void window.electronAPI?.updates?.setAutoCheck(autoUpdate);
  }, [autoUpdate]);

  useEffect(() => {
    document.title = 'Autonomous';
    void initPersistence();
  }, []);

  useEffect(() => {
    void window.electronAPI?.computerUse.status().then((status) => {
      if (status.active) setActive(true);
    });
    return window.electronAPI?.computerUse.onChanged(setActive);
  }, [setActive]);

  return (
    <div className="app-shell relative flex h-full w-full flex-col text-text-primary">
      <header
        className={`titlebar-drag relative flex h-11 shrink-0 items-center justify-between border-b border-white/10 bg-black/20 px-4 backdrop-blur-xl ${
          isMac ? 'pl-[78px]' : ''
        }`}
      >
        <div className="flex items-center gap-2">
          <img src={logo} alt="Autonomous" className="h-6 w-6 rounded-md" />
        </div>
        <div className="titlebar-no-drag flex items-center gap-3">
          {isMac ? null : (
          <div className="flex items-center gap-1">
            <WindowButton label={t('window.minimize')} onClick={() => void window.electronAPI?.minimizeWindow()}>
              <Minus size={14} strokeWidth={1.8} aria-hidden />
            </WindowButton>
            <WindowButton label={t('window.maximize')} onClick={() => void window.electronAPI?.maximizeWindow()}>
              <Square size={12} strokeWidth={1.8} aria-hidden />
            </WindowButton>
            <WindowButton label={t('window.close')} danger onClick={() => void window.electronAPI?.closeWindow()}>
              <X size={14} strokeWidth={1.8} aria-hidden />
            </WindowButton>
          </div>
          )}
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <SidebarFrame />
        {panel === 'settings' ? <SettingsView /> : panel === 'workflows' ? <WorkflowsView /> : <ChatArea />}
      </div>
      <UpdateNotice />
    </div>
  );
}

function ComputerUseIndicator() {
  const { t } = useTranslation();
  const dragFrom = useRef<{ x: number; y: number } | null>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const api = window.electronAPI?.computerUse;
    void api?.paused?.().then((value) => setPaused(Boolean(value))).catch(() => undefined);
    return api?.onPaused?.((value) => setPaused(value));
  }, []);

  useEffect(() => {
    document.title = '';
  }, []);

  const stop = () => {
    void window.electronAPI?.computerUse.stop();
  };

  // One toggle: Pause while running, Play while paused.
  const togglePause = () => {
    void window.electronAPI?.computerUse.togglePause?.().then((r) => setPaused(Boolean(r?.paused))).catch(() => undefined);
  };

  // The window is the pill plus 6px of transparent padding; everything visible is clipped to the pill.
  return (
    <div className="h-full w-full p-1.5">
      <div
        className="flex h-full cursor-grab select-none items-center gap-2 overflow-hidden rounded-full px-2.5 active:cursor-grabbing"
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          dragFrom.current = { x: event.screenX, y: event.screenY };
        }}
        onPointerMove={(event) => {
          const from = dragFrom.current;
          if (!from) return;
          const dx = event.screenX - from.x;
          const dy = event.screenY - from.y;
          if (!dx && !dy) return;
          dragFrom.current = { x: event.screenX, y: event.screenY };
          window.electronAPI?.computerUse.dragOverlay(dx, dy);
        }}
        onPointerUp={() => {
          dragFrom.current = null;
        }}
        onPointerCancel={() => {
          dragFrom.current = null;
        }}
        style={{
          background: 'rgba(18,18,28,0.97)',
          border: '1px solid rgba(255,255,255,0.14)',
          boxShadow: '0 2px 8px rgba(0,0,0,0.5)',
        }}
      >
        <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400/70" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col leading-tight">
          <span dir="auto" className="truncate text-[12px] font-medium text-white">{paused ? t('computer.paused') : t('computer.working')}</span>
        </div>
        <button
          type="button"
          onClick={togglePause}
          aria-label={paused ? t('computer.resume') : t('computer.pause')}
          title={paused ? t('computer.resume') : t('computer.pause')}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25"
        >
          {paused ? <Play size={10} strokeWidth={2} fill="currentColor" aria-hidden /> : <Pause size={10} strokeWidth={2} fill="currentColor" aria-hidden />}
        </button>
        <button
          type="button"
          onClick={stop}
          aria-label={t('computer.stop')}
          title={t('computer.stop')}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-red-500 text-white transition hover:bg-red-400"
        >
          <Square size={10} strokeWidth={2} fill="currentColor" aria-hidden />
        </button>
      </div>
    </div>
  );
}

function WindowButton({
  label,
  onClick,
  children,
  danger = false,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={`flex h-7 w-9 items-center justify-center rounded-md text-sm text-text-muted transition hover:bg-white/10 hover:text-text-primary ${
        danger ? 'hover:bg-red-500/80 hover:text-white' : ''
      }`}
    >
      {children}
    </button>
  );
}
