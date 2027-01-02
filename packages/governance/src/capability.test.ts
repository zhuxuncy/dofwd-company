import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OFFICIAL_SKILLS,
  STANDARD_CAPABILITY_PACKS,
  STANDARD_CAPABILITY_PACK_MAP,
  capabilityPolicyChangeSchema,
  inferCapabilityIdForChannel,
  resolveEffectiveCapabilityPolicy,
  type CapabilityPolicyRule,
} from '@dofwd-company/contracts';
import { computeCampaignCopySha256 } from './capability-service.js';

test('REQ-072: standard A04 capability packs only reference valid role_a04 official skills', () => {
  const a04OfficialKeys = new Set(
    OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a04').map((s) => s.skillKey),
  );
  assert.equal(STANDARD_CAPABILITY_PACKS.length, 2);

  for (const pack of STANDARD_CAPABILITY_PACKS) {
    assert.deepEqual([...pack.roleKeys], ['role_a04']);
    assert.ok(pack.requiredSkillKeys.length >= 1);
    for (const key of [...pack.requiredSkillKeys, ...pack.optionalSkillKeys]) {
      assert.ok(a04OfficialKeys.has(key), `pack ${pack.capabilityId} references invalid skill ${key}`);
    }
  }

  assert.equal(inferCapabilityIdForChannel('小红书'), 'content.xhs');
  assert.equal(inferCapabilityIdForChannel('xiaohongshu'), 'content.xhs');
  assert.equal(inferCapabilityIdForChannel('公众号'), 'content.wechat_oa');
  assert.equal(inferCapabilityIdForChannel('wechat_oa'), 'content.wechat_oa');
  assert.equal(inferCapabilityIdForChannel('douyin'), null);
});

test('REQ-072: policy change schema rejects governance/budget/approval fields strictly', () => {
  const ok = capabilityPolicyChangeSchema.safeParse({
    confirmCopyBeforeVisual: true,
    candidateTitleCount: 5,
    draftDisplayOrder: 'body_first',
  });
  assert.equal(ok.success, true);

  const badBudget = capabilityPolicyChangeSchema.safeParse({
    budgetCapRmb: 9999,
  });
  assert.equal(badBudget.success, false);

  const badApproval = capabilityPolicyChangeSchema.safeParse({
    confirmCopyBeforeVisual: false,
    skipIndependentReview: true,
  });
  assert.equal(badApproval.success, false);

  const badRange = capabilityPolicyChangeSchema.safeParse({
    candidateTitleCount: 9,
  });
  assert.equal(badRange.success, false);
});

test('REQ-072: policy merge uses conservative OR for confirmations, specificity for values, and autonomous bypass', () => {
  const xhsPack = STANDARD_CAPABILITY_PACK_MAP['content.xhs'];
  const rules: CapabilityPolicyRule[] = [
    {
      ruleId: 'r-channel',
      when: { channel: 'xiaohongshu' },
      change: { confirmCopyBeforeVisual: true, candidateTitleCount: 4, draftDisplayOrder: 'body_first' },
      rationale: '渠道要求先确认并给 4 个标题',
      source: 'user_confirmed',
      addedAtRevision: 1,
      createdAt: '2026-12-30T00:00:00Z',
    },
    {
      ruleId: 'r-project',
      when: { projectCode: 'PRJ-A', channel: 'xiaohongshu' },
      change: { confirmCopyBeforeVisual: false, candidateTitleCount: 5 },
      rationale: '项目试图关闭确认并改 5 个标题',
      source: 'user_confirmed',
      addedAtRevision: 2,
      createdAt: '2026-12-30T00:05:00Z',
    },
  ];

  // Interactive mode: confirmation OR keeps true with conflict note; title count takes narrower project=5.
  const interactive = resolveEffectiveCapabilityPolicy({
    pack: xhsPack,
    mode: 'confirm_each',
    activeRules: rules,
    context: { projectCode: 'PRJ-A', channel: '小红书', needsNewVisual: true, executionMode: 'interactive' },
  });
  assert.equal(interactive.effectivePolicy.confirmCopyBeforeVisual, true);
  assert.equal(interactive.effectivePolicy.candidateTitleCount, 5);
  assert.equal(interactive.effectivePolicy.draftDisplayOrder, 'body_first');
  assert.equal(interactive.conflicts.length, 1);
  assert.equal(interactive.interactiveGateBypassed, false);

  // standard_only mode ignores all enterprise rules.
  const stdOnly = resolveEffectiveCapabilityPolicy({
    pack: xhsPack,
    mode: 'standard_only',
    activeRules: rules,
    context: { projectCode: 'PRJ-A', channel: '小红书', needsNewVisual: true, executionMode: 'interactive' },
  });
  assert.equal(stdOnly.effectivePolicy.candidateTitleCount, 3);
  assert.equal(stdOnly.effectivePolicy.draftDisplayOrder, 'title_first');
  assert.equal(stdOnly.matchedRuleIds.length, 0);

  // autonomous mode bypasses interactive wait gates while preserving non-blocking preferences.
  const auto = resolveEffectiveCapabilityPolicy({
    pack: xhsPack,
    mode: 'confirm_each',
    activeRules: rules,
    context: { projectCode: 'PRJ-A', channel: '小红书', needsNewVisual: true, executionMode: 'autonomous' },
  });
  assert.equal(auto.effectivePolicy.confirmCopyBeforeVisual, false);
  assert.equal(auto.effectivePolicy.confirmStoryboardBeforeVisual, false);
  assert.equal(auto.effectivePolicy.candidateTitleCount, 5);
  assert.equal(auto.interactiveGateBypassed, true);

  // Copy hash changes when either headline or body changes.
  const h1 = computeCampaignCopySha256('标题 A', '正文内容 1');
  const h2 = computeCampaignCopySha256('标题 A', '正文内容 2');
  const h3 = computeCampaignCopySha256('标题 B', '正文内容 1');
  assert.notEqual(h1, h2);
  assert.notEqual(h1, h3);
  assert.equal(h1, computeCampaignCopySha256('  标题 A ', '正文内容 1  '));
});
