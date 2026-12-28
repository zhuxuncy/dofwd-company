import {
  AI_ROLE_SPEC_MAP,
  type AiRoleKey,
  type ExecutionTraceKnowledgeRef,
  type ExecutionTraceMemoryRef,
  type RuntimeExperienceMemory,
  type RuntimeKnowledgeDoc,
  type RuntimeSkillAsset,
  type SkillDefinition,
} from '@dofwd-company/contracts';

export interface RoleContextSection {
  name: string;
  order: number;
  text: string;
}

export interface AssembleRoleContextInput {
  roleKey: AiRoleKey;
  skills: readonly SkillDefinition[];
  /** L1 hard guardrails (forbidden claims, operating principles, brand tone) — never truncated. */
  hardGuardrailsText?: string;
  /** L2 active evidence lines with codes — never truncated. */
  evidenceText?: string;
  /** Optional `references/` and `templates/` text assets belonging to active skills (`scripts/` are excluded). */
  skillAssets?: readonly RuntimeSkillAsset[];
  /** L3 active knowledge docs scoped to current enterprise & role. */
  knowledgeDocs?: readonly RuntimeKnowledgeDoc[];
  /** L4 approved & unexpired experience memories scoped to current enterprise & role. */
  memories?: readonly RuntimeExperienceMemory[];
  /** Current task brief / upstream outputs / channel format instructions. */
  taskPrompt: string;
  /** Extra optional context (trimmed first if budget exceeded). */
  extraContextText?: string;
  /** Maximum total character budget across system prompt sections. */
  maxSystemChars?: number;
}

export interface AssembledRoleContext {
  roleName: string;
  sections: RoleContextSection[];
  guardChecklistCount: number;
  promptBudgetChars: number;
  truncated: boolean;
  loadedFilesBySkill: Record<string, string[]>;
  usedKnowledgeDocs: ExecutionTraceKnowledgeRef[];
  usedMemories: ExecutionTraceMemoryRef[];
  skippedMemories: Array<{ id: string; title: string; reason: 'budget_exceeded' }>;
}

export interface RankedSkill {
  skill: SkillDefinition;
  score: number;
  mode: 'full' | 'compact';
}

const CORE_GUARD_SKILL_KEYS = new Set([
  'positioning.evidence_check',
  'content.compliance_self_check',
  'growth.stoploss_budget',
  'analytics.roi_cost_review',
  'gm.portfolio_revisit',
  'research.counter_evidence_challenge',
  'ledger.independent_reconciliation_opinion',
  'business.handover_qualification',
  'support.feedback_three_way_triage',
  'review.independent_audit_opinion',
  'tech.minimal_fix_draft',
]);

