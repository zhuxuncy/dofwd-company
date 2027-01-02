import {
  LAUNCH_CLASS_LABELS,
  POLICY_MATERIAL_LABELS,
  type GovernancePolicyDraft,
  type GovernancePolicyDraftResult,
  type LaunchClass,
  type MatchedRuleRef,
  type PolicyAction,
  type PolicyAfterMeeting,
  type PolicyApplyTo,
  type PolicyApproverRole,
  type PolicyEvaluationResult,
  type PolicyMaterial,
  type PolicyScope,
} from '@dofwd-company/contracts';

/**
 * Pure REQ-074 Governance Policy Rules Engine.
 * Shared by preview, activation re-check, and runtime publish enforcement so
 * the exact same rule semantics apply everywhere without drift.
 */

export interface EvaluablePolicyRule {
  id: string;
  ruleCode: string;
  revision: number;
  title: string;
  scope: PolicyScope;
  action: PolicyAction;
  materials: PolicyMaterial[];
  afterMeeting: PolicyAfterMeeting;
  approverRole: PolicyApproverRole | null;
  dependsOnRuleCodes: string[];
  applyTo: PolicyApplyTo;
  effectiveFrom: Date;
}

export interface PolicyEvaluationContext {
  enterpriseId: string;
  action: PolicyAction;
  launchClass: LaunchClass;
  itemCreatedAt: Date;
  activeStopReason: string | null;
  availableApproverRoles: readonly PolicyApproverRole[];
}

export interface PolicyEvaluationFacts {
  providedMaterials: readonly PolicyMaterial[];
  hasMeetingSummary: boolean;
  approvedKeys: readonly string[];
  rejectedKeys: readonly string[];
}

const WAIT_APPROVAL_RE =
  /(等我批准|等我同意|由我批准|我批准后|审批后|批准再发|同意再发|同意后再|批准后再|必须审批|需要我确认|等我拍板)/;
const NO_WAIT_RE = /(不用等我|无需审批|不新增审批|直接自动发|自动推进)/;
const BRAND_SCOPE_RE = /(品牌首发|旗舰首发|重点首发|S级首发)/i;
const NORMAL_SCOPE_RE = /(常规新品|普通新品|日常新品)/;

export function parseNaturalLanguagePolicyDraft(input: {
  text: string;
  template?: 'launch_review';
}): GovernancePolicyDraftResult {
  const raw = input.text.trim();
  const unrecognizedNotes: string[] = [];

  let scope: PolicyScope = 'all_new';
  if (BRAND_SCOPE_RE.test(raw) && !NORMAL_SCOPE_RE.test(raw)) {
    scope = 'brand_launch';
  } else if (NORMAL_SCOPE_RE.test(raw) && !BRAND_SCOPE_RE.test(raw)) {
    scope = 'normal_new';
  }

  const materials: PolicyMaterial[] = [];
  if (/(定价|价格|售价)/.test(raw)) materials.push('price');
  if (/(库存|现货|备货|供货)/.test(raw)) materials.push('inventory');
  if (/(风险|合规|隐患)/.test(raw)) materials.push('risk');
  const resolvedMaterials: PolicyMaterial[] =
    materials.length > 0 ? materials : ['price', 'inventory', 'risk'];

  // Critical governance rule (Jeff §03 & §19):
  // Never infer decision authority from the word "开会" alone.
  // If wait/auto is ambiguous or unspecified, leave both afterMeeting & approverRole null.
  let afterMeeting: PolicyAfterMeeting | null = null;
  let approverRole: PolicyApproverRole | null = null;
  const hasWait = WAIT_APPROVAL_RE.test(raw);
  const hasNoWait = NO_WAIT_RE.test(raw);
  if (hasWait && hasNoWait) {
    unrecognizedNotes.push('原话同时包含“等待批准”与“无需审批”，已留空供您手动明确。');
  } else if (hasWait) {
    afterMeeting = 'wait';
    approverRole = 'owner';
  } else if (hasNoWait) {
    afterMeeting = 'auto';
    approverRole = null;
  }

  if (/(线下|门店|经销商)/.test(raw)) {
    unrecognizedNotes.push('当前仅能自动拦截平台已接入的发布动作，线下渠道只能人工核验。');
  }

  const unresolvedFields: string[] = [];
  if (afterMeeting === null) unresolvedFields.push('afterMeeting');
  if (afterMeeting === 'wait' && approverRole === null) unresolvedFields.push('approverRole');

  const draft: GovernancePolicyDraft = {
    title: scope === 'brand_launch' ? '品牌首发上市会' : scope === 'normal_new' ? '常规新品上市会' : '新品上市会',
    sourceText: raw,
    template: input.template ?? 'launch_review',
    scope,
    trigger: 'launch_preparation',
    action: 'campaign_publish',
    materials: resolvedMaterials,
    afterMeeting,
    approverRole,
    dependsOnRuleCodes: [],
    applyTo: 'future',
  };

  return { draft, unresolvedFields, unrecognizedNotes };
}

