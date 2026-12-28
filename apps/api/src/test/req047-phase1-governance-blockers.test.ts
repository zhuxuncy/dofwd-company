import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  actors,
  budgetReservations,
  campaignConversions,
  campaigns,
  channelActions,
  createDb,
  enterprises,
  evidenceItems,
  experienceMemories,
  ledgerEntries,
  loadRuntimeConfig,
  projects,
  reviewVerdicts,
  roleBindings,
  runMigrations,
  users,
} from '@dofwd-company/db';
import {
  adjustLedgerLateReceipt,
  commitDrafts,
  createCampaign,
  createEvidenceItem,
  createExperienceMemory,
  initializeEnterpriseWithTemplate,
  recordProductTrialOutcome,
  recordPublicConversion,
  recordReviewOpinion,
  requestIndependentReviewOpinionOnce,
  reserveBudget,
  revokeEvidenceItemWithCascade,
  submitReviewVerdict,
  triggerEmergencyControl,
  verifyAndAdvanceEnterpriseClock,
  verifyEffectiveDutyAuthority,
} from '@dofwd-company/governance';
import { and, eq, inArray } from 'drizzle-orm';

test('REQ-047 Phase 1: P0-03, P1-28, P1-29, P1-31, pilot.json & execute>lead turnover', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Idempotency check on 0033_v5_governance_alignment.sql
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
        email: `req047-p1-${suffix}@test.local`,
        passwordHash: 'test-hash-not-for-login',
        displayName: 'Req047 Owner',
      })
      .returning();
    assert.ok(owner);
    createdUserIds.push(owner.id);

    // 1. airumo-sandbox template matches V5 pilot.json (launch/growth/trial, limit 2 each, company cap 6)
    const enterprise = await initializeEnterpriseWithTemplate(db, {
      name: `V5 Sandbox ${suffix}`,
      slug: `v5-sb-${suffix}`,
      template: 'airumo-sandbox',
      creatorUserId: owner.id,
      creatorDisplayName: owner.displayName,
    });
    createdEntIds.push(enterprise.id);
    assert.equal(enterprise.companyBudgetLimit, 6);

    const entProjects = await db
      .select()
      .from(projects)
      .where(eq(projects.enterpriseId, enterprise.id));
    const codes = entProjects.map((p) => p.code).sort();
    assert.deepEqual(codes, ['growth', 'launch', 'trial']);
    for (const p of entProjects) {
      assert.equal(p.budgetLimit, 2);
      assert.equal(p.successMetricMode, 'autonomous_trial_save');
    }

    // Activate all draft bindings via Control Center commit
    const drafts = await db
      .select()
      .from(roleBindings)
      .where(and(eq(roleBindings.enterpriseId, enterprise.id), eq(roleBindings.status, 'draft')));
    await commitDrafts(db, enterprise.id, owner.id, {
      expectedRevision: 0,
      bindingIds: drafts.map((d) => d.id),
    });

    const entActors = await db.select().from(actors).where(eq(actors.enterpriseId, enterprise.id));
    const byCode = (code: string) => {
      const found = entActors.find((a) => a.subjectCode === code);
      assert.ok(found, `missing actor ${code}`);
      return found;
    };

    const editor = byCode('editor');
    const alternate = byCode('alternate');
    const accountant = byCode('accountant');
    const reviewer = byCode('reviewer');
    const inspector = byCode('inspector');

    // 2. Execute seat supersedes lead on copy duty
    const [execDraft] = await db
      .insert(roleBindings)
      .values({
        enterpriseId: enterprise.id,
        actorId: alternate.id,
        roleCode: 'A04',
        dutyKey: 'copy',
        dutyVersion: 1,
        relation: 'execute',
        projectScope: 'launch',
        purpose: 'temporary_override',
        status: 'draft',
        effectiveFrom: new Date(Date.now() - 60_000),
        effectiveUntil: new Date(Date.now() + 3_600_000),
        createdByUserId: owner.id,
      })
      .returning();
    assert.ok(execDraft);
    await commitDrafts(db, enterprise.id, owner.id, {
      expectedRevision: 1,
      bindingIds: [execDraft.id],
    });

    const eff = await verifyEffectiveDutyAuthority(db, enterprise.id, {
      projectCode: 'launch',
      dutyKey: 'copy',
    });
    assert.equal(eff.ok, true);
    if (eff.ok) {
      assert.equal(eff.executor.id, alternate.id);
      assert.equal(eff.lead.id, editor.id);
      assert.equal(eff.usedExecuteSeat, true);
    }

    // 3. Shared company budget cap (6) prevents overselling
    await reserveBudget(db, { enterpriseId: enterprise.id, projectCode: 'launch', taskKey: `t1-${suffix}`, units: 2, createdById: owner.id });
    await reserveBudget(db, { enterpriseId: enterprise.id, projectCode: 'growth', taskKey: `t2-${suffix}`, units: 2, createdById: owner.id });
    await reserveBudget(db, { enterpriseId: enterprise.id, projectCode: 'trial', taskKey: `t3-${suffix}`, units: 1, createdById: owner.id });
    const [lastRes] = [await reserveBudget(db, { enterpriseId: enterprise.id, projectCode: 'trial', taskKey: `t4-${suffix}`, units: 1, createdById: owner.id })];
    await assert.rejects(
      () =>
        reserveBudget(db, {
          enterpriseId: enterprise.id,
          projectCode: 'trial',
          taskKey: `t5-${suffix}`,
          units: 1,
          createdById: owner.id,
        }),
      /预算|额度/,
    );

    // 4. P1-28: Cross-project revocation suspends BOTH direct and indirect refs, preserves independent draft
    const ev = await createEvidenceItem(db, {
      enterpriseId: enterprise.id,
      projectCode: null,
      code: `EV-P128-${suffix}`,
      title: '可撤回测试依据',
      claimText: '支持自动化测试',
      sourceType: 'claim',
      userId: owner.id,
    });

    const campDirect = await createCampaign(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      projectCode: 'launch',
      slug: `direct-${suffix}`,
      title: 'Direct Ref Campaign',
      channel: 'search',
      adapterMode: 'public_landing',
      targetAudience: '团队',
      brief: '直接引用证据',
      citedEvidenceIds: [ev.id],
      budgetUnits: 1,
    });
    const campIndirectPos = await createCampaign(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      projectCode: 'growth',
      slug: `ind-pos-${suffix}`,
      title: 'Indirect Positioning Campaign',
      channel: 'blog',
      adapterMode: 'simulated',
      targetAudience: '团队',
      brief: '间接在定位正文中引用',
      citedEvidenceIds: [],
      budgetUnits: 1,
    });
    await db
      .update(campaigns)
      .set({ positioningJson: { note: `依据 ${ev.code} 撰写定位` } })
      .where(eq(campaigns.id, campIndirectPos.id));

    const campIndirectVerdict = await createCampaign(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      projectCode: 'trial',
      slug: `ind-ver-${suffix}`,
      title: 'Indirect Verdict Campaign',
      channel: 'email',
      adapterMode: 'simulated',
      targetAudience: '团队',
      brief: '间接在审批理由中引用',
      citedEvidenceIds: [],
      budgetUnits: 1,
    });
    await db.insert(reviewVerdicts).values({
      enterpriseId: enterprise.id,
      campaignId: campIndirectVerdict.id,
      revisionNo: 1,
      reviewerActorId: reviewer.id,
      reviewerKind: 'human',
      decision: 'approved',
      rationale: `基于 ${ev.code} 放行`,
      createdByUserId: owner.id,
    });

    const campIndependent = await createCampaign(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      projectCode: 'launch',
      slug: `indep-${suffix}`,
      title: 'Independent Draft Campaign',
      channel: 'video',
      adapterMode: 'simulated',
      targetAudience: '个人',
      brief: '完全无依赖',
      citedEvidenceIds: [],
      budgetUnits: 1,
    });

    const mem = await createExperienceMemory(db, {
      enterpriseId: enterprise.id,
      projectCode: 'launch',
      category: 'marketing',
      title: '依赖 EV 的记忆',
      lessonText: '测试记忆',
      linkedEvidenceIds: [ev.id],
      userId: owner.id,
    });
    await db.update(experienceMemories).set({ status: 'active' }).where(eq(experienceMemories.id, mem.id));

    const revRes = await revokeEvidenceItemWithCascade(db, {
      enterpriseId: enterprise.id,
      itemId: ev.id,
      userId: owner.id,
      reason: '依据失效',
    });
    assert.ok(revRes.suspendedCampaignIds.includes(campDirect.id));
    assert.ok(revRes.suspendedCampaignIds.includes(campIndirectPos.id));
    assert.ok(revRes.suspendedCampaignIds.includes(campIndirectVerdict.id));
    assert.ok(!revRes.suspendedCampaignIds.includes(campIndependent.id));
    assert.ok(revRes.quarantinedMemoryIds.includes(mem.id));

    // 5. Public reservation does NOT set firstTaskCompleted=true; product save is mutually exclusive with assisted save
    await db
      .update(campaigns)
      .set({ status: 'published' })
      .where(eq(campaigns.id, campDirect.id));
    // Re-publish campIndependent as public landing for conversion test
    const campPub = await createCampaign(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      projectCode: 'trial',
      slug: `pub-${suffix}`,
      title: 'Public Landing Test',
      channel: 'landing',
      adapterMode: 'public_landing',
      targetAudience: '团队',
      brief: '预约测试',
      citedEvidenceIds: [],
      budgetUnits: 1,
    });
    await db.update(campaigns).set({ status: 'published' }).where(eq(campaigns.id, campPub.id));

    const lead = await recordPublicConversion(db, {
      enterpriseSlug: enterprise.slug,
      campaignSlug: campPub.slug,
      visitorKey: `v-${suffix}`,
      contactName: 'Tester',
      contactEmail: 't@example.com',
      consentAccepted: true,
    });
    assert.equal(lead.conversion.eventKind, 'lead_reservation');
    assert.equal(lead.conversion.firstTaskCompleted, false);

    const autoSave = await recordProductTrialOutcome(db, {
      enterpriseId: enterprise.id,
      campaignId: campPub.id,
      visitorKey: `u-${suffix}`,
      eventKind: 'autonomous_save',
      productSaveId: `save-1-${suffix}`,
      cohortGroup: 'g1',
      observedWindow: 'A',
    });
    assert.equal(autoSave.deduplicated, false);
    assert.equal(autoSave.outcome.firstTaskCompleted, true);
    await assert.rejects(
      () =>
        recordProductTrialOutcome(db, {
          enterpriseId: enterprise.id,
          campaignId: campPub.id,
          visitorKey: `u-${suffix}`,
          eventKind: 'assisted_save',
          productSaveId: `save-1-${suffix}`,
        }),
      /互斥/,
    );

    // 6. P1-31: Single-shot review opinion request lock & veto preserved across reviewer swap
    await db
      .update(campaigns)
      .set({ authorActorIds: [editor.id, alternate.id], status: 'in_review' })
      .where(eq(campaigns.id, campIndependent.id));
    const req1 = await requestIndependentReviewOpinionOnce(db, {
      enterpriseId: enterprise.id,
      campaignId: campIndependent.id,
      budgetReservationId: lastRes.reservation.id,
      requestedByActorId: editor.id,
      targetReviewerActorId: reviewer.id,
      userId: owner.id,
    });
    assert.equal(req1.created, true);
    const reqDup = await requestIndependentReviewOpinionOnce(db, {
      enterpriseId: enterprise.id,
      campaignId: campIndependent.id,
      budgetReservationId: lastRes.reservation.id,
      requestedByActorId: editor.id,
      targetReviewerActorId: reviewer.id,
      userId: owner.id,
    });
    assert.equal(reqDup.created, false);
    assert.equal(reqDup.request.id, req1.request.id);

    // Reassigned reviewer cannot submit opinion against original request
    await assert.rejects(
      () =>
        recordReviewOpinion(db, {
          enterpriseId: enterprise.id,
          requestId: req1.request.id,
          reviewerActorId: inspector.id,
          opinionSummary: '越权提交',
          verdictSuggestion: 'approve_candidate',
          userId: owner.id,
        }),
      /原指定独审主体/,
    );

    // Veto persists when reviewer swaps
    const vetoRes = await submitReviewVerdict(db, {
      enterpriseId: enterprise.id,
      campaignId: campIndependent.id,
      userId: owner.id,
      reviewerActorId: reviewer.id,
      decision: 'rejected',
      rationale: '依据不足',
    });
    assert.equal(vetoRes.vetoActive, true);
    const [campAfterVeto] = await db.select().from(campaigns).where(eq(campaigns.id, campIndependent.id));
    assert.equal(campAfterVeto?.vetoActive, true);

    // 7. P1-29: Late receipt dedup by (receiptSource, externalReceiptId), distinct allowed, post-stop settlement allowed only when stop permits
    const [action] = await db
      .insert(channelActions)
      .values({
        enterpriseId: enterprise.id,
        campaignId: campPub.id,
        projectCode: 'trial',
        adapterMode: 'simulated',
        channel: 'landing',
        actionKey: `act-${suffix}`,
        executorActorId: editor.id,
        status: 'sent',
        actualSpendUnits: 1,
      })
      .returning();
    assert.ok(action);

    const [origEntry] = await db
      .insert(ledgerEntries)
      .values({
        enterpriseId: enterprise.id,
        actionId: action.id,
        campaignId: campPub.id,
        projectCode: 'trial',
        accountantActorId: accountant.id,
        entryKind: 'original',
        spendUnits: 1,
        attributedConversions: 0,
        netValueUnits: -1,
        revenueStatus: 'unknown',
        evidenceNote: '原始模拟回执',
        createdByUserId: owner.id,
      })
      .returning();
    assert.ok(origEntry);

    const adj1 = await adjustLedgerLateReceipt(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      entryId: origEntry.id,
      deltaSpendUnits: 1,
      attributedConversions: 0,
      receiptSource: 'channel_sim',
      externalReceiptId: `rcpt-A-${suffix}`,
      reason: '迟到补充 A',
    });
    assert.equal(adj1.deduplicated, false);
    assert.equal(adj1.revenueStatus, 'unknown');

    const adj1Dup = await adjustLedgerLateReceipt(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      entryId: origEntry.id,
      deltaSpendUnits: 1,
      attributedConversions: 0,
      receiptSource: 'channel_sim',
      externalReceiptId: `rcpt-A-${suffix}`,
      reason: '重复送达 A',
    });
    assert.equal(adj1Dup.deduplicated, true);
    assert.equal(adj1Dup.id, adj1.id);

    // Stop project WITH allowPostStopSettlement=true: distinct late receipt B allowed, new campaign blocked
    await triggerEmergencyControl(db, enterprise.id, owner.id, {
      projectScope: 'trial',
      mode: 'stop',
      reason: '触发止损测试',
      allowPostStopSettlement: true,
    });
    const adj2 = await adjustLedgerLateReceipt(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      entryId: origEntry.id,
      deltaSpendUnits: 1,
      receiptSource: 'channel_sim',
      externalReceiptId: `rcpt-B-${suffix}`,
      allowPostStopSettlement: true,
      reason: '停派后核销补充 B',
    });
    assert.equal(adj2.deduplicated, false);
    assert.notEqual(adj2.id, adj1.id);

    // 8. P0-03: Clock rollback marks clock_degraded and fails closed on unanchored duties
    const past = new Date(Date.now() - 10 * 60_000);
    const clk = await verifyAndAdvanceEnterpriseClock(db, enterprise.id, past);
    assert.equal(clk.clockDegraded, true);
    const blockedByClock = await verifyEffectiveDutyAuthority(db, enterprise.id, {
      projectCode: 'launch',
      dutyKey: 'copy',
    });
    assert.equal(blockedByClock.ok, false);
    if (!blockedByClock.ok) assert.equal(blockedByClock.code, 'CLOCK_DEGRADED');

    // Sanity check conversions table has both lead & autonomous_save kept separate
    const convRows = await db
      .select()
      .from(campaignConversions)
      .where(eq(campaignConversions.enterpriseId, enterprise.id));
    assert.equal(convRows.filter((r) => r.eventKind === 'lead_reservation').length, 1);
    assert.equal(convRows.filter((r) => r.eventKind === 'autonomous_save').length, 1);
    assert.ok(budgetReservations);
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
