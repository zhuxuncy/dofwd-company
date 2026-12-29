import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { loadOfficialSkillPackages } from '@dofwd-company/agent-runtime';
import {
  AI_ROLE_SPEC_MAP,
  AI_ROLE_SPECS,
  OFFICIAL_SKILLS,
  visualCardSlideSchema,
} from '@dofwd-company/contracts';
import {
  createDb,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { createCampaignAsset } from '@dofwd-company/governance';
import { Resvg } from '@resvg/resvg-js';
import { inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import {
  buildCoordinatorPersona,
  buildRolePersona,
  PERSONA_POLICY_VERSION,
  renderCompanyCordisPatchYaml,
} from '../dsh/config.js';
import { CompanyDshManager } from '../dsh/manager.js';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { readRasterDimensions, readRasterDimensionsFromDataUri } from '../services/raster-transcode.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';
import { buildVisualCardSvg, renderVisualCardPng } from '../services/visual-card-renderer.js';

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
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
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

function makePng(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => [number, number, number],
): Buffer {
  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixelAt(x, y);
      const p = y * stride + 1 + x * 4;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = b;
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

function makeLosslessWebp(width: number, height: number): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'req062-webp-'));
  const inPng = join(dir, 'in.png');
  const outWebp = join(dir, 'out.webp');
  try {
    writeFileSync(inPng, makePng(width, height, () => [43, 107, 255]));
    execFileSync(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-y', '-i', inPng, '-c:v', 'libwebp', '-lossless', '1', outWebp],
      { timeout: 15_000 },
    );
    return readFileSync(outWebp);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeMinimalJpegSof0(width: number, height: number): Buffer {
  // SOI + APP0 (minimal) + SOF0 (length 17, 8-bit, H, W, 3 components) + EOI
  const sof0 = Buffer.alloc(19);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(17, 2);
  sof0[4] = 8;
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 3;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]),
    sof0,
    Buffer.from([0xff, 0xd9]),
  ]);
}

function parseFrameRect(svg: string): { x: number; y: number; width: number; height: number } {
  const m = /<rect[^>]*data-role="screenshot-frame"[^>]*>/.exec(svg);
  assert.ok(m, 'expected screenshot-frame rect in SVG');
  const tag = m[0]!;
  const num = (attr: string) => {
    const am = new RegExp(`${attr}="([0-9.]+)"`).exec(tag);
    assert.ok(am, `missing ${attr} on screenshot-frame`);
    return Number(am[1]);
  };
  return { x: num('x'), y: num('y'), width: num('width'), height: num('height') };
}

test('REQ-062 unit: readRasterDimensions parses PNG, JPEG SOF0, WebP, and rejects invalid buffers', () => {
  const png = makePng(321, 199, () => [10, 20, 30]);
  assert.deepEqual(readRasterDimensions(png), { width: 321, height: 199 });
  assert.deepEqual(
    readRasterDimensionsFromDataUri(`data:image/png;base64,${png.toString('base64')}`),
    { width: 321, height: 199 },
  );

  const webp = makeLosslessWebp(240, 120);
  assert.deepEqual(readRasterDimensions(webp), { width: 240, height: 120 });

  const jpeg = makeMinimalJpegSof0(1280, 720);
  assert.deepEqual(readRasterDimensions(jpeg), { width: 1280, height: 720 });
  assert.deepEqual(
    readRasterDimensionsFromDataUri(`data:image/jpeg;base64,${jpeg.toString('base64')}`),
    { width: 1280, height: 720 },
  );

  assert.equal(readRasterDimensions(Buffer.from('not an image')), null);
  assert.equal(readRasterDimensions(Buffer.alloc(0)), null);
  assert.equal(readRasterDimensionsFromDataUri('data:text/plain;base64,aGVsbG8='), null);
});