export function detectPolicyDependencyCycles(
  rules: readonly Pick<EvaluablePolicyRule, 'ruleCode' | 'dependsOnRuleCodes'>[],
): string[][] {
  const adj = new Map<string, string[]>();
  for (const r of rules) {
    adj.set(r.ruleCode, [...new Set(r.dependsOnRuleCodes)]);
  }

  const visited = new Set<string>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenKeys = new Set<string>();

  function dfs(node: string) {
    visited.add(node);
    onStack.add(node);
    stack.push(node);

    const neighbors = adj.get(node) ?? [];
    for (const next of neighbors) {
      if (!adj.has(next)) continue;
      if (!visited.has(next)) {
        dfs(next);
      } else if (onStack.has(next)) {
        const idx = stack.indexOf(next);
        const cyclePath = [...stack.slice(idx), next];
        const canonical = [...cyclePath.slice(0, -1)].sort().join('->');
        if (!seenKeys.has(canonical)) {
          seenKeys.add(canonical);
          cycles.push(cyclePath);
        }
      }
    }

    stack.pop();
    onStack.delete(node);
  }

  for (const r of rules) {
    if (!visited.has(r.ruleCode)) {
      dfs(r.ruleCode);
    }
  }
  return cycles;
}

function ruleMatchesScope(ruleScope: PolicyScope, launchClass: LaunchClass): boolean {
  if (ruleScope === 'all_new') {
    return launchClass === 'normal_new' || launchClass === 'brand_launch';
  }
  return ruleScope === launchClass;
}

function toMatchedRef(rule: EvaluablePolicyRule): MatchedRuleRef {
  return {
    ruleId: rule.id,
    ruleCode: rule.ruleCode,
    revision: rule.revision,
    title: rule.title,
    afterMeeting: rule.afterMeeting,
    approverRole: rule.approverRole,
  };
}

export function buildApprovalRequirementKey(
  action: PolicyAction,
  approverRole: PolicyApproverRole,
): string {
  return `${action}:${approverRole}`;
}

