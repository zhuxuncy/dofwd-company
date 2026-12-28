import assert from 'node:assert/strict';
import test from 'node:test';
import { PLATFORM_KNOWLEDGE_DOCS, type KnowledgeDocRecord } from '@dofwd-company/contracts';
import {
  canTransitionMemoryStatus,
  isExperienceMemoryEligibleForContext,
} from './assembly-memory-service.js';
import { selectKnowledgeDocsForRole } from './knowledge-service.js';

test('selectKnowledgeDocsForRole excludes archived docs, matches roleKeys, and prioritizes enterprise docs', () => {
  const docs: KnowledgeDocRecord[] = [
    ...PLATFORM_KNOWLEDGE_DOCS,
    {
      id: 'ent-1',
      source: 'enterprise',
      enterpriseId: 'e1',
      title: '小红书内部爆款写法',
      category: 'channel_rule',
      summary: '内部复盘沉淀',
      content: '优先用统一会话空间做反差对比。',
      roleKeys: ['role_a04'],
      tags: ['小红书'],
      status: 'active',
      version: 1,
    },
    {
      id: 'ent-archived',
      source: 'enterprise',
      enterpriseId: 'e1',
      title: '已归档小红书旧规范',
      category: 'channel_rule',
      summary: '旧版',
      content: '不应再召回',
      roleKeys: ['role_a04'],
      tags: ['小红书'],
      status: 'archived',
      version: 1,
    },
    {
      id: 'ent-other-role',
      source: 'enterprise',
      enterpriseId: 'e1',
      title: '复盘专属口径',
      category: 'methodology',
      summary: '仅复盘',
      content: 'CNY/USD 分列',
      roleKeys: ['role_a03'],
      tags: [],
      status: 'active',
      version: 1,
    },
  ];

  const selected = selectKnowledgeDocsForRole(docs, 'role_a04', '小红书', 4);
  assert.equal(selected[0]?.id, 'ent-1');
  assert.ok(!selected.some((d) => d.id === 'ent-archived'));
  assert.ok(!selected.some((d) => d.id === 'ent-other-role'));
});

test('isExperienceMemoryEligibleForContext allows only active, unexpired, matching-role entries', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  assert.equal(isExperienceMemoryEligibleForContext({ status: 'active', roleKey: 'role_a04', expiresAt: null }, 'role_a04', now), true);
  assert.equal(isExperienceMemoryEligibleForContext({ status: 'active', roleKey: null, expiresAt: '2026-12-30T00:00:00Z' }, 'role_a04', now), true);
  assert.equal(isExperienceMemoryEligibleForContext({ status: 'candidate', roleKey: 'role_a04' }, 'role_a04', now), false);
  assert.equal(isExperienceMemoryEligibleForContext({ status: 'quarantined', roleKey: 'role_a04' }, 'role_a04', now), false);
  assert.equal(isExperienceMemoryEligibleForContext({ status: 'expired', roleKey: 'role_a04' }, 'role_a04', now), false);
  assert.equal(isExperienceMemoryEligibleForContext({ status: 'revoked', roleKey: 'role_a04' }, 'role_a04', now), false);
  assert.equal(isExperienceMemoryEligibleForContext({ status: 'active', roleKey: 'role_a03' }, 'role_a04', now), false);
  assert.equal(isExperienceMemoryEligibleForContext({ status: 'active', roleKey: 'role_a04', expiresAt: '2026-12-20T00:00:00Z' }, 'role_a04', now), false);
});

test('canTransitionMemoryStatus enforces L4 state machine boundaries', () => {
  assert.equal(canTransitionMemoryStatus('candidate', 'active'), true);
  assert.equal(canTransitionMemoryStatus('quarantined', 'active'), true);
  assert.equal(canTransitionMemoryStatus('expired', 'active'), true);
  assert.equal(canTransitionMemoryStatus('revoked', 'active'), false);
  assert.equal(canTransitionMemoryStatus('active', 'quarantined'), true);
  assert.equal(canTransitionMemoryStatus('candidate', 'quarantined'), false);
  assert.equal(canTransitionMemoryStatus('candidate', 'revoked'), true);
  assert.equal(canTransitionMemoryStatus('revoked', 'revoked'), false);
});

