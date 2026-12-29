import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  CREATIVE_ARCHETYPES,
  extractExternalPostIdFromUrl,
  getChannelCreationWorkflow,
  validatePublishUrl,
} from '@dofwd-company/contracts';
import {
  campaignAssets,
  campaigns,
  createDb,
  enterprises,
  loadRuntimeConfig,
  projects,
  users,
} from '@dofwd-company/db';
import { and, eq } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { PERSONA_POLICY_VERSION } from '../dsh/config.js';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import { isChromiumAvailable } from '../services/chromium-runtime.js';
import { buildEditorialCardHtml, renderEditorialCardPng } from '../services/editorial-card-renderer.js';
import { readRasterDimensions } from '../services/raster-transcode.js';
import { ChatEventBus } from '../services/chat-events.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';
import { buildVisualCardSvg } from '../services/visual-card-renderer.js';

test('REQ-064 contracts: archetypes, workflows, URL validation and external ID extraction', () => {
  assert.equal(PERSONA_POLICY_VERSION, 'req064-v1');
  assert.equal(CREATIVE_ARCHETYPES.length, 6);
  assert.equal(getChannelCreationWorkflow('xiaohongshu').defaultAspectRatio, '3:4');
  assert.equal(getChannelCreationWorkflow('wechat_oa').defaultAspectRatio, '16:9');
  assert.equal(getChannelCreationWorkflow('douyin').mediaMode, 'video');

  const xhsUrl = 'https://www.xiaohongshu.com/explore/6b3334fd000000001b029e78?xsec_token=abc&xsec_source=pc_user';
  assert.equal(extractExternalPostIdFromUrl(xhsUrl), '6b3334fd000000001b029e78');
  assert.equal(validatePublishUrl(xhsUrl), xhsUrl);

  assert.throws(() => validatePublishUrl('javascript:alert(1)'), /仅支持 https:\/\/ 或 http:\/\//);
  assert.throws(() => validatePublishUrl('http://127.0.0.1:5190/test'), /本地或内网/);
  assert.throws(() => validatePublishUrl('http://192.168.1.10/post'), /本地或内网/);
});

test('REQ-064 renderers: default removes page badge, CTA inverted highlight, Bento spacious, 3 new layouts', async () => {
  // Legacy SVG renderer defaults to no page badge and supports explicit showPageNumber
  const svgDefault = buildVisualCardSvg({
    slide: { layout: 'bullet_list', title: '测试标题', bullets: ['条目一', '条目二'] },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 1,
  }).svg;
  assert.equal(svgDefault.includes('01 / 01'), false);

  const svgWithPage = buildVisualCardSvg({
    slide: { layout: 'bullet_list', title: '测试标题', bullets: ['条目一'] },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 3,
    slideTotal: 4,
    showPageNumber: true,
    pageNumber: 4,
    pageTotal: 4,
  }).svg;
  assert.ok(svgWithPage.includes('04 / 04'));

  // Editorial renderer: CTA contrast fix & default no page badge
  const ctaHtml = buildEditorialCardHtml({
    slide: {
      layout: 'cta',
      eyebrow: '行动引导',
      title: '先去逛一圈，再决定搭不搭',
      highlightWord: '逛一圈',
      subtitle: '打开达人广场搜一个最近的难题',
      ctaText: '立即体验',
      bullets: ['立即体验', '按场景找现成助手'],
    },
    theme: 'swiss',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 1,
    brandAccent: '#2B6BFF',
  }).html;
  assert.equal(ctaHtml.includes('class="page-badge"'), false);
  assert.ok(ctaHtml.includes('.cta-card .hl-accent'));
  assert.ok(ctaHtml.includes('class="hl-accent">逛一圈</span>'));

  // Editorial renderer: Bento spacious mode for <=4 cards without hero
  const bentoHtml = buildEditorialCardHtml({
    slide: {
      layout: 'bento_grid',
      title: '逛之前，记住四件事',
      items: [
        { title: '边界', description: '当前账号可用', icon: 'shield', tone: 'blue' },
        { title: '逛法', description: '按场景筛选', icon: 'search', tone: 'lavender' },
        { title: '看详情', description: '看示例问答', icon: 'layers', tone: 'pink' },
        { title: '进阶', description: '成为达人', icon: 'rocket', tone: 'mint' },
      ],
      ctaText: '打开达人广场试试看',
    },
    theme: 'swiss',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 1,
  }).html;
  assert.ok(bentoHtml.includes('bento-grid is-spacious'));
  assert.ok(bentoHtml.includes('bento-cta-strip'));

  // Explicit pageNumber rendering
  const pagedHtml = buildEditorialCardHtml({
    slide: { layout: 'news_brief', title: '产品快讯' },
    theme: 'swiss',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 1,
    showPageNumber: true,
    pageNumber: 4,
    pageTotal: 4,
  }).html;
  assert.ok(pagedHtml.includes('04 / 04'));

  if (isChromiumAvailable()) {
    for (const slide of [
      {
        layout: 'promo_poster' as const,
        eyebrow: '重磅上线',
        title: '一句话找到你的 AI 助手',
        subtitle: '覆盖营销、办公、内容多场景',
        statValue: '8+',
        statLabel: '精选示例',
        ctaText: '打开达人广场',
        tags: ['免费体验', '开箱即用'],
      },
      {
        layout: 'news_brief' as const,
        eyebrow: '功能更新',
        statLabel: '产品快讯',
        statValue: 'v2.4',
        title: '达人广场正式上线',
        subtitle: '无需先搭 Agent，直接按场景逛和用',
        items: [
          { title: '分类筛选', description: '按场景快速定位', badge: '新增', tone: 'blue' as const },
          { title: '达人主页', description: '查看作者公开合集', tone: 'lavender' as const },
        ],
      },
      {
        layout: 'stat_highlight' as const,
        eyebrow: '效率参考',
        title: '从零起步更快',
        statValue: '3 步',
        statLabel: '找到可用助手并开始协作',
        items: [
          { title: '按场景搜', description: '关键词直达匹配助手', icon: 'search', tone: 'blue' as const },
          { title: '先看示例', description: '减少盲试时间', icon: 'layers', tone: 'mint' as const },
        ],
      },
    ]) {
      const rendered = await renderEditorialCardPng({
        slide,
        theme: 'swiss',
        aspectRatio: '3:4',
        slideIndex: 0,
        slideTotal: 1,
        brandName: 'AIRumo',
        brandAccent: '#2B6BFF',
      });
      const dims = readRasterDimensions(rendered.buffer);
      assert.equal(dims?.width, 1080);
      assert.equal(dims?.height, 1440);
      assert.ok(rendered.buffer.length > 20_000, `${slide.layout} PNG unexpectedly small`);
    }
  }
});

test('REQ-064 MCP integration: 3-step guardrail, storyboard sync, replaceAssetId, backfill URL & metadata update', async () => {
  const config = loadRuntimeConfig();
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req064-test`,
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
  const gateway = {} as ModelGatewayClient;

  const suffix = randomUUID().slice(0, 6);
  let createdEntId: string | null = null;
  let createdUserId: string | null = null;
  try {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req064-${suffix}@dofwd.local`,
        password: `Req064!${suffix}Aa`,
        displayName: 'REQ064 Tester',
      },
    });
    assert.equal(reg.statusCode, 201);
    const rawCookie = reg.headers['set-cookie'];
    const list = Array.isArray(rawCookie) ? rawCookie : typeof rawCookie === 'string' ? [rawCookie] : [];
    const cookie = String(list.find((item) => String(item).startsWith('dc_user_sid=')) ?? '').split(';')[0]!;
    assert.ok(cookie);
    const userId = reg.json().user.id as string;
    createdUserId = userId;

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: {
        name: `REQ064 Co ${suffix}`,
        slug: `req064-${suffix}`,
        template: 'robot-marketing',
      },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntId = entId;

    const actRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/activate-recommended`,
      headers: { cookie },
      payload: {},
    });
    assert.equal(actRes.statusCode, 200);

    const [proj] = await db
      .select()
      .from(projects)
      .where(eq(projects.enterpriseId, entId))
      .limit(1);
    const projectCode = proj!.code;

    const actor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId,
      displayName: 'REQ064 Tester',
      role: 'owner',
      permissions: [
        'campaign:create',
        'campaign:review',
        'channels:manage',
        'product:edit',
        'analytics:view',
      ],
      roleKey: 'role_a04',
      roomId: randomUUID(),
      dshSessionId: `sess-${randomUUID().slice(0, 8)}`,
      roomKind: 'thread',
      isGroupSession: false,
    };

    const mcpDeps = { db, storage, chatEvents, gateway };

    // 1. Create draft with creativeArchetype
    const draftRes = (await executeCompanyMcpTool(mcpDeps, actor, 'company_create_campaign_draft', {
      projectCode,
      title: '旧活动列表标题',
      channel: 'xiaohongshu',
      targetAudience: 'AI 工具新手',
      brief: '介绍达人广场核心用途',
      creativeArchetype: 'tutorial_guide',
    })) as { campaign: { id: string; creativeArchetype: string; creationStage: string } };
    const campaignId = draftRes.campaign.id;
    assert.equal(draftRes.campaign.creativeArchetype, 'tutorial_guide');
    assert.equal(draftRes.campaign.creationStage, 'brief');

    // 2. Anti-skip guardrail blocks rendering cards before storyboard
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, actor, 'company_design_cards', {
          campaignId,
          slides: [{ layout: 'editorial_cover', title: '抢跑测试封面' }],
        }),
      /company_save_visual_storyboard/,
    );

    // 3. Save storyboard as draft -> still blocks rendering until confirmed
    await executeCompanyMcpTool(mcpDeps, actor, 'company_save_visual_storyboard', {
      campaignId,
      archetype: 'tutorial_guide',
      purposeSummary: '带新手逛懂达人广场',
      setNarrative: '先钩子破误区，再展示全景功能与行动收口',
      visualMood: 'soft_tutorial',
      recommendedTheme: 'swiss',
      aspectRatio: '3:4',
      countRationale: '2 张最小递进组验证：封面引流 + 四件事收尾',
      confirmedByUser: false,
      slots: [
        {
          slotIndex: 1,
          role: '钩子封面',
          meaning: '达人广场像陈列架，不用先搭 Agent',
          readerTakeaway: '愿意滑下去看',
          layout: 'editorial_cover',
        },
        {
          slotIndex: 2,
          role: '行动收尾',
          meaning: '提醒按需选助手并行动体验',
          relationToPrev: '承接封面引流给出收口指南',
          readerTakeaway: '打开平台试搜一次',
          layout: 'cta',
        },
      ],
    });
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, actor, 'company_design_cards', {
          campaignId,
          slides: [{ layout: 'editorial_cover', title: '未确认企划抢跑' }],
        }),
      /company_save_visual_storyboard/,
    );

    // 4. Advance storyboard confirmation -> rendering succeeds & auto-binds slots
    await executeCompanyMcpTool(mcpDeps, actor, 'company_advance_campaign_stage', {
      campaignId,
      step: 'confirm_storyboard',
    });

    const cardsRes = (await executeCompanyMcpTool(mcpDeps, actor, 'company_design_cards', {
      campaignId,
      theme: 'swiss',
      aspectRatio: '3:4',
      setFirstAsCover: true,
      slides: [
        {
          layout: 'editorial_cover',
          title: '达人广场像陈列架',
          highlightWord: '陈列架',
          storyboardSlotIndex: 1,
        },
        {
          layout: 'cta',
          title: '先去逛一圈再决定',
          highlightWord: '逛一圈',
          ctaText: '立即体验',
          storyboardSlotIndex: 2,
        },
      ],
    })) as { count: number; slides: Array<{ assetId: string }> };
    assert.equal(cardsRes.count, 2);
    const oldCoverId = cardsRes.slides[0]!.assetId;
    const oldCtaId = cardsRes.slides[1]!.assetId;

    const [afterRender] = await db
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, entId)));
    assert.equal(afterRender?.creationStage, 'visuals_ready');
    assert.equal(afterRender?.visualStoryboardJson?.slots[0]?.linkedAssetId, oldCoverId);
    assert.equal(afterRender?.visualStoryboardJson?.slots[1]?.linkedAssetId, oldCtaId);

    // 5. replaceAssetId replaces cover in place, inherits isCover, deletes old asset, updates storyboard
    const replaceRes = (await executeCompanyMcpTool(mcpDeps, actor, 'company_design_cards', {
      campaignId,
      theme: 'swiss',
      aspectRatio: '3:4',
      replaceAssetId: oldCoverId,
      slides: [
        {
          layout: 'promo_poster',
          title: '新版封面海报',
          ctaText: '马上逛',
          storyboardSlotIndex: 1,
        },
      ],
    })) as { slides: Array<{ assetId: string }> };
    const newCoverId = replaceRes.slides[0]!.assetId;
    assert.notEqual(newCoverId, oldCoverId);

    const remainingAssets = await db
      .select()
      .from(campaignAssets)
      .where(and(eq(campaignAssets.campaignId, campaignId), eq(campaignAssets.enterpriseId, entId)));
    assert.equal(remainingAssets.length, 2);
    assert.equal(remainingAssets.some((a) => a.id === oldCoverId), false);
    const newCoverRow = remainingAssets.find((a) => a.id === newCoverId);
    assert.equal(newCoverRow?.isCover, true);

    const [afterReplace] = await db
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, entId)));
    assert.equal(afterReplace?.visualStoryboardJson?.slots[0]?.linkedAssetId, newCoverId);

    // Foreign/non-existent replaceAssetId fails cleanly without deleting existing assets
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, actor, 'company_design_cards', {
          campaignId,
          replaceAssetId: randomUUID(),
          slides: [{ layout: 'promo_poster', title: '不会删旧图' }],
        }),
      /不存在或不属于当前活动/,
    );

    // 6. Backfill rejects draft / in_review, succeeds on approved/exported/published
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, actor, 'company_backfill_campaign_publish_url', {
          campaignId,
          publishedUrl: 'https://www.xiaohongshu.com/explore/6b3334fd000000001b029e78',
        }),
      /仅已批准/,
    );

    await db
      .update(campaigns)
      .set({ status: 'approved', updatedAt: new Date() })
      .where(eq(campaigns.id, campaignId));

    // Update metadata & tags without resetting approved status
    const metaRes = (await executeCompanyMcpTool(mcpDeps, actor, 'company_update_campaign_metadata', {
      campaignId,
      title: '达人广场小红书笔记（已修正标题）',
      tags: ['#AIRumo', '达人广场', 'AI助手'],
    })) as { title: string; status: string };
    assert.equal(metaRes.title, '达人广场小红书笔记（已修正标题）');
    assert.equal(metaRes.status, 'approved');

    // Backfill URL directly from approved
    const backfillRes = (await executeCompanyMcpTool(mcpDeps, actor, 'company_backfill_campaign_publish_url', {
      campaignId,
      publishedUrl: 'https://www.xiaohongshu.com/explore/6b3334fd000000001b029e78?xsec_token=tok&xsec_source=pc_user',
    })) as { status: string; externalPostId: string; publishedUrl: string };
    assert.equal(backfillRes.status, 'published');
    assert.equal(backfillRes.externalPostId, '6b3334fd000000001b029e78');

    // Unauthorized role cannot backfill
    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          mcpDeps,
          { ...actor, role: 'member', permissions: ['campaign:create'] },
          'company_backfill_campaign_publish_url',
          {
            campaignId,
            publishedUrl: 'https://www.xiaohongshu.com/explore/6b3334fd000000001b029e78',
          },
        ),
      /缺少/,
    );
  } finally {
    if (createdEntId) {
      await db.delete(enterprises).where(eq(enterprises.id, createdEntId)).catch(() => undefined);
    }
    if (createdUserId) {
      await db.delete(users).where(eq(users.id, createdUserId)).catch(() => undefined);
    }
    await app.close().catch(() => undefined);
    await redis.close().catch(() => undefined);
    await dbHandle.close();
  }
});
