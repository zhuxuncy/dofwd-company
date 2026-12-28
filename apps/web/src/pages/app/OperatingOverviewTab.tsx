import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  Clock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Square,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  apiRequest,
  type ControlSnapshot,
  type EnterpriseSummary,
  type OperatingOverviewResponse,
} from '../../api/client';
import { CardGridSkeleton } from '../../components/AppLoading';
import { AppSelect } from '../../components/AppSelect';
import { useToast } from '../../components/ToastProvider';
import { ToolEmptyState, ToolPageShell, type ToolPageTabItem } from '../../components/ToolPageShell';

type OperatingTab = 'mandates' | 'timeline' | 'matters';

const DECISION_LABELS: Record<string, string> = {
  continue_draft: '推进限额草稿送审',
  hold_and_inquire: '保留额度并核实缺口',
  adjust_proposal: '组合调整建议',
  pause_new_actions: '暂停新增并取证',
  stop_completed: '目标完成/停止新增',
  escalate_human: '提请真人 L3 拍板',
};

const MATTER_KIND_LABELS: Record<string, string> = {
  cohort_anomaly: 'S07 观察窗异常',
  evidence_inquiry: '取证核查',
  claim_revision: '主张/文案修正',
  support_triage: '客户反馈分流',
  telemetry_missing: '统计漏报核对',
  defect_repair: '产品缺陷修复',
  feature_request: '新增产品需求',
  business_handover: '商机交接',
  research_challenge: '反证研究',
};

const STATUS_LABELS: Record<string, string> = {
  active: '运行中',
  paused: '已暂停',
  completed: '已完成',
  expired: '已过期',
  stopped: '已停止',
  open: '处理中',
  awaiting_intake: '待接件',
  rejected_need_evidence: '拒收待补证',
  in_progress: '进行中',
  awaiting_verification: '待独立验收',
  resolved: '已解决',
  escalated_human: '待真人决策',
  pending: '待执行',
  claimed: '执行中',
  cancelled: '已取消',
  accepted: '已接收',
  rejected: '已拒收',
  supplemented: '已补证',
  verified: '已验收',
};

const TERMINAL_MATTER_STATUSES = new Set(['resolved', 'cancelled']);

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'active':
    case 'completed':
    case 'resolved':
    case 'accepted':
    case 'verified':
      return 'ui-badge badge-active';
    case 'paused':
    case 'awaiting_intake':
    case 'awaiting_verification':
    case 'escalated_human':
    case 'pending':
      return 'ui-badge badge-draft';
    case 'open':
    case 'in_progress':
    case 'claimed':
    case 'supplemented':
      return 'ui-badge badge-brand';
    case 'stopped':
    case 'rejected':
    case 'rejected_need_evidence':
      return 'ui-badge badge-danger';
    default:
      return 'ui-badge badge-muted';
  }
}

