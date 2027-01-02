import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  createDb,
  enterprises,
  experienceMemories,
  loadRuntimeConfig,
  operatingCycles,
  operatingNodeReviews,
  operatingNodes,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { proposeCyclePlan } from '@dofwd-company/governance';
import { inArray } from 'drizzle-orm';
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

test('REQ-076: topic backlog queue, cycle decision snapshot, factual workforce profiles & tenant isolation', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req076-test`,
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
        email: `req076-a-${suffix}@example.com`,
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
        email: `req076-b-${suffix}@example.com`,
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
      payload: { name: `REQ076 Co A ${suffix}`, slug: `req076-a-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entARes.statusCode, 201, entARes.body);
    const entAId = entARes.json().enterprise.id as string;
    createdEntIds.push(entAId);

    const gRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/operating-hub/goals`,
      headers: { cookie: cookieA },
      payload: {
        title: '小红书选题测试目标',
        objective: '验证选题池、决策快照与员工真实档案',
        budgetCapRmb: 120,
      },
    });
    assert.equal(gRes.statusCode, 201, gRes.body);
    const goalId = gRes.json().goal.id as string;

    // 1. Backlog CRUD & priority sorting
    const lowRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/operating-hub/goals/${goalId}/backlog`,
      headers: { cookie: cookieA },
      payload: { title: '备选选题：周末随笔', priority: 'low' },
    });
    assert.equal(lowRes.statusCode, 201, lowRes.body);
    const lowId = lowRes.json().item.id as string;

    const highRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/operating-hub/goals/${goalId}/backlog`,
      headers: { cookie: cookieA },
      payload: { title: '高优选题：多AI接力对比', priority: 'high', channel: 'xiaohongshu' },
    });
    assert.equal(highRes.statusCode, 201, highRes.body);
    const highId = highRes.json().item.id as string;

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/operating-hub/goals/${goalId}/backlog`,
      headers: { cookie: cookieA },
    });
    assert.equal(listRes.statusCode, 200, listRes.body);
    const items = listRes.json().items as Array<{ id: string; priority: string }>;
    assert.equal(items.length, 2);
    assert.equal(items[0]!.id, highId, 'high priority item must sort first');

    // Tenant isolation check
    const crossList = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/operating-hub/goals/${goalId}/backlog`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossList.statusCode, 403);

    const crossProfiles = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/operating-hub/workforce-profiles`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossProfiles.statusCode, 403);

    // 2. proposeCyclePlan persists real decisionSnapshotJson referencing queued backlog
    const [cycle] = await dbHandle.db
      .insert(operatingCycles)
      .values({ enterpriseId: entAId, goalId, cycleNo: 1, status: 'active', planVersion: 1 })
      .returning();
    assert.ok(cycle);

    const planRes = await proposeCyclePlan(dbHandle.db, entAId, ownerAId, {
      goalId,
      cycleId: cycle.id,
      expectedPlanVersion: 1,
      summary: '首轮测试规划',
      reason: '围绕高优选题安排调研与创作',
      nodes: [
        {
          nodeKey: 'copy-a',
          nodeKind: 'content_creation',
          title: '撰写多AI接力对比稿',
          description: '围绕高优选题输出小红书图文初稿',
          ownerRoleKey: 'role_a04',
          dependsOn: [],
          inputContext: {},
        },
      ],
    });
    const snap = planRes.cycle.decisionSnapshotJson;
    assert.ok(snap, 'expected decisionSnapshotJson to be saved');
    assert.equal(snap.budgetCapRmb, 120);
    assert.equal(snap.remainingRmb, 120);
    assert.ok(snap.queuedBacklogTitles.includes('高优选题：多AI接力对比'));

    // Update & delete backlog item
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entAId}/operating-hub/backlog/${highId}`,
      headers: { cookie: cookieA },
      payload: { status: 'consumed' },
    });
    assert.equal(patchRes.statusCode, 200, patchRes.body);
    assert.equal(patchRes.json().item.status, 'consumed');

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entAId}/operating-hub/backlog/${lowId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(delRes.statusCode, 200, delRes.body);

    // 3. Factual workforce profiles: exact avg QA score & strictly null when unscored
    const [nodeA04] = await dbHandle.db
      .insert(operatingNodes)
      .values({
        enterpriseId: entAId,
        goalId,
        cycleId: cycle.id,
        nodeKey: 'qa-target',
        nodeKind: 'content_creation',
        title: '视觉定稿',
        ownerRoleKey: 'role_a04',
        status: 'completed',
      })
      .returning();

    await dbHandle.db.insert(operatingNodeReviews).values([
      {
        enterpriseId: entAId,
        goalId,
        cycleId: cycle.id,
        nodeId: nodeA04!.id,
        roundNo: 1,
        verdict: 'approved',
        score: 88,
      },
      {
        enterpriseId: entAId,
        goalId,
        cycleId: cycle.id,
        nodeId: nodeA04!.id,
        roundNo: 2,
        verdict: 'approved',
        score: 92,
      },
    ]);

    await dbHandle.db.insert(experienceMemories).values({
      enterpriseId: entAId,
      roleKey: 'role_a04',
      category: 'marketing',
      title: '首图留白经验',
      lessonText: '标题不超过 12 字时阅读完成率更高。',
      status: 'approved',
      createdByUserId: ownerAId,
    });

    const profRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/operating-hub/workforce-profiles`,
      headers: { cookie: cookieA },
    });
    assert.equal(profRes.statusCode, 200, profRes.body);
    const profiles = profRes.json().profiles as Array<{
      roleKey: string;
      avgQaScore: number | null;
      qaReviewCount: number;
      approvedMemoryCount: number;
      capabilityPacks: Array<{ capabilityId: string }>;
    }>;

    const a04 = profiles.find((p) => p.roleKey === 'role_a04');
    assert.ok(a04);
    assert.equal(a04.qaReviewCount, 2);
    assert.equal(a04.avgQaScore, 90);
    assert.equal(a04.approvedMemoryCount, 1);
    assert.equal(a04.capabilityPacks.length, 2);

    const a03 = profiles.find((p) => p.roleKey === 'role_a03');
    assert.ok(a03);
    assert.equal(a03.avgQaScore, null, 'unscored role must strictly return null');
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
