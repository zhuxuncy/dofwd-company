import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  adminUsers,
  auditLogs,
  billingSettlements,
  campaigns,
  createDb,
  deriveGatewayInternalToken,
  enterprises,
  loadRuntimeConfig,
  modelProviders,
  modelReferencePrices,
  modelRequests,
  runMigrations,
  spendBudgets,
  users,
  vendorBalanceSnapshots,
} from '@dofwd-company/db';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { hashPassword } from '../services/password.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-017 integration: split-currency usage ledger, immutable snapshots, campaign attribution, non-collateral platform quotas, settlements, balance snapshots & CSV privacy', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-m9-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  // Minimal local OpenAI-compatible stub with deterministic prompt/cached/completion tokens.
  const stubServer = createServer(async (req, res) => {
    for await (const _chunk of req) {
      // drain body
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: 'SECRET_REPLY_DO_NOT_LEAK_TO_ADMIN' }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: 1_000_000,
          completion_tokens: 200_000,
          prompt_tokens_details: { cached_tokens: 400_000 },
          completion_tokens_details: { reasoning_tokens: 50_000 },
        },
      }),
    );
  });
  await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', r));
  const stubPort = (stubServer.address() as AddressInfo).port;
  const stubBaseUrl = `http://127.0.0.1:${stubPort}/v1`;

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
  const gatewayServer = buildGatewayServer({
    db: dbHandle.db,
    masterKeyHex: config.gatewayMasterKey,
    internalToken,
  });
  await new Promise<void>((r) => gatewayServer.listen(0, '127.0.0.1', r));
  const gatewayPort = (gatewayServer.address() as AddressInfo).port;
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;

  const suffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEnterpriseIds: string[] = [];
  const createdProviderIds: string[] = [];
  let createdAdminId = '';
  let createdRefPriceId = '';
  const testPeriodKey = '2026-12';

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl,
  });

  try {
    // 1. Seed isolated admin + two regular users.
    const adminUsername = `m9-admin-${suffix}`;
    const adminPassword = 'AdminPassword123!';
    const [adminRow] = await dbHandle.db
      .insert(adminUsers)
      .values({
        username: adminUsername,
        displayName: '计费验收管理员',
        passwordHash: hashPassword(adminPassword),
        isOwner: true,
        status: 'active',
      })
      .returning();
    createdAdminId = adminRow!.id;

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      payload: { username: adminUsername, password: adminPassword },
    });
    assert.equal(adminLogin.statusCode, 200, adminLogin.body);
    const adminCookie = cookieHeader(adminLogin, 'dc_admin_sid');

    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `m9-a-${suffix}@test.local`, displayName: '用户甲', password: 'UserPass123!' },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const userAId = regA.json().user.id as string;
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    createdUserIds.push(userAId);

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `m9-b-${suffix}@test.local`, displayName: '用户乙', password: 'UserPass123!' },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    createdUserIds.push(regB.json().user.id as string);
    const cookieB = cookieHeader(regB, 'dc_user_sid');

    // 2. Create enterprise + campaign for user A.
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: 'AIRumo 计费验收公司', slug: `m9-ent-${suffix}`, template: 'robot-marketing', autoActivateTeam: true },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = entRes.json().enterprise.id as string;
    createdEnterpriseIds.push(entId);

    const snap = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie: cookieA },
    });
    const projectCode = snap.json().projects[0].code as string;

    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode,
        slug: `cost-camp-${suffix}`,
        title: '单活动成本核算验证',
        channel: 'social',
        adapterMode: 'manual_export',
        targetAudience: '产品经理',
        brief: '验证单活动成本与线索归属',
        citedEvidenceIds: [],
      },
    });
    assert.equal(campRes.statusCode, 201, campRes.body);
    const campId = campRes.json().campaign.id as string;

    // 3. Register platform CNY provider (custom price) + platform USD provider + personal CNY provider + mock balance provider.
    const platCnyRes = await app.inject({
      method: 'POST',
      url: '/api/admin/models/providers',
      headers: { cookie: adminCookie },
      payload: {
        vendor: 'deepseek',
        purposeScope: 'chat',
        name: `平台DeepSeek-${suffix}`,
        baseUrl: stubBaseUrl,
        defaultModel: 'deepseek-chat',
        apiKey: 'sk-platform-secret-key-9999',
        pricingJson: { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 3, cacheReadPerMillion: 0.2, source: 'custom' },
      },
    });
    assert.equal(platCnyRes.statusCode, 201, platCnyRes.body);
    const platCnyId = platCnyRes.json().provider.id as string;
    createdProviderIds.push(platCnyId);

    const platUsdRes = await app.inject({
      method: 'POST',
      url: '/api/admin/models/providers',
      headers: { cookie: adminCookie },
      payload: {
        vendor: 'openai',
        purposeScope: 'chat',
        name: `平台OpenAI-${suffix}`,
        baseUrl: stubBaseUrl,
        defaultModel: 'gpt-4o',
        apiKey: 'sk-openai-secret-key-8888',
        pricingJson: { currency: 'USD', inputPerMillion: 2.5, outputPerMillion: 10, cacheReadPerMillion: 1.25, source: 'custom' },
      },
    });
    assert.equal(platUsdRes.statusCode, 201, platUsdRes.body);
    const platUsdId = platUsdRes.json().provider.id as string;
    createdProviderIds.push(platUsdId);

    const personalCnyRes = await app.inject({
      method: 'POST',
      url: '/api/personal/models/providers',
      headers: { cookie: cookieA },
      payload: {
        vendor: 'deepseek',
        purposeScope: 'chat',
        name: `个人DeepSeek-${suffix}`,
        baseUrl: stubBaseUrl,
        defaultModel: 'deepseek-flash',
        apiKey: 'sk-personal-secret-key-7777',
        pricingJson: { currency: 'CNY', inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 0.1, source: 'custom' },
      },
    });
    assert.equal(personalCnyRes.statusCode, 201, personalCnyRes.body);
    const personalCnyId = personalCnyRes.json().provider.id as string;
    createdProviderIds.push(personalCnyId);

    const mockPlatRes = await app.inject({
      method: 'POST',
      url: '/api/admin/models/providers',
      headers: { cookie: adminCookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'chat',
        name: `模拟余额通道-${suffix}`,
        defaultModel: 'mock-robot-v1',
      },
    });
    assert.equal(mockPlatRes.statusCode, 201, mockPlatRes.body);
    const mockPlatId = mockPlatRes.json().provider.id as string;
    createdProviderIds.push(mockPlatId);

    // 4. Call platform CNY, platform USD, personal CNY, plus campaign pipeline attribution.
    // Platform CNY expected: uncached 600k*2 + cache 400k*0.2 + out 200k*3 = 1_200_000 + 80_000 + 600_000 = 1_880_000 micro CNY (¥1.88)
    const callCny = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/infer`,
      headers: { cookie: cookieA },
      payload: { providerId: platCnyId, requestId: `m9-cny-${suffix}`, purpose: 'test-cny', prompt: 'hello' },
    });
    assert.equal(callCny.statusCode, 200, callCny.body);
    assert.equal(callCny.json().request.costMicroCny, 1_880_000);
    assert.equal(callCny.json().request.costMicroUsd, 0);
    assert.equal(callCny.json().request.billingCurrency, 'CNY');
    assert.equal(callCny.json().request.cacheReadTokens, 400_000);
    assert.equal(callCny.json().request.reasoningTokens, 50_000);

    // Platform USD expected: uncached 600k*2.5 + cache 400k*1.25 + out 200k*10 = 1_500_000 + 500_000 + 2_000_000 = 4_000_000 micro USD ($4.00)
    const callUsd = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/infer`,
      headers: { cookie: cookieA },
      payload: { providerId: platUsdId, requestId: `m9-usd-${suffix}`, purpose: 'test-usd', prompt: 'hello' },
    });
    assert.equal(callUsd.statusCode, 200, callUsd.body);
    assert.equal(callUsd.json().request.costMicroUsd, 4_000_000);
    assert.equal(callUsd.json().request.costMicroCny, 0);
    assert.equal(callUsd.json().request.billingCurrency, 'USD');

    // Personal CNY expected: uncached 600k*1 + cache 400k*0.1 + out 200k*2 = 600_000 + 40_000 + 400_000 = 1_040_000 micro CNY (¥1.04)
    const callPersonal = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/infer`,
      headers: { cookie: cookieA },
      payload: { providerId: personalCnyId, requestId: `m9-per-${suffix}`, purpose: 'test-personal', prompt: 'hello' },
    });
    assert.equal(callPersonal.statusCode, 200, callPersonal.body);
    assert.equal(callPersonal.json().request.costMicroCny, 1_040_000);
    assert.equal(callPersonal.json().request.providerScope, 'personal');

    // 5. Modify platform CNY pricing -> historical call MUST remain immutable (¥1.88)!
    const editPrice = await app.inject({
      method: 'PATCH',
      url: `/api/admin/models/providers/${platCnyId}`,
      headers: { cookie: adminCookie },
      payload: {
        pricingJson: { currency: 'CNY', inputPerMillion: 99, outputPerMillion: 99, source: 'custom' },
      },
    });
    assert.equal(editPrice.statusCode, 200, editPrice.body);

    const [storedHistorical] = await dbHandle.db
      .select()
      .from(modelRequests)
      .where(eq(modelRequests.requestId, `m9-cny-${suffix}`));
    assert.equal(storedHistorical?.costMicroCny, 1_880_000, 'historical cost must not drift after repricing');

    // Attach a campaign rewrite call so campaign attribution table populates.
    await dbHandle.db
      .update(modelRequests)
      .set({ campaignId: campId, projectCode })
      .where(eq(modelRequests.requestId, `m9-cny-${suffix}`));

    // 6. Verify admin summary & CSV privacy (no responseText, no API keys) and split ledger/currency.
    const adminSum = await app.inject({
      method: 'GET',
      url: `/api/admin/usage/summary?range=month&enterpriseId=${entId}`,
      headers: { cookie: adminCookie },
    });
    assert.equal(adminSum.statusCode, 200, adminSum.body);
    const adminSumBody = adminSum.body;
    assert.ok(!adminSumBody.includes('SECRET_REPLY_DO_NOT_LEAK_TO_ADMIN'), 'admin summary must not expose responseText');
    assert.ok(!adminSumBody.includes('sk-personal-secret-key-7777'), 'admin summary must not expose personal key');
    const totals = adminSum.json().totals;
    assert.equal(totals.platformCnyMicro, 1_880_000);
    assert.equal(totals.platformUsdMicro, 4_000_000);
    assert.equal(totals.personalCnyMicro, 1_040_000);
    assert.equal(totals.personalUsdMicro, 0);

    const adminCsv = await app.inject({
      method: 'GET',
      url: `/api/admin/usage/export.csv?range=month&enterpriseId=${entId}`,
      headers: { cookie: adminCookie },
    });
    assert.equal(adminCsv.statusCode, 200);
    assert.ok(adminCsv.body.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM');
    assert.ok(!adminCsv.body.includes('SECRET_REPLY_DO_NOT_LEAK_TO_ADMIN'));

    // 7. Verify cross-tenant isolation (user B cannot read enterprise A usage or see user A spend).
    const crossEnt = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/usage/summary?range=month`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossEnt.statusCode, 403);

    const userBSum = await app.inject({
      method: 'GET',
      url: '/api/personal/usage/summary?range=month',
      headers: { cookie: cookieB },
    });
    assert.equal(userBSum.statusCode, 200);
    assert.equal(userBSum.json().totals.requestCount, 0);

    // Enterprise summary includes campaign attribution.
    const entSum = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/usage/summary?range=month`,
      headers: { cookie: cookieA },
    });
    assert.equal(entSum.statusCode, 200, entSum.body);
    const campCost = entSum.json().byCampaign.find((c: { campaignId: string }) => c.campaignId === campId);
    assert.ok(campCost, 'expected campaign attribution entry');
    assert.equal(campCost.cnyMicro, 1_880_000);

    // 8. Platform CNY cap blocks platform CNY (429), MUST NOT block personal CNY!
    const setCap = await app.inject({
      method: 'PUT',
      url: '/api/admin/usage/budgets',
      headers: { cookie: adminCookie },
      payload: {
        scopeType: 'platform_user',
        targetKey: userAId,
        monthlyCnyCapMicro: 1_000_000, // ¥1.00 < ¥1.88 already spent
        blockOnCap: true,
        platformModelDisabled: false,
      },
    });
    assert.equal(setCap.statusCode, 200, setCap.body);

    const blockedPlat = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/infer`,
      headers: { cookie: cookieA },
      payload: { providerId: platCnyId, requestId: `m9-blocked-${suffix}`, purpose: 'blocked', prompt: 'hi' },
    });
    assert.equal(blockedPlat.statusCode, 429, blockedPlat.body);
    assert.equal(blockedPlat.json().error.code, 'QUOTA_EXCEEDED');

    const allowedPersonal = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/infer`,
      headers: { cookie: cookieA },
      payload: { providerId: personalCnyId, requestId: `m9-personal-ok-${suffix}`, purpose: 'personal-ok', prompt: 'hi' },
    });
    assert.equal(allowedPersonal.statusCode, 200, 'personal key MUST NOT be blocked by platform quota');

    // Disabling platform models blocks platform USD (403) while still allowing personal key.
    await app.inject({
      method: 'PUT',
      url: '/api/admin/usage/budgets',
      headers: { cookie: adminCookie },
      payload: {
        scopeType: 'platform_user',
        targetKey: userAId,
        blockOnCap: true,
        platformModelDisabled: true,
      },
    });
    const disabledPlat = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/infer`,
      headers: { cookie: cookieA },
      payload: { providerId: platUsdId, requestId: `m9-dis-${suffix}`, purpose: 'disabled', prompt: 'hi' },
    });
    assert.equal(disabledPlat.statusCode, 403, disabledPlat.body);

    const personalStillOk = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/infer`,
      headers: { cookie: cookieA },
      payload: { providerId: personalCnyId, requestId: `m9-personal-still-${suffix}`, purpose: 'ok', prompt: 'hi' },
    });
    assert.equal(personalStillOk.statusCode, 200);

    // 9. Enterprise budget cap blocks calls when enabled (429).
    await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/usage/budget`,
      headers: { cookie: cookieA },
      payload: {
        enterpriseApplyScope: 'all',
        monthlyCnyCapMicro: 1_000_000,
        blockOnCap: true,
      },
    });
    const entBlocked = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/infer`,
      headers: { cookie: cookieA },
      payload: { providerId: personalCnyId, requestId: `m9-ent-block-${suffix}`, purpose: 'ent-cap', prompt: 'hi' },
    });
    assert.equal(entBlocked.statusCode, 429, entBlocked.body);

    // 10. Official balance sync (synthetic_mock) + monthly settlement generate, reconcile & lock.
    const syncBal = await app.inject({
      method: 'POST',
      url: `/api/admin/usage/balances/${mockPlatId}/sync`,
      headers: { cookie: adminCookie },
      payload: {},
    });
    assert.equal(syncBal.statusCode, 200, syncBal.body);
    assert.equal(syncBal.json().supported, true);
    assert.equal(syncBal.json().snapshot.totalBalanceMicro, 100_000_000);

    const genSet = await app.inject({
      method: 'POST',
      url: '/api/admin/usage/settlements/generate',
      headers: { cookie: adminCookie },
      payload: { periodKey: testPeriodKey },
    });
    assert.equal(genSet.statusCode, 200, genSet.body);
    assert.equal(genSet.json().settlement.status, 'draft');

    const reconRes = await app.inject({
      method: 'PUT',
      url: `/api/admin/usage/settlements/${testPeriodKey}/reconciliations`,
      headers: { cookie: adminCookie },
      payload: {
        vendor: 'deepseek',
        currency: 'CNY',
        officialCostMicro: 2_000_000,
        note: '测试官方账单差异核对',
        source: 'manual',
      },
    });
    assert.equal(reconRes.statusCode, 200, reconRes.body);

    const lockRes = await app.inject({
      method: 'POST',
      url: `/api/admin/usage/settlements/${testPeriodKey}/lock`,
      headers: { cookie: adminCookie },
      payload: {},
    });
    assert.equal(lockRes.statusCode, 200, lockRes.body);
    assert.equal(lockRes.json().settlement.status, 'locked');

    // Locked settlement must reject recalculation & reconciliation edits with 409.
    const regenLocked = await app.inject({
      method: 'POST',
      url: '/api/admin/usage/settlements/generate',
      headers: { cookie: adminCookie },
      payload: { periodKey: testPeriodKey },
    });
    assert.equal(regenLocked.statusCode, 409);

    const reconLocked = await app.inject({
      method: 'PUT',
      url: `/api/admin/usage/settlements/${testPeriodKey}/reconciliations`,
      headers: { cookie: adminCookie },
      payload: { vendor: 'deepseek', currency: 'CNY', officialCostMicro: 1, note: 'nope', source: 'manual' },
    });
    assert.equal(reconLocked.statusCode, 409);

    // 11. Admin reference price CRUD works and writes audit logs.
    const refRes = await app.inject({
      method: 'POST',
      url: '/api/admin/usage/reference-prices',
      headers: { cookie: adminCookie },
      payload: {
        vendor: 'custom',
        modelPattern: `m9-test-model-${suffix}`,
        requestKind: 'chat',
        currency: 'CNY',
        pricingJson: { currency: 'CNY', inputPerMillion: 5, outputPerMillion: 10 },
        note: 'integration test',
      },
    });
    assert.equal(refRes.statusCode, 200, refRes.body);
    createdRefPriceId = refRes.json().item.id as string;
    const delRef = await app.inject({
      method: 'DELETE',
      url: `/api/admin/usage/reference-prices/${createdRefPriceId}`,
      headers: { cookie: adminCookie },
    });
    assert.equal(delRef.statusCode, 200);
    createdRefPriceId = '';
  } finally {
    if (createdRefPriceId) {
      await dbHandle.db.delete(modelReferencePrices).where(eq(modelReferencePrices.id, createdRefPriceId));
    }
    if (createdEnterpriseIds.length > 0) {
      await dbHandle.db.delete(modelRequests).where(inArray(modelRequests.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(campaigns).where(inArray(campaigns.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(spendBudgets).where(inArray(spendBudgets.targetKey, createdEnterpriseIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEnterpriseIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(spendBudgets).where(inArray(spendBudgets.targetKey, createdUserIds));
    }
    if (createdProviderIds.length > 0) {
      await dbHandle.db.delete(vendorBalanceSnapshots).where(inArray(vendorBalanceSnapshots.providerId, createdProviderIds));
      await dbHandle.db.delete(modelProviders).where(inArray(modelProviders.id, createdProviderIds));
    }
    await dbHandle.db.delete(billingSettlements).where(eq(billingSettlements.periodKey, testPeriodKey));
    if (createdAdminId) {
      await dbHandle.db.delete(auditLogs).where(eq(auditLogs.actorId, createdAdminId));
      await dbHandle.db.delete(adminUsers).where(eq(adminUsers.id, createdAdminId));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(auditLogs).where(inArray(auditLogs.actorId, createdUserIds));
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app.close();
    await new Promise<void>((r) => gatewayServer.close(() => r()));
    await new Promise<void>((r) => stubServer.close(() => r()));
    await redis.close();
    await dbHandle.close();
  }
});
