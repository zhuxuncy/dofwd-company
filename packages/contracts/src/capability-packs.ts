import { z } from 'zod';
import type { AiRoleKey } from './agent-skills.js';

export const CAPABILITY_IDS = ['content.xhs', 'content.wechat_oa'] as const;
export type CapabilityId = (typeof CAPABILITY_IDS)[number];

export const CAPABILITY_POLICY_MODES = ['standard_only', 'confirm_each'] as const;
export type CapabilityPolicyMode = (typeof CAPABILITY_POLICY_MODES)[number];

export const CAPABILITY_EXECUTION_MODES = ['interactive', 'autonomous'] as const;
export type CapabilityExecutionMode = (typeof CAPABILITY_EXECUTION_MODES)[number];

export const CAPABILITY_DISPLAY_ORDERS = ['title_first', 'body_first'] as const;
export type CapabilityDisplayOrder = (typeof CAPABILITY_DISPLAY_ORDERS)[number];

export const capabilityPolicyWhenSchema = z
  .object({
    projectCode: z.string().trim().min(1).max(64).optional(),
    channel: z.string().trim().min(1).max(48).optional(),
    needsNewVisual: z.boolean().optional(),
  })
  .strict();
export type CapabilityPolicyWhen = z.infer<typeof capabilityPolicyWhenSchema>;

export const capabilityPolicyChangeSchema = z
  .object({
    confirmCopyBeforeVisual: z.boolean().optional(),
    confirmStoryboardBeforeVisual: z.boolean().optional(),
    candidateTitleCount: z.number().int().min(1, '候选标题数至少为 1').max(5, '候选标题数最多为 5').optional(),
    draftDisplayOrder: z.enum(CAPABILITY_DISPLAY_ORDERS).optional(),
  })
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    message: '至少需要指定一项可调整的工作方式字段（confirmCopyBeforeVisual / confirmStoryboardBeforeVisual / candidateTitleCount / draftDisplayOrder）',
  });
export type CapabilityPolicyChange = z.infer<typeof capabilityPolicyChangeSchema>;

export interface CapabilityPolicyValues {
  confirmCopyBeforeVisual: boolean;
  confirmStoryboardBeforeVisual: boolean;
  candidateTitleCount: number;
  draftDisplayOrder: CapabilityDisplayOrder;
}

export interface CapabilityPolicyRule {
  ruleId: string;
  when: CapabilityPolicyWhen;
  change: CapabilityPolicyChange;
  rationale: string;
  source: 'user_confirmed' | 'admin_manual';
  addedAtRevision: number;
  createdAt: string;
  createdByUserId?: string | null;
}

export interface CapabilityRevisionEntry {
  revision: number;
  action: 'add_rule' | 'remove_rule' | 'reset_standard' | 'mode_change';
  summary: string;
  ruleId?: string | null;
  proposalId?: string | null;
  actorUserId?: string | null;
  createdAt: string;
}

export interface StandardCapabilityPack {
  capabilityId: CapabilityId;
  baseVersion: string;
  name: string;
  description: string;
  roleKeys: readonly AiRoleKey[];
  entrySummary: string;
  defaultChannels: readonly string[];
  requiredSkillKeys: readonly string[];
  optionalSkillKeys: readonly string[];
  defaultPolicy: CapabilityPolicyValues;
}

/**
 * Strongly typed built-in capability packs for the A04 pilot (REQ-072).
 * Packs only reference existing skill keys; they hold no independent identity or privileges.
 */
export const STANDARD_CAPABILITY_PACKS: readonly StandardCapabilityPack[] = [
  {
    capabilityId: 'content.xhs',
    baseVersion: '1.0.0',
    name: '小红书图文创作包',
    description: '适用于小红书种草图文、标题方案、封面主视觉与高清卡片套图创作',
    roleKeys: ['role_a04'],
    entrySummary: '先核对产品档案与事实依据，按小红书方法输出候选标题与正文；如需新制配图则按策略确认文案与企划后出图并自检。',
    defaultChannels: ['xiaohongshu', '小红书', 'xhs'],
    requiredSkillKeys: ['content.xiaohongshu_note'],
    optionalSkillKeys: [
      'content.humanize_polish',
      'content.compliance_self_check',
      'visual.cover_composition',
      'content.social_card_design',
      'visual.multi_ratio_adapt',
    ],
    defaultPolicy: {
      confirmCopyBeforeVisual: true,
      confirmStoryboardBeforeVisual: true,
      candidateTitleCount: 3,
      draftDisplayOrder: 'title_first',
    },
  },
  {
    capabilityId: 'content.wechat_oa',
    baseVersion: '1.0.0',
    name: '公众号长文创作包',
    description: '适用于公众号深度长文、结构排版与按需配图创作',
    roleKeys: ['role_a04'],
    entrySummary: '围绕核心论点与已核实依据输出公众号长文结构与正文，按需润色、合规自检并生成内页卡片。',
    defaultChannels: ['wechat_oa', 'wechat', '公众号'],
    requiredSkillKeys: ['content.wechat_article'],
    optionalSkillKeys: [
      'content.humanize_polish',
      'content.compliance_self_check',
      'content.social_card_design',
    ],
    defaultPolicy: {
      confirmCopyBeforeVisual: false,
      confirmStoryboardBeforeVisual: false,
      candidateTitleCount: 3,
      draftDisplayOrder: 'title_first',
    },
  },
] as const;

