import { z } from 'zod';

/**
 * REQ-074: Enterprise Governance Policies & Versioned Decision Contracts.
 * Pure browser-safe module (no node:* imports).
 */

export const POLICY_TEMPLATES = ['launch_review'] as const;
export type PolicyTemplate = (typeof POLICY_TEMPLATES)[number];

export const POLICY_SCOPES = ['all_new', 'normal_new', 'brand_launch'] as const;
export type PolicyScope = (typeof POLICY_SCOPES)[number];

export const POLICY_TRIGGERS = ['launch_preparation'] as const;
export type PolicyTrigger = (typeof POLICY_TRIGGERS)[number];

export const POLICY_ACTIONS = ['campaign_publish'] as const;
export type PolicyAction = (typeof POLICY_ACTIONS)[number];

export const POLICY_MATERIALS = ['price', 'inventory', 'risk'] as const;
export type PolicyMaterial = (typeof POLICY_MATERIALS)[number];

export const POLICY_AFTER_MEETING = ['wait', 'auto'] as const;
export type PolicyAfterMeeting = (typeof POLICY_AFTER_MEETING)[number];

export const POLICY_APPROVER_ROLES = ['owner', 'admin'] as const;
export type PolicyApproverRole = (typeof POLICY_APPROVER_ROLES)[number];

export const POLICY_APPLY_TO = ['future'] as const;
export type PolicyApplyTo = (typeof POLICY_APPLY_TO)[number];

export const POLICY_RULE_STATUSES = ['active', 'superseded', 'disabled'] as const;
export type PolicyRuleStatus = (typeof POLICY_RULE_STATUSES)[number];

export const LAUNCH_CLASSES = ['normal_new', 'brand_launch', 'non_launch', 'unclassified'] as const;
export type LaunchClass = (typeof LAUNCH_CLASSES)[number];

export const POLICY_EVAL_OUTCOMES = [
  'ALLOW',
  'WAIT_MATERIAL',
  'WAIT_APPROVAL',
  'BLOCKED',
  'DENY',
] as const;
export type PolicyEvalOutcome = (typeof POLICY_EVAL_OUTCOMES)[number];

export const GOVERNANCE_DECISION_TARGET_TYPES = [
  'campaign_publish',
  'launch_item',
  'operating_node',
] as const;
export type GovernanceDecisionTargetType = (typeof GOVERNANCE_DECISION_TARGET_TYPES)[number];

export const GOVERNANCE_DECISION_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'superseded',
  'expired',
] as const;
export type GovernanceDecisionStatus = (typeof GOVERNANCE_DECISION_STATUSES)[number];

export const POLICY_MATERIAL_LABELS: Record<PolicyMaterial, string> = {
  price: '定价',
  inventory: '库存',
  risk: '风险',
};

export const POLICY_SCOPE_LABELS: Record<PolicyScope, string> = {
  all_new: '全部新品',
  normal_new: '仅常规新品',
  brand_launch: '仅品牌首发',
};

export const LAUNCH_CLASS_LABELS: Record<LaunchClass, string> = {
  normal_new: '常规新品',
  brand_launch: '品牌首发',
  non_launch: '非上市活动',
  unclassified: '待分类',
};

export const POLICY_APPROVER_LABELS: Record<PolicyApproverRole, string> = {
  owner: '企业主（Owner）',
  admin: '管理员（Admin）',
};

export const governancePolicyDraftRequestSchema = z.object({
  text: z.string().trim().min(2, '请先输入管理要求').max(1000, '输入内容过长（上限 1000 字）'),
  template: z.enum(POLICY_TEMPLATES).optional(),
});
export type GovernancePolicyDraftRequest = z.infer<typeof governancePolicyDraftRequestSchema>;

export const governancePolicyDraftSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  sourceText: z.string().trim().max(1000).default(''),
  template: z.enum(POLICY_TEMPLATES).default('launch_review'),
  scope: z.enum(POLICY_SCOPES).default('all_new'),
  trigger: z.enum(POLICY_TRIGGERS).default('launch_preparation'),
  action: z.enum(POLICY_ACTIONS).default('campaign_publish'),
  materials: z.array(z.enum(POLICY_MATERIALS)).min(1, '请至少选择一项会前材料').default(['price', 'inventory', 'risk']),
  afterMeeting: z.enum(POLICY_AFTER_MEETING).nullable().default(null),
  approverRole: z.enum(POLICY_APPROVER_ROLES).nullable().default(null),
  dependsOnRuleCodes: z.array(z.string().trim().min(1).max(32)).max(20).default([]),
  applyTo: z.enum(POLICY_APPLY_TO).default('future'),
});
export type GovernancePolicyDraft = z.infer<typeof governancePolicyDraftSchema>;

export const governancePolicyPreviewInputSchema = governancePolicyDraftSchema
  .extend({
    afterMeeting: z.enum(POLICY_AFTER_MEETING, {
      required_error: '请明确选择会后是否需要等待批准',
      invalid_type_error: '请明确选择会后是否需要等待批准',
    }),
  })
  .superRefine((val, ctx) => {
    if (val.afterMeeting === 'wait' && !val.approverRole) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['approverRole'],
        message: '选择等待批准时必须指定审批人角色',
      });
    }
  })
  .transform((val) => ({
    ...val,
    // Auto mode clears this rule's own approver so no stale approver lingers.
    approverRole: val.afterMeeting === 'auto' ? null : val.approverRole,
  }));
