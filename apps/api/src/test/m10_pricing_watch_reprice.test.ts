import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  adminUsers,
  auditLogs,
  billingSettlements,
  createDb,
  enterprises,
  loadRuntimeConfig,
  modelProviders,
  modelReferencePrices,
  modelRequests,
  pricingChangeAlerts,
  pricingRepriceBatches,
  pricingWatchSources,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { checkPricingWatchSource } from '@dofwd-company/governance';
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

test('REQ-018 integration: 7 preset pricing watches, baseline + change alert diff, SSRF guard, effective-time reprice (unclosed vs custom vs locked cross-period delta)', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-m10-test`,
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
  });

  const suffix = randomUUID().slice(0, 8);
  let adminId = '';
  let userId = '';
  let entId = '';
  let providerId = '';
  let tempSourceId = '';
  const createdBatchIds: string[] = [];
  const lockedPeriod = '2026-10';
  const openPeriod = '2026-12';
  const originalRefModel = `deepseek-m10-${suffix}`;

  try {
    const adminUsername = `m10-admin-${suffix}`;
    const adminPassword = 'AdminPassword123!';
    const [adm] = await dbHandle.db
      .insert(adminUsers)
      .values({
        username: adminUsername,
        displayName: '调价监控管理员',
        passwordHash: hashPassword(adminPassword),
        isOwner: true,
        status: 'active',
      })
      .returning();
    adminId = adm!.id;

    const admLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      payload: { username: adminUsername, password: adminPassword },
    });
    assert.equal(admLogin.statusCode, 200, admLogin.body);
    const adminCookie = cookieHeader(admLogin, 'dc_admin_sid');

    // 1. Verify 7 official watch sources are pre-seeded.
    const watchState = await app.inject({
      method: 'GET',
      url: '/api/admin/usage/pricing-watch',
      headers: { cookie: adminCookie },
    });
    assert.equal(watchState.statusCode, 200, watchState.body);
    const vendors = new Set(watchState.json().sources.map((s: { vendor: string }) => s.vendor));
    for (const v of ['deepseek', 'qwen', 'kimi', 'minimax', 'openai', 'anthropic', 'gemini']) {
      assert.ok(vendors.has(v), `expected seeded watch source for ${v}`);
    }

    // 2. SSRF guard rejects private/loopback/HTTP URLs.
    const anySourceId = watchState.json().sources[0].id as string;
    const ssrfHttp = await app.inject({
      method: 'PATCH',
      url: `/api/admin/usage/pricing-watch/sources/${anySourceId}`,
      headers: { cookie: adminCookie },
      payload: { pricingUrl: 'http://api-docs.deepseek.com/pricing' },
    });
    assert.equal(ssrfHttp.statusCode, 400);

    const ssrfLoopback = await app.inject({
      method: 'PATCH',
      url: `/api/admin/usage/pricing-watch/sources/${anySourceId}`,
      headers: { cookie: adminCookie },
      payload: { pricingUrl: 'https://127.0.0.1/pricing' },
    });
    assert.equal(ssrfLoopback.statusCode, 400);

    // 3. Baseline -> price change alert -> duplicate suppression.
    const [tempSrc] = await dbHandle.db
      .insert(pricingWatchSources)
      .values({
        vendor: 'deepseek',
        displayName: `测试定价页-${suffix}`,
        pricingUrl: `https://example.invalid/pricing-${suffix}`,
        enabled: false,
      })
      .returning();
    tempSourceId = tempSrc!.id;

    const pageV1 = '<html><body><p>DeepSeek 缓存命中输入：¥0.20 / 百万 Token</p></body></html>';
    const pageV2 = '<html><body><p>DeepSeek 缓存命中输入：¥0.50 / 百万 Token</p></body></html>';

    const first = await checkPricingWatchSource(dbHandle.db, tempSourceId, {
      fetcher: async () => pageV1,
      allowUnsafeUrlForTest: true,
    });
    assert.equal(first.status, 'baseline');
    assert.equal(first.alert, null);

    const second = await checkPricingWatchSource(dbHandle.db, tempSourceId, {
      fetcher: async () => pageV2,
      allowUnsafeUrlForTest: true,
    });
    assert.equal(second.status, 'changed');
    assert.ok(second.alert);
    assert.ok(second.alert.diffSummary.includes('¥0.20'));
    assert.ok(second.alert.diffSummary.includes('¥0.50'));
    const alertId = second.alert.id;

    const sameAgain = await checkPricingWatchSource(dbHandle.db, tempSourceId, {
      fetcher: async () => pageV2,
      allowUnsafeUrlForTest: true,
    });
    assert.equal(sameAgain.status, 'unchanged');

    // 4. Seed user, enterprise, provider, reference price, locked & draft settlements, and 4 rows.
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `m10-u-${suffix}@test.local`, displayName: '调价验证员', password: 'UserPass123!' },
    });
    assert.equal(reg.statusCode, 201);
    userId = reg.json().user.id;
    const userCookie = cookieHeader(reg, 'dc_user_sid');

    const ent = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: userCookie },
      payload: { name: '调价测试公司', slug: `m10-ent-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(ent.statusCode, 201);
    entId = ent.json().enterprise.id;

    const [prov] = await dbHandle.db
      .insert(modelProviders)
      .values({
        scope: 'platform',
        providerKind: 'openai_compatible',
        vendor: 'deepseek',
        name: `M10 DeepSeek-${suffix}`,
        baseUrl: 'https://api.deepseek.com/v1',
        defaultModel: originalRefModel,
        createdById: adminId,
      })
      .returning();
    providerId = prov!.id;

    await dbHandle.db.insert(billingSettlements).values([
      {
        periodKey: lockedPeriod,
        periodStart: new Date('2026-09-30T16:00:00.000Z'),
        periodEnd: new Date('2026-10-31T16:00:00.000Z'),
        status: 'locked',
        summaryJson: { totals: { platformCnyMicro: 0, platformUsdMicro: 0 } },
        reconciliationsJson: [],
        generatedById: adminId,
        lockedById: adminId,
        lockedAt: new Date(),
      },
      {
        periodKey: openPeriod,
        periodStart: new Date('2026-11-30T16:00:00.000Z'),
        periodEnd: new Date('2026-12-31T16:00:00.000Z'),
        status: 'draft',
        summaryJson: { totals: { platformCnyMicro: 0, platformUsdMicro: 0 } },
        reconciliationsJson: [],
        generatedById: adminId,
      },
    ]);

    // 1M cache read tokens -> old cost @ 0.2 = 200_000; new cost @ 0.5 = 500_000 (delta +300_000)
    const [rowLocked, rowBefore, rowAfterRef, rowAfterCustom] = await dbHandle.db
      .insert(modelRequests)
      .values([
        {
          enterpriseId: entId,
          providerId,
          userId,
          providerScope: 'platform',
          vendor: 'deepseek',
          requestKind: 'chat',
          requestId: `m10-locked-${suffix}`,
          purpose: 'test',
          model: originalRefModel,
          status: 'succeeded',
          inputTokens: 1_000_000,
          cacheReadTokens: 1_000_000,
          outputTokens: 0,
          billingCurrency: 'CNY',
          costMicroCny: 200_000,
          pricingSource: 'reference',
          createdAt: new Date('2026-10-20T04:00:00.000Z'),
        },
        {
          enterpriseId: entId,
          providerId,
          userId,
          providerScope: 'platform',
          vendor: 'deepseek',
          requestKind: 'chat',
          requestId: `m10-before-${suffix}`,
          purpose: 'test',
          model: originalRefModel,
          status: 'succeeded',
          inputTokens: 1_000_000,
          cacheReadTokens: 1_000_000,
          outputTokens: 0,
          billingCurrency: 'CNY',
          costMicroCny: 200_000,
          pricingSource: 'reference',
          createdAt: new Date('2026-12-10T04:00:00.000Z'),
        },
        {
          enterpriseId: entId,
          providerId,
          userId,
          providerScope: 'platform',
          vendor: 'deepseek',
          requestKind: 'chat',
          requestId: `m10-after-ref-${suffix}`,
          purpose: 'test',
          model: originalRefModel,
          status: 'succeeded',
          inputTokens: 1_000_000,
          cacheReadTokens: 1_000_000,
          outputTokens: 0,
          billingCurrency: 'CNY',
          costMicroCny: 200_000,
          pricingSource: 'reference',
          createdAt: new Date('2026-12-16T04:00:00.000Z'),
        },
        {
          enterpriseId: entId,
          providerId,
          userId,
          providerScope: 'platform',
          vendor: 'deepseek',
          requestKind: 'chat',
          requestId: `m10-after-custom-${suffix}`,
          purpose: 'test',
          model: originalRefModel,
          status: 'succeeded',
          inputTokens: 1_000_000,
          cacheReadTokens: 1_000_000,
          outputTokens: 0,
          billingCurrency: 'CNY',
          costMicroCny: 100_000,
          pricingSource: 'custom',
          createdAt: new Date('2026-12-16T05:00:00.000Z'),
        },
      ])
      .returning();

    // 5. Preview effectiveFrom 2026-10-01 -> catches 1 locked + 1 before + 1 after (Wait: let's start from 2026-10-01 with effectiveUntil null, then narrow check? Actually test with 2026-10-15 AND keep rowBefore untouched by testing 2026-12-15 separately OR testing two previews!)
    const narrowPreview = await app.inject({
      method: 'POST',
      url: '/api/admin/usage/reprice/preview',
      headers: { cookie: adminCookie },
      payload: {
        vendor: 'deepseek',
        modelPattern: originalRefModel,
        requestKind: 'chat',
        currency: 'CNY',
        pricingJson: { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 3, cacheReadPerMillion: 0.5 },
        effectiveFrom: '2026-12-15T00:00:00.000Z',
      },
    });
    assert.equal(narrowPreview.statusCode, 200, narrowPreview.body);
    assert.equal(narrowPreview.json().affectedUnclosedCount, 1);
    assert.equal(narrowPreview.json().unclosedDeltaMicro, 300_000);
    assert.equal(narrowPreview.json().lockedPeriodCount, 0);

    // Apply across 2026-10-15 .. 2026-10-31 (hits locked row only) and 2026-12-15+ (hits unclosed after row only).
    const applyLocked = await app.inject({
      method: 'POST',
      url: '/api/admin/usage/reprice/apply',
      headers: { cookie: adminCookie },
      payload: {
        vendor: 'deepseek',
        modelPattern: originalRefModel,
        requestKind: 'chat',
        currency: 'CNY',
        pricingJson: { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 3, cacheReadPerMillion: 0.5 },
        effectiveFrom: '2026-10-15T00:00:00.000Z',
        effectiveUntil: '2026-10-31T00:00:00.000Z',
        applyReferenceUpdate: false,
        note: '跨期封账补差测试',
      },
    });
    assert.equal(applyLocked.statusCode, 200, applyLocked.body);
    assert.equal(applyLocked.json().lockedPeriodCount, 1);
    assert.equal(applyLocked.json().lockedDeltaMicro, 300_000);
    createdBatchIds.push(applyLocked.json().batch.id);

    const applyOpen = await app.inject({
      method: 'POST',
      url: '/api/admin/usage/reprice/apply',
      headers: { cookie: adminCookie },
      payload: {
        vendor: 'deepseek',
        modelPattern: originalRefModel,
        requestKind: 'chat',
        currency: 'CNY',
        pricingJson: { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 3, cacheReadPerMillion: 0.5 },
        effectiveFrom: '2026-12-15T00:00:00.000Z',
        applyReferenceUpdate: true,
        alertId,
        note: '12月15日起调整缓存命中价',
      },
    });
    assert.equal(applyOpen.statusCode, 200, applyOpen.body);
    assert.equal(applyOpen.json().affectedUnclosedCount, 1);
    assert.equal(applyOpen.json().unclosedDeltaMicro, 300_000);
    createdBatchIds.push(applyOpen.json().batch.id);

    // Verify exact row immutability & selective updates.
    const checkRows = await dbHandle.db
      .select()
      .from(modelRequests)
      .where(inArray(modelRequests.id, [rowLocked!.id, rowBefore!.id, rowAfterRef!.id, rowAfterCustom!.id]));
    const byId = new Map(checkRows.map((r) => [r.id, r]));

    assert.equal(byId.get(rowLocked!.id)?.costMicroCny, 200_000, 'locked period row must NEVER be mutated');
    assert.equal(byId.get(rowBefore!.id)?.costMicroCny, 200_000, 'row before effectiveFrom must stay unchanged');
    assert.equal(byId.get(rowAfterRef!.id)?.costMicroCny, 500_000, 'matching unclosed reference row must be repriced');
    assert.equal(byId.get(rowAfterCustom!.id)?.costMicroCny, 100_000, 'custom-priced row must NEVER be overwritten');

    // Verify alert transitioned to applied & open settlement carries cross-period adjustment.
    const [updatedAlert] = await dbHandle.db
      .select()
      .from(pricingChangeAlerts)
      .where(eq(pricingChangeAlerts.id, alertId));
    assert.equal(updatedAlert?.status, 'applied');

    const [openSet] = await dbHandle.db
      .select()
      .from(billingSettlements)
      .where(eq(billingSettlements.periodKey, openPeriod));
    const repriceAdj = (openSet?.reconciliationsJson ?? []).find((r) => r.vendor === 'deepseek:reprice');
    assert.ok(repriceAdj, 'expected cross-period adjustment entry on open settlement');
    assert.equal(repriceAdj.officialCostMicro, 300_000);
  } finally {
    if (createdBatchIds.length > 0) {
      await dbHandle.db.delete(pricingRepriceBatches).where(inArray(pricingRepriceBatches.id, createdBatchIds));
    }
    if (tempSourceId) {
      await dbHandle.db.delete(pricingWatchSources).where(eq(pricingWatchSources.id, tempSourceId));
    }
    await dbHandle.db.delete(modelReferencePrices).where(eq(modelReferencePrices.modelPattern, originalRefModel));
    if (entId) {
      await dbHandle.db.delete(modelRequests).where(eq(modelRequests.enterpriseId, entId));
      await dbHandle.db.delete(enterprises).where(eq(enterprises.id, entId));
    }
    if (providerId) {
      await dbHandle.db.delete(modelProviders).where(eq(modelProviders.id, providerId));
    }
    await dbHandle.db.delete(billingSettlements).where(inArray(billingSettlements.periodKey, [lockedPeriod, openPeriod]));
    if (adminId) {
      await dbHandle.db.delete(auditLogs).where(eq(auditLogs.actorId, adminId));
      await dbHandle.db.delete(adminUsers).where(eq(adminUsers.id, adminId));
    }
    if (userId) {
      await dbHandle.db.delete(auditLogs).where(eq(auditLogs.actorId, userId));
      await dbHandle.db.delete(users).where(eq(users.id, userId));
    }
    await app.close();
    await redis.close();
    await dbHandle.close();
  }
});
