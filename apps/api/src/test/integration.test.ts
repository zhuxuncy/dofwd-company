import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { adminUsers, createDb, enterprises, loadRuntimeConfig, runMigrations, users } from '@dofwd-company/db';
import { eq } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { hashPassword } from '../services/password.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('M1 integration: health, dual-session isolation, multi-enterprise isolation, drafts, conflicts, optimistic lock, and emergency stop', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const suffix = randomUUID().slice(0, 8);
  const emailA = `m1-a-${suffix}@test.local`;
  const emailB = `m1-b-${suffix}@test.local`;
  const adminUser = `m1-admin-${suffix}`;

  await dbHandle.db.insert(adminUsers).values({
    username: adminUser,
    displayName: 'Test Admin',
    passwordHash: hashPassword('AdminPass123!'),
    isOwner: true,
  });

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
  });

  try {
    // 1. Health check across PostgreSQL, Redis, SeaweedFS
    const healthRes = await app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(healthRes.statusCode, 200, healthRes.body);
    const healthBody = healthRes.json();
    assert.equal(healthBody.components.postgres.status, 'ok');
    assert.equal(healthBody.components.redis.status, 'ok');
    assert.equal(healthBody.components.storage.status, 'ok');

    // 2. Register two users + login independent platform admin
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: emailA, displayName: '用户甲', password: 'UserPass123!' },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const userACookie = cookieHeader(regA, 'dc_user_sid');

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: emailB, displayName: '用户乙', password: 'UserPass123!' },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    const userBCookie = cookieHeader(regB, 'dc_user_sid');

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      payload: { username: adminUser, password: 'AdminPass123!' },
    });
    assert.equal(adminLogin.statusCode, 200, adminLogin.body);
    const adminCookie = cookieHeader(adminLogin, 'dc_admin_sid');

    // 3. Dual session isolation: user cookie cannot hit admin, admin cookie cannot hit user enterprise API
    assert.equal((await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie: userACookie } })).statusCode, 401);
    assert.equal((await app.inject({ method: 'GET', url: '/api/enterprises', headers: { cookie: adminCookie } })).statusCode, 401);
    assert.equal((await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie: adminCookie } })).statusCode, 200);

    // 4. Create robot-marketing enterprise for user A; verify template drafts do NOT auto-activate
    const createEnt = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: userACookie },
      payload: { name: '机器人推广部', slug: `robot-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(createEnt.statusCode, 201, createEnt.body);
    const enterpriseId = createEnt.json().enterprise.id as string;

    // 5. Cross-enterprise isolation: user B gets 403
    assert.equal(
      (await app.inject({ method: 'GET', url: `/api/enterprises/${enterpriseId}/control`, headers: { cookie: userBCookie } })).statusCode,
      403,
    );

    const snap1 = (
      await app.inject({ method: 'GET', url: `/api/enterprises/${enterpriseId}/control`, headers: { cookie: userACookie } })
    ).json();
    assert.equal(snap1.revision, 0);
    assert.ok(snap1.bindings.length > 0);
    assert.ok(snap1.bindings.every((b: { status: string }) => b.status === 'draft'));

    // 6. Preview & commit all drafts with optimistic lock
    const draftIds = snap1.bindings.map((b: { id: string }) => b.id);
    const preview = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/control/preview`,
      headers: { cookie: userACookie },
      payload: { bindingIds: draftIds },
    });
    assert.equal(preview.statusCode, 200, preview.body);
    assert.equal(preview.json().evaluation.valid, true);

    const commit = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/control/commit`,
      headers: { cookie: userACookie },
      payload: { expectedRevision: 0, bindingIds: draftIds },
    });
    assert.equal(commit.statusCode, 200, commit.body);
    assert.equal(commit.json().revision, 1);

    // 7. Create conflicting draft lead on copy duty and verify preview + commit block it
    const writerB = snap1.actors.find((a: { subjectCode: string }) => a.subjectCode === 'ai-writer-b');
    const conflictDraft = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/control/drafts`,
      headers: { cookie: userACookie },
      payload: {
        actorId: writerB.id,
        roleCode: 'A04',
        dutyKey: 'copy',
        dutyVersion: 1,
        relation: 'lead',
        projectScope: 'embodied-launch',
        effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
        effectiveUntil: new Date(Date.now() + 86_400_000).toISOString(),
      },
    });
    assert.equal(conflictDraft.statusCode, 201, conflictDraft.body);
    const badDraftId = conflictDraft.json().binding.id as string;

    const staleCommit = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/control/commit`,
      headers: { cookie: userACookie },
      payload: { expectedRevision: 0, bindingIds: [badDraftId] },
    });
    assert.equal(staleCommit.statusCode, 409);

    const conflictCommit = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/control/commit`,
      headers: { cookie: userACookie },
      payload: { expectedRevision: 1, bindingIds: [badDraftId] },
    });
    assert.equal(conflictCommit.statusCode, 409);

    // 8. Independent emergency stop & lift
    const stopRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/control/emergency`,
      headers: { cookie: userACookie },
      payload: { projectScope: '*', mode: 'stop', reason: '集成测试停派演练' },
    });
    assert.equal(stopRes.statusCode, 200, stopRes.body);
    const stopId = stopRes.json().stop.id as string;
    assert.equal(stopRes.json().revision, 2);

    const snapStopped = (
      await app.inject({ method: 'GET', url: `/api/enterprises/${enterpriseId}/control`, headers: { cookie: userACookie } })
    ).json();
    assert.ok(snapStopped.dutyCoverage.every((d: { status: string }) => d.status === 'stopped'));

    const liftRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/control/stops/${stopId}/lift`,
      headers: { cookie: userACookie },
      payload: { expectedRevision: 2, reason: '核查完成恢复' },
    });
    assert.equal(liftRes.statusCode, 200, liftRes.body);
    assert.equal(liftRes.json().revision, 3);
  } finally {
    await dbHandle.db.delete(enterprises).where(eq(enterprises.slug, `robot-${suffix}`));
    await dbHandle.db.delete(users).where(eq(users.email, emailA));
    await dbHandle.db.delete(users).where(eq(users.email, emailB));
    await dbHandle.db.delete(adminUsers).where(eq(adminUsers.username, adminUser));
    await app.close();
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