export type GovernancePolicyPreviewInput = z.infer<typeof governancePolicyPreviewInputSchema>;

export const governancePolicyActivateInputSchema = z.object({
  previewId: z.string().uuid('previewId 必须是有效 UUID'),
  expectedRevision: z.number().int().min(0),
  ackIds: z.array(z.string().trim().min(1).max(120)).default([]),
  requestId: z.string().trim().min(6, 'requestId 长度至少 6 位').max(128),
});
export type GovernancePolicyActivateInput = z.infer<typeof governancePolicyActivateInputSchema>;

export const governancePolicyDisableInputSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});
export type GovernancePolicyDisableInput = z.infer<typeof governancePolicyDisableInputSchema>;

export const governanceLaunchItemUpsertSchema = z.object({
  campaignId: z.string().uuid('campaignId 必须是有效 UUID'),
  launchClass: z.enum(LAUNCH_CLASSES),
  title: z.string().trim().min(1).max(200).optional(),
  materialsStatus: z
    .object({
      price: z.boolean().optional(),
      inventory: z.boolean().optional(),
      risk: z.boolean().optional(),
    })
    .default({}),
  meetingSummary: z.string().trim().max(4000).nullable().optional(),
  evidenceSnapshot: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(120),
        value: z.string().trim().max(400),
        source: z.string().trim().max(200).optional(),
      }),
    )
    .max(30)
    .default([]),
});
export type GovernanceLaunchItemUpsertInput = z.infer<typeof governanceLaunchItemUpsertSchema>;

export const governanceDecisionResolveSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  expectedRevision: z.number().int().min(1),
  requestId: z.string().trim().min(6, 'requestId 长度至少 6 位').max(128),
  note: z.string().trim().max(500).optional(),
});
export type GovernanceDecisionResolveInput = z.infer<typeof governanceDecisionResolveSchema>;

export interface GovernancePolicyRuleView {
  id: string;
  enterpriseId: string;
  ruleCode: string;
  revision: number;
  status: PolicyRuleStatus;
  title: string;
  sourceText: string;
  template: PolicyTemplate;
  scope: PolicyScope;
  triggerEvent: PolicyTrigger;
  action: PolicyAction;
  materials: PolicyMaterial[];
  afterMeeting: PolicyAfterMeeting;
  approverRole: PolicyApproverRole | null;
  dependsOnRuleCodes: string[];
  applyTo: PolicyApplyTo;
  effectiveFrom: string;
  createdByUserId: string;
  disabledByUserId: string | null;
  disabledAt: string | null;
  createdAt: string;
}

export interface GovernancePolicyDraftResult {
  draft: GovernancePolicyDraft;
  unresolvedFields: string[];
  unrecognizedNotes: string[];
}

export interface GovernancePolicyConflict {
  id: string;
  code:
    | 'DEPENDENCY_CYCLE'
    | 'APPROVER_UNAVAILABLE'
    | 'EXISTING_STRICTER_RULE'
    | 'EMERGENCY_STOP_ACTIVE';
  severity: 'hard' | 'advisory';
  title: string;
  message: string;
  relatedRuleCodes: string[];
  ackId?: string;
}

export interface MatchedRuleRef {
  ruleId: string;
  ruleCode: string;
  revision: number;
  title: string;
  afterMeeting: PolicyAfterMeeting;
  approverRole: PolicyApproverRole | null;
}

export interface PolicyEvaluationResult {
  outcome: PolicyEvalOutcome;
  reasonCode:
    | 'ALLOWED'
    | 'NO_MATCHING_RULE'
    | 'NON_LAUNCH_SKIPPED'
    | 'UNCLASSIFIED_LAUNCH'
    | 'STOP_ACTIVE'
    | 'DEPENDENCY_CYCLE'
    | 'APPROVER_UNAVAILABLE'
    | 'MISSING_MATERIALS'
    | 'MISSING_MEETING_SUMMARY'
    | 'WAIT_APPROVAL'
    | 'REJECTED';
  message: string;
  matchedRules: MatchedRuleRef[];
  requiredMaterials: PolicyMaterial[];
  missingMaterials: PolicyMaterial[];
  missingMeetingSummary: boolean;
  requiredApprovalKeys: Array<{
    requirementKey: string;
    approverRole: PolicyApproverRole;
    ruleCodes: string[];
  }>;
  missingApprovalKeys: Array<{
    requirementKey: string;
    approverRole: PolicyApproverRole;
    ruleCodes: string[];
  }>;
  cyclePaths: string[][];
}

export interface GovernancePolicyScenarioResult {
  launchClass: 'normal_new' | 'brand_launch';
  label: string;
  evaluation: PolicyEvaluationResult;
}

