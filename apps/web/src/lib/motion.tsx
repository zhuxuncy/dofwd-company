import {
  motion,
  useMotionValueEvent,
  useSpring,
  type Transition,
} from 'motion/react';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';

/** Snappy tactile spring for buttons, circular pills, toggles, and active indicators. */
export const SPRING_SNAPPY: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 32,
  mass: 0.8,
};

/** Controlled physical spring for sidebar collapse and right preview split pane slide. */
export const SPRING_PANEL: Transition = {
  type: 'spring',
  stiffness: 340,
  damping: 34,
  mass: 0.9,
};

/** Crisp spring for dropdowns, '+' composer menu, '@'/'/' popovers, and toolbox overlay. */
export const SPRING_POPOVER: Transition = {
  type: 'spring',
  stiffness: 460,
  damping: 30,
  mass: 0.7,
};

/** Smooth list reflow spring for discrete cards, tabs, and collapsible sections. */
export const SPRING_LIST: Transition = {
  type: 'spring',
  stiffness: 360,
  damping: 30,
  mass: 0.85,
};

/**
 * Animates discrete numeric counters (unread badges, task counts, KPI metrics)
 * with spring physics while rendering exact values immediately on mount.
 */
export function AnimatedNumber({
  value,
  format,
  className,
}: {
  value: number;
  format?: (n: number) => string;
  className?: string;
}) {
  const spring = useSpring(value, { stiffness: 320, damping: 28, mass: 0.8 });
  const [display, setDisplay] = useState<number>(value);

  useEffect(() => {
    spring.set(value);
  }, [spring, value]);

  useMotionValueEvent(spring, 'change', (latest) => {
    setDisplay(Math.round(latest));
  });

  const rendered = format ? format(display) : String(display);
  return <span className={className}>{rendered}</span>;
}

/**
 * Subtle spring entrance wrapper for page, toolbox sub-view, and room transitions.
 * Do NOT place around high-frequency streaming Markdown deltas.
 */
export function MotionPageTransition({
  motionKey,
  className,
  children,
}: {
  motionKey: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <motion.div
      key={motionKey}
      className={className}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}
    >
      {children}
    </motion.div>
  );
}

/** Unified shimmer loading skeleton block. */
export function ShimmerSkeleton({
  width = '100%',
  height = 14,
  radius = 8,
  className,
  style,
}: {
  width?: number | string;
  height?: number | string;
  radius?: number | string;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <span
      aria-hidden="true"
      className={`ui-shimmer${className ? ` ${className}` : ''}`}
      style={{ width, height, borderRadius: radius, ...style }}
    />
  );
}
