import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { loadOfficialSkillPackages } from '@dofwd-company/agent-runtime';
import { AI_ROLE_SPEC_MAP, DomainError, OFFICIAL_SKILLS } from '@dofwd-company/contracts';
import {
  createDb,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { Resvg } from '@resvg/resvg-js';
import { inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import {
  buildCoordinatorPersona,
  buildRolePersona,
  PERSONA_POLICY_VERSION,
} from '../dsh/config.js';
import { CompanyDshManager } from '../dsh/manager.js';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';
import { buildVisualCardSvg } from '../services/visual-card-renderer.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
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

function makeSolidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x += 1) {
      const p = y * stride + 1 + x * 4;
      raw[p] = rgb[0];
      raw[p + 1] = rgb[1];
      raw[p + 2] = rgb[2];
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

function makeSolidWebp(width: number, height: number, rgb: [number, number, number]): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'req059-mkwebp-'));
  const inPng = join(dir, 'src.png');
  const outWebp = join(dir, 'src.webp');
  try {
    writeFileSync(inPng, makeSolidPng(width, height, rgb));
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

/**
 * Counts strongly blue-dominant pixels inside the center screenshot area of a rendered PNG
 * by rasterizing it back through Resvg (zero extra PNG decoder deps).
 */
function countCenterBluePixels(pngBuffer: Buffer): number {
  const dataUri = `data:image/png;base64,${pngBuffer.toString('base64')}`;
  const probeSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="108" height="144" viewBox="0 0 108 144"><image href="${dataUri}" x="0" y="0" width="108" height="144" /></svg>`;
  const pixels = new Resvg(probeSvg).render().pixels;
  let blueCount = 0;
  for (let y = 55; y < 120; y += 1) {
    for (let x = 20; x < 88; x += 1) {
      const i = (y * 108 + x) * 4;
      const r = pixels[i]!;
      const g = pixels[i + 1]!;
      const b = pixels[i + 2]!;
      // Matches vivid blue screenshot `(16, 108, 240)` cleanly separated from `#eef2ff` / `#ffffff` card backgrounds.
      if (b > 190 && r < 90 && b - r > 120 && b - g > 60) {
        blueCount += 1;
      }
    }
  }
  return blueCount;
}

