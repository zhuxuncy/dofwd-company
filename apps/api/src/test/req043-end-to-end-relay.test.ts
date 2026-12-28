import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
import {
  addReceiptCost,
  buildStandardUtm,
  pickMatchingBrandScreenshot,
  resolveContentFormat,
  stopCampaignRelay,
} from '../services/campaign-relay.js';
import { ChatEventBus } from '../services/chat-events.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

// Valid 1x1 transparent PNG bytes for multipart logo upload assertions.
const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

function buildMultipartBody(
  fields: Record<string, string>,
  file: { fieldName: string; filename: string; contentType: string; buffer: Buffer },
): { contentType: string; body: Buffer } {
  const boundary = `----Req043Boundary${randomUUID().slice(0, 8)}`;
  const chunks: Buffer[] = [];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
    ),
  );
  chunks.push(file.buffer);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}

test('REQ-043 relay cost accumulator keeps CNY and USD strictly separate', () => {
  const step1 = addReceiptCost({}, { costMicroCny: 42_000, costMicroUsd: 0 });
  assert.deepEqual(step1, { CNY: 0.042 });

  const step2 = addReceiptCost(step1, { costMicroCny: 8_000, costMicroUsd: 15_500 });
  assert.deepEqual(step2, { CNY: 0.05, USD: 0.0155 });

  const step3 = addReceiptCost(step2, null);
  assert.deepEqual(step3, { CNY: 0.05, USD: 0.0155 });
  assert.equal('total' in step3, false);
});

test('REQ-043 relay resolveContentFormat maps channels and video mode accurately', () => {
  assert.equal(resolveContentFormat('xiaohongshu'), 'xiaohongshu');
  assert.equal(resolveContentFormat('知乎专栏'), 'zhihu');
  assert.equal(resolveContentFormat('公众号长文'), 'wechat_article');
  assert.equal(resolveContentFormat('landing'), 'landing_page');
  assert.equal(resolveContentFormat('即刻短帖'), 'short_post');
  assert.equal(resolveContentFormat('xiaohongshu', undefined, 'video'), 'short_video');
  assert.equal(resolveContentFormat('custom', 'landing_page', 'graphic'), 'landing_page');
});

test('REQ-043 relay pickMatchingBrandScreenshot selects best scene-tag match', () => {
  const shots = [
    { id: 'shot-1', title: '主界面全景', caption: '桌面工作台', sceneTags: ['全景', '首页'] },
    { id: 'shot-2', title: 'AI 群聊协作', caption: '多人与 AI 同框', sceneTags: ['群聊', '协作', 'AI'] },
    { id: 'shot-3', title: '手机端预览', caption: '移动端体验', sceneTags: ['手机', '移动'] },
  ];
  const matchedChat = pickMatchingBrandScreenshot(shots, '在群聊里直接 @AI 协作推进项目');
  assert.equal(matchedChat?.id, 'shot-2');

  const matchedMobile = pickMatchingBrandScreenshot(shots, '出门用手机端随时审校发布包');
  assert.equal(matchedMobile?.id, 'shot-3');

  assert.equal(pickMatchingBrandScreenshot([], '任意文案'), null);
});

test('REQ-043 relay buildStandardUtm appends standard utm_campaign tracking params', () => {
  const res = buildStandardUtm({
    enterpriseSlug: 'acme',
    campaignSlug: 'relay-abc123',
    channel: 'xiaohongshu',
    adapterMode: 'manual_export',
    destinationUrl: null,
  });
  assert.equal(res.utmCampaign, 'relay-abc123');
  assert.equal(
    res.utmUrl,
    '/p/acme/relay-abc123?utm_source=xiaohongshu&utm_medium=manual_export&utm_campaign=relay-abc123',
  );

  const withQuery = buildStandardUtm({
    enterpriseSlug: 'acme',
    campaignSlug: 'relay-xyz',
    channel: 'zhihu',
    adapterMode: 'public_landing',
    destinationUrl: 'https://example.com/try?ref=bio',
  });
  assert.equal(
    withQuery.utmUrl,
    'https://example.com/try?ref=bio&utm_source=zhihu&utm_medium=public_landing&utm_campaign=relay-xyz',
  );
});

test('REQ-043 relay stopCampaignRelay safely returns false for unknown relay message', () => {
  assert.equal(stopCampaignRelay('00000000-0000-0000-0000-000000000000'), false);
});

