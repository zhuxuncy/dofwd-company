import { Check, ChevronDown } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { SPRING_POPOVER } from '../lib/motion';

export interface AppSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface AppSelectGroup {
  label: string;
  options: AppSelectOption[];
}

export interface AppSelectProps {
  value: string;
  onChange: (value: string) => void;
  options?: AppSelectOption[];
  groups?: AppSelectGroup[];
  placeholder?: string;
  disabled?: boolean;
  size?: 'md' | 'sm';
  fitContent?: boolean;
  className?: string;
  style?: CSSProperties;
  'aria-label'?: string;
  id?: string;
}

interface MenuCoords {
  top: number;
  left: number;
  minWidth: number;
  maxHeight: number;
  openUp: boolean;
}

/**
 * Custom portal-based select dropdown replacing native OS `<select>` popups
 * across all modals, drawers, and toolbars with consistent Linear / Feishu styling.
 */
export function AppSelect({
  value,
  onChange,
  options,
  groups,
  placeholder = '请选择',
  disabled = false,
  size = 'md',
  fitContent = false,
  className,
  style,
  'aria-label': ariaLabel,
  id,
}: AppSelectProps) {
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<MenuCoords | null>(null);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);

  const flatOptions = useMemo<AppSelectOption[]>(() => {
    if (groups && groups.length > 0) {
      return groups.flatMap((g) => g.options);
    }
    return options ?? [];
  }, [groups, options]);

  const selectedOption = useMemo(
    () => flatOptions.find((opt) => opt.value === value) ?? null,
    [flatOptions, value],
  );

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const gap = 6;
    const margin = 8;
    const estMenuHeight = Math.min(280, Math.max(44, flatOptions.length * 36 + (groups?.length ?? 0) * 26 + 12));
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openUp = spaceBelow < Math.min(estMenuHeight, 200) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(300, openUp ? spaceAbove - gap : spaceBelow - gap));
    const minWidth = Math.max(rect.width, 132);
    const maxLeft = Math.max(margin, window.innerWidth - minWidth - margin);
    const left = Math.min(Math.max(margin, rect.left), maxLeft);
    const top = openUp ? rect.top - gap : rect.bottom + gap;
    setCoords({ top, left, minWidth, maxHeight, openUp });
  }, [flatOptions.length, groups?.length]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const curIdx = flatOptions.findIndex((o) => o.value === value && !o.disabled);
    setHighlightedIdx(curIdx >= 0 ? curIdx : flatOptions.findIndex((o) => !o.disabled));

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onResize = () => updatePosition();
    const onScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      updatePosition();
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, updatePosition, flatOptions, value]);

  function handleSelect(opt: AppSelectOption) {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleTriggerKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      let next = highlightedIdx;
      for (let i = 0; i < flatOptions.length; i += 1) {
        next = (next + 1) % flatOptions.length;
        if (!flatOptions[next]?.disabled) break;
      }
      setHighlightedIdx(next);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      let prev = highlightedIdx;
      for (let i = 0; i < flatOptions.length; i += 1) {
        prev = (prev - 1 + flatOptions.length) % flatOptions.length;
        if (!flatOptions[prev]?.disabled) break;
      }
      setHighlightedIdx(prev);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const chosen = flatOptions[highlightedIdx];
      if (chosen && !chosen.disabled) handleSelect(chosen);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  }

  let runningIdx = -1;
  const renderOption = (opt: AppSelectOption) => {
    runningIdx += 1;
    const myIdx = runningIdx;
    const isSelected = opt.value === value;
    const isHighlighted = myIdx === highlightedIdx;
    return (
      <button
        key={`${opt.value}-${myIdx}`}
        type="button"
        role="option"
        aria-selected={isSelected}
        disabled={opt.disabled}
        className={`app-select-option${isSelected ? ' is-selected' : ''}${isHighlighted ? ' is-highlighted' : ''}`}
        onMouseEnter={() => {
          if (!opt.disabled) setHighlightedIdx(myIdx);
        }}
        onClick={() => handleSelect(opt)}
      >
        <span className="app-select-option-label">{opt.label}</span>
        {isSelected && <Check size={14} className="app-select-check" aria-hidden="true" />}
      </button>
    );
  };

  const triggerClasses = [
    'app-select-trigger',
    size === 'sm' ? 'is-sm' : '',
    fitContent ? 'is-fit' : '',
    open ? 'is-open' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        className={triggerClasses}
        style={style}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className={`app-select-value${!selectedOption ? ' is-placeholder' : ''}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown size={14} className="app-select-chevron" aria-hidden="true" />
      </button>

      {createPortal(
        <AnimatePresence>
          {open && coords && (
            <div
              className="app-select-menu-pos"
              style={{
                top: coords.top,
                left: coords.left,
                minWidth: coords.minWidth,
                maxWidth: 'min(26rem, calc(100vw - 16px))',
                transform: coords.openUp ? 'translateY(-100%)' : undefined,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <motion.div
                ref={menuRef}
                id={listboxId}
                role="listbox"
                className={`app-select-menu${coords.openUp ? ' is-up' : ''}`}
                style={{
                  maxHeight: coords.maxHeight,
                  transformOrigin: coords.openUp ? 'bottom center' : 'top center',
                }}
                initial={{ opacity: 0, scale: 0.96, y: coords.openUp ? 4 : -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: coords.openUp ? 4 : -4 }}
                transition={SPRING_POPOVER}
              >
                {groups && groups.length > 0 ? (
                  groups.map((group) => (
                    <div key={group.label} className="app-select-group">
                      <div className="app-select-group-label">{group.label}</div>
                      {group.options.map(renderOption)}
                    </div>
                  ))
                ) : flatOptions.length > 0 ? (
                  flatOptions.map(renderOption)
                ) : (
                  <div className="app-select-empty">暂无可选项</div>
                )}
              </motion.div>
            </div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
