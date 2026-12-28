import { useEffect, useState } from 'react';

export function ConfirmModal({
  open,
  title,
  description,
  reasonLabel = '操作原因（必填，写入不可变审计日志）',
  reasonPlaceholder = '请简要说明本次变更原因',
  defaultReason = '',
  confirmText = '确认',
  danger = false,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  defaultReason?: string;
  confirmText?: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState(defaultReason);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setReason(defaultReason);
      setError('');
    }
  }, [open, defaultReason]);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (reason.trim().length < 2) {
      setError('请填写至少 2 个字符的原因');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <form className="modal-panel modal-sm" onSubmit={handleSubmit} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ margin: 0, fontSize: 'var(--text-title)' }}>{title}</h2>
        <p className="secondary" style={{ margin: 0, fontSize: 'var(--text-support)' }}>{description}</p>
        {error && <div className="alert-box alert-error">{error}</div>}
        <label className="ui-label">
          {reasonLabel}
          <textarea
            className="ui-textarea"
            rows={3}
            required
            minLength={2}
            placeholder={reasonPlaceholder}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="ui-btn ui-btn-sm" onClick={onClose}>取消</button>
          <button
            type="submit"
            className={`ui-btn ui-btn-sm ${danger ? 'ui-btn-danger' : 'ui-btn-primary'}`}
            disabled={busy}
          >
            {busy ? '处理中…' : confirmText}
          </button>
        </div>
      </form>
    </div>
  );
}
