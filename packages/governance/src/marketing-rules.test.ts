import assert from 'node:assert/strict';
import test from 'node:test';
import type { RuleActor } from './control-rules.js';
import {
  computeCopyHash,
  evaluateLedgerRecusal,
  evaluatePublishEligibility,
  evaluateReviewSubmission,
  evaluateRevisionSubstantiveness,
} from './marketing-rules.js';

const writer: RuleActor = {
  id: 'actor-writer',
  kind: 'ai_agent',
  subjectCode: 'writer',
  displayName: '创作员',
  principalKey: 'p-writer',
  relatedActorIds: [],
  roles: ['A04'],
  capabilities: ['campaign.copy'],
  rights: ['campaign.copy'],
  active: true,
};

const writerAlias: RuleActor = {
  ...writer,
  id: 'actor-writer-alias',
  kind: 'human',
  subjectCode: 'writer-alias',
  displayName: '创作员马甲',
  roles: ['A09'],
};

const aiReviewer: RuleActor = {
  id: 'actor-ai-rev',
  kind: 'ai_agent',
  subjectCode: 'ai-rev',
  displayName: 'AI 审核助手',
  principalKey: 'p-ai-rev',
  relatedActorIds: [],
  roles: ['A09'],
  capabilities: ['audit'],
  rights: ['review'],
  active: true,
};

const humanReviewer: RuleActor = {
  id: 'actor-human-rev',
  kind: 'human',
  subjectCode: 'human-rev',
  displayName: '独立人工审查员',
  principalKey: 'p-human-rev',
  relatedActorIds: [],
  roles: ['A09'],
  capabilities: ['audit'],
  rights: ['review'],
  active: true,
};

const allActors = [writer, writerAlias, aiReviewer, humanReviewer];

test('evaluateRevisionSubstantiveness rejects short or identical copy', () => {
  const shortRes = evaluateRevisionSubstantiveness({ newHeadline: '太短', newBody: '改好了', lastRejectedCopyHash: null });
  assert.equal(shortRes.ok, false);

  const hash = computeCopyHash('四足巡检机器人新标题', '连续运行八小时经过第三方检测验证，适用于工业园区全天候自主巡检。');
  const dupRes = evaluateRevisionSubstantiveness({
    newHeadline: '四足巡检机器人新标题',
    newBody: '连续运行八小时经过第三方检测验证，适用于工业园区全天候自主巡检。',
    lastRejectedCopyHash: hash,
  });
  assert.equal(dupRes.ok, false);

  const okRes = evaluateRevisionSubstantiveness({
    newHeadline: '四足巡检机器人 V2 实测标题',
    newBody: '基于最新园区工况实测数据，连续巡检续航达到八小时并支持异常热成像实时告警。',
    lastRejectedCopyHash: hash,
  });
  assert.equal(okRes.ok, true);
});

test('evaluateReviewSubmission enforces AI non-approval, alias recusal, and veto preservation', () => {
  assert.equal(
    evaluateReviewSubmission({
      reviewerActor: aiReviewer,
      authorActorIds: [writer.id],
      actors: allActors,
      decision: 'approved',
      vetoActive: false,
      revisionNo: 1,
      lastRejectedRevisionNo: 0,
    }).ok,
    false,
  );
  assert.equal(
    evaluateReviewSubmission({
      reviewerActor: aiReviewer,
      authorActorIds: [writer.id],
      actors: allActors,
      decision: 'advisory_only',
      vetoActive: false,
      revisionNo: 1,
      lastRejectedRevisionNo: 0,
    }).ok,
    true,
  );
  assert.equal(
    evaluateReviewSubmission({
      reviewerActor: writerAlias,
      authorActorIds: [writer.id],
      actors: allActors,
      decision: 'approved',
      vetoActive: false,
      revisionNo: 1,
      lastRejectedRevisionNo: 0,
    }).code,
    'RECUSAL_CONFLICT',
  );
  assert.equal(
    evaluateReviewSubmission({
      reviewerActor: humanReviewer,
      authorActorIds: [writer.id],
      actors: allActors,
      decision: 'approved',
      vetoActive: true,
      revisionNo: 1,
      lastRejectedRevisionNo: 1,
    }).ok,
    false,
  );
  assert.equal(
    evaluateReviewSubmission({
      reviewerActor: humanReviewer,
      authorActorIds: [writer.id],
      actors: allActors,
      decision: 'approved',
      vetoActive: true,
      revisionNo: 2,
      lastRejectedRevisionNo: 1,
    }).ok,
    true,
  );
});

test('publish eligibility and ledger recusal block unsafe operations', () => {
  assert.equal(
    evaluatePublishEligibility({ status: 'approved', vetoActive: false, hasRevokedEvidence: true, activeStopReason: null }).ok,
    false,
  );
  assert.equal(
    evaluatePublishEligibility({ status: 'approved', vetoActive: false, hasRevokedEvidence: false, activeStopReason: '演练停派' }).code,
    'EMERGENCY_STOPPED',
  );
  assert.equal(
    evaluateLedgerRecusal({ accountantActor: writerAlias, involvedActorIds: [writer.id], actors: allActors }).ok,
    false,
  );
});
