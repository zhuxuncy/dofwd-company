import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SPRING_POPOVER } from '../lib/motion';

interface TooltipCoords {
  top: number;
  left: number;
  placement: 'top' | 'bottom';
}

/**
 * Portal-rendered hover/focus tooltip with viewport clamping, auto flip,
 * and Framer Motion spring reveal. Uses an outer wrapper for CSS centering
 * so Framer Motion transforms never override positioning.
 */
export function UiTooltip({
  content,
  sub,
  children,
  delayMs = 220,
  className,
}: {
  content: string;
  sub?: string;
  children: ReactNode;
  delayMs?: number;
  className?: string;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<TooltipCoords | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const computeCoords = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const gap = 8;
    const margin = 12;
    const placement: 'top' | 'bottom' = rect.top < 84 ? 'bottom' : 'top';
    const rawCenter = rect.left + rect.width / 2;
    const halfMax = Math.min(170, (window.innerWidth - margin * 2) / 2);
    const left = Math.min(
      Math.max(margin + halfMax, rawCenter),
      window.innerWidth - margin - halfMax,
    );
    const top = placement === 'top' ? rect.top - gap : rect.bottom + gap;
    return { top, left, placement };
  }, []);

  const show = useCallback(() => {
    if (!content.trim()) return;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      const next = computeCoords();
      if (next) {
        setCoords(next);
        setOpen(true);
      }
    }, delayMs);
  }, [content, delayMs, clearTimer, computeCoords]);

  const hide = useCallback(() => {
    clearTimer();
    setOpen(false);
  }, [clearTimer]);

  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => setOpen(false);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open]);

  useEffect(() => () => clearTimer(), [clearTimer]);

  return (
    <>
      <span
        ref={anchorRef}
        className={className ? `ui-tooltip-anchor ${className}` : 'ui-tooltip-anchor'}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onMouseDown={hide}
      >
        {children}
      </span>
      {createPortal(
        <AnimatePresence>
          {open && coords && (
            <div
              className="ui-tooltip-pos"
              style={{
                top: coords.top,
                left: coords.left,
                transform: coords.placement === 'top' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
              }}
            >
              <motion.div
                role="tooltip"
                className="ui-tooltip"
                style={{
                  transformOrigin: coords.placement === 'top' ? 'bottom center' : 'top center',
                }}
                initial={{ opacity: 0, scale: 0.94, y: coords.placement === 'top' ? 4 : -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.94, y: coords.placement === 'top' ? 4 : -4 }}
                transition={SPRING_POPOVER}
              >
                <span className="ui-tooltip-title">{content}</span>
                {sub && <span className="ui-tooltip-sub">{sub}</span>}
              </motion.div>
            </div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
