import { KeyRound, ShieldAlert, CheckCircle2, XCircle, ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { ConfirmationGateRecord } from '../../../api/client';

const EVIDENCE_STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  active: { label: '有效', cls: 'badge-active' },
  pending_source: { label: '待补证', cls: 'badge-warn' },
  example_level: { label: '示例级', cls: 'badge-muted' },
  revoked: { label: '已撤回', cls: 'badge-danger' },
};

const EVIDENCE_OP_LABELS: Record<'create' | 'revise' | 'revoke', string> = {
  create: '新增',
  revise: '修订',
  revoke: '撤回',
};

/**
 * Renders pending L3 human confirmation gates and secure secret-entry modal triggers
 * directly inside the active task thread, right above the composer.
 */
export function ConfirmationGateBar({
  gates,
  onDecide,
  onOpenSecretModal,
}: {
  gates: ConfirmationGateRecord[];
  onDecide: (gate: ConfirmationGateRecord, decision: 'confirm' | 'reject', note?: string) => Promise<void>;
  onOpenSecretModal: (gate: ConfirmationGateRecord) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [expandedDiffIds, setExpandedDiffIds] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);

  if (gates.length === 0) return null;

  async function submit(gate: ConfirmationGateRecord, decision: 'confirm' | 'reject') {
    setBusyId(gate.id);
    setError(null);
    try {
      await onDecide(gate, decision, notes[gate.id]?.trim() || undefined);
      setNotes((prev) => {
        const next = { ...prev };
        delete next[gate.id];
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="dsh-interaction-dock">
      {error && <div className="alert-box alert-error">{error}</div>}
      {gates.map((gate) => {
        const isSecret = gate.actionType === 'secret_entry_modal';
        const isBaseline = gate.actionType === 'baseline_change_apply';
        const isCapabilityPolicy = gate.actionType === 'capability_policy_apply';
        const isBusy = busyId === gate.id;
        const preview = gate.proposalPreview;
        const capPreview = gate.capabilityProposalPreview;
        const diffOpen = expandedDiffIds[gate.id] ?? true;
        const l1Diffs = preview?.diffPreview?.l1FieldDiffs ?? [];
        const evOps = preview?.diffPreview?.evidenceOpSummaries ?? [];

        return (
          <div
            key={gate.id}
            className="wc-card"
            style={{
              padding: '10px 12px',
              borderColor: isSecret ? 'var(--wc-accent)' : 'var(--status-warn)',
              background: isSecret
                ? 'var(--wc-surface)'
                : 'color-mix(in srgb, var(--status-warn) 6%, var(--wc-surface))',
            }}
          >
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div className="row" style={{ gap: 6, minWidth: 0 }}>
                {isCapabilityPolicy && capPreview && (
              <div
                style={{
                  marginTop: 8,
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--wc-border)',
                  background: 'var(--wc-bg)',
                  fontSize: 12,
                }}
              >
                <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <strong>{capPreview.diffPreview.capabilityName}</strong>
                  <span className="muted" style={{ fontSize: 11 }}>
                    v{capPreview.baseVersion} · R{capPreview.expectedRevision} → R{capPreview.expectedRevision + 1}
                  </span>
                </div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                  适用范围：{capPreview.diffPreview.scopeText}
                </div>
                {capPreview.diffPreview.items.length > 0 && (
                  <div className="stack" style={{ gap: 4, marginTop: 6 }}>
                    {capPreview.diffPreview.items.map((item) => (
                      <div
                        key={item.field}
                        className="row"
                        style={{
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '4px 6px',
                          borderRadius: 6,
                          background: 'color-mix(in srgb, var(--wc-border) 28%, transparent)',
                        }}
                      >
                        <span>{item.label}</span>
                        <span>
                          <span className="muted">{item.currentValue}</span>
                          {' → '}
                          <strong>{item.proposedValue}</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {capPreview.diffPreview.impactText && (
                  <div className="secondary" style={{ fontSize: 11.5, marginTop: 6, lineHeight: 1.5 }}>
                    影响说明：{capPreview.diffPreview.impactText}
                  </div>
                )}
              </div>
            )}

            {isSecret ? (
                  <KeyRound size={14} style={{ color: 'var(--wc-accent)', flex: 'none' }} />
                ) : (
                  <ShieldAlert size={14} style={{ color: 'var(--status-warn)', flex: 'none' }} />
                )}
                <strong style={{ fontSize: 13 }}>{gate.title}</strong>
              </div>
              <span className={`ui-badge ${isSecret || isCapabilityPolicy ? 'badge-brand' : 'badge-danger'}`}>
                {isSecret
                  ? '安全弹窗录入'
                  : isCapabilityPolicy
                    ? '工作方式调整确认'
                    : isBaseline
                      ? '产品资料变更确认'
                      : '需要你确认'}
              </span>
            </div>

            <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 4 }}>
              {gate.summary}
            </div>

            {isBaseline && preview && (
              <div
                style={{
                  marginTop: 8,
                  border: '1px solid var(--wc-border)',
                  borderRadius: 8,
                  background: 'var(--wc-surface)',
                  overflow: 'hidden',
                }}
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpandedDiffIds((prev) => ({ ...prev, [gate.id]: !diffOpen }))
                  }
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '6px 10px',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--wc-text)',
                  }}
                >
                  <span className="row" style={{ gap: 4 }}>
                    {diffOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    修改前后对照（产品档案 {l1Diffs.length} 项 · 事实依据 {evOps.length} 项）
                  </span>
                </button>
                {diffOpen && (
                  <div
                    className="stack"
                    style={{
                      gap: 8,
                      padding: '8px 10px',
                      borderTop: '1px solid var(--wc-border)',
                      maxHeight: 220,
                      overflowY: 'auto',
                      fontSize: 12,
                    }}
                  >
                    {l1Diffs.length > 0 && (
                      <div className="stack" style={{ gap: 4 }}>
                        <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>
                          产品档案变更
                        </div>
                        {l1Diffs.map((diff) => (
                          <div
                            key={diff.field}
                            style={{
                              padding: '5px 8px',
                              borderRadius: 6,
                              background: 'color-mix(in srgb, var(--wc-border) 28%, transparent)',
                              lineHeight: 1.45,
                            }}
                          >
                            <div style={{ fontWeight: 600, marginBottom: 2 }}>{diff.label}</div>
                            <div className="muted" style={{ fontSize: 11.5 }}>
                              改前：{diff.before}
                            </div>
                            <div style={{ fontSize: 11.5, color: 'var(--wc-text)' }}>
                              改后：{diff.after}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    {evOps.length > 0 && (
                      <div className="stack" style={{ gap: 4 }}>
                        <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>
                          事实依据变更
                        </div>
                        {evOps.map((op) => {
                          const statusMeta = op.status
                            ? EVIDENCE_STATUS_LABELS[op.status] ?? { label: op.status, cls: 'badge-muted' }
                            : null;
                          return (
                            <div
                              key={`${op.index}-${op.code}`}
                              className="row"
                              style={{
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 6,
                                flexWrap: 'wrap',
                                padding: '4px 8px',
                                borderRadius: 6,
                                background: 'color-mix(in srgb, var(--wc-border) 28%, transparent)',
                              }}
                            >
                              <div className="row" style={{ gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
                                <span className="ui-badge badge-muted">
                                  {EVIDENCE_OP_LABELS[op.op]}
                                </span>
                                <span className="mono" style={{ fontSize: 11.5 }}>
                                  {op.code}
                                </span>
                                {op.title && <span>{op.title}</span>}
                                {op.reason && (
                                  <span className="muted" style={{ fontSize: 11 }}>
                                    （{op.reason}）
                                  </span>
                                )}
                              </div>
                              {statusMeta && (
                                <span className={`ui-badge ${statusMeta.cls}`}>
                                  {statusMeta.label}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <div className="mono muted" style={{ fontSize: 10.5, paddingTop: 2 }}>
                      方案校验摘要：{preview.contentSha256.slice(0, 10)}
                    </div>
                  </div>
                )}
              </div>
            )}

            {isCapabilityPolicy && capPreview && (
              <div
                style={{
                  marginTop: 8,
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--wc-border)',
                  background: 'var(--wc-bg)',
                  fontSize: 12,
                }}
              >
                <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <strong>{capPreview.diffPreview.capabilityName}</strong>
                  <span className="muted" style={{ fontSize: 11 }}>
                    v{capPreview.baseVersion} · R{capPreview.expectedRevision} → R{capPreview.expectedRevision + 1}
                  </span>
                </div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                  适用范围：{capPreview.diffPreview.scopeText}
                </div>
                {capPreview.diffPreview.items.length > 0 && (
                  <div className="stack" style={{ gap: 4, marginTop: 6 }}>
                    {capPreview.diffPreview.items.map((item) => (
                      <div
                        key={item.field}
                        className="row"
                        style={{
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '4px 6px',
                          borderRadius: 6,
                          background: 'color-mix(in srgb, var(--wc-border) 28%, transparent)',
                        }}
                      >
                        <span>{item.label}</span>
                        <span>
                          <span className="muted">{item.currentValue}</span>
                          {' → '}
                          <strong>{item.proposedValue}</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {capPreview.diffPreview.impactText && (
                  <div className="secondary" style={{ fontSize: 11.5, marginTop: 6, lineHeight: 1.5 }}>
                    影响说明：{capPreview.diffPreview.impactText}
                  </div>
                )}
              </div>
            )}

            {isSecret ? (
              <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  disabled={isBusy}
                  onClick={() => onOpenSecretModal(gate)}
                >
                  <KeyRound size={13} /> 打开安全录入弹窗
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  disabled={isBusy}
                  onClick={() => void submit(gate, 'reject')}
                >
                  暂不录入
                </button>
              </div>
            ) : (
              <div className="stack" style={{ gap: 6, marginTop: 8 }}>
                <input
                  className="ui-input"
                  style={{ minHeight: 32, fontSize: 12 }}
                  placeholder="可选备注（写入不可变审计日志）…"
                  value={notes[gate.id] ?? ''}
                  onChange={(e) => setNotes((prev) => ({ ...prev, [gate.id]: e.target.value }))}
                />
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={isBusy}
                    onClick={() => void submit(gate, 'confirm')}
                  >
                    <CheckCircle2 size={13} />{' '}
                    {isBusy
                      ? '执行中…'
                      : isCapabilityPolicy
                        ? '以后这样做'
                        : isBaseline
                          ? '确认并原子生效'
                          : '确认执行'}
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    disabled={isBusy}
                    onClick={() => void submit(gate, 'reject')}
                  >
                    <XCircle size={13} /> 拒绝
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