export const STANDARD_CAPABILITY_PACK_MAP: Readonly<Record<CapabilityId, StandardCapabilityPack>> = {
  'content.xhs': STANDARD_CAPABILITY_PACKS[0]!,
  'content.wechat_oa': STANDARD_CAPABILITY_PACKS[1]!,
};

export function isValidCapabilityId(value: string): value is CapabilityId {
  return (CAPABILITY_IDS as readonly string[]).includes(value);
}

export function normalizeChannelToken(channel?: string | null): string {
  const raw = (channel ?? '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.includes('小红书') || raw.includes('xhs') || raw.includes('xiaohongshu')) return 'xiaohongshu';
  if (raw.includes('公众号') || raw.includes('wechat')) return 'wechat_oa';
  return raw;
}

export function inferCapabilityIdForChannel(channel?: string | null): CapabilityId | null {
  const normalized = normalizeChannelToken(channel);
  if (normalized === 'xiaohongshu') return 'content.xhs';
  if (normalized === 'wechat_oa') return 'content.wechat_oa';
  return null;
}

export function isSkillMemberOfPack(pack: StandardCapabilityPack, skillKey: string): boolean {
  return pack.requiredSkillKeys.includes(skillKey) || pack.optionalSkillKeys.includes(skillKey);
}

export interface CapabilityPolicyConflictNote {
  field: 'confirmCopyBeforeVisual' | 'confirmStoryboardBeforeVisual';
  ruleIds: string[];
  resolvedValue: boolean;
  reason: string;
}

export interface ResolveCapabilityPolicyResult {
  effectivePolicy: CapabilityPolicyValues;
  matchedRuleIds: string[];
  conflicts: CapabilityPolicyConflictNote[];
  interactiveGateBypassed: boolean;
}

function ruleSpecificity(when: CapabilityPolicyWhen): number {
  let score = 0;
  if (when.projectCode?.trim()) score += 4;
  if (when.channel?.trim()) score += 2;
  if (typeof when.needsNewVisual === 'boolean') score += 1;
  return score;
}

function ruleMatchesContext(
  when: CapabilityPolicyWhen,
  ctx: { projectCode?: string | null; channel?: string | null; needsNewVisual?: boolean | null },
): boolean {
  if (when.projectCode?.trim()) {
    if (!ctx.projectCode?.trim() || when.projectCode.trim() !== ctx.projectCode.trim()) return false;
  }
  if (when.channel?.trim()) {
    const ruleCh = normalizeChannelToken(when.channel);
    const ctxCh = normalizeChannelToken(ctx.channel);
    if (!ctxCh || ruleCh !== ctxCh) return false;
  }
  if (typeof when.needsNewVisual === 'boolean') {
    if (typeof ctx.needsNewVisual !== 'boolean' || when.needsNewVisual !== ctx.needsNewVisual) {
      return false;
    }
  }
  return true;
}

/**
 * Pure deterministic policy merger for a capability pack:
 * - `standard_only` ignores all enterprise rules.
 * - Confirmation booleans use conservative OR resolution across conflicting rules.
 * - Quantity and display order use specificity precedence (default < enterprise < channel < project < one-off).
 * - `autonomous` execution mode bypasses interactive wait gates while preserving non-blocking preferences.
 */
export function resolveEffectiveCapabilityPolicy(input: {
  pack: StandardCapabilityPack;
  mode: CapabilityPolicyMode;
  activeRules: readonly CapabilityPolicyRule[];
  context: {
    projectCode?: string | null;
    channel?: string | null;
    needsNewVisual?: boolean | null;
    executionMode: CapabilityExecutionMode;
  };
  oneOffOverride?: Partial<CapabilityPolicyChange> | null;
}): ResolveCapabilityPolicyResult {
  const effectivePolicy: CapabilityPolicyValues = { ...input.pack.defaultPolicy };
  const matchedRuleIds: string[] = [];
  const conflicts: CapabilityPolicyConflictNote[] = [];

  if (input.mode === 'confirm_each') {
    const matched = input.activeRules
      .filter((r) => ruleMatchesContext(r.when, input.context))
      .map((rule) => ({ rule, specificity: ruleSpecificity(rule.when) }))
      .sort((a, b) =>
        a.specificity !== b.specificity
          ? a.specificity - b.specificity
          : a.rule.addedAtRevision - b.rule.addedAtRevision,
      );

    for (const entry of matched) {
      matchedRuleIds.push(entry.rule.ruleId);
    }

    // Numeric & ordering preferences resolve strictly by specificity precedence.
    for (const { rule } of matched) {
      if (typeof rule.change.candidateTitleCount === 'number') {
        effectivePolicy.candidateTitleCount = rule.change.candidateTitleCount;
      }
      if (rule.change.draftDisplayOrder) {
        effectivePolicy.draftDisplayOrder = rule.change.draftDisplayOrder;
      }
    }

    // Confirmation booleans fail-safe to conservative OR when multiple rules disagree.
    for (const field of ['confirmCopyBeforeVisual', 'confirmStoryboardBeforeVisual'] as const) {
      const touching = matched.filter(({ rule }) => typeof rule.change[field] === 'boolean');
      if (touching.length === 1) {
        effectivePolicy[field] = Boolean(touching[0]!.rule.change[field]);
      } else if (touching.length > 1) {
        const hasTrue = touching.some(({ rule }) => rule.change[field] === true);
        const hasFalse = touching.some(({ rule }) => rule.change[field] === false);
        effectivePolicy[field] = hasTrue;
        if (hasTrue && hasFalse) {
          conflicts.push({
            field,
            ruleIds: touching.map(({ rule }) => rule.ruleId),
            resolvedValue: true,
            reason: '多条命中规则对是否需要人工确认存在冲突，已按保守原则保留确认步骤',
          });
        }
      }
    }
  }

  if (input.oneOffOverride) {
    if (typeof input.oneOffOverride.candidateTitleCount === 'number') {
      effectivePolicy.candidateTitleCount = input.oneOffOverride.candidateTitleCount;
    }
    if (input.oneOffOverride.draftDisplayOrder) {
      effectivePolicy.draftDisplayOrder = input.oneOffOverride.draftDisplayOrder;
    }
    // One-off overrides may add confirmation, or only relax when explicitly passed in interactive mode.
    if (input.oneOffOverride.confirmCopyBeforeVisual === true) {
      effectivePolicy.confirmCopyBeforeVisual = true;
    }
    if (input.oneOffOverride.confirmStoryboardBeforeVisual === true) {
      effectivePolicy.confirmStoryboardBeforeVisual = true;
    }
  }

  let interactiveGateBypassed = false;
  if (input.context.executionMode === 'autonomous') {
    interactiveGateBypassed = true;
    effectivePolicy.confirmCopyBeforeVisual = false;
    effectivePolicy.confirmStoryboardBeforeVisual = false;
  }

  return {
    effectivePolicy,
    matchedRuleIds,
    conflicts,
    interactiveGateBypassed,
  };
}

export const CAPABILITY_POLICY_FIELD_LABELS: Readonly<Record<keyof CapabilityPolicyChange, string>> = {
  confirmCopyBeforeVisual: '制图前先确认文案',
  confirmStoryboardBeforeVisual: '出图前先确认图片企划',
  candidateTitleCount: '候选标题数量',
  draftDisplayOrder: '草稿展示顺序',
};

export function formatCapabilityPolicyValue(
  field: keyof CapabilityPolicyChange,
  value: boolean | number | CapabilityDisplayOrder,
): string {
  if (field === 'draftDisplayOrder') {
    return value === 'body_first' ? '正文优先' : '标题优先';
  }
  if (field === 'candidateTitleCount') {
    return `${String(value)} 个`;
  }
  return value ? '需要确认' : '不额外等待';
}

export function formatCapabilityWhenScope(when: CapabilityPolicyWhen): string {
  const parts: string[] = [];
  if (when.projectCode?.trim()) parts.push(`项目 ${when.projectCode.trim()}`);
  if (when.channel?.trim()) {
    const ch = normalizeChannelToken(when.channel);
    parts.push(`渠道 ${ch === 'xiaohongshu' ? '小红书' : ch === 'wechat_oa' ? '公众号' : when.channel}`);
  }
  if (when.needsNewVisual === true) parts.push('需要新制配图时');
  if (when.needsNewVisual === false) parts.push('无需新制配图时');
  return parts.length > 0 ? parts.join(' · ') : '本企业全部同类任务';
}

export const createCapabilityProposalSchema = z.object({
  title: z.string().trim().min(2).max(120),
  rationale: z.string().trim().max(500).optional(),
  when: capabilityPolicyWhenSchema.default({}),
  change: capabilityPolicyChangeSchema,
});

export const updateCapabilityBindingSchema = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(CAPABILITY_POLICY_MODES).optional(),
});

export const applyCapabilityProposalSchema = z.object({
  expectedSha256: z.string().regex(/^[0-9a-f]{64}$/i, 'expectedSha256 必须为 64 位 SHA-256 摘要'),
  note: z.string().trim().max(300).optional(),
});
