import { Check, ChevronDown, Search } from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { SPRING_POPOVER } from '../../lib/motion';

export interface ModelSelectOption {
  value: string;
  label: string;
  group?: string;
  keywords?: string;
  disabled?: boolean;
  leading?: ReactNode;
}

export function ModelSelect({
  id,
  value,
  options,
  ariaLabel,
  ariaInvalid,
  disabled,
  placeholder = '请选择',
  selectedLabel,
  searchable = false,
  searchPlaceholder = '搜索模型 ID 或供应商…',
  getCustomOptions,
  onChange,
}: {
  id?: string;
  value: string;
  options: ModelSelectOption[];
  ariaLabel?: string;
  ariaInvalid?: boolean;
  disabled?: boolean;
  placeholder?: string;
  selectedLabel?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  getCustomOptions?: (query: string) => ModelSelectOption[];
  onChange: (nextValue: string) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [query, setQuery] = useState('');

  const selectedOption = options.find((opt) => opt.value === value);

  const visibleOptions = useMemo(() => {
    if (!searchable) return options;
    const q = query.trim().toLowerCase();
    const filtered = q
      ? options.filter((opt) => {
          const hay = `${opt.label} ${opt.group ?? ''} ${opt.keywords ?? ''} ${opt.value}`.toLowerCase();
          return hay.includes(q);
        })
      : options;
    if (!q || !getCustomOptions) return filtered;
    const existingValues = new Set(filtered.map((o) => o.value));
    const extras = getCustomOptions(query.trim()).filter((o) => !existingValues.has(o.value));
    return [...filtered, ...extras];
  }, [searchable, options, query, getCustomOptions]);

  function moveIndex(start: number, step: 1 | -1): number {
    if (visibleOptions.length === 0) return -1;
    let idx = start;
    for (let i = 0; i < visibleOptions.length; i += 1) {
      idx = (idx + step + visibleOptions.length) % visibleOptions.length;
      if (!visibleOptions[idx]?.disabled) return idx;
    }
    return -1;
  }

  function openMenu() {
    if (disabled || (options.length === 0 && !searchable)) return;
    setQuery('');
    const selIdx = options.findIndex((o) => !o.disabled && o.value === value);
    const firstEnabled = options.findIndex((o) => !o.disabled);
    setActiveIndex(selIdx >= 0 ? selIdx : firstEnabled);
    setOpen(true);
  }

  function commit(nextValue: string) {
    setOpen(false);
    setQuery('');
    if (nextValue !== value) onChange(nextValue);
    triggerRef.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const wrap = wrapRef.current;
    if (!open || !menu || !wrap) return;

    try {
      if (!menu.matches(':popover-open')) menu.showPopover();
    } catch {
      // Fallback cleanly when Popover API is unavailable.
    }

    const positionMenu = () => {
      const rect = wrap.getBoundingClientRect();
      const gap = 6;
      const margin = 12;
      const maxAllowed = searchable ? 340 : 280;
      const natural = Math.min(menu.scrollHeight || maxAllowed, maxAllowed);
      const below = window.innerHeight - rect.bottom - margin - gap;
      const above = rect.top - margin - gap;

      let top = rect.bottom + gap;
      let maxHeight = maxAllowed;
      if (below >= Math.min(natural, 220) || below >= above) {
        maxHeight = Math.max(120, Math.min(maxAllowed, below));
        top = rect.bottom + gap;
      } else {
        maxHeight = Math.max(120, Math.min(maxAllowed, above));
        const rendered = Math.min(menu.scrollHeight || maxHeight, maxHeight);
        top = Math.max(margin, rect.top - gap - rendered);
      }

      const maxViewportWidth = Math.max(200, window.innerWidth - margin * 2);
      const width = Math.min(Math.max(rect.width, searchable ? 280 : 180), maxViewportWidth);
      menu.style.width = `${Math.round(width)}px`;
      menu.style.minWidth = `${Math.round(Math.min(width, maxViewportWidth))}px`;
      menu.style.maxWidth = `${Math.round(maxViewportWidth)}px`;
      menu.style.maxHeight = `${maxHeight}px`;

      let left = rect.left;
      if (left + width > window.innerWidth - margin) {
        left = Math.max(margin, rect.right - width);
      }
      left = Math.max(margin, Math.min(left, window.innerWidth - margin - width));

      menu.style.top = `${Math.round(top)}px`;
      menu.style.left = `${Math.round(left)}px`;
      return rect;
    };

    let anchor = positionMenu();
    if (searchable) {
      requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }));
    }

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target || wrap.contains(target) || menu.contains(target)) return;
      setOpen(false);
    };

    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && menu.contains(target)) return;
      const current = wrap.getBoundingClientRect();
      if (current.top === anchor.top && current.left === anchor.left) return;
      setOpen(false);
    };

    const onResize = () => {
      anchor = positionMenu();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown, true);
      try {
        if (menu.matches(':popover-open')) menu.hidePopover();
      } catch {
        // Ignore teardown errors.
      }
    };
  }, [open, visibleOptions.length, searchable]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    menuRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  useEffect(() => {
    if (!open || !searchable) return;
    const firstEnabled = visibleOptions.findIndex((o) => !o.disabled);
    setActiveIndex(firstEnabled);
  }, [query, open, searchable]);

  function handleNavigationKey(event: React.KeyboardEvent) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => moveIndex(prev < 0 ? -1 : prev, 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => moveIndex(prev < 0 ? 0 : prev, -1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(visibleOptions.findIndex((o) => !o.disabled));
    } else if (event.key === 'End') {
      event.preventDefault();
      const rev = [...visibleOptions].reverse().findIndex((o) => !o.disabled);
      setActiveIndex(rev >= 0 ? visibleOptions.length - 1 - rev : -1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const active = activeIndex >= 0 ? visibleOptions[activeIndex] : undefined;
      if (active && !active.disabled) commit(active.value);
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  }

  return (
    <div ref={wrapRef} className="model-select-wrap">
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled || (options.length === 0 && !searchable)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid || undefined}
        className="model-select-trigger"
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={(event) => {
          if (disabled) return;
          if (!open) {
            if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              openMenu();
            }
            return;
          }
          if (event.key === ' ') {
            event.preventDefault();
            const active = activeIndex >= 0 ? visibleOptions[activeIndex] : undefined;
            if (active && !active.disabled) commit(active.value);
            return;
          }
          handleNavigationKey(event);
        }}
      >
        {selectedOption?.leading}
        <span className="model-select-trigger-text">
          {selectedOption?.label ?? selectedLabel ?? placeholder}
        </span>
        <ChevronDown size={15} className="model-select-chevron" />
      </button>

      {open && (
        <div
          ref={menuRef}
          popover="manual"
          role="listbox"
          className="model-select-menu"
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).tagName !== 'INPUT') {
              e.preventDefault();
            }
          }}
        >
          {searchable && (
            <div className="model-select-search-wrap">
              <Search size={14} style={{ color: 'var(--fg-muted)', flex: 'none' }} />
              <input
                ref={searchInputRef}
                type="text"
                className="model-select-search-input"
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleNavigationKey}
              />
            </div>
          )}
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={SPRING_POPOVER}
            style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
          >
            {visibleOptions.length === 0 ? (
              <div className="model-select-empty">未匹配到可用模型，请更换关键词</div>
            ) : (
              visibleOptions.map((opt, idx) => {
                const showGroup = opt.group && (idx === 0 || visibleOptions[idx - 1]?.group !== opt.group);
                return (
                  <div key={`${opt.value}-${idx}`}>
                    {showGroup && <div className="model-select-group-label">{opt.group}</div>}
                    <button
                      type="button"
                      role="option"
                      aria-selected={opt.value === value}
                      data-active={idx === activeIndex ? 'true' : undefined}
                      disabled={opt.disabled}
                      className="model-select-option"
                      onMouseEnter={() => {
                        if (!opt.disabled) setActiveIndex(idx);
                      }}
                      onClick={() => {
                        if (!opt.disabled) commit(opt.value);
                      }}
                    >
                      <span className="model-select-check" aria-hidden="true">
                        {opt.value === value && <Check size={14} />}
                      </span>
                      {opt.leading}
                      <span className="model-select-option-label">{opt.label}</span>
                    </button>
                  </div>
                );
              })
            )}
          </motion.div>
        </div>
      )}
    </div>
  );
}
