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
  creatorChannelAccounts,
  deriveGatewayInternalToken,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { computeWebhookSignature } from '@dofwd-company/governance';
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

test('REQ-026 integration: 5-platform creator channels encryption, CSV import, HMAC webhook, official API sync & permission matrix', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl); // idempotency check for 0018

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req026-test`,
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

  let syncCallCount = 0;
  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: `http://127.0.0.1:${gwPort}`,
    registrationMode: 'open',
    runtimeMeta: { apiPort: 0, gatewayPort: gwPort, s3Bucket: config.s3Bucket },
    channelSyncAdapter: {
      async syncAccount(ctx) {
        syncCallCount += 1;
        assert.equal(ctx.account.platform, 'x');
        assert.equal(ctx.apiCredential, 'x-bearer-secret-token-9999');
        return {
          snapshots: [
            {
              snapshotDate: new Date().toISOString().slice(0, 10),
              followers: 4200,
              views: 18500,
              likes: 640,
              bookmarks: 210,
              comments: 55,
              shares: 130,
              clicks: 240,
            },
          ],
          contents: [
            {
              externalContentId: 'tweet-2026-01',
              title: 'Airumo Launch Thread on X',
              contentUrl: 'https://x.com/airumo/status/1',
              views: 12000,
              likes: 430,
              bookmarks: 150,
              comments: 40,
              shares: 95,
              clicks: 180,
            },
          ],
        };
      },
    },
  });

  const suffix = randomUUID().slice(0, 6);
  const pass = 'StrongPass123!';
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    async function registerAndJoin(label: string, entId: string | null, ownerCookie: string | null, perms: string[]) {
      const reg = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email: `req026-${label}-${suffix}@test.local`, displayName: `成员_${label}`, password: pass },
      });
      assert.equal(reg.statusCode, 201);
      const userId = reg.json().user.id as string;
      const cookie = cookieHeader(reg, 'dc_user_sid');
      createdUserIds.push(userId);
      if (entId && ownerCookie) {
        const inv = await app.inject({
          method: 'POST',
          url: `/api/enterprises/${entId}/invitations`,
          headers: { cookie: ownerCookie },
          payload: {
            kind: 'share_link',
            presetLabel: label,
            permissions: perms,
            expiresInDays: 3,
            maxUses: 1,
          },
        });
        assert.equal(inv.statusCode, 201);
        const token = String(inv.json().invitePath).split('/').pop()!;
        const acc = await app.inject({
          method: 'POST',
          url: `/api/invitations/${token}/accept`,
          headers: { cookie },
          payload: {},
        });
        assert.equal(acc.statusCode, 200);
      }
      return { userId, cookie };
    }

    const owner = await registerAndJoin('owner', null, null, []);
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: owner.cookie },
      payload: { name: `REQ026公司-${suffix}`, slug: `req026-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    const otherOwner = await registerAndJoin('other-owner', null, null, []);
    const channelOps = await registerAndJoin('ops', entId, owner.cookie, ['channels:manage', 'channels:view']);
    const viewer = await registerAndJoin('viewer', entId, owner.cookie, ['channels:view']);
    const financeOnly = await registerAndJoin('finance', entId, owner.cookie, ['analytics:view']);

    // 1. Reject official_api on Xiaohongshu
    const badXhs = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts`,
      headers: { cookie: channelOps.cookie },
      payload: { platform: 'xiaohongshu', displayName: '非法直连小红书', ingestTrack: 'official_api' },
    });
    assert.equal(badXhs.statusCode, 400);

    // 2. Create Xiaohongshu (Track 2) & X (Track 1 with encrypted credential)
    const xhsRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts`,
      headers: { cookie: channelOps.cookie },
      payload: {
        platform: 'xiaohongshu',
        displayName: 'AIRumo 小红书官方号',
        accountHandle: '@airumo_xhs',
        ingestTrack: 'csv_webhook',
      },
    });
    assert.equal(xhsRes.statusCode, 201);
    const xhsAccount = xhsRes.json().account;
    const xhsWebhookSecret = xhsRes.json().webhookSecretOnce as string;
    assert.ok(xhsWebhookSecret.length === 64);
    assert.equal('encryptedCredentials' in xhsAccount, false);
    assert.equal('webhookSecretEncrypted' in xhsAccount, false);
    assert.equal('webhookTokenHash' in xhsAccount, false);

    const plainCred = 'x-bearer-secret-token-9999';
    const xRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts`,
      headers: { cookie: channelOps.cookie },
      payload: {
        platform: 'x',
        displayName: 'AIRumo X Global',
        accountHandle: '@airumo_ai',
        ingestTrack: 'official_api',
        apiCredential: plainCred,
      },
    });
    assert.equal(xRes.statusCode, 201);
    const xAccount = xRes.json().account;
    assert.equal(xAccount.hasCredentials, true);
    assert.equal(xRes.body.includes(plainCred), false);

    // Verify DB stores AES-256-GCM ciphertext
    const [dbX] = await dbHandle.db
      .select({
        encryptedCredentials: creatorChannelAccounts.encryptedCredentials,
        webhookSecretEncrypted: creatorChannelAccounts.webhookSecretEncrypted,
      })
      .from(creatorChannelAccounts)
      .where(eq(creatorChannelAccounts.id, xAccount.id));
    assert.ok(dbX?.encryptedCredentials && dbX.encryptedCredentials.split(':').length === 3);
    assert.notEqual(dbX.encryptedCredentials, plainCred);
    assert.ok(dbX?.webhookSecretEncrypted && dbX.webhookSecretEncrypted.split(':').length === 3);

    // 3. CSV import (bilingual headers + idempotent re-import)
    const today = new Date().toISOString().slice(0, 10);
    const csvText = [
      '日期,粉丝数,阅读量,点赞,收藏,评论,转发,导流点击',
      `${today},1500,9000,400,200,30,20,100`,
      '',
      '作品ID,标题,阅读量,点赞,收藏,评论,分享,点击',
      'xhs-post-1,AIRumo 效率笔记,6000,300,150,20,15,70',
    ].join('\n');
    const imp1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts/${xhsAccount.id}/import`,
      headers: { cookie: channelOps.cookie },
      payload: { format: 'csv', csvText },
    });
    assert.equal(imp1.statusCode, 200);
    assert.equal(imp1.json().snapshotsUpserted, 1);
    assert.equal(imp1.json().contentsUpserted, 1);

    // Idempotent overwrite
    const csvTextUpdated = [
      '日期,粉丝数,阅读量,点赞,收藏,评论,转发,导流点击',
      `${today},1600,9500,450,220,35,25,120`,
    ].join('\n');
    const imp2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts/${xhsAccount.id}/import`,
      headers: { cookie: channelOps.cookie },
      payload: { format: 'csv', csvText: csvTextUpdated },
    });
    assert.equal(imp2.statusCode, 200);

    // 4. Webhook push: reject bad signature (401), accept valid HMAC-SHA256 (200)
    const webhookPayload = JSON.stringify({
      snapshots: [],
      contents: [
        {
          externalContentId: 'xhs-wh-001',
          title: 'Webhook 同步笔记',
          views: 3200,
          likes: 180,
          bookmarks: 90,
          comments: 14,
          shares: 12,
          clicks: 44,
        },
      ],
    });
    const badWh = await app.inject({
      method: 'POST',
      url: `/api/webhooks/channels/${xhsAccount.id}`,
      headers: {
        'content-type': 'application/json',
        'x-channel-webhook-signature': `sha256=${'a'.repeat(64)}`,
      },
      payload: webhookPayload,
    });
    assert.equal(badWh.statusCode, 401);

    const goodSig = computeWebhookSignature(webhookPayload, xhsWebhookSecret);
    const goodWh = await app.inject({
      method: 'POST',
      url: `/api/webhooks/channels/${xhsAccount.id}`,
      headers: {
        'content-type': 'application/json',
        'x-channel-webhook-signature': `sha256=${goodSig}`,
      },
      payload: webhookPayload,
    });
    assert.equal(goodWh.statusCode, 200);
    assert.equal(goodWh.json().contentsUpserted, 1);

    // 5. Track 1 official API sync on X account & reject on csv_webhook account
    const syncWrongTrack = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts/${xhsAccount.id}/sync`,
      headers: { cookie: channelOps.cookie },
      payload: {},
    });
    assert.equal(syncWrongTrack.statusCode, 400);

    const syncX = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts/${xAccount.id}/sync`,
      headers: { cookie: channelOps.cookie },
      payload: {},
    });
    assert.equal(syncX.statusCode, 200);
    assert.equal(syncCallCount, 1);

    // 6. Permission matrix & dashboard totals
    const dashViewer = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/channels/dashboard?days=30`,
      headers: { cookie: viewer.cookie },
    });
    assert.equal(dashViewer.statusCode, 200);
    const dash = dashViewer.json();
    assert.equal(dash.totals.accountCount, 2);
    assert.equal(dash.totals.followers, 1600 + 4200); // latest XHS overwritten + X synced
    assert.equal(dash.contents.length, 3);
    assert.equal(dashViewer.body.includes(plainCred), false);

    // Viewer cannot mutate
    const viewerCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts`,
      headers: { cookie: viewer.cookie },
      payload: { platform: 'douyin', displayName: '越权账号', ingestTrack: 'csv_webhook' },
    });
    assert.equal(viewerCreate.statusCode, 403);

    const viewerImport = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts/${xhsAccount.id}/import`,
      headers: { cookie: viewer.cookie },
      payload: { format: 'csv', csvText },
    });
    assert.equal(viewerImport.statusCode, 403);

    const viewerDelete = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/channels/accounts/${xhsAccount.id}`,
      headers: { cookie: viewer.cookie },
    });
    assert.equal(viewerDelete.statusCode, 403);

    // analytics:view-only member cannot access channels dashboard
    const financeBlocked = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/channels/dashboard`,
      headers: { cookie: financeOnly.cookie },
    });
    assert.equal(financeBlocked.statusCode, 403);

    // Cross-enterprise blocked
    const crossEnt = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/channels/dashboard`,
      headers: { cookie: otherOwner.cookie },
    });
    assert.equal(crossEnt.statusCode, 403);

    // Delete cascades cleanly
    const delXhs = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/channels/accounts/${xhsAccount.id}`,
      headers: { cookie: channelOps.cookie },
    });
    assert.equal(delXhs.statusCode, 200);
    const dashAfter = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/channels/dashboard`,
      headers: { cookie: viewer.cookie },
    });
    assert.equal(dashAfter.json().totals.accountCount, 1);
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
    storage.destroy();
    await dbHandle.close();
  }
});
