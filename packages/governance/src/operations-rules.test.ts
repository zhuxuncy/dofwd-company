import assert from 'node:assert/strict';
import test from 'node:test';
import type { RuleActor } from './control-rules.js';
import {
  computePortfolioRecommendations,
  deduplicateResearchSources,
  evaluateCustomerRetest,
  evaluateHandoverAcceptance,
  evaluateQaVerification,
  evaluateRepairDispatch,
} from './operations-rules.js';

const sales: RuleActor = {
  id: 'a-sales',
  kind: 'ai_agent',
  subjectCode: 'sales',
  displayName: '商务专员',
  principalKey: 'p-sales',
  relatedActorIds: [],
  roles: ['A06'],
  capabilities: ['prospect'],
  rights: ['handover'],
  active: true,
};
const salesAlias: RuleActor = { ...sales, id: 'a-sales-alias', displayName: '商务马甲' };
const engineer: RuleActor = { ...sales, id: 'a-eng', principalKey: 'p-eng', displayName: '技术接件人', roles: ['T01'] };
const qa: RuleActor = { ...sales, id: 'a-qa', kind: 'human', principalKey: 'p-qa', displayName: '独立质检员', roles: ['A09'] };

test('deduplicateResearchSources strips utm params, trailing slash, and hash fragments', () => {
  const res = deduplicateResearchSources([
    { url: 'https://Example.com/report/?utm_source=zhihu#top', title: '报告 A' },
    { url: 'https://example.com/report', title: '报告 A 重复' },
    { url: 'https://example.com/benchmark', title: '基准测试' },
  ]);
  assert.equal(res.rawCount, 3);
  assert.equal(res.dedupedCount, 2);
  assert.equal(res.removedCount, 1);
});

test('handover acceptance, plugin dispatch, QA recusal, and customer retest enforce boundaries', () => {
  assert.equal(
    evaluateHandoverAcceptance({ initiatorActorId: sales.id, recipientActorId: salesAlias.id, actors: [sales, salesAlias, engineer] }).ok,
    false,
  );
  assert.equal(
    evaluateHandoverAcceptance({ initiatorActorId: sales.id, recipientActorId: engineer.id, actors: [sales, salesAlias, engineer] }).ok,
    true,
  );
  assert.equal(evaluateRepairDispatch({ ticketKind: 'defect', ticketStatus: 'triaged', pluginEnabled: false }).ok, false);
  assert.equal(evaluateRepairDispatch({ ticketKind: 'feature_request', ticketStatus: 'triaged', pluginEnabled: true }).ok, false);
  assert.equal(evaluateRepairDispatch({ ticketKind: 'defect', ticketStatus: 'triaged', pluginEnabled: true }).ok, true);

  assert.equal(evaluateQaVerification({ repairActorId: engineer.id, qaActorId: engineer.id, actors: [engineer, qa] }).ok, false);
  assert.equal(evaluateQaVerification({ repairActorId: engineer.id, qaActorId: qa.id, actors: [engineer, qa] }).ok, true);

  assert.equal(evaluateCustomerRetest({ qaPassed: false, customerSignoffName: '客户王总', internalActorNames: ['技术接件人'] }).ok, false);
  assert.equal(evaluateCustomerRetest({ qaPassed: true, customerSignoffName: '技术接件人', internalActorNames: ['技术接件人'] }).ok, false);
  assert.equal(evaluateCustomerRetest({ qaPassed: true, customerSignoffName: '客户王总', internalActorNames: ['技术接件人'] }).ok, true);
});

test('computePortfolioRecommendations flags human decision on high utilization', () => {
  const out = computePortfolioRecommendations([
    { projectCode: 'p1', projectName: '项目一', budgetLimit: 10, committedUnits: 9, conversionCount: 1, netValueUnits: 1 },
    { projectCode: 'p2', projectName: '项目二', budgetLimit: 10, committedUnits: 2, conversionCount: 2, netValueUnits: 18 },
  ]);
  assert.equal(out.requiresHumanDecision, true);
  assert.equal(out.recommendations[0]?.action, 'stop_loss_review');
  assert.equal(out.recommendations[1]?.action, 'increase_focus');
});

test('REQ-049: computePortfolioRecommendations never recommends increase_focus on missing ledger or unknown revenue', () => {
  const out = computePortfolioRecommendations([
    { projectCode: 'no-ledger', projectName: '缺账项目', budgetLimit: 10, committedUnits: 2, conversionCount: 3, netValueUnits: null, ledgerEntryCount: 0 },
    { projectCode: 'unknown-rev', projectName: '未知收入项目', budgetLimit: 10, committedUnits: 2, conversionCount: 3, netValueUnits: -2, ledgerEntryCount: 1, unknownRevenueCount: 1 },
  ]);
  assert.equal(out.recommendations[0]?.netValueUnits, null);
  assert.equal(out.recommendations[0]?.action, 'hold_and_optimize');
  assert.equal(out.recommendations[1]?.action, 'hold_and_optimize');
});
