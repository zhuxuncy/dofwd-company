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
import { eq, inArray } from 'drizzle-orm';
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

test('REQ-054 pet companion: bootstrap, multi-pet, todos/notes link, encryption, S3 isolation, and cross-tenant 403/404', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Confirm idempotent second migration run
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}:test-req054-${randomUUID().slice(0, 6)}`,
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
    runtimeMeta: { apiPort: config.apiPort, gatewayPort: config.gatewayPort, s3Bucket: config.s3Bucket },
    registrationMode: 'open',
  });

  const tag = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `pet-a-${tag}@example.com`, password: 'StrongPassword123!', displayName: 'PetOwnerA' },
    });
    assert.equal(regA.statusCode, 201);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    createdUserIds.push((regA.json() as { user: { id: string } }).user.id);

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `pet-b-${tag}@example.com`, password: 'StrongPassword123!', displayName: 'PetOwnerB' },
    });
    assert.equal(regB.statusCode, 201);
    const cookieB = cookieHeader(regB, 'dc_user_sid');
    createdUserIds.push((regB.json() as { user: { id: string } }).user.id);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `Pet 测试公司 ${tag}`, slug: `pet-ent-${tag}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = (entRes.json() as { enterprise: { id: string } }).enterprise.id;
    createdEntIds.push(entId);

    // 1) Bootstrap twice -> idempotent single built-in WALLY-01 pack + single 瓦宝
    const boot1 = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/pet/bootstrap`,
      headers: { cookie: cookieA },
    });
    assert.equal(boot1.statusCode, 200);
    const b1 = boot1.json() as {
      pets: Array<{ id: string; name: string; packId: string }>;
      packs: Array<{ id: string; slug: string; isBuiltin: boolean }>;
    };
    assert.equal(b1.packs.length, 1);
    assert.equal(b1.packs[0]!.slug, 'wally-01');
    assert.equal(b1.packs[0]!.isBuiltin, true);
    assert.equal(b1.pets.length, 1);
    assert.equal(b1.pets[0]!.name, '瓦宝');

    const boot2 = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/pet/bootstrap`,
      headers: { cookie: cookieA },
    });
    assert.equal((boot2.json() as { pets: unknown[] }).pets.length, 1);

    // 2) Cross-user (non-member) access strictly blocked
    const crossBoot = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/pet/bootstrap`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossBoot.statusCode, 403);

    // 3) Create custom video pack + upload asset to S3 + read back + spawn 2nd pet
    const packRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/pet/packs`,
      headers: { cookie: cookieA },
      payload: {
        slug: `cat-${tag}`,
        name: '小橘视频包',
        description: '测试视频物种包',
        rendererKind: 'video_pack',
      },
    });
    assert.equal(packRes.statusCode, 201);
    const customPackId = (packRes.json() as { pack: { id: string } }).pack.id;

    const fakePng = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
    const uploadRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/pet/packs/${customPackId}/assets?bucket=idle&label=眨眼&weight=2`,
      headers: { cookie: cookieA, 'content-type': 'image/png' },
      payload: fakePng,
    });
    assert.equal(uploadRes.statusCode, 201);
    const assetUrl = (uploadRes.json() as { clip: { url: string } }).clip.url;
    assert.ok(assetUrl.startsWith(`/api/enterprises/${entId}/pet/assets/`));

    const fetchAssetA = await app.inject({ method: 'GET', url: assetUrl, headers: { cookie: cookieA } });
    assert.equal(fetchAssetA.statusCode, 200);
    assert.equal(Buffer.compare(fetchAssetA.rawPayload, fakePng), 0);

    const fetchAssetB = await app.inject({ method: 'GET', url: assetUrl, headers: { cookie: cookieB } });
    assert.equal(fetchAssetB.statusCode, 403);

    const pet2Res = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/pet/instances`,
      headers: { cookie: cookieA },
      payload: { packId: customPackId, name: '小橘', scale: 1.2 },
    });
    assert.equal(pet2Res.statusCode, 201);

    // 4) Todo + linked Markdown note -> verify noteCount aggregation
    const todoRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/pet/todos`,
      headers: { cookie: cookieA },
      payload: {
        petId: b1.pets[0]!.id,
        title: '整理小红书发布排期',
        dueAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      },
    });
    assert.equal(todoRes.statusCode, 201);
    const todoId = (todoRes.json() as { todo: { id: string } }).todo.id;

    const noteRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/pet/notes`,
      headers: { cookie: cookieA },
      payload: {
        todoId,
        title: '排期备忘',
        contentMarkdown: '## 第一批\n- 周一上午发出',
        category: '运营',
        pinned: true,
      },
    });
    assert.equal(noteRes.statusCode, 201);
    const noteId = (noteRes.json() as { note: { id: string } }).note.id;

    const todosAfter = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/pet/todos`,
      headers: { cookie: cookieA },
    });
    const matchedTodo = (todosAfter.json() as { todos: Array<{ id: string; noteCount: number; linkedNoteId: string | null }> }).todos.find(
      (t) => t.id === todoId,
    );
    assert.ok(matchedTodo);
    assert.equal(matchedTodo.noteCount, 1);
    assert.equal(matchedTodo.linkedNoteId, noteId);

    // 5) External balance provider stores encrypted API key and never echoes plaintext
    const secretKey = 'sk-pet-super-secret-99887766';
    const balRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/pet/balances/providers`,
      headers: { cookie: cookieA },
      payload: {
        name: 'DeepSeek 测试账户',
        vendorKind: 'deepseek',
        apiKey: secretKey,
        currency: 'CNY',
      },
    });
    assert.equal(balRes.statusCode, 201);
    const balRaw = balRes.body;
    assert.ok(!balRaw.includes(secretKey), 'response must never expose plaintext API key');
    const balItem = (balRes.json() as { item: { id: string; keyHint: string } }).item;
    assert.equal(balItem.keyHint, 'sk-p••••7766');

    // SSRF guard rejects private IP
    const ssrfRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/pet/balances/providers`,
      headers: { cookie: cookieA },
      payload: {
        name: '非法内网',
        vendorKind: 'custom_json',
        endpointUrl: 'http://127.0.0.1:3200/api/health',
        apiKey: 'sk-test-1234',
        currency: 'CNY',
      },
    });
    assert.equal(ssrfRes.statusCode, 400);

    // 6) Status feed works
    const statusRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/pet/status-feed`,
      headers: { cookie: cookieA },
    });
    assert.equal(statusRes.statusCode, 200);
    assert.equal((statusRes.json() as { pendingTodoCount: number }).pendingTodoCount, 1);
  } finally {
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app.close();
    await redis.close();
    storage.destroy();
    await dbHandle.pool.end();
  }
});
