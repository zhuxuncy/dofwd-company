import {
  Check,
  ChevronDown,
  ChevronUp,
  Sparkles,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  OperatingControlMode,
  OperatingHubChannelAccountDigest,
  ProjectRecord,
} from '../../../api/client';
import { AppInput, AppNumberInput, AppTextarea } from '../../../components/form';
import type { OperatingGoalFormValues } from './OperatingGoalForm';
import { HqGlassModal } from './HqGlassModal';
import { STARTER_PLAYBOOKS, type PlaybookPreset } from './hq-helpers';

export function OperatingGoalWizardModal({
  open,
  initialPreset,
  projects,
  channelAccounts,
  submitting,
  onClose,
  onSubmit,
}: {
  open: boolean;
  initialPreset?: PlaybookPreset | null;
  projects: ProjectRecord[];
  channelAccounts: OperatingHubChannelAccountDigest[];
  submitting: boolean;
  onClose: () => void;
  onSubmit: (values: OperatingGoalFormValues) => Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [budgetCapRmb, setBudgetCapRmb] = useState(60);
  const [controlMode, setControlMode] = useState<OperatingControlMode>('checkpoint');
  const [projectCodes, setProjectCodes] = useState<string[]>([]);
  const [channelAccountIds, setChannelAccountIds] = useState<string[]>([]);
  const [reviewIntervalDays, setReviewIntervalDays] = useState(7);
  const [rollingIntervalDays, setRollingIntervalDays] = useState(3);
  const [maxConcurrentCycles, setMaxConcurrentCycles] = useState(2);
  const [principlesText, setPrinciplesText] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setShowAdvanced(false);
    setProjectCodes(projects[0] ? [projects[0].code] : []);
    setChannelAccountIds(channelAccounts[0] ? [channelAccounts[0].id] : []);
    if (initialPreset) {
      setTitle(`${initialPreset.title}（第 1 期）`);
      setObjective(initialPreset.objective);
      setBudgetCapRmb(initialPreset.budgetCapRmb);
      setPrinciplesText(initialPreset.principles.join('\n'));
    } else {
      setTitle('');
      setObjective('');
      setBudgetCapRmb(60);
      setPrinciplesText('');
    }
    setControlMode('checkpoint');
  }, [open, initialPreset, projects, channelAccounts]);

  function applyPreset(preset: PlaybookPreset) {
    setTitle(`${preset.title}（第 1 期）`);
    setObjective(preset.objective);
    setBudgetCapRmb(preset.budgetCapRmb);
    setPrinciplesText(preset.principles.join('\n'));
    setError(null);
  }

  function toggleItem(list: string[], val: string, setter: (next: string[]) => void) {
    setter(list.includes(val) ? list.filter((i) => i !== val) : [...list, val]);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (title.trim().length < 2) {
      setError('目标名称至少 2 个字');
      return;
    }
    if (objective.trim().length < 4) {
      setError('业务目标说明至少 4 个字');
      return;
    }
    if (!Number.isFinite(budgetCapRmb) || budgetCapRmb <= 0) {
      setError('预算上限必须大于 0');
      return;
    }
    await onSubmit({
      title: title.trim(),
      objective: objective.trim(),
      kpis: [],
      projectCodes,
      channelAccountIds,
      budgetCapRmb: Number(budgetCapRmb),
      reviewIntervalDays: Math.max(0, Math.min(90, Math.round(reviewIntervalDays || 0))),
      rollingIntervalDays: Math.max(0, Math.min(30, Math.round(rollingIntervalDays || 0))),
      maxConcurrentCycles: Math.max(1, Math.min(3, Math.round(maxConcurrentCycles || 2))),
      controlMode,
      principles: principlesText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
    });
  }

  return (
    <HqGlassModal
      open={open}
      title="下达新经营目标"
      subtitle="选个剧本 10 秒开局，或填 3 项核心信息立即启动 AI 团队"
      maxWidth={760}
      onClose={onClose}
      footer={
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="ui-btn ui-btn-secondary" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="submit"
            form="ohq-goal-wizard-form"
            className="ui-btn ui-btn-primary"
            disabled={submitting}
          >
            {submitting ? '创建中…' : '创建并进入大厅'}
          </button>
        </div>
      }
    >
      <form id="ohq-goal-wizard-form" className="df-ui df-stack" onSubmit={(e) => void handleSubmit(e)}>
        {/* Starter Playbook Quick Picks */}
        <div className="df-stack" style={{ gap: 8 }}>
          <span className="df-caption" style={{ fontWeight: 600 }}>
            <Sparkles size={13} /> 一键套用开局剧本
          </span>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
            {STARTER_PLAYBOOKS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                className="ohq-playbook-card"
                style={{ padding: '10px 11px' }}
                onClick={() => applyPreset(preset)}
              >
                <strong style={{ fontSize: 12.5 }}>{preset.title}</strong>
                <span className="muted" style={{ fontSize: 11 }}>
                  推荐 ¥{preset.budgetCapRmb}
                </span>
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div
            style={{
              padding: '8px 12px',
              borderRadius: 10,
              background: 'var(--status-danger-soft)',
              color: 'var(--status-danger)',
              fontSize: 12.5,
            }}
          >
            {error}
          </div>
        )}

        {/* Step 1: Goal & Objective */}
        <div className="df-panel df-stack" style={{ gap: 10 }}>
          <strong style={{ fontSize: 13.5 }}>1. 想让 AI 公司达成什么？</strong>
          <label className="df-stack" style={{ gap: 5 }}>
            <span className="df-caption">目标名称</span>
            <AppInput
              value={title}
              onValueChange={setTitle}
              placeholder="例如：AIRumo 小红书 30 天职场获客"
              maxLength={120}
            />
          </label>
          <label className="df-stack" style={{ gap: 5 }}>
            <span className="df-caption">目标说明（面向谁 + 期望结果）</span>
            <AppTextarea
              rows={3}
              value={objective}
              onValueChange={setObjective}
              placeholder="例如：面向多 AI 工具用户持续产出真实踩坑图文笔记，发布后追踪真实曝光复盘。"
              maxLength={2000}
            />
          </label>
        </div>

        {/* Step 2: Budget */}
        <div className="df-panel df-stack" style={{ gap: 10 }}>
          <strong style={{ fontSize: 13.5 }}>2. 最多花多少模型预算？</strong>
          <div className="df-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {[30, 60, 200].map((val) => (
              <button
                key={val}
                type="button"
                className={`filter-pill ${budgetCapRmb === val ? 'active' : ''}`}
                onClick={() => setBudgetCapRmb(val)}
              >
                ¥{val}
              </button>
            ))}
            <div style={{ width: 136 }}>
              <AppNumberInput
                min={1}
                step={10}
                max={1000000}
                prefix="¥"
                value={budgetCapRmb}
                onChange={setBudgetCapRmb}
              />
            </div>
          </div>
          <span className="df-caption">达到上限会自动熔断暂停，绝不超花。</span>
        </div>

        {/* Step 3: Control Mode */}
        <div className="df-panel df-stack" style={{ gap: 8 }}>
          <strong style={{ fontSize: 13.5 }}>3. 你想管得多紧？</strong>
          <div className="df-stack" style={{ gap: 7 }}>
            {(
              [
                ['checkpoint', '关键节点卡点模式（推荐）', '平时自动跑，策略定稿与正式发布前停下来等你拍板。'],
                ['async_auto', '异步自跑模式', '草稿一路自动跑完，仅正式发布与超预算拦住等你确认。'],
                ['step_approval', '每步确认模式', '每进入下一步前都停下来等你点头，适合第一次试跑。'],
              ] as const
            ).map(([mode, label, desc]) => (
              <button
                key={mode}
                type="button"
                className="df-panel-subtle df-stack"
                onClick={() => setControlMode(mode)}
                style={{
                  textAlign: 'left',
                  gap: 3,
                  cursor: 'pointer',
                  borderColor: controlMode === mode ? 'var(--brand-primary)' : undefined,
                  background:
                    controlMode === mode
                      ? 'color-mix(in srgb, var(--brand-primary) 7%, var(--bg-surface))'
                      : undefined,
                }}
              >
                <strong style={{ fontSize: 13 }}>{label}</strong>
                <span className="df-caption">{desc}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Collapsible Advanced Options */}
        <div className="df-panel-subtle df-stack" style={{ gap: 10 }}>
          <button
            type="button"
            className="ohq-lounge-toggle"
            onClick={() => setShowAdvanced((v) => !v)}
          >
            <strong style={{ fontSize: 12.5 }}>高级排期、关联项目与长期原则</strong>
            {showAdvanced ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>

          {showAdvanced && (
            <div className="df-stack" style={{ gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                <label className="df-stack" style={{ gap: 4 }}>
                  <span className="df-caption">复盘周期</span>
                  <AppNumberInput min={0} max={90} suffix="天" value={reviewIntervalDays} onChange={setReviewIntervalDays} />
                </label>
                <label className="df-stack" style={{ gap: 4 }}>
                  <span className="df-caption">滚动间隔</span>
                  <AppNumberInput min={0} max={30} suffix="天" value={rollingIntervalDays} onChange={setRollingIntervalDays} />
                </label>
                <label className="df-stack" style={{ gap: 4 }}>
                  <span className="df-caption">并发轮次</span>
                  <AppNumberInput min={1} max={3} suffix="轮" value={maxConcurrentCycles} onChange={setMaxConcurrentCycles} />
                </label>
              </div>

              {projects.length > 0 && (
                <div className="df-stack" style={{ gap: 6 }}>
                  <span className="df-caption">关联项目</span>
                  <div className="df-inline">
                    {projects.map((p) => {
                      const active = projectCodes.includes(p.code);
                      return (
                        <button
                          key={p.code}
                          type="button"
                          className={`filter-pill ${active ? 'active' : ''}`}
                          onClick={() => toggleItem(projectCodes, p.code, setProjectCodes)}
                        >
                          {active && <Check size={12} />} {p.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {channelAccounts.length > 0 && (
                <div className="df-stack" style={{ gap: 6 }}>
                  <span className="df-caption">关联渠道账号</span>
                  <div className="df-inline">
                    {channelAccounts.map((acc) => {
                      const active = channelAccountIds.includes(acc.id);
                      return (
                        <button
                          key={acc.id}
                          type="button"
                          className={`filter-pill ${active ? 'active' : ''}`}
                          onClick={() => toggleItem(channelAccountIds, acc.id, setChannelAccountIds)}
                        >
                          {active && <Check size={12} />} {acc.displayName}（{acc.platform}）
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <label className="df-stack" style={{ gap: 4 }}>
                <span className="df-caption">长期原则（每行一条）</span>
                <AppTextarea
                  rows={3}
                  value={principlesText}
                  onValueChange={setPrinciplesText}
                  placeholder="例如：不写功能清单，优先用职场真实踩坑场景"
                />
              </label>
            </div>
          )}
        </div>

      </form>
    </HqGlassModal>
  );
}
