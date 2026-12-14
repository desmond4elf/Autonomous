import { useState } from 'react';
import { isEmpty, toNumber, trim } from 'lodash-es';
import { Camera, ChevronRight, Keyboard, Monitor, Mouse, MousePointerClick, Play, Square, Wrench } from 'lucide-react';
import { useComputer } from '@/store/computerUseStore';
import { useTranslation } from 'react-i18next';
import { useSettings } from '@/store/settingsStore';

export default function ComputerUseView({ embedded = false }: { embedded?: boolean }) {
  const { t } = useTranslation();
  const active = useComputer((state) => state.active);
  const image = useComputer((state) => state.image);
  const error = useComputer((state) => state.error);
  const setActive = useComputer((state) => state.setActive);
  const setImage = useComputer((state) => state.setImage);
  const setError = useComputer((state) => state.setError);
  const showChat = useSettings((state) => state.showChat);
  const [x, setX] = useState('200');
  const [y, setY] = useState('200');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [bounds, setBounds] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const unsupported = Boolean(window.electronAPI?.platform) && window.electronAPI?.platform !== 'win32';

  const run = async (action: () => Promise<ComputerUseResult | undefined>) => {
    setBusy(true);
    let result: ComputerUseResult | undefined;
    try {
      result = await action();
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : t('computer.actionFailed') };
    }
    setBusy(false);
    if (!result) return;
    if (result.active !== undefined) setActive(result.active);
    if (result.image) setImage(result.image);
    setError(result.ok ? '' : result.error || t('computer.actionFailed'));
    if (result.width && result.height && result.x !== undefined && result.y !== undefined && !result.image) {
      setBounds(`${result.width}×${result.height} from ${result.x},${result.y}`);
    }
  };

  const start = () =>
    run(async () => {
      const result = await window.electronAPI?.computerUse.start();
      if (result?.ok && result.width && result.height) {
        setBounds(`${result.width}×${result.height} from ${result.x ?? 0},${result.y ?? 0}`);
      }
      return result;
    });

  const point = () => ({ x: toNumber(trim(x)), y: toNumber(trim(y)) });

  return (
    <section className={embedded ? 'flex flex-col gap-3' : 'min-h-0 flex-1 overflow-y-auto px-6 py-6'}>
      <div className={`mx-auto flex w-full flex-col ${embedded ? 'gap-3' : 'max-w-3xl gap-5'}`}>
        {embedded ? null : (
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-text-primary">{t('settings.computerUse')}</h2>
            <p className="mt-1 text-sm text-text-muted">
              Sees this screen and moves the mouse and keyboard only while it is on. Screenshots stay in this window.
            </p>
          </div>
          <button
            type="button"
            onClick={showChat}
            className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-text-primary transition hover:bg-white/10"
          >
            {t('settings.back')}
          </button>
        </div>
        )}

        {active ? (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-200/40 bg-amber-300/15 px-4 py-3">
            <p className="flex items-center gap-2 text-sm font-semibold text-amber-50">
              <Monitor size={15} strokeWidth={1.8} aria-hidden />
              {t('computer.active')}
            </p>
            <button
              type="button"
              onClick={() => run(() => window.electronAPI?.computerUse.stop() ?? Promise.resolve(undefined))}
              className="flex items-center gap-1.5 rounded-lg bg-red-500/85 px-3 py-1.5 text-sm font-semibold text-white"
            >
              <Square size={12} strokeWidth={2} fill="currentColor" aria-hidden />
              {t('computer.stop')}
            </button>
          </div>
        ) : unsupported ? (
          <p className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-sm text-text-muted">
            {t('computer.windowsOnly')}
          </p>
        ) : (
          <button
            type="button"
            onClick={() => void start()}
            disabled={busy}
            className="flex items-center gap-2 self-start rounded-xl bg-gradient-to-r from-accent-purple to-accent-blue px-4 py-2 text-sm font-semibold text-white shadow-lg shadow-accent-purple/30 disabled:opacity-40"
          >
            <Play size={14} strokeWidth={2} fill="currentColor" aria-hidden />
            {t('computer.start')}
          </button>
        )}

        {isEmpty(error) ? null : <p className="text-sm text-amber-200">{error}</p>}
        {isEmpty(bounds) ? null : <p className="text-xs text-text-muted">{t('computer.bounds', { bounds })}</p>}

        <div className="rounded-2xl border border-white/10 bg-white/[0.02]">
          <button
            type="button"
            onClick={() => setAdvancedOpen((current) => !current)}
            aria-expanded={advancedOpen}
            className="flex w-full items-center gap-2 px-4 py-2.5 text-start text-sm text-text-muted transition hover:text-text-primary"
          >
            <ChevronRight size={14} strokeWidth={1.8} aria-hidden className={`shrink-0 transition-transform ${advancedOpen ? 'rotate-90' : 'rtl:rotate-180'}`} />
            <Wrench size={14} strokeWidth={1.8} aria-hidden className="shrink-0" />
            <span className="font-medium">{t('computer.advanced')}</span>
            <span className="ms-auto text-xs text-text-muted/60">{t('computer.advancedHint')}</span>
          </button>
          {advancedOpen && !unsupported ? <div className="flex flex-col gap-3 border-t border-white/10 p-3">
        <section className="glass-bubble-assistant flex flex-col gap-3 rounded-2xl p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary"><Monitor size={15} strokeWidth={1.8} aria-hidden />{t('computer.screen')}</h3>
          <button
            type="button"
            disabled={!active || busy}
            onClick={() => run(() => window.electronAPI?.computerUse.screenshot() ?? Promise.resolve(undefined))}
            className="flex items-center gap-1.5 self-start rounded-lg border border-white/10 px-3 py-1.5 text-sm text-text-primary transition enabled:hover:bg-white/5 disabled:opacity-40"
          >
            <Camera size={14} strokeWidth={1.8} aria-hidden />
            {t('computer.takeScreenshot')}
          </button>
          {isEmpty(image) ? (
            <p className="text-xs text-text-muted">{t('computer.noScreenshot')}</p>
          ) : (
            <img src={image} alt={t('computer.screenshotAlt')} className="max-h-80 w-full rounded-xl object-contain" />
          )}
        </section>

        <section className="glass-bubble-assistant flex flex-col gap-3 rounded-2xl p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary"><Mouse size={15} strokeWidth={1.8} aria-hidden />{t('computer.mouse')}</h3>
          <div className="flex gap-2">
            <label className="flex flex-1 flex-col gap-1 text-xs text-text-muted">
              X
              <input value={x} onChange={(event) => setX(event.target.value)} className="field-input" inputMode="numeric" />
            </label>
            <label className="flex flex-1 flex-col gap-1 text-xs text-text-muted">
              Y
              <input value={y} onChange={(event) => setY(event.target.value)} className="field-input" inputMode="numeric" />
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <ActionButton
              move
              disabled={!active || busy}
              onClick={() => {
                const next = point();
                return run(() => window.electronAPI?.computerUse.moveMouse(next.x, next.y) ?? Promise.resolve(undefined));
              }}
            >
              {t('computer.move')}
            </ActionButton>
            <ActionButton
              disabled={!active || busy}
              onClick={() => {
                const next = point();
                return run(() => window.electronAPI?.computerUse.click(next.x, next.y, 'left') ?? Promise.resolve(undefined));
              }}
            >
              {t('computer.leftClick')}
            </ActionButton>
            <ActionButton
              disabled={!active || busy}
              onClick={() => {
                const next = point();
                return run(() => window.electronAPI?.computerUse.click(next.x, next.y, 'right') ?? Promise.resolve(undefined));
              }}
            >
              {t('computer.rightClick')}
            </ActionButton>
          </div>
        </section>

        <section className="glass-bubble-assistant flex flex-col gap-3 rounded-2xl p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary"><Keyboard size={15} strokeWidth={1.8} aria-hidden />{t('computer.keyboard')}</h3>
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={3}
            placeholder={t('computer.typePlaceholder')}
            className="field-input min-h-[76px] resize-none"
          />
          <button
            type="button"
            disabled={!active || busy || isEmpty(trim(text))}
            onClick={() =>
              void run(async () => {
                const result = await window.electronAPI?.computerUse.typeText(text);
                if (result?.ok) setText('');
                return result;
              })
            }
            className="flex items-center gap-1.5 self-start rounded-lg border border-white/10 px-3 py-1.5 text-sm text-text-primary transition enabled:hover:bg-white/5 disabled:opacity-40"
          >
            <Keyboard size={14} strokeWidth={1.8} aria-hidden />
            {t('computer.typeText')}
          </button>
        </section>
          </div> : null}
        </div>
      </div>
    </section>
  );
}

function ActionButton({
  children,
  disabled,
  onClick,
  move = false,
}: {
  children: string;
  disabled: boolean;
  onClick: () => void;
  move?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-sm text-text-primary transition enabled:hover:bg-white/5 disabled:opacity-40"
    >
      {move ? <Mouse size={14} strokeWidth={1.8} aria-hidden /> : <MousePointerClick size={14} strokeWidth={1.8} aria-hidden />}
      {children}
    </button>
  );
}
