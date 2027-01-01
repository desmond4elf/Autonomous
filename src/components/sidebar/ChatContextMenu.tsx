import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Pencil, Trash } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const MARGIN = 8;

/** Place a floating element at the anchor, flipping and clamping it so it stays inside the window. */
export function placeFloating(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
): { left: number; top: number } {
  let left = x;
  let top = y;
  if (left + width > viewportWidth - MARGIN) left = x - width;
  if (top + height > viewportHeight - MARGIN) top = y - height;
  return {
    left: Math.max(MARGIN, Math.min(left, viewportWidth - width - MARGIN)),
    top: Math.max(MARGIN, Math.min(top, viewportHeight - height - MARGIN)),
  };
}

export function focusChat(id: string | null): void {
  if (!id) return;
  for (const element of document.querySelectorAll<HTMLElement>('[data-chat-id]')) {
    if (element.dataset.chatId === id) {
      element.focus({ preventScroll: true });
      return;
    }
  }
}

export function findChat(id: string): HTMLElement | null {
  for (const element of document.querySelectorAll<HTMLElement>('[data-chat-id]')) {
    if (element.dataset.chatId === id) return element;
  }
  return null;
}

export interface ChatMenuTarget {
  id: string;
  x: number;
  y: number;
}

export function ChatContextMenu({
  target,
  onRename,
  onDelete,
  onClose,
}: {
  target: ChatMenuTarget;
  onRename: () => void;
  onDelete: () => void;
  onClose: (restoreFocus: boolean) => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    setPosition(placeFloating(target.x, target.y, rect.width, rect.height, window.innerWidth, window.innerHeight));
  }, [target]);

  useLayoutEffect(() => {
    if (position) ref.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [position]);

  useEffect(() => {
    const outside = (event: Event) => {
      if (ref.current && event.target instanceof Node && ref.current.contains(event.target)) return;
      closeRef.current(false);
    };
    const dismiss = () => closeRef.current(false);
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current(true);
      }
    };
    const suppressKeyboardMenu = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'ContextMenu') event.preventDefault();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    document.addEventListener('keyup', suppressKeyboardMenu, true);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('keyup', suppressKeyboardMenu, true);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | null = null;
    if (event.key === 'ArrowDown') next = (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'Tab') {
      event.preventDefault();
      onClose(true);
      return;
    } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      return;
    }
    if (next !== null) {
      event.preventDefault();
      items[next]?.focus({ preventScroll: true });
    }
  };

  const item =
    'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-start text-sm outline-none transition';

  return createPortal(
    <div
      ref={ref}
      role="menu"
      dir="ltr"
      aria-label={t('sidebar.chatActions')}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      style={{
        left: position?.left ?? target.x,
        top: position?.top ?? target.y,
        visibility: position ? 'visible' : 'hidden',
        maxWidth: 'calc(100vw - 16px)',
        maxHeight: 'calc(100vh - 16px)',
      }}
      className="model-dropdown fixed z-[110] w-40 overflow-auto rounded-xl border border-white/10 p-1 shadow-2xl shadow-black/50"
    >
      <button
        type="button"
        role="menuitem"
        onClick={onRename}
        className={item + ' text-text-primary hover:bg-white/10 focus:bg-accent-purple/30'}
      >
        <Pencil size={14} strokeWidth={1.8} aria-hidden />
        {t('sidebar.rename')}
      </button>
      <div role="separator" className="my-1 h-px bg-white/10" />
      <button
        type="button"
        role="menuitem"
        onClick={onDelete}
        className={item + ' text-red-400 hover:bg-red-500/20 focus:bg-red-500/20'}
      >
        <Trash size={14} strokeWidth={1.8} aria-hidden />
        {t('sidebar.delete')}
      </button>
    </div>,
    document.body,
  );
}

export function DeleteChatDialog({
  title,
  onConfirm,
  onCancel,
}: {
  title: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    cancelRef.current?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      (document.activeElement === cancelRef.current ? deleteRef.current : cancelRef.current)?.focus();
    }
  };

  return createPortal(
    <div
      dir="ltr"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-4"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={id + '-title'}
        aria-describedby={id + '-body'}
        onKeyDown={onKeyDown}
        className="model-dropdown w-full max-w-sm rounded-2xl border border-white/10 p-5 text-text-primary shadow-2xl shadow-black/50"
      >
        <h2 id={id + '-title'} className="text-base font-medium">
          {t('sidebar.deleteConfirmTitle')}
        </h2>
        <p id={id + '-body'} className="mt-2 break-words text-sm text-text-muted">
          {t('sidebar.deleteConfirmBody', { title })}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-white/10 px-3.5 py-2 text-sm text-text-primary hover:bg-white/5 focus:outline-none focus:ring-2 focus:ring-accent-purple"
          >
            {t('sidebar.cancel')}
          </button>
          <button
            ref={deleteRef}
            type="button"
            onClick={onConfirm}
            className="rounded-xl bg-red-500 px-3.5 py-2 text-sm text-white hover:bg-red-600 focus:outline-none focus:ring-2 focus:ring-red-300"
          >
            {t('sidebar.delete')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