const SKILL_KEYWORD_MAP: Record<string, readonly string[]> = {
  'positioning.goal_breakdown': ['目标', '拆解', '战役', '规划', '预算', '优先级', '渠道组合', 'campaign', 'goal', 'brief'],
  'positioning.jtbd_audience': ['受众', '人群', '画像', '痛点', '场景', '价值主张', '切换', 'jtbd', 'audience'],
  'positioning.evidence_check': ['证据', '核查', '卖点', '依据', '事实', '待补证', '合规', 'evidence', 'claim'],
  'positioning.competitor_diff': ['竞品', '对比', '差异', '替代', '对手', '区别', 'competitor', 'diff'],
  'content.xiaohongshu_note': ['小红书', '种草', '笔记', 'xiaohongshu', 'xhs'],
  'content.zhihu_answer': ['知乎', '答疑', '回答', 'zhihu'],
  'content.wechat_article': ['公众号', '微信', '长文', '文章', 'wechat'],
  'content.short_post': ['短帖', '即刻', '社群', '朋友圈', '微博', 'twitter', 'thread', '快讯', 'short_post', ' x '],
  'content.short_video_script': ['短视频', '口播', '脚本', '抖音', '视频号', 'b站', '分镜', 'video', 'script'],
  'content.landing_page_copy': ['落地页', '官网', '专题页', 'cta', 'landing'],
  'content.compliance_self_check': ['合规', '违禁', '自检', '审核', '禁区', 'compliance'],
  'content.humanize_polish': ['去ai味', 'ai味', '润色', '人味', '自然', '口语化', '去机器味', '套话', 'humanize', 'polish'],
  'content.video_production': ['制作视频', '剪辑', '时间线', '分镜', '配音', '字幕', '成片', 'mp4', 'video_studio'],
  'content.social_card_design': ['卡片', '套图', '轮播', '海报', '信息图', '排版', '高清封面', '对比图', 'social_card'],
  'visual.cover_composition': ['封面', '主视觉', '构图', '配图', '海报', '留白', 'cover'],
  'visual.multi_ratio_adapt': ['尺寸', '比例', '3:4', '16:9', '9:16', '1:1', '4:3', '裁切', '适配', '安全区', 'faststart', '视频封装', 'ratio'],
  'visual.brand_consistency': ['品牌', '色调', '质感', '风格', '系列', '视觉规范', 'brand'],
  'growth.channel_pacing': ['节奏', '时机', '发布', '试水', '频次', '放量', '分发', '防重', '引流', '限流', 'utm', '人工发布', 'pacing'],
  'growth.stoploss_budget': ['止损', '预算', '阈值', '成本红线', 'stoploss', 'budget'],
  'growth.funnel_ab_test': ['漏斗', 'ab', '实验', '对照', '转化率', '卡点', 'utm', '归因', 'funnel'],
  'analytics.roi_cost_review': ['复盘', 'roi', '成本', '花费', '汇总', '周报', '同龄', 'cohort', 'review'],
  'analytics.anomaly_diagnosis': ['异常', '骤降', '归因', '排查', '下滑', '采集失败', '定时', 'anomaly'],
  'analytics.lesson_extraction': ['经验', '沉淀', '打法', '候选', '记忆', 'l4', 'lesson'],
  'gm.portfolio_revisit': ['组合复查', '跨轮', 's07', '观察窗', '辛普森', '自主保存', '取舍', '授权', 'mandate', 'revisit'],
  'gm.budget_arbitration_escalation': ['仲裁', '共享预算', '额度竞争', '平局', '保留不动', '缺岗', '停派', 'l3', '升级', 'arbitration'],
  'research.market_competitor_watch': ['行业', '竞品', '动态', '研究报告', '定价', '迁移信号', '信源', 'research', 'market'],
  'research.counter_evidence_challenge': ['反证', '证伪', '反例', '压力测试', '局限', '确认偏误', '假设', 'counter_evidence'],
  'ledger.independent_reconciliation_opinion': ['独立核算', '对账', '迟到凭证', '凭证去重', '外部凭证', '未知收入', 'unknown', '过账', '调账', '停派结算', 'ledger'],
  'business.handover_qualification': ['商机交接', '交接单', '拒收', '缺口', '补证', '验收分离', 'handover'],
  'business.pipeline_revenue_hygiene': ['意向', '成交', '到账', '三态', '口径核对', '实收', '签约', 'pipeline'],
  'support.feedback_three_way_triage': ['s08', '三分流', '脱敏', '反馈', '统计漏报', '产品缺陷', '新增需求', '找不到简报', 'triage'],
  'support.customer_retest_closure': ['复验', '原用户', '结案', '退回原案', 'retest', 'closure'],
  'review.independent_audit_opinion': ['独立审查', '独审', '一票否决', '否决', '撤证溯源', '间接引用', '回避', 'veto', 'audit'],
  'review.delivery_qa_opinion': ['质检', 'qa', '验收', '阻塞项', '签收', '交付检查', 'quality'],
  'tech.minimal_fix_draft': ['修复草案', '最小变更', '缺陷修复', '复现步骤', '根因', '回归证据', 'awaiting_intake', 'fix'],
  'tech.impact_rollback_plan': ['影响面', '回退', '回滚', '兼容性', '止损阈值', '上线风险', 'rollback', 'impact'],
};

/**
 * Pure task-aware Skill router:
 * - Always keeps core guardrail skills and enterprise custom skills in `full` mode.
 * - Keeps all skills `full` when a role has <= 3 enabled skills or the task prompt is generic.
 * - When > 3 skills are enabled and specific intent keywords match, promotes matched skills
 *   (up to top 4 full skills) and compacts unrelated skills into 1-line indexes so heavy
 *   irrelevant `references/` and `templates/` never pollute the prompt.
 */
