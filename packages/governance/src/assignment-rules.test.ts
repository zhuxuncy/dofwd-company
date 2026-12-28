import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateCampaignAssignmentInput,
  evaluateCampaignEditAuthority,
  evaluateHumanReviewAuthority,
} from './assignment-rules.js';

test('evaluateCampaignAssignmentInput validates member permissions and dual-review conflict', () => {
  // Missing campaign:create on assignee
  const badAssignee = evaluateCampaignAssignmentInput({
    assigneeUserId: 'u-1',
    assignee: { userId: 'u-1', role: 'member', permissions: ['analytics:view'] },
    dualReviewEnabled: false,
    formalMemberCount: 2,
  });
  assert.equal(badAssignee.ok, false);
  if (!badAssignee.ok) assert.equal(badAssignee.code, 'FORBIDDEN');

  // Missing campaign:review on reviewer
  const badReviewer = evaluateCampaignAssignmentInput({
    reviewerUserId: 'u-2',
    reviewer: { userId: 'u-2', role: 'member', permissions: ['campaign:create'] },
    dualReviewEnabled: false,
    formalMemberCount: 2,
  });
  assert.equal(badReviewer.ok, false);
  if (!badReviewer.ok) assert.equal(badReviewer.code, 'FORBIDDEN');

  // Same person as assignee & reviewer blocked when dual review enabled with >= 2 members
  const samePerson = evaluateCampaignAssignmentInput({
    assigneeUserId: 'u-1',
    reviewerUserId: 'u-1',
    assignee: { userId: 'u-1', role: 'admin', permissions: ['campaign:create', 'campaign:review'] },
    reviewer: { userId: 'u-1', role: 'admin', permissions: ['campaign:create', 'campaign:review'] },
    dualReviewEnabled: true,
    formalMemberCount: 2,
  });
  assert.equal(samePerson.ok, false);
  if (!samePerson.ok) assert.equal(samePerson.code, 'RECUSAL_CONFLICT');

  // Distinct valid assignee & reviewer passes
  const valid = evaluateCampaignAssignmentInput({
    assigneeUserId: 'u-1',
    reviewerUserId: 'u-2',
    assignee: { userId: 'u-1', role: 'member', permissions: ['campaign:create'] },
    reviewer: { userId: 'u-2', role: 'member', permissions: ['campaign:review'] },
    dualReviewEnabled: true,
    formalMemberCount: 2,
  });
  assert.equal(valid.ok, true);
});

test('evaluateHumanReviewAuthority enforces Plan A (designated reviewer priority, owner fallback, anti-self-approve)', () => {
  // Designated reviewer approved -> ok
  assert.equal(
    evaluateHumanReviewAuthority({
      callerUserId: 'u-rev',
      callerRole: 'member',
      reviewerUserId: 'u-rev',
      createdByUserId: 'u-op',
      assigneeUserId: 'u-op',
      decision: 'approved',
      dualReviewEnabled: true,
      formalMemberCount: 3,
    }).ok,
    true,
  );

  // Another non-owner reviewer blocked -> 403
  const otherReviewer = evaluateHumanReviewAuthority({
    callerUserId: 'u-other-rev',
    callerRole: 'admin',
    reviewerUserId: 'u-rev',
    createdByUserId: 'u-op',
    assigneeUserId: 'u-op',
    decision: 'approved',
    dualReviewEnabled: true,
    formalMemberCount: 3,
  });
  assert.equal(otherReviewer.ok, false);
  if (!otherReviewer.ok) assert.equal(otherReviewer.code, 'FORBIDDEN');

  // Owner fallback on someone else's campaign -> ok
  assert.equal(
    evaluateHumanReviewAuthority({
      callerUserId: 'u-owner',
      callerRole: 'owner',
      reviewerUserId: 'u-rev',
      createdByUserId: 'u-op',
      assigneeUserId: 'u-op',
      decision: 'approved',
      dualReviewEnabled: true,
      formalMemberCount: 3,
    }).ok,
    true,
  );

  // Owner approving own assigned/created campaign under dual review -> 409 RECUSAL_CONFLICT
  const ownerSelfApprove = evaluateHumanReviewAuthority({
    callerUserId: 'u-owner',
    callerRole: 'owner',
    reviewerUserId: null,
    createdByUserId: 'u-op',
    assigneeUserId: 'u-owner',
    decision: 'approved',
    dualReviewEnabled: true,
    formalMemberCount: 2,
  });
  assert.equal(ownerSelfApprove.ok, false);
  if (!ownerSelfApprove.ok) assert.equal(ownerSelfApprove.code, 'RECUSAL_CONFLICT');
});

test('evaluateCampaignEditAuthority enforces single-owner AI overwrite guard', () => {
  // Primary assignee can edit
  assert.equal(
    evaluateCampaignEditAuthority({
      callerUserId: 'u-assignee',
      callerRole: 'member',
      createdByUserId: 'u-creator',
      assigneeUserId: 'u-assignee',
      reviewerUserId: 'u-rev',
    }).ok,
    true,
  );

  // Creator fallback when assignee is null
  assert.equal(
    evaluateCampaignEditAuthority({
      callerUserId: 'u-creator',
      callerRole: 'member',
      createdByUserId: 'u-creator',
      assigneeUserId: null,
      reviewerUserId: 'u-rev',
    }).ok,
    true,
  );

  // Creator blocked once another member is explicitly assigned
  const creatorAfterAssign = evaluateCampaignEditAuthority({
    callerUserId: 'u-creator',
    callerRole: 'member',
    createdByUserId: 'u-creator',
    assigneeUserId: 'u-assignee',
    reviewerUserId: 'u-rev',
  });
  assert.equal(creatorAfterAssign.ok, false);
  if (!creatorAfterAssign.ok) assert.equal(creatorAfterAssign.code, 'FORBIDDEN');

  // Unrelated colleague blocked
  const bystander = evaluateCampaignEditAuthority({
    callerUserId: 'u-bystander',
    callerRole: 'member',
    createdByUserId: 'u-creator',
    assigneeUserId: null,
    reviewerUserId: 'u-rev',
  });
  assert.equal(bystander.ok, false);
  if (!bystander.ok) assert.equal(bystander.code, 'FORBIDDEN');

  // Designated reviewer blocked for normal edits, allowed during rejection revision
  assert.equal(
    evaluateCampaignEditAuthority({
      callerUserId: 'u-rev',
      callerRole: 'member',
      createdByUserId: 'u-creator',
      assigneeUserId: 'u-assignee',
      reviewerUserId: 'u-rev',
      isRejectionRevision: false,
    }).ok,
    false,
  );
  assert.equal(
    evaluateCampaignEditAuthority({
      callerUserId: 'u-rev',
      callerRole: 'member',
      createdByUserId: 'u-creator',
      assigneeUserId: 'u-assignee',
      reviewerUserId: 'u-rev',
      isRejectionRevision: true,
    }).ok,
    true,
  );

  // Owner and admin always allowed
  assert.equal(
    evaluateCampaignEditAuthority({
      callerUserId: 'u-admin',
      callerRole: 'admin',
      createdByUserId: 'u-creator',
      assigneeUserId: 'u-assignee',
      reviewerUserId: 'u-rev',
    }).ok,
    true,
  );
  assert.equal(
    evaluateCampaignEditAuthority({
      callerUserId: 'u-owner',
      callerRole: 'owner',
      createdByUserId: 'u-creator',
      assigneeUserId: 'u-assignee',
      reviewerUserId: 'u-rev',
    }).ok,
    true,
  );
});
