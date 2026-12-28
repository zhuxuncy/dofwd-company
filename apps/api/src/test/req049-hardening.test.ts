import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  actors,
  campaigns,
  createDb,
  enterprises,
  loadRuntimeConfig,
  roleBindings,
  runMigrations,
  supportTickets,
  users,
} from '@dofwd-company/db';
import {
  claimTaskLease,
  commitDrafts,
  commitFencedCampaignPipelineOutputs,
  createCampaign,
  createCustomSkill,
  createExperienceMemory,
  createHandover,
  decideHandover,
  enqueueOrGetTask,
  initializeEnterpriseWithTemplate,
  listCustomSkillSnapshots,
  recordPublicConversion,
  rollbackCustomSkillToVersion,
  runPortfolioReview,
  submitCustomerRetest,
  submitTicketQa,
  submitTicketRepair,
  triggerEmergencyControl,
  updateCampaignBasicInfo,
  updateCustomSkill,
} from '@dofwd-company/governance';
import { and, eq, inArray } from 'drizzle-orm';

test('REQ-049 hardening: unified review metrics, fenced atomic commit, concurrent handover, approval invalidation, retest proof binding, memory provenance & skill rollback', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Verify idempotency of 0036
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
        email: `req049-${suffix}@test.local`,
        passwordHash: 'test-hash',
        displayName: 'REQ049 Owner',
      })
      .returning();
    assert.ok(owner);
    createdUserIds.push(owner.id);

    const enterprise = await initializeEnterpriseWithTemplate(db, {
      name: `REQ049 Ent ${suffix}`,
      slug: `req049-${suffix}`,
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
    const activeBindings = await db
      .select()
      .from(roleBindings)
      .where(and(eq(roleBindings.enterpriseId, enterprise.id), eq(roleBindings.status, 'active')));
    const bizActor = entActors.find((a) => a.subjectCode === 'sales') ?? entActors[0]!;
    const otherActor = entActors.find((a) => a.id !== bizActor.id && a.subjectCode === 'editor') ?? entActors[1]!;
    const plannerActor = entActors.find((a) => a.subjectCode === 'planner')!;
    const qaBinding = activeBindings.find((b) => b.dutyKey === 'quality');
    assert.ok(qaBinding, 'expected active quality binding in template');
    const qaActor = entActors.find((a) => a.id === qaBinding.actorId);
    assert.ok(qaActor, 'expected actor for quality binding');

    // 1. Manual runPortfolioReview ignores lead_reservation & treats missing ledger as null (never increase_focus)
    const campPub = await createCampaign(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      projectCode: 'launch',
      slug: `pub-${suffix}`,
      title: '预约误算防线测试',
      channel: 'landing',
      adapterMode: 'public_landing',
      targetAudience: '团队',
      brief: '验证预约与缺账绝不触发加投建议',
      citedEvidenceIds: [],
      budgetUnits: 1,
    });
    await db.update(campaigns).set({ status: 'published' }).where(eq(campaigns.id, campPub.id));
    await recordPublicConversion(db, {
      enterpriseSlug: enterprise.slug,
      campaignSlug: campPub.slug,
      visitorKey: `v-${suffix}`,
      contactName: 'Lead Only',
      contactEmail: 'lead@example.com',
      consentAccepted: true,
    });

    const revRes = await runPortfolioReview(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      triggerCondition: 'manual',
      revisitDelaySeconds: 0,
    });
    const recs = revRes.review.recommendationsJson as Array<{
      projectCode: string;
      conversionCount: number;
      netValueUnits: number | null;
      action: string;
    }>;
    const launchRec = recs.find((r) => r.projectCode === 'launch');
    assert.ok(launchRec);
    assert.equal(launchRec.conversionCount, 0);
    assert.equal(launchRec.netValueUnits, null);
    assert.notEqual(launchRec.action, 'increase_focus');

    // 2. Atomic fenced pipeline commit rejects stale generation BEFORE touching campaign
    const campPipe = await createCampaign(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      projectCode: 'growth',
      slug: `pipe-${suffix}`,
      title: '原子栅栏写回测试',
      channel: 'search',
      adapterMode: 'simulated',
      targetAudience: '负责人',
      brief: '旧代次不得覆盖新稿',
      citedEvidenceIds: [],
      budgetUnits: 1,
    });
    const t0 = new Date();
    const { task } = await enqueueOrGetTask(db, {
      enterpriseId: enterprise.id,
      campaignId: campPipe.id,
      projectCode: 'growth',
      taskType: 'campaign_flow',
      dedupKey: `pipe-${suffix}`,
      userId: owner.id,
    });
    const leaseA = await claimTaskLease(db, {
      enterpriseId: enterprise.id,
      taskId: task.id,
      leaseOwner: 'worker-A',
      leaseMs: 1_000,
      now: new Date(t0.getTime() - 5_000),
    });
    const leaseB = await claimTaskLease(db, {
      enterpriseId: enterprise.id,
      taskId: task.id,
      leaseOwner: 'worker-B',
      leaseMs: 30_000,
      now: t0,
    });
    assert.equal(leaseB.generation, leaseA.generation + 1);

    await assert.rejects(
      () =>
        commitFencedCampaignPipelineOutputs(db, {
          enterpriseId: enterprise.id,
          taskId: task.id,
          leaseOwner: 'worker-A',
          generation: leaseA.generation,
          campaignId: campPipe.id,
          positioningJson: { summary: 'STALE' },
          copyHeadline: 'STALE HEADLINE',
          copyBody: 'STALE BODY',
          growthNotes: 'STALE',
          authorActorIds: [otherActor.id],
          now: t0,
        }),
      /租约|代际/,
    );
    const [campAfterStale] = await db.select().from(campaigns).where(eq(campaigns.id, campPipe.id));
    assert.notEqual(campAfterStale?.copyHeadline, 'STALE HEADLINE');

    // Valid worker B commits cleanly AND completes lease atomically
    const committed = await commitFencedCampaignPipelineOutputs(db, {
      enterpriseId: enterprise.id,
      taskId: task.id,
      leaseOwner: 'worker-B',
      generation: leaseB.generation,
      campaignId: campPipe.id,
      positioningJson: { summary: 'FRESH' },
      copyHeadline: 'FRESH HEADLINE',
      copyBody: 'FRESH BODY',
      growthNotes: 'FRESH',
      authorActorIds: [otherActor.id],
      now: t0,
    });
    assert.equal(committed.campaign.copyHeadline, 'FRESH HEADLINE');
    assert.equal(committed.task.status, 'succeeded');

    // 3. Post-approval edit automatically invalidates approval & bumps revisionNo
    await db
      .update(campaigns)
      .set({ status: 'approved', revisionNo: 1 })
      .where(eq(campaigns.id, campPipe.id));
    const edited = await updateCampaignBasicInfo(db, {
      enterpriseId: enterprise.id,
      campaignId: campPipe.id,
      userId: owner.id,
      patch: { title: '审批后改稿标题' },
    });
    assert.equal(edited.status, 'in_review');
    assert.equal(edited.revisionNo, 2);

    // 4. Concurrent decideHandover yields strictly 1 winner & 1 CONFLICT
    const ho = await createHandover(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      projectCode: 'launch',
      customerName: '并发客户',
      stage: 'lead_intent',
      amountUnits: 0,
      evidenceSummary: '并发验收测试',
      initiatorActorId: bizActor.id,
    });
    const race = await Promise.allSettled([
      decideHandover(db, {
        enterpriseId: enterprise.id,
        handoverId: ho.id,
        userId: owner.id,
        recipientActorId: otherActor.id,
        decision: 'accepted',
        note: '接受并发',
      }),
      decideHandover(db, {
        enterpriseId: enterprise.id,
        handoverId: ho.id,
        userId: owner.id,
        recipientActorId: otherActor.id,
        decision: 'rejected',
        note: '拒绝并发',
      }),
    ]);
    assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(race.filter((r) => r.status === 'rejected').length, 1);

    // 5. Support ticket repairRevision binding & internal proxy retest guard
    const [ticket] = await db
      .insert(supportTickets)
      .values({
        enterpriseId: enterprise.id,
        projectCode: 'trial',
        kind: 'defect',
        customerLabel: '试用者 X',
        sanitizedCase: '保存失败复现',
        status: 'in_repair',
        triageActorId: plannerActor.id,
        repairActorId: otherActor.id,
        createdByUserId: owner.id,
      })
      .returning();
    assert.ok(ticket);

    const fixed1 = await submitTicketRepair(db, {
      enterpriseId: enterprise.id,
      ticketId: ticket.id,
      userId: owner.id,
      repairEvidence: '补丁 v1',
      impactScope: '保存模块',
      rollbackPlan: '回退 v1',
    });
    assert.equal(fixed1.repairRevision, 1);

    const qa1 = await submitTicketQa(db, {
      enterpriseId: enterprise.id,
      ticketId: ticket.id,
      userId: owner.id,
      qaActorId: qaActor.id,
      passed: true,
      qaNote: 'QA v1 通过',
    });
    assert.equal(qa1.qaVerifiedRevision, 1);

    // Internal proxy MUST stay awaiting_retest, NEVER closed
    const proxyRetest = await submitCustomerRetest(db, {
      enterpriseId: enterprise.id,
      ticketId: ticket.id,
      userId: owner.id,
      confirmed: true,
      customerSignoffName: '客户真实姓名X',
      retestNote: '客服电话代录',
      recordedByInternalProxy: true,
    });
    assert.equal(proxyRetest.status, 'awaiting_retest');
    assert.equal(proxyRetest.retestVerificationMode, 'internal_proxy_pending');

    // Customer-verified proof closes the ticket at repairRevision 1
    const verifiedRetest = await submitCustomerRetest(db, {
      enterpriseId: enterprise.id,
      ticketId: ticket.id,
      userId: owner.id,
      confirmed: true,
      customerSignoffName: '客户真实姓名X',
      retestNote: '客户回传保存成功截图',
      customerProofRef: 'proof-ticket-001',
    });
    assert.equal(verifiedRetest.status, 'closed');
    assert.equal(verifiedRetest.retestVerificationMode, 'customer_verified');
    assert.equal(verifiedRetest.retestVerifiedRevision, 1);

    // 6. L4 memory provenance distinguishes fallback_template vs model_generated
    const fallbackMem = await createExperienceMemory(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      category: 'marketing',
      roleKey: 'role_a05',
      title: '[待验证假设] 兜底经验',
      lessonText: '仅作为待验证假设',
      originKind: 'fallback_template',
      generationRequestId: null,
      sampleSnapshotJson: { totalCampaigns: 1 },
      sourceRef: 'fallback-template:2026-12-27',
    });
    assert.equal(fallbackMem.originKind, 'fallback_template');
    assert.deepEqual(fallbackMem.sampleSnapshotJson, { totalCampaigns: 1 });

    // 7. Immutable custom skill snapshots & safe rollback
    const skillV1 = await createCustomSkill(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      roleKey: 'role_a04',
      name: '自定义测试技能 v1',
      triggerHint: '触发提示 v1',
      instructions: '执行步骤 v1',
      outputFormat: '输出格式 v1',
      guardChecklist: ['红线 v1'],
      enabled: true,
    });
    const skillV2 = await updateCustomSkill(db, {
      enterpriseId: enterprise.id,
      skillId: skillV1.id,
      userId: owner.id,
      instructions: '执行步骤 v2（有缺陷改动）',
    });
    assert.equal(skillV2.version, 2);

    const snapsBefore = await listCustomSkillSnapshots(db, enterprise.id, skillV1.id);
    assert.equal(snapsBefore.length, 2);

    const rolled = await rollbackCustomSkillToVersion(db, {
      enterpriseId: enterprise.id,
      skillId: skillV1.id,
      targetVersion: 1,
      userId: owner.id,
      reason: '回滚缺陷版本 v2',
    });
    assert.equal(rolled.version, 3);
    assert.equal(rolled.instructions, '执行步骤 v1');
    const snapsAfter = await listCustomSkillSnapshots(db, enterprise.id, skillV1.id);
    assert.equal(snapsAfter.length, 3);
    assert.equal(snapsAfter[0]?.parentVersion, 2);

    // 8. Emergency stop blocks fenced commit too
    await triggerEmergencyControl(db, enterprise.id, owner.id, {
      projectScope: 'launch',
      mode: 'stop',
      reason: '急停阻断写回',
    });
    const { task: task2 } = await enqueueOrGetTask(db, {
      enterpriseId: enterprise.id,
      campaignId: campPub.id,
      projectCode: 'launch',
      taskType: 'campaign_flow',
      dedupKey: `stop-${suffix}`,
      userId: owner.id,
    });
    const leaseStop = await claimTaskLease(db, {
      enterpriseId: enterprise.id,
      taskId: task2.id,
      leaseOwner: 'worker-S',
      leaseMs: 30_000,
    });
    await assert.rejects(
      () =>
        commitFencedCampaignPipelineOutputs(db, {
          enterpriseId: enterprise.id,
          taskId: task2.id,
          leaseOwner: 'worker-S',
          generation: leaseStop.generation,
          campaignId: campPub.id,
          positioningJson: {},
          copyHeadline: 'BLOCKED',
          copyBody: 'BLOCKED',
          growthNotes: 'BLOCKED',
          authorActorIds: [otherActor.id],
        }),
      /紧急停派/,
    );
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
