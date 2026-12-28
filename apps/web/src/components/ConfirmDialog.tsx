import { useEffect, useState, type ReactNode } from 'react';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  requireTypedText?: string;
  requireTypedLabel?: string;
  requireTypedPlaceholder?: string;
  extraContent?: ReactNode;
  onClose: () => void;
  onConfirm: () => Promise<void> | void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  requireTypedText,
  requireTypedLabel,
  requireTypedPlaceholder,
  extraContent,
  onClose,
  onConfirm,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setTyped('');
      setError('');
      setBusy(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onClose]);

  if (!open) return null;

  const expectedText = requireTypedText?.trim() ?? '';
  const typedMatches = !expectedText || typed.trim() === expectedText;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!typedMatches || busy) return;
    setBusy(true);
    setError('');
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="modal-panel modal-sm"
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 style={{ margin: 0, fontSize: 'var(--text-title)' }}>{title}</h2>
        <p className="secondary" style={{ margin: 0, fontSize: 'var(--text-support)', lineHeight: 1.55 }}>
          {description}
        </p>

        {error && (
          <div className="alert-box alert-error" role="alert">
            {error}
          </div>
        )}

        {expectedText && (
          <label className="ui-label">
            <span>{requireTypedLabel ?? `请输入「${expectedText}」以确认此操作`}</span>
            <input
              type="text"
              className="ui-input"
              autoFocus
              autoComplete="off"
              disabled={busy}
              placeholder={requireTypedPlaceholder ?? expectedText}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </label>
        )}

        {extraContent}

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button
            type="button"
            className="ui-btn ui-btn-sm"
            disabled={busy}
            onClick={onClose}
          >
            {cancelLabel}
          </button>
          <button
            type="submit"
            className={`ui-btn ui-btn-sm ${danger ? 'ui-btn-danger' : 'ui-btn-primary'}`}
            disabled={busy || !typedMatches}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
