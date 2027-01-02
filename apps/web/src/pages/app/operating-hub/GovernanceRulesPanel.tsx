import { AlertTriangle, CheckCircle2, Plus, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  activateGovernancePolicyApi,
  disableGovernancePolicyApi,
  draftGovernancePolicyApi,
  listGovernancePoliciesApi,
  previewGovernancePolicyApi,
  type GovernancePolicyDraft,
  type GovernancePolicyMaterial,
  type GovernancePolicyPreviewView,
  type GovernancePolicyRuleView,
  type GovernancePolicyScope,
} from '../../../api/client';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { AppCheckbox, AppTextarea } from '../../../components/form';
import { useToast } from '../../../components/ToastProvider';
import {
  ApprovalChoice,
  Button,
  Feedback,
  Segments,
  Status,
} from '../../../design-system';
import { MotionPageTransition } from '../../../lib/motion';

const SCOPE_OPTIONS: readonly { id: GovernancePolicyScope; label: string }[] = [
  { id: 'all_new', label: '全部新品' },
  { id: 'normal_new', label: '仅常规新品' },
  { id: 'brand_launch', label: '仅品牌首发' },
];

const SCOPE_LABELS: Record<GovernancePolicyScope, string> = {
  all_new: '全部新品',
  normal_new: '仅常规新品',
  brand_launch: '仅品牌首发',
};

const MATERIAL_OPTIONS: Array<{ key: GovernancePolicyMaterial; label: string }> = [
  { key: 'price', label: '定价' },
  { key: 'inventory', label: '库存' },
  { key: 'risk', label: '风险' },
];

const OUTCOME_LABELS: Record<string, { label: string; kind: 'result' | 'decision' | 'issue' }> = {
  ALLOW: { label: '允许继续原检查', kind: 'result' },
  WAIT_MATERIAL: { label: '等待补齐材料', kind: 'issue' },
  WAIT_APPROVAL: { label: '等待人工批准', kind: 'decision' },
  BLOCKED: { label: '已阻止放行', kind: 'issue' },
  DENY: { label: '禁止执行', kind: 'issue' },
};

