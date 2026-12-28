import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  budgetReservations,
  createDb,
  enterprises,
  evidenceFiles,
  loadRuntimeConfig,
  roleBindings,
  runMigrations,
  users,
  workflowTasks,
} from '@dofwd-company/db';
import {
  claimTaskLease,
  commitDrafts,
  completeTaskLease,
  createCampaign,
  createEvidenceItem,
  enqueueOrGetTask,
  failTaskLease,
  initializeEnterpriseWithTemplate,
  reserveBudget,
  saveTaskStepResult,
  triggerEmergencyControl,
} from '@dofwd-company/governance';
import { and, eq, inArray } from 'drizzle-orm';
import { StorageService } from '../services/s3.js';

test('REQ-047 P2-04: real PG + S3 takeover, lease fencing across stale Worker A, restart, reschedule, stop & zero double spend', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });
  const suffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];
  const uploadedS3Keys: string[] = [];

  try {
    const [owner] = await db
      .insert(users)
      .values({
        email: `req047-p204-${suffix}@test.local`,
        passwordHash: 'test-hash',
        displayName: 'P204 Owner',
      })
      .returning();
    assert.ok(owner);
    createdUserIds.push(owner.id);

    const enterprise = await initializeEnterpriseWithTemplate(db, {
      name: `P204 Storage ${suffix}`,
      slug: `p204-${suffix}`,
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

    const camp = await createCampaign(db, {
      enterpriseId: enterprise.id,
      userId: owner.id,
      projectCode: 'launch',
      slug: `p204-camp-${suffix}`,
      title: 'P204 Lease Fencing Campaign',
      channel: 'search',
      adapterMode: 'simulated',
      targetAudience: '团队',
      brief: '验证接管后防双写与预算守恒',
      citedEvidenceIds: [],
      budgetUnits: 1,
    });

    // 1. Reserve budget twice with same taskKey -> zero duplicate reservation
    const taskKey = `p204-task-${suffix}`;
    const r1 = await reserveBudget(db, {
      enterpriseId: enterprise.id,
      projectCode: 'launch',
      taskKey,
      units: 1,
      createdById: owner.id,
    });
    const r2 = await reserveBudget(db, {
      enterpriseId: enterprise.id,
      projectCode: 'launch',
      taskKey,
      units: 1,
      createdById: owner.id,
    });
    assert.equal(r1.reservation.id, r2.reservation.id);
    assert.equal(r2.idempotent, true);

    const resRows = await db
      .select()
      .from(budgetReservations)
      .where(and(eq(budgetReservations.enterpriseId, enterprise.id), eq(budgetReservations.taskKey, taskKey)));
    assert.equal(resRows.length, 1);

    // 2. Upload artifact to real SeaweedFS S3 & link PG evidence_files row
    const payload = Buffer.from(`p204-evidence-${suffix}`, 'utf8');
    const sha256 = createHash('sha256').update(payload).digest('hex');
    const objectKey = `enterprises/${enterprise.id}/p204/${suffix}.txt`;
    await storage.putObject({
      key: objectKey,
      body: payload,
      contentType: 'text/plain',
      sha256,
    });
    uploadedS3Keys.push(objectKey);

    const ev = await createEvidenceItem(db, {
      enterpriseId: enterprise.id,
      projectCode: 'launch',
      code: `EV-P204-${suffix}`,
      title: 'S3 接管一致性校验文件',
      claimText: 'PG 与 S3 摘要一致',
      sourceType: 'asset',
      userId: owner.id,
    });
    await db.insert(evidenceFiles).values({
      enterpriseId: enterprise.id,
      evidenceItemId: ev.id,
      filename: `${suffix}.txt`,
      mimeType: 'text/plain',
      sizeBytes: payload.byteLength,
      objectKey,
      sha256,
      uploadedByUserId: owner.id,
    });

    // 3. Worker A claims task (generation=1), saves step 1, then crashes / stalls past lease
    const t0 = new Date('2026-12-27T02:00:00Z');
    const enq = await enqueueOrGetTask(db, {
      enterpriseId: enterprise.id,
      campaignId: camp.id,
      projectCode: 'launch',
      taskType: 'campaign_flow',
      dedupKey: taskKey,
      userId: owner.id,
      maxAttempts: 3,
    });
    const enqDup = await enqueueOrGetTask(db, {
      enterpriseId: enterprise.id,
      campaignId: camp.id,
      projectCode: 'launch',
      taskType: 'campaign_flow',
      dedupKey: taskKey,
      userId: owner.id,
      maxAttempts: 3,
    });
    assert.equal(enq.created, true);
    assert.equal(enqDup.created, false);
    assert.equal(enq.task.id, enqDup.task.id);

    const leaseA = await claimTaskLease(db, {
      enterpriseId: enterprise.id,
      taskId: enq.task.id,
      leaseOwner: 'worker-A',
      leaseMs: 10_000,
      now: t0,
    });
    assert.equal(leaseA.generation, 1);

    await saveTaskStepResult(db, {
      enterpriseId: enterprise.id,
      taskId: enq.task.id,
      leaseOwner: 'worker-A',
      generation: leaseA.generation,
      stepKey: 'step1_positioning',
      stepValue: { ok: true, objectKey, sha256 },
      now: new Date(t0.getTime() + 1_000),
    });

    // 4. Worker B tries early takeover -> MUST be rejected while lease A is live
    await assert.rejects(
      () =>
        claimTaskLease(db, {
          enterpriseId: enterprise.id,
          taskId: enq.task.id,
          leaseOwner: 'worker-B',
          leaseMs: 10_000,
          now: new Date(t0.getTime() + 5_000),
        }),
    );

    // 5. Lease A expires -> Worker B takes over (generation=2) & preserves step1 checkpoint
    const tAfterExpiry = new Date(t0.getTime() + 15_000);
    const leaseB = await claimTaskLease(db, {
      enterpriseId: enterprise.id,
      taskId: enq.task.id,
      leaseOwner: 'worker-B',
      leaseMs: 30_000,
      now: tAfterExpiry,
    });
    assert.equal(leaseB.generation, 2);
    assert.deepEqual((leaseB.stepStateJson as Record<string, unknown>).step1_positioning, {
      ok: true,
      objectKey,
      sha256,
    });

    // 6. Stale Worker A wakes up and attempts to write/complete/fail -> MUST all fail (fencing token!)
    await assert.rejects(() =>
      saveTaskStepResult(db, {
        enterpriseId: enterprise.id,
        taskId: enq.task.id,
        leaseOwner: 'worker-A',
        generation: leaseA.generation,
        stepKey: 'step2_copy',
        stepValue: { staleWrite: true },
        now: new Date(tAfterExpiry.getTime() + 1_000),
      }),
    );
    await assert.rejects(() =>
      completeTaskLease(db, {
        enterpriseId: enterprise.id,
        taskId: enq.task.id,
        leaseOwner: 'worker-A',
        generation: leaseA.generation,
        now: new Date(tAfterExpiry.getTime() + 1_000),
      }),
    );
    await assert.rejects(() =>
      failTaskLease(db, {
        enterpriseId: enterprise.id,
        taskId: enq.task.id,
        leaseOwner: 'worker-A',
        generation: leaseA.generation,
        errorMessage: 'stale failure',
        now: new Date(tAfterExpiry.getTime() + 1_000),
      }),
    );

    // 7. Worker B writes step2 and fails transiently -> single-item reschedule (queued -> worker-C completes)
    await saveTaskStepResult(db, {
      enterpriseId: enterprise.id,
      taskId: enq.task.id,
      leaseOwner: 'worker-B',
      generation: leaseB.generation,
      stepKey: 'step2_copy',
      stepValue: { ok: true, owner: 'worker-B' },
      now: new Date(tAfterExpiry.getTime() + 2_000),
    });
    const rescheduled = await failTaskLease(db, {
      enterpriseId: enterprise.id,
      taskId: enq.task.id,
      leaseOwner: 'worker-B',
      generation: leaseB.generation,
      errorMessage: 'simulated transient timeout',
      now: new Date(tAfterExpiry.getTime() + 3_000),
    });
    assert.equal(rescheduled.status, 'queued');

    const leaseC = await claimTaskLease(db, {
      enterpriseId: enterprise.id,
      taskId: enq.task.id,
      leaseOwner: 'worker-C',
      leaseMs: 30_000,
      now: new Date(tAfterExpiry.getTime() + 5_000),
    });
    assert.equal(leaseC.generation, 3);
    const done = await completeTaskLease(db, {
      enterpriseId: enterprise.id,
      taskId: enq.task.id,
      leaseOwner: 'worker-C',
      generation: leaseC.generation,
      now: new Date(tAfterExpiry.getTime() + 6_000),
    });
    assert.equal(done.status, 'succeeded');

    // Verify stale state never overwrote step2
    const [finalTask] = await db.select().from(workflowTasks).where(eq(workflowTasks.id, enq.task.id));
    assert.deepEqual((finalTask?.stepStateJson as Record<string, unknown>).step2_copy, {
      ok: true,
      owner: 'worker-B',
    });

    // 8. Verify S3 object digest matches PG evidence_files metadata
    const downloaded = await storage.getObjectBuffer(objectKey);
    const downloadedSha = createHash('sha256').update(downloaded.buffer).digest('hex');
    assert.equal(downloadedSha, sha256);

    // 9. Emergency stop blocks new reservations after takeover
    await triggerEmergencyControl(db, enterprise.id, owner.id, {
      projectScope: 'launch',
      mode: 'stop',
      reason: 'P2-04 止损验证',
    });
    await assert.rejects(() =>
      reserveBudget(db, {
        enterpriseId: enterprise.id,
        projectCode: 'launch',
        taskKey: `after-stop-${suffix}`,
        units: 1,
        createdById: owner.id,
      }),
    );
  } finally {
    for (const key of uploadedS3Keys) {
      await storage.deleteObject(key).catch(() => {});
    }
    storage.destroy();
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await dbHandle.close();
  }
});
