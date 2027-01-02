import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluatePolicies,
  parseNaturalLanguagePolicyDraft,
  type EvaluablePolicyRule,
} from './policy-rules.js';

const BASE_TIME = new Date('2026-12-31T08:00:00Z');

function makeRule(overrides: Partial<EvaluablePolicyRule>): EvaluablePolicyRule {
  return {
    id: overrides.id ?? 'r-1',
    ruleCode: overrides.ruleCode ?? 'G1',
    revision: overrides.revision ?? 1,
    title: overrides.title ?? '上市会规则',
    scope: overrides.scope ?? 'all_new',
    action: overrides.action ?? 'campaign_publish',
    materials: overrides.materials ?? ['price', 'inventory', 'risk'],
    afterMeeting: overrides.afterMeeting ?? 'wait',
    approverRole: overrides.approverRole === undefined ? 'owner' : overrides.approverRole,
    dependsOnRuleCodes: overrides.dependsOnRuleCodes ?? [],
    applyTo: overrides.applyTo ?? 'future',
    effectiveFrom: overrides.effectiveFrom ?? BASE_TIME,
  };
}

test('parseNaturalLanguagePolicyDraft leaves wait decision empty when only meeting is requested', () => {
  const res = parseNaturalLanguagePolicyDraft({
    text: '以后新品上市前开一次上市会，我要看定价、库存和风险。',
  });
  assert.equal(res.draft.scope, 'all_new');
  assert.deepEqual(res.draft.materials, ['price', 'inventory', 'risk']);
  assert.equal(res.draft.afterMeeting, null);
  assert.equal(res.draft.approverRole, null);
  assert.ok(res.unresolvedFields.includes('afterMeeting'));
});

test('parseNaturalLanguagePolicyDraft recognizes explicit wait-for-approval wording', () => {
  const res = parseNaturalLanguagePolicyDraft({
    text: '以后品牌首发上市前开一次会，等我批准后再正式发布。',
  });
  assert.equal(res.draft.scope, 'brand_launch');
  assert.equal(res.draft.afterMeeting, 'wait');
  assert.equal(res.draft.approverRole, 'owner');
  assert.equal(res.unresolvedFields.length, 0);
});

test('C1: normal_new with auto rule waits for missing materials and meeting summary', () => {
  const rule = makeRule({ ruleCode: 'G1', scope: 'normal_new', afterMeeting: 'auto', approverRole: null });
  const missingMat = evaluatePolicies(
    {
      enterpriseId: 'ent-1',
      action: 'campaign_publish',
      launchClass: 'normal_new',
      itemCreatedAt: BASE_TIME,
      activeStopReason: null,
      availableApproverRoles: ['owner'],
    },
    [rule],
    {
      providedMaterials: ['price'],
      hasMeetingSummary: true,
      approvedKeys: [],
      rejectedKeys: [],
    },
  );
  assert.equal(missingMat.outcome, 'WAIT_MATERIAL');
  assert.deepEqual(missingMat.missingMaterials, ['inventory', 'risk']);

  const missingSummary = evaluatePolicies(
    {
      enterpriseId: 'ent-1',
      action: 'campaign_publish',
      launchClass: 'normal_new',
      itemCreatedAt: BASE_TIME,
      activeStopReason: null,
      availableApproverRoles: ['owner'],
    },
    [rule],
    {
      providedMaterials: ['price', 'inventory', 'risk'],
      hasMeetingSummary: false,
      approvedKeys: [],
      rejectedKeys: [],
    },
  );
  assert.equal(missingSummary.outcome, 'WAIT_MATERIAL');
  assert.equal(missingSummary.reasonCode, 'MISSING_MEETING_SUMMARY');

  const allowed = evaluatePolicies(
    {
      enterpriseId: 'ent-1',
      action: 'campaign_publish',
      launchClass: 'normal_new',
      itemCreatedAt: BASE_TIME,
      activeStopReason: null,
      availableApproverRoles: ['owner'],
    },
    [rule],
    {
      providedMaterials: ['price', 'inventory', 'risk'],
      hasMeetingSummary: true,
      approvedKeys: [],
      rejectedKeys: [],
    },
  );
  assert.equal(allowed.outcome, 'ALLOW');
});

