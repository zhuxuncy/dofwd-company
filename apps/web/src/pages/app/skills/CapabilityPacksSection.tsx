import { AlertTriangle, RotateCcw, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  listEnterpriseCapabilities,
  resetEnterpriseCapabilityStandard,
  revokeEnterpriseCapabilityRule,
  updateEnterpriseCapability,
  type EnterpriseCapabilityPackView,
} from '../../../api/client';
import { AppSelect, AppSwitch } from '../../../components/form';
import { useToast } from '../../../components/ToastProvider';

const POLICY_MODE_OPTIONS = [
  { value: 'confirm_each', label: '每次先确认（按企业习惯生效）' },
  { value: 'standard_only', label: '只用标准方案（暂停企业差异）' },
];

const FIELD_LABELS: Record<string, string> = {
  confirmCopyBeforeVisual: '制图前先确认文案',
  confirmStoryboardBeforeVisual: '出图前先确认图片企划',
  candidateTitleCount: '候选标题数量',
  draftDisplayOrder: '草稿展示顺序',
};

function formatRuleSummary(rule: EnterpriseCapabilityPackView['activeRules'][number]): string {
  const parts = Object.entries(rule.change).map(([k, v]) => {
    const label = FIELD_LABELS[k] ?? k;
    if (k === 'draftDisplayOrder') {
      return `${label}：${v === 'body_first' ? '正文优先' : '标题优先'}`;
    }
    if (k === 'candidateTitleCount') {
      return `${label}：${String(v)} 个`;
    }
    return `${label}：${v ? '需要确认' : '不额外等待'}`;
  });
  return parts.join(' · ') || rule.rationale;
}

function formatScope(when: EnterpriseCapabilityPackView['activeRules'][number]['when']): string {
  const parts: string[] = [];
  if (when.projectCode) parts.push(`项目 ${when.projectCode}`);
  if (when.channel) parts.push(`渠道 ${when.channel}`);
  if (when.needsNewVisual === true) parts.push('需新制配图');
  if (when.needsNewVisual === false) parts.push('无需新配图');
  return parts.length > 0 ? parts.join(' · ') : '本企业同类任务';
}

/**
 * REQ-072: Capability pack management & enterprise policy controls for A04.
 * Strictly uses custom form components (`AppSwitch`, `AppSelect`) per REQ-067.
 */
