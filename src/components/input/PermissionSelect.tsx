import { useEffect, useRef, useState, type ComponentType } from 'react';
import { Check, ShieldAlert, ShieldCheck, ShieldQuestion, type LucideProps } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useChat, type ChatSession, type PermissionLevel } from '@/store/chatStore';

const LEVELS: { id: PermissionLevel; Icon: ComponentType<LucideProps>; labelKey: string; hintKey: string }[] = [
  { id: 'ask', Icon: ShieldQuestion, labelKey: 'permission.ask', hintKey: 'permission.askHint' },
  { id: 'auto-edit', Icon: ShieldCheck, labelKey: 'permission.autoEdit', hintKey: 'permission.autoEditHint' },
  { id: 'full', Icon: ShieldAlert, labelKey: 'permission.full', hintKey: 'permission.fullHint' },
];

/** Per-chat permission level for work-mode tools, shown next to the Work toggle. */
export default function PermissionSelect({ session, disabled }: { session: ChatSession; disabled: boolean }) {
  const { t } = useTranslation();
  const setPermissionLevel = useChat((state) => state.setPermissionLevel);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const level: PermissionLevel = session.permissionLevel ?? (session.alwaysAllow ? 'full' : 'ask');
  const current = LEVELS.find((l) => l.id === level) ?? LEVELS[0];

  useEffect(() => {
    if (!open) return;
    setHighlight(Math.max(0, LEVELS.findIndex((l) => l.id === level)));
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, level]);

  const choose = (id: PermissionLevel) => {
    setPermissionLevel(session.id, id);
    setOpen(false);
  };

  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      setOpen(false);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) setOpen(true);
      else setHighlight((h) => (h + (event.key === 'ArrowDown' ? 1 : LEVELS.length - 1)) % LEVELS.length);
    } else if ((event.key === 'Enter' || event.key === ' ') && open) {
      event.preventDefault();
      choose(LEVELS[highlight].id);
    }
  };

  const risky = level === 'full';
  const CurrentIcon = current.Icon;

  return (
    <div ref={rootRef} className="relative shrink-0" onKeyDown={onKey}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('permission.current', { level: t(current.labelKey) })}
        title={t('permission.buttonTitle', { level: t(current.labelKey), hint: t(current.hintKey) })}
        className={'group/ctl flex h-7 items-center justify-center rounded-full px-1.5 text-[11px] transition disabled:opacity-50 ' + (
          level === 'full'
            ? 'bg-amber-400/15 text-amber-200 ring-1 ring-amber-300/40 hover:bg-amber-400/25'
            : level === 'auto-edit'
              ? 'bg-accent-blue/15 text-accent-blue ring-1 ring-accent-blue/30 hover:bg-accent-blue/25'
              : open
                ? 'bg-white/[0.08] text-text-primary'
                : 'text-text-muted hover:bg-white/[0.06] hover:text-text-primary'
        )}
      >
        <CurrentIcon size={15} strokeWidth={1.8} aria-hidden className={'shrink-0 ' + (risky ? 'text-amber-300' : '')} />
        <span
          className={'max-w-0 overflow-hidden whitespace-nowrap font-medium opacity-0 transition-all duration-200 ease-out group-hover/ctl:ms-1.5 group-hover/ctl:max-w-[12rem] group-hover/ctl:opacity-100 group-focus-visible/ctl:ms-1.5 group-focus-visible/ctl:max-w-[12rem] group-focus-visible/ctl:opacity-100 ' + (open ? 'ms-1.5 !max-w-[12rem] !opacity-100' : '')}
        >
          {t(current.labelKey)}
        </span>
      </button>
      {open ? (
        <div
          role="listbox"
          aria-label={t('permission.title')}
          className="absolute bottom-full start-0 z-50 mb-2 w-72 rounded-xl border border-white/10 bg-[#14141f]/[0.98] p-1 text-xs shadow-2xl shadow-black/60 backdrop-blur-xl"
        >
          {LEVELS.map((item, index) => {
            const selected = item.id === level;
            const warn = item.id === 'full';
            const Icon = item.Icon;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setHighlight(index)}
                onClick={() => choose(item.id)}
                className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-start transition ${
                  highlight === index ? 'bg-white/[0.07]' : ''
                }`}
              >
                <Icon
                  size={15}
                  strokeWidth={1.8}
                  aria-hidden
                  className={`mt-0.5 shrink-0 ${warn ? 'text-amber-300' : selected ? 'text-accent-purple' : 'text-text-muted'}`}
                />
                <span className="min-w-0 flex-1">
                  <span className={`block font-medium ${warn ? 'text-amber-200' : 'text-text-primary'}`}>{t(item.labelKey)}</span>
                  <span className={`block text-[11px] leading-snug ${warn ? 'text-amber-200/70' : 'text-text-muted'}`}>{t(item.hintKey)}</span>
                </span>
                {selected ? <Check size={14} strokeWidth={2} aria-hidden className="mt-0.5 shrink-0 text-accent-blue" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
