import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AI_ROLE_SPEC_MAP } from '@dofwd-company/contracts';
import {
  createDb,
  enterprises,
  knowledgeDocs,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import {
  buildCoordinatorPersona,
  buildRolePersona,
  PERSONA_POLICY_VERSION,
} from '../dsh/config.js';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { formatProductProfileForPrompt } from '../services/marketing-ai.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';
import {
  buildVisualCardSvg,
  resolveBrandVisualPalette,
} from '../services/visual-card-renderer.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

test('REQ-060 unit: Clean Light palette tokens, tenant derivation, SVG panel, Prompt & Persona', () => {
  assert.ok(PERSONA_POLICY_VERSION.startsWith('req0'), 'persona policy version must be set');

  const airumo = resolveBrandVisualPalette('glass', '#2b6bff');
  assert.equal(airumo.mode, 'light');
  assert.equal(airumo.canvasBg, '#e9eef5');
  assert.equal(airumo.panelBg, '#f7f9fc');
  assert.equal(airumo.cardSurface, '#f7f7f8');
  assert.equal(airumo.border, '#e9e9ea');
  assert.equal(airumo.primaryAccent, '#2b6bff');
  assert.equal(airumo.accentText, '#2960df');
  assert.equal(airumo.accentSoft, '#eef3ff');
  assert.equal(airumo.textPrimary, '#1f2329');
  assert.equal(airumo.textBody, '#35383e');
  assert.equal(airumo.textMuted, '#67696d');
  assert.ok(airumo.promptPaletteLine.includes('#2B6BFF'));
  assert.ok(airumo.promptPaletteLine.includes('#E9EEF5'));
  assert.ok(airumo.promptPaletteLine.includes('严禁深色黑底'));

  // Other tenant accents derive harmonized soft background & readable accentText dynamically.
  const emerald = resolveBrandVisualPalette('glass', '#10b981');
  assert.equal(emerald.primaryAccent, '#10b981');
  assert.notEqual(emerald.accentSoft, '#eef3ff');
  assert.notEqual(emerald.accentText, '#2960df');
  assert.match(emerald.accentSoft, /^#[0-9a-f]{6}$/);
  assert.match(emerald.accentText, /^#[0-9a-f]{6}$/);

  const { svg } = buildVisualCardSvg({
    slide: {
      layout: 'bullet_list',
      eyebrow: '清爽浅色',
      title: '对齐 AIRumo 设计语言',
      bullets: ['外层浅灰蓝画布', '主工作区大圆角卡片'],
      footer: 'AIRumo',
    },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 2,
    brandName: 'AIRumo',
    brandAccent: '#2b6bff',
  });
  assert.ok(svg.includes('#e9eef5'), 'glass SVG must render Clean Light outer canvas');
  assert.ok(svg.includes('#f7f9fc'), 'glass SVG must render Clean Light panel');
  assert.ok(svg.includes('#e9e9ea'), 'glass SVG must render Clean Light hairline border');
  assert.ok(svg.includes('#2960df'), 'glass SVG must render #2960df readable accent text');
  assert.ok(svg.includes('#eef3ff'), 'glass SVG must render #eef3ff soft accent tint');
  assert.ok(!svg.includes('#06b6d4'), 'glass SVG must remove legacy cyan circle');

  const promptSummary = formatProductProfileForPrompt({
    enterpriseId: 'ent-test',
    productName: 'AIRumo',
    tagline: '人与 AI 的协作空间',
    websiteUrl: 'https://airumo.cn/zh/',
    downloadUrl: '',
    summary: '',
    targetAudiences: [],
    valueProps: [],
    useCases: [],
    differentiators: [],
    brandTone: '克制专业',
    brandAccent: '#2b6bff',
    brandDefaultTheme: 'glass',
    brandFontStyle: 'modern_sans',
    brandLogo: null,
    brandLogoDark: null,
    brandScreenshots: [],
    ctaText: '',
    forbiddenClaims: [],
    operatingPrinciples: [],
    updatedAt: new Date(),
  });
  assert.ok(promptSummary.includes('品牌视觉规范'));
  assert.ok(promptSummary.includes('#2B6BFF'));
  assert.ok(promptSummary.includes('#E9EEF5'));

  const roleA04Persona = buildRolePersona(AI_ROLE_SPEC_MAP.role_a04);
  assert.ok(roleA04Persona.includes('visualPalette'));
  assert.ok(roleA04Persona.includes('brandGuides'));

  const coordPersona = buildCoordinatorPersona();
  assert.ok(coordPersona.includes('visualPalette'));
  assert.ok(coordPersona.includes('brandGuides'));
});

test('REQ-060 integration: company_get_brand_assets returns visualPalette + isolated brandGuides and design_cards inherits theme', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;

  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req060-test`,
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
  const stubGateway = {} as ModelGatewayClient;

  const suffix = randomUUID().slice(0, 6);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `r60a-${suffix}@dofwd.local`,
        password: `Req060!${suffix}Aa`,
        displayName: '色板测试A',
      },
    });
    assert.equal(regA.statusCode, 201);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    const userA = regA.json().user.id as string;
    createdUserIds.push(userA);

    const entARes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `REQ060 A ${suffix}`, slug: `req060a-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entARes.statusCode, 201);
    const entA = entARes.json().enterprise.id as string;
    createdEntIds.push(entA);

    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA}/control/activate-recommended`,
      headers: { cookie: cookieA },
      payload: {},
    });

    const profRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entA}/product-profile`,
      headers: { cookie: cookieA },
      payload: {
        productName: 'AIRumo 测试',
        brandAccent: '#2b6bff',
        brandDefaultTheme: 'glass',
        brandFontStyle: 'modern_sans',
      },
    });
    assert.equal(profRes.statusCode, 200, profRes.body);

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `r60b-${suffix}@dofwd.local`,
        password: `Req060!${suffix}Bb`,
        displayName: '色板测试B',
      },
    });
    assert.equal(regB.statusCode, 201);
    const cookieB = cookieHeader(regB, 'dc_user_sid');
    const userB = regB.json().user.id as string;
    createdUserIds.push(userB);

    const entBRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieB },
      payload: { name: `REQ060 B ${suffix}`, slug: `req060b-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entBRes.statusCode, 201);
    const entB = entBRes.json().enterprise.id as string;
    createdEntIds.push(entB);

    const campARes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode: 'embodied-launch',
        slug: `r60-camp-${suffix}`,
        title: 'REQ-060 默认主题继承验证',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '产品运营团队',
        brief: '验证省略 theme 参数时继承品牌默认主题。',
        budgetUnits: 1,
      },
    });
    assert.equal(campARes.statusCode, 201, campARes.body);
    const campAId = campARes.json().campaign.id as string;

    await db.insert(knowledgeDocs).values([
      {
        enterpriseId: entA,
        title: `品牌规范 A ${suffix}`,
        category: 'brand_guide',
        summary: 'A 企业专属 Clean Light',
        content: 'A 企业主色 #2B6BFF，禁止深色背景。',
        status: 'active',
      },
      {
        enterpriseId: entB,
        title: `品牌规范 B ${suffix}`,
        category: 'brand_guide',
        summary: 'B 企业机密规范',
        content: '绝不能泄漏给 A 企业。',
        status: 'active',
      },
    ]);

    const actorA: VerifiedMcpActor = {
      enterpriseId: entA,
      userId: userA,
      displayName: '色板测试A',
      role: 'owner',
      permissions: ['campaign:create', 'product:edit'],
      roomId: null,
      roomKind: 'thread',
      roleKey: 'role_a04',
      visibility: 'team',
      isGroupSession: true,
      dshSessionId: `sess-r60-${suffix}`,
    };
    const deps = { db, gateway: stubGateway, storage, chatEvents };

    const assetsRes = (await executeCompanyMcpTool(deps, actorA, 'company_get_brand_assets', {})) as {
      brandAccent: string;
      brandDefaultTheme: string;
      visualPalette: { primaryAccent: string; accentText: string; accentSoft: string };
      brandGuides: Array<{ title: string; content: string }>;
    };
    assert.equal(assetsRes.brandAccent, '#2b6bff');
    assert.equal(assetsRes.brandDefaultTheme, 'glass');
    assert.equal(assetsRes.visualPalette.primaryAccent, '#2b6bff');
    assert.equal(assetsRes.visualPalette.accentText, '#2960df');
    assert.equal(assetsRes.visualPalette.accentSoft, '#eef3ff');
    assert.equal(assetsRes.brandGuides.length, 1);
    assert.ok(assetsRes.brandGuides[0]!.title.includes(`品牌规范 A ${suffix}`));

    // Set enterprise A default theme to swiss and omit `theme` in company_design_cards.
    const swissProf = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entA}/product-profile`,
      headers: { cookie: cookieA },
      payload: {
        productName: 'AIRumo 测试',
        brandAccent: '#2b6bff',
        brandDefaultTheme: 'swiss',
        brandFontStyle: 'modern_sans',
      },
    });
    assert.equal(swissProf.statusCode, 200);

    const cardsRes = (await executeCompanyMcpTool(deps, actorA, 'company_design_cards', {
      campaignId: campAId,
      aspectRatio: '3:4',
      slides: [{ layout: 'cover', title: '继承默认主题' }],
    })) as { slides: Array<{ theme: string }> };
    assert.equal(cardsRes.slides[0]!.theme, 'swiss');
  } finally {
    await app.close().catch(() => {});
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds)).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
    }
    await redis.close().catch(() => {});
    await dbHandle.close().catch(() => {});
  }
});
