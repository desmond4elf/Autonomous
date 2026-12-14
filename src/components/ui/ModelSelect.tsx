import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, LoaderCircle } from 'lucide-react';

export interface ModelSelectProps {
  value: string;
  options: string[];
  placeholder: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  ariaLabel?: string;
  /** Show an entry for "no value" at the top of the list (default true). */
  allowEmpty?: boolean;
  /** Optional display labels per option value. */
  labels?: Record<string, string>;
  /** Called each time the list opens (for example to refresh the options). */
  onOpen?: () => void;
  /** Show a small spinner at the top of the open list. */
  loading?: boolean;
  /** Small error line shown at the top of the open list. */
  error?: string;
  loadingLabel?: string;
}

/** Largest height of the open list. */
const MAX_LIST_PX = 240;
/** Gap between the trigger and the list. */
const GAP_PX = 6;
/** Minimum distance kept from the viewport edges. */
const VIEWPORT_MARGIN_PX = 8;

interface ListPosition {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

/** Places the list under the trigger, or above it when there is more room there, clamped to the viewport. */
function computePosition(trigger: HTMLElement): ListPosition {
  const rect = trigger.getBoundingClientRect();
  const viewportH = window.innerHeight;
  const viewportW = window.innerWidth;
  const below = viewportH - rect.bottom - GAP_PX - VIEWPORT_MARGIN_PX;
  const above = rect.top - GAP_PX - VIEWPORT_MARGIN_PX;
  const openUp = below < MAX_LIST_PX && above > below;
  const space = Math.max(0, openUp ? above : below);
  const width = Math.min(rect.width, viewportW - VIEWPORT_MARGIN_PX * 2);
  const rtl = getComputedStyle(trigger).direction === 'rtl';
  let left = rtl ? rect.right - width : rect.left;
  left = Math.max(VIEWPORT_MARGIN_PX, Math.min(left, viewportW - VIEWPORT_MARGIN_PX - width));
  const maxHeight = Math.min(MAX_LIST_PX, space);
  return openUp
    ? { left, width, maxHeight, bottom: viewportH - rect.top + GAP_PX }
    : { left, width, maxHeight, top: rect.bottom + GAP_PX };
}

export default function ModelSelect({
  value,
  options,
  placeholder,
  disabled = false,
  onChange,
  ariaLabel,
  allowEmpty = true,
  labels = {},
  onOpen,
  loading = false,
  error = '',
  loadingLabel,
}: ModelSelectProps) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [position, setPosition] = useState<ListPosition | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listId = useId();

  // Index 0 is the placeholder ("no model"); real options follow.
  const items = allowEmpty ? ['', ...options] : options;
  const selectedIndex = Math.max(0, items.indexOf(value));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || listRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  // Keep the list attached to the trigger and sized to the free viewport space while scrolling or resizing.
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    const update = () => {
      if (buttonRef.current) setPosition(computePosition(buttonRef.current));
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open || highlight < 0 || !position) return;
    const node = listRef.current?.children[highlight] as HTMLElement | undefined;
    node?.scrollIntoView({ block: 'nearest' });
  }, [open, highlight, position]);

  const openList = () => {
    if (disabled) return;
    setHighlight(selectedIndex);
    setOpen(true);
    onOpen?.();
  };

  const choose = (index: number) => {
    const next = items[index];
    if (next !== undefined) onChange(next);
    setOpen(false);
    buttonRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (!open) openList();
        else setHighlight((current) => Math.min(items.length - 1, current + 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        if (!open) openList();
        else setHighlight((current) => Math.max(0, current - 1));
        break;
      case 'Home':
        if (open) {
          event.preventDefault();
          setHighlight(0);
        }
        break;
      case 'End':
        if (open) {
          event.preventDefault();
          setHighlight(items.length - 1);
        }
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (!open) openList();
        else if (highlight >= 0) choose(highlight);
        break;
      case 'Escape':
        if (open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }
        break;
      case 'Tab':
        if (open) setOpen(false);
        break;
      default:
        break;
    }
  };

  const listStyle: CSSProperties | undefined = position
    ? {
        position: 'fixed',
        left: position.left,
        width: position.width,
        maxHeight: position.maxHeight,
        top: position.top,
        bottom: position.bottom,
        overscrollBehavior: 'contain',
      }
    : undefined;

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={ariaLabel}
        aria-activedescendant={open && highlight >= 0 ? `${listId}-${highlight}` : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className={`field-input flex items-center justify-between gap-2 text-start transition disabled:cursor-not-allowed disabled:opacity-50 ${open ? 'border-accent-purple/70' : 'hover:border-white/20'}`}
      >
        <span className={`min-w-0 flex-1 truncate ${value ? 'text-text-primary' : 'text-text-muted/70'}`} dir="auto">
          {value ? labels[value] ?? value : placeholder}
        </span>
        <ChevronDown
          size={16}
          strokeWidth={1.8}
          aria-hidden
          className={`shrink-0 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && position
        ? createPortal(
            <ul
              ref={listRef}
              id={listId}
              role="listbox"
              style={listStyle}
              className="model-dropdown fixed z-[100] overflow-y-auto overscroll-contain rounded-xl border border-white/10 p-1 shadow-2xl shadow-black/50"
            >
              {loading ? (
                <li role="presentation" className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-text-muted">
                  <LoaderCircle size={13} strokeWidth={2} aria-hidden className="animate-spin" />
                  {loadingLabel ? <span>{loadingLabel}</span> : null}
                </li>
              ) : error ? (
                <li role="presentation" className="px-2.5 py-1.5 text-xs text-amber-200">
                  {error}
                </li>
              ) : null}
              {items.map((item, index) => {
                const selected = item === value;
                const highlighted = index === highlight;
                return (
                  <li
                    key={item || '__placeholder__'}
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={selected}
                    onMouseEnter={() => setHighlight(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(index)}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-sm transition ${highlighted ? 'bg-accent-purple/25 text-white' : 'text-text-primary'} ${selected ? 'font-medium' : ''} ${item ? '' : 'text-text-muted/80'}`}
                  >
                    <span className="min-w-0 flex-1 truncate" dir="auto">
                      {item ? labels[item] ?? item : placeholder}
                    </span>
                    {selected ? <Check size={14} strokeWidth={2} aria-hidden className="shrink-0 text-accent-blue" /> : null}
                  </li>
                );
              })}
            </ul>,
            document.body,
          )
        : null}
    </div>
  );
}
