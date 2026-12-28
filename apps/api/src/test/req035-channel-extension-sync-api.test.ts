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
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

test('REQ-035 Phase 1: webhook /ping handshake, extension-only CORS, submissionId idempotency & backward compatibility', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req035-test`,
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
  const pass = `Req035!${suffix}Aa`;
  const extOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
  const evilOrigin = 'https://evil.example';
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const regRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r35-${suffix}@dofwd.local`, password: pass, displayName: '陈插件' },
    });
    assert.equal(regRes.statusCode, 201);
    createdUserIds.push(regRes.json().user.id);
    const cookie = cookieHeader(regRes, 'dc_user_sid');

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: `Airumo-${suffix}`, slug: `r35-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    const accRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts`,
      headers: { cookie },
      payload: {
        platform: 'xiaohongshu',
        displayName: 'Airumo 小红书主号',
        accountHandle: 'airumo_xhs',
        ingestTrack: 'csv_webhook',
      },
    });
    assert.equal(accRes.statusCode, 201);
    const { account, webhookSecretOnce } = accRes.json() as {
      account: { id: string; webhookPath: string };
      webhookSecretOnce: string;
    };

    // 1. OPTIONS preflight: extension origin allowed (no credentials), web origin rejected.
    const optExt = await app.inject({
      method: 'OPTIONS',
      url: `${account.webhookPath}/ping`,
      headers: { origin: extOrigin },
    });
    assert.equal(optExt.statusCode, 204);
    assert.equal(optExt.headers['access-control-allow-origin'], extOrigin);
    assert.equal(optExt.headers['access-control-allow-credentials'], undefined);

    const optEvil = await app.inject({
      method: 'OPTIONS',
      url: account.webhookPath,
      headers: { origin: evilOrigin },
    });
    assert.equal(optEvil.statusCode, 204);
    assert.equal(optEvil.headers['access-control-allow-origin'], undefined);

    // 2. GET /ping with valid token, valid empty-body HMAC, wrong token, and unknown UUID.
    const pingTok = await app.inject({
      method: 'GET',
      url: `${account.webhookPath}/ping`,
      headers: {
        origin: extOrigin,
        'x-channel-webhook-token': webhookSecretOnce,
      },
    });
    assert.equal(pingTok.statusCode, 200);
    assert.equal(pingTok.headers['access-control-allow-origin'], extOrigin);
    assert.equal(pingTok.headers['access-control-allow-credentials'], undefined);
    const pingBody = pingTok.json();
    assert.equal(pingBody.ok, true);
    assert.equal(pingBody.protocolVersion, 1);
    assert.equal(pingBody.enterprise.id, entId);
    assert.equal(pingBody.enterprise.name, `Airumo-${suffix}`);
    assert.equal(pingBody.account.id, account.id);
    assert.equal(pingBody.account.platform, 'xiaohongshu');
    assert.equal(pingBody.account.displayName, 'Airumo 小红书主号');
    assert.equal(pingBody.account.accountHandle, 'airumo_xhs');
    assert.equal(pingBody.capabilities.supportsSubmissionId, true);

    const emptySig = createHmac('sha256', webhookSecretOnce).update(Buffer.alloc(0)).digest('hex');
    const pingSig = await app.inject({
      method: 'GET',
      url: `${account.webhookPath}/ping`,
      headers: { 'x-channel-webhook-signature': `sha256=${emptySig}` },
    });
    assert.equal(pingSig.statusCode, 200);

    const pingBad = await app.inject({
      method: 'GET',
      url: `${account.webhookPath}/ping`,
      headers: {
        origin: evilOrigin,
        'x-channel-webhook-token': 'wrong-token',
      },
    });
    assert.equal(pingBad.statusCode, 401);
    assert.equal(pingBad.headers['access-control-allow-origin'], undefined);

    const pingMissing = await app.inject({
      method: 'GET',
      url: `/api/webhooks/channels/${randomUUID()}/ping`,
      headers: { 'x-channel-webhook-token': webhookSecretOnce },
    });
    assert.equal(pingMissing.statusCode, 404);

    // 3. POST with submissionId + clientMeta -> first write succeeds, replay deduplicates.
    const payload1 = {
      submissionId: `ext-run-001-${suffix}`,
      clientMeta: {
        sourceApp: 'chrome_extension',
        extensionVersion: '0.1.0',
        pageHost: 'creator.xiaohongshu.com',
      },
      snapshots: [
        {
          snapshotDate: '2026-12-25',
          followers: 1500,
          views: 9200,
          likes: 480,
          bookmarks: 260,
          comments: 42,
          shares: 31,
          clicks: 120,
        },
      ],
      contents: [
        {
          externalContentId: `xhs-ext-${suffix}-01`,
          title: '插件同步首条测试笔记',
          views: 4200,
          likes: 210,
          bookmarks: 115,
          comments: 19,
          shares: 12,
          clicks: 58,
        },
      ],
    };

    const push1 = await app.inject({
      method: 'POST',
      url: account.webhookPath,
      headers: {
        origin: extOrigin,
        'content-type': 'application/json',
        'x-channel-webhook-token': webhookSecretOnce,
      },
      payload: JSON.stringify(payload1),
    });
    assert.equal(push1.statusCode, 200);
    assert.equal(push1.headers['access-control-allow-origin'], extOrigin);
    assert.equal(push1.headers['access-control-allow-credentials'], undefined);
    const body1 = push1.json();
    assert.equal(body1.ok, true);
    assert.equal(body1.deduplicated, false);
    assert.equal(body1.snapshotsUpserted, 1);
    assert.equal(body1.contentsUpserted, 1);

    const push1Dup = await app.inject({
      method: 'POST',
      url: account.webhookPath,
      headers: {
        'content-type': 'application/json',
        'x-channel-webhook-token': webhookSecretOnce,
      },
      payload: JSON.stringify(payload1),
    });
    assert.equal(push1Dup.statusCode, 200);
    assert.equal(push1Dup.json().deduplicated, true);

    const dash1 = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/channels/dashboard?days=30`,
      headers: { cookie },
    });
    assert.equal(dash1.statusCode, 200);
    assert.equal(dash1.json().syncRuns.length, 1);

    // 4. New submissionId writes a second sync run.
    const push2 = await app.inject({
      method: 'POST',
      url: account.webhookPath,
      headers: {
        'content-type': 'application/json',
        'x-channel-webhook-token': webhookSecretOnce,
      },
      payload: JSON.stringify({
        ...payload1,
        submissionId: `ext-run-002-${suffix}`,
      }),
    });
    assert.equal(push2.statusCode, 200);
    assert.equal(push2.json().deduplicated, false);

    // 5. Backward compatibility: legacy webhook payload without submissionId / clientMeta.
    const pushLegacy = await app.inject({
      method: 'POST',
      url: account.webhookPath,
      headers: {
        'content-type': 'application/json',
        'x-channel-webhook-token': webhookSecretOnce,
      },
      payload: JSON.stringify({
        snapshots: [
          {
            snapshotDate: '2026-12-24',
            followers: 1460,
            views: 8000,
            likes: 400,
            bookmarks: 200,
            comments: 30,
            shares: 20,
            clicks: 95,
          },
        ],
        contents: [],
      }),
    });
    assert.equal(pushLegacy.statusCode, 200);
    assert.equal(pushLegacy.json().ok, true);

    const dash2 = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/channels/dashboard?days=30`,
      headers: { cookie },
    });
    assert.equal(dash2.json().syncRuns.length, 3);

    // 6. Paused account rejects /ping with 403.
    const pauseRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/channels/accounts/${account.id}`,
      headers: { cookie },
      payload: { status: 'paused' },
    });
    assert.equal(pauseRes.statusCode, 200);

    const pingPaused = await app.inject({
      method: 'GET',
      url: `${account.webhookPath}/ping`,
      headers: { 'x-channel-webhook-token': webhookSecretOnce },
    });
    assert.equal(pingPaused.statusCode, 403);
  } finally {
    await app.close();
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