export function rankSkillsForTask(
  skills: readonly SkillDefinition[],
  taskPrompt: string,
): RankedSkill[] {
  const q = taskPrompt.trim().toLowerCase();
  const scored = skills.map((skill) => {
    const isCore = CORE_GUARD_SKILL_KEYS.has(skill.skillKey) || skill.source === 'custom';
    let matchScore = 0;

    if (q) {
      const keywords = SKILL_KEYWORD_MAP[skill.skillKey] ?? [];
      for (const kw of keywords) {
        if (q.includes(kw.toLowerCase())) matchScore += 4;
      }
      if (q.includes(skill.name.toLowerCase())) matchScore += 6;
      if (q.includes(skill.skillKey.toLowerCase())) matchScore += 6;
      const hintParts = skill.triggerHint
        .toLowerCase()
        .split(/[\s、，,。；;/（）()]+/)
        .filter((t) => t.length >= 2 && t.length <= 8);
      for (const part of hintParts.slice(0, 8)) {
        if (q.includes(part)) matchScore += 2;
      }
    }

    return {
      skill,
      isCore,
      matchScore,
      score: matchScore + (isCore ? 8 : 0),
    };
  });

  const maxNonCoreMatch = scored
    .filter((s) => !s.isCore)
    .reduce((max, s) => Math.max(max, s.matchScore), 0);

  const shouldCompact = skills.length > 3 && maxNonCoreMatch >= 4;
  scored.sort((a, b) => b.score - a.score);

  let nonCoreFullCount = 0;
  return scored.map((item) => {
    if (!shouldCompact || item.isCore) {
      return { skill: item.skill, score: item.score, mode: 'full' as const };
    }
    if (item.matchScore >= 4 && nonCoreFullCount < 3) {
      nonCoreFullCount += 1;
      return { skill: item.skill, score: item.score, mode: 'full' as const };
    }
    return { skill: item.skill, score: item.score, mode: 'compact' as const };
  });
}

function formatSkillCompact(skill: SkillDefinition): string {
  const guards =
    skill.guardChecklist.length > 0 ? `；检查红线：${skill.guardChecklist.join('；')}` : '';
  return `- **${skill.name}**（\`${skill.skillKey}\`）：${skill.triggerHint || '按需启用'}${guards}`;
}

function formatSkillBlock(skill: SkillDefinition): string {
  const parts = [
    `### Skill: ${skill.name}（${skill.skillKey} v${skill.version} · ${skill.source === 'custom' ? '企业自定义' : '官方标准'}）`,
    skill.triggerHint ? `适用场景：${skill.triggerHint}` : '',
    `执行方法：\n${skill.instructions}`,
    skill.outputFormat ? `输出要求：${skill.outputFormat}` : '',
    skill.guardChecklist.length > 0
      ? `反向检查清单：\n${skill.guardChecklist.map((g) => `- ${g}`).join('\n')}`
      : '',
  ];
  return parts.filter(Boolean).join('\n');
}

/**
 * Deterministic priority-ordered prompt assembly for an AI role turn.
 * Priority (highest -> lowest):
 * 1. Role forbidden rules & L1 hard guardrails (NEVER truncated)
 * 2. L2 active evidence items (NEVER truncated)
 * 3. Role identity specification
 * 4. Enabled Skill instructions & guard checklists
 * 5. Optional extra context (truncated first when over budget)
 */