test('selectKnowledgeDocsForRole matches spaceless Chinese prompts against universal positioning docs', () => {
  const selected = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_a07',
    '帮我做竞品差异和受众认知阶段分析并核查卖点依据',
    5,
  );
  const ids = selected.map((d) => d.id);
  assert.ok(ids.includes('platform:positioning-buyer-journey'), `expected buyer journey doc, got ${ids}`);
  assert.ok(ids.includes('platform:positioning-evidence-compliance'), `expected compliance doc, got ${ids}`);
  assert.ok(ids.includes('platform:positioning-value-hierarchy'), `expected value hierarchy doc, got ${ids}`);
});

test('selectKnowledgeDocsForRole matches spaceless Chinese prompts against universal content docs', () => {
  const selected = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_a04',
    '写一条即刻短帖并检查广告合规违禁词与行动引导CTA',
    5,
  );
  const ids = selected.map((d) => d.id);
  assert.ok(ids.includes('platform:content-platform-tone-matrix'), `expected tone matrix doc, got ${ids}`);
  assert.ok(ids.includes('platform:content-compliance-redlines'), `expected compliance redlines doc, got ${ids}`);
  assert.ok(ids.includes('platform:content-cta-conversion-guide'), `expected CTA guide doc, got ${ids}`);
});

test('selectKnowledgeDocsForRole matches spaceless Chinese prompts against REQ-029 round 3-5 visual/growth/analytics docs', () => {
  assert.equal(PLATFORM_KNOWLEDGE_DOCS.length, 24);

  const visual = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_a04',
    '小红书封面比例和视频faststart注意什么',
    5,
  ).map((d) => d.id);
  assert.ok(visual.includes('platform:visual-platform-specs'), `expected visual specs doc, got ${visual}`);

  const growth = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_a05',
    '抖音和小红书怎么防限流加utm并设置止损线',
    5,
  ).map((d) => d.id);
  assert.ok(
    growth.includes('platform:growth-distribution-utm-rules'),
    `expected distribution utm doc, got ${growth}`,
  );
  assert.ok(
    growth.includes('platform:growth-stoploss-experiment-guide'),
    `expected stoploss experiment doc, got ${growth}`,
  );

  const analytics = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_a03',
    '做一期发布后第1天和第7天的同龄复盘周报',
    5,
  ).map((d) => d.id);
  assert.ok(
    analytics.includes('platform:analytics-cohort-review-guide'),
    `expected cohort review doc, got ${analytics}`,
  );
});

test('selectKnowledgeDocsForRole matches REQ-048 universal L3 docs for all 6 new roles and A03 ledger', () => {
  const gm = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_a01',
    '复查S07观察窗辛普森悖论并处理共享预算池平局保留',
    5,
  ).map((d) => d.id);
  assert.ok(gm.includes('platform:s07-autonomous-metric-and-simpson'), `got ${gm}`);
  assert.ok(gm.includes('platform:budget-arbitration-and-escalation'), `got ${gm}`);

  const research = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_a02',
    '行业竞品信源分级和反证证伪',
    5,
  ).map((d) => d.id);
  assert.ok(research.includes('platform:research-sourcing-and-falsification'), `got ${research}`);

  const ledger = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_a03',
    '独立核算迟到凭证去重与未知收入隔离',
    5,
  ).map((d) => d.id);
  assert.ok(ledger.includes('platform:independent-ledger-reconciliation'), `got ${ledger}`);

  const biz = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_a06',
    '商机交接拒收补证与意向成交到账三态口径',
    5,
  ).map((d) => d.id);
  assert.ok(biz.includes('platform:business-handover-three-states'), `got ${biz}`);

  const support = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_a08',
    'S08脱敏反馈三分流与原用户复验',
    5,
  ).map((d) => d.id);
  assert.ok(support.includes('platform:s08-support-triage-and-retest'), `got ${support}`);

  const review = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_a09',
    '独立审查回避一票否决与跨项目撤证溯源',
    5,
  ).map((d) => d.id);
  assert.ok(review.includes('platform:independent-review-veto-and-qa'), `got ${review}`);

  const tech = selectKnowledgeDocsForRole(
    PLATFORM_KNOWLEDGE_DOCS,
    'role_t01',
    '技术修复最小变更与回退预案兼容性',
    5,
  ).map((d) => d.id);
  assert.ok(tech.includes('platform:technical-minimal-fix-and-rollback'), `got ${tech}`);
});
