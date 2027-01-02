import { AlertTriangle, CheckCircle2, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  executeGoalInterventionApi,
  getGoalInterventionImpactApi,
  listInterventionsApi,
  verifyExternalReceiptApi,
  type ExternalReceiptView,
  type GoalInterventionImpactView,
  type GoalInterventionView,
  type InterventionIntent,
  type OperatingGoalStatus,
} from '../../../api/client';
import { DetailDrawer } from '../../../components/DetailDrawer';
import { AppCheckbox, AppTextarea } from '../../../components/form';
import { useToast } from '../../../components/ToastProvider';
import { Button, Feedback, Segments, Status } from '../../../design-system';
import { MarkdownMessage } from '../chat/MarkdownMessage';

const INTENT_LABELS: Record<InterventionIntent, string> = {
  inquiry: '询问',
  suggestion: '建议',
  adjust: '调整',
  pause: '暂停',
  resume: '恢复',
  terminate: '终止',
};

const INTENT_HINTS: Record<InterventionIntent, string> = {
  inquiry: '只读核实当前影响与进展，绝不会暂停或修改目标版本。',
  suggestion: '仅记录备选建议，不改变当前执行状态或控制版本。',
  adjust: '写入正式调整批注供总控跟进，不直接阻断派发。',
  pause: '立即递增控制版本并阻止新派发；外部动作将逐项生成停止回执待核对。',
  resume: '复核停派、预算上限与未核实外部回执后恢复运转。',
  terminate: '停止新增派发并归档目标，保留历史消耗与外部回执追踪。',
};

