import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  SkipForward,
  Sparkles,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type {
  CampaignRecord,
  ExternalReceiptView,
  GoalInterventionView,
  GovernanceDecisionView,
  OperatingAnnotationStance,
  OperatingCompanyBriefingRecord,
  OperatingCycleRecord,
  OperatingGoalDetail,
  OperatingHubDashboardResponse,
  OperatingNodeRecord,
  OperatingNodeReviewRecord,
  OperatingSessionLiveFeed,
  ResourceConflictView,
} from '../../../api/client';
import { AppInput } from '../../../components/form';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import {
  buildBossGuidanceBanner,
  HQ_ROLE_META,
  STARTER_PLAYBOOKS,
  type PlaybookPreset,
} from './hq-helpers';

const QUICK_PROMPTS = [
  '现在做到哪一步了？',
  '预算还剩多少？',
  '有没有卡住或待我拍板的事？',
];

function formatDurationShort(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
}

function summarizeStepRightMeta(
  node: OperatingNodeRecord,
  reviews: OperatingNodeReviewRecord[],
): string {
  const role = HQ_ROLE_META[node.ownerRoleKey]?.shortName ?? node.ownerRoleKey;
  if (node.status === 'running') {
    return node.qaStatus === 'pending' ? `${role} · A09 审查中` : `${role} · 执行中`;
  }
  if (node.status === 'awaiting_human') {
    return node.qaStatus === 'escalated' ? 'A09 升级待仲裁' : '等你拍板';
  }
  if (node.status === 'watching') return `${role} · 观察中`;
  if (node.status === 'failed') return `${role} · 异常`;
  const latestReview = reviews.find((r) => r.nodeId === node.id);
  if (latestReview?.score != null) {
    return `${role} · A09 ${latestReview.score}分`;
  }
  const dur = formatDurationShort(node.durationMs);
  return dur ? `${role} · ${dur}` : role;
}

