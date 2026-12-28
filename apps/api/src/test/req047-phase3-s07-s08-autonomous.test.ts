import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  actors,
  createDb,
  enterprises,
  loadRuntimeConfig,
  operatingMatters,
  portfolioReviews,
  roleBindings,
  runMigrations,
  users,
} from '@dofwd-company/db';
import {
  commitDrafts,
  createMatterHandover,
  createOperatingMandate,
  executeScheduledRevisitJob,
  initializeEnterpriseWithTemplate,
  recoverDueRevisitJobs,
  respondMatterHandover,
  schedulePersistedRevisitJob,
  triageS08Feedback,
} from '@dofwd-company/governance';
import { and, eq, inArray } from 'drizzle-orm';

test('REQ-047 Phase 3: S07 autonomous revisit across restart/dedup, matter handover reject+supplement, and S08 3-branch triage', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Idempotency check on 0035_autonomous_operating_engine.sql
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const suffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const [owner] = await db
      .insert(users)
      .values({
        email: `req047-p3-${suffix}@test.local`,
        passwordHash: 'test-hash',
        displayName: 'P3 Owner',
      })
      .returning();
    assert.ok(owner);
    createdUserIds.push(owner.id);

    const enterprise = await initializeEnterpriseWithTemplate(db, {
      name: `Auto Ops ${suffix}`,
      slug: `auto-${suffix}`,
      template: 'airumo-sandbox',
      creatorUserId: owner.id,
      creatorDisplayName: owner.displayName,
    });
    createdEntIds.push(enterprise.id);

    const drafts = await db
      .select()
      .from(roleBindings)
      .where(and(eq(roleBindings.enterpriseId, enterprise.id), eq(roleBindings.status, 'draft')));
    await commitDrafts(db, enterprise.id, owner.id, {
      expectedRevision: 0,
      bindingIds: drafts.map((d) => d.id),
    });

    const entActors = await db.select().from(actors).where(eq(actors.enterpriseId, enterprise.id));
    const planner = entActors.find((a) => a.subjectCode === 'planner')!;
    const editor = entActors.find((a) => a.subjectCode === 'editor')!;
    const reviewer = entActors.find((a) => a.subjectCode === 'reviewer')!;

    // 1. Create mandate & first revisit job due right now
    const { mandate, firstRevisitJob } = await createOperatingMandate(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      title: 'Airumo 自主经营 30 天',
      objective: '提高首次自主完成率，严禁未经确认外发',
      projectCodes: ['launch', 'growth', 'trial'],
      metricMode: 'autonomous_trial_save',
      budgetCapUnits: 6,
      windowDurationSeconds: 60,
      maxRounds: 3,
      expiresAt: new Date(Date.now() + 3_600_000),
      scheduleFirstRevisitAt: new Date(Date.now() - 1_000),
    });
    assert.ok(firstRevisitJob);

    // Duplicate schedule with same triggerVersion is idempotently deduplicated
    const dupSched = await schedulePersistedRevisitJob(db, {
      enterpriseId: enterprise.id,
      mandateId: mandate.id,
      parentReviewId: null,
      triggerVersion: 1,
      dueAt: new Date(Date.now() - 1_000),
    });
    assert.equal(dupSched.deduplicated, true);
    assert.equal(dupSched.job.id, firstRevisitJob.id);

    // 2. Execute S07 Window A -> B revisit (simulating Worker running WITHOUT any user chat message)
    const run1 = await executeScheduledRevisitJob(db, {
      jobId: firstRevisitJob.id,
      leaseOwner: 'worker-instance-A',
      cohortWindowPair: {
        windowA: { windowLabel: '甲窗', complete: true, registered: 100, started: 60, autonomousSaved: 30, assistedSaved: 5 },
        windowB: { windowLabel: '乙窗', complete: true, registered: 150, started: 60, autonomousSaved: 24, assistedSaved: 12 },
      },
    });
    assert.equal(run1.status, 'completed');
    if (run1.status === 'completed') {
      assert.equal(run1.review.decisionKind, 'pause_new_actions');
      assert.equal(run1.review.triggeredBy, 'autonomous_revisit');
    }

    // Re-running the same job after simulated Worker restart MUST be terminal & NOT create a 2nd decision
    const runDup = await executeScheduledRevisitJob(db, {
      jobId: firstRevisitJob.id,
      leaseOwner: 'worker-instance-B',
    });
    assert.equal(runDup.status, 'already_terminal');

    const reviewsAfterRun1 = await db
      .select()
      .from(portfolioReviews)
      .where(eq(portfolioReviews.enterpriseId, enterprise.id));
    assert.equal(reviewsAfterRun1.length, 1);

    // Check S07 anomaly automatically created an operating_matters inquiry
    const inquiryMatters = await db
      .select()
      .from(operatingMatters)
      .where(and(eq(operatingMatters.enterpriseId, enterprise.id), eq(operatingMatters.matterKind, 'cohort_anomaly')));
    assert.equal(inquiryMatters.length, 1);

    // 3. Handover reject (gap required) -> supplement -> independent verify on original matter
    const ho = await createMatterHandover(db, {
      enterpriseId: enterprise.id,
      matterId: inquiryMatters[0]!.id,
      fromDutyKey: 'plan',
      fromActorId: planner.id,
      toDutyKey: 'copy',
      acceptanceCriteria: '提供含适用范围的修订定位依据',
    });
    const rejected = await respondMatterHandover(db, {
      enterpriseId: enterprise.id,
      handoverId: ho.id,
      actorId: editor.id,
      action: 'reject',
      note: '缺少移动端适用范围说明',
      userId: owner.id,
    });
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.rejectionGapNote, '缺少移动端适用范围说明');

    const supp = await respondMatterHandover(db, {
      enterpriseId: enterprise.id,
      handoverId: ho.id,
      actorId: planner.id,
      action: 'supplement',
      note: '已补齐移动端范围与来源版本 v2',
      userId: owner.id,
    });
    assert.equal(supp.status, 'supplemented');

    // Initiator cannot self-verify
    await assert.rejects(
      () =>
        respondMatterHandover(db, {
          enterpriseId: enterprise.id,
          handoverId: ho.id,
          actorId: planner.id,
          action: 'verify',
          note: '自验',
          userId: owner.id,
        }),
      /发起方不得自行验收/,
    );
    const verified = await respondMatterHandover(db, {
      enterpriseId: enterprise.id,
      handoverId: ho.id,
      actorId: reviewer.id,
      action: 'verify',
      note: '独立核验通过',
      userId: owner.id,
    });
    assert.equal(verified.status, 'verified');

    // 4. S08 identical feedback three-branch triage
    const telemetry = await triageS08Feedback(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      mandateId: mandate.id,
      projectCode: 'trial',
      feedbackText: '提交后找不到简报',
      evidenceBranch: 'telemetry_missing',
      productSaveId: 'save-999',
      customerLabel: '合成试用者 A',
    });
    assert.equal(telemetry.dispatchedToRepair, false);
    assert.equal(telemetry.matter.matterKind, 'telemetry_missing');

    const defectNoPlugin = await triageS08Feedback(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      mandateId: mandate.id,
      projectCode: 'trial',
      feedbackText: '提交后找不到简报',
      evidenceBranch: 'product_defect',
      customerLabel: '合成试用者 B',
    });
    // Technical plugin is disabled -> MUST stay awaiting_intake, NOT dispatched
    assert.equal(defectNoPlugin.dispatchedToRepair, false);
    assert.equal(defectNoPlugin.matter.status, 'awaiting_intake');

    const feat = await triageS08Feedback(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      mandateId: mandate.id,
      projectCode: 'trial',
      feedbackText: '提交后找不到简报',
      evidenceBranch: 'feature_request',
      customerLabel: '合成试用者 C',
    });
    assert.equal(feat.dispatchedToRepair, false);
    assert.equal(feat.matter.ownerDutyKey, 'product');

    // 5. DB recovery sweep picks up nothing extra when next job is in the future
    const sweepEmpty = await recoverDueRevisitJobs(db, 'worker-recovery');
    assert.equal(sweepEmpty.length, 0);
  } finally {
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await dbHandle.close();
  }
});