test('C2: new all_new auto rule does NOT cancel existing brand_launch wait rule', () => {
  const brandRule = makeRule({ id: 'r12', ruleCode: 'R12', scope: 'brand_launch', afterMeeting: 'wait', approverRole: 'owner' });
  const autoRule = makeRule({ id: 'r13', ruleCode: 'G1', scope: 'all_new', afterMeeting: 'auto', approverRole: null });

  const brandEval = evaluatePolicies(
    {
      enterpriseId: 'ent-1',
      action: 'campaign_publish',
      launchClass: 'brand_launch',
      itemCreatedAt: BASE_TIME,
      activeStopReason: null,
      availableApproverRoles: ['owner'],
    },
    [brandRule, autoRule],
    {
      providedMaterials: ['price', 'inventory', 'risk'],
      hasMeetingSummary: true,
      approvedKeys: [],
      rejectedKeys: [],
    },
  );
  assert.equal(brandEval.outcome, 'WAIT_APPROVAL');
  assert.equal(brandEval.missingApprovalKeys[0]?.ruleCodes[0], 'R12');

  const normalEval = evaluatePolicies(
    {
      enterpriseId: 'ent-1',
      action: 'campaign_publish',
      launchClass: 'normal_new',
      itemCreatedAt: BASE_TIME,
      activeStopReason: null,
      availableApproverRoles: ['owner'],
    },
    [brandRule, autoRule],
    {
      providedMaterials: ['price', 'inventory', 'risk'],
      hasMeetingSummary: true,
      approvedKeys: [],
      rejectedKeys: [],
    },
  );
  assert.equal(normalEval.outcome, 'ALLOW');
});

test('C3: dependency cycle blocks execution', () => {
  const a = makeRule({ id: 'a', ruleCode: 'A', dependsOnRuleCodes: ['B'] });
  const b = makeRule({ id: 'b', ruleCode: 'B', dependsOnRuleCodes: ['A'] });
  const res = evaluatePolicies(
    {
      enterpriseId: 'ent-1',
      action: 'campaign_publish',
      launchClass: 'brand_launch',
      itemCreatedAt: BASE_TIME,
      activeStopReason: null,
      availableApproverRoles: ['owner'],
    },
    [a, b],
    {
      providedMaterials: ['price', 'inventory', 'risk'],
      hasMeetingSummary: true,
      approvedKeys: ['campaign_publish:owner'],
      rejectedKeys: [],
    },
  );
  assert.equal(res.outcome, 'BLOCKED');
  assert.equal(res.reasonCode, 'DEPENDENCY_CYCLE');
  assert.ok(res.cyclePaths.length >= 1);
});

test('C4: missing approver role blocks execution', () => {
  const rule = makeRule({ ruleCode: 'G1', afterMeeting: 'wait', approverRole: 'owner' });
  const res = evaluatePolicies(
    {
      enterpriseId: 'ent-1',
      action: 'campaign_publish',
      launchClass: 'brand_launch',
      itemCreatedAt: BASE_TIME,
      activeStopReason: null,
      availableApproverRoles: ['admin'], // owner missing
    },
    [rule],
    {
      providedMaterials: ['price', 'inventory', 'risk'],
      hasMeetingSummary: true,
      approvedKeys: [],
      rejectedKeys: [],
    },
  );
  assert.equal(res.outcome, 'BLOCKED');
  assert.equal(res.reasonCode, 'APPROVER_UNAVAILABLE');
});

test('C5: active emergency stop denies execution even when approved', () => {
  const rule = makeRule({ ruleCode: 'G1', afterMeeting: 'wait', approverRole: 'owner' });
  const res = evaluatePolicies(
    {
      enterpriseId: 'ent-1',
      action: 'campaign_publish',
      launchClass: 'brand_launch',
      itemCreatedAt: BASE_TIME,
      activeStopReason: '库存异常紧急停派',
      availableApproverRoles: ['owner'],
    },
    [rule],
    {
      providedMaterials: ['price', 'inventory', 'risk'],
      hasMeetingSummary: true,
      approvedKeys: ['campaign_publish:owner'],
      rejectedKeys: [],
    },
  );
  assert.equal(res.outcome, 'DENY');
  assert.equal(res.reasonCode, 'STOP_ACTIVE');
});

test('unclassified launch item is blocked when future launch rule exists', () => {
  const rule = makeRule({ ruleCode: 'G1', scope: 'all_new', afterMeeting: 'wait', approverRole: 'owner' });
  const res = evaluatePolicies(
    {
      enterpriseId: 'ent-1',
      action: 'campaign_publish',
      launchClass: 'unclassified',
      itemCreatedAt: BASE_TIME,
      activeStopReason: null,
      availableApproverRoles: ['owner'],
    },
    [rule],
    {
      providedMaterials: [],
      hasMeetingSummary: false,
      approvedKeys: [],
      rejectedKeys: [],
    },
  );
  assert.equal(res.outcome, 'BLOCKED');
  assert.equal(res.reasonCode, 'UNCLASSIFIED_LAUNCH');
});
