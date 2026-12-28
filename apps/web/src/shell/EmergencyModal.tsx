import { ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { apiRequest, type ProjectRecord } from '../api/client';
import { AppSelect } from '../components/AppSelect';
import { useToast } from '../components/ToastProvider';

export function EmergencyModal({
  open,
  enterpriseId,
  projects,
  onClose,
  onDone,
}: {
  open: boolean;
  enterpriseId: string;
  projects: ProjectRecord[];
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const { notify } = useToast();
  const [mode, setMode] = useState<'stop' | 'takeover'>('stop');
  const [projectScope, setProjectScope] = useState('*');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterpriseId}/control/emergency`, {
        method: 'POST',
        body: JSON.stringify({ projectScope, mode, reason }),
      });
      setReason('');
      await onDone();
      notify(mode === 'takeover' ? '已启动人工接管并写入审计日志' : '已触发紧急停派并写入审计日志', 'success');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="独立紧急停派与接管">
      <form className="modal-panel modal-sm" onSubmit={submit} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ gap: 10 }}>
          <span
            className="role-avatar"
            style={{ width: 34, height: 34, background: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
          >
            <ShieldAlert size={18} />
          </span>
          <div>
            <h2 style={{ margin: 0, fontSize: 'var(--text-title)' }}>独立紧急停派 / 人工接管</h2>
            <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>
              直连可信控制面，不依赖队列与模型服务，生效即阻断对应范围资格校验
            </p>
          </div>
        </div>
        {error && <div className="alert-box alert-error">{error}</div>}
        <label className="ui-label">
          控制模式
          <div className="seg-tabs" style={{ width: '100%' }}>
            <button
              type="button"
              style={{ flex: 1, justifyContent: 'center' }}
              className={`seg-tab ${mode === 'stop' ? 'active' : ''}`}
              onClick={() => setMode('stop')}
            >
              紧急停派
            </button>
            <button
              type="button"
              style={{ flex: 1, justifyContent: 'center' }}
              className={`seg-tab ${mode === 'takeover' ? 'active' : ''}`}
              onClick={() => setMode('takeover')}
            >
              人工接管
            </button>
          </div>
        </label>
        <label className="ui-label">
          作用范围
          <AppSelect
            value={projectScope}
            onChange={setProjectScope}
            options={[
              { value: '*', label: '全企业全部项目 (*)' },
              ...projects.map((p) => ({ value: p.code, label: `${p.name}（${p.code}）` })),
            ]}
          />
        </label>
        <label className="ui-label">
          操作原因（必填，写入不可变审计日志）
          <textarea
            className="ui-textarea"
            rows={3}
            required
            minLength={2}
            placeholder="例如：发现未经核验的对外主张，立即暂停推广任务"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="ui-btn ui-btn-sm" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="ui-btn ui-btn-sm ui-btn-danger" disabled={busy}>
            {busy ? '提交中…' : mode === 'takeover' ? '确认人工接管' : '确认紧急停派'}
          </button>
        </div>
      </form>
    </div>
  );
}
