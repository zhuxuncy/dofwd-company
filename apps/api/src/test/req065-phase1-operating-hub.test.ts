import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  campaigns,
  channelContentItems,
  channelMetricSnapshots,
  createDb,
  creatorChannelAccounts,
  enterpriseMemberships,
  enterprises,
  loadRuntimeConfig,
  modelProviders,
  modelRequests,
  projects,
  users,
} from '@dofwd-company/db';
import { eq } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function extractCookie(headers: Record<string, unknown>): string {
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return String(list.find((item) => String(item).startsWith('dc_user_sid=')) ?? '').split(';')[0]!;
}

test('REQ-065 Phase 1: operating-hub dashboard aggregation, core 11/11 health, goal CRUD and isolation', async () => {
  const config = loadRuntimeConfig();
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req065-test`,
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
    gatewayUrl: `http://127.0.0.1:${config.gatewayPort}`,
    runtimeMeta: { apiPort: config.apiPort, gatewayPort: config.gatewayPort, s3Bucket: config.s3Bucket },
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 6);
  const createdEntIds: string[] = [];
  const createdUserIds: string[] = [];

  try {
    // Register owner, member, and outsider (for cross-enterprise checks)
    const regOwner = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req065-owner-${suffix}@dofwd.local`,
        password: `Req065!${suffix}Aa`,
        displayName: 'REQ065 Owner',
      },
    });
    assert.equal(regOwner.statusCode, 201);
    const ownerCookie = extractCookie(regOwner.headers);
    const ownerId = regOwner.json().user.id as string;
    createdUserIds.push(ownerId);

    const regMember = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req065-member-${suffix}@dofwd.local`,
        password: `Req065!${suffix}Bb`,
        displayName: 'REQ065 Member',
      },
    });
    assert.equal(regMember.statusCode, 201);
    const memberCookie = extractCookie(regMember.headers);
    const memberId = regMember.json().user.id as string;
    createdUserIds.push(memberId);

    const regOther = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req065-other-${suffix}@dofwd.local`,
        password: `Req065!${suffix}Cc`,
        displayName: 'REQ065 Other',
      },
    });
    assert.equal(regOther.statusCode, 201);
    const otherCookie = extractCookie(regOther.headers);
    const otherId = regOther.json().user.id as string;
    createdUserIds.push(otherId);

    // Create Enterprise A and Enterprise B
    const entARes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerCookie },
      payload: { name: `REQ065 Co A ${suffix}`, slug: `req065-a-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entARes.statusCode, 201);
    const entA = entARes.json().enterprise.id as string;
    createdEntIds.push(entA);

    const entBRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: otherCookie },
      payload: { name: `REQ065 Co B ${suffix}`, slug: `req065-b-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entBRes.statusCode, 201);
    const entB = entBRes.json().enterprise.id as string;
    createdEntIds.push(entB);

    // Add member user to Enterprise A as read-only member
    await db.insert(enterpriseMemberships).values({
      enterpriseId: entA,
      userId: memberId,
      role: 'member',
    });

    // Activate recommended nine-role core team (11 core duties active, optional T01 vacant)
    const actRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA}/control/activate-recommended`,
      headers: { cookie: ownerCookie },
      payload: {},
    });
    assert.equal(actRes.statusCode, 200);

    // 1. Empty enterprise dashboard: honest disconnected funnel & zero false alarm for T01
    const emptyDashRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entA}/operating-hub/dashboard`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(emptyDashRes.statusCode, 200);
    const emptyDash = emptyDashRes.json();
    assert.equal(emptyDash.productFunnel.connected, false);
    assert.equal(emptyDash.productFunnel.summary, null);
    assert.equal(emptyDash.governanceHealth.coreTotalCount, 11);
    assert.equal(emptyDash.governanceHealth.coreActiveCount, 11);
    assert.equal(emptyDash.governanceHealth.optionalTotalCount, 1);
    assert.equal(emptyDash.governanceHealth.hasCoreIssue, false);

    // 2. Seed real channel, content item, campaigns, and model spend
    const [projA] = await db.select().from(projects).where(eq(projects.enterpriseId, entA)).limit(1);
    const [projB] = await db.select().from(projects).where(eq(projects.enterpriseId, entB)).limit(1);
    assert.ok(projA && projB);

    const now = new Date();
    const todayDate = now.toISOString().slice(0, 10);

    const [channelA] = await db
      .insert(creatorChannelAccounts)
      .values({
        enterpriseId: entA,
        platform: 'xiaohongshu',
        displayName: 'AIRumo 小红书主号',
        ingestTrack: 'csv_webhook',
        status: 'active',
        webhookSecretEncrypted: 'enc-secret',
        webhookTokenHash: `hash-${suffix}`,
        lastSyncAt: now,
        createdByUserId: ownerId,
      })
      .returning();

    const [channelB] = await db
      .insert(creatorChannelAccounts)
      .values({
        enterpriseId: entB,
        platform: 'xiaohongshu',
        displayName: 'Other Ent Channel',
        ingestTrack: 'csv_webhook',
        status: 'active',
        webhookSecretEncrypted: 'enc-secret-b',
        webhookTokenHash: `hash-b-${suffix}`,
        lastSyncAt: now,
        createdByUserId: otherId,
      })
      .returning();

    await db.insert(channelMetricSnapshots).values({
      enterpriseId: entA,
      accountId: channelA!.id,
      platform: 'xiaohongshu',
      snapshotDate: todayDate,
      followers: 1250,
      views: 8400,
      likes: 320,
      bookmarks: 180,
      comments: 45,
      shares: 15,
      source: 'webhook',
    });

    await db.insert(channelContentItems).values({
      enterpriseId: entA,
      accountId: channelA!.id,
      platform: 'xiaohongshu',
      externalContentId: `note-${suffix}`,
      title: '职场痛点实测',
      views: 3000,
      likes: 120,
      bookmarks: 80,
      comments: 10,
      shares: 5,
      source: 'webhook',
    });

    await db.insert(campaigns).values([
      {
        enterpriseId: entA,
        projectCode: projA.code,
        slug: `req065-draft-${suffix}`,
        title: '草稿活动',
        channel: 'xiaohongshu',
        adapterMode: 'manual',
        targetAudience: '职场新人',
        brief: '测试草稿',
        status: 'draft',
        createdByUserId: ownerId,
      },
      {
        enterpriseId: entA,
        projectCode: projA.code,
        slug: `req065-pub-${suffix}`,
        title: '已发活动',
        channel: 'xiaohongshu',
        adapterMode: 'manual',
        targetAudience: '职场新人',
        brief: '测试已发布',
        status: 'published',
        createdByUserId: ownerId,
      },
      {
        enterpriseId: entA,
        projectCode: projA.code,
        slug: `req065-rev-${suffix}`,
        title: '待审活动',
        channel: 'xiaohongshu',
        adapterMode: 'manual',
        targetAudience: '职场新人',
        brief: '测试待审',
        status: 'in_review',
        createdByUserId: ownerId,
      },
    ]);

    const [provider] = await db
      .insert(modelProviders)
      .values({
        scope: 'enterprise',
        enterpriseId: entA,
        providerKind: 'openai_compatible',
        vendor: 'custom',
        name: `REQ065 Mock Provider ${suffix}`,
        defaultModel: 'mock-model',
        createdById: ownerId,
      })
      .returning();

    await db.insert(modelRequests).values({
      enterpriseId: entA,
      providerId: provider!.id,
      userId: ownerId,
      requestId: `req065-spend-${suffix}`,
      purpose: 'chat',
      model: 'mock-model',
      status: 'succeeded',
      inputTokens: 1000,
      outputTokens: 500,
      costMicroCny: 2_500_000, // ¥2.50
    });

    // Verify aggregated dashboard numbers
    const dashRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entA}/operating-hub/dashboard`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(dashRes.statusCode, 200);
    const dash = dashRes.json();
    assert.equal(dash.channels.accountCount, 1);
    assert.equal(dash.channels.totalFollowers, 1250);
    assert.equal(dash.channels.totalViews, 8400);
    assert.equal(dash.channels.totalEngagements, 320 + 180 + 45 + 15);
    assert.equal(dash.channels.syncedContentCount, 1);
    assert.ok(dash.channels.lastSyncAt);
    assert.equal(dash.channels.stale, false);
    assert.equal(dash.content.total, 3);
    assert.equal(dash.content.draft, 1);
    assert.equal(dash.content.published, 1);
    assert.equal(dash.content.inReview, 1);
    assert.equal(dash.modelSpend.monthCostCny, 2.5);
    assert.equal(dash.modelSpend.monthRequestCount, 1);
    assert.equal(dash.todos.pendingPublishCampaigns, 1);
    assert.equal(dash.todos.total, 1);

    // 3. Reject cross-enterprise projectCode / channelAccountId references (400)
    const badProjRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA}/operating-hub/goals`,
      headers: { cookie: ownerCookie },
      payload: {
        title: '非法项目测试',
        objective: '尝试绑定其他企业的项目编码',
        projectCodes: ['non-existent-project-code'],
      },
    });
    assert.equal(badProjRes.statusCode, 400);

    const badChRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA}/operating-hub/goals`,
      headers: { cookie: ownerCookie },
      payload: {
        title: '非法渠道测试',
        objective: '尝试绑定其他企业的渠道账号',
        channelAccountIds: [channelB!.id],
      },
    });
    assert.equal(badChRes.statusCode, 400);

    // 4. Member can read dashboard & goals, cannot create or update (403)
    const memberCreateRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA}/operating-hub/goals`,
      headers: { cookie: memberCookie },
      payload: {
        title: '只读成员尝试创建',
        objective: '应被拒绝并返回 403',
      },
    });
    assert.equal(memberCreateRes.statusCode, 403);

    // 5. Full goal CRUD flow
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA}/operating-hub/goals`,
      headers: { cookie: ownerCookie },
      payload: {
        title: '小红书 30 天拉新计划',
        objective: '每周产出 3 篇职场痛点图文，围绕真实同步数据复盘优化。',
        kpis: [{ metric: '每周发布', target: '3', unit: '篇' }],
        projectCodes: [projA.code],
        channelAccountIds: [channelA!.id],
        budgetCapRmb: 150,
        reviewIntervalDays: 7,
        controlMode: 'checkpoint',
        principles: ['优先职场真实痛点场景'],
      },
    });
    assert.equal(createRes.statusCode, 201);
    const createdGoal = createRes.json().goal;
    const goalId = createdGoal.id as string;
    assert.equal(createdGoal.controlMode, 'checkpoint');
    assert.equal(createdGoal.budgetCapRmb, 150);
    assert.deepEqual(createdGoal.principlesJson, ['优先职场真实痛点场景']);

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entA}/operating-hub/goals`,
      headers: { cookie: memberCookie },
    });
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.json().goals.length, 1);

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entA}/operating-hub/goals/${goalId}`,
      headers: { cookie: memberCookie },
    });
    assert.equal(detailRes.statusCode, 200);
    assert.equal(detailRes.json().goal.id, goalId);

    const memberPatchRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entA}/operating-hub/goals/${goalId}`,
      headers: { cookie: memberCookie },
      payload: { status: 'paused' },
    });
    assert.equal(memberPatchRes.statusCode, 403);

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entA}/operating-hub/goals/${goalId}`,
      headers: { cookie: ownerCookie },
      payload: {
        status: 'paused',
        controlMode: 'async_auto',
        budgetCapRmb: 300,
        principles: ['优先职场真实痛点场景', '避免夸大效果承诺'],
      },
    });
    assert.equal(patchRes.statusCode, 200);
    assert.equal(patchRes.json().goal.status, 'paused');
    assert.equal(patchRes.json().goal.controlMode, 'async_auto');
    assert.equal(patchRes.json().goal.budgetCapRmb, 300);
    assert.equal(patchRes.json().goal.principlesJson.length, 2);

    // 6. Cross-enterprise isolation (403 on Enterprise A endpoints, 404 on Ent B reading Ent A goal)
    const crossListRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entA}/operating-hub/goals`,
      headers: { cookie: otherCookie },
    });
    assert.equal(crossListRes.statusCode, 403);

    const crossGoalRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entB}/operating-hub/goals/${goalId}`,
      headers: { cookie: otherCookie },
    });
    assert.equal(crossGoalRes.statusCode, 404);
  } finally {
    await app.close();
    for (const entId of createdEntIds) {
      await db.delete(enterprises).where(eq(enterprises.id, entId));
    }
    for (const userId of createdUserIds) {
      await db.delete(users).where(eq(users.id, userId));
    }
    await redis.close();
    await dbHandle.close();
  }
});