export function OperatingInterventionDrawer({
  open,
  enterpriseId,
  goalId,
  goalStatus,
  canManage,
  onClose,
  onChanged,
}: {
  open: boolean;
  enterpriseId: string;
  goalId: string;
  goalStatus: OperatingGoalStatus;
  canManage: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { notify } = useToast();
  const [intent, setIntent] = useState<InterventionIntent>(
    goalStatus === 'paused' ? 'resume' : 'inquiry',
  );
  const [message, setMessage] = useState('');
  const [forceAckUnknown, setForceAckUnknown] = useState(false);
  const [impact, setImpact] = useState<GoalInterventionImpactView | null>(null);
  const [history, setHistory] = useState<GoalInterventionView[]>([]);
  const [unverifiedReceipts, setUnverifiedReceipts] = useState<ExternalReceiptView[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [impRes, intRes] = await Promise.all([
        getGoalInterventionImpactApi(enterpriseId, goalId),
        listInterventionsApi(enterpriseId, goalId),
      ]);
      setImpact(impRes.impact);
      setHistory(intRes.interventions);
      setUnverifiedReceipts(intRes.unverifiedReceipts);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载影响评估失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [enterpriseId, goalId, notify]);

  useEffect(() => {
    if (!open) return;
    setIntent(goalStatus === 'paused' ? 'resume' : 'inquiry');
    setMessage('');
    setForceAckUnknown(false);
    void loadData();
  }, [open, goalStatus, loadData]);

  async function handleSubmit() {
    if (message.trim().length < 2) {
      notify('请填写具体说明或问题（至少 2 个字）', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const res = await executeGoalInterventionApi(enterpriseId, goalId, {
        intent,
        message: message.trim(),
        forceAckUnknownReceipts: intent === 'resume' ? forceAckUnknown : false,
      });
      notify(res.intervention.responseSummary, 'success');
      setMessage('');
      setForceAckUnknown(false);
      await loadData();
      onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : '提交干预操作失败', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerifyReceipt(
    receiptId: string,
    status: 'confirmed_stopped' | 'manual_verified',
  ) {
    setSubmitting(true);
    try {
      await verifyExternalReceiptApi(enterpriseId, receiptId, {
        status,
        note: status === 'confirmed_stopped' ? '确认外部动作已停止' : '已完成人工核验',
      });
      notify('已更新外部回执核验状态', 'success');
      await loadData();
      onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : '核验回执失败', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  const intentOptions: Array<{ id: InterventionIntent; label: string }> =
    goalStatus === 'paused'
      ? [
          { id: 'inquiry', label: '询问' },
          { id: 'suggestion', label: '建议' },
          { id: 'resume', label: '恢复' },
          { id: 'terminate', label: '终止' },
        ]
      : [
          { id: 'inquiry', label: '询问' },
          { id: 'suggestion', label: '建议' },
          { id: 'adjust', label: '调整' },
          { id: 'pause', label: '暂停' },
          { id: 'terminate', label: '终止' },
        ];

  const isMutation =
    intent === 'adjust' || intent === 'pause' || intent === 'resume' || intent === 'terminate';

  return (
    <DetailDrawer
      open={open}
      title="事后干预与影响核对"
      subtitle="区分询问、建议与正式控制动作；暂停时逐项核对外部回执"
      onClose={onClose}
    >
      <div className="df-ui df-stack">
        {loading && !impact ? (
          <Feedback state="loading" title="正在评估当前影响范围…" />
        ) : impact ? (
          <div className="df-panel-subtle df-stack" style={{ gap: 8 }}>
            <div className="df-row">
              <strong style={{ fontSize: 'var(--text-support)' }}>当前影响快照</strong>
              <span className="df-caption">控制版本 v{impact.controlRevision}</span>
            </div>
            <dl className="df-facts">
              <div>
                <dt>已耗预算</dt>
                <dd>
                  ¥{impact.spentRmb.toFixed(2)} / ¥{impact.budgetCapRmb.toFixed(2)}
                </dd>
              </div>
              <div>
                <dt>在途步骤</dt>
                <dd>
                  执行中 {impact.runningNodeCount} · 待排期 {impact.pendingNodeCount} · 观察中{' '}
                  {impact.watchingNodeCount}
                </dd>
              </div>
              <div>
                <dt>关联外发</dt>
                <dd>
                  {impact.publishedActions.length} 项（待核实停止回执 {impact.unverifiedReceiptCount}{' '}
                  项）
                </dd>
              </div>
            </dl>
          </div>
        ) : null}

        {unverifiedReceipts.length > 0 && (
          <div
            className="df-panel df-stack"
            style={{
              gap: 8,
              borderColor: 'color-mix(in srgb, var(--status-danger) 40%, var(--border-subtle))',
            }}
          >
            <div className="df-inline" style={{ gap: 6 }}>
              <ShieldAlert size={15} style={{ color: 'var(--df-issue)' }} />
              <strong style={{ fontSize: 'var(--text-support)' }}>
                待核实外部停止回执（{unverifiedReceipts.length}）
              </strong>
            </div>
            {unverifiedReceipts.map((rec) => (
              <div
                key={rec.id}
                className="df-panel-subtle df-stack"
                style={{ gap: 6, padding: '10px 12px' }}
              >
                <div className="df-row">
                  <strong style={{ fontSize: 'var(--text-caption)' }}>
                    {rec.channel} · {rec.externalRef.slice(0, 36)}
                  </strong>
                  <Status kind="issue">外部未知</Status>
                </div>
                {canManage && (
                  <div className="df-inline" style={{ gap: 6 }}>
                    <Button
                      variant="primary"
                      disabled={submitting}
                      onClick={() => void handleVerifyReceipt(rec.id, 'confirmed_stopped')}
                    >
                      确认已停止
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={submitting}
                      onClick={() => void handleVerifyReceipt(rec.id, 'manual_verified')}
                    >
                      人工已核验
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="df-panel df-stack" style={{ gap: 10 }}>
          <Segments
            label="选择干预意图"
            options={intentOptions}
            value={intent}
            onChange={setIntent}
          />
          <p className="df-caption">{INTENT_HINTS[intent]}</p>
          <AppTextarea
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={
              intent === 'inquiry'
                ? '例如：渠道 B 目前花了多少钱，暂停会影响哪些排期？'
                : intent === 'pause'
                  ? '说明暂停原因，以便核对回执与后续恢复…'
                  : '填写具体意见或说明…'
            }
          />
          {intent === 'resume' && unverifiedReceipts.length > 0 && (
            <AppCheckbox
              label="我已知悉仍有未核实的外部回执，强制恢复目标运转"
              checked={forceAckUnknown}
              onChange={setForceAckUnknown}
            />
          )}
          <div className="df-inline">
            <Button
              variant={intent === 'pause' || intent === 'terminate' ? 'danger' : 'primary'}
              disabled={submitting || (isMutation && !canManage) || message.trim().length < 2}
              onClick={() => void handleSubmit()}
            >
              提交{INTENT_LABELS[intent]}
            </Button>
          </div>
        </div>

        {history.length > 0 && (
          <div className="df-stack" style={{ gap: 8 }}>
            <strong style={{ fontSize: 'var(--text-support)' }}>干预记录</strong>
            {history.slice(0, 8).map((item) => (
              <div
                key={item.id}
                className="df-panel-subtle df-stack"
                style={{ gap: 4, padding: '10px 12px' }}
              >
                <div className="df-row">
                  <span className="df-inline" style={{ gap: 6 }}>
                    {item.status === 'awaiting_receipts' ? (
                      <AlertTriangle size={13} style={{ color: 'var(--df-issue)' }} />
                    ) : (
                      <CheckCircle2 size={13} style={{ color: 'var(--df-result)' }} />
                    )}
                    <strong style={{ fontSize: 'var(--text-caption)' }}>
                      {INTENT_LABELS[item.intent]} · v{item.controlRevisionAtAction}
                    </strong>
                  </span>
                  <span className="df-caption">
                    {new Date(item.createdAt).toLocaleString('zh-CN')}
                  </span>
                </div>
                <p style={{ fontSize: 'var(--text-caption)', color: 'var(--fg-primary)' }}>
                  {item.message}
                </p>
                <div className="df-caption" style={{ display: 'block', lineHeight: 1.55 }}>
                  <MarkdownMessage text={item.responseSummary} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </DetailDrawer>
  );
}