test('REQ-059 unit: persona guides, official skill sync, and 2-line screenshot_showcase SVG subtitle', () => {
  assert.ok(PERSONA_POLICY_VERSION.startsWith('req0'), 'persona policy version must be set');

  const roleA04Persona = buildRolePersona(AI_ROLE_SPEC_MAP.role_a04);
  assert.ok(roleA04Persona.includes('第 0 步必读 Skill'), 'role_a04 persona must require skill loading');
  assert.ok(roleA04Persona.includes('严禁把内部风控自白'), 'role_a04 persona must forbid disclaimer leakage');
  assert.ok(roleA04Persona.includes('read_image(file_path=previewFilePath)'), 'role_a04 persona must require visual self-check');
  assert.ok(roleA04Persona.includes('screenshot_showcase'), 'role_a04 persona must route real UI to screenshot_showcase');
  assert.ok(roleA04Persona.includes('图文同步复核'), 'role_a04 persona must require text/image consistency check');

  const coordPersona = buildCoordinatorPersona();
  assert.ok(coordPersona.includes('read_image(file_path=previewFilePath)'));
  assert.ok(coordPersona.includes('严禁在委派 prompt 里命令它把内部红线/免责条款原样写进对外正文'));

  const pkgs = loadOfficialSkillPackages({ bypassCache: true });
  assert.equal(pkgs.length, 36);
  assert.equal(OFFICIAL_SKILLS.length, 36);
  assert.equal(pkgs.filter((p) => p.roleKey === 'role_a04').length, 13);

  const expectedByKey = new Map(OFFICIAL_SKILLS.map((s) => [s.skillKey, s]));
  const requiredBodyKeywords: Record<string, string[]> = {
    'content.xiaohongshu_note': ['红线内化', '免责声明', '图文', '报菜名'],
    'content.humanize_polish': ['免责声明腔', 'UI 报菜名'],
    'content.social_card_design': ['screenshot_showcase', 'read_image', 'WebP', '严格限字'],
    'visual.cover_composition': ['严格限字', 'screenshot_showcase', 'read_image'],
  };
  for (const key of Object.keys(requiredBodyKeywords)) {
    const pkg = pkgs.find((p) => p.skillKey === key);
    const seed = expectedByKey.get(key);
    assert.ok(pkg && seed, `missing skill ${key}`);
    assert.equal(pkg.version, seed.version, `${key} SKILL.md version must match OFFICIAL_SKILLS`);
    assert.deepEqual(pkg.guardChecklist, [...seed.guardChecklist], `${key} guards must stay synced`);
    for (const kw of requiredBodyKeywords[key]!) {
      assert.ok(pkg.instructions.includes(kw), `${key} SKILL.md body missing keyword: ${kw}`);
      assert.ok(seed.instructions.includes(kw) || seed.guardChecklist.some((g) => g.includes(kw)), `${key} OFFICIAL_SKILLS missing keyword: ${kw}`);
    }
  }

  // Verify 2-line subtitle is preserved in screenshot_showcase without truncating line 2.
  const { svg } = buildVisualCardSvg({
    slide: {
      layout: 'screenshot_showcase',
      eyebrow: '真实界面',
      title: '这就是达人广场',
      subtitle: '第一行引导文案展示主要入口位置\n第二行引导文案说明按场景筛选用法',
      footer: 'AIRumo',
    },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 2,
  });
  assert.ok(svg.includes('第一行引导文案展示主要入口位置'));
  assert.ok(svg.includes('第二行引导文案说明按场景筛选用法'));
  // Confirm WebP data URIs are explicitly rejected by Resvg renderer guard (must be transcoded upstream).
  const webpGuarded = buildVisualCardSvg({
    slide: {
      layout: 'screenshot_showcase',
      title: '守卫测试',
    },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 0,
    slideTotal: 1,
    screenshotDataUri: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
  });
  assert.ok(!webpGuarded.svg.includes('data:image/webp'), 'raw WebP must not reach Resvg SVG output');
});

