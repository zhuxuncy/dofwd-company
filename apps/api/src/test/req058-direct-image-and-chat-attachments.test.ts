import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { DomainError } from '@dofwd-company/contracts';
import {
  campaignAssets,
  createDb,
  enterprises,
  loadRuntimeConfig,
  memberWorkspaceFiles,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { getProductProfile, saveBrandLogoAsset } from '@dofwd-company/governance';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { CompanyDshManager } from '../dsh/manager.js';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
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

test('REQ-058: direct image gen with multi-ref, DSH thread attachment discovery/ownership, lossless save, and no silent drop', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;

  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req058-test`,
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

  const chatScreenshotPng = makeSolidPng(48, 36, [34, 139, 230]);
  const chatScreenshotSha = createHash('sha256').update(chatScreenshotPng).digest('hex');
  const chatAttachmentId = `sha256:${chatScreenshotSha}`;
  const otherSessionPng = makeSolidPng(24, 24, [220, 38, 38]);
  const otherAttachmentId = `sha256:${createHash('sha256').update(otherSessionPng).digest('hex')}`;
  const brandLogoPng = makeSolidPng(32, 32, [99, 102, 241]);
  const generatedPng = makeSolidPng(64, 80, [16, 185, 129]);

  // Stub DSH HTTP server implementing session/events (`records`) and session/attachment.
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
        const addr = reqObj.address as { sessionId?: string } | undefined;
        const sid = addr?.sessionId;
        if (sid === 'sess-thread-r58') {
          if (reqObj.beforeSeq === 20) {
            sendOk({
              cursor: 100,
              hasMore: false,
              records: [
                {
                  type: 'event',
                  event: {
                    type: 'user/message',
                    seq: 5,
                    time: 1798463700015,
                    data: {
                      source: { kind: 'user' },
                      content: [
                        {
                          type: 'image',
                          attachment: {
                            attachmentId: chatAttachmentId,
                            mediaType: 'image/png',
                            width: 48,
                            height: 36,
                            bytes: chatScreenshotPng.byteLength,
                            name: 'product-home.png',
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
          sendOk({
            cursor: 100,
            hasMore: true,
            records: [
              {
                type: 'event',
                event: {
                  type: 'assistant/message',
                  seq: 20,
                  time: 1798463710000,
                  data: { content: [] },
                },
              },
            ],
          });
          return;
        }
        sendOk({
          cursor: 10,
          hasMore: false,
          records: [
            {
              type: 'event',
              event: {
                type: 'user/message',
                seq: 1,
                time: 1798463600000,
                data: {
                  source: { kind: 'user' },
                  content: [
                    {
                      type: 'image',
                      attachment: {
                        attachmentId: otherAttachmentId,
                        mediaType: 'image/png',
                        width: 24,
                        height: 24,
                        bytes: otherSessionPng.byteLength,
                        name: 'secret-other.png',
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

      if (body.method === 'session/attachment') {
        const att = reqObj.attachment as { attachmentId?: string } | undefined;
        if (att?.attachmentId === chatAttachmentId) {
          sendOk({
            attachment: att,
            data: chatScreenshotPng.toString('base64'),
          });
          return;
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'not found' } }));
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

  const capturedGatewayCalls: Array<{
    prompt: string;
    referenceImages?: Array<{ base64: string; mimeType: string }>;
    referenceImageBase64?: string;
    referenceImageMimeType?: string;
  }> = [];

  const stubGateway = {
    generateImage: async (input: {
      prompt: string;
      referenceImages?: Array<{ base64: string; mimeType: string }>;
      referenceImageBase64?: string;
      referenceImageMimeType?: string;
    }) => {
      capturedGatewayCalls.push(input);
      return {
        request: {
          id: randomUUID(),
          providerId: null,
          model: 'mock-direct-v1',
          status: 'succeeded',
        },
        imageBase64: generatedPng.toString('base64'),
        mimeType: 'image/png',
        revisedPrompt: null,
      };
    },
  } as unknown as ModelGatewayClient;

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `r58-${suffix}@dofwd.local`,
        password: `Req058!${suffix}Aa`,
        displayName: '生图闭环测试',
      },
    });
    assert.equal(regA.statusCode, 201);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    const userA = regA.json().user.id as string;
    createdUserIds.push(userA);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `DirectImg-${suffix}`, slug: `di-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    const activateRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/activate-recommended`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(activateRes.statusCode, 200, activateRes.body);

    const ctrl = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie: cookieA },
    });
    const projectCode = ctrl.json().projects[0].code as string;

    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode,
        slug: `xhs-direct-${suffix}`,
        title: '小红书直连生图测试活动',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '产品经理',
        brief: '测试对话截图作为参考图直出海报。',
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201, campRes.body);
    const campId = campRes.json().campaign.id as string;

    // Upload brand logo so includeBrandLogo: true attaches a second reference image.
    const logoAssetId = randomUUID();
    const logoKey = `enterprises/${entId}/brand-assets/${logoAssetId}.png`;
    await storage.putObject({
      key: logoKey,
      body: brandLogoPng,
      contentType: 'image/png',
      sha256: createHash('sha256').update(brandLogoPng).digest('hex'),
    });
    await saveBrandLogoAsset(db, {
      enterpriseId: entId,
      userId: userA,
      variant: 'logo',
      asset: {
        id: logoAssetId,
        objectKey: logoKey,
        filename: 'logo.png',
        mimeType: 'image/png',
        sizeBytes: brandLogoPng.byteLength,
      },
    });

    const threadActor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId: userA,
      displayName: '生图闭环测试',
      role: 'owner',
      permissions: ['campaign:create'],
      roomId: null,
      roomKind: 'thread',
      roleKey: 'role_a04',
      isGroupSession: false,
      dshSessionId: 'sess-thread-r58',
    };
    const mcpDeps = { db, dsh: dshManager, gateway: stubGateway, storage, chatEvents };

    // 1. Discover chat images across paginated session/events (`records`).
    const listed = (await executeCompanyMcpTool(mcpDeps, threadActor, 'company_list_chat_images', {})) as {
      count: number;
      images: Array<{ index: number; attachmentId: string; name: string | null }>;
    };
    assert.equal(listed.count, 1);
    assert.equal(listed.images[0]?.attachmentId, chatAttachmentId);
    assert.equal(listed.images[0]?.name, 'product-home.png');

    // 2. Cross-session attachment MUST be rejected (no store-scoped leakage).
    await assert.rejects(
      () => dshManager.readSessionImageAttachment(entId, 'sess-thread-r58', otherAttachmentId),
      (err: unknown) => err instanceof DomainError && err.code === 'NOT_FOUND',
    );

    // 3. Direct image generation with chat screenshot + brand logo (roomId === null).
    const genOut = (await executeCompanyMcpTool(mcpDeps, threadActor, 'company_generate_image', {
      prompt: '基于参考截图设计一张 3:4 深色科技风小红书封面，主标题「一个空间搞定协作」',
      campaignId: campId,
      aspectRatio: '3:4',
      referenceChatFileIds: [chatAttachmentId],
      includeBrandLogo: true,
      setAsCover: true,
    })) as { assetId: string; referenceCount: number; usedReferenceImages: boolean };
    assert.equal(genOut.referenceCount, 2);
    assert.equal(genOut.usedReferenceImages, true);
    assert.equal(capturedGatewayCalls.length, 1);
    assert.equal(capturedGatewayCalls[0]?.referenceImages?.length, 2);
    assert.equal(capturedGatewayCalls[0]?.referenceImages?.[0]?.base64, chatScreenshotPng.toString('base64'));
    assert.equal(capturedGatewayCalls[0]?.referenceImages?.[1]?.base64, brandLogoPng.toString('base64'));

    const [createdAsset] = await db
      .select()
      .from(campaignAssets)
      .where(eq(campaignAssets.id, genOut.assetId));
    assert.equal(createdAsset?.kind, 'img2img');
    assert.equal(createdAsset?.isCover, true);

    // 4. Regression: invalid referenceChatFileId or missing dsh reader MUST throw, never silently drop.
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, threadActor, 'company_generate_image', {
          prompt: '无效附件必须报错',
          campaignId: campId,
          referenceChatFileId: 'sha256:nonexistent',
        }),
      (err: unknown) => err instanceof DomainError && err.code === 'NOT_FOUND',
    );
    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          { db, gateway: stubGateway, storage, chatEvents },
          threadActor,
          'company_generate_image',
          {
            prompt: '缺少读取器必须报错',
            campaignId: campId,
            referenceChatFileId: chatAttachmentId,
          },
        ),
      (err: unknown) => err instanceof DomainError && err.code === 'NOT_FOUND',
    );
    assert.equal(capturedGatewayCalls.length, 1, 'gateway must not be called when reference image is missing');

    // 5. Lossless save to campaign_asset, brand_screenshot, and workspace (zero gateway calls).
    const savedCamp = (await executeCompanyMcpTool(mcpDeps, threadActor, 'company_save_chat_image', {
      attachmentId: chatAttachmentId,
      campaignId: campId,
      saveTo: 'campaign_asset',
      title: '达人广场首页原图',
    })) as { savedTo: string; assetId: string; fileId: string; sha256: string };
    assert.equal(savedCamp.savedTo, 'campaign_asset');
    assert.equal(savedCamp.sha256, chatScreenshotSha);
    const [origAsset] = await db
      .select()
      .from(campaignAssets)
      .where(eq(campaignAssets.id, savedCamp.assetId));
    assert.equal(origAsset?.kind, 'screenshot');
    assert.equal(origAsset?.model, 'user-upload:original');
    assert.equal(origAsset?.sha256, chatScreenshotSha);

    const savedBrand = (await executeCompanyMcpTool(mcpDeps, threadActor, 'company_save_chat_image', {
      attachmentId: chatAttachmentId.slice('sha256:'.length), // verify raw hex match without prefix
      saveTo: 'brand_screenshot',
      title: '产品首页截图',
      sceneTags: ['首页', '达人广场'],
    })) as { savedTo: string; brandAssetId: string; sha256: string };
    assert.equal(savedBrand.savedTo, 'brand_screenshot');
    assert.equal(savedBrand.sha256, chatScreenshotSha);
    const profileAfter = await getProductProfile(db, entId);
    assert.ok(profileAfter?.brandScreenshots.some((s) => s.id === savedBrand.brandAssetId));

    const savedWs = (await executeCompanyMcpTool(mcpDeps, threadActor, 'company_save_chat_image', {
      attachmentId: chatAttachmentId,
      saveTo: 'workspace',
      title: '工作空间原图',
    })) as { savedTo: string; fileId: string; sha256: string };
    assert.equal(savedWs.savedTo, 'workspace');
    const [wsFileRow] = await db
      .select()
      .from(memberWorkspaceFiles)
      .where(eq(memberWorkspaceFiles.id, savedWs.fileId));
    assert.equal(wsFileRow?.sha256, chatScreenshotSha);
    assert.equal(capturedGatewayCalls.length, 1, 'lossless save must never invoke image model');

    // 6. company_design_cards fallback with roomId === null reads DSH screenshot & rejects invalid ID.
    const cardOk = (await executeCompanyMcpTool(mcpDeps, threadActor, 'company_design_cards', {
      campaignId: campId,
      theme: 'dark_tech',
      aspectRatio: '3:4',
      setFirstAsCover: false,
      slides: [
        {
          layout: 'screenshot_showcase',
          title: '原图嵌入卡片验证',
          screenshotChatFileId: chatAttachmentId,
        },
      ],
    })) as { count: number; slides: Array<{ assetId: string }> };
    assert.equal(cardOk.count, 1);
    assert.ok(cardOk.slides[0]?.assetId);

    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, threadActor, 'company_design_cards', {
          campaignId: campId,
          theme: 'dark_tech',
          aspectRatio: '3:4',
          slides: [
            {
              layout: 'screenshot_showcase',
              title: '无效截图必须报错',
              screenshotChatFileId: 'sha256:doesnotexist',
            },
          ],
        }),
      (err: unknown) => err instanceof DomainError && err.code === 'NOT_FOUND',
    );
  } finally {
    await dshManager.close().catch(() => {});
    await new Promise<void>((resolve) => stubServer.close(() => resolve()));
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app.close();
    await redis.close();
    await dbHandle.close();
  }
});
