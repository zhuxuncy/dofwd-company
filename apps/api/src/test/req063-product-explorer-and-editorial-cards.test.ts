import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { loadOfficialSkillPackages } from '@dofwd-company/agent-runtime';
import { AI_ROLE_SPEC_MAP, DomainError, OFFICIAL_SKILLS } from '@dofwd-company/contracts';
import {
  createDb,
  enterpriseProductDemoAccounts,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import {
  createCampaignAsset,
  decryptProductDemoSecret,
  encryptProductDemoSecret,
  maskProductDemoUsername,
  normalizeProductAccountUrls,
} from '@dofwd-company/governance';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import {
  buildCoordinatorPersona,
  buildRolePersona,
  PERSONA_POLICY_VERSION,
} from '../dsh/config.js';
import { CompanyDshManager } from '../dsh/manager.js';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import {
  closeSharedChromiumBrowser,
  isChromiumAvailable,
} from '../services/chromium-runtime.js';
import {
  buildEditorialCardHtml,
  renderEditorialCardPng,
} from '../services/editorial-card-renderer.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function makeChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  let crc = 0xffffffff;
  for (let i = 0; i < crcInput.length; i += 1) {
    crc = CRC_TABLE[(crc ^ crcInput[i]!) & 0xff]! ^ (crc >>> 8);
  }
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeHeroPng(width: number, height: number): Buffer {
  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x += 1) {
      const p = y * stride + 1 + x * 4;
      raw[p] = Math.round(220 - (y / height) * 140);
      raw[p + 1] = Math.round(234 - (x / width) * 90);
      raw[p + 2] = 255;
      raw[p + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', deflateSync(raw)),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('REQ-063 unit: demo account crypto, masking & URL/SSRF guards', () => {
  const secret = 'test-secret-req063-key';
  const plaintext = 'SuperSecret#2026!';
  const cipher = encryptProductDemoSecret(plaintext, secret);
  assert.equal(cipher.split(':').length, 3);
  assert.notEqual(cipher, plaintext);
  assert.equal(decryptProductDemoSecret(cipher, secret), plaintext);
  assert.throws(() => decryptProductDemoSecret(cipher, 'wrong-secret'));

  assert.equal(maskProductDemoUsername('ai-tester@airumo.cn'), 'ai***@airumo.cn');
  assert.equal(maskProductDemoUsername('demo'), 'd***');
  assert.equal(maskProductDemoUsername('airumobot'), 'ai***ot');

  const ok = normalizeProductAccountUrls(
    'https://airumo.cn/app/',
    'https://auth.airumo.cn/login',
    ['cdn.airumo.cn'],
  );
  assert.equal(ok.baseUrl, 'https://airumo.cn/app/');
  assert.equal(ok.loginUrl, 'https://auth.airumo.cn/login');
  assert.deepEqual(ok.allowedHosts, ['airumo.cn', 'auth.airumo.cn', 'cdn.airumo.cn']);

  assert.throws(() => normalizeProductAccountUrls('http://airumo.cn/app/'), DomainError);
  assert.throws(() => normalizeProductAccountUrls('https://192.168.1.10/'), DomainError);
  assert.throws(() => normalizeProductAccountUrls('https://169.254.169.254/latest'), DomainError);
  assert.throws(() => normalizeProductAccountUrls('https://user:pass@airumo.cn/'), DomainError);
});

test('REQ-063 unit: persona & official skills sync (locks preserved)', () => {
  assert.ok(PERSONA_POLICY_VERSION.startsWith('req0'), `unexpected persona policy version: ${PERSONA_POLICY_VERSION}`);

  const roleA04 = buildRolePersona(AI_ROLE_SPEC_MAP.role_a04);
  assert.ok(roleA04.includes('company_explore_product'));
  assert.ok(roleA04.includes('editorial_cover'));
  assert.ok(roleA04.includes('bento_grid'));
  assert.ok(roleA04.includes('step_flow'));

  const coordinator = buildCoordinatorPersona();
  assert.ok(coordinator.includes('company_explore_product'));
  assert.ok(coordinator.includes('editorial_cover'));

  const pkgs = loadOfficialSkillPackages({ bypassCache: true });
  assert.equal(pkgs.length, 36);
  assert.equal(OFFICIAL_SKILLS.length, 36);
  assert.equal(pkgs.filter((p) => p.roleKey === 'role_a04').length, 13);

  const cardPkg = pkgs.find((p) => p.skillKey === 'content.social_card_design');
  const cardSeed = OFFICIAL_SKILLS.find((s) => s.skillKey === 'content.social_card_design');
  assert.ok(cardPkg && cardSeed);
  assert.equal(cardPkg.version, 1);
  assert.equal(cardSeed.version, 1);
  assert.deepEqual(cardPkg.guardChecklist, [...cardSeed.guardChecklist]);
  assert.ok(cardPkg.instructions.includes('company_explore_product'));
  assert.ok(cardPkg.instructions.includes('editorial_cover'));
  assert.ok(cardSeed.instructions.includes('editorial_cover'));

  const coverPkg = pkgs.find((p) => p.skillKey === 'visual.cover_composition');
  const coverSeed = OFFICIAL_SKILLS.find((s) => s.skillKey === 'visual.cover_composition');
  assert.ok(coverPkg && coverSeed);
  assert.equal(coverPkg.version, 2);
  assert.equal(coverSeed.version, 2);
  assert.ok(coverPkg.instructions.includes('editorial_cover'));
});

test('REQ-063 unit: editorial card HTML escaping & offline Chromium 1080x1440 PNG rendering', async () => {
  assert.ok(isChromiumAvailable(), 'expected local Chromium binary for editorial card rendering');

  const heroPng = makeHeroPng(400, 300);
  const heroUri = `data:image/png;base64,${heroPng.toString('base64')}`;

  // XSS escaping check
  const xssHtml = buildEditorialCardHtml({
    slide: {
      layout: 'editorial_cover',
      eyebrow: '达人广场',
      title: '发现好用的 <script>alert(1)</script> 助手',
      highlightWord: '助手',
      subtitle: '副标题也防注入 <img src=x onerror=alert(1)>',
      tags: ['效率', 'AI协作'],
    },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 4,
    brandName: 'AIRumo',
    brandAccent: '#2b6bff',
    heroImageDataUri: heroUri,
  });
  assert.ok(!xssHtml.html.includes('<script>alert(1)</script>'));
  assert.ok(xssHtml.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(xssHtml.html.includes('<span class="hl-accent">助手</span>'));

  const slides = [
    {
      layout: 'editorial_cover' as const,
      eyebrow: 'AIRumo 达人广场',
      title: '找到用得上的 AI 助手',
      highlightWord: 'AI 助手',
      subtitle: '不用从零搭，逛一圈就能找到灵感与搭档',
      tags: ['效率工具', '内容创作', '办公协同'],
      footer: 'AIRumo · 指南',
    },
    {
      layout: 'bento_grid' as const,
      eyebrow: '功能全景',
      title: '达人广场里有什么',
      items: [
        { title: '智能搜索与分类', description: '按名称、简介、标签或达人快速筛选', badge: '入口', icon: 'search', tone: 'blue' as const },
        { title: '推荐与最新排序', description: '发现热门精选或刚上架的创意助手', icon: 'sparkles', tone: 'lavender' as const },
        { title: '达人主页', description: '点开作者名看 TA 公开的全部作品', icon: 'users', tone: 'mint' as const },
        { title: '成为达人', description: '把自己用顺手的助手公开展示出来', badge: '创作者', icon: 'rocket', tone: 'pink' as const },
      ],
      footer: 'AIRumo · 功能拆解',
    },
    {
      layout: 'step_flow' as const,
      eyebrow: '上手流程',
      title: '三步逛懂达人广场',
      items: [
        { title: '先按场景筛分类', description: '从运营营销、内容创作或办公效率开始看', icon: 'compass', tone: 'blue' as const },
        { title: '看清卡片三要素', description: '适用场景、作者简介与使用人数一目了然', icon: 'layers', tone: 'lavender' as const },
        { title: '点进详情再决定', description: '看完能力说明和示例对话再按需启用', icon: 'check', tone: 'mint' as const },
      ],
      footer: 'AIRumo · 使用方法',
    },
    {
      layout: 'feature_spotlight' as const,
      eyebrow: '卡片拆解',
      title: '每张卡片先看哪几行',
      tags: ['能力介绍', '示例对话', '作者主页'],
      items: [
        { title: '标题与分类标签', description: '一眼判断这个助手擅长哪类任务', badge: '必看', icon: 'bookmark', tone: 'blue' as const },
        { title: '一句话适用场景', description: '比名字更直观，快速确认是否对口', icon: 'lightbulb', tone: 'pink' as const },
      ],
      footer: 'AIRumo · 选助手技巧',
    },
  ];

  try {
    for (let i = 0; i < slides.length; i += 1) {
      const out = await renderEditorialCardPng({
        slide: slides[i]!,
        theme: 'glass',
        aspectRatio: '3:4',
        slideIndex: i,
        slideTotal: slides.length,
        brandName: 'AIRumo',
        brandAccent: '#2b6bff',
        heroImageDataUri: i === 0 || i === 3 ? heroUri : undefined,
      });
      assert.equal(out.width, 1080);
      assert.equal(out.height, 1440);
      assert.deepEqual([...out.buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      assert.equal(out.buffer.readUInt32BE(16), 1080);
      assert.equal(out.buffer.readUInt32BE(20), 1440);
      assert.ok(out.buffer.length > 20_000, `expected rich PNG >20KB for ${slides[i]!.layout}, got ${out.buffer.length}`);
    }
  } finally {
    await closeSharedChromiumBrowser();
  }
});

test('REQ-063 integration: encrypted demo account vault, autonomous Playwright login/reuse, captcha stop, isolation & editorial cards MCP', async () => {
  const prevAllowLocal = process.env.DOFWD_COMPANY_ALLOW_LOCALHOST_DEMO;
  process.env.DOFWD_COMPANY_ALLOW_LOCALHOST_DEMO = '1';

  const mockEmail = 'ai-tester@mock.local';
  const mockPass = 'SuperSecret#2026!';

  const mockHtml = `<!doctype html>
<html lang="zh-Hans">
<head><meta charset="utf-8"><title>Mock AIRumo</title></head>
<body>
  <div id="root"></div>
  <script>
    const root = document.getElementById('root');
    function isAuthed() {
      return document.cookie.includes('mock_sid=valid') || localStorage.getItem('mock_token') === 'ok';
    }
    function render() {
      const hash = location.hash || '#/creator-plaza';
      if (hash.startsWith('#/captcha')) {
        root.innerHTML = '<h1>验证页</h1><input type="password" placeholder="密码"><iframe src="https://www.google.com/recaptcha/api2/anchor" width="300" height="80"></iframe>';
        return;
      }
      if (!isAuthed()) {
        root.innerHTML = '<h1>登录 Mock AIRumo</h1><form id="f"><input type="email" placeholder="邮箱"><input type="password" placeholder="密码"><button type="submit">登录</button><div id="err" role="alert"></div></form>';
        document.getElementById('f').onsubmit = async (e) => {
          e.preventDefault();
          const email = document.querySelector('input[type="email"]').value;
          const pw = document.querySelector('input[type="password"]').value;
          const res = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, pw }) });
          if (res.ok) {
            localStorage.setItem('mock_token', 'ok');
            location.hash = '#/creator-plaza';
            render();
          } else {
            document.getElementById('err').textContent = '账号或密码错误';
          }
        };
        return;
      }
      root.innerHTML = \`
        <nav><a href="#/chats">会话</a><a href="#/creator-plaza">达人广场</a><a href="#/rankings">排行榜</a></nav>
        <h1>达人广场 · 发现达人和他们的 Agent</h1>
        <button id="cat-ops">运营营销</button>
        <button id="cat-all">全部</button>
        <div id="active-filter">当前分类：全部</div>
        <article class="agent-card"><h3>花束点单笺</h3><p>把零散的送花心意整理成需求单</p><span class="tag">小店经营</span><a href="#/agents/1">查看详情</a></article>
        <article class="agent-card"><h3>下楼小挑战</h3><p>生成低门槛的社群打卡邀请</p><span class="tag">社群运营</span><a href="#/agents/2">查看详情</a></article>
        <article class="agent-card"><h3>轻装出门单</h3><p>按行程列出必带与共用物品清单</p><span class="tag">行李清单</span><a href="#/agents/3">查看详情</a></article>
        <a href="https://blocked-outside.example.com/">外链测试</a>
      \`;
      document.getElementById('cat-ops').onclick = () => {
        document.getElementById('active-filter').textContent = '当前分类：运营营销';
      };
      document.getElementById('cat-all').onclick = () => {
        document.getElementById('active-filter').textContent = '当前分类：全部';
      };
    }
    window.addEventListener('hashchange', render);
    render();
  </script>
</body>
</html>`;

  const mockServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/api/login' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.from(c)));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          email?: string;
          pw?: string;
        };
        if (body.email === mockEmail && body.pw === mockPass) {
          res.writeHead(200, {
            'content-type': 'application/json',
            'set-cookie': 'mock_sid=valid; Path=/; HttpOnly',
          });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(mockHtml);
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const mockPort = (mockServer.address() as AddressInfo).port;
  const mockBaseUrl = `http://127.0.0.1:${mockPort}/`;

  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req063-test`,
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
  const dshManager = new CompanyDshManager({
    db,
    storage,
    gatewayProxyUrl: 'http://127.0.0.1:3200',
    mode: 'stub',
    stubLauncher: async () => ({ port: 0, cookie: 'dsh-test-cookie=ok' }),
  });

  const suffix = randomUUID().slice(0, 6);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    // Register Enterprise A + B
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r63a-${suffix}@dofwd.local`, password: `Req063!${suffix}Aa`, displayName: '巡检测试A' },
    });
    assert.equal(regA.statusCode, 201);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    const userA = regA.json().user.id as string;
    createdUserIds.push(userA);

    const entARes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `REQ063 A ${suffix}`, slug: `req063a-${suffix}`, template: 'robot-marketing' },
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

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r63b-${suffix}@dofwd.local`, password: `Req063!${suffix}Bb`, displayName: '巡检测试B' },
    });
    assert.equal(regB.statusCode, 201);
    const cookieB = cookieHeader(regB, 'dc_user_sid');
    const userB = regB.json().user.id as string;
    createdUserIds.push(userB);

    const entBRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieB },
      payload: { name: `REQ063 B ${suffix}`, slug: `req063b-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entBRes.statusCode, 201);
    const entB = entBRes.json().enterprise.id as string;
    createdEntIds.push(entB);

    // Create demo account via REST API & confirm zero secret leakage
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA}/product-demo-accounts`,
      headers: { cookie: cookieA },
      payload: {
        label: 'Mock AIRumo 体验号',
        baseUrl: mockBaseUrl,
        username: mockEmail,
        password: mockPass,
      },
    });
    assert.equal(createRes.statusCode, 201, createRes.body);
    assert.ok(!createRes.body.includes(mockPass), 'plaintext password must never echo in API');
    assert.ok(!createRes.body.includes('passwordEncrypted'), 'ciphertext field must never echo');
    const accountId = createRes.json().account.id as string;
    assert.equal(createRes.json().account.usernameHint, 'ai***@mock.local');

    // Confirm DB stores AES-256-GCM ciphertext
    const [dbRow] = await db
      .select({
        usernameEncrypted: enterpriseProductDemoAccounts.usernameEncrypted,
        passwordEncrypted: enterpriseProductDemoAccounts.passwordEncrypted,
      })
      .from(enterpriseProductDemoAccounts)
      .where(eq(enterpriseProductDemoAccounts.id, accountId));
    assert.ok(dbRow?.passwordEncrypted.split(':').length === 3);
    assert.notEqual(dbRow.passwordEncrypted, mockPass);
    assert.equal(decryptProductDemoSecret(dbRow.passwordEncrypted, config.sessionSecret), mockPass);

    // Cross-enterprise isolation check
    const crossList = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entA}/product-demo-accounts`,
      headers: { cookie: cookieB },
    });
    assert.ok(crossList.statusCode === 403 || crossList.statusCode === 404);

    const crossDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entB}/product-demo-accounts/${accountId}`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossDel.statusCode, 404);

    // Boot stub DSH homeDir so preview files persist
    await dshManager.ensureRunning(entA);

    const actorA: VerifiedMcpActor = {
      enterpriseId: entA,
      userId: userA,
      displayName: '巡检测试A',
      role: 'owner',
      permissions: ['campaign:create', 'product:edit'],
      roomId: null,
      roomKind: 'thread',
      roleKey: 'role_a04',
      visibility: 'team',
      isGroupSession: true,
      dshSessionId: `sess-r63-${suffix}`,
    };
    const deps = {
      db,
      dsh: dshManager,
      gateway: {} as unknown as ModelGatewayClient,
      storage,
      chatEvents,
      sessionSecret: config.sessionSecret,
    };

    // 1. List accounts via MCP
    const listMcp = (await executeCompanyMcpTool(deps, actorA, 'company_list_product_accounts', {})) as {
      accounts: Array<{ id: string; usernameHint: string }>;
    };
    assert.equal(listMcp.accounts.length, 1);
    assert.equal(listMcp.accounts[0]!.id, accountId);

    // 2. First explore performs autonomous login, clicks filter tab, extracts cards & scrubs password
    const explore1 = (await executeCompanyMcpTool(deps, actorA, 'company_explore_product', {
      accountId,
      startPath: '#/creator-plaza',
      actions: [{ type: 'click', text: '运营营销' }],
    })) as {
      authenticated: boolean;
      loginPerformed: boolean;
      cards: Array<{ title: string }>;
      readableText: string;
      inspectionScreenshots: Array<{ previewFilePath: string }>;
      inDomainLinks: Array<{ href: string }>;
    };
    assert.equal(explore1.authenticated, true);
    assert.equal(explore1.loginPerformed, true);
    assert.ok(explore1.cards.some((c) => c.title.includes('花束点单笺')));
    assert.ok(explore1.readableText.includes('当前分类：运营营销'));
    assert.ok(!explore1.readableText.includes(mockPass));
    assert.ok(
      !explore1.inDomainLinks.some((l) => l.href.includes('blocked-outside.example.com')),
      'out-of-domain links must be filtered',
    );
    assert.ok(
      explore1.inspectionScreenshots.length >= 1 &&
        existsSync(explore1.inspectionScreenshots[0]!.previewFilePath),
    );

    // 3. Second explore reuses encrypted storageState (loginPerformed === false)
    const explore2 = (await executeCompanyMcpTool(deps, actorA, 'company_explore_product', {
      accountId,
      startPath: '#/creator-plaza',
    })) as { authenticated: boolean; loginPerformed: boolean };
    assert.equal(explore2.authenticated, true);
    assert.equal(explore2.loginPerformed, false);

    // 4. External domain navigation is strictly rejected
    await assert.rejects(
      () =>
        executeCompanyMcpTool(deps, actorA, 'company_explore_product', {
          accountId,
          startPath: 'https://blocked-outside.example.com/',
        }),
      (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
    );

    // 5. CAPTCHA page pauses cleanly without bypassing
    await assert.rejects(
      () =>
        executeCompanyMcpTool(deps, actorA, 'company_explore_product', {
          accountId,
          startPath: '#/captcha',
        }),
      (err: unknown) => err instanceof DomainError && err.message.includes('人机验证'),
    );

    // 6. Editorial cards via company_design_cards with heroImageAssetId
    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode: 'embodied-launch',
        slug: `r63-camp-${suffix}`,
        title: 'REQ-063 原创杂志级卡片测试',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '产品与创作者',
        brief: '验证 editorial_cover + bento_grid + step_flow 渲染。',
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201, campRes.body);
    const campId = campRes.json().campaign.id as string;

    const heroPng = makeHeroPng(360, 270);
    const heroSha = createHash('sha256').update(heroPng).digest('hex');
    const heroKey = `enterprises/${entA}/tests/${randomUUID()}.png`;
    await storage.putObject({ key: heroKey, body: heroPng, contentType: 'image/png', sha256: heroSha });
    const heroAsset = await createCampaignAsset(db, {
      enterpriseId: entA,
      campaignId: campId,
      providerId: null,
      model: 'mock:hero',
      prompt: 'clean light illustration no text',
      aspectRatio: '3:4',
      objectKey: heroKey,
      mimeType: 'image/png',
      sizeBytes: heroPng.length,
      sha256: heroSha,
      isCover: false,
      kind: 'uploaded',
      userId: userA,
    });

    const cardsRes = (await executeCompanyMcpTool(deps, actorA, 'company_design_cards', {
      campaignId: campId,
      theme: 'glass',
      aspectRatio: '3:4',
      slides: [
        {
          layout: 'editorial_cover',
          eyebrow: '达人广场',
          title: '逛懂 AIRumo 达人广场',
          highlightWord: '达人广场',
          subtitle: '找到顺手的 AI 搭档',
          tags: ['效率', '协作'],
          heroImageAssetId: heroAsset.id,
        },
        {
          layout: 'bento_grid',
          title: '核心功能一览',
          items: [
            { title: '搜索筛选', description: '快速按场景找到合适助手', icon: 'search', tone: 'blue' },
            { title: '作者主页', description: '查看更多公开作品', icon: 'users', tone: 'pink' },
          ],
        },
        {
          layout: 'step_flow',
          title: '三步上手玩法',
          items: [
            { title: '选分类', icon: 'compass', tone: 'blue' },
            { title: '看详情', icon: 'layers', tone: 'lavender' },
            { title: '开聊体验', icon: 'sparkles', tone: 'mint' },
          ],
        },
      ],
    })) as { count: number; slides: Array<{ previewFilePath?: string; width: number; height: number }> };
    assert.equal(cardsRes.count, 3);
    for (const s of cardsRes.slides) {
      assert.equal(s.width, 1080);
      assert.equal(s.height, 1440);
      assert.ok(s.previewFilePath && existsSync(s.previewFilePath));
      const png = readFileSync(s.previewFilePath!);
      assert.ok(png.length > 20_000);
    }

    // 7. Delete account via REST
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entA}/product-demo-accounts/${accountId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(delRes.statusCode, 204);
  } finally {
    if (prevAllowLocal === undefined) {
      delete process.env.DOFWD_COMPANY_ALLOW_LOCALHOST_DEMO;
    } else {
      process.env.DOFWD_COMPANY_ALLOW_LOCALHOST_DEMO = prevAllowLocal;
    }
    await closeSharedChromiumBrowser();
    await dshManager.close().catch(() => {});
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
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

test('REQ-063 regression: AIRumo-style splash + SMS default tab -> password tab + agreement checkbox + #/login baseUrl', async () => {
  const prevAllowLocal = process.env.DOFWD_COMPANY_ALLOW_LOCALHOST_DEMO;
  process.env.DOFWD_COMPANY_ALLOW_LOCALHOST_DEMO = '1';

  const mockEmail = 'airumo-spa@mock.local';
  const mockPass = 'AirumoPass#2026';

  const spaHtml = `<!doctype html>
