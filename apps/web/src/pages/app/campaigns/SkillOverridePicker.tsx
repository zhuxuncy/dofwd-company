import type { AiRoleKey, SkillDefinition } from '../../../api/client';

const ROLE_LABELS: Record<AiRoleKey, string> = {
  role_a01: 'A01 AI 总经理',
  role_a02: 'A02 战略与行业研究',
  role_a03: 'A03 财务与经营分析（意见）',
  role_a04: 'A04 创意与内容',
  role_a05: 'A05 增长与渠道',
  role_a06: 'A06 商务拓展',
  role_a07: 'A07 产品营销',
  role_a08: 'A08 客户成功',
  role_a09: 'A09 独立审查与质检（意见）',
  role_t01: 'T01 技术交付（草案）',
};

/**
 * Collapsible per-campaign Skill override picker.
 * Leaving `selectedKeys` as null inherits each role's company defaults without mutating them.
 */
export function SkillOverridePicker({
  skills,
  roleKeys,
  selectedKeys,
  onChange,
}: {
  skills: SkillDefinition[];
  roleKeys: AiRoleKey[];
  selectedKeys: string[] | null;
  onChange: (next: string[] | null) => void;
}) {
  const scoped = skills.filter((s) => roleKeys.includes(s.roleKey));
  if (scoped.length === 0) return null;

  const isCustom = selectedKeys !== null;
  const effectiveSet = new Set(
    isCustom ? selectedKeys : scoped.filter((s) => s.enabled).map((s) => s.skillKey),
  );

  function toggleSkill(skillKey: string) {
    const next = new Set(effectiveSet);
    if (next.has(skillKey)) next.delete(skillKey);
    else next.add(skillKey);
    onChange([...next]);
  }

  return (
    <details className="ui-card-subtle" style={{ padding: '10px 12px' }}>
      <summary style={{ cursor: 'pointer', fontSize: 'var(--text-caption)', fontWeight: 600 }}>
        本次启用 Skill（{isCustom ? `临时微调 · 已选 ${effectiveSet.size} 项` : `跟随角色默认 · ${effectiveSet.size} 项`}）
      </summary>
      <div className="stack" style={{ gap: 10, marginTop: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            仅影响本次创建/生成，不会修改公司默认配置。
          </span>
          {isCustom && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              onClick={() => onChange(null)}
            >
              恢复跟随默认
            </button>
          )}
        </div>

        {roleKeys.map((roleKey) => {
          const items = scoped.filter((s) => s.roleKey === roleKey);
          if (items.length === 0) return null;
          return (
            <div key={roleKey} className="stack" style={{ gap: 4 }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>{ROLE_LABELS[roleKey]}</span>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {items.map((skill) => {
                  const active = effectiveSet.has(skill.skillKey);
                  return (
                    <button
                      key={skill.skillKey}
                      type="button"
                      className={`filter-pill ${active ? 'active' : ''}`}
                      onClick={() => toggleSkill(skill.skillKey)}
                    >
                      {skill.name}
                      {skill.source === 'custom' ? ' · 自定义' : ''}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </details>
  );
}
