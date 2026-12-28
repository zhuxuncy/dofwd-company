import { useCallback, useEffect, useRef, useState } from 'react';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return clamp(parsed, min, max);
  } catch {
    return fallback;
  }
}

export interface ResizablePaneOptions {
  side: 'left' | 'right';
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number | (() => number);
}

/**
 * Pointer-driven split-pane width controller with localStorage persistence,
 * double-click reset, and transition suppression while actively dragging.
 */
export function useResizablePane({
  side,
  storageKey,
  defaultWidth,
  minWidth,
  maxWidth,
}: ResizablePaneOptions) {
  const resolveMax = useCallback(
    () => (typeof maxWidth === 'function' ? maxWidth() : maxWidth),
    [maxWidth],
  );

  const [width, setWidth] = useState<number>(() =>
    readStoredWidth(storageKey, defaultWidth, minWidth, typeof maxWidth === 'function' ? maxWidth() : maxWidth),
  );
  const [dragging, setDragging] = useState(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(width);
  const latestWidthRef = useRef(width);
  latestWidthRef.current = width;

  useEffect(() => {
    const onResize = () => {
      const next = clamp(latestWidthRef.current, minWidth, Math.max(minWidth, resolveMax()));
      if (next !== latestWidthRef.current) {
        setWidth(next);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [minWidth, resolveMax]);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      startXRef.current = e.clientX;
      startWidthRef.current = latestWidthRef.current;
      setDragging(true);

      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const onMove = (moveEvt: PointerEvent) => {
        const delta = moveEvt.clientX - startXRef.current;
        const raw = side === 'left' ? startWidthRef.current + delta : startWidthRef.current - delta;
        const clamped = Math.round(clamp(raw, minWidth, Math.max(minWidth, resolveMax())));
        latestWidthRef.current = clamped;
        setWidth(clamped);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        setDragging(false);
        try {
          localStorage.setItem(storageKey, String(latestWidthRef.current));
        } catch {
          // Ignore storage quota errors.
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [side, minWidth, resolveMax, storageKey],
  );

  const reset = useCallback(() => {
    const next = clamp(defaultWidth, minWidth, Math.max(minWidth, resolveMax()));
    latestWidthRef.current = next;
    setWidth(next);
    try {
      localStorage.setItem(storageKey, String(next));
    } catch {
      // Ignore storage quota errors.
    }
  }, [defaultWidth, minWidth, resolveMax, storageKey]);

  return {
    width,
    dragging,
    handleProps: {
      onPointerDown,
      onDoubleClick: reset,
      role: 'separator' as const,
      'aria-orientation': 'vertical' as const,
      'aria-label': side === 'left' ? '拖动调整左侧栏宽度（双击复位）' : '拖动调整右侧预览栏宽度（双击复位）',
      title: '拖动调整宽度，双击复位',
    },
  };
}
