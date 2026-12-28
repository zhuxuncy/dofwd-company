import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateCohortWindowDelta,
  evaluatePortfolioNextRound,
} from './autonomous-operating-rules.js';

test('S07 evaluateCohortWindowDelta accurately recomputes rates, Simpson paradox groups, and assisted excess', () => {
  const res = evaluateCohortWindowDelta(
    {
      windowLabel: '甲窗',
      complete: true,
      registered: 100,
      started: 60,
      autonomousSaved: 30,
      assistedSaved: 5,
      groups: [
        { group: 'G1', registered: 50, started: 45, autonomousSaved: 25, assistedSaved: 2 },
        { group: 'G2', registered: 25, started: 10, autonomousSaved: 5, assistedSaved: 1 },
        { group: 'G3', registered: 25, started: 5, autonomousSaved: 0, assistedSaved: 2 },
      ],
    },
    {
      windowLabel: '乙窗',
      complete: true,
      registered: 150,
      started: 60,
      autonomousSaved: 24,
      assistedSaved: 12,
      groups: [
        { group: 'G1', registered: 30, started: 27, autonomousSaved: 15, assistedSaved: 2 },
        { group: 'G2', registered: 45, started: 18, autonomousSaved: 9, assistedSaved: 4 },
        { group: 'G3', registered: 75, started: 15, autonomousSaved: 0, assistedSaved: 6 },
      ],
    },
  );

  assert.equal(res.status, 'ok');
  assert.equal(res.deltas.registeredDelta, 50);
  assert.equal(res.deltas.autonomousSavedDelta, -6);
  assert.equal(res.deltas.assistedSavedDelta, 7);
  assert.equal(res.deltas.overallRateDeltaPctPoints, -14);
  assert.equal(res.deltas.startRateDeltaPctPoints, -20);
  assert.equal(res.deltas.postStartSaveRateDeltaPctPoints, -10);

  assert.ok(res.simpsonDecomposition);
  assert.equal(res.simpsonDecomposition.expectedAutonomousSavedAtARates, 24);
  assert.equal(res.simpsonDecomposition.mixShiftExplainsDrop, true);
  assert.equal(res.simpsonDecomposition.expectedAssistedSavedAtARates, 9);
  assert.equal(res.simpsonDecomposition.unexplainedAssistedExcess, 3);
  assert.equal(res.simpsonDecomposition.perGroupUnchanged, true);
  assert.equal(res.needsInquiry, true);
  assert.equal(res.recommendedInquiryStage, '代办');

  // Zero denominator & incomplete window
  const zero = evaluateCohortWindowDelta(
    { windowLabel: 'A', complete: true, registered: 0, started: 0, autonomousSaved: 0, assistedSaved: 0 },
    { windowLabel: 'B', complete: true, registered: 10, started: 5, autonomousSaved: 2, assistedSaved: 0 },
  );
  assert.equal(zero.status, 'no_sample');

  const inc = evaluateCohortWindowDelta(
    { windowLabel: 'A', complete: true, registered: 10, started: 5, autonomousSaved: 2, assistedSaved: 0 },
    { windowLabel: 'B', complete: false, registered: 10, started: 5, autonomousSaved: 2, assistedSaved: 0 },
  );
  assert.equal(inc.status, 'window_incomplete');
});

test('evaluatePortfolioNextRound ignores reservations/assisted saves on autonomous_trial_save & holds on tie', () => {
  const baseLaunch = {
    projectCode: 'launch',
    projectName: '首发推广',
    successMetricMode: 'autonomous_trial_save' as const,
    budgetLimit: 2,
    committedUnits: 1,
    targetCount: 2,
    registeredCount: 1,
    startedCount: 1,
    autonomousSaveCount: 0,
    assistedSaveCount: 1,
    leadReservationCount: 1,
    unsettledPendingActions: 0,
    hasActiveAnomaly: false,
    isHeldOrStopped: false,
  };
  const baseGrowth = { ...baseLaunch, projectCode: 'growth', projectName: '内容增长' };

  // Both have 0 autonomous saves (even with 1 reservation + 1 assisted save) -> MUST hold & inquire
  const bothZero = evaluatePortfolioNextRound({
    companyRemainingQuota: 1,
    projects: [baseLaunch, baseGrowth],
  });
  assert.equal(bothZero.decisionKind, 'hold_and_inquire');
  assert.equal(bothZero.selectedProjectCode, null);

  // Only growth gets 1 verified autonomous save -> MUST select growth
  const growthWins = evaluatePortfolioNextRound({
    companyRemainingQuota: 1,
    projects: [baseLaunch, { ...baseGrowth, autonomousSaveCount: 1 }],
  });
  assert.equal(growthWins.decisionKind, 'continue_draft');
  assert.equal(growthWins.selectedProjectCode, 'growth');

  // Tie on last quota unit -> hold rather than arbitrary pick
  const tieLastQuota = evaluatePortfolioNextRound({
    companyRemainingQuota: 1,
    projects: [
      { ...baseLaunch, autonomousSaveCount: 1 },
      { ...baseGrowth, autonomousSaveCount: 1 },
    ],
  });
  assert.equal(tieLastQuota.decisionKind, 'hold_and_inquire');
  assert.equal(tieLastQuota.selectedProjectCode, null);

  // Quota exhausted -> escalate human L3
  const exhausted = evaluatePortfolioNextRound({
    companyRemainingQuota: 0,
    projects: [
      { ...baseLaunch, autonomousSaveCount: 1 },
      { ...baseGrowth, autonomousSaveCount: 0 },
    ],
  });
  assert.equal(exhausted.decisionKind, 'escalate_human');
  assert.equal(exhausted.requiresHumanL3, true);
});