function makeRequestId(): string {
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function GovernanceRulesPanel({
  enterpriseId,
  canManage,
  onChanged,
}: {
  enterpriseId: string;
  canManage: boolean;
  onChanged?: () => void;
}) {
  const { notify } = useToast();
  const [subTab, setSubTab] = useState<'active' | 'create'>('active');
  const [currentRevision, setCurrentRevision] = useState(0);
  const [rules, setRules] = useState<GovernancePolicyRuleView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [sourceText, setSourceText] = useState(
    '以后新品上市前开一次上市会，讨论定价、库存和风险。',
  );
  const [draft, setDraft] = useState<GovernancePolicyDraft | null>(null);
  const [unresolvedNotes, setUnresolvedNotes] = useState<string[]>([]);
  const [preview, setPreview] = useState<GovernancePolicyPreviewView | null>(null);
  const [ackChecked, setAckChecked] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [disableTarget, setDisableTarget] = useState<GovernancePolicyRuleView | null>(null);

  const loadRules = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await listGovernancePoliciesApi(enterpriseId);
      setCurrentRevision(res.currentRevision);
      setRules(res.rules);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载企业治理规则失败');
    } finally {
      setLoading(false);
    }
  }, [enterpriseId]);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  const activeRules = rules.filter((r) => r.status === 'active');
  const disabledRules = rules.filter((r) => r.status !== 'active');

  async function handleGenerateDraft() {
    if (!sourceText.trim()) return;
    setBusy(true);
    setPreview(null);
    setAckChecked({});
    try {
      const res = await draftGovernancePolicyApi(enterpriseId, sourceText);
      setDraft(res.draft);
      setUnresolvedNotes(res.unrecognizedNotes);
    } catch (err) {
      notify(err instanceof Error ? err.message : '生成规则名片失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  function updateDraft(patch: Partial<GovernancePolicyDraft>) {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    // Any draft edit invalidates previous preview & conflict acknowledgements (Jeff §19).
    setPreview(null);
    setAckChecked({});
  }

  async function handlePreview() {
    if (!draft || !draft.afterMeeting) return;
    setBusy(true);
    setAckChecked({});
    try {
      const res = await previewGovernancePolicyApi(enterpriseId, draft);
      setPreview(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : '预览规则影响失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleActivate() {
    if (!preview || preview.hasHardConflict) return;
    const ackIds = preview.requiredAckIds.filter((id) => ackChecked[id]);
    if (ackIds.length < preview.requiredAckIds.length) {
      notify('请先勾选确认所有差异提示', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await activateGovernancePolicyApi(enterpriseId, {
        previewId: preview.previewId,
        expectedRevision: preview.baseSetRevision,
        ackIds,
        requestId: makeRequestId(),
      });
      notify(`规则 ${res.rule.ruleCode} 已生效（规则集 v${res.currentRevision}）`, 'success');
      setDraft(null);
      setPreview(null);
      setAckChecked({});
      setSubTab('active');
      await loadRules();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '启用规则失败，请重新预览', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleDisableRule(rule: GovernancePolicyRuleView) {
    setBusy(true);
    try {
      await disableGovernancePolicyApi(enterpriseId, rule.id, '企业管理员主动停用');
      notify(`已停用规则 ${rule.ruleCode}`, 'success');
      setDisableTarget(null);
      await loadRules();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '停用规则失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  const allAcksChecked =
    preview !== null && preview.requiredAckIds.every((id) => ackChecked[id] === true);

  return (
    <div className="df-ui df-stack">
      <div className="df-row">
        <Segments
          label="管理规则视图"
          options={[
            { id: 'active', label: `已生效 (${activeRules.length})` },
            ...(canManage ? [{ id: 'create' as const, label: '新建规则' }] : []),
          ]}
          value={subTab}
          onChange={setSubTab}
        />
        <span className="df-caption" style={{ fontVariantNumeric: 'tabular-nums' }}>
          当前规则集 v{currentRevision} · 生效后统一拦截已接入的正式发布入口
        </span>
      </div>

      <MotionPageTransition motionKey={subTab}>
      {subTab === 'active' && (
        <div className="df-stack">
          {loading ? (
            <Feedback state="loading" title="正在加载治理规则…" />
          ) : loadError ? (
            <Feedback state="error" title="加载治理规则失败">
              <p className="df-caption">{loadError}</p>
              <Button onClick={() => void loadRules()}>重试</Button>
            </Feedback>
          ) : activeRules.length === 0 ? (
            <Feedback state="empty" title="当前暂无生效的企业治理规则">
              <p className="df-caption">
                未配置规则时，现有推广发布流程保持默认行为。你可以用一句话建立「新品上市会」等硬规矩。
              </p>
              {canManage && (
                <Button variant="primary" onClick={() => setSubTab('create')}>
                  <Plus size={15} /> 新建规则
                </Button>
              )}
            </Feedback>
          ) : (
            <div className="df-panel df-stack">
              {activeRules.map((rule, idx) => (
                <div
                  key={rule.id}
                  style={{
                    display: 'grid',
                    gap: 8,
                    paddingBottom: idx < activeRules.length - 1 ? 14 : 0,
                    borderBottom:
                      idx < activeRules.length - 1 ? '1px solid var(--df-line)' : 'none',
                  }}
                >
                  <div className="df-row">
                    <div className="df-inline">
                      <Status kind={rule.afterMeeting === 'wait' ? 'decision' : 'result'}>
                        {rule.ruleCode} · v{rule.revision}
                      </Status>
                      <strong>{rule.title}</strong>
                    </div>
                    {canManage && (
                      <Button variant="danger" disabled={busy} onClick={() => setDisableTarget(rule)}>
                        停用
                      </Button>
                    )}
                  </div>
                  <p className="df-caption">
                    适用范围：{SCOPE_LABELS[rule.scope]} · 会后处理：
                    {rule.afterMeeting === 'wait'
                      ? `等待 ${rule.approverRole === 'admin' ? '管理员' : '企业主'} 批准本版后再发布`
                      : '不新增审批（其他强制规则仍有效）'}
                    {' · '}必查材料：
                    {rule.materials
                      .map((m) => MATERIAL_OPTIONS.find((o) => o.key === m)?.label ?? m)
                      .join('、')}
                  </p>
                  {rule.sourceText && (
                    <p className="df-caption" style={{ fontStyle: 'italic' }}>
                      原话：「{rule.sourceText}」
                    </p>
                  )}
                </div>
              ))}
              {disabledRules.length > 0 && (
                <p className="df-caption">另有 {disabledRules.length} 条历史/已停用规则已留痕归档。</p>
              )}
            </div>
          )}
        </div>
      )}

      {subTab === 'create' && canManage && (
        <div className="df-two-col">
          {/* Left: Natural language -> editable rule card */}
          <div className="df-panel df-stack">
            <div>
              <h3>1. 描述一条管理要求</h3>
              <p className="df-caption" style={{ marginTop: 4 }}>
                系统只提取可核验条件，不会擅自猜测是否需要等你审批。
              </p>
            </div>
            <div className="df-stack" style={{ gap: 6 }}>
              <label style={{ fontSize: 'var(--text-body)', fontWeight: 600 }}>管理要求原话</label>
              <AppTextarea
                rows={3}
                value={sourceText}
                onChange={(e) => setSourceText(e.target.value)}
                placeholder="例如：以后新品上市前开一次上市会，等我批准后再正式发布。"
              />
              <div className="df-inline" style={{ gap: 6 }}>
                <span className="df-caption">示例：</span>
                <Button
                  variant="plain"
                  style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
                  onClick={() =>
                    setSourceText('以后新品上市前开一次上市会，讨论定价、库存和风险。')
                  }
                >
                  新品上市前开会（未定审批）
                </Button>
                <Button
                  variant="plain"
                  style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
                  onClick={() =>
                    setSourceText('以后品牌首发上市前开一次会，等我批准后再正式发布。')
                  }
                >
                  品牌首发等我批准后再发
                </Button>
              </div>
            </div>
            <div className="df-inline">
              <Button variant="primary" disabled={busy || !sourceText.trim()} onClick={() => void handleGenerateDraft()}>
                <ShieldCheck size={15} /> {draft ? '重新生成规则名片' : '生成规则名片'}
              </Button>
            </div>

            {draft && (
              <div
                className="df-stack"
                style={{ paddingTop: 14, borderTop: '1px solid var(--df-line)' }}
              >
                <h3>2. 确认规则名片</h3>
                {unresolvedNotes.map((note, idx) => (
                  <Feedback key={idx} state="stale" title={note} />
                ))}

                <div className="df-stack" style={{ gap: 6 }}>
                  <span style={{ fontSize: 'var(--text-body)', fontWeight: 600 }}>适用范围</span>
                  <Segments
                    label="适用范围"
                    options={SCOPE_OPTIONS}
                    value={draft.scope}
                    onChange={(scope) => updateDraft({ scope })}
                  />
                </div>

                <div className="df-stack" style={{ gap: 6 }}>
                  <span style={{ fontSize: 'var(--text-body)', fontWeight: 600 }}>会前材料</span>
                  <div className="df-inline" style={{ gap: 16 }}>
                    {MATERIAL_OPTIONS.map((mat) => {
                      const checked = draft.materials.includes(mat.key);
                      return (
                        <AppCheckbox
                          key={mat.key}
                          label={mat.label}
                          checked={checked}
                          onChange={(nextChecked) => {
                            const next = nextChecked
                              ? [...new Set([...draft.materials, mat.key])]
                              : draft.materials.filter((m) => m !== mat.key);
                            if (next.length === 0) return;
                            updateDraft({ materials: next });
                          }}
                        />
                      );
                    })}
                  </div>
                </div>

                <ApprovalChoice
                  mode={draft.afterMeeting}
                  onChange={(afterMeeting) =>
                    updateDraft({
                      afterMeeting,
                      approverRole: afterMeeting === 'wait' ? 'owner' : null,
                    })
                  }
                />
                {draft.afterMeeting === null && (
                  <p className="df-caption" data-kind="issue">
                    原话未明确等待方式，请先选择「等待我批准」或「不新增审批」。
                  </p>
                )}

                <div className="df-actions df-inline">
                  <Button
                    variant="primary"
                    disabled={busy || draft.afterMeeting === null}
                    onClick={() => void handlePreview()}
                  >
                    预览生效结果
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Right: Boundary explanation + conflict preview + activate */}
          <div className="df-panel df-stack">
            <h3>生效边界与冲突预演</h3>
            <dl className="df-facts">
              <div>
                <dt>触发时机</dt>
                <dd>进入上市准备阶段，并在正式发布前二次硬拦截</dd>
              </div>
              <div>
                <dt>受控动作</dt>
                <dd>推广页发布、聊天内直接发布、确认闸门发布（未获批绝不扣预算）</dd>
              </div>
              <div>
                <dt>继续进行</dt>
                <dd>调研、备稿、改稿与内部核验不受影响</dd>
              </div>
            </dl>
            <p className="df-caption">
              无法自动拦截系统外的线下上架或手工外发，此类场景仅记录人工核验。
            </p>

            {preview && (
              <div
                className="df-stack"
                style={{ paddingTop: 14, borderTop: '1px solid var(--df-line)' }}
              >
                <div className="df-row">
                  <strong>预演结果（基于规则集 v{preview.baseSetRevision}）</strong>
                  <Status kind={preview.hasHardConflict ? 'issue' : 'result'}>
                    {preview.hasHardConflict ? '存在硬冲突' : '可确认启用'}
                  </Status>
                </div>

                {preview.scenarios.map((sc) => {
                  const meta = OUTCOME_LABELS[sc.evaluation.outcome] ?? {
                    label: sc.evaluation.outcome,
                    kind: 'brief' as const,
                  };
                  return (
                    <div
                      key={sc.launchClass}
                      style={{
                        padding: 12,
                        borderRadius: 'var(--r-control)',
                        background: 'var(--df-wash)',
                        display: 'grid',
                        gap: 4,
                      }}
                    >
                      <div className="df-row">
                        <strong>{sc.label}</strong>
                        <Status kind={meta.kind}>{meta.label}</Status>
                      </div>
                      <p className="df-caption">{sc.evaluation.message}</p>
                    </div>
                  );
                })}

                {preview.conflicts.map((conflict) => (
                  <div
                    key={conflict.id}
                    style={{
                      padding: 12,
                      borderRadius: 'var(--r-control)',
                      border: `1px solid ${conflict.severity === 'hard' ? 'var(--df-issue)' : 'var(--df-decision)'}`,
                      display: 'grid',
                      gap: 8,
                    }}
                  >
                    <div className="df-inline">
                      <AlertTriangle
                        size={15}
                        style={{
                          color:
                            conflict.severity === 'hard' ? 'var(--df-issue)' : 'var(--df-decision)',
                        }}
                      />
                      <strong>{conflict.title}</strong>
                    </div>
                    <p className="df-caption">{conflict.message}</p>
                    {conflict.severity === 'advisory' && conflict.ackId && (
                      <AppCheckbox
                        label="我已知悉上述差异，保留既有更严格规则继续生效"
                        checked={Boolean(ackChecked[conflict.ackId])}
                        onChange={(checked) =>
                          setAckChecked((prev) => ({
                            ...prev,
                            [conflict.ackId!]: checked,
                          }))
                        }
                      />
                    )}
                  </div>
                ))}

                  <div className="df-actions df-inline">
                    <Button
                      variant="primary"
                      disabled={busy || preview.hasHardConflict || !allAcksChecked}
                      onClick={() => void handleActivate()}
                    >
                      <CheckCircle2 size={14} /> 确认启用规则
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
      )}
      </MotionPageTransition>

      {disableTarget && (
        <ConfirmDialog
          open
          title={`停用规则 ${disableTarget.ruleCode}？`}
          description={`停用后「${disableTarget.title}」将不再拦截新建活动的发布，历史审计记录会永久保留。`}
          confirmLabel="确认停用"
          danger
          onClose={() => setDisableTarget(null)}
          onConfirm={() => void handleDisableRule(disableTarget)}
        />
      )}
    </div>
  );
}
