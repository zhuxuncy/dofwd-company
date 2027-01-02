import assert from 'node:assert/strict';
import test from 'node:test';
import { computeResourceConflicts } from './resource-conflict-service.js';

test('computeResourceConflicts detects company & project budget oversubscription deterministically', () => {
  const result = computeResourceConflicts({
    companyBudgetLimitRmb: 100,
    projectLimits: [{ code: 'proj-a', name: 'AIRumo', budgetLimitRmb: 80 }],
    channelAccountNames: { 'acc-1': '小红书主号' },
    activeGoals: [
      {
        id: 'goal-b',
        title: '目标 B',
        budgetCapRmb: 60,
        spentRmb: 0,
        projectCodes: ['proj-a'],
        channelAccountIds: ['acc-1'],
      },
      {
        id: 'goal-a',
        title: '目标 A',
        budgetCapRmb: 60,
        spentRmb: 0,
        projectCodes: ['proj-a'],
        channelAccountIds: ['acc-1'],
      },
    ],
  });

  const company = result.find((c) => c.conflictKey === 'budget:company:goal-a,goal-b');
  assert.ok(company);
  assert.equal(company.severity, 'blocking');
  assert.equal(company.shortfallAmount, 20);

  const project = result.find((c) => c.conflictKey === 'budget:project:proj-a:goal-a,goal-b');
  assert.ok(project);
  assert.equal(project.severity, 'blocking');
  assert.equal(project.shortfallAmount, 40);

  const channel = result.find((c) => c.conflictKey === 'channel:acc-1:goal-a,goal-b');
  assert.ok(channel);
  assert.equal(channel.severity, 'advisory');
});

test('computeResourceConflicts clears budget conflicts when spending/caps stay within limits', () => {
  const result = computeResourceConflicts({
    companyBudgetLimitRmb: 100,
    projectLimits: [{ code: 'proj-a', name: 'AIRumo', budgetLimitRmb: 100 }],
    channelAccountNames: {},
    activeGoals: [
      {
        id: 'goal-a',
        title: '目标 A',
        budgetCapRmb: 60,
        spentRmb: 10,
        projectCodes: ['proj-a'],
        channelAccountIds: [],
      },
      {
        id: 'goal-b',
        title: '目标 B',
        budgetCapRmb: 40,
        spentRmb: 0,
        projectCodes: ['proj-a'],
        channelAccountIds: [],
      },
    ],
  });

  assert.equal(result.length, 0);
});
