import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  campaigns,
  channelActions,
  createDb,
  creatorChannelAccounts,
  enterprises,
  governanceInterventions,
  loadRuntimeConfig,
  operatingCycles,
  operatingGoals,
  operatingNodes,
  projects,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-075: post-hoc interventions, external stop receipts, resource conflicts, 3-tier control, steer & tenant isolation', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req075-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: 'http://127.0.0.1:3202',
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req075-a-${suffix}@example.com`,
        password: 'Password123!',
        displayName: 'Owner A',
      },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const ownerAId = regA.json().user.id as string;
    createdUserIds.push(ownerAId);
    const cookieA = cookieHeader(regA, 'dc_user_sid');

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req075-b-${suffix}@example.com`,
        password: 'Password123!',
        displayName: 'Owner B',
      },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    createdUserIds.push(regB.json().user.id as string);
    const cookieB = cookieHeader(regB, 'dc_user_sid');

    const entARes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `REQ075 Co A ${suffix}`, slug: `req075-a-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entARes.statusCode, 201, entARes.body);
    const entAId = entARes.json().enterprise.id as string;
    createdEntIds.push(entAId);

    // Set company budget limit = 100
    await dbHandle.db
      .update(enterprises)
      .set({ companyBudgetLimit: 100 })
      .where(eq(enterprises.id, entAId));

    const [proj] = await dbHandle.db
      .select()
      .from(projects)
      .where(eq(projects.enterpriseId, entAId))
      .limit(1);
    assert.ok(proj);

    await dbHandle.db
      .update(projects)
      .set({ budgetLimit: 100 })
      .where(eq(projects.id, proj.id));

    // Create a shared channel account
    const [chAcc] = await dbHandle.db
      .insert(creatorChannelAccounts)
      .values({
        enterpriseId: entAId,
        platform: 'xiaohongshu',
        displayName: `主号-${suffix}`,
        accountHandle: `handle-${suffix}`,
        ingestTrack: 'csv_webhook',
        webhookSecretEncrypted: `enc-${suffix}`,
        webhookTokenHash: `hash-${suffix}`,
        createdByUserId: ownerAId,
      })
      .returning();
    assert.ok(chAcc);

    // Create Goal 1 (step_approval control mode) and Goal 2 sharing channel + exceeding budget 60+60 > 100
    const g1Res = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/operating-hub/goals`,
      headers: { cookie: cookieA },
      payload: {
        title: '目标 A',
        objective: '测试每步确认与干预',
        budgetCapRmb: 60,
        projectCodes: [proj.code],
        channelAccountIds: [chAcc.id],
        controlMode: 'step_approval',
      },
    });
    assert.equal(g1Res.statusCode, 201, g1Res.body);
    const goal1Id = g1Res.json().goal.id as string;

    const g2Res = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/operating-hub/goals`,
      headers: { cookie: cookieA },
      payload: {
        title: '目标 B',
        objective: '测试跨方案预算与渠道冲突',
        budgetCapRmb: 60,
        projectCodes: [proj.code],
        channelAccountIds: [chAcc.id],
        controlMode: 'checkpoint',
      },
    });
    assert.equal(g2Res.statusCode, 201, g2Res.body);
    const goal2Id = g2Res.json().goal.id as string;

    // Seed a published external channel_action linked to Goal 1's project
    const [camp] = await dbHandle.db
      .insert(campaigns)
      .values({
        enterpriseId: entAId,
        projectCode: proj.code,
        slug: `ext-${suffix}`,
        title: '外发活动',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        targetAudience: '白领',
        brief: '测试外发停止回执',
        budgetUnits: 1,
        status: 'exported',
        createdByUserId: ownerAId,
      })
      .returning();
    assert.ok(camp);

    await dbHandle.db.insert(channelActions).values({
      enterpriseId: entAId,
      campaignId: camp.id,
      projectCode: proj.code,
      adapterMode: 'manual_export',
      channel: 'xiaohongshu',
      actionKey: `act-${suffix}`,
      status: 'exported',
      publishedUrl: `https://www.xiaohongshu.com/explore/test-${suffix}`,
      actualSpendUnits: 1,
    });

    // 1. Inquiry & Suggestion must NOT change status or controlRevision
    const inqRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/operating-hub/goals/${goal1Id}/intervene`,
      headers: { cookie: cookieA },
      payload: { intent: 'inquiry', message: '目前执行到哪一步了？' },
    });
    assert.equal(inqRes.statusCode, 200, inqRes.body);
    assert.equal(inqRes.json().goalStatus, 'active');
    assert.equal(inqRes.json().controlRevision, 1);

    const sugRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/operating-hub/goals/${goal1Id}/intervene`,
      headers: { cookie: cookieA },
      payload: { intent: 'suggestion', message: '考虑先做小范围测试。' },
    });
    assert.equal(sugRes.statusCode, 200, sugRes.body);
    assert.equal(sugRes.json().goalStatus, 'active');
    assert.equal(sugRes.json().controlRevision, 1);

    // 2. Resource conflicts detection, idempotency & blocking resolution guard
    const c1 = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/resource-conflicts`,
      headers: { cookie: cookieA },
    });
    assert.equal(c1.statusCode, 200, c1.body);
    const list1 = c1.json().conflicts as Array<{ id: string; conflictType: string; severity: string }>;
    const budgetConflict = list1.find((c) => c.conflictType === 'budget_oversubscribed');
    const channelConflict = list1.find((c) => c.conflictType === 'channel_overlap');
    assert.ok(budgetConflict, 'expected budget oversubscription conflict');
    assert.ok(channelConflict, 'expected channel overlap advisory');

    // Re-running must stay deduplicated (exact same IDs)
    const c2 = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/resource-conflicts`,
      headers: { cookie: cookieA },
    });
    assert.equal(c2.json().conflicts.length, list1.length);

    // Blocking conflict cannot be manually dismissed while still oversubscribed (409)
    const resolveBlocked = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/resource-conflicts/${budgetConflict.id}/resolve`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(resolveBlocked.statusCode, 409, resolveBlocked.body);

    // Lower Goal 2 budget so total = 60 + 30 <= 100 -> budget conflict auto-resolves
    await dbHandle.db
      .update(operatingGoals)
      .set({ budgetCapRmb: 30 })
      .where(eq(operatingGoals.id, goal2Id));

    const c3 = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/resource-conflicts`,
      headers: { cookie: cookieA },
    });
    assert.ok(
      !(c3.json().conflicts as Array<{ conflictType: string }>).some(
        (c) => c.conflictType === 'budget_oversubscribed',
      ),
      'budget conflict must auto-resolve after budget reduction',
    );

    // 3. Pause generates external_unknown receipt -> blocks resume (409) -> verify -> resume succeeds
    const pauseRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/operating-hub/goals/${goal1Id}/intervene`,
      headers: { cookie: cookieA },
      payload: { intent: 'pause', message: '渠道效果偏弱先暂停核查。' },
    });
    assert.equal(pauseRes.statusCode, 200, pauseRes.body);
    assert.equal(pauseRes.json().goalStatus, 'paused');
    assert.equal(pauseRes.json().controlRevision, 2);
    assert.equal(pauseRes.json().intervention.status, 'awaiting_receipts');
    const receipts = pauseRes.json().intervention.receipts as Array<{ id: string; receiptStatus: string }>;
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0]!.receiptStatus, 'external_unknown');

    // Resume must be blocked (409) while external receipt is still unknown
    const resumeBlocked = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/operating-hub/goals/${goal1Id}/intervene`,
      headers: { cookie: cookieA },
      payload: { intent: 'resume', message: '尝试恢复' },
    });
    assert.equal(resumeBlocked.statusCode, 409, resumeBlocked.body);

    // Cross-tenant isolation check: Enterprise B cannot read or verify Enterprise A's receipt/conflicts
    const crossConflict = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/resource-conflicts`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossConflict.statusCode, 403);

    const crossVerify = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/external-receipts/${receipts[0]!.id}/verify`,
      headers: { cookie: cookieB },
      payload: { status: 'confirmed_stopped' },
    });
    assert.equal(crossVerify.statusCode, 403);

    // Verify receipt as Owner A -> intervention auto completes -> resume succeeds
    const verifyOk = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/external-receipts/${receipts[0]!.id}/verify`,
      headers: { cookie: cookieA },
      payload: { status: 'confirmed_stopped', note: '已在小红书后台下架暂停' },
    });
    assert.equal(verifyOk.statusCode, 200, verifyOk.body);
    assert.equal(verifyOk.json().interventionStatus, 'completed');

    const [intRow] = await dbHandle.db
      .select()
      .from(governanceInterventions)
      .where(eq(governanceInterventions.id, pauseRes.json().intervention.id as string))
      .limit(1);
    assert.equal(intRow?.status, 'completed');

    const resumeOk = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/operating-hub/goals/${goal1Id}/intervene`,
      headers: { cookie: cookieA },
      payload: { intent: 'resume', message: '已确认外部停止并调整策略，恢复运转' },
    });
    assert.equal(resumeOk.statusCode, 200, resumeOk.body);
    assert.equal(resumeOk.json().goalStatus, 'active');
    assert.equal(resumeOk.json().controlRevision, 3);

    // 4. Mid-run steer on a running node saves annotation cleanly with honest delivery status
    const [cycle] = await dbHandle.db
      .insert(operatingCycles)
      .values({ enterpriseId: entAId, goalId: goal1Id, cycleNo: 1, status: 'active' })
      .returning();
    const [runningNode] = await dbHandle.db
      .insert(operatingNodes)
      .values({
        enterpriseId: entAId,
        goalId: goal1Id,
        cycleId: cycle!.id,
        nodeKey: 'copy-1',
        nodeKind: 'content_creation',
        title: '撰写初稿',
        status: 'running',
      })
      .returning();

    const steerRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/operating-hub/nodes/${runningNode!.id}/steer`,
      headers: { cookie: cookieA },
      payload: { message: '语气改为更克制专业，去掉感叹号。' },
    });
    assert.equal(steerRes.statusCode, 200, steerRes.body);
    assert.ok(steerRes.json().annotationId);
    assert.equal(steerRes.json().deliveryStatus, 'saved_annotation_only');
  } finally {
    await app.close();
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    await dbHandle.close();
  }
});