export function evaluatePolicies(
  context: PolicyEvaluationContext,
  rules: readonly EvaluablePolicyRule[],
  facts: PolicyEvaluationFacts,
): PolicyEvaluationResult {
  const emptyResult = (
    outcome: PolicyEvaluationResult['outcome'],
    reasonCode: PolicyEvaluationResult['reasonCode'],
    message: string,
    extras?: Partial<PolicyEvaluationResult>,
  ): PolicyEvaluationResult => ({
    outcome,
    reasonCode,
    message,
    matchedRules: [],
    requiredMaterials: [],
    missingMaterials: [],
    missingMeetingSummary: false,
    requiredApprovalKeys: [],
    missingApprovalKeys: [],
    cyclePaths: [],
    ...extras,
  });

  // 1. Emergency stop always takes absolute priority (Jeff §15 C5).
  if (context.activeStopReason) {
    return emptyResult(
      'DENY',
      'STOP_ACTIVE',
      `当前处于紧急停派/暂停状态：${context.activeStopReason}，已批准也不能解除停派。`,
    );
  }

  // Filter rules by action & effectiveFrom (applyTo='future' applies only to items created at/after effectiveFrom).
  const applicableByTime = rules.filter(
    (r) =>
      r.action === context.action &&
      (r.applyTo !== 'future' || context.itemCreatedAt.getTime() >= r.effectiveFrom.getTime()),
  );

  // 2. Non-launch activities skip new-product launch rules.
  if (context.launchClass === 'non_launch') {
    return emptyResult('ALLOW', 'NON_LAUNCH_SKIPPED', '非上市活动，跳过新品上市治理规则。');
  }

  // If unclassified and any future launch rule exists, block until classified rather than defaulting to normal_new.
  if (context.launchClass === 'unclassified') {
    if (applicableByTime.length === 0) {
      return emptyResult('ALLOW', 'NO_MATCHING_RULE', '当前企业暂无生效治理规则。');
    }
    return emptyResult(
      'BLOCKED',
      'UNCLASSIFIED_LAUNCH',
      '企业已启用新品上市规则，请先明确该活动的上市分类（常规新品 / 品牌首发 / 非上市活动）。',
      { matchedRules: applicableByTime.map(toMatchedRef) },
    );
  }

  const matched = applicableByTime.filter((r) => ruleMatchesScope(r.scope, context.launchClass));
  if (matched.length === 0) {
    return emptyResult(
      'ALLOW',
      'NO_MATCHING_RULE',
      `当前「${LAUNCH_CLASS_LABELS[context.launchClass]}」未命中生效治理规则。`,
    );
  }

  const matchedRefs = matched.map(toMatchedRef);

  // 3. Hard conflict: dependency cycles (Jeff §15 C3).
  const cyclePaths = detectPolicyDependencyCycles(applicableByTime);
  if (cyclePaths.length > 0) {
    const cycleDesc = cyclePaths.map((p) => p.join(' → ')).join('；');
    return emptyResult(
      'BLOCKED',
      'DEPENDENCY_CYCLE',
      `治理规则存在审批依赖环（${cycleDesc}），已阻止放行并转交治理负责人。`,
      { matchedRules: matchedRefs, cyclePaths },
    );
  }

  // 4. Union required materials across all matched rules.
  const requiredMatSet = new Set<PolicyMaterial>();
  for (const rule of matched) {
    for (const m of rule.materials) requiredMatSet.add(m);
  }
  const requiredMaterials = [...requiredMatSet];
  const providedSet = new Set(facts.providedMaterials);
  const missingMaterials = requiredMaterials.filter((m) => !providedSet.has(m));
  const missingMeetingSummary = !facts.hasMeetingSummary;

  // 5. Merge independent approval requirements (an 'auto' rule never cancels a 'wait' rule — Jeff §15 C2).
  const approvalMap = new Map<
    string,
    { requirementKey: string; approverRole: PolicyApproverRole; ruleCodes: string[] }
  >();
  for (const rule of matched) {
    if (rule.afterMeeting !== 'wait') continue;
    const role: PolicyApproverRole = rule.approverRole ?? 'owner';
    const key = buildApprovalRequirementKey(context.action, role);
    const existing = approvalMap.get(key);
    if (existing) {
      if (!existing.ruleCodes.includes(rule.ruleCode)) existing.ruleCodes.push(rule.ruleCode);
    } else {
      approvalMap.set(key, {
        requirementKey: key,
        approverRole: role,
        ruleCodes: [rule.ruleCode],
      });
    }
  }
  const requiredApprovalKeys = [...approvalMap.values()];

  // 6. Hard conflict: required approver role unavailable (Jeff §15 C4).
  const availableSet = new Set(context.availableApproverRoles);
  const unavailable = requiredApprovalKeys.filter((req) => !availableSet.has(req.approverRole));
  if (unavailable.length > 0) {
    return emptyResult(
      'BLOCKED',
      'APPROVER_UNAVAILABLE',
      `所需审批角色（${unavailable.map((u) => u.approverRole).join('、')}）当前无有效有权成员，已阻止放行。`,
      {
        matchedRules: matchedRefs,
        requiredMaterials,
        missingMaterials,
        missingMeetingSummary,
        requiredApprovalKeys,
      },
    );
  }

  // 7. Materials & meeting summary check (Jeff §15 C1).
  if (missingMaterials.length > 0) {
    return emptyResult(
      'WAIT_MATERIAL',
      'MISSING_MATERIALS',
      `缺少会前必需材料：${missingMaterials.map((m) => POLICY_MATERIAL_LABELS[m]).join('、')}。`,
      {
        matchedRules: matchedRefs,
        requiredMaterials,
        missingMaterials,
        missingMeetingSummary,
        requiredApprovalKeys,
      },
    );
  }
  if (missingMeetingSummary) {
    return emptyResult(
      'WAIT_MATERIAL',
      'MISSING_MEETING_SUMMARY',
      '尚未提交上市会议纪要，补齐后才可进入审批或发布。',
      {
        matchedRules: matchedRefs,
        requiredMaterials,
        missingMaterials: [],
        missingMeetingSummary: true,
        requiredApprovalKeys,
      },
    );
  }

  // 8. Check explicit rejections & missing approvals.
  const rejectedSet = new Set(facts.rejectedKeys);
  const approvedSet = new Set(facts.approvedKeys);
  const rejectedHit = requiredApprovalKeys.filter((req) => rejectedSet.has(req.requirementKey));
  if (rejectedHit.length > 0) {
    return emptyResult(
      'WAIT_APPROVAL',
      'REJECTED',
      `当前版本已被否决（规则：${rejectedHit.flatMap((r) => r.ruleCodes).join('、')}），请修订方案后重新送审。`,
      {
        matchedRules: matchedRefs,
        requiredMaterials,
        missingMaterials: [],
        missingMeetingSummary: false,
        requiredApprovalKeys,
        missingApprovalKeys: rejectedHit,
      },
    );
  }

  const missingApprovalKeys = requiredApprovalKeys.filter(
    (req) => !approvedSet.has(req.requirementKey),
  );
  if (missingApprovalKeys.length > 0) {
    const ruleCodes = [...new Set(missingApprovalKeys.flatMap((m) => m.ruleCodes))].join('、');
    return emptyResult(
      'WAIT_APPROVAL',
      'WAIT_APPROVAL',
      `命中规则 ${ruleCodes}，等待有权审批人批准当前版本后才可正式发布。`,
      {
        matchedRules: matchedRefs,
        requiredMaterials,
        missingMaterials: [],
        missingMeetingSummary: false,
        requiredApprovalKeys,
        missingApprovalKeys,
      },
    );
  }

  return emptyResult(
    'ALLOW',
    'ALLOWED',
    `已满足全部治理规则检查（${matched.map((r) => r.ruleCode).join('、')}）。`,
    {
      matchedRules: matchedRefs,
      requiredMaterials,
      missingMaterials: [],
      missingMeetingSummary: false,
      requiredApprovalKeys,
      missingApprovalKeys: [],
    },
  );
}
