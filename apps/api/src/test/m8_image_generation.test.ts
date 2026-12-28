import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  accountModelDefaults,
  campaignAssets,
  campaigns,
  createDb,
  deriveGatewayInternalToken,
  enterpriseProductProfiles,
  enterprises,
  evidenceItems,
  loadRuntimeConfig,
  modelProviders,
  modelRequests,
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

function assertPngMagic(buf: Buffer) {
  assert.ok(buf.length > 64, 'expected non-empty PNG');
  assert.equal(buf[0], 0x89);
  assert.equal(buf[1], 0x50);
  assert.equal(buf[2], 0x4e);
  assert.equal(buf[3], 0x47);
}

test('REQ-016 integration: real image generation (synthetic_mock PNG), S3 storage, cover switching, cross-enterprise 403, no silent fallback, and evidence revocation cover block', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Idempotency check for 0009_campaign_images.sql
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-m8-test`,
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
  const gatewayServer = buildGatewayServer({
    db: dbHandle.db,
    masterKeyHex: config.gatewayMasterKey,
    internalToken,
  });
  await new Promise<void>((resolveListen) => gatewayServer.listen(0, '127.0.0.1', resolveListen));
  const gatewayPort = (gatewayServer.address() as AddressInfo).port;
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;

  const suffix = randomUUID().slice(0, 8);
  const createdEnterpriseIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdS3Keys: string[] = [];

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl,
  });

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `m8-a-${suffix}@test.local`, displayName: '配图测试员甲', password: 'UserPass123!' },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    createdUserIds.push(regA.json().user.id);

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `m8-b-${suffix}@test.local`, displayName: '外部账号乙', password: 'UserPass123!' },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    const cookieB = cookieHeader(regB, 'dc_user_sid');
    createdUserIds.push(regB.json().user.id);

    const entSlug = `m8-airumo-${suffix}`;
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: {
        name: 'AIRumo 配图测试公司',
        slug: entSlug,
        template: 'robot-marketing',
        autoActivateTeam: true,
        productPreset: 'airumo',
      },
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
    const humanReviewer = snap.json().actors.find(
      (a: { kind: string; roles: string[] }) => a.kind === 'human' && a.roles.includes('A09'),
    );

    const evList = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/evidence?status=active`,
      headers: { cookie: cookieA },
    });
    const evId = evList.json().items[0].id as string;

    const lpSlug = `cover-${suffix}`;
    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode,
        slug: lpSlug,
        title: 'AIRumo 封面配图验证',
        channel: 'landing',
        adapterMode: 'public_landing',
        contentFormat: 'landing_page',
        destinationUrl: 'https://airumo.cn/zh/',
        targetAudience: '独立开发者与产品团队',
        brief: '验证真实图片生成、封面切换、公开展示与撤证阻断全链路。',
        citedEvidenceIds: [evId],
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201, campRes.body);
    const campId = campRes.json().campaign.id as string;

    // 1. Add a chat model and try calling image gen explicitly with it -> 400.
    const chatProv = await app.inject({
      method: 'POST',
      url: '/api/personal/models/providers',
      headers: { cookie: cookieA },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'chat',
        name: `M8对话模型-${suffix}`,
        defaultModel: 'mock-robot-v1',
      },
    });
    assert.equal(chatProv.statusCode, 201);
    const chatProvId = chatProv.json().provider.id as string;

    // Save defaults with NO image model yet -> auto-route returns 404 (unless platform has an enabled image model).
    await app.inject({
      method: 'POST',
      url: '/api/personal/models/defaults',
      headers: { cookie: cookieA },
      payload: {
        version: 0,
        mode: 'custom',
        choices: { chat: chatProvId, reasoning: chatProvId, vision: null, image: null },
      },
    });

    const wrongKindRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/images`,
      headers: { cookie: cookieA },
      payload: { prompt: '不应该允许文本模型生图', aspectRatio: '16:9', providerId: chatProvId },
    });
    assert.equal(wrongKindRes.statusCode, 400, wrongKindRes.body);

    // 2. Add synthetic_mock image model and pin as account default image model.
    const imgProv = await app.inject({
      method: 'POST',
      url: '/api/personal/models/providers',
      headers: { cookie: cookieA },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'image',
        name: `M8零费用生图-${suffix}`,
        defaultModel: 'mock-image-v1',
      },
    });
    assert.equal(imgProv.statusCode, 201, imgProv.body);
    const imgProvId = imgProv.json().provider.id as string;

    const saveDefImg = await app.inject({
      method: 'POST',
      url: '/api/personal/models/defaults',
      headers: { cookie: cookieA },
      payload: {
        version: 1,
        mode: 'custom',
        choices: { chat: chatProvId, reasoning: chatProvId, vision: null, image: imgProvId },
      },
    });
    assert.equal(saveDefImg.statusCode, 200, saveDefImg.body);

    // 3. Generate two images (16:9 and 3:4) -> verify real PNG bytes from S3.
    const gen1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/images`,
      headers: { cookie: cookieA },
      payload: { prompt: 'AIRumo 清爽浅色液态玻璃桌面封面', aspectRatio: '16:9', setAsCover: true },
    });
    assert.equal(gen1.statusCode, 201, gen1.body);
    const asset1Id = gen1.json().asset.id as string;

    const gen2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/images`,
      headers: { cookie: cookieA },
      payload: { prompt: 'AIRumo 小红书竖版效率工具海报', aspectRatio: '3:4', setAsCover: false },
    });
    assert.equal(gen2.statusCode, 201, gen2.body);
    const asset2Id = gen2.json().asset.id as string;

    const assetRows = await dbHandle.db
      .select({ id: campaignAssets.id, objectKey: campaignAssets.objectKey })
      .from(campaignAssets)
      .where(inArray(campaignAssets.campaignId, [campId]));
    for (const r of assetRows) createdS3Keys.push(r.objectKey);

    const imgGet1 = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns/${campId}/assets/${asset1Id}?download=1`,
      headers: { cookie: cookieA },
    });
    assert.equal(imgGet1.statusCode, 200);
    assert.equal(imgGet1.headers['content-type'], 'image/png');
    assert.match(String(imgGet1.headers['content-disposition']), /attachment/);
    assertPngMagic(imgGet1.rawPayload);

    // 4. Cross-enterprise isolation: User B gets 403 on view, set cover, delete.
    const crossGet = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns/${campId}/assets/${asset1Id}`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossGet.statusCode, 403);
    const crossCover = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/assets/${asset2Id}/cover`,
      headers: { cookie: cookieB },
      payload: {},
    });
    assert.equal(crossCover.statusCode, 403);
    const crossDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/campaigns/${campId}/assets/${asset2Id}`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossDel.statusCode, 403);

    // 5. Switch cover to asset2, delete asset1.
    const switchCover = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/assets/${asset2Id}/cover`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(switchCover.statusCode, 200);
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/campaigns/${campId}/assets/${asset1Id}`,
      headers: { cookie: cookieA },
    });
    assert.equal(delRes.statusCode, 200);

    // 6. Disabling pinned default image model blocks auto-route with 409 (no silent switch).
    await app.inject({
      method: 'PATCH',
      url: `/api/personal/models/providers/${imgProvId}`,
      headers: { cookie: cookieA },
      payload: { enabled: false },
    });
    const blockedGen = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/images`,
      headers: { cookie: cookieA },
      payload: { prompt: '停用后不应静默切模型', aspectRatio: '1:1' },
    });
    assert.equal(blockedGen.statusCode, 409, blockedGen.body);

    // 7. Generate copy, approve, publish landing page -> public cover returns PNG -> revoke evidence blocks cover!
    const genCopy = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/generate`,
      headers: { cookie: cookieA },
      payload: { asyncQueue: false },
    });
    assert.equal(genCopy.statusCode, 200, genCopy.body);

    const revRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/reviews`,
      headers: { cookie: cookieA },
      payload: { reviewerActorId: humanReviewer.id, decision: 'approved', rationale: '核验封面与文案通过' },
    });
    assert.equal(revRes.statusCode, 201, revRes.body);

    const pubRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/publish`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(pubRes.statusCode, 200, pubRes.body);

    const pubLanding = await app.inject({
      method: 'GET',
      url: `/api/public/p/${entSlug}/${lpSlug}`,
    });
    assert.equal(pubLanding.statusCode, 200, pubLanding.body);
    assert.ok(pubLanding.json().campaign.coverImageUrl);

    const pubCover = await app.inject({
      method: 'GET',
      url: pubLanding.json().campaign.coverImageUrl,
    });
    assert.equal(pubCover.statusCode, 200);
    assert.equal(pubCover.headers['content-type'], 'image/png');
    assertPngMagic(pubCover.rawPayload);

    // Revoke evidence -> public cover MUST immediately be blocked (404/409).
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/evidence/${evId}/revoke`,
      headers: { cookie: cookieA },
      payload: { reason: '验证撤证后公开封面同步下线' },
    });
    assert.equal(revokeRes.statusCode, 200, revokeRes.body);

    const blockedCover = await app.inject({
      method: 'GET',
      url: pubLanding.json().campaign.coverImageUrl,
    });
    assert.ok(blockedCover.statusCode === 404 || blockedCover.statusCode === 409, `expected 404/409, got ${blockedCover.statusCode}`);
  } finally {
    await app.close();
    await new Promise<void>((resolveClose) => gatewayServer.close(() => resolveClose()));
    for (const key of createdS3Keys) {
      await storage.deleteObject(key).catch(() => undefined);
    }
    if (createdEnterpriseIds.length > 0) {
      await dbHandle.db.delete(campaignAssets).where(inArray(campaignAssets.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(campaigns).where(inArray(campaigns.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(evidenceItems).where(inArray(evidenceItems.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(enterpriseProductProfiles).where(inArray(enterpriseProductProfiles.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(modelRequests).where(inArray(modelRequests.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEnterpriseIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(accountModelDefaults).where(inArray(accountModelDefaults.userId, createdUserIds));
      await dbHandle.db.delete(modelProviders).where(inArray(modelProviders.ownerUserId, createdUserIds));
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