test('REQ-059 integration: WebP screenshot cards render real pixels, previewFilePath & company_inspect_image enforce isolation', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;

  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req059-test`,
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

  const blueWebp = makeSolidWebp(240, 180, [16, 108, 240]);
  assert.equal(blueWebp.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(blueWebp.subarray(8, 12).toString('ascii'), 'WEBP');
  const blueWebpId = `sha256:${createHash('sha256').update(blueWebp).digest('hex')}`;
  const generatedPng = makeSolidPng(64, 80, [16, 185, 129]);

  const stubServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.from(c)));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
        method?: string;
        rpcId?: string;
        payload?: { args?: { request?: Record<string, unknown> } };
      };
      const reqObj = body.payload?.args?.request ?? {};
      const sendOk = (value: unknown) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            type: 'server-response',
            rpcId: body.rpcId,
            result: { ok: true, value },
          }),
        );
      };

      if (body.method === 'session/events') {
        const sid = (reqObj.address as { sessionId?: string } | undefined)?.sessionId;
        if (sid === 'sess-r59-a') {
          sendOk({
            cursor: 10,
            hasMore: false,
            records: [
              {
                type: 'event',
                event: {
                  type: 'user/message',
                  seq: 1,
                  time: Date.now(),
                  data: {
                    source: { kind: 'user' },
                    content: [
                      {
                        type: 'image',
                        attachment: {
                          attachmentId: blueWebpId,
                          name: 'airumo-plaza.webp',
                          mediaType: 'image/webp',
                          width: 240,
                          height: 180,
                          bytes: blueWebp.length,
                        },
                      },
                    ],
                  },
                },
              },
            ],
          });
          return;
        }
        sendOk({ cursor: 0, hasMore: false, records: [] });
        return;
      }

      if (body.method === 'session/attachment') {
        const att = reqObj.attachment as { attachmentId?: string } | undefined;
        if (att?.attachmentId === blueWebpId) {
          sendOk({ attachment: att, data: blueWebp.toString('base64') });
          return;
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });

  await new Promise<void>((resolve) => stubServer.listen(0, '127.0.0.1', () => resolve()));
  const stubPort = (stubServer.address() as AddressInfo).port;

  const dshManager = new CompanyDshManager({
    db,
    storage,
    gatewayProxyUrl: 'http://127.0.0.1:3200',
    mode: 'stub',
    stubLauncher: async () => ({
      port: stubPort,
      cookie: 'dsh-test-cookie=ok',
    }),
  });

  const stubGateway = {
    generateImage: async () => ({
      request: {
        id: randomUUID(),
        providerId: null,
        model: 'mock-r59-image',
        status: 'succeeded',
      },
      imageBase64: generatedPng.toString('base64'),
      mimeType: 'image/png',
      revisedPrompt: null,
    }),
  } as unknown as ModelGatewayClient;

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `r59a-${suffix}@dofwd.local`,
        password: `Req059!${suffix}Aa`,
        displayName: '视觉闭环测试A',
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
      payload: {
        name: `REQ059 A ${suffix}`,
        slug: `req059a-${suffix}`,
        template: 'robot-marketing',
      },
    });
    assert.equal(entARes.statusCode, 201);
    const entA = entARes.json().enterprise.id as string;
    createdEntIds.push(entA);

    const actA = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA}/control/activate-recommended`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(actA.statusCode, 200);

    const campARes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode: 'embodied-launch',
        slug: `r59-camp-${suffix}`,
        title: 'REQ-059 WebP 卡片与自检测试',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '产品运营团队',
        brief: '验证 WebP 截图嵌入非空白与 visual-previews 闭环。',
        budgetUnits: 1,
      },
    });
    assert.equal(campARes.statusCode, 201, campARes.body);
    const campAId = campARes.json().campaign.id as string;

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `r59b-${suffix}@dofwd.local`,
        password: `Req059!${suffix}Bb`,
        displayName: '视觉闭环测试B',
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
      payload: {
        name: `REQ059 B ${suffix}`,
        slug: `req059b-${suffix}`,
        template: 'robot-marketing',
      },
    });
    assert.equal(entBRes.statusCode, 201);
    const entB = entBRes.json().enterprise.id as string;
    createdEntIds.push(entB);

    // Boot stub DSH homeDir so writeWorkspacePreviewFile persists into a real workspace directory.
    await dshManager.ensureRunning(entA);

    const actorA: VerifiedMcpActor = {
      enterpriseId: entA,
      userId: userA,
      displayName: '视觉闭环测试A',
      role: 'owner',
      permissions: ['campaign:create', 'product:edit'],
      roomId: null,
      roomKind: 'thread',
      roleKey: 'role_a04',
      visibility: 'team',
      isGroupSession: true,
      dshSessionId: 'sess-r59-a',
    };
    const actorBOtherSession: VerifiedMcpActor = {
      enterpriseId: entB,
      userId: userB,
      displayName: '视觉闭环测试B',
      role: 'owner',
      permissions: ['campaign:create', 'product:edit'],
      roomId: null,
      roomKind: 'thread',
      roleKey: 'role_a04',
      visibility: 'team',
      isGroupSession: true,
      dshSessionId: 'sess-r59-b',
    };
    const deps = { db, dsh: dshManager, gateway: stubGateway, storage, chatEvents };

    // 1. Filename path-traversal guard on writeWorkspacePreviewFile.
    await assert.rejects(
      () => dshManager.writeWorkspacePreviewFile(entA, '../evil.png', generatedPng),
      (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
    );

    // 2. Save WebP chat screenshot losslessly as campaign_asset.
    const savedWebp = (await executeCompanyMcpTool(deps, actorA, 'company_save_chat_image', {
      attachmentId: blueWebpId,
      saveTo: 'campaign_asset',
      campaignId: campAId,
      title: '蓝底 WebP 真实截图',
    })) as { assetId: string; workspaceItemId: string; fileId: string; mimeType: string };
    assert.equal(savedWebp.mimeType, 'image/webp');

    // 3. Render screenshot_showcase cards via BOTH screenshotAssetId AND direct screenshotChatFileId.
    const cardsRes = (await executeCompanyMcpTool(deps, actorA, 'company_design_cards', {
      campaignId: campAId,
      theme: 'glass',
      aspectRatio: '3:4',
      slides: [
        {
          layout: 'screenshot_showcase',
          title: '资产 ID WebP 截图',
          subtitle: '第一行引导文案展示页面结构\n第二行引导文案说明操作要点',
          screenshotAssetId: savedWebp.assetId,
        },
        {
          layout: 'screenshot_showcase',
          title: '对话附件 WebP 截图',
          subtitle: '直接传入 WebP 附件 ID',
          screenshotChatFileId: blueWebpId,
        },
      ],
    })) as {
      count: number;
      inspectionHint?: string;
      slides: Array<{ assetId: string; previewFilePath?: string }>;
    };
    assert.equal(cardsRes.count, 2);
    assert.ok(cardsRes.inspectionHint);

    for (const slide of cardsRes.slides) {
      assert.ok(slide.previewFilePath, 'design_cards must return previewFilePath');
      assert.ok(existsSync(slide.previewFilePath!), `preview file missing: ${slide.previewFilePath}`);
      const renderedPng = readFileSync(slide.previewFilePath!);
      const bluePixels = countCenterBluePixels(renderedPng);
      assert.ok(
        bluePixels > 800,
        `expected WebP screenshot blue pixels in card center, got only ${bluePixels}`,
      );
    }

    // 4. company_generate_image returns previewFilePath with exact generated bytes.
    const genRes = (await executeCompanyMcpTool(deps, actorA, 'company_generate_image', {
      campaignId: campAId,
      prompt: '清爽浅蓝封面',
      aspectRatio: '3:4',
    })) as { previewFilePath?: string; inspectionHint?: string; assetId: string };
    assert.ok(genRes.previewFilePath && existsSync(genRes.previewFilePath));
    assert.ok(genRes.inspectionHint);
    assert.deepEqual(readFileSync(genRes.previewFilePath!), generatedPng);

    // 5. company_inspect_image supports assetId, workspaceFileId, and chatFileId.
    const inspectAsset = (await executeCompanyMcpTool(deps, actorA, 'company_inspect_image', {
      assetId: cardsRes.slides[0]!.assetId,
    })) as { previewFilePath: string; mimeType: string; nextStep: string };
    assert.equal(inspectAsset.mimeType, 'image/png');
    assert.ok(existsSync(inspectAsset.previewFilePath));
    assert.ok(inspectAsset.nextStep.includes('read_image'));

    const inspectWs = (await executeCompanyMcpTool(deps, actorA, 'company_inspect_image', {
      workspaceFileId: savedWebp.fileId,
    })) as { previewFilePath: string; mimeType: string };
    assert.equal(inspectWs.mimeType, 'image/webp');
    assert.deepEqual(readFileSync(inspectWs.previewFilePath), blueWebp);

    const inspectChat = (await executeCompanyMcpTool(deps, actorA, 'company_inspect_image', {
      chatFileId: blueWebpId,
    })) as { previewFilePath: string; mimeType: string };
    assert.equal(inspectChat.mimeType, 'image/webp');
    assert.deepEqual(readFileSync(inspectChat.previewFilePath), blueWebp);

    // 6. Cross-enterprise & cross-session ownership isolation on company_inspect_image.
    await assert.rejects(
      () =>
        executeCompanyMcpTool(deps, actorBOtherSession, 'company_inspect_image', {
          assetId: cardsRes.slides[0]!.assetId,
        }),
      (err: unknown) => err instanceof DomainError && err.code === 'NOT_FOUND',
    );
    await assert.rejects(
      () =>
        executeCompanyMcpTool(deps, actorBOtherSession, 'company_inspect_image', {
          chatFileId: blueWebpId,
        }),
      (err: unknown) => err instanceof DomainError && err.code === 'NOT_FOUND',
    );
  } finally {
    await dshManager.close().catch(() => {});
    await new Promise<void>((resolve) => stubServer.close(() => resolve()));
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