export function OperatingStreamPane({
  dashboard,
  goal,
  cycles,
  activeCycle,
  cycleNodes,
  reviews,
  briefings,
  liveFeedsByNodeId,
  decisions,
  conflicts,
  unverifiedReceipts,
  pendingPublishCampaign,
  btwHistory,
  selectedNodeId,
  canManage,
  busy,
  btwBusy,
  syncingChannels,
  canStartRollingCycle,
  onSelectCycle,
  onInspectNode,
  onFocusCampaignArtifact,
  onFocusMetricsArtifact,
  onSyncChannels,
  onApproveDecision,
  onResolveConflict,
  onVerifyReceipt,
  onDecideGate,
  onRunNode,
  onResetNode,
  onRetryQa,
  onStartCycle,
  onStartRollingCycle,
  onSendBtw,
  onSubmitPrinciple,
  onOpenIntervention,
  onPickPlaybook,
  onOpenNewGoal,
}: {
  dashboard: OperatingHubDashboardResponse | null;
  goal: OperatingGoalDetail | null;
  cycles: OperatingCycleRecord[];
  activeCycle: OperatingCycleRecord | null;
  cycleNodes: OperatingNodeRecord[];
  reviews: OperatingNodeReviewRecord[];
  briefings: OperatingCompanyBriefingRecord[];
  liveFeedsByNodeId: Record<string, OperatingSessionLiveFeed | null>;
  decisions: GovernanceDecisionView[];
  conflicts: ResourceConflictView[];
  unverifiedReceipts: ExternalReceiptView[];
  pendingPublishCampaign: CampaignRecord | null;
  btwHistory: GoalInterventionView[];
  selectedNodeId: string | null;
  canManage: boolean;
  busy: boolean;
  btwBusy: boolean;
  syncingChannels: boolean;
  canStartRollingCycle: boolean;
  onSelectCycle: (cycleId: string) => void;
  onInspectNode: (nodeId: string, isQaView?: boolean) => void;
  onFocusCampaignArtifact: (campaignId?: string) => void;
  onFocusMetricsArtifact: () => void;
  onSyncChannels: () => void;
  onApproveDecision: (decision: GovernanceDecisionView, action: 'approve' | 'reject') => void;
  onResolveConflict: (conflictId: string) => void;
  onVerifyReceipt: (receiptId: string) => void;
  onDecideGate: (nodeId: string, action: 'approve' | 'skip', note: string) => void;
  onRunNode: (nodeId: string) => void;
  onResetNode: (nodeId: string) => void;
  onRetryQa: (nodeId: string) => void;
  onStartCycle: () => void;
  onStartRollingCycle: () => void;
  onSendBtw: (question: string) => Promise<void>;
  onSubmitPrinciple: (content: string, stance: OperatingAnnotationStance, promote: boolean) => Promise<void>;
  onOpenIntervention: () => void;
  onPickPlaybook: (preset: PlaybookPreset) => void;
  onOpenNewGoal: () => void;
}) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [gateNote, setGateNote] = useState('');
  const [composerText, setComposerText] = useState('');
  const [composerMode, setComposerMode] = useState<'btw' | 'principle'>('btw');
  const [showBriefingHistory, setShowBriefingHistory] = useState(false);
  const streamEndRef = useRef<HTMLDivElement | null>(null);

  const awaitingNode =
    cycleNodes.find((n) => n.status === 'awaiting_human') ?? null;
  const runningNode =
    cycleNodes.find((n) => n.status === 'running') ?? null;
  const watchingCount = cycleNodes.filter((n) => n.status === 'watching').length;
  const completedCount = cycleNodes.filter(
    (n) => n.status === 'completed' || n.status === 'skipped',
  ).length;

  const openConflicts = conflicts.filter((c) => c.status === 'open');
  const pendingDecisions = decisions.filter((d) => d.status === 'pending');
  const staleAccountsCount = dashboard?.channelFreshnessAlert?.staleAccountCount ?? 0;

  const guidance = buildBossGuidanceBanner({
    hasGoal: Boolean(goal),
    goalPaused: goal?.status === 'paused',
    hasCycle: Boolean(activeCycle),
    blockingIssueCount: openConflicts.length + unverifiedReceipts.length,
    awaitingNode,
    pendingGovernanceCount: pendingDecisions.length,
    pendingPublishCampaign: pendingPublishCampaign
      ? {
          id: pendingPublishCampaign.id,
          title: pendingPublishCampaign.title,
          status: pendingPublishCampaign.status,
        }
      : null,
    staleChannelAccountsCount: staleAccountsCount,
    runningNodeTitle: runningNode?.title ?? null,
    watchingNodeCount: watchingCount,
  });

  useEffect(() => {
    setGateNote('');
  }, [awaitingNode?.id]);

  function toggleExpand(nodeId: string) {
    setExpandedIds((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }));
  }

  async function handleComposerSubmit(e: React.FormEvent) {
    e.preventDefault();
    const text = composerText.trim();
    if (!text || btwBusy || !goal) return;
    setComposerText('');
    if (composerMode === 'btw') {
      await onSendBtw(text);
    } else {
      await onSubmitPrinciple(text, 'correct', true);
      setComposerMode('btw');
    }
    window.setTimeout(() => {
      streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }, 60);
  }

  // Empty state: zero goals yet
  if (!goal) {
    return (
      <div className="ohq-stream-pane">
        <div className="ohq-stream-scroll">
          <div className="ohq-empty-workspace">
            <div className="ohq-empty-head">
              <Sparkles size={18} style={{ color: 'var(--brand-primary)' }} />
              <h2>给你的 AI 公司下达第一个事项</h2>
              <p className="muted">
                无需复杂表单或切菜单。选一个开局剧本或用一句话说明目标，AI 团队会自动完成调研、核验、创作与复盘，成品直接呈现在右侧。
              </p>
            </div>

            <div className="ohq-starter-list">
              {STARTER_PLAYBOOKS.map((preset) => (
                <button
                  key={preset.key}
                  type="button"
                  className="ohq-starter-row"
                  onClick={() => onPickPlaybook(preset)}
                >
                  <div className="ohq-starter-row-main">
                    <strong>{preset.title}</strong>
                    <span className="muted">{preset.summary}</span>
                  </div>
                  <span className="ohq-starter-row-meta">
                    推荐 ¥{preset.budgetCapRmb} <ArrowRight size={13} />
                  </span>
                </button>
              ))}
            </div>

            {canManage && (
              <div>
                <button
                  type="button"
                  className="ui-btn ui-btn-primary"
                  onClick={onOpenNewGoal}
                >
                  自定义新事项
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const latestBriefing = briefings[0] ?? null;

  return (
    <div className="ohq-stream-pane">
      <div className="ohq-stream-scroll">
        {/* Inline Governance / Conflict / Unverified Receipt / Stale Channel Strips (only when real) */}
        {(openConflicts.length > 0 ||
          pendingDecisions.length > 0 ||
          unverifiedReceipts.length > 0 ||
          staleAccountsCount > 0) && (
          <div className="ohq-inline-alerts">
            {openConflicts.map((c) => (
              <div key={c.id} className="ohq-alert-strip is-danger">
                <div className="ohq-alert-strip-text">
                  <ShieldAlert size={14} />
                  <strong>{c.resourceLabel}</strong>
                  <span>{c.summary}</span>
                </div>
                {canManage && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-xs ui-btn-secondary"
                    disabled={busy}
                    onClick={() => onResolveConflict(c.id)}
                  >
                    核验解除
                  </button>
                )}
              </div>
            ))}

            {pendingDecisions.map((d) => (
              <div key={d.id} className="ohq-alert-strip is-decision">
                <div className="ohq-alert-strip-text">
                  <AlertTriangle size={14} />
                  <strong>{d.subject}</strong>
                  <span>{d.question || d.reason}</span>
                </div>
                {canManage && (
                  <div className="row" style={{ gap: 6, flex: 'none' }}>
                    <button
                      type="button"
                      className="ui-btn ui-btn-xs ui-btn-primary"
                      disabled={busy}
                      onClick={() => onApproveDecision(d, 'approve')}
                    >
                      批准
                    </button>
                    <button
                      type="button"
                      className="ui-btn ui-btn-xs ui-btn-ghost"
                      disabled={busy}
                      onClick={() => onApproveDecision(d, 'reject')}
                    >
                      驳回
                    </button>
                  </div>
                )}
              </div>
            ))}

            {unverifiedReceipts.map((r) => (
              <div key={r.id} className="ohq-alert-strip is-warning">
                <div className="ohq-alert-strip-text">
                  <AlertTriangle size={14} />
                  <strong>外部状态待核实</strong>
                  <span>
                    {r.channel} · {r.externalRef || '外发动作暂停后状态未知'}
                  </span>
                </div>
                {canManage && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-xs ui-btn-secondary"
                    disabled={busy}
                    onClick={() => onVerifyReceipt(r.id)}
                  >
                    确认已停止
                  </button>
                )}
              </div>
            ))}

            {staleAccountsCount > 0 && (
              <div className="ohq-alert-strip is-warning">
                <div className="ohq-alert-strip-text">
                  <Clock size={14} />
                  <strong>渠道数据滞后</strong>
                  <span>
                    {staleAccountsCount} 个账号快照已过期，暂不据此下结论
                  </span>
                </div>
                <div className="row" style={{ gap: 6, flex: 'none' }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-xs ui-btn-secondary"
                    disabled={syncingChannels}
                    onClick={onSyncChannels}
                  >
                    <RefreshCw size={12} className={syncingChannels ? 'app-spin-icon' : undefined} />
                    {syncingChannels ? '同步中…' : '立即同步'}
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-xs ui-btn-ghost"
                    onClick={onFocusMetricsArtifact}
                  >
                    看数据
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Cycle bar (ultra-slim, only shows tabs if multiple cycles) */}
        <div className="ohq-trace-header">
          <div className="ohq-trace-header-left">
            <span className="ohq-trace-title">执行轨迹</span>
            {cycles.length > 1 ? (
              <div className="ohq-cycle-pills">
                {cycles.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`ohq-cycle-pill ${activeCycle?.id === c.id ? 'is-active' : ''}`}
                    onClick={() => onSelectCycle(c.id)}
                  >
                    第 {c.cycleNo} 轮
                  </button>
                ))}
              </div>
            ) : activeCycle ? (
              <span className="muted" style={{ fontSize: 12 }}>
                第 {activeCycle.cycleNo} 轮 · {completedCount}/{cycleNodes.length}
              </span>
            ) : null}
          </div>

          <div className="ohq-trace-header-right">
            {canManage && !activeCycle && (
              <button
                type="button"
                className="ui-btn ui-btn-xs ui-btn-primary"
                disabled={busy}
                onClick={onStartCycle}
              >
                <Play size={12} /> 启动首轮
              </button>
            )}
            {canManage && canStartRollingCycle && activeCycle && (
              <button
                type="button"
                className="ui-btn ui-btn-xs ui-btn-ghost"
                disabled={busy}
                onClick={onStartRollingCycle}
              >
                + 开启下一批
              </button>
            )}
          </div>
        </div>

        {/* Collapsed Execution Timeline (Claude Code Tool-Call Style) */}
        {cycleNodes.length > 0 ? (
          <div className="ohq-timeline" role="list" aria-label="本轮执行步骤">
            {cycleNodes.map((node, idx) => {
              const isExpanded = Boolean(expandedIds[node.id]);
              const isSelected = selectedNodeId === node.id;
              const liveFeed = liveFeedsByNodeId[node.id];
              const lastLiveLabel =
                node.status === 'running' && liveFeed?.steps?.length
                  ? liveFeed.steps[liveFeed.steps.length - 1]?.label
                  : null;
              const metaRight = summarizeStepRightMeta(node, reviews);

              return (
                <div
                  key={node.id}
                  role="listitem"
                  className={`ohq-step-line ${isSelected ? 'is-selected' : ''} ${
                    node.status === 'awaiting_human' ? 'is-awaiting' : ''
                  }`}
                >
                  <button
                    type="button"
                    className="ohq-step-row-btn"
                    onClick={() => toggleExpand(node.id)}
                    aria-expanded={isExpanded}
                  >
                    <span className="ohq-step-icon" aria-hidden="true">
                      {node.status === 'completed' || node.status === 'skipped' ? (
                        <CheckCircle2 size={14} style={{ color: 'var(--status-success, #16a34a)' }} />
                      ) : node.status === 'running' ? (
                        <Loader2 size={14} className="app-spin-icon" style={{ color: 'var(--brand-primary)' }} />
                      ) : node.status === 'awaiting_human' ? (
                        <span className="ohq-status-dot is-warning" />
                      ) : node.status === 'failed' ? (
                        <AlertTriangle size={14} style={{ color: 'var(--status-danger)' }} />
                      ) : node.status === 'watching' ? (
                        <span className="ohq-status-dot is-success" />
                      ) : (
                        <span className="ohq-status-dot is-muted" />
                      )}
                    </span>

                    <span className="ohq-step-title">
                      {idx + 1}. {node.title}
                    </span>

                    <span className="ohq-step-meta">
                      <span>{lastLiveLabel ? lastLiveLabel.slice(0, 26) : metaRight}</span>
                      {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    </span>
                  </button>

                  {isExpanded && (
                    <div className="ohq-step-expand">
                      <p className="ohq-step-summary">
                        {node.outputSummary ||
                          (node.status === 'running'
                            ? lastLiveLabel || 'AI 正在后台执行此步骤…'
                            : node.status === 'watching'
                              ? '正在观察发布后的真实数据回流，等待渠道同步更新。'
                              : node.description || '排期等待前置步骤完成。')}
                      </p>

                      <div className="ohq-step-actions">
                        <button
                          type="button"
                          className="ohq-text-link"
                          onClick={() => onInspectNode(node.id, node.qaStatus === 'escalated')}
                        >
                          在右侧查看完整日志与产出 →
                        </button>

                        {canManage && (node.status === 'pending' || node.status === 'failed') && (
                          <button
                            type="button"
                            className="ui-btn ui-btn-xs ui-btn-secondary"
                            disabled={busy}
                            onClick={() => onRunNode(node.id)}
                          >
                            <Play size={11} /> 立即执行
                          </button>
                        )}

                        {canManage &&
                          (node.qaStatus === 'escalated' ||
                            node.qaStatus === 'pending' ||
                            node.qaStatus === 'rejected') && (
                            <button
                              type="button"
                              className="ui-btn ui-btn-xs ui-btn-ghost"
                              disabled={busy}
                              onClick={() => onRetryQa(node.id)}
                            >
                              <RefreshCw size={11} /> 重发 A09 审查
                            </button>
                          )}

                        {canManage && node.status === 'running' && (
                          <button
                            type="button"
                            className="ui-btn ui-btn-xs ui-btn-ghost"
                            disabled={busy}
                            onClick={() => onResetNode(node.id)}
                          >
                            <RotateCcw size={11} /> 重置
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="ohq-timeline-empty">
            {activeCycle ? (
              <span>总控助手正在拆解本轮执行步骤，请稍候片刻…</span>
            ) : (
              <span>尚未启动轮次，点击上方「启动首轮」让 AI 团队开始运转。</span>
            )}
          </div>
        )}

        {/* Chief-of-Staff Live Summary & Inline Permission Prompt (Claude Code Style) */}
        <section className="ohq-coo-stream" aria-label="幕僚长实况汇报与确认">
          <div className="ohq-coo-msg">
            <div className="ohq-coo-msg-head">
              <strong>幕僚长</strong>
              <span className={`ohq-coo-tag is-${guidance.tone}`}>{guidance.tag}</span>
            </div>
            <div className="ohq-coo-headline">{guidance.headline}</div>
            <p className="ohq-coo-detail">{guidance.detail}</p>

            {/* Inline Gate Approval Prompt */}
            {awaitingNode && canManage && (
              <div className="ohq-inline-prompt is-decision">
                <div className="ohq-inline-prompt-head">
                  <strong>
                    {awaitingNode.qaStatus === 'escalated'
                      ? 'A09 审查升级 · 请你裁定'
                      : '卡点确认 · 批准后自动推进下一步'}
                  </strong>
                  <button
                    type="button"
                    className="ohq-text-link"
                    onClick={() =>
                      onInspectNode(awaitingNode.id, awaitingNode.qaStatus === 'escalated')
                    }
                  >
                    在右侧看完整报告 →
                  </button>
                </div>
                <AppInput
                  value={gateNote}
                  onChange={(e) => setGateNote(e.target.value)}
                  placeholder="可选：补充拍板意见或放行前提…"
                />
                <div className="ohq-inline-prompt-actions">
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={busy}
                    onClick={() => onDecideGate(awaitingNode.id, 'approve', gateNote)}
                  >
                    <Check size={13} /> 批准放行
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-secondary"
                    disabled={busy}
                    onClick={() => onDecideGate(awaitingNode.id, 'skip', gateNote)}
                  >
                    <SkipForward size={13} /> 跳过此步
                  </button>
                  {awaitingNode.qaStatus === 'escalated' && (
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-ghost"
                      disabled={busy}
                      onClick={() => onRetryQa(awaitingNode.id)}
                    >
                      <RefreshCw size={13} /> 重发 A09 审查
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Inline Publish Closure Prompt (approved !== published) */}
            {!awaitingNode && pendingPublishCampaign && (
              <div className="ohq-inline-prompt is-review">
                <div className="ohq-inline-prompt-head">
                  <strong>外发边界 · 审核通过 ≠ 已发布</strong>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {pendingPublishCampaign.assets?.length
                      ? `${pendingPublishCampaign.assets.length} 张配图已就绪`
                      : '图文已就绪'}
                  </span>
                </div>
                <div className="ohq-inline-prompt-actions">
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    onClick={() => onFocusCampaignArtifact(pendingPublishCampaign.id)}
                  >
                    去右侧看图并回填链接 <ArrowRight size={13} />
                  </button>
                </div>
              </div>
            )}

            {/* Inline Stale Sync Prompt */}
            {!awaitingNode && !pendingPublishCampaign && guidance.actionKind === 'sync_channels' && (
              <div className="ohq-inline-prompt is-warning">
                <div className="ohq-inline-prompt-actions">
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={syncingChannels}
                    onClick={onSyncChannels}
                  >
                    <RefreshCw size={13} className={syncingChannels ? 'app-spin-icon' : undefined} />
                    {syncingChannels ? '正在同步渠道数据…' : '立即同步真实数据'}
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={onFocusMetricsArtifact}
                  >
                    在右侧看数据详情
                  </button>
                </div>
              </div>
            )}

            {guidance.actionKind === 'start_cycle' && canManage && (
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  disabled={busy}
                  onClick={onStartCycle}
                >
                  <Play size={13} /> 启动首轮执行
                </button>
              </div>
            )}
          </div>

          {/* Latest Briefing Summary (collapsible, zero card noise) */}
          {latestBriefing && (
            <div className="ohq-briefing-inline">
              <button
                type="button"
                className="ohq-briefing-toggle"
                onClick={() => setShowBriefingHistory((v) => !v)}
              >
                <span>
                  最新战报：<strong>{latestBriefing.title}</strong>
                </span>
                {showBriefingHistory ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
              {showBriefingHistory && (
                <div className="ohq-briefing-body">
                  <MarkdownMessage text={latestBriefing.summary} />
                  {latestBriefing.nodeId && (
                    <button
                      type="button"
                      className="ohq-text-link"
                      onClick={() => onInspectNode(latestBriefing.nodeId!)}
                    >
                      查看对应步骤详情 →
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Recent /btw Read-Only Q&A Exchanges */}
          {btwHistory.slice(0, 6).reverse().map((item) => (
            <div key={item.id} className="ohq-btw-exchange">
              <div className="ohq-btw-user">
                <span>{item.message}</span>
              </div>
              {item.responseSummary && (
                <div className="ohq-coo-msg is-compact">
                  <div className="ohq-coo-msg-head">
                    <strong>幕僚长</strong>
                    <span className="ohq-coo-tag is-watching">只读核实</span>
                  </div>
                  <div className="ohq-coo-detail">
                    <MarkdownMessage text={item.responseSummary} />
                  </div>
                </div>
              )}
            </div>
          ))}

          <div ref={streamEndRef} />
        </section>
      </div>

      {/* Unified Bottom Composer (Claude Code Style — 100% AppInput, Zero Native Inputs) */}
      <div className="ohq-composer-dock">
        <div className="ohq-composer-hints">
          <div className="ohq-composer-chips">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                className="ohq-hint-chip"
                disabled={btwBusy}
                onClick={() => void onSendBtw(q)}
              >
                {q}
              </button>
            ))}
          </div>
          <div className="ohq-composer-mode-links">
            <button
              type="button"
              className={`ohq-mode-pill ${composerMode === 'btw' ? 'is-active' : ''}`}
              onClick={() => setComposerMode('btw')}
            >
              只读问询
            </button>
            <button
              type="button"
              className={`ohq-mode-pill ${composerMode === 'principle' ? 'is-active' : ''}`}
              onClick={() => setComposerMode('principle')}
              title="记录纠偏意见并沉淀为长期执行原则"
            >
              沉淀原则
            </button>
            {canManage && (
              <button
                type="button"
                className="ohq-mode-pill"
                onClick={onOpenIntervention}
              >
                正式干预
              </button>
            )}
          </div>
        </div>

        <form className="ohq-composer-form" onSubmit={(e) => void handleComposerSubmit(e)}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <AppInput
              value={composerText}
              onChange={(e) => setComposerText(e.target.value)}
              disabled={btwBusy}
              placeholder={
                composerMode === 'btw'
                  ? '随手问一句进度、预算或卡点（绝不打断正在运行的 AI）…'
                  : '输入一条希望长期遵守的打法或纠偏原则（自动写入目标原则）…'
              }
            />
          </div>
          <button
            type="submit"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={btwBusy || !composerText.trim()}
          >
            {btwBusy ? <Loader2 size={13} className="app-spin-icon" /> : <Send size={13} />}
            {composerMode === 'btw' ? '发送' : '记录'}
          </button>
        </form>
      </div>
    </div>
  );
}
