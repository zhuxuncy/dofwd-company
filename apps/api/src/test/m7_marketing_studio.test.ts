import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  accountModelDefaults,
  campaignConversions,
  campaignCtaClicks,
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

test('REQ-015 integration: marketing studio, auto-activate, AIRumo preset, AI ideas/deliverables/rewrite, public CTA & analytics', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Idempotency check on 0008_marketing_studio.sql
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-m7-test`,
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

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl,
  });

  try {
    // Register User A & User B
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `m7-a-${suffix}@test.local`, displayName: '营销负责人', password: 'UserPass123!' },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    createdUserIds.push(regA.json().user.id);

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `m7-b-${suffix}@test.local`, displayName: '外部访客账号', password: 'UserPass123!' },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    const cookieB = cookieHeader(regB, 'dc_user_sid');
    createdUserIds.push(regB.json().user.id);

    // 1. Default create preserves draft bindings (M1 backward compatibility).
    const entDefault = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: '兼容校验公司', slug: `m7-def-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entDefault.statusCode, 201, entDefault.body);
    const entDefaultId = entDefault.json().enterprise.id as string;
    createdEnterpriseIds.push(entDefaultId);
    const defSnap = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entDefaultId}/control`,
      headers: { cookie: cookieA },
    });
    assert.equal(defSnap.json().revision, 0);
    assert.ok(defSnap.json().bindings.some((b: { status: string }) => b.status === 'draft'));

    // 2. Create AIRumo Marketing Studio with autoActivateTeam + productPreset='airumo'.
    const entSlug = `m7-airumo-${suffix}`;
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: {
        name: 'AIRumo 营销推广部',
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
    assert.equal(snap.json().revision, 1);
    assert.equal(
      snap.json().bindings.filter((b: { status: string }) => b.status === 'draft').length,
      0,
    );
    const projectCode = snap.json().projects[0].code as string;
    const humanReviewer = snap.json().actors.find(
      (a: { kind: string; roles: string[] }) => a.kind === 'human' && a.roles.includes('A09'),
    );
    assert.ok(humanReviewer);

    // 3. Verify AIRumo profile + 3 seeded evidence items + cross-enterprise 403 + unsafe URL 400.
    const profGet = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/product-profile`,
      headers: { cookie: cookieA },
    });
    assert.equal(profGet.statusCode, 200, profGet.body);
    assert.equal(profGet.json().profile.productName, 'AIRumo');
    assert.equal(profGet.json().profile.websiteUrl, 'https://airumo.cn/zh/');

    const evList = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/evidence?status=active`,
      headers: { cookie: cookieA },
    });
    assert.equal(evList.statusCode, 200);
    assert.equal(evList.json().items.length, 3);
    const evIds = evList.json().items.map((item: { id: string }) => item.id);

    const badUrlPut = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/product-profile`,
      headers: { cookie: cookieA },
      payload: {
        productName: 'AIRumo',
        websiteUrl: 'javascript:alert(1)',
        downloadUrl: '',
      },
    });
    assert.equal(badUrlPut.statusCode, 400, badUrlPut.body);

    const crossProf = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/product-profile`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossProf.statusCode, 403);
    const crossAna = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/marketing/analytics`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossAna.statusCode, 403);

    // 4. Configure account-level synthetic_mock default model so AI flows route via account defaults.
    const provRes = await app.inject({
      method: 'POST',
      url: '/api/personal/models/providers',
      headers: { cookie: cookieA },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'chat',
        name: `M7零费用模拟-${suffix}`,
        defaultModel: 'mock-robot-v1',
      },
    });
    assert.equal(provRes.statusCode, 201, provRes.body);
    const mockProvId = provRes.json().provider.id as string;

    const saveDef = await app.inject({
      method: 'POST',
      url: '/api/personal/models/defaults',
      headers: { cookie: cookieA },
      payload: {
        version: 0,
        mode: 'custom',
        choices: { chat: mockProvId, reasoning: mockProvId, vision: null, image: null },
      },
    });
    assert.equal(saveDef.statusCode, 200, saveDef.body);

    // 5. AI marketing ideas endpoint
    const ideasRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/marketing/ideas`,
      headers: { cookie: cookieA },
      payload: { count: 4, channels: ['xiaohongshu', 'zhihu', 'short_video', 'landing_page'] },
    });
    assert.equal(ideasRes.statusCode, 200, ideasRes.body);
    assert.equal(ideasRes.json().ideas.length, 4);
    assert.ok(ideasRes.json().ideas[0].title.includes('AIRumo'));

    // 6. Create & generate a Xiaohongshu campaign + AI rewrite + metrics backfill
    const xhsCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode,
        slug: `xhs-${suffix}`,
        title: '告别多窗口切换｜AIRumo 体验',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        destinationUrl: 'https://airumo.cn/zh/',
        targetAudience: '独立开发者与创作者',
        brief: '突出人与 AI 的统一会话空间，避免来回切换聊天工具与 AI 网页。',
        citedEvidenceIds: evIds,
        budgetUnits: 1,
      },
    });
    assert.equal(xhsCreate.statusCode, 201, xhsCreate.body);
    const xhsId = xhsCreate.json().campaign.id as string;

    const xhsGen = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${xhsId}/generate`,
      headers: { cookie: cookieA },
      payload: { asyncQueue: false },
    });
    assert.equal(xhsGen.statusCode, 200, xhsGen.body);
    assert.equal(xhsGen.json().campaign.status, 'in_review');
    assert.ok(xhsGen.json().campaign.deliverablesJson.titleOptions.length >= 2);
    assert.ok(xhsGen.json().campaign.deliverablesJson.hashtags.length >= 2);

    const rewriteRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${xhsId}/rewrite`,
      headers: { cookie: cookieA },
      payload: {
        stylePreset: 'contrast',
        instruction: '强化使用前后效率对比',
        applyImmediately: true,
      },
    });
    assert.equal(rewriteRes.statusCode, 200, rewriteRes.body);
    assert.ok(rewriteRes.json().campaign.revisionNo >= 2);

    const xhsMetrics = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${xhsId}/metrics`,
      headers: { cookie: cookieA },
      payload: { views: 3200, likes: 180, bookmarks: 95, comments: 24, shares: 16, manualClicks: 42 },
    });
    assert.equal(xhsMetrics.statusCode, 200, xhsMetrics.body);

    // 7. Create, generate, approve, and publish a dedicated landing page -> CTA click -> conversion dedup
    const lpSlug = `lp-${suffix}`;
    const lpCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode,
        slug: lpSlug,
        title: 'AIRumo 效率先行者体验专题',
        channel: 'landing',
        adapterMode: 'public_landing',
        contentFormat: 'landing_page',
        destinationUrl: 'https://airumo.cn/zh/',
        targetAudience: '小团队与知识工作者',
        brief: '引导访客点击前往 AIRumo 官网下载桌面端或提交内测试用申请。',
        citedEvidenceIds: evIds,
        budgetUnits: 1,
      },
    });
    assert.equal(lpCreate.statusCode, 201, lpCreate.body);
    const lpId = lpCreate.json().campaign.id as string;

    const lpGen = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${lpId}/generate`,
      headers: { cookie: cookieA },
      payload: { asyncQueue: false },
    });
    assert.equal(lpGen.statusCode, 200, lpGen.body);
    assert.ok(lpGen.json().campaign.deliverablesJson.landingHighlights.length >= 2);

    const lpReview = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${lpId}/reviews`,
      headers: { cookie: cookieA },
      payload: {
        reviewerActorId: humanReviewer.id,
        decision: 'approved',
        rationale: 'AIRumo 产品依据与描述核验无误，同意上线',
      },
    });
    assert.equal(lpReview.statusCode, 201, lpReview.body);

    const lpPub = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${lpId}/publish`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(lpPub.statusCode, 200, lpPub.body);

    // Public unauthenticated landing read
    const pubGet = await app.inject({
      method: 'GET',
      url: `/api/public/p/${entSlug}/${lpSlug}`,
    });
    assert.equal(pubGet.statusCode, 200, pubGet.body);
    assert.equal(pubGet.json().productProfile.productName, 'AIRumo');
    assert.equal(pubGet.json().campaign.destinationUrl, 'https://airumo.cn/zh/');

    // Public CTA click tracking
    const clickRes = await app.inject({
      method: 'POST',
      url: `/api/public/p/${entSlug}/${lpSlug}/cta-click`,
      payload: { visitorKey: `vis-${suffix}`, utmSource: 'xiaohongshu', utmMedium: 'social', utmCampaign: lpSlug },
    });
    assert.equal(clickRes.statusCode, 201, clickRes.body);
    assert.equal(clickRes.json().totalClicks, 1);

    // Public conversion + deduplication
    const conv1 = await app.inject({
      method: 'POST',
      url: `/api/public/p/${entSlug}/${lpSlug}/conversions`,
      payload: {
        visitorKey: `vis-${suffix}`,
        contactName: '林测试',
        contactEmail: `lead-${suffix}@example.com`,
        organization: '示例产品小组',
        consentAccepted: true,
        utmSource: 'xiaohongshu',
      },
    });
    assert.equal(conv1.statusCode, 201, conv1.body);
    assert.equal(conv1.json().deduplicated, false);

    const conv2 = await app.inject({
      method: 'POST',
      url: `/api/public/p/${entSlug}/${lpSlug}/conversions`,
      payload: {
        visitorKey: `vis-${suffix}`,
        contactName: '林测试',
        contactEmail: `lead-${suffix}@example.com`,
        consentAccepted: true,
      },
    });
    assert.equal(conv2.statusCode, 200, conv2.body);
    assert.equal(conv2.json().deduplicated, true);

    // 8. Analytics & AI Review Insights
    const analyticsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/marketing/analytics`,
      headers: { cookie: cookieA },
    });
    assert.equal(analyticsRes.statusCode, 200, analyticsRes.body);
    const summary = analyticsRes.json().summary;
    assert.equal(summary.totalCampaigns, 2);
    assert.equal(summary.publishedCampaigns, 1);
    assert.equal(summary.totalViews, 3200);
    assert.equal(summary.totalInteractions, 315);
    assert.equal(summary.totalCtaClicks, 43); // 42 manual + 1 landing CTA click
    assert.equal(summary.totalConversions, 1);
    assert.equal(analyticsRes.json().recentLeads.length, 1);

    const insightsRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/marketing/review-insights`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(insightsRes.statusCode, 200, insightsRes.body);
    assert.ok(insightsRes.json().summary.length > 5);
    assert.ok(insightsRes.json().nextActions.length >= 2);
  } finally {
    await app.close();
    await new Promise<void>((resolveClose) => gatewayServer.close(() => resolveClose()));
    if (createdEnterpriseIds.length > 0) {
      await dbHandle.db.delete(campaignCtaClicks).where(inArray(campaignCtaClicks.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(campaignConversions).where(inArray(campaignConversions.enterpriseId, createdEnterpriseIds));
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
