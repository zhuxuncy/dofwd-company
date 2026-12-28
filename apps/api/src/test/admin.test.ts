import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { adminUsers, createDb, enterprises, loadRuntimeConfig, runMigrations, users } from '@dofwd-company/db';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { hashPassword } from '../services/password.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name}`);
  return String(matched).split(';')[0]!;
}

test('REQ-003 admin console API: owner permissions, self-disable block, user disable, enterprise suspend, no secret leak, audit filters', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-admin-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const suffix = randomUUID().slice(0, 8);
  const ownerName = `adm-owner-${suffix}`;
  const staffName = `adm-staff-${suffix}`;
  const userEmail = `adm-user-${suffix}@test.local`;
  const entSlug = `adm-ent-${suffix}`;

  const [ownerRow] = await dbHandle.db
    .insert(adminUsers)
    .values({ username: ownerName, displayName: '负责人', passwordHash: hashPassword('OwnerPass123!'), isOwner: true })
    .returning();
  assert.ok(ownerRow);

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    runtimeMeta: { apiPort: 3200, gatewayPort: 3202, s3Bucket: config.s3Bucket },
  });

  try {
    // 1. Login owner admin
    const ownerLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      payload: { username: ownerName, password: 'OwnerPass123!' },
    });
    assert.equal(ownerLogin.statusCode, 200);
    const ownerCookie = cookieHeader(ownerLogin, 'dc_admin_sid');

    // 2. Owner creates a non-owner admin
    const createStaff = await app.inject({
      method: 'POST',
      url: '/api/admin/admins',
      headers: { cookie: ownerCookie },
      payload: { username: staffName, displayName: '普通管理员', password: 'StaffPass123!', isOwner: false },
    });
    assert.equal(createStaff.statusCode, 201, createStaff.body);
    assert.equal('passwordHash' in createStaff.json().admin, false);

    // Duplicate username rejected with 409
    const dupStaff = await app.inject({
      method: 'POST',
      url: '/api/admin/admins',
      headers: { cookie: ownerCookie },
      payload: { username: staffName, displayName: '重复管理员', password: 'StaffPass123!', isOwner: false },
    });
    assert.equal(dupStaff.statusCode, 409);

    // Owner cannot disable self (409)
    const selfDisable = await app.inject({
      method: 'PATCH',
      url: `/api/admin/admins/${ownerRow.id}/status`,
      headers: { cookie: ownerCookie },
      payload: { status: 'disabled', reason: '误操作测试' },
    });
    assert.equal(selfDisable.statusCode, 409);

    // Non-owner cannot create admin (403)
    const staffLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      payload: { username: staffName, password: 'StaffPass123!' },
    });
    const staffCookie = cookieHeader(staffLogin, 'dc_admin_sid');
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/admin/admins',
          headers: { cookie: staffCookie },
          payload: { username: `adm-x-${suffix}`, displayName: 'X', password: 'StaffPass123!', isOwner: false },
        })
      ).statusCode,
      403,
    );

    // 3. Register user & create enterprise
    const regUser = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: userEmail, displayName: '测试用户', password: 'UserPass123!' },
    });
    assert.equal(regUser.statusCode, 201);
    const userId = regUser.json().user.id as string;
    const userCookie = cookieHeader(regUser, 'dc_user_sid');

    const createEnt = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: userCookie },
      payload: { name: '管理测试公司', slug: entSlug, template: 'robot-marketing' },
    });
    const enterpriseId = createEnt.json().enterprise.id as string;

    // 4. Verify batched admin list endpoints never leak passwordHash
    const listUsers = await app.inject({ method: 'GET', url: '/api/admin/users', headers: { cookie: staffCookie } });
    assert.equal(listUsers.statusCode, 200);
    assert.ok(listUsers.json().users.every((u: Record<string, unknown>) => !('passwordHash' in u)));

    const listAdmins = await app.inject({ method: 'GET', url: '/api/admin/admins', headers: { cookie: staffCookie } });
    assert.equal(listAdmins.statusCode, 200);
    assert.ok(listAdmins.json().admins.every((a: Record<string, unknown>) => !('passwordHash' in a)));

    // 5. Suspend enterprise -> member gets 403 immediately; resume -> 200 again
    const suspend = await app.inject({
      method: 'PATCH',
      url: `/api/admin/enterprises/${enterpriseId}/status`,
      headers: { cookie: staffCookie },
      payload: { status: 'suspended', reason: '合规核查暂停' },
    });
    assert.equal(suspend.statusCode, 200);
    assert.equal(
      (await app.inject({ method: 'GET', url: `/api/enterprises/${enterpriseId}/control`, headers: { cookie: userCookie } })).statusCode,
      403,
    );

    const resume = await app.inject({
      method: 'PATCH',
      url: `/api/admin/enterprises/${enterpriseId}/status`,
      headers: { cookie: staffCookie },
      payload: { status: 'active', reason: '核查通过恢复' },
    });
    assert.equal(resume.statusCode, 200);
    assert.equal(
      (await app.inject({ method: 'GET', url: `/api/enterprises/${enterpriseId}/control`, headers: { cookie: userCookie } })).statusCode,
      200,
    );

    // 6. Disable user -> active session immediately becomes 401
    const disableUser = await app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${userId}/status`,
      headers: { cookie: ownerCookie },
      payload: { status: 'disabled', reason: '账号异常禁用' },
    });
    assert.equal(disableUser.statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: userCookie } })).statusCode, 401);

    // 7. Filtered audit & overview & system endpoints
    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/admin/audit?scope=platform&action=enterprise.suspended',
      headers: { cookie: ownerCookie },
    });
    assert.equal(auditRes.statusCode, 200);
    assert.ok(auditRes.json().logs.some((l: { targetId: string }) => l.targetId === enterpriseId));

    const overviewRes = await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie: ownerCookie } });
    assert.equal(overviewRes.statusCode, 200);
    assert.ok(overviewRes.json().stats.enterprises.total >= 1);

    const sysRes = await app.inject({ method: 'GET', url: '/api/admin/system', headers: { cookie: ownerCookie } });
    assert.equal(sysRes.statusCode, 200);
    assert.equal(sysRes.json().runtime.storageBucket, config.s3Bucket);
  } finally {
    await dbHandle.db.delete(enterprises).where(eq(enterprises.slug, entSlug));
    await dbHandle.db.delete(users).where(eq(users.email, userEmail));
    await dbHandle.db.delete(adminUsers).where(inArray(adminUsers.username, [ownerName, staffName]));
    await app.close();
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
