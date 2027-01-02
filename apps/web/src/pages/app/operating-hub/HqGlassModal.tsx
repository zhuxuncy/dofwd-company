import { X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';

/**
 * Centered frosted glass modal for wide/focused HQ views (Staff Workbench,
 * Company Charter, Result Showcase, New Goal Wizard) so content breathes in
 * multi-column layouts instead of being squeezed into narrow side drawers.
 */
export function HqGlassModal({
  open,
  title,
  subtitle,
  maxWidth = 880,
  headerExtra,
  footer,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  maxWidth?: number;
  headerExtra?: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="ohq-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className="ohq-modal-card"
        style={{ maxWidth }}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="ohq-modal-head">
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, overflowWrap: 'anywhere' }}>
              {title}
            </h2>
            {subtitle && (
              <p
                className="muted"
                style={{ margin: '3px 0 0', fontSize: 12.5, overflowWrap: 'anywhere' }}
              >
                {subtitle}
              </p>
            )}
          </div>
          <div className="row" style={{ gap: 8, flex: 'none', alignItems: 'center' }}>
            {headerExtra}
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              onClick={onClose}
              aria-label="关闭弹窗"
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="ohq-modal-body">{children}</div>

        {footer && <footer className="ohq-modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}
