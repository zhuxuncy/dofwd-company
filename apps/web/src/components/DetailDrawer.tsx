import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, type ReactNode } from 'react';
import { SPRING_PANEL } from '../lib/motion';

export function DetailDrawer({
  open,
  title,
  subtitle,
  width = 'md',
  headerActions,
  footer,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  width?: 'md' | 'lg';
  headerActions?: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="drawer-backdrop"
          className="drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={title}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
        >
          <motion.div
            key="drawer-panel"
            className={`detail-drawer ${width === 'lg' ? 'detail-drawer--lg' : ''}`}
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={SPRING_PANEL}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="detail-drawer-head">
              <div style={{ minWidth: 0 }}>
                <h2 style={{ margin: 0, fontSize: 'var(--text-reading)', fontWeight: 600 }}>
                  {title}
                </h2>
                {subtitle && (
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: 'var(--text-caption)' }}>
                    {subtitle}
                  </p>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                {headerActions}
                <button
                  type="button"
                  className="ui-btn ui-btn-ghost ui-btn-icon"
                  aria-label="关闭抽屉"
                  onClick={onClose}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            <div className="detail-drawer-body">{children}</div>
            {footer && <div className="detail-drawer-footer">{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