test('REQ-043 end-to-end live Postgres HTTP integration: brand pack, SSRF, relay, inbox, publish pack ZIP, backfill, reminder & handoff', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;

  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req043-test`,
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
  const chatEvents = new ChatEventBus(redis);

  const suffix = randomUUID().slice(0, 6);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    // Register owner A and outsider B
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `r43a-${suffix}@dofwd.local`,
        password: `Req043!${suffix}Aa`,
        displayName: '接力验收A',
      },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    const userA = regA.json().user.id as string;
    createdUserIds.push(userA);

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `r43b-${suffix}@dofwd.local`,
        password: `Req043!${suffix}Bb`,
        displayName: '外人B',
      },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    const cookieB = cookieHeader(regB, 'dc_user_sid');
    createdUserIds.push(regB.json().user.id as string);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: {
        name: `RelayE2E-${suffix}`,
        slug: `re-${suffix}`,
        template: 'robot-marketing',
        autoActivateTeam: true,
      },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    // 1. L1 Brand Visual Pack: profile prefs + multipart logo + SSRF rejection + cross-enterprise 403
    const profileRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/product-profile`,
      headers: { cookie: cookieA },
      payload: {
        productName: `智协工作台${suffix}`,
        tagline: '把私聊、群聊与 AI 员工收拢到一个专注空间',
        ctaText: '立即体验',
        brandAccent: '#4f46e5',
        brandDefaultTheme: 'glass',
        brandFontStyle: 'modern_sans',
      },
    });
    assert.equal(profileRes.statusCode, 200, profileRes.body);
    assert.equal(profileRes.json().profile.brandAccent, '#4f46e5');
    assert.equal(profileRes.json().profile.brandFontStyle, 'modern_sans');
    assert.equal(profileRes.json().profile.brandDefaultTheme, 'glass');

    const logoForm = buildMultipartBody(
      { kind: 'logo', title: '主 Logo' },
      { fieldName: 'file', filename: 'logo.png', contentType: 'image/png', buffer: ONE_PX_PNG },
    );
    const logoUpload = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/product-profile/brand-assets`,
      headers: { cookie: cookieA, 'content-type': logoForm.contentType },
      payload: logoForm.body,
    });
    assert.equal(logoUpload.statusCode, 201, logoUpload.body);
    const logoAssetId = logoUpload.json().asset.id as string;
    assert.ok(logoAssetId);

    const ssrfHttp = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/product-profile/brand-assets`,
      headers: { cookie: cookieA },
      payload: { kind: 'logo', imageUrl: 'http://127.0.0.1/a.png' },
    });
    assert.equal(ssrfHttp.statusCode, 400, ssrfHttp.body);

    const ssrfMeta = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/product-profile/brand-assets`,
      headers: { cookie: cookieA },
      payload: { kind: 'logo', imageUrl: 'https://169.254.169.254/latest' },
    });
    assert.equal(ssrfMeta.statusCode, 400, ssrfMeta.body);

    const outsiderLogoRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/product-profile/brand-assets/${logoAssetId}`,
      headers: { cookie: cookieB },
    });
    assert.equal(outsiderLogoRes.statusCode, 403, outsiderLogoRes.body);

    const ownerLogoRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/product-profile/brand-assets/${logoAssetId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(ownerLogoRes.statusCode, 200);
    assert.deepEqual(ownerLogoRes.rawPayload, ONE_PX_PNG);

    // 2. # 营销总控台 full relay: launch -> positioning_confirm -> confirm_positioning -> review_request + inbox
    const roomsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie: cookieA },
    });
    assert.equal(roomsRes.statusCode, 200, roomsRes.body);
    const hqRoom = (roomsRes.json().channels as Array<{ id: string; slug: string }>).find(
      (r) => r.slug === 'marketing-hq',
    );
    assert.ok(hqRoom, 'Expected default # 营销总控台 room');

    const launchRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqRoom.id}/launch-campaign-relay`,
      headers: { cookie: cookieA },
      payload: {
        goal: '告别多窗口切换，提升小团队 AI 协作效率',
        channel: 'xiaohongshu',
        mediaMode: 'graphic',
        skipPositioning: false,
      },
    });
    assert.equal(launchRes.statusCode, 201, launchRes.body);
    const launchJson = launchRes.json();
    assert.equal(launchJson.mode, 'positioning_confirm');
    assert.equal(launchJson.message.cardType, 'positioning_confirm');
    const posMsgId = launchJson.message.id as string;

    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${posMsgId}/card-action`,
      headers: { cookie: cookieA },
      payload: { action: 'confirm_positioning' },
    });
    assert.equal(confirmRes.statusCode, 200, confirmRes.body);
    const confirmJson = confirmRes.json();
    assert.equal(confirmJson.status, 'completed', JSON.stringify(confirmJson));
    assert.ok(confirmJson.reviewMessage, 'Expected review_request card after relay completes');
    assert.equal(confirmJson.reviewMessage.cardType, 'review_request');

    const reviewMsgId = confirmJson.reviewMessage.id as string;
    const reviewPayload = confirmJson.reviewMessage.cardPayload as Record<string, unknown>;
    const campaignId = confirmJson.campaignId as string;
    assert.ok(campaignId);
    const reviewAssets = reviewPayload.assets as Array<{ id: string; kind: string }>;
    assert.ok(Array.isArray(reviewAssets) && reviewAssets.length >= 1, 'Expected rendered HD PNG cards on review card');
    assert.ok(reviewPayload.guardrails, 'Expected REQ-036 guardrail report on review card');

    const inboxRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/inbox`,
      headers: { cookie: cookieA },
    });
    assert.equal(inboxRes.statusCode, 200, inboxRes.body);
    const inboxJson = inboxRes.json();
    assert.ok(inboxJson.counts.pendingReview >= 1, `Expected pendingReview >= 1, got ${JSON.stringify(inboxJson.counts)}`);

    // 3. Solo approval -> publishPack unlocked -> publish-pack.zip -> backfill_publish_url
    const guardrails = reviewPayload.guardrails as { blockingCount?: number };
    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${reviewMsgId}/card-action`,
      headers: { cookie: cookieA },
      payload: {
        action: 'review_approve',
        rationale: '单人公司验收通过',
        ...(guardrails.blockingCount && guardrails.blockingCount > 0
          ? { overrideGuardrails: true, overrideReason: '集成测试确认放行' }
          : {}),
      },
    });
    assert.equal(approveRes.statusCode, 200, approveRes.body);
    const approvedPayload = approveRes.json().message.cardPayload as {
      status: string;
      publishPack?: { ready?: boolean; zipUrl?: string };
    };
    assert.equal(approvedPayload.status, 'approved');
    assert.equal(approvedPayload.publishPack?.ready, true);

    const zipRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns/${campaignId}/publish-pack.zip`,
      headers: { cookie: cookieA },
    });
    assert.equal(zipRes.statusCode, 200, zipRes.body);
    assert.ok(String(zipRes.headers['content-type'] || '').includes('application/zip'));
    assert.equal(zipRes.rawPayload.subarray(0, 4).toString('binary'), 'PK\x03\x04');

    const backfillRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${reviewMsgId}/card-action`,
      headers: { cookie: cookieA },
      payload: {
        action: 'backfill_publish_url',
        publishedUrl: 'https://www.xiaohongshu.com/explore/req043demo',
      },
    });
    assert.equal(backfillRes.statusCode, 200, backfillRes.body);
    assert.equal(backfillRes.json().message.cardPayload.status, 'published');
    assert.equal(
      backfillRes.json().message.cardPayload.publishedUrl,
      'https://www.xiaohongshu.com/explore/req043demo',
    );

    // 4. Cohort reminder + handoff settings validation & persistence
    const reminderRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/analytics/cohort-reminder`,
      headers: { cookie: cookieA },
    });
    assert.equal(reminderRes.statusCode, 200, reminderRes.body);
    assert.equal(typeof reminderRes.json().readyCount, 'number');

    const handoffRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/settings/handoff`,
      headers: { cookie: cookieA },
      payload: {
        defaultReviewerUserId: userA,
        defaultPublisherByPlatform: { xiaohongshu: userA },
      },
    });
    assert.equal(handoffRes.statusCode, 200, handoffRes.body);
    assert.equal(handoffRes.json().defaultHandoff.defaultReviewerUserId, userA);
    assert.equal(handoffRes.json().defaultHandoff.defaultPublisherByPlatform.xiaohongshu, userA);
  } finally {
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app.close();
    await chatEvents.close();
    await redis.close();
    await dbHandle.close();
  }
});
