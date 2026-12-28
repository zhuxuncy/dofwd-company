import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  campaignAssets,
  createDb,
  enterprises,
  loadRuntimeConfig,
  memberWorkspaceItems,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { buildChatAttachmentMetaKey, issueDshGatewayToken } from '@dofwd-company/governance';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { executeCompanyMcpTool } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import { ModelGatewayClient } from '../services/gateway-client.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

test('REQ-042: image-to-image, batch generation, auto-draft & HD Chinese SVG->PNG cards + role_a04 MCP gating', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;

  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req042-test`,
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
  const gateway = new ModelGatewayClient({
    baseUrl: `http://127.0.0.1:${config.gatewayPort}`,
    sessionSecret: config.sessionSecret,
  });

  const suffix = randomUUID().slice(0, 6);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    // 1. Register user A (owner) & user B (outsider)
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r42a-${suffix}@dofwd.local`, password: `Req042!${suffix}Aa`, displayName: '视觉验收A' },
    });
    assert.equal(regA.statusCode, 201);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    const userA = regA.json().user.id as string;
    createdUserIds.push(userA);

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r42b-${suffix}@dofwd.local`, password: `Req042!${suffix}Bb`, displayName: '外人B' },
    });
    assert.equal(regB.statusCode, 201);
    const cookieB = cookieHeader(regB, 'dc_user_sid');
    createdUserIds.push(regB.json().user.id as string);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `DualVis-${suffix}`, slug: `dv-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    // 2. Add a zero-cost synthetic_mock image model into the enterprise pool
    const provRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/providers`,
      headers: { cookie: cookieA },
      payload: {
        name: '零费用生图测试池',
        vendor: 'synthetic_mock',
        purposeScope: 'image',
        defaultModel: 'mock-image-v1',
        enabled: true,
        isImageDefault: true,
      },
    });
    assert.equal(provRes.statusCode, 201, provRes.body);

    const ctrl = await app.inject({ method: 'GET', url: `/api/enterprises/${entId}/control`, headers: { cookie: cookieA } });
    const projectCode = ctrl.json().projects[0].code as string;

    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode,
        slug: `xhs-cards-${suffix}`,
        title: '告别 4 个窗口反复切换',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '小团队产品与研发',
        brief: '把私聊、群聊与 AI 放进同一专注工作台\n关键资料与证据随时可追溯\n更快产出可发布内容',
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201, campRes.body);
    const campId = campRes.json().campaign.id as string;

    // 3. Generate initial base image with style preset
    const baseImgRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/images`,
      headers: { cookie: cookieA },
      payload: {
        prompt: '清爽浅色办公桌氛围背景',
        aspectRatio: '3:4',
        stylePresetId: 'gradient_mesh',
        setAsCover: true,
      },
    });
    assert.equal(baseImgRes.statusCode, 201, baseImgRes.body);
    const baseAssetId = baseImgRes.json().asset.id as string;
    assert.ok(baseAssetId);

    // 4. Image-to-image batch (count = 2) referencing baseAssetId
    const batchRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/images`,
      headers: { cookie: cookieA },
      payload: {
        prompt: '沿用同色系延展为轻盈卡片背景',
        aspectRatio: '3:4',
        referenceAssetId: baseAssetId,
        stylePresetId: 'liquid_glass',
        count: 2,
        setAsCover: false,
      },
    });
    assert.equal(batchRes.statusCode, 201, batchRes.body);
    const batchAssets = batchRes.json().assets as Array<{ id: string; kind: string }>;
    assert.equal(batchAssets.length, 2);
    assert.equal(batchAssets[0]?.kind, 'img2img');

    // Cross-tenant outsider MUST be rejected on card auto-draft & render
    const denyDraft = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/cards/auto-draft`,
      headers: { cookie: cookieB },
    });
    assert.equal(denyDraft.statusCode, 403);

    // 5. Auto-draft carousel cards from campaign text (zero LLM cost)
    const draftRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/cards/auto-draft`,
      headers: { cookie: cookieA },
    });
    assert.equal(draftRes.statusCode, 200, draftRes.body);
    const draft = draftRes.json() as {
      brandName: string;
      theme: 'glass' | 'editorial' | 'swiss' | 'dark_tech';
      slides: Array<Record<string, unknown>>;
    };
    assert.ok(draft.slides.length >= 3);

    // Attach base AI image as background onto slide 1 and render all slides as real HD PNGs
    draft.slides[0] = { ...draft.slides[0], backgroundAssetId: baseAssetId };
    const renderRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/cards/render`,
      headers: { cookie: cookieA },
      payload: {
        theme: draft.theme,
        aspectRatio: '3:4',
        brandName: draft.brandName,
        setFirstAsCover: true,
        slides: draft.slides,
      },
    });
    assert.equal(renderRes.statusCode, 201, renderRes.body);
    const renderedSlides = renderRes.json().slides as Array<{
      assetId: string;
      workspaceItemId: string;
      width: number;
      height: number;
    }>;
    assert.equal(renderedSlides.length, draft.slides.length);
    assert.equal(renderedSlides[0]?.width, 1080);
    assert.equal(renderedSlides[0]?.height, 1440);

    // Verify campaign_assets has card_slide rows & member_workspace_items archived cleanly without unique conflict
    const assetRows = await db.select().from(campaignAssets).where(eq(campaignAssets.campaignId, campId));
    assert.ok(assetRows.filter((a) => a.kind === 'card_slide').length === renderedSlides.length);
    const wsRows = await db.select().from(memberWorkspaceItems).where(eq(memberWorkspaceItems.enterpriseId, entId));
    assert.ok(wsRows.length >= renderedSlides.length);

    // 6. Verify company_design_cards MCP tool is strictly gated to role_a04
    const roomsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie: cookieA },
    });
    const roomId = roomsRes.json().channels[0].id as string;
    const mcpDeps = { db, gateway, storage, chatEvents };

    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          mcpDeps,
          {
            enterpriseId: entId,
            userId: userA,
            displayName: '视觉验收A',
            role: 'owner',
            permissions: ['campaign:create'],
            roomId,
            roomKind: 'channel',
            roleKey: 'role_a05',
            isGroupSession: true,
            dshSessionId: 'sess-growth-r42',
          },
          'company_design_cards',
          { slides: [{ layout: 'cover', title: '测试越权' }] },
        ),
      /role_a04|内容创作专家/,
    );

    const mcpOk = (await executeCompanyMcpTool(
      mcpDeps,
      {
        enterpriseId: entId,
        userId: userA,
        displayName: '视觉验收A',
        role: 'owner',
        permissions: ['campaign:create'],
        roomId,
        roomKind: 'dm_ai',
        roleKey: 'role_a04',
        isGroupSession: false,
        dshSessionId: 'sess-content-r42',
      },
      'company_design_cards',
      {
        campaignId: campId,
        theme: 'swiss',
        aspectRatio: '3:4',
        slides: [{ layout: 'cover', title: 'MCP 直出高清封面', subtitle: '零乱码排版验证' }],
      },
    )) as { count: number; slides: Array<{ width: number; height: number; title: string; url: string }> };
    assert.equal(mcpOk.count, 1);
    assert.equal(mcpOk.slides[0]?.width, 1080);
    assert.equal(mcpOk.slides[0]?.title, 'MCP 直出高清封面');
    const cardImgRes = await app.inject({
      method: 'GET',
      url: mcpOk.slides[0]!.url,
      headers: { cookie: cookieA },
    });
    assert.equal(cardImgRes.statusCode, 200);
    assert.equal(cardImgRes.rawPayload.subarray(0, 4).toString('hex'), '89504e47');

    // 7. Regression checks: tools/list slides schema + role filter, and MCP generated image URLs (with/without campaign + /file alias)
    const { token: mcpToken } = await issueDshGatewayToken(db, {
      enterpriseId: entId,
      instanceId: `ent-${entId}`,
    });
    const listContentRes = await app.inject({
      method: 'POST',
      url: '/api/dsh/mcp',
      headers: { authorization: `Bearer ${mcpToken}`, 'x-dofwd-role-key': 'role_a04' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    assert.equal(listContentRes.statusCode, 200);
    const contentTools = listContentRes.json().result.tools as Array<{
      name: string;
      inputSchema?: { properties?: { slides?: { items?: { type?: string } } } };
    }>;
    const cardTool = contentTools.find((t) => t.name === 'company_design_cards');
    assert.ok(cardTool, 'role_a04 tools/list should include company_design_cards');
    assert.equal(cardTool.inputSchema?.properties?.slides?.items?.type, 'object');

    const listGrowthRes = await app.inject({
      method: 'POST',
      url: '/api/dsh/mcp',
      headers: { authorization: `Bearer ${mcpToken}`, 'x-dofwd-role-key': 'role_a05' },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    });
    assert.equal(listGrowthRes.statusCode, 200);
    const growthTools = listGrowthRes.json().result.tools as Array<{ name: string }>;
    assert.ok(!growthTools.some((t) => t.name === 'company_design_cards'));

    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          mcpDeps,
          {
            enterpriseId: entId,
            userId: userA,
            displayName: '视觉验收A',
            role: 'owner',
            permissions: ['campaign:create'],
            roomId,
            roomKind: 'dm_ai',
            roleKey: 'role_a04',
            isGroupSession: false,
            dshSessionId: 'sess-content-r42',
          },
          'company_generate_image',
          { prompt: '把 https://example.com/logo.png 画在画面正中间' },
        ),
      /company_ingest_image_url/,
    );

    const mcpImgWithCamp = (await executeCompanyMcpTool(
      mcpDeps,
      {
        enterpriseId: entId,
        userId: userA,
        displayName: '视觉验收A',
        role: 'owner',
        permissions: ['campaign:create'],
        roomId,
        roomKind: 'dm_ai',
        roleKey: 'role_a04',
        isGroupSession: false,
        dshSessionId: 'sess-content-r42',
      },
      'company_generate_image',
      { campaignId: campId, prompt: '关联活动配图回归验证', aspectRatio: '3:4' },
    )) as { assetId: string; url: string; prompt: string };
    assert.equal(mcpImgWithCamp.url, `/api/enterprises/${entId}/campaigns/${campId}/assets/${mcpImgWithCamp.assetId}`);
    assert.equal(mcpImgWithCamp.prompt, '关联活动配图回归验证');

    const primaryRes = await app.inject({
      method: 'GET',
      url: mcpImgWithCamp.url,
      headers: { cookie: cookieA },
    });
    assert.equal(primaryRes.statusCode, 200);
    assert.ok(primaryRes.rawPayload.length > 0);
    const aliasRes = await app.inject({
      method: 'GET',
      url: `${mcpImgWithCamp.url}/file`,
      headers: { cookie: cookieA },
    });
    assert.equal(aliasRes.statusCode, 200);
    assert.deepEqual(aliasRes.rawPayload, primaryRes.rawPayload);

    const mcpImgNoCamp = (await executeCompanyMcpTool(
      mcpDeps,
      {
        enterpriseId: entId,
        userId: userA,
        displayName: '视觉验收A',
        role: 'owner',
        permissions: ['campaign:create'],
        roomId,
        roomKind: 'dm_ai',
        roleKey: 'role_a04',
        isGroupSession: false,
        dshSessionId: 'sess-content-r42',
      },
      'company_generate_image',
      { prompt: '无活动对话配图回归验证', aspectRatio: '3:4' },
    )) as { fileId: string; url: string; prompt: string };
    const noCampFetch = await app.inject({
      method: 'GET',
      url: mcpImgNoCamp.url,
      headers: { cookie: cookieA },
    });
    assert.equal(noCampFetch.statusCode, 200);
    assert.ok(noCampFetch.rawPayload.length > 0);

    // Simulate legacy chat image written before `.meta.json` persistence was added.
    await storage.deleteObject(buildChatAttachmentMetaKey(entId, roomId, mcpImgNoCamp.fileId));
    const legacyFetch = await app.inject({
      method: 'GET',
      url: mcpImgNoCamp.url,
      headers: { cookie: cookieA },
    });
    assert.equal(legacyFetch.statusCode, 200);
    assert.deepEqual(legacyFetch.rawPayload, noCampFetch.rawPayload);

    const legacyDownload = await app.inject({
      method: 'GET',
      url: `${mcpImgNoCamp.url}?download=1`,
      headers: { cookie: cookieA },
    });
    assert.equal(legacyDownload.statusCode, 200);
    assert.ok(String(legacyDownload.headers['content-disposition'] || '').includes('attachment'));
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
