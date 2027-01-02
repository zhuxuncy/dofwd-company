import { PanelRight, Pause, Play, RefreshCw, Settings } from 'lucide-react';
import type { OperatingGoalSummary } from '../../../api/client';
import { AppSelect } from '../../../components/AppSelect';
import { computeGoalStatusIndicator } from './hq-helpers';

export function OperatingTopBar({
  goals,
  activeGoalId,
  pendingPublishCountByGoal,
  monthSpendCny,
  activeGoalSpentRmb,
  activeGoalBudgetCapRmb,
  activeGoalStatus,
  showOpenArtifactButton,
  canManage,
  busy,
  onSelectGoal,
  onTogglePause,
  onOpenSettings,
  onOpenNewGoal,
  onRefreshAndPatrol,
  onOpenArtifactPane,
}: {
  goals: OperatingGoalSummary[];
  activeGoalId: string | null;
  pendingPublishCountByGoal: Map<string, number>;
  monthSpendCny: number;
  activeGoalSpentRmb: number;
  activeGoalBudgetCapRmb: number;
  activeGoalStatus: string | null;
  showOpenArtifactButton: boolean;
  canManage: boolean;
  busy: boolean;
  onSelectGoal: (goalId: string) => void;
  onTogglePause: () => void;
  onOpenSettings: () => void;
  onOpenNewGoal: () => void;
  onRefreshAndPatrol: () => void;
  onOpenArtifactPane: () => void;
}) {
  const activeGoal =
    goals.find((g) => g.id === activeGoalId) ??
    goals.find((g) => g.status !== 'archived') ??
    goals[0] ??
    null;
  const activeInd = activeGoal
    ? computeGoalStatusIndicator(activeGoal, pendingPublishCountByGoal.get(activeGoal.id) ?? 0)
    : null;

  return (
    <header className="ohq-topbar df-ui" aria-label="AI 公司事项工具栏">
      <div className="ohq-topbar-left">
        {goals.length > 1 && activeGoal ? (
          <AppSelect
            size="sm"
            fitContent
            value={activeGoal.id}
            onChange={onSelectGoal}
            options={goals.map((g) => {
              const ind = computeGoalStatusIndicator(g, pendingPublishCountByGoal.get(g.id) ?? 0);
              return {
                value: g.id,
                label: `${g.title} · ${ind.shortLabel}`,
              };
            })}
            aria-label="切换经营事项"
            className="ohq-scope-select"
          />
        ) : activeGoal && activeInd ? (
          <div className="ohq-goal-pill is-active" style={{ cursor: 'default' }}>
            <span className={`ohq-status-dot is-${activeInd.tone}`} aria-hidden="true" />
            <span className="ohq-goal-pill-title">{activeGoal.title}</span>
            <span className="ohq-goal-pill-status">{activeInd.shortLabel}</span>
          </div>
        ) : (
          <span className="muted" style={{ fontSize: 13 }}>
            暂无进行中事项
          </span>
        )}
      </div>

      <div className="ohq-topbar-right">
        <span className="ohq-quiet-spend" title="目标预算消耗 / 全公司本月模型花销">
          {activeGoalBudgetCapRmb > 0
            ? `¥${activeGoalSpentRmb.toFixed(2)} / ¥${activeGoalBudgetCapRmb}`
            : `本月 ¥${monthSpendCny.toFixed(2)}`}
          {activeGoalBudgetCapRmb > 0 && (
            <span className="ohq-quiet-spend-sub"> · 月累计 ¥{monthSpendCny.toFixed(2)}</span>
          )}
        </span>

        {canManage && activeGoalId && (activeGoalStatus === 'active' || activeGoalStatus === 'paused') && (
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-ghost"
            disabled={busy}
            onClick={onTogglePause}
            title={activeGoalStatus === 'paused' ? '恢复运行并自动续跑' : '暂停本事项'}
          >
            {activeGoalStatus === 'paused' ? <Play size={13} /> : <Pause size={13} />}
            <span className="ohq-hide-sm">{activeGoalStatus === 'paused' ? '恢复' : '暂停'}</span>
          </button>
        )}

        {canManage && activeGoalId && (
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-ghost"
            onClick={onOpenSettings}
            aria-label="事项设置"
            title="事项设置、归档或删除"
          >
            <Settings size={14} />
          </button>
        )}

        <button
          type="button"
          className="ui-btn ui-btn-sm ui-btn-ghost"
          disabled={busy}
          onClick={onRefreshAndPatrol}
          aria-label="刷新并巡检"
          title="刷新状态并触发巡检"
        >
          <RefreshCw size={14} className={busy ? 'app-spin-icon' : undefined} />
        </button>

        {showOpenArtifactButton && (
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-secondary"
            onClick={onOpenArtifactPane}
            aria-label="展开右侧成品区"
          >
            <PanelRight size={14} /> 成品区
          </button>
        )}
      </div>
    </header>
  );
}