<html lang="zh-Hans">
<head><meta charset="utf-8"><title>Mock AIRumo SPA</title></head>
<body>
  <div id="root">AIRumo<br><br>正在加载…</div>
  <script>
    const root = document.getElementById('root');
    let mode = 'sms';
    function isAuthed() {
      return document.cookie.includes('airumo_sid=ok') || localStorage.getItem('airumo_session') === 'valid';
    }
    function render() {
      if (isAuthed()) {
        location.hash = '#/creator-plaza';
        root.innerHTML = '<nav><a href="#/creator-plaza">达人广场</a></nav><h1>达人广场已登录</h1><article class="card" style="width:280px;height:140px;padding:12px"><h3>精选助手</h3><p>已成功跳过加载屏并完成密码登录</p></article>';
        return;
      }
      if (mode === 'sms') {
        root.innerHTML = \`
          <h1>登录 AIRumo</h1>
          <form>
            <input type="tel" placeholder="请输入手机号">
            <input type="text" placeholder="请输入验证码">
            <button type="button" id="to-pw">其他登录方式：密码登录</button>
          </form>
        \`;
        document.getElementById('to-pw').onclick = () => {
          mode = 'password';
          render();
        };
        return;
      }
      root.innerHTML = \`
        <h1>登录 AIRumo</h1>
        <form id="pw-form">
          <label>账号<input type="text" placeholder="用户名 / 手机号 / 邮箱"></label>
          <label>密码<input type="password" placeholder="请输入密码"></label>
          <label><input id="agree" type="checkbox">我已阅读并同意 《用户协议》 和 《隐私政策》</label>
          <button type="submit">登录</button>
          <div id="err" role="alert"></div>
        </form>
      \`;
      document.getElementById('pw-form').onsubmit = async (e) => {
        e.preventDefault();
        if (!document.getElementById('agree').checked) {
          document.getElementById('err').textContent = '请先同意用户协议';
          return;
        }
        const user = document.querySelector('input[type="text"]').value;
        const pw = document.querySelector('input[type="password"]').value;
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ user, pw }),
        });
        if (res.ok) {
          localStorage.setItem('airumo_session', 'valid');
          render();
        } else {
          document.getElementById('err').textContent = '账号或密码错误';
        }
      };
    }
    setTimeout(render, 900);
  </script>
</body>
</html>`;

  const spaServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/api/login' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.from(c)));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          user?: string;
          pw?: string;
        };
        if (body.user === mockEmail && body.pw === mockPass) {
          res.writeHead(200, {
            'content-type': 'application/json',
            'set-cookie': 'airumo_sid=ok; Path=/; HttpOnly',
          });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(spaHtml);
  });

  await new Promise<void>((resolve) => spaServer.listen(0, '127.0.0.1', () => resolve()));
  const spaPort = (spaServer.address() as AddressInfo).port;
  const loginBaseUrl = `http://127.0.0.1:${spaPort}/app/#/login`;

  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req063-spa`,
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
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r63spa-${suffix}@dofwd.local`, password: `Req063!${suffix}Aa`, displayName: 'SPA回归' },
    });
    assert.equal(reg.statusCode, 201);
    const cookie = cookieHeader(reg, 'dc_user_sid');
    const userId = reg.json().user.id as string;
    createdUserIds.push(userId);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: `REQ063 SPA ${suffix}`, slug: `req063spa-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    const createRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/product-demo-accounts`,
      headers: { cookie },
      payload: {
        label: 'AIRumo SPA 回归号',
        baseUrl: loginBaseUrl,
        username: mockEmail,
        password: mockPass,
      },
    });
    assert.equal(createRes.statusCode, 201, createRes.body);
    const accountId = createRes.json().account.id as string;

    const actor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId,
      displayName: 'SPA回归',
      role: 'owner',
      permissions: ['campaign:create', 'product:edit'],
      roomId: null,
      roomKind: 'thread',
      roleKey: 'role_a04',
      visibility: 'team',
      isGroupSession: true,
      dshSessionId: `sess-r63spa-${suffix}`,
    };
    const deps = {
      db,
      gateway: {} as unknown as ModelGatewayClient,
      storage,
      chatEvents,
      sessionSecret: config.sessionSecret,
    };

    const explore = (await executeCompanyMcpTool(deps, actor, 'company_explore_product', {
      accountId,
    })) as {
      authenticated: boolean;
      loginPerformed: boolean;
      finalUrl: string;
      headings: string[];
      cards: Array<{ title: string }>;
    };
    assert.equal(explore.authenticated, true);
    assert.equal(explore.loginPerformed, true);
    assert.ok(explore.finalUrl.includes('#/creator-plaza'), `expected redirect away from #/login, got ${explore.finalUrl}`);
    assert.ok(explore.headings.some((h) => h.includes('达人广场已登录')));
    assert.ok(explore.cards.some((c) => c.title.includes('精选助手')));

    const [saved] = await db
      .select({ storageStateEncrypted: enterpriseProductDemoAccounts.storageStateEncrypted })
      .from(enterpriseProductDemoAccounts)
      .where(eq(enterpriseProductDemoAccounts.id, accountId));
    assert.ok(saved?.storageStateEncrypted);
    const decryptedState = decryptProductDemoSecret(saved.storageStateEncrypted!, config.sessionSecret);
    assert.ok(decryptedState.includes('airumo_sid') || decryptedState.includes('airumo_session'));
  } finally {
    if (prevAllowLocal === undefined) {
      delete process.env.DOFWD_COMPANY_ALLOW_LOCALHOST_DEMO;
    } else {
      process.env.DOFWD_COMPANY_ALLOW_LOCALHOST_DEMO = prevAllowLocal;
    }
    await closeSharedChromiumBrowser();
    await new Promise<void>((resolve) => spaServer.close(() => resolve()));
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
