import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  createDb,
  dshChatSessionBindings,
  enterprises,
  experienceMemories,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { issueDshGatewayToken } from '@dofwd-company/governance';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { computeStableRoleRevision } from '../dsh/config.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

test('REQ-032 Phase 2: Core/Archive LRU demotion, supersedesId, 2-gram decay search, episode privacy, MCP tools & stable DSH revision', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req032-p2-test`,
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
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const pass = `Req032P2!${suffix}Aa`;
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    // 1. Register owner & mate, create enterprise
    const ownerRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `p2-owner-${suffix}@dofwd.local`, password: pass, displayName: '林Owner' },
    });
    assert.equal(ownerRes.statusCode, 201, ownerRes.body);
    const owner = ownerRes.json().user as { id: string };
    const ownerCookie = cookieHeader(ownerRes, 'dc_user_sid');
    createdUserIds.push(owner.id);

    const mateRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `p2-mate-${suffix}@dofwd.local`, password: pass, displayName: '陈Mate' },
    });
    assert.equal(mateRes.statusCode, 201, mateRes.body);
    const mate = mateRes.json().user as { id: string };
    const mateCookie = cookieHeader(mateRes, 'dc_user_sid');
    createdUserIds.push(mate.id);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerCookie },
      payload: { name: `REQ032-P2-${suffix}`, slug: `req032-p2-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const enterpriseId = entRes.json().enterprise.id as string;
    createdEntIds.push(enterpriseId);

    const inv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/invitations`,
      headers: { cookie: ownerCookie },
      payload: { kind: 'share_link', presetLabel: '成员', permissions: [], expiresInDays: 3, maxUses: 1 },
    });
    const token = String(inv.json().invitePath).split('/').pop()!;
    await app.inject({
      method: 'POST',
      url: `/api/invitations/${token}/accept`,
      headers: { cookie: mateCookie },
    });

    // 2. Test Core 20-item quota LRU demotion (approve 21 short core memories -> oldest demotes to archive)
    const createdIds: string[] = [];
    for (let i = 1; i <= 21; i++) {
      const cRes = await app.inject({
        method: 'POST',
        url: `/api/enterprises/${enterpriseId}/memories`,
        headers: { cookie: ownerCookie },
        payload: {
          category: 'marketing',
          roleKey: 'role_a04',
          title: `小红书规范 #${i}`,
          lessonText: `小红书种草规范第 ${i} 条：标题保持简洁真实。`,
          tier: 'core',
        },
      });
      assert.equal(cRes.statusCode, 201, cRes.body);
      const id = cRes.json().memory.id as string;
      createdIds.push(id);

      const aRes = await app.inject({
        method: 'POST',
        url: `/api/enterprises/${enterpriseId}/memories/${id}/approve`,
        headers: { cookie: ownerCookie },
        payload: { tier: 'core' },
      });
      assert.equal(aRes.statusCode, 200, aRes.body);
    }

    const listAll = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/memories?status=active`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(listAll.statusCode, 200);
    const listBody = listAll.json();
    assert.equal(listBody.counts.coreCount, 20);
    assert.equal(listBody.counts.archiveCount, 1);
    assert.equal(listBody.counts.totalCount, 21);

    // First memory (#1) must have been LRU-demoted to archive (NOT deleted!)
    const [firstRow] = await db
      .select()
      .from(experienceMemories)
      .where(eq(experienceMemories.id, createdIds[0]!));
    assert.equal(firstRow?.status, 'active');
    assert.equal(firstRow?.tier, 'archive');

    // 3. Test supersedesId atomic soft-revocation
    const supCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/memories`,
      headers: { cookie: ownerCookie },
      payload: {
        category: 'marketing',
        roleKey: 'role_a04',
        title: '新版小红书规范 #2',
        lessonText: '覆盖旧规范：采用第一人称实测开场。',
        tier: 'core',
        supersedesId: createdIds[1]!,
      },
    });
    assert.equal(supCreate.statusCode, 201);
    const supId = supCreate.json().memory.id as string;
    const supApprove = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/memories/${supId}/approve`,
      headers: { cookie: ownerCookie },
      payload: {},
    });
    assert.equal(supApprove.statusCode, 200);

    const [oldRow] = await db
      .select()
      .from(experienceMemories)
      .where(eq(experienceMemories.id, createdIds[1]!));
    assert.equal(oldRow?.status, 'revoked');
    assert.equal(oldRow?.revokedReason, '被新经验覆盖');

    // 4. Test manual tier toggle (archive -> core)
    const toggleRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${enterpriseId}/memories/${createdIds[0]!}/tier`,
      headers: { cookie: ownerCookie },
      payload: { tier: 'core' },
    });
    assert.equal(toggleRes.statusCode, 200, toggleRes.body);
    assert.equal(toggleRes.json().memory.tier, 'core');
    assert.ok(toggleRes.json().demotedIds.length >= 1);

    // 5. Group /compact auto-saves a group episode
    const roomsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/chat/rooms`,
      headers: { cookie: ownerCookie },
    });
    const hqRoomId = roomsRes.json().channels[0].id as string;
    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/chat/rooms/${hqRoomId}/messages`,
      headers: { cookie: ownerCookie },
      payload: { content: '第一轮决定聚焦小红书与知乎。' },
    });
    const compactRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/chat/rooms/${hqRoomId}/messages`,
      headers: { cookie: ownerCookie },
      payload: { content: '/compact', syncAi: true },
    });
    assert.equal(compactRes.statusCode, 201);

    // 6. Test dm_ai private episode privacy isolation + MCP tools
    const dmAiRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/chat/rooms`,
      headers: { cookie: ownerCookie },
      payload: { kind: 'dm_ai', dmAiRoleKey: 'role_a07' },
    });
    const dmAiId = dmAiRes.json().room.id as string;
    const dmSid = `p2-dm-${suffix}`;
    const grpSid = `p2-grp-${suffix}`;

    await db.insert(dshChatSessionBindings).values([
      {
        enterpriseId,
        roomId: dmAiId,
        roomKind: 'dm_ai',
        roleKey: 'role_a07',
        ownerUserId: owner.id,
        lastActorUserId: owner.id,
        dshSessionId: dmSid,
        status: 'active',
        sequenceNo: 1,
      },
      {
        enterpriseId,
        roomId: hqRoomId,
        roomKind: 'channel',
        roleKey: 'role_a07',
        ownerUserId: null,
        lastActorUserId: owner.id,
        dshSessionId: grpSid,
        status: 'active',
        sequenceNo: 1,
      },
    ]);

    const { token: gwToken } = await issueDshGatewayToken(db, {
      enterpriseId,
      instanceId: `inst-p2-${suffix}`,
    });

    // Save private dm_ai episode via MCP
    const saveEpRes = await app.inject({
      method: 'POST',
      url: '/api/dsh/mcp',
      headers: { authorization: `Bearer ${gwToken}`, 'x-dofwd-session-id': dmSid },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'company_save_episode',
          arguments: {
            topic: '私密定价推演',
            summary: '仅发起人可见的私密测试结论：先观察首月留资成本。',
          },
        },
      },
    });
    assert.equal(saveEpRes.statusCode, 200, saveEpRes.body);
    const savedEp = JSON.parse(saveEpRes.json().result.content[0].text).episode as { id: string; scope: string };
    assert.equal(savedEp.scope, 'dm_ai');

    // Group MCP session must see group episode, NOT private dm_ai episode!
    const grpSearchRes = await app.inject({
      method: 'POST',
      url: '/api/dsh/mcp',
      headers: { authorization: `Bearer ${gwToken}`, 'x-dofwd-session-id': grpSid },
      payload: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'company_search_episodes', arguments: { query: '私密' } },
      },
    });
    assert.equal(grpSearchRes.statusCode, 200);
    const grpEps = JSON.parse(grpSearchRes.json().result.content[0].text).episodes as Array<{ id: string }>;
    assert.equal(grpEps.some((e) => e.id === savedEp.id), false);

    // Member B must NOT see or archive owner's private dm_ai episode
    const mateEps = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/memory-episodes`,
      headers: { cookie: mateCookie },
    });
    assert.equal(mateEps.statusCode, 200);
    const mateList = mateEps.json().episodes as Array<{ id: string; scope: string }>;
    assert.equal(mateList.some((e) => e.id === savedEp.id), false);
    assert.ok(mateList.some((e) => e.scope === 'group'));

    const mateDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${enterpriseId}/memory-episodes/${savedEp.id}`,
      headers: { cookie: mateCookie },
    });
    assert.equal(mateDel.statusCode, 403);

    // MCP company_search_memories with Chinese 2-gram query returns ranked matches & updates lastAccessedAt
    const memSearch = await app.inject({
      method: 'POST',
      url: '/api/dsh/mcp',
      headers: { authorization: `Bearer ${gwToken}`, 'x-dofwd-session-id': dmSid },
      payload: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'company_search_memories',
          arguments: { roleKey: 'role_a04', query: '小红书 实测', limit: 5 },
        },
      },
    });
    assert.equal(memSearch.statusCode, 200);
    const memSearchOut = JSON.parse(memSearch.json().result.content[0].text) as {
      memories: Array<{ id: string; title: string }>;
    };
    assert.ok(memSearchOut.memories.length >= 1);
    assert.equal(memSearchOut.memories[0]!.id, supId);

    // 7. computeStableRoleRevision must stay invariant when dynamic coreMemories/episodes change
    const revBase = computeStableRoleRevision({
      enterpriseId,
      gatewayBaseUrl: 'http://127.0.0.1:3202',
      models: [],
      productProfileSummary: '产品档案 A',
    });
    const revWithMemories = computeStableRoleRevision({
      enterpriseId,
      gatewayBaseUrl: 'http://127.0.0.1:3202',
      models: [],
      productProfileSummary: '产品档案 A',
      coreMemoriesByRole: { role_a07: [{ title: '新核心记忆', lessonText: '动态变更内容' }] },
      recentGroupEpisodes: [{ topic: '新情景摘要', summary: '不应该影响会话稳定性' }],
    });
    assert.equal(revBase, revWithMemories);
  } finally {
    await app.close();
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    await dbHandle.close();
  }
});