export function CapabilityPacksSection({
  enterpriseId,
  canManage,
  refreshVersion,
}: {
  enterpriseId: string;
  canManage: boolean;
  refreshVersion: number;
}) {
  const { notify } = useToast();
  const [packs, setPacks] = useState<EnterpriseCapabilityPackView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyCapId, setBusyCapId] = useState<string | null>(null);

  const loadPacks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listEnterpriseCapabilities(enterpriseId);
      setPacks(res.capabilities);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载能力包失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [enterpriseId, notify]);

  useEffect(() => {
    void loadPacks();
  }, [loadPacks, refreshVersion]);

  async function handleToggle(pack: EnterpriseCapabilityPackView, nextEnabled: boolean) {
    setBusyCapId(pack.capabilityId);
    try {
      await updateEnterpriseCapability(enterpriseId, pack.capabilityId, { enabled: nextEnabled });
      await loadPacks();
      notify(`${pack.name}已${nextEnabled ? '启用' : '停用'}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新能力包状态失败', 'error');
    } finally {
      setBusyCapId(null);
    }
  }

  async function handleModeChange(
    pack: EnterpriseCapabilityPackView,
    nextMode: 'standard_only' | 'confirm_each',
  ) {
    setBusyCapId(pack.capabilityId);
    try {
      await updateEnterpriseCapability(enterpriseId, pack.capabilityId, { mode: nextMode });
      await loadPacks();
      notify(`已切换为${nextMode === 'standard_only' ? '只用标准方案' : '每次先确认'}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '切换工作方式失败', 'error');
    } finally {
      setBusyCapId(null);
    }
  }

  async function handleRevokeRule(pack: EnterpriseCapabilityPackView, ruleId: string) {
    setBusyCapId(pack.capabilityId);
    try {
      await revokeEnterpriseCapabilityRule(enterpriseId, pack.capabilityId, ruleId);
      await loadPacks();
      notify('已撤销该条企业习惯（已追加新修订记录）', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '撤销习惯失败', 'error');
    } finally {
      setBusyCapId(null);
    }
  }

  async function handleResetStandard(pack: EnterpriseCapabilityPackView) {
    setBusyCapId(pack.capabilityId);
    try {
      await resetEnterpriseCapabilityStandard(enterpriseId, pack.capabilityId);
      await loadPacks();
      notify(`已将「${pack.name}」恢复为官方标准方案`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '恢复标准方案失败', 'error');
    } finally {
      setBusyCapId(null);
    }
  }

  if (loading && packs.length === 0) {
    return (
      <div className="ui-card-subtle" style={{ padding: 12, fontSize: 12 }}>
        <span className="muted">正在加载专业能力包…</span>
      </div>
    );
  }

  return (
    <div className="stack" style={{ gap: 10 }} data-testid="capability-packs-section">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <strong style={{ fontSize: 'var(--text-section)' }}>
          专业能力包（{packs.filter((p) => p.ready).length} / {packs.length} 可用）
        </strong>
        <span className="muted" style={{ fontSize: 12 }}>
          按业务整包启停与管理工作习惯；共享 Skill 仅存引用，停用不影响其他包
        </span>
      </div>

      <div className="grid-2" style={{ gap: 10 }}>
        {packs.map((pack) => {
          const isBusy = busyCapId === pack.capabilityId;
          return (
            <div
              key={pack.capabilityId}
              className="ui-card stack"
              style={{ gap: 8, padding: 12 }}
              data-capability-id={pack.capabilityId}
            >
              <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div className="row-nowrap" style={{ gap: 8 }}>
                  <AppSwitch
                    size="sm"
                    checked={pack.enabled}
                    disabled={!canManage || isBusy}
                    aria-label={`启停${pack.name}`}
                    onChange={(checked) => void handleToggle(pack, checked)}
                  />
                  <strong style={{ fontSize: 13.5 }}>{pack.name}</strong>
                  <span className="ui-badge badge-muted">
                    v{pack.baseVersion} · R{pack.revision}
                  </span>
                </div>
                <span className={`ui-badge ${pack.ready ? 'badge-active' : 'badge-warn'}`}>
                  {!pack.enabled ? '已停用' : pack.ready ? '就绪' : '缺少必需技能'}
                </span>
              </div>

              <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
                {pack.description}
              </div>

              {pack.missingRequiredSkillKeys.length > 0 && (
                <div
                  className="row-nowrap"
                  style={{
                    gap: 6,
                    padding: '6px 8px',
                    borderRadius: 6,
                    fontSize: 12,
                    background: 'color-mix(in srgb, var(--status-warn) 10%, transparent)',
                    color: 'var(--status-warn)',
                  }}
                >
                  <AlertTriangle size={13} style={{ flex: 'none' }} />
                  <span>
                    缺少必需技能：{pack.missingRequiredSkillKeys.join('、')}，请在下方重新启用。
                  </span>
                </div>
              )}

              <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ minWidth: 210, flex: '1 1 210px' }}>
                  <AppSelect
                    size="sm"
                    value={pack.mode}
                    options={POLICY_MODE_OPTIONS}
                    disabled={!canManage || isBusy}
                    aria-label={`${pack.name}工作方式`}
                    onChange={(val) =>
                      void handleModeChange(pack, val as 'standard_only' | 'confirm_each')
                    }
                  />
                </div>
                {canManage && (pack.activeRules.length > 0 || pack.mode === 'standard_only') && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    disabled={isBusy}
                    onClick={() => void handleResetStandard(pack)}
                  >
                    <RotateCcw size={12} /> 恢复标准
                  </button>
                )}
              </div>

              <div className="muted" style={{ fontSize: 11.5 }}>
                引用技能：{pack.effectiveSkillKeys.length} /{' '}
                {pack.requiredSkillKeys.length + pack.optionalSkillKeys.length} 已启用
              </div>

              {pack.activeRules.length > 0 && (
                <div className="stack" style={{ gap: 6, paddingTop: 4 }}>
                  <div className="secondary" style={{ fontSize: 11.5, fontWeight: 600 }}>
                    已生效的企业习惯（{pack.activeRules.length}）
                  </div>
                  {pack.activeRules.map((rule) => (
                    <div
                      key={rule.ruleId}
                      className="row"
                      style={{
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '6px 8px',
                        borderRadius: 6,
                        background: 'var(--bg-subtle, rgba(0,0,0,0.03))',
                        fontSize: 12,
                      }}
                    >
                      <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                        <span>{formatRuleSummary(rule)}</span>
                        <span className="muted" style={{ fontSize: 11 }}>
                          范围：{formatScope(rule.when)} · R{rule.addedAtRevision}
                        </span>
                      </div>
                      {canManage && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          disabled={isBusy}
                          onClick={() => void handleRevokeRule(pack, rule.ruleId)}
                        >
                          <Undo2 size={12} /> 撤销
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