test('REQ-062 unit: adaptive screenshot_showcase geometry, callout bullets, crop validation & pixel proof', () => {
  // Reject out-of-bounds crop rects at schema boundary.
  const badCrop = visualCardSlideSchema.safeParse({
    layout: 'screenshot_showcase',
    title: '越界测试',
    screenshotCrop: { x: 0.6, y: 0, width: 0.6, height: 0.5 },
  });
  assert.equal(badCrop.success, false);

  const widePng = makePng(800, 400, () => [43, 107, 255]);
  const wideUri = `data:image/png;base64,${widePng.toString('base64')}`;

  const adaptive = buildVisualCardSvg({
    slide: {
      layout: 'screenshot_showcase',
      eyebrow: '真实界面',
      title: '达人广场怎么逛',
      subtitle: '桌面宽截图在竖版卡片中自动贴合画框',
      bullets: ['顶部搜索框按名称或标签找助手', '分类标签快速切换场景方向', '每张卡片写清适用场景与作者'],
    },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 3,
    screenshotDataUri: wideUri,
  });
  const adaptiveFrame = parseFrameRect(adaptive.svg);
  assert.ok(
    adaptiveFrame.height < 600,
    `expected tight adaptive frame for 2:1 wide screenshot, got height=${adaptiveFrame.height}`,
  );
  const calloutCount = (adaptive.svg.match(/data-role="screenshot-callout"/g) ?? []).length;
  assert.equal(calloutCount, 3, 'all 3 callout bullets should render below wide screenshot');

  const contain = buildVisualCardSvg({
    slide: {
      layout: 'screenshot_showcase',
      eyebrow: '真实界面',
      title: '兼容 contain 模式',
      screenshotFit: 'contain',
    },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 1,
    screenshotDataUri: wideUri,
  });
  const containFrame = parseFrameRect(contain.svg);
  assert.ok(
    containFrame.height > 850,
    `expected legacy full-height frame in contain mode, got height=${containFrame.height}`,
  );

  // Pure-SVG lossless focal crop pixel proof: 4-quadrant 200x200 PNG.
  // Top-Left Red, Top-Right Green, Bottom-Left Blue, Bottom-Right Yellow.
  const quadPng = makePng(200, 200, (x, y) => {
    if (y < 100 && x < 100) return [235, 30, 30];
    if (y < 100 && x >= 100) return [30, 200, 40];
    if (y >= 100 && x < 100) return [25, 95, 240];
    return [245, 215, 20];
  });
  const quadUri = `data:image/png;base64,${quadPng.toString('base64')}`;
  const croppedSvg = buildVisualCardSvg({
    slide: {
      layout: 'screenshot_showcase',
      title: '局部放大右下象限',
      screenshotCrop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
    },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 1,
    screenshotDataUri: quadUri,
  });
  const cropFrame = parseFrameRect(croppedSvg.svg);
  const rendered = renderVisualCardPng({
    slide: {
      layout: 'screenshot_showcase',
      title: '局部放大右下象限',
      screenshotCrop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
    },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 1,
    screenshotDataUri: quadUri,
  });

  // Sample rendered screenshot interior through Resvg.
  const outUri = `data:image/png;base64,${rendered.buffer.toString('base64')}`;
  const probeW = 108;
  const probeH = 144;
  const probeSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${probeW}" height="${probeH}" viewBox="0 0 ${probeW} ${probeH}"><image href="${outUri}" x="0" y="0" width="${probeW}" height="${probeH}" /></svg>`;
  const pixels = new Resvg(probeSvg).render().pixels;

  const x0 = Math.round((cropFrame.x + 24) / 10);
  const x1 = Math.round((cropFrame.x + cropFrame.width - 24) / 10);
  const y0 = Math.round((cropFrame.y + 60) / 10);
  const y1 = Math.round((cropFrame.y + cropFrame.height - 24) / 10);

  let yellow = 0;
  let foreign = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * probeW + x) * 4;
      const r = pixels[i]!;
      const g = pixels[i + 1]!;
      const b = pixels[i + 2]!;
      if (r > 200 && g > 175 && b < 80) yellow += 1;
      else if (
        (r > 190 && g < 80 && b < 80) ||
        (g > 160 && r < 80 && b < 90) ||
        (b > 190 && r < 80 && g < 140)
      ) {
        foreign += 1;
      }
    }
  }
  assert.ok(yellow > 2000, `expected dominant yellow pixels from bottom-right crop, got ${yellow}`);
  assert.equal(foreign, 0, `expected zero red/green/blue bleed in cropped frame, got ${foreign}`);
});

test('REQ-062 unit: tool-fs-search restricted to role_t01, persona anti-loop policy & skill sync', () => {
  assert.ok(PERSONA_POLICY_VERSION.startsWith('req0'), 'persona policy version must be set');

  const yaml = renderCompanyCordisPatchYaml({
    enterpriseId: 'ent-r62',
    gatewayBaseUrl: 'http://127.0.0.1:3202',
    models: [],
    enableCompanyPlugin: false,
  });

  // Extract each role preset block between `- id: "preset-role-..."` headers.
  const sections = yaml.split('    - id: "preset-');
  const findPreset = (id: string) => sections.find((s) => s.startsWith(`${id}"`)) ?? '';

  for (const spec of AI_ROLE_SPECS) {
    const presetId = spec.roleKey.replace('_', '-');
    const block = findPreset(presetId);
    assert.ok(block.length > 0, `missing preset block for ${presetId}`);
    assert.ok(block.includes('@deepseek-ai/dsh-tool-fs'), `${presetId} must keep dsh-tool-fs (read_image)`);
    if (spec.roleKey === 'role_t01') {
      assert.ok(
        block.includes('@deepseek-ai/dsh-tool-fs-search'),
        'role-t01 must retain dsh-tool-fs-search',
      );
    } else {
      assert.ok(
        !block.includes('@deepseek-ai/dsh-tool-fs-search'),
        `${presetId} must NOT expose dsh-tool-fs-search`,
      );
    }
  }

  const roleA04 = buildRolePersona(AI_ROLE_SPEC_MAP.role_a04);
  assert.ok(roleA04.includes('工具边界与防死循环止损规范'));
  assert.ok(roleA04.includes('screenshotCrop'));
  assert.ok(roleA04.includes('视觉返工硬止损（最多 2 轮）'));

  const coordinator = buildCoordinatorPersona();
  assert.ok(coordinator.includes('screenshotCrop'));
  assert.ok(coordinator.includes('最多 2 轮'));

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
  assert.ok(cardPkg.instructions.includes('screenshotCrop'));
  assert.ok(cardPkg.instructions.includes('≤2 轮'));
  assert.ok(cardSeed.instructions.includes('screenshotCrop'));
  assert.ok(cardSeed.instructions.includes('≤2 轮'));
});