export function OperatingOverviewTab({
  enterprise,
  snapshot,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
}) {
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState<OperatingOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [selectedProjects, setSelectedProjects] = useState<string[]>(
    snapshot.projects.map((p) => p.code),
  );
  const [metricMode, setMetricMode] = useState<'autonomous_trial_save' | 'lead_conversion'>(
    enterprise.template === 'airumo-sandbox' ? 'autonomous_trial_save' : 'lead_conversion',
  );
  const [budgetCap, setBudgetCap] = useState(6);
  const [maxRounds, setMaxRounds] = useState(3);
  const [windowSeconds, setWindowSeconds] = useState(3600);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<OperatingOverviewResponse>(
        `/api/enterprises/${enterprise.id}/operating/overview`,
      );
      setData(res);
    } catch (err) {
      toast.notify(err instanceof Error ? err.message : '加载经营总览失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [enterprise.id, toast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const requestedTab = searchParams.get('tab') as OperatingTab | null;
  const effectiveTab: OperatingTab =
    requestedTab === 'mandates' || requestedTab === 'timeline' || requestedTab === 'matters'
      ? requestedTab
      : 'mandates';

  const handleTabChange = useCallback(
    (next: string) => {
      const params = new URLSearchParams(searchParams);
      params.set('tab', next);
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  async function handleCreateMandate(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !objective.trim() || selectedProjects.length === 0) {
      toast.notify('请填写标题、目标并至少选择一个项目', 'error');
      return;
    }
    setBusyId('create');
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/operating/mandates`, {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          objective: objective.trim(),
          projectCodes: selectedProjects,
          metricMode,
          budgetCapUnits: Number(budgetCap),
          maxRounds: Number(maxRounds),
          windowDurationSeconds: Number(windowSeconds),
          expiresInHours: 24 * 30,
        }),
      });
      toast.notify('已创建经营授权并登记首轮自动复查任务', 'success');
      setShowCreate(false);
      setTitle('');
      setObjective('');
      await loadOverview();
    } catch (err) {
      toast.notify(err instanceof Error ? err.message : '创建经营授权失败', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleMandateStatus(mandateId: string, status: 'paused' | 'stopped' | 'active') {
    setBusyId(mandateId);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/operating/mandates/${mandateId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          reason:
            status === 'active'
              ? '负责人恢复自主经营'
              : status === 'paused'
                ? '负责人暂停自动推进'
                : '负责人停止并接管',
        }),
      });
      toast.notify(`经营授权已更新为：${STATUS_LABELS[status] ?? status}`, 'success');
      await loadOverview();
    } catch (err) {
      toast.notify(err instanceof Error ? err.message : '更新经营授权状态失败', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRunJobNow(jobId: string) {
    setBusyId(jobId);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/operating/revisit-jobs/${jobId}/run`, {
        method: 'POST',
      });
      toast.notify('已完成一轮持久化复查评估', 'success');
      await loadOverview();
    } catch (err) {
      toast.notify(err instanceof Error ? err.message : '执行复查任务失败', 'error');
    } finally {
      setBusyId(null);
    }
  }

  const base = `/app/c/${enterprise.id}`;
  const activeStops = snapshot.stops.filter((s) => s.active);
  const vacantCount = snapshot.dutyCoverage.filter((d) => d.status === 'vacant').length;
  const activeDuties = snapshot.dutyCoverage.filter((d) => d.status === 'active').length;
  const totalDuties = snapshot.dutyCoverage.length;

  const activeMandatesCount = data?.mandates.filter((m) => m.status === 'active').length ?? 0;
  const reviewsCount = data?.reviews.length ?? 0;
  const openMattersCount =
    data?.matters.filter((m) => !TERMINAL_MATTER_STATUSES.has(m.status)).length ?? 0;

  const hasStop = activeStops.length > 0;
  const alertColor = hasStop ? 'var(--status-danger)' : 'var(--status-warn)';
  const alertBg = hasStop ? 'var(--status-danger-soft)' : 'var(--status-warn-soft)';

  const tabs: ToolPageTabItem[] = [
    { id: 'mandates', label: '经营授权', count: data?.mandates.length ?? 0 },
    { id: 'timeline', label: '轮次时间轴', count: reviewsCount },
    {
      id: 'matters',
      label: '跨岗事项与交接',
      count: data?.matters.length ?? 0,
      alertCount: openMattersCount,
    },
  ];

  const headerActions = (
    <>
      <button
        type="button"
        className="ui-btn ui-btn-secondary"
        onClick={() => void loadOverview()}
        disabled={loading}
      >
        <RefreshCw size={14} /> 刷新
      </button>
      <button
        type="button"
        className="ui-btn ui-btn-primary"
        onClick={() => {
          setShowCreate((v) => !v);
          handleTabChange('mandates');
        }}
      >
        <Plus size={14} /> 新建经营授权
      </button>
    </>
  );

  return (
    <ToolPageShell
      title="经营总览"
      subtitle="管理目标经营授权、持久化跨轮复查（S07）与跨岗交接追踪（S08）；直接交办与自主经营共享同一预算、证据与九岗审查。"
      tabs={tabs}
      activeTab={effectiveTab}
      onTabChange={handleTabChange}
      tabsLabel="经营总览分组"
      actions={headerActions}
    >
      {(hasStop || vacantCount > 0) && (
        <div
          className="ui-card row"
          style={{
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            padding: '12px 16px',
            border: `1px solid color-mix(in srgb, ${alertColor} 28%, transparent)`,
            background: alertBg,
            boxShadow: 'none',
          }}
        >
          <div className="row" style={{ gap: 10, minWidth: 0, flex: '1 1 260px' }}>
            <ShieldAlert size={18} style={{ color: alertColor, flex: 'none' }} />
            <div className="stack" style={{ gap: 2, minWidth: 0 }}>
              <strong style={{ color: 'var(--fg-primary)', fontSize: 'var(--text-support)' }}>
                {hasStop
                  ? `当前有 ${activeStops.length} 条生效停派/接管`
                  : `当前有 ${vacantCount} 项九岗职责尚未生效或空缺`}
              </strong>
              <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                前台已强制启用九岗校验：缺岗、过期或停派时系统将阻断新增动作，绝不由总控代办。
              </span>
            </div>
          </div>
          <Link to={`${base}/governance-hub`} className="ui-btn ui-btn-sm ui-btn-secondary">
            前往控制中心 <ArrowRight size={13} />
          </Link>
        </div>
      )}

      <div className="tp-stat-bar">
        <div className="tp-stat-group">
          <span className="tp-stat-item">
            生效授权 <strong>{activeMandatesCount}</strong>
          </span>
          <span className="tp-stat-item">
            累计复查轮次 <strong>{reviewsCount}</strong>
          </span>
          <span className="tp-stat-item">
            未结跨岗事项 <strong>{openMattersCount}</strong>
          </span>
          <span className="tp-stat-item">
            九岗覆盖 <strong>{activeDuties}/{totalDuties}</strong>
          </span>
          {hasStop && (
            <span className="tp-stat-item" style={{ color: 'var(--status-danger)' }}>
              生效停派 <strong>{activeStops.length}</strong>
            </span>
          )}
        </div>
      </div>

      {effectiveTab === 'mandates' && (
        <>
          {showCreate && (
            <form onSubmit={handleCreateMandate} className="ui-card stack" style={{ gap: 14 }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 'var(--text-subtitle)' }}>新建经营授权（Mandate）</strong>
                <span className="ui-badge badge-muted">登记后自动创建首轮持久化复查</span>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(260px, 100%), 1fr))',
                  gap: 12,
                }}
              >
                <label className="stack" style={{ gap: 6 }}>
                  <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
                    授权标题
                  </span>
                  <input
                    className="ui-input"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="例如：30 天提升首次自主完成率"
                    required
                  />
                </label>
                <div className="stack" style={{ gap: 6 }}>
                  <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
                    成功指标口径
                  </span>
                  <AppSelect
                    value={metricMode}
                    onChange={(v) =>
                      setMetricMode(v as 'autonomous_trial_save' | 'lead_conversion')
                    }
                    aria-label="成功指标口径"
                    options={[
                      { value: 'autonomous_trial_save', label: '自主保存口径（排除预约与代办）' },
                      { value: 'lead_conversion', label: '留资转化口径' },
                    ]}
                  />
                </div>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))',
                  gap: 12,
                }}
              >
                <label className="stack" style={{ gap: 6 }}>
                  <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
                    总预算上限（单位）
                  </span>
                  <input
                    type="number"
                    min={1}
                    className="ui-input"
                    value={budgetCap}
                    onChange={(e) => setBudgetCap(Number(e.target.value))}
                  />
                </label>
                <label className="stack" style={{ gap: 6 }}>
                  <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
                    最大轮次
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    className="ui-input"
                    value={maxRounds}
                    onChange={(e) => setMaxRounds(Number(e.target.value))}
                  />
                </label>
                <label className="stack" style={{ gap: 6 }}>
                  <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
                    复查间隔（秒）
                  </span>
                  <input
                    type="number"
                    min={10}
                    className="ui-input"
                    value={windowSeconds}
                    onChange={(e) => setWindowSeconds(Number(e.target.value))}
                  />
                </label>
              </div>
              <label className="stack" style={{ gap: 6 }}>
                <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
                  目标与边界说明
                </span>
                <textarea
                  className="ui-textarea"
                  rows={3}
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  placeholder="未经 L3 人工确认不得对外发布或超额扩预算；发现异常时暂缓新增并发起取证"
                  required
                />
              </label>
              <div className="stack" style={{ gap: 8 }}>
                <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
                  覆盖项目
                </span>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {snapshot.projects.map((p) => {
                    const checked = selectedProjects.includes(p.code);
                    return (
                      <button
                        key={p.code}
                        type="button"
                        aria-pressed={checked}
                        className={`filter-pill ${checked ? 'active' : ''}`}
                        onClick={() =>
                          setSelectedProjects((prev) =>
                            checked ? prev.filter((c) => c !== p.code) : [...prev, p.code],
                          )
                        }
                      >
                        {checked && <Check size={12} />}
                        <span>
                          {p.name}（{p.code}）
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div
                className="row"
                style={{
                  gap: 8,
                  justifyContent: 'flex-end',
                  paddingTop: 12,
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                <button
                  type="button"
                  className="ui-btn ui-btn-secondary"
                  onClick={() => setShowCreate(false)}
                >
                  取消
                </button>
                <button type="submit" className="ui-btn ui-btn-primary" disabled={busyId === 'create'}>
                  确认授权并创建
                </button>
              </div>
            </form>
          )}

          {loading && !data ? (
            <div className="ui-card muted" style={{ fontSize: 'var(--text-support)' }}>
              <CardGridSkeleton count={2} columns={1} label="正在加载经营授权…" />
            </div>
          ) : (data?.mandates.length ?? 0) === 0 ? (
            !showCreate && (
              <ToolEmptyState
                icon={<Activity size={24} />}
                title="暂无生效中的经营授权"
                description="点击「新建经营授权」后，系统会持久化登记观察窗并在到期时自动重核证据、预算与九岗资格。"
                action={
                  <button
                    type="button"
                    className="ui-btn ui-btn-primary"
                    onClick={() => setShowCreate(true)}
                  >
                    <Plus size={14} /> 新建经营授权
                  </button>
                }
              />
            )
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))',
                gap: 12,
              }}
            >
              {data!.mandates.map((m) => {
                const nextJob = data!.revisitJobs.find(
                  (j) => j.mandateId === m.id && (j.status === 'pending' || j.status === 'claimed'),
                );
                return (
                  <div key={m.id} className="ui-card stack" style={{ gap: 10 }}>
                    <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ fontSize: 'var(--text-subtitle)' }}>{m.title}</strong>
                      <span className={statusBadgeClass(m.status)}>
                        <span className="badge-dot" />
                        {STATUS_LABELS[m.status] ?? m.status}
                      </span>
                    </div>
                    <p className="muted" style={{ margin: 0, fontSize: 'var(--text-support)' }}>
                      {m.objective}
                    </p>
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <span className="ui-badge badge-brand">
                        {m.metricMode === 'autonomous_trial_save' ? '口径：自主保存' : '口径：留资转化'}
                      </span>
                      <span className="ui-badge badge-muted">预算上限 {m.budgetCapUnits}</span>
                      <span className="ui-badge badge-muted">
                        轮次 {m.completedRounds}/{m.maxRounds}
                      </span>
                      <span className="ui-badge badge-muted">
                        项目 {m.projectCodesJson.join(' / ')}
                      </span>
                    </div>
                    {nextJob && (
                      <div
                        className="row"
                        style={{
                          justifyContent: 'space-between',
                          gap: 8,
                          paddingTop: 6,
                          borderTop: '1px solid var(--border-subtle)',
                          fontSize: 'var(--text-caption)',
                        }}
                      >
                        <span className="muted row" style={{ gap: 5 }}>
                          <Clock size={12} /> 下次自动复查：{new Date(nextJob.dueAt).toLocaleString()}
                        </span>
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-secondary"
                          disabled={busyId === nextJob.id}
                          onClick={() => void handleRunJobNow(nextJob.id)}
                        >
                          立即复查
                        </button>
                      </div>
                    )}
                    <div
                      className="row"
                      style={{ gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}
                    >
                      {m.status === 'active' ? (
                        <>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-secondary"
                            disabled={busyId === m.id}
                            onClick={() => void handleMandateStatus(m.id, 'paused')}
                          >
                            <Pause size={12} /> 暂停
                          </button>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-danger"
                            disabled={busyId === m.id}
                            onClick={() => void handleMandateStatus(m.id, 'stopped')}
                          >
                            <Square size={12} /> 停止接管
                          </button>
                        </>
                      ) : m.status === 'paused' ? (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-primary"
                          disabled={busyId === m.id}
                          onClick={() => void handleMandateStatus(m.id, 'active')}
                        >
                          <Play size={12} /> 恢复
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {effectiveTab === 'timeline' && (
        <>
          {(data?.reviews.length ?? 0) === 0 ? (
            <ToolEmptyState
              icon={<Clock size={24} />}
              title="尚无跨轮复查决定记录"
              description="经营授权到期或手动点击「立即复查」后，每一轮的 S07 指标对比、取舍理由与额度快照会沉淀在此。"
            />
          ) : (
            <div className="stack" style={{ gap: 10 }}>
              {data!.reviews.map((r) => (
                <div key={r.id} className="ui-card stack" style={{ gap: 8 }}>
                  <div
                    className="row"
                    style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
                  >
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <Activity size={15} style={{ color: 'var(--brand-primary)', flex: 'none' }} />
                      <strong>
                        第 {r.roundNo} 轮 ·{' '}
                        {DECISION_LABELS[r.decisionKind ?? ''] ?? r.decisionKind ?? '复查决定'}
                      </strong>
                      <span
                        className={
                          r.triggeredBy === 'autonomous_revisit'
                            ? 'ui-badge badge-brand'
                            : 'ui-badge badge-muted'
                        }
                      >
                        {r.triggeredBy === 'autonomous_revisit' ? '自主复查' : '人工发起'}
                      </span>
                      {r.requiresHumanDecision && (
                        <span className="ui-badge badge-draft">需真人 L3 拍板</span>
                      )}
                    </div>
                    <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                      {new Date(r.createdAt).toLocaleString()}
                    </span>
                  </div>
                  {r.focusNote && (
                    <p style={{ margin: 0, fontSize: 'var(--text-support)' }}>{r.focusNote}</p>
                  )}
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {r.selectedProjectCode && (
                      <span className="ui-badge badge-active">选中项目：{r.selectedProjectCode}</span>
                    )}
                    {r.costSnapshotJson?.companyCap !== undefined && (
                      <span className="ui-badge badge-muted">
                        公司额度：已用 {r.costSnapshotJson.companyCommitted ?? 0}/
                        {r.costSnapshotJson.companyCap}
                      </span>
                    )}
                    {(r.costSnapshotJson?.unknownRevenueCount ?? 0) > 0 && (
                      <span className="ui-badge badge-draft">
                        未知收入分录：{r.costSnapshotJson?.unknownRevenueCount}
                      </span>
                    )}
                  </div>
                  {(r.rejectedAlternativesJson?.length ?? 0) > 0 && (
                    <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                      未选/暂缓理由：
                      {r.rejectedAlternativesJson!
                        .map((alt) => `${alt.projectCode ?? '-'}（${alt.reason ?? ''}）`)
                        .join('；')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {effectiveTab === 'matters' && (
        <>
          {(data?.matters.length ?? 0) === 0 ? (
            <ToolEmptyState
              icon={<AlertTriangle size={24} />}
              title="当前无未结跨岗事项"
              description="S07 异常取证、S08 客户反馈三分流、商机交接及拒收补证记录会统一汇总在此追踪。"
            />
          ) : (
            <div className="stack" style={{ gap: 10 }}>
              {data!.matters.map((matter) => (
                <div key={matter.id} className="ui-card stack" style={{ gap: 8 }}>
                  <div
                    className="row"
                    style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
                  >
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <AlertTriangle
                        size={14}
                        style={{ color: 'var(--status-warn)', flex: 'none' }}
                      />
                      <strong>{MATTER_KIND_LABELS[matter.matterKind] ?? matter.matterKind}</strong>
                      <span className="ui-badge badge-muted">{matter.projectCode}</span>
                      <span className="ui-badge badge-brand">主责：{matter.ownerDutyKey}</span>
                    </div>
                    <span className={statusBadgeClass(matter.status)}>
                      <span className="badge-dot" />
                      {STATUS_LABELS[matter.status] ?? matter.status}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: 'var(--text-support)' }}>
                    {matter.problemStatement}
                  </p>
                  {matter.handovers.length > 0 && (
                    <div
                      className="stack"
                      style={{
                        gap: 4,
                        paddingLeft: 12,
                        borderLeft: '2px solid var(--border-subtle)',
                      }}
                    >
                      {matter.handovers.map((ho) => (
                        <div
                          key={ho.id}
                          className="muted"
                          style={{ fontSize: 'var(--text-caption)' }}
                        >
                          交接 #{ho.sequenceNo}：{ho.fromDutyKey} → {ho.toDutyKey} ·{' '}
                          {STATUS_LABELS[ho.status] ?? ho.status}
                          {ho.rejectionGapNote ? `（拒收缺口：${ho.rejectionGapNote}）` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </ToolPageShell>
  );
}
