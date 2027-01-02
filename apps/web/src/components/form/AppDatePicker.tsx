import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clock,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import { SPRING_POPOVER } from '../../lib/motion';
import {
  buildCalendarCells,
  formatDateDisplay,
  formatDateValue,
  getTodayIso,
  parseDateValue,
  shiftYearMonth,
} from './date-utils';

export interface AppDatePickerProps {
  value: string;
  onChange: (value: string) => void;
  mode?: 'date' | 'datetime';
  placeholder?: string;
  clearable?: boolean;
  required?: boolean;
  disabled?: boolean;
  size?: 'md' | 'sm';
  id?: string;
  className?: string;
  style?: CSSProperties;
  'aria-label'?: string;
}

interface PopoverCoords {
  top: number;
  left: number;
  openUp: boolean;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] as const;

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

function wrapRange(num: number, max: number): number {
  const mod = max + 1;
  return ((num % mod) + mod) % mod;
}

/**
 * Custom portal-based calendar and date-time picker replacing native OS
 * `<input type="date">` and `<input type="datetime-local">` popups.
 */
export function AppDatePicker({
  value,
  onChange,
  mode = 'date',
  placeholder,
  clearable,
  required = false,
  disabled = false,
  size = 'md',
  id,
  className,
  style,
  'aria-label': ariaLabel,
}: AppDatePickerProps) {
  const withTime = mode === 'datetime';
  const isClearable = clearable ?? !required;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const parsedValue = useMemo(() => parseDateValue(value, withTime), [value, withTime]);
  const displayText = useMemo(() => formatDateDisplay(value, withTime), [value, withTime]);

  const now = useMemo(() => new Date(), [open]);
  const todayIso = useMemo(() => getTodayIso(now), [now]);

  const [viewYear, setViewYear] = useState(() => parsedValue?.year ?? now.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => parsedValue?.month ?? now.getMonth() + 1);
  const [draftDate, setDraftDate] = useState<{ year: number; month: number; day: number }>(() =>
    parsedValue
      ? { year: parsedValue.year, month: parsedValue.month, day: parsedValue.day }
      : { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() },
  );
  const [draftHour, setDraftHour] = useState<number>(() => parsedValue?.hour ?? now.getHours());
  const [draftMinute, setDraftMinute] = useState<number>(() => parsedValue?.minute ?? now.getMinutes());

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    const gap = 6;
    const popWidth = 286;
    const popHeight = withTime ? 378 : 318;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openUp = spaceBelow < popHeight && spaceAbove > spaceBelow;
    const maxLeft = Math.max(margin, window.innerWidth - popWidth - margin);
    const left = Math.min(Math.max(margin, rect.left), maxLeft);
    const top = openUp ? rect.top - gap : rect.bottom + gap;
    setCoords({ top, left, openUp });
  }, [withTime]);

  useEffect(() => {
    if (!open) return;
    const freshNow = new Date();
    const current = parseDateValue(value, withTime);
    if (current) {
      setViewYear(current.year);
      setViewMonth(current.month);
      setDraftDate({ year: current.year, month: current.month, day: current.day });
      setDraftHour(current.hour);
      setDraftMinute(current.minute);
    } else {
      setViewYear(freshNow.getFullYear());
      setViewMonth(freshNow.getMonth() + 1);
      setDraftDate({
        year: freshNow.getFullYear(),
        month: freshNow.getMonth() + 1,
        day: freshNow.getDate(),
      });
      setDraftHour(freshNow.getHours());
      setDraftMinute(freshNow.getMinutes());
    }
    updatePosition();

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onResize = () => updatePosition();
    const onScroll = (e: Event) => {
      if (popoverRef.current && e.target instanceof Node && popoverRef.current.contains(e.target)) return;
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
  }, [open, updatePosition, value, withTime]);

  const cells = useMemo(
    () => buildCalendarCells(viewYear, viewMonth, todayIso),
    [viewYear, viewMonth, todayIso],
  );

  const selectedIso = useMemo(() => {
    if (withTime) {
      return formatDateValue(draftDate, false);
    }
    return parsedValue ? formatDateValue(parsedValue, false) : '';
  }, [draftDate, parsedValue, withTime]);

  const shiftMonth = (delta: number) => {
    const next = shiftYearMonth(viewYear, viewMonth, delta);
    setViewYear(next.year);
    setViewMonth(next.month);
  };

  const handleSelectCell = (year: number, month: number, day: number) => {
    if (!withTime) {
      onChange(formatDateValue({ year, month, day }, false));
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    setDraftDate({ year, month, day });
    setViewYear(year);
    setViewMonth(month);
  };

  const handlePickToday = () => {
    const fresh = new Date();
    const parts = {
      year: fresh.getFullYear(),
      month: fresh.getMonth() + 1,
      day: fresh.getDate(),
      hour: fresh.getHours(),
      minute: fresh.getMinutes(),
    };
    onChange(formatDateValue(parts, withTime));
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleConfirm = () => {
    onChange(formatDateValue({ ...draftDate, hour: draftHour, minute: draftMinute }, withTime));
    setOpen(false);
    triggerRef.current?.focus();
  };

  const effectivePlaceholder = placeholder ?? (withTime ? '选择日期与时间' : '选择日期');

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        className={[
          'app-date-trigger',
          size === 'sm' ? 'is-sm' : '',
          open ? 'is-open' : '',
          className ?? '',
        ]
          .filter(Boolean)
          .join(' ')}
        style={style}
      >
        <Calendar size={14} className="app-date-icon" aria-hidden="true" />
        <span className={['app-date-value', !displayText ? 'is-placeholder' : ''].filter(Boolean).join(' ')}>
          {displayText || effectivePlaceholder}
        </span>
        {isClearable && !disabled && displayText && (
          <span
            role="button"
            tabIndex={-1}
            aria-label="清空日期"
            className="app-date-clear"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onChange('');
            }}
          >
            <X size={13} />
          </span>
        )}
      </button>

      {createPortal(
        <AnimatePresence>
          {open && coords && (
            <div
              className="app-date-popover-pos"
              style={{
                top: coords.top,
                left: coords.left,
                transform: coords.openUp ? 'translateY(-100%)' : undefined,
              }}
            >
              <motion.div
                ref={popoverRef}
                role="dialog"
                aria-label={withTime ? '选择日期与时间' : '选择日期'}
                className="app-date-popover"
                initial={{ opacity: 0, scale: 0.96, y: coords.openUp ? 4 : -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97, y: coords.openUp ? 4 : -4 }}
                transition={SPRING_POPOVER}
              >
                <div className="app-date-header">
                  <div className="app-date-nav-group">
                    <button
                      type="button"
                      className="app-date-nav-btn"
                      aria-label="上一年"
                      onClick={() => shiftMonth(-12)}
                    >
                      <ChevronsLeft size={14} />
                    </button>
                    <button
                      type="button"
                      className="app-date-nav-btn"
                      aria-label="上一月"
                      onClick={() => shiftMonth(-1)}
                    >
                      <ChevronLeft size={14} />
                    </button>
                  </div>

                  <span className="app-date-ym-label">
                    {viewYear} 年 {pad2(viewMonth)} 月
                  </span>

                  <div className="app-date-nav-group">
                    <button
                      type="button"
                      className="app-date-nav-btn"
                      aria-label="下一月"
                      onClick={() => shiftMonth(1)}
                    >
                      <ChevronRight size={14} />
                    </button>
                    <button
                      type="button"
                      className="app-date-nav-btn"
                      aria-label="下一年"
                      onClick={() => shiftMonth(12)}
                    >
                      <ChevronsRight size={14} />
                    </button>
                  </div>
                </div>

                <div className="app-date-weekdays" aria-hidden="true">
                  {WEEKDAYS.map((w) => (
                    <span key={w} className="app-date-weekday">
                      {w}
                    </span>
                  ))}
                </div>

                <div className="app-date-grid">
                  {cells.map((cell) => {
                    const isSelected = cell.iso === selectedIso;
                    return (
                      <button
                        key={cell.iso}
                        type="button"
                        className={[
                          'app-date-cell',
                          !cell.inCurrentMonth ? 'is-outside' : '',
                          cell.isToday ? 'is-today' : '',
                          isSelected ? 'is-selected' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        onClick={() => handleSelectCell(cell.year, cell.month, cell.day)}
                      >
                        {cell.day}
                      </button>
                    );
                  })}
                </div>

                {withTime && (
                  <div className="app-date-time-row">
                    <span className="app-date-time-label">
                      <Clock size={13} aria-hidden="true" /> 时间
                    </span>
                    <div className="app-date-time-controls">
                      <div className="app-date-time-unit">
                        <button
                          type="button"
                          className="app-date-time-step"
                          aria-label="减少小时"
                          onClick={() => setDraftHour((h) => wrapRange(h - 1, 23))}
                        >
                          −
                        </button>
                        <input
                          type="text"
                          inputMode="numeric"
                          aria-label="小时"
                          className="app-date-time-input"
                          value={pad2(draftHour)}
                          onChange={(e) => {
                            const digits = e.target.value.replace(/\D/g, '').slice(0, 2);
                            if (!digits) {
                              setDraftHour(0);
                              return;
                            }
                            setDraftHour(Math.min(23, Number(digits)));
                          }}
                        />
                        <button
                          type="button"
                          className="app-date-time-step"
                          aria-label="增加小时"
                          onClick={() => setDraftHour((h) => wrapRange(h + 1, 23))}
                        >
                          +
                        </button>
                      </div>
                      <span className="app-date-time-sep">:</span>
                      <div className="app-date-time-unit">
                        <button
                          type="button"
                          className="app-date-time-step"
                          aria-label="减少分钟"
                          onClick={() => setDraftMinute((m) => wrapRange(m - 1, 59))}
                        >
                          −
                        </button>
                        <input
                          type="text"
                          inputMode="numeric"
                          aria-label="分钟"
                          className="app-date-time-input"
                          value={pad2(draftMinute)}
                          onChange={(e) => {
                            const digits = e.target.value.replace(/\D/g, '').slice(0, 2);
                            if (!digits) {
                              setDraftMinute(0);
                              return;
                            }
                            setDraftMinute(Math.min(59, Number(digits)));
                          }}
                        />
                        <button
                          type="button"
                          className="app-date-time-step"
                          aria-label="增加分钟"
                          onClick={() => setDraftMinute((m) => wrapRange(m + 1, 59))}
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                <div className="app-date-footer">
                  <button type="button" className="app-date-footer-btn" onClick={handlePickToday}>
                    {withTime ? '此刻' : '今天'}
                  </button>
                  <div className="app-date-footer-actions">
                    {isClearable && (
                      <button
                        type="button"
                        className="app-date-footer-btn"
                        onClick={() => {
                          onChange('');
                          setOpen(false);
                          triggerRef.current?.focus();
                        }}
                      >
                        清空
                      </button>
                    )}
                    {withTime && (
                      <button
                        type="button"
                        className="app-date-footer-btn is-primary"
                        onClick={handleConfirm}
                      >
                        确定
                      </button>
                    )}
                  </div>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
