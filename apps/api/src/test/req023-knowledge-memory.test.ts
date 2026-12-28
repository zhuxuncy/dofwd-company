import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  auditLogs,
  createDb,
  deriveGatewayInternalToken,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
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

test('REQ-023 integration: L1 principles, L3 knowledge isolation/archive, L4 candidate->active->quarantined cascade, rewrite isolation & analytics extraction', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl); // idempotency check for 0015

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req023-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const internalToken = deriveGatewayInternalToken(config.sessionSecret);
  const gatewayModuleUrl = pathToFileURL(
    resolve(config.repoRoot, 'apps/model-gateway/dist/server.js'),
  ).href;
  const { buildGatewayServer } = (await import(gatewayModuleUrl)) as {
    buildGatewayServer: (opts: {
      db: typeof dbHandle.db;
      masterKeyHex: string;
      internalToken: string;
    }) => Server;
  };
  const gateway = buildGatewayServer({
    db: dbHandle.db,
    masterKeyHex: config.gatewayMasterKey,
    internalToken,
  });
  await new Promise<void>((resolveListen) => gateway.listen(0, '127.0.0.1', resolveListen));
  const gwPort = (gateway.address() as AddressInfo).port;

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: `http://127.0.0.1:${gwPort}`,
    registrationMode: 'open',
    runtimeMeta: { apiPort: 0, gatewayPort: gwPort, s3Bucket: config.s3Bucket },
  });

  const suffix = randomUUID().slice(0, 6);
  const pass = 'StrongPass123!';
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const regOwner = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `req023-owner-${suffix}@test.local`, displayName: '甲主理人', password: pass },
    });
    createdUserIds.push(regOwner.json().user.id as string);
    const ownerCookie = cookieHeader(regOwner, 'dc_user_sid');

    const regOther = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `req023-other-${suffix}@test.local`, displayName: '乙他司', password: pass },
    });
    createdUserIds.push(regOther.json().user.id as string);
    const otherCookie = cookieHeader(regOther, 'dc_user_sid');

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerCookie },
      payload: {
        name: 'REQ023 知识记忆验收公司',
        slug: `req023-${suffix}`,
        template: 'robot-marketing',
        autoActivateTeam: true,
        productPreset: 'airumo',
      },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    // 1. L1 operating principles seeded by AIRumo preset and editable
    const profGet = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/product-profile`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(profGet.statusCode, 200);
    assert.ok(Array.isArray(profGet.json().profile.operatingPrinciples));
    assert.ok(profGet.json().profile.operatingPrinciples.length >= 2);

    // 2. L3 knowledge docs CRUD + archive + cross-enterprise 403
    const kCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/knowledge`,
      headers: { cookie: ownerCookie },
      payload: {
        title: 'AIRumo 小红书独家句式库',
        category: 'channel_rule',
        summary: '验证 L3 召回与归档',
        content: '标题突出“以前切3个窗口，现在1个空间搞定”。',
        roleKeys: ['role_a04'],
        tags: ['小红书'],
      },
    });
    assert.equal(kCreate.statusCode, 201);
    const kDocId = kCreate.json().doc.id as string;

    const kArchived = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/knowledge`,
      headers: { cookie: ownerCookie },
      payload: {
        title: '应退出召回的归档知识',
        category: 'industry',
        content: '归档后不得出现在执行溯源中。',
        roleKeys: ['role_a04'],
      },
    });
    const kArchivedId = kArchived.json().doc.id as string;
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/knowledge/${kArchivedId}`,
      headers: { cookie: ownerCookie },
      payload: { status: 'archived' },
    });

    const kCross = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/knowledge`,
      headers: { cookie: otherCookie },
    });
    assert.equal(kCross.statusCode, 403);

    // 3. Create L2 evidence + L4 memory candidate (NOT active yet -> MUST NOT be injected)
    const evRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/evidence`,
      headers: { cookie: ownerCookie },
      payload: {
        code: `EV-MEM-${suffix}`,
        title: '内测反馈依据',
        claimText: '内测反馈显示统一会话空间减少了反复切换窗口。',
        sourceType: 'claim',
      },
    });
    assert.equal(evRes.statusCode, 201);
    const evId = evRes.json().item.id as string;

    const memRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/memories`,
      headers: { cookie: ownerCookie },
      payload: {
        category: 'marketing',
        roleKey: 'role_a04',
        title: '切换窗口对比经验',
        lessonText: '开头先写多窗口切换痛点再引出 AIRumo 效果更自然。',
        linkedEvidenceIds: [evId],
      },
    });
    assert.equal(memRes.statusCode, 201);
    assert.equal(memRes.json().memory.status, 'candidate');
    const memId = memRes.json().memory.id as string;

    // Configure synthetic_mock model & run campaign 1 -> candidate MUST NOT appear in trace
    const provRes = await app.inject({
      method: 'POST',
      url: '/api/personal/models/providers',
      headers: { cookie: ownerCookie },
      payload: {
        vendor: 'synthetic_mock',
        name: '零费用模拟模型',
        defaultModel: 'synthetic-mock-v1',
        enabled: true,
        isDefault: true,
      },
    });
    const providerId = provRes.json().provider.id as string;

    const ctrlRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie: ownerCookie },
    });
    const projectCode = ctrlRes.json().projects[0].code as string;

    const c1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: ownerCookie },
      payload: {
        projectCode,
        slug: `req023-c1-${suffix}`,
        title: '小红书知识与记忆验证一',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '效率工具用户',
        brief: '验证 L3 召回和 candidate 不召回',
        citedEvidenceIds: [evId],
        budgetUnits: 1,
      },
    });
    const c1Id = c1.json().campaign.id as string;
    const g1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${c1Id}/generate`,
      headers: { cookie: ownerCookie },
      payload: { providerId, asyncQueue: false },
    });
    assert.equal(g1.statusCode, 200);
    const copy1 = g1.json().campaign.executionTraceJson.steps.find((s: { stepKey: string }) => s.stepKey === 'copy');
    assert.ok(copy1.knowledgeDocs?.some((d: { id: string }) => d.id === kDocId));
    assert.ok(!copy1.knowledgeDocs?.some((d: { id: string }) => d.id === kArchivedId));
    assert.ok(!copy1.memories?.some((m: { id: string }) => m.id === memId));

    // 4. Approve L4 memory -> campaign 2 MUST inject it and trace it
    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/memories/${memId}/approve`,
      headers: { cookie: ownerCookie },
      payload: { note: '核验通过' },
    });
    assert.equal(approveRes.statusCode, 200);
    assert.equal(approveRes.json().memory.status, 'active');

    const c2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: ownerCookie },
      payload: {
        projectCode,
        slug: `req023-c2-${suffix}`,
        title: '小红书知识与记忆验证二',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '效率工具用户',
        brief: '验证已核准 active L4 经验注入',
        budgetUnits: 1,
      },
    });
    const c2Id = c2.json().campaign.id as string;
    const g2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${c2Id}/generate`,
      headers: { cookie: ownerCookie },
      payload: { providerId, asyncQueue: false },
    });
    assert.equal(g2.statusCode, 200);
    const copy2 = g2.json().campaign.executionTraceJson.steps.find((s: { stepKey: string }) => s.stepKey === 'copy');
    assert.ok(copy2.memories?.some((m: { id: string }) => m.id === memId));

    // 5. Single-campaign rewrite MUST NOT create new L4 memories
    const memBeforeRewrite = (
      await app.inject({ method: 'GET', url: `/api/enterprises/${entId}/memories`, headers: { cookie: ownerCookie } })
    ).json().memories.length;
    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${c2Id}/rewrite`,
      headers: { cookie: ownerCookie },
      payload: { instruction: '这一条不要提到价格', stylePreset: 'shorter', applyImmediately: false },
    });
    const memAfterRewrite = (
      await app.inject({ method: 'GET', url: `/api/enterprises/${entId}/memories`, headers: { cookie: ownerCookie } })
    ).json().memories.length;
    assert.equal(memAfterRewrite, memBeforeRewrite);

    // 6. Revoking L2 evidence suspends campaign 1 AND quarantines linked L4 memory!
    const revokeEv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/evidence/${evId}/revoke`,
      headers: { cookie: ownerCookie },
      payload: { reason: '口径变更撤回' },
    });
    assert.equal(revokeEv.statusCode, 200);
    assert.ok(revokeEv.json().suspendedCampaignIds.includes(c1Id));
    assert.ok(revokeEv.json().quarantinedMemoryIds.includes(memId));

    // Re-approving quarantined memory without replacing revoked evidence returns 409 CONFLICT
    const reApproveFail = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/memories/${memId}/approve`,
      headers: { cookie: ownerCookie },
      payload: {},
    });
    assert.equal(reApproveFail.statusCode, 409);

    // 7. Analytics -> generate memory candidates creates ONLY candidate items
    const genCand = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/memories/generate-candidates`,
      headers: { cookie: ownerCookie },
      payload: { maxCandidates: 2 },
    });
    assert.equal(genCand.statusCode, 201);
    const cands = genCand.json().candidates as Array<{ status: string }>;
    assert.ok(cands.length >= 1);
    assert.ok(cands.every((c) => c.status === 'candidate'));
  } finally {
    await app.close();
    await new Promise<void>((resolveClose) => gateway.close(() => resolveClose()));
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(auditLogs).where(inArray(auditLogs.enterpriseId, createdEntIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    await dbHandle.close();
  }
});
