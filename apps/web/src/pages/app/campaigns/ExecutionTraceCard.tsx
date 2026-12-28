import { ShieldCheck } from 'lucide-react';
import type { CampaignExecutionTrace } from '../../../api/client';

const STEP_LABELS: Record<string, string> = {
  position: '定位策划',
  copy: '稿件撰写',
  growth: '投放建议',
  rewrite: 'AI 改写',
  ideas: '灵感选题',
  review_insights: '数据复盘',
};

export function ExecutionTraceCard({ trace }: { trace?: CampaignExecutionTrace | null }) {
  if (!trace || !Array.isArray(trace.steps) || trace.steps.length === 0) {
    return (
      <div className="ui-card-subtle" style={{ fontSize: 12, color: 'var(--fg-muted)' }}>
        历史生成记录，暂无 Skill 与运行时溯源快照。重新点击「AI 生成成稿」后将自动记录完整依据。
      </div>
    );
  }

  return (
    <div className="ui-card-subtle stack" style={{ gap: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <span className="row-nowrap" style={{ gap: 6, fontWeight: 600, fontSize: 'var(--text-caption)' }}>
          <ShieldCheck size={14} style={{ color: 'var(--brand-primary)' }} />
          本次产出溯源（DeepSeek Harness）
        </span>
        <span className="muted mono" style={{ fontSize: 11 }}>
          {trace.steps[0]?.runtimeEngine} {trace.steps[0]?.runtimeVersion}
        </span>
      </div>

      <div className="stack" style={{ gap: 8 }}>
        {trace.steps.map((step, idx) => (
          <div
            key={`${step.stepKey}-${step.modelRequestId}-${idx}`}
            className="ui-card stack"
            style={{ gap: 4, padding: '10px 12px', fontSize: 12 }}
          >
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <strong>
                {STEP_LABELS[step.stepKey] ?? step.stepKey} · {step.roleName}
              </strong>
              <span className="muted mono" style={{ fontSize: 11 }}>
                {step.model || 'auto'} · {step.modelRequestId.slice(0, 26)}
              </span>
            </div>
            <div className="secondary">
              启用 Skill：
              {step.skills.length > 0
                ? step.skills
                    .map((s) => {
                      const filesHint =
                        s.loadedFiles && s.loadedFiles.length > 0
                          ? ` [${s.loadedFiles.join(', ')}]`
                          : '';
                      return `${s.name} v${s.version}${s.source === 'custom' ? '(自定义)' : ''}${filesHint}`;
                    })
                    .join(' · ')
                : '仅使用角色说明书基础规范'}
            </div>
            <div className="muted">
              引用证据：{step.evidenceCodes.length > 0 ? step.evidenceCodes.join('、') : '无'}
              {' · '}防线校验 {step.guardChecklistCount} 条
              {step.truncated ? ' · 补充材料已按预算裁剪' : ''}
            </div>
            {step.knowledgeDocs && step.knowledgeDocs.length > 0 && (
              <div className="muted">
                参考知识（L3）：
                {step.knowledgeDocs
                  .map((d) => `${d.title}${d.source === 'platform' ? '(平台)' : '(本公司)'}`)
                  .join(' · ')}
              </div>
            )}
            {step.memories && step.memories.length > 0 && (
              <div className="muted">
                复用经验（L4）：{step.memories.map((m) => m.title).join(' · ')}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
