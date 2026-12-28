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
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

test('REQ-033: AI extract-draft RBAC/SSRF/no-overwrite & chat distillation permission matrix', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req033-test`,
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
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const pass = `Req033!${suffix}Aa`;
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const ownerRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r33-owner-${suffix}@dofwd.local`, password: pass, displayName: '林Owner' },
    });
    assert.equal(ownerRes.statusCode, 201, ownerRes.body);
    const owner = ownerRes.json().user as { id: string };
    const ownerCookie = cookieHeader(ownerRes, 'dc_user_sid');
    createdUserIds.push(owner.id);

    const mateRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r33-mate-${suffix}@dofwd.local`, password: pass, displayName: '陈Mate' },
    });
    assert.equal(mateRes.statusCode, 201, mateRes.body);
    const mate = mateRes.json().user as { id: string };
    const mateCookie = cookieHeader(mateRes, 'dc_user_sid');
    createdUserIds.push(mate.id);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerCookie },
      payload: { name: `REQ033-${suffix}`, slug: `req033-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const enterpriseId = entRes.json().enterprise.id as string;
    createdEntIds.push(enterpriseId);

    // Invite mate WITHOUT product:edit permission
    const inv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/invitations`,
      headers: { cookie: ownerCookie },
      payload: { kind: 'share_link', presetLabel: '协作员', permissions: [], expiresInDays: 3, maxUses: 1 },
    });
    assert.equal(inv.statusCode, 201, inv.body);
    const token = String(inv.json().invitePath).split('/').pop()!;
    const acc = await app.inject({
      method: 'POST',
      url: `/api/invitations/${token}/accept`,
      headers: { cookie: mateCookie },
    });
    assert.equal(acc.statusCode, 200, acc.body);

    // Configure synthetic_mock company chat model for deterministic extraction test
    const provRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/models/providers`,
      headers: { cookie: ownerCookie },
      payload: {
        vendor: 'synthetic_mock',
        name: 'REQ033 Mock Chat',
        defaultModel: 'mock-chat-v1',
        purposeScope: 'chat',
        apiKey: 'mock-key-req033',
        setAsDefault: true,
      },
    });
    assert.equal(provRes.statusCode, 201, provRes.body);

    // Seed an existing saved profile to verify extract-draft NEVER silently overwrites DB
    const saveRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${enterpriseId}/product-profile`,
      headers: { cookie: ownerCookie },
      payload: {
        productName: '原始产品名',
        tagline: '原始定位',
        summary: '不应被草稿提取接口覆盖',
      },
    });
    assert.equal(saveRes.statusCode, 200, saveRes.body);

    // 1. Non-product:edit member calling extract-draft MUST get 403
    const mateExtract = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/product-profile/extract-draft`,
      headers: { cookie: mateCookie },
      payload: {
        sourceMode: 'text',
        sourceText: '测试产品：一款专为独立开发者设计的自动化测试工具。',
      },
    });
    assert.equal(mateExtract.statusCode, 403);

    // 2. SSRF URL guard blocks HTTP, localhost, metadata, private IPs
    for (const badUrl of [
      'http://example.com/product',
      'https://127.0.0.1/admin',
      'https://169.254.169.254/latest/meta-data',
      'https://192.168.1.10/internal',
    ]) {
      const ssrfRes = await app.inject({
        method: 'POST',
        url: `/api/enterprises/${enterpriseId}/product-profile/extract-draft`,
        headers: { cookie: ownerCookie },
        payload: { sourceMode: 'url', sourceUrl: badUrl },
      });
      assert.equal(ssrfRes.statusCode, 400, `Expected 400 for ${badUrl}, got ${ssrfRes.statusCode}: ${ssrfRes.body}`);
    }

    // 3. Valid text extraction returns draft & NEVER overwrites saved DB profile
    const extractRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/product-profile/extract-draft`,
      headers: { cookie: ownerCookie },
      payload: {
        sourceMode: 'text',
        sourceText: [
          '云雀协作空间',
          '为小团队打造的实时项目协作工作台',
          '- 一体化消息与文档：在群聊内直接引用知识与文件',
          '- 权限可追溯：每条结论都关联事实依据编号',
        ].join('\n'),
      },
    });
    assert.equal(extractRes.statusCode, 200, extractRes.body);
    const body = extractRes.json() as {
      draft: { productName: string; summary: string };
      extractedFields: string[];
      warnings: string[];
      sourceKind: string;
    };
    assert.equal(body.sourceKind, 'text');
    assert.ok(body.draft.productName.length > 0);
    assert.ok(body.draft.summary.length > 0);
    assert.ok(body.extractedFields.length >= 1);

    const profileAfter = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/product-profile`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(profileAfter.statusCode, 200);
    assert.equal(profileAfter.json().profile.productName, '原始产品名');
    assert.equal(profileAfter.json().profile.tagline, '原始定位');

    // 4. Chat distillation permission matrix
    // Mate (no product:edit): can submit L4 memory candidate, blocked on L2 evidence & L3 knowledge
    const mateMem = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/memories`,
      headers: { cookie: mateCookie },
      payload: {
        category: 'marketing',
        roleKey: 'role_a04',
        title: '聊天沉淀候选经验',
        lessonText: '标题先给真实使用场景对比，减少空泛形容词。',
        sourceRef: 'chat-distill:test',
      },
    });
    assert.equal(mateMem.statusCode, 201, mateMem.body);
    assert.equal(mateMem.json().memory.status, 'candidate');

    const mateEv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/evidence`,
      headers: { cookie: mateCookie },
      payload: {
        code: `EV-CHAT-${suffix.toUpperCase()}`,
        title: '越权证据',
        claimText: '普通成员不应创建证据',
        sourceType: 'claim',
      },
    });
    assert.equal(mateEv.statusCode, 403);

    const mateKnow = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/knowledge`,
      headers: { cookie: mateCookie },
      payload: {
        title: '越权知识',
        category: 'industry',
        summary: 'test',
        content: '普通成员不应创建知识文档',
        roleKeys: [],
        tags: [],
      },
    });
    assert.equal(mateKnow.statusCode, 403);

    // Owner (product:edit): can create all three
    const ownerEv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/evidence`,
      headers: { cookie: ownerCookie },
      payload: {
        code: `EV-CHAT-${suffix.toUpperCase()}`,
        title: '聊天沉淀实测证据',
        claimText: '实测首屏响应稳定在 150ms 以内。',
        sourceType: 'claim',
      },
    });
    assert.equal(ownerEv.statusCode, 201, ownerEv.body);

    const ownerKnow = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/knowledge`,
      headers: { cookie: ownerCookie },
      payload: {
        title: '聊天沉淀渠道规则',
        category: 'channel_rule',
        summary: '小红书图文规则',
        content: '正文避免硬广词，保持第一人称真实分享。',
        roleKeys: ['role_a04'],
        tags: ['小红书'],
      },
    });
    assert.equal(ownerKnow.statusCode, 201, ownerKnow.body);
  } finally {
    await app.close();
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    await dbHandle.close();
  }
});
