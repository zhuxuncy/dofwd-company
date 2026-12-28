import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  createDb,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { executeCompanyMcpTool } from '../dsh/mcp.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

test('REQ-039: migration idempotency, source CRUD/RBAC, HMAC webhook partial merge, submissionId dedup & MCP tool', async () => {
  const config = loadRuntimeConfig();
  // Run migrations twice to prove 0024_product_analytics.sql is fully idempotent.
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req039-test`,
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
  const pass = `Req039!${suffix}Aa`;
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r39a-${suffix}@dofwd.local`, password: pass, displayName: '林增长' },
    });
    assert.equal(regA.statusCode, 201);
    const userA = regA.json().user.id as string;
    createdUserIds.push(userA);
    const cookieA = cookieHeader(regA, 'dc_user_sid');

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r39b-${suffix}@dofwd.local`, password: pass, displayName: '他社成员' },
    });
    assert.equal(regB.statusCode, 201);
    createdUserIds.push(regB.json().user.id);
    const cookieB = cookieHeader(regB, 'dc_user_sid');

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `Airumo-${suffix}`, slug: `r39-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    // 1. Create source
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/product-analytics/sources`,
      headers: { cookie: cookieA },
      payload: {
        name: 'Airumo 运营后台',
        providerType: 'custom_webhook',
        siteUrl: 'https://op.airumo.cn',
        timezone: 'Asia/Shanghai',
      },
    });
    assert.equal(createRes.statusCode, 201);
    const { source, webhookToken, webhookSecret } = createRes.json() as {
      source: { id: string; webhookTokenHint: string };
      webhookToken: string;
      webhookSecret: string;
    };
    assert.ok(source.id);
    assert.ok(webhookToken.startsWith('pa_'));
    assert.ok(webhookSecret.startsWith('pas_'));

    // 2. Listing must NOT leak raw secrets or token hash
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/product-analytics/sources`,
      headers: { cookie: cookieA },
    });
    assert.equal(listRes.statusCode, 200);
    const listText = listRes.body;
    assert.ok(!listText.includes(webhookToken));
    assert.ok(!listText.includes(webhookSecret));
    assert.ok(!listText.includes('webhookTokenHash'));

    // 3. Cross-enterprise 403 isolation
    const crossRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/product-analytics/dashboard`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossRes.statusCode, 403);

    // 4. Ping handshake with token & reject wrong token
    const pingBad = await app.inject({
      method: 'GET',
      url: `/api/webhooks/product-analytics/${source.id}/ping`,
      headers: { 'x-product-webhook-token': 'pa_wrong' },
    });
    assert.equal(pingBad.statusCode, 401);

    const pingOk = await app.inject({
      method: 'GET',
      url: `/api/webhooks/product-analytics/${source.id}/ping`,
      headers: { 'x-product-webhook-token': webhookToken },
    });
    assert.equal(pingOk.statusCode, 200);
    assert.equal(pingOk.json().ok, true);
    assert.equal(pingOk.json().protocolVersion, 1);

    // 5. Partial batch push #1 (website metrics via HMAC-SHA256)
    const today = new Date().toISOString().slice(0, 10);
    const body1 = JSON.stringify({
      submissionId: `web-${suffix}`,
      snapshots: [
        {
          snapshotDate: today,
          visitors: 1662,
          pageviews: 5893,
          sessions: 4166,
          downloadViews: 2985,
          downloadClicks: 323,
          contactSubmits: 0,
          bounceRate: 86.1,
          trafficSources: [{ source: 'direct', sessions: 2100, visitors: 800, conversions: 0 }],
          utmCampaigns: [{ campaign: 'xhs-launch', source: 'xiaohongshu', sessions: 120, clicks: 30, conversions: 4 }],
          customMetrics: { web_only_flag: 1 },
        },
      ],
    });
    const sig1 = createHmac('sha256', webhookSecret).update(body1).digest('hex');
    const push1 = await app.inject({
      method: 'POST',
      url: `/api/webhooks/product-analytics/${source.id}`,
      headers: {
        'content-type': 'application/json',
        'x-product-webhook-signature': `sha256=${sig1}`,
      },
      payload: body1,
    });
    assert.equal(push1.statusCode, 200);
    assert.equal(push1.json().deduplicated, false);

    // Duplicate submissionId -> idempotent
    const push1Dup = await app.inject({
      method: 'POST',
      url: `/api/webhooks/product-analytics/${source.id}`,
      headers: {
        'content-type': 'application/json',
        'x-product-webhook-signature': `sha256=${sig1}`,
      },
      payload: body1,
    });
    assert.equal(push1Dup.statusCode, 200);
    assert.equal(push1Dup.json().deduplicated, true);

    // 6. Partial batch push #2 (product growth metrics for SAME date — must merge without clobbering!)
    const body2 = JSON.stringify({
      submissionId: `growth-${suffix}`,
      snapshots: [
        {
          snapshotDate: today,
          totalUsers: 557,
          newRegistrations: 42,
          firstActivated: 26,
          activationRate7d: 64.2,
          dau: 111,
          wau: 218,
          customMetrics: { ai_connected_users: 276 },
        },
      ],
    });
    const push2 = await app.inject({
      method: 'POST',
      url: `/api/webhooks/product-analytics/${source.id}`,
      headers: {
        'content-type': 'application/json',
        'x-product-webhook-token': webhookToken,
      },
      payload: body2,
    });
    assert.equal(push2.statusCode, 200);

    // 7. Verify merged dashboard
    const dashRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/product-analytics/dashboard?days=30`,
      headers: { cookie: cookieA },
    });
    assert.equal(dashRes.statusCode, 200);
    const dash = dashRes.json();
    assert.equal(dash.totals.visitors, 1662);
    assert.equal(dash.totals.downloadClicks, 323);
    assert.equal(dash.totals.newRegistrations, 42);
    assert.equal(dash.latest.dau, 111);
    assert.equal(dash.latest.activationRate7d, 64.2);
    assert.deepEqual(dash.customMetrics, { web_only_flag: 1, ai_connected_users: 276 });
    assert.equal(dash.trafficSources.length, 1);
    assert.equal(dash.utmCampaigns.length, 1);

    // 8. Verify AI employee MCP tool RBAC & output
    const mcpData = (await executeCompanyMcpTool(
      { db, storage, gateway: {} as never, chatEvents: {} as never },
      {
        enterpriseId: entId,
        userId: userA,
        displayName: '林增长',
        role: 'owner',
        permissions: ['analytics:view'],
        isGroupSession: true,
        roomId: 'room-test',
        roomKind: 'channel',
        dshSessionId: 'dsh-test',
        roleKey: 'role_a03',
      },
      'company_get_product_analytics',
      { days: 30 },
    )) as { totals: { visitors: number }; latest: { dau: number; activationRate7d: number } };
    assert.equal(mcpData.totals.visitors, 1662);
    assert.equal(mcpData.latest.dau, 111);
    assert.equal(mcpData.latest.activationRate7d, 64.2);

    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          { db, storage, gateway: {} as never, chatEvents: {} as never },
          {
            enterpriseId: entId,
            userId: userA,
            displayName: '受限成员',
            role: 'member',
            permissions: ['product:edit'],
            isGroupSession: false,
            roomId: 'room-test',
            roomKind: 'dm_ai',
            dshSessionId: 'dsh-test',
            roleKey: 'role_a03',
          },
          'company_get_product_analytics',
          { days: 30 },
        ),
      /权限/,
    );

    // 9. Paused source rejects Webhook pushes with 403
    const pauseRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/product-analytics/sources/${source.id}`,
      headers: { cookie: cookieA },
      payload: { status: 'paused' },
    });
    assert.equal(pauseRes.statusCode, 200);

    const pushPaused = await app.inject({
      method: 'POST',
      url: `/api/webhooks/product-analytics/${source.id}`,
      headers: {
        'content-type': 'application/json',
        'x-product-webhook-token': webhookToken,
      },
      payload: body2,
    });
    assert.equal(pushPaused.statusCode, 403);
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
