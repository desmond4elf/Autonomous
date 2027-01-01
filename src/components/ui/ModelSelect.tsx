import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, LoaderCircle, Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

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
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [position, setPosition] = useState<ListPosition | null>(null);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  // Index 0 is the placeholder ("no model"); real options follow.
  // Defensive: never render the same option twice, even if a caller passes duplicates.
  const uniqueOptions = options.filter((option, index) => option !== '' && options.indexOf(option) === index);
  const allItems = allowEmpty ? ['', ...uniqueOptions] : uniqueOptions;
  const selectedIndex = Math.max(0, allItems.indexOf(value));

  // Live, case-insensitive substring filter on the option value and its display label.
  const needle = query.trim().toLocaleLowerCase();
  const items = needle
    ? allItems.filter((item) => {
        if (!item) return false;
        const label = labels[item] ?? item;
        return item.toLocaleLowerCase().includes(needle) || label.toLocaleLowerCase().includes(needle);
      })
    : allItems;

  // Reset the search whenever the list closes.
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  // Focus the search box once the open list is placed.
  const placed = open && position !== null;
  useEffect(() => {
    if (placed) searchRef.current?.focus();
  }, [placed]);

  // When the query (or the options) change, highlight the selected item if visible, otherwise the first result.
  useEffect(() => {
    if (!open) return;
    if (!needle) {
      setHighlight(selectedIndex);
      return;
    }
    const current = items.indexOf(value);
    setHighlight(items.length ? (current >= 0 ? current : 0) : -1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needle, open, options]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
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
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${highlight}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [open, highlight, position]);

  const openList = () => {
    if (disabled) return;
    setHighlight(selectedIndex);
    setOpen(true);
    onOpen?.();
  };

  const closeList = (focusButton: boolean) => {
    setOpen(false);
    if (focusButton) buttonRef.current?.focus();
  };

  const choose = (index: number) => {
    const next = items[index];
    if (next !== undefined) onChange(next);
    closeList(true);
  };

  const clearQuery = () => {
    setQuery('');
    searchRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (disabled) return;
    const inSearch = event.currentTarget === searchRef.current;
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
        if (open && !inSearch) {
          event.preventDefault();
          setHighlight(0);
        }
        break;
      case 'End':
        if (open && !inSearch) {
          event.preventDefault();
          setHighlight(items.length - 1);
        }
        break;
      case 'Enter':
        event.preventDefault();
        if (!open) openList();
        else if (highlight >= 0 && highlight < items.length) choose(highlight);
        break;
      case ' ':
        if (inSearch) break;
        event.preventDefault();
        if (!open) openList();
        else if (highlight >= 0 && highlight < items.length) choose(highlight);
        break;
      case 'Escape':
        if (open) {
          event.preventDefault();
          event.stopPropagation();
          // First Escape clears the search, the next one closes the list.
          if (query) setQuery('');
          else closeList(true);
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
        maxHeight: position.maxHeight + 48,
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
            <div
              ref={panelRef}
              style={listStyle}
              className="model-dropdown fixed z-[100] flex flex-col overflow-hidden rounded-xl border border-white/10 p-1 shadow-2xl shadow-black/50"
            >
              <div className="relative mb-1 shrink-0">
                <Search
                  size={13}
                  strokeWidth={2}
                  aria-hidden
                  className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-text-muted"
                />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={onKeyDown}
                  placeholder={t('settings.searchList')}
                  aria-label={t('settings.searchList')}
                  aria-controls={listId}
                  aria-activedescendant={highlight >= 0 ? `${listId}-${highlight}` : undefined}
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  dir="auto"
                  className="w-full rounded-lg border border-white/10 bg-white/[0.04] py-1.5 ps-8 pe-8 text-sm text-text-primary outline-none placeholder:text-text-muted/70 focus:border-accent-purple/70"
                />
                {query ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={clearQuery}
                    aria-label={t('settings.clearSearch')}
                    title={t('settings.clearSearch')}
                    className="absolute end-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-text-muted transition hover:bg-white/10 hover:text-text-primary"
                  >
                    <X size={13} strokeWidth={2} aria-hidden />
                  </button>
                ) : null}
              </div>
              <ul
                ref={listRef}
                id={listId}
                role="listbox"
                style={{ maxHeight: position.maxHeight }}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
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
                {needle && items.length === 0 ? (
                  <li role="presentation" className="px-2.5 py-2 text-xs text-text-muted">
                    {t('settings.noMatches')}
                  </li>
                ) : null}
                {items.map((item, index) => {
                  const selected = item === value;
                  const highlighted = index === highlight;
                  return (
                    <li
                      key={item || '__placeholder__'}
                      id={`${listId}-${index}`}
                      data-index={index}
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
              </ul>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
