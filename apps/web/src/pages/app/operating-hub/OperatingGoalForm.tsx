import { Check, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type {
  OperatingControlMode,
  OperatingGoalKpi,
  OperatingGoalSummary,
  OperatingHubChannelAccountDigest,
  ProjectRecord,
} from '../../../api/client';
import { AppInput, AppNumberInput, AppTextarea } from '../../../components/form';

export interface OperatingGoalFormValues {
  title: string;
  objective: string;
  kpis: OperatingGoalKpi[];
  projectCodes: string[];
  channelAccountIds: string[];
  budgetCapRmb: number;
  reviewIntervalDays: number;
  rollingIntervalDays: number;
  maxConcurrentCycles: number;
  controlMode: OperatingControlMode;
  principles: string[];
}

export function OperatingGoalForm({
  initialGoal,
  projects,
  channelAccounts,
  submitting,
  onSubmit,
  onCancel,
}: {
  initialGoal?: OperatingGoalSummary;
  projects: ProjectRecord[];
  channelAccounts: OperatingHubChannelAccountDigest[];
  submitting: boolean;
  onSubmit: (values: OperatingGoalFormValues) => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(initialGoal?.title ?? '');
  const [objective, setObjective] = useState(initialGoal?.objective ?? '');
  const [kpis, setKpis] = useState<OperatingGoalKpi[]>(initialGoal?.kpisJson ?? []);
  const [projectCodes, setProjectCodes] = useState<string[]>(initialGoal?.projectCodesJson ?? []);
  const [channelAccountIds, setChannelAccountIds] = useState<string[]>(
    initialGoal?.channelAccountIdsJson ?? [],
  );
  const [budgetCapRmb, setBudgetCapRmb] = useState<number>(initialGoal?.budgetCapRmb ?? 200);
  const [reviewIntervalDays, setReviewIntervalDays] = useState<number>(
    initialGoal?.reviewIntervalDays ?? 7,
  );
  const [rollingIntervalDays, setRollingIntervalDays] = useState<number>(
    initialGoal?.rollingIntervalDays ?? 3,
  );
  const [maxConcurrentCycles, setMaxConcurrentCycles] = useState<number>(
    initialGoal?.maxConcurrentCycles ?? 2,
  );
  const [controlMode, setControlMode] = useState<OperatingControlMode>(
    initialGoal?.controlMode ?? 'checkpoint',
  );
  const [principlesText, setPrinciplesText] = useState<string>(
    (initialGoal?.principlesJson ?? []).join('\n'),
  );
  const [formError, setFormError] = useState<string | null>(null);

  function addKpiRow() {
    if (kpis.length >= 10) return;
    setKpis((prev) => [...prev, { metric: '', target: '', unit: '' }]);
  }

  function updateKpi(index: number, field: keyof OperatingGoalKpi, value: string) {
    setKpis((prev) => prev.map((item, i) => (i === index ? { ...item, [field]: value } : item)));
  }

  function removeKpi(index: number) {
    setKpis((prev) => prev.filter((_, i) => i !== index));
  }

  function toggleItem(list: string[], value: string, setter: (next: string[]) => void) {
    if (list.includes(value)) setter(list.filter((item) => item !== value));
    else setter([...list, value]);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const trimmedTitle = title.trim();
    const trimmedObjective = objective.trim();
    if (trimmedTitle.length < 2) {
      setFormError('目标名称至少 2 个字');
      return;
    }
    if (trimmedObjective.length < 4) {
      setFormError('业务目标说明至少 4 个字');
      return;
    }
    if (!Number.isFinite(budgetCapRmb) || budgetCapRmb <= 0) {
      setFormError('预算上限必须大于 0');
      return;
    }
    const cleanKpis = kpis
      .map((item) => ({
        metric: item.metric.trim(),
        target: item.target.trim(),
        unit: (item.unit ?? '').trim(),
      }))
      .filter((item) => item.metric && item.target);

    const principles = principlesText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    await onSubmit({
      title: trimmedTitle,
      objective: trimmedObjective,
      kpis: cleanKpis,
      projectCodes,
      channelAccountIds,
      budgetCapRmb: Number(budgetCapRmb),
      reviewIntervalDays: Math.max(0, Math.min(90, Math.round(Number(reviewIntervalDays) || 0))),
      rollingIntervalDays: Math.max(0, Math.min(30, Math.round(Number(rollingIntervalDays) || 0))),
      maxConcurrentCycles: Math.max(1, Math.min(3, Math.round(Number(maxConcurrentCycles) || 2))),
      controlMode,
      principles,
    });
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="ui-card stack" style={{ gap: 16 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <strong style={{ fontSize: 'var(--text-subtitle)' }}>
          {initialGoal ? '编辑经营目标' : '新建自主经营目标'}
        </strong>
        <span className="ui-badge badge-muted">设定业务目标、预算上限与审批节奏</span>
      </div>

      {formError && (
        <div
          style={{
            padding: '8px 12px',
            borderRadius: 8,
            background: 'var(--status-danger-soft)',
            color: 'var(--status-danger)',
            fontSize: 'var(--text-caption)',
          }}
        >
          {formError}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(260px, 100%), 1fr))',
          gap: 12,
        }}
      >
        <label className="stack" style={{ gap: 6 }}>
          <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
            目标名称
          </span>
          <AppInput
            value={title}
            onValueChange={setTitle}
            placeholder="例如：30 天提升 AIRumo 小红书自然拉新"
            maxLength={120}
            required
          />
        </label>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 10,
          }}
        >
          <label className="stack" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
              模型预算上限（RMB）
            </span>
            <AppNumberInput
              min={1}
              step={10}
              max={1000000}
              prefix="¥"
              value={budgetCapRmb}
              onChange={setBudgetCapRmb}
            />
          </label>
          <label className="stack" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
              复盘周期（天，0=仅手动）
            </span>
            <AppNumberInput
              min={0}
              max={90}
              step={1}
              suffix="天"
              value={reviewIntervalDays}
              onChange={setReviewIntervalDays}
            />
          </label>
        </div>
      </div>

      {/* REQ-070: Rolling parallel cycle schedule */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
          gap: 10,
        }}
      >
        <label className="stack" style={{ gap: 6 }}>
          <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
            滚动排期间隔（天，0=复盘后开下轮）
          </span>
          <AppNumberInput
            min={0}
            max={30}
            step={1}
            suffix="天"
            value={rollingIntervalDays}
            onChange={setRollingIntervalDays}
          />
        </label>
        <label className="stack" style={{ gap: 6 }}>
          <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
            最大并发活跃轮次（防超预算）
          </span>
          <AppNumberInput
            min={1}
            max={3}
            step={1}
            suffix="轮"
            value={maxConcurrentCycles}
            onChange={setMaxConcurrentCycles}
          />
        </label>
      </div>

      <label className="stack" style={{ gap: 6 }}>
        <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
          业务目标描述
        </span>
        <AppTextarea
          rows={3}
          value={objective}
          onValueChange={setObjective}
          placeholder="描述你想让 AI 公司达成的业务结果、面向人群与内容偏好（例如：每周产出 3 篇职场真实痛点场景图文，并根据同步数据自动复盘迭代）"
          maxLength={2000}
          showCount
          required
        />
      </label>

      {/* Control mode selector */}
      <div className="stack" style={{ gap: 8 }}>
        <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
          运转管控模式
        </span>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))',
            gap: 10,
          }}
        >
          <button
            type="button"
            className="ui-card-subtle stack"
            aria-pressed={controlMode === 'checkpoint'}
            onClick={() => setControlMode('checkpoint')}
            style={{
              textAlign: 'left',
              gap: 4,
              cursor: 'pointer',
              padding: '12px 14px',
              border:
                controlMode === 'checkpoint'
                  ? '1.5px solid var(--brand-primary)'
                  : '1px solid var(--border-subtle)',
              background:
                controlMode === 'checkpoint'
                  ? 'color-mix(in srgb, var(--brand-primary) 7%, var(--bg-surface))'
                  : undefined,
            }}
          >
            <div className="row" style={{ gap: 6, alignItems: 'center' }}>
              <strong style={{ fontSize: 'var(--text-support)' }}>关键节点卡点模式</strong>
              <span className="ui-badge badge-brand">默认推荐</span>
            </div>
            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
              策略定稿与对外发布 / 超预算前暂停等你确认，其余调研、草稿与复盘自动跑。
            </span>
          </button>

          <button
            type="button"
            className="ui-card-subtle stack"
            aria-pressed={controlMode === 'async_auto'}
            onClick={() => setControlMode('async_auto')}
            style={{
              textAlign: 'left',
              gap: 4,
              cursor: 'pointer',
              padding: '12px 14px',
              border:
                controlMode === 'async_auto'
                  ? '1.5px solid var(--brand-primary)'
                  : '1px solid var(--border-subtle)',
              background:
                controlMode === 'async_auto'
                  ? 'color-mix(in srgb, var(--brand-primary) 7%, var(--bg-surface))'
                  : undefined,
            }}
          >
            <div className="row" style={{ gap: 6, alignItems: 'center' }}>
              <strong style={{ fontSize: 'var(--text-support)' }}>异步自跑模式</strong>
            </div>
            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
              本轮计划与内容草稿自动跑到完成态，你随时异步批注纠偏；对外发布与超预算仍强制人工确认。
            </span>
          </button>

          <button
            type="button"
            className="ui-card-subtle stack"
            aria-pressed={controlMode === 'step_approval'}
            onClick={() => setControlMode('step_approval')}
            style={{
              textAlign: 'left',
              gap: 4,
              cursor: 'pointer',
              padding: '12px 14px',
              border:
                controlMode === 'step_approval'
                  ? '1.5px solid var(--brand-primary)'
                  : '1px solid var(--border-subtle)',
              background:
                controlMode === 'step_approval'
                  ? 'color-mix(in srgb, var(--brand-primary) 7%, var(--bg-surface))'
                  : undefined,
            }}
          >
            <div className="row" style={{ gap: 6, alignItems: 'center' }}>
              <strong style={{ fontSize: 'var(--text-support)' }}>每步确认模式</strong>
            </div>
            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
              每进入下一步前都暂停等你点确认，适合高风险首发或严格合规场景。
            </span>
          </button>
        </div>
      </div>

      {/* Optional KPIs */}
      <div className="stack" style={{ gap: 8 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
            可选量化 KPI（留空也可跑定性目标）
          </span>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-secondary"
            onClick={addKpiRow}
            disabled={kpis.length >= 10}
          >
            <Plus size={12} /> 添加 KPI
          </button>
        </div>
        {kpis.length > 0 && (
          <div className="stack" style={{ gap: 8 }}>
            {kpis.map((item, idx) => (
              <div
                key={idx}
                className="row"
                style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
              >
                <AppInput
                  style={{ flex: '2 1 160px' }}
                  placeholder="指标名（如：每周发布）"
                  value={item.metric}
                  onValueChange={(val) => updateKpi(idx, 'metric', val)}
                />
                <AppInput
                  style={{ flex: '1 1 100px' }}
                  placeholder="目标值（如：3）"
                  value={item.target}
                  onValueChange={(val) => updateKpi(idx, 'target', val)}
                />
                <AppInput
                  style={{ flex: '1 1 80px' }}
                  placeholder="单位（如：篇）"
                  value={item.unit ?? ''}
                  onValueChange={(val) => updateKpi(idx, 'unit', val)}
                />
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  onClick={() => removeKpi(idx)}
                  aria-label="删除此 KPI"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Associated projects */}
      {projects.length > 0 && (
        <div className="stack" style={{ gap: 8 }}>
          <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
            关联项目（可选）
          </span>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {projects.map((p) => {
              const checked = projectCodes.includes(p.code);
              return (
                <button
                  key={p.code}
                  type="button"
                  aria-pressed={checked}
                  className={`filter-pill ${checked ? 'active' : ''}`}
                  onClick={() => toggleItem(projectCodes, p.code, setProjectCodes)}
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
      )}

      {/* Associated channels */}
      {channelAccounts.length > 0 && (
        <div className="stack" style={{ gap: 8 }}>
          <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
            关联渠道账号（可选）
          </span>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {channelAccounts.map((acc) => {
              const checked = channelAccountIds.includes(acc.id);
              return (
                <button
                  key={acc.id}
                  type="button"
                  aria-pressed={checked}
                  className={`filter-pill ${checked ? 'active' : ''}`}
                  onClick={() => toggleItem(channelAccountIds, acc.id, setChannelAccountIds)}
                >
                  {checked && <Check size={12} />}
                  <span>
                    {acc.displayName}（{acc.platform}）
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Long-term principles */}
      <label className="stack" style={{ gap: 6 }}>
        <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 500 }}>
          长期原则（可选，每行一条，后续轮次将自动遵守）
        </span>
        <AppTextarea
          rows={3}
          value={principlesText}
          onValueChange={setPrinciplesText}
          placeholder={'例如：\n少写功能清单，优先用职场真实痛点场景对比\n避免夸大效果承诺，所有功能卖点须基于已确认证据'}
        />
      </label>

      <div
        className="row"
        style={{
          gap: 8,
          justifyContent: 'flex-end',
          paddingTop: 12,
          borderTop: '1px solid var(--border-subtle)',
        }}
      >
        <button type="button" className="ui-btn ui-btn-secondary" onClick={onCancel} disabled={submitting}>
          取消
        </button>
        <button type="submit" className="ui-btn ui-btn-primary" disabled={submitting}>
          {submitting ? '保存中…' : initialGoal ? '保存修改' : '创建经营目标'}
        </button>
      </div>
    </form>
  );
}