export interface GovernancePolicyPreviewView {
  previewId: string;
  baseSetRevision: number;
  draft: GovernancePolicyDraft;
  scenarios: GovernancePolicyScenarioResult[];
  conflicts: GovernancePolicyConflict[];
  requiredAckIds: string[];
  hasHardConflict: boolean;
  coverageNote: string;
  expiresAt: string;
}

export interface GovernanceLaunchItemView {
  id: string;
  enterpriseId: string;
  projectCode: string;
  campaignId: string | null;
  launchClass: LaunchClass;
  title: string;
  planRevision: number;
  materialsStatus: {
    price?: boolean;
    inventory?: boolean;
    risk?: boolean;
  };
  meetingSummary: string | null;
  evidenceSnapshot: Array<{ label: string; value: string; source?: string }>;
  createdAt: string;
  updatedAt: string;
}

export interface GovernanceDecisionView {
  id: string;
  enterpriseId: string;
  targetType: GovernanceDecisionTargetType;
  targetId: string;
  targetRevision: number;
  action: string;
  requirementKey: string;
  subject: string;
  question: string;
  reason: string;
  proposal: string;
  waitingImpact: string;
  deadlineAt: string | null;
  matchedRuleRefs: MatchedRuleRef[];
  requiredApproverRole: PolicyApproverRole;
  status: GovernanceDecisionStatus;
  decidedByUserId: string | null;
  decidedByName?: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

// =========================================================
// REQ-075: Post-hoc Interventions, External Receipts & Resource Conflicts
// =========================================================

export const INTERVENTION_INTENTS = [
  'inquiry',
  'suggestion',
  'adjust',
  'pause',
  'resume',
  'terminate',
] as const;
export type InterventionIntent = (typeof INTERVENTION_INTENTS)[number];

export const INTERVENTION_STATUSES = [
  'recorded',
  'awaiting_receipts',
  'completed',
  'cancelled',
] as const;
export type InterventionStatus = (typeof INTERVENTION_STATUSES)[number];

export const EXTERNAL_RECEIPT_STATUSES = [
  'pending_check',
  'confirmed_stopped',
  'external_unknown',
  'manual_verified',
] as const;
export type ExternalReceiptStatus = (typeof EXTERNAL_RECEIPT_STATUSES)[number];

export const RESOURCE_CONFLICT_TYPES = ['budget_oversubscribed', 'channel_overlap'] as const;
export type ResourceConflictType = (typeof RESOURCE_CONFLICT_TYPES)[number];

export const RESOURCE_CONFLICT_SEVERITIES = ['blocking', 'advisory'] as const;
export type ResourceConflictSeverity = (typeof RESOURCE_CONFLICT_SEVERITIES)[number];

export const createGoalInterventionSchema = z.object({
  intent: z.enum(INTERVENTION_INTENTS),
  message: z.string().trim().min(2, '请填写具体说明或问题（至少 2 个字）').max(1000, '内容上限 1000 字'),
  forceAckUnknownReceipts: z.boolean().optional().default(false),
});
export type CreateGoalInterventionInput = z.infer<typeof createGoalInterventionSchema>;

export const verifyExternalReceiptSchema = z.object({
  status: z.enum(['confirmed_stopped', 'manual_verified', 'external_unknown']),
  note: z.string().trim().max(500).optional(),
});
export type VerifyExternalReceiptInput = z.infer<typeof verifyExternalReceiptSchema>;

export const resolveResourceConflictSchema = z.object({
  note: z.string().trim().max(500).optional(),
});
export type ResolveResourceConflictInput = z.infer<typeof resolveResourceConflictSchema>;

export interface GoalInterventionImpactView {
  goalId: string;
  goalTitle: string;
  status: string;
  controlRevision: number;
  spentRmb: number;
  budgetCapRmb: number;
  runningNodeCount: number;
  pendingNodeCount: number;
  watchingNodeCount: number;
  activeCycleCount: number;
  publishedActions: Array<{
    id: string;
    channel: string;
    adapterMode: string;
    status: string;
    publishedUrl: string | null;
    externalPostId: string | null;
  }>;
  unverifiedReceiptCount: number;
}

export interface ExternalReceiptView {
  id: string;
  enterpriseId: string;
  interventionId: string;
  goalId: string;
  channelActionId: string | null;
  channel: string;
  externalRef: string;
  receiptStatus: ExternalReceiptStatus;
  note: string | null;
  verifiedByUserId: string | null;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GoalInterventionView {
  id: string;
  enterpriseId: string;
  goalId: string;
  intent: InterventionIntent;
  message: string;
  responseSummary: string;
  impactSnapshot: Record<string, unknown>;
  status: InterventionStatus;
  controlRevisionAtAction: number;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  receipts: ExternalReceiptView[];
}

export interface ResourceConflictView {
  id: string;
  enterpriseId: string;
  conflictKey: string;
  conflictType: ResourceConflictType;
  severity: ResourceConflictSeverity;
  resourceLabel: string;
  availableAmount: number | null;
  requestedAmount: number | null;
  shortfallAmount: number | null;
  affectedGoalIds: string[];
  summary: string;
  status: 'open' | 'resolved';
  resolutionNote: string | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  lastCheckedAt: string;
  createdAt: string;
  updatedAt: string;
}