export function assembleRoleContext(input: AssembleRoleContextInput): AssembledRoleContext {
  const spec = AI_ROLE_SPEC_MAP[input.roleKey];
  const maxSystemChars = input.maxSystemChars ?? 24_000;
  const activeSkills = input.skills.filter((s) => s.enabled && s.roleKey === input.roleKey);
  const rankedSkills = rankSkillsForTask(activeSkills, input.taskPrompt);
  const fullSkills = rankedSkills.filter((r) => r.mode === 'full').map((r) => r.skill);
  const compactSkills = rankedSkills.filter((r) => r.mode === 'compact').map((r) => r.skill);
  const fullSkillKeys = new Set(fullSkills.map((s) => s.skillKey));
  const guardChecklistCount = activeSkills.reduce((sum, s) => sum + s.guardChecklist.length, 0);
  const loadedFilesBySkill: Record<string, string[]> = {};

  const guardrailText = [
    `# 硬红线与严禁越界（不可违背）`,
    `角色：${spec.name}（${spec.roleKey}）`,
    ...spec.forbiddenRules.map((r) => `- ${r}`),
    input.hardGuardrailsText?.trim() ? `\n## 企业与产品硬约束\n${input.hardGuardrailsText.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const evidenceBlock = input.evidenceText?.trim()
    ? `# 有效证据依据（L2 · 仅可引用下方编号）\n${input.evidenceText.trim()}`
    : '';

  const identityBlock = [
    `# 角色说明书：${spec.name}`,
    `工作节点：${spec.stage}`,
    `核心职责：${spec.summary}`,
    `标准交付物：${spec.deliverables.join('；')}`,
    `验收标准：${spec.acceptanceCriteria.join('；')}`,
  ].join('\n');

  const mandatorySections: RoleContextSection[] = [
    { name: 'hard_guardrails', order: 10, text: guardrailText },
    ...(evidenceBlock ? [{ name: 'evidence_l2', order: 20, text: evidenceBlock }] : []),
    { name: 'role_identity', order: 30, text: identityBlock },
  ];

  let usedChars = mandatorySections.reduce((sum, s) => sum + s.text.length, 0);
  let truncated = false;

  const skillBlocks = fullSkills.map(formatSkillBlock);
  if (skillBlocks.length > 0 || compactSkills.length > 0) {
    const compactSection =
      compactSkills.length > 0
        ? `\n\n## 其他已启用技能索引（本次任务未直接命中，仅保留红线摘要）\n${compactSkills.map(formatSkillCompact).join('\n')}`
        : '';
    const fullSkillsText = `# 已启用技能（Skills · 共 ${activeSkills.length} 项，本次全文加载 ${fullSkills.length} 项）\n\n${skillBlocks.join('\n\n')}${compactSection}`;
    if (usedChars + fullSkillsText.length <= maxSystemChars) {
      mandatorySections.push({ name: 'role_skills', order: 40, text: fullSkillsText });
      usedChars += fullSkillsText.length;
    } else {
      const remaining = Math.max(0, maxSystemChars - usedChars - 40);
      if (remaining > 80) {
        mandatorySections.push({
          name: 'role_skills',
          order: 40,
          text: `${fullSkillsText.slice(0, remaining)}\n\n（说明：超出上下文预算，已裁剪部分技能细则）`,
        });
        usedChars = maxSystemChars;
      }
      truncated = true;
    }
  }

  const assetOrder = new Map(fullSkills.map((s, idx) => [s.skillKey, idx]));
  const safeAssets = (input.skillAssets ?? [])
    .filter(
      (asset) =>
        fullSkillKeys.has(asset.skillKey) &&
        (asset.category === 'reference' || asset.category === 'template') &&
        asset.content.trim().length > 0,
    )
    .sort((a, b) => (assetOrder.get(a.skillKey) ?? 99) - (assetOrder.get(b.skillKey) ?? 99));
  if (safeAssets.length > 0) {
    const assetBlocks: string[] = [];
    const header = '# 技能包参考资料与模板（references / templates）\n\n';
    let remaining = maxSystemChars - usedChars - header.length;

    for (const asset of safeAssets) {
      const label = asset.category === 'reference' ? '参考资料' : '模板';
      const entryText = `### [${asset.skillKey}] ${label}：${asset.relativePath}\n${asset.content.trim()}`;
      if (remaining <= 100) {
        truncated = true;
        break;
      }
      if (entryText.length + 2 <= remaining) {
        assetBlocks.push(entryText);
        remaining -= entryText.length + 2;
      } else {
        const clipped = `${entryText.slice(0, remaining - 28)}\n…（已按预算裁剪）`;
        assetBlocks.push(clipped);
        remaining = 0;
        truncated = true;
      }
      const list = loadedFilesBySkill[asset.skillKey] ?? [];
      list.push(asset.relativePath);
      loadedFilesBySkill[asset.skillKey] = list;
    }

    if (assetBlocks.length > 0) {
      const sectionText = `${header}${assetBlocks.join('\n\n')}`;
      mandatorySections.push({ name: 'skill_package_assets', order: 45, text: sectionText });
      usedChars += sectionText.length;
    }
  }

  const usedKnowledgeDocs: ExecutionTraceKnowledgeRef[] = [];
  if (input.knowledgeDocs && input.knowledgeDocs.length > 0) {
    const header = '# 行业与专业知识参考（L3）\n\n';
    const blocks: string[] = [];
    let remaining = maxSystemChars - usedChars - header.length;

    for (const doc of input.knowledgeDocs) {
      const sourceLabel = doc.source === 'platform' ? '平台预置' : '本公司知识';
      const entryText = `### ${doc.title}（${sourceLabel}）\n${doc.summary ? `摘要：${doc.summary}\n` : ''}${doc.content.trim()}`;
      if (remaining <= 100) {
        truncated = true;
        break;
      }
      if (entryText.length + 2 <= remaining) {
        blocks.push(entryText);
        remaining -= entryText.length + 2;
      } else {
        blocks.push(`${entryText.slice(0, remaining - 28)}\n…（已按预算裁剪）`);
        remaining = 0;
        truncated = true;
      }
      usedKnowledgeDocs.push({ id: doc.id, title: doc.title, source: doc.source });
    }

    if (blocks.length > 0) {
      const sectionText = `${header}${blocks.join('\n\n')}`;
      mandatorySections.push({ name: 'knowledge_l3', order: 50, text: sectionText });
      usedChars += sectionText.length;
    }
  }

  const usedMemories: ExecutionTraceMemoryRef[] = [];
  const skippedMemories: Array<{ id: string; title: string; reason: 'budget_exceeded' }> = [];
  if (input.memories && input.memories.length > 0) {
    const header = '# 已核准历史经验（L4 · 仅含 active 且未过期条目）\n\n';
    const blocks: string[] = [];
    let remaining = maxSystemChars - usedChars - header.length;

    for (const mem of input.memories) {
      const parts = [
        `### ${mem.title}`,
        mem.lessonText.trim(),
        mem.applicableScope?.trim() ? `适用范围：${mem.applicableScope.trim()}` : '',
        mem.counterExample?.trim() ? `反例提醒：${mem.counterExample.trim()}` : '',
      ].filter(Boolean);
      const entryText = parts.join('\n');
      // Atomic injection: never slice an L4 memory mid-entry, or trailing scope/counter-examples could be lost.
      if (entryText.length + 2 <= remaining) {
        blocks.push(entryText);
        remaining -= entryText.length + 2;
        usedMemories.push({ id: mem.id, title: mem.title, roleKey: mem.roleKey });
      } else {
        truncated = true;
        skippedMemories.push({ id: mem.id, title: mem.title, reason: 'budget_exceeded' });
      }
    }

    if (blocks.length > 0) {
      const sectionText = `${header}${blocks.join('\n\n')}`;
      mandatorySections.push({ name: 'memory_l4', order: 55, text: sectionText });
      usedChars += sectionText.length;
    }
  }

  const extra = input.extraContextText?.trim();
  if (extra) {
    const header = '# 补充参考资料\n';
    const remaining = maxSystemChars - usedChars - header.length;
    if (remaining >= extra.length) {
      mandatorySections.push({ name: 'extra_context', order: 60, text: `${header}${extra}` });
      usedChars += header.length + extra.length;
    } else if (remaining > 80) {
      mandatorySections.push({
        name: 'extra_context',
        order: 60,
        text: `${header}${extra.slice(0, remaining - 24)}\n…（已按预算裁剪）`,
      });
      usedChars = maxSystemChars;
      truncated = true;
    } else {
      truncated = true;
    }
  }

  return {
    roleName: spec.name,
    sections: mandatorySections,
    guardChecklistCount,
    promptBudgetChars: usedChars,
    truncated,
    loadedFilesBySkill,
    usedKnowledgeDocs,
    usedMemories,
    skippedMemories,
  };
}