test('REQ-062 integration: company_design_cards persists screenshotCrop + bullets and returns stop-loss hint', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req062-test`,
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
    stubLauncher: async () => ({
      port: 0,
      cookie: 'dsh-test-cookie=ok',
    }),
  });
  const stubGateway = {} as unknown as ModelGatewayClient;

  const suffix = randomUUID().slice(0, 6);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `r62-${suffix}@dofwd.local`,
        password: `Req062!${suffix}Aa`,
        displayName: '自适应卡片测试',
      },
    });
    assert.equal(reg.statusCode, 201);
    const cookie = cookieHeader(reg, 'dc_user_sid');
    const userId = reg.json().user.id as string;
    createdUserIds.push(userId);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: {
        name: `REQ062 ${suffix}`,
        slug: `req062-${suffix}`,
        template: 'robot-marketing',
      },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    const actRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/activate-recommended`,
      headers: { cookie },
      payload: {},
    });
    assert.equal(actRes.statusCode, 200);

    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie },
      payload: {
        projectCode: 'embodied-launch',
        slug: `r62-camp-${suffix}`,
        title: 'REQ-062 自适应截图测试',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '产品运营团队',
        brief: '验证自适应截图卡片、无损裁剪与止损提示。',
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201, campRes.body);
    const campId = campRes.json().campaign.id as string;

    await dshManager.ensureRunning(entId);

    const wideShot = makePng(640, 320, (x, y) =>
      x >= 320 && y >= 160 ? [245, 215, 20] : [43, 107, 255],
    );
    const sha256 = createHash('sha256').update(wideShot).digest('hex');
    const shotKey = `enterprises/${entId}/tests/${randomUUID()}.png`;
    await storage.putObject({ key: shotKey, body: wideShot, contentType: 'image/png', sha256 });

    const sourceAsset = await createCampaignAsset(db, {
      enterpriseId: entId,
      campaignId: campId,
      providerId: null,
      model: 'upload:test',
      prompt: '源宽屏截图',
      aspectRatio: '16:9',
      objectKey: shotKey,
      mimeType: 'image/png',
      sizeBytes: wideShot.length,
      sha256,
      isCover: false,
      kind: 'uploaded',
      userId,
    });

    const actor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId,
      displayName: '自适应卡片测试',
      role: 'owner',
      permissions: ['campaign:create', 'product:edit'],
      roomId: null,
      roomKind: 'thread',
      roleKey: 'role_a04',
      visibility: 'team',
      isGroupSession: true,
      dshSessionId: `sess-r62-${suffix}`,
    };
    const deps = { db, dsh: dshManager, gateway: stubGateway, storage, chatEvents };

    const result = (await executeCompanyMcpTool(deps, actor, 'company_design_cards', {
      campaignId: campId,
      aspectRatio: '3:4',
      slides: [
        {
          layout: 'screenshot_showcase',
          title: '自适应宽屏展示',
          subtitle: '不留大块上下白边',
          bullets: ['要点一：支持自动贴合比例', '要点二：支持重点区域无损放大'],
          screenshotAssetId: sourceAsset.id,
          screenshotCrop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
          screenshotFit: 'adaptive',
        },
      ],
    })) as {
      count: number;
      inspectionHint?: string;
      slides: Array<{ assetId: string; previewFilePath?: string }>;
    };

    assert.equal(result.count, 1);
    assert.ok(result.inspectionHint?.includes('≤2 轮'), 'inspectionHint must carry stop-loss reminder');
    const preview = result.slides[0]?.previewFilePath;
    assert.ok(preview && existsSync(preview), 'expected rendered preview PNG on disk');
    assert.ok(readFileSync(preview!).length > 5000);
  } finally {
    await dshManager.close().catch(() => {});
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
