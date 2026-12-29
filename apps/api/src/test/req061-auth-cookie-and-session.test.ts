import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { adminUsers, createDb, loadRuntimeConfig, runMigrations, users } from '@dofwd-company/db';
import { inArray } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { buildApp } from '../app.js';
import { shouldUseSecureCookie } from '../plugins/auth.js';
import { hashPassword } from '../services/password.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function rawSetCookie(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected set-cookie ${name}`);
  return String(matched);
}

function cookiePair(setCookie: string): string {
  return setCookie.split(';')[0]!;
}

test('REQ-061 unit: shouldUseSecureCookie adapts to HTTP LAN, HTTPS proxy, and explicit env override', () => {
  const httpReq = { headers: {}, protocol: 'http' } as unknown as FastifyRequest;
  const httpsReq = { headers: {}, protocol: 'https' } as unknown as FastifyRequest;
  const proxyHttpsReq = {
    headers: { 'x-forwarded-proto': 'https, http' },
    protocol: 'http',
  } as unknown as FastifyRequest;
  const proxyHttpReq = {
    headers: { 'x-forwarded-proto': 'http' },
    protocol: 'https',
  } as unknown as FastifyRequest;

  assert.equal(shouldUseSecureCookie(httpReq, { NODE_ENV: 'development' }), false);
  assert.equal(shouldUseSecureCookie(httpsReq, { NODE_ENV: 'development' }), false);
  assert.equal(shouldUseSecureCookie(httpReq, { NODE_ENV: 'production' }), false);
  assert.equal(shouldUseSecureCookie(httpsReq, { NODE_ENV: 'production' }), true);
  assert.equal(shouldUseSecureCookie(proxyHttpsReq, { NODE_ENV: 'production' }), true);
  assert.equal(shouldUseSecureCookie(proxyHttpReq, { NODE_ENV: 'production' }), false);
  assert.equal(shouldUseSecureCookie(undefined, { NODE_ENV: 'production' }), true);
  assert.equal(
    shouldUseSecureCookie(httpReq, { NODE_ENV: 'development', DOFWD_COMPANY_COOKIE_SECURE: 'true' }),
    true,
  );
  assert.equal(
    shouldUseSecureCookie(httpsReq, { NODE_ENV: 'production', DOFWD_COMPANY_COOKIE_SECURE: 'false' }),
    false,
  );
});

test('REQ-061 integration: user/admin login, session isolation, logout cookie cleanup, and prod HTTP/HTTPS Secure flag', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;

  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req061-test`,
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

  const suffix = randomUUID().slice(0, 6);
  const userEmail = `r61-${suffix}@dofwd.local`;
  const userPass = `Req061!${suffix}Aa`;
  const adminUser = `r61-admin-${suffix}`;
  const adminPass = `Req061Adm!${suffix}`;
  const createdUserIds: string[] = [];
  const createdAdminIds: string[] = [];
  const prevNodeEnv = process.env.NODE_ENV;
  const prevSecureOverride = process.env.DOFWD_COMPANY_COOKIE_SECURE;

  try {
    delete process.env.DOFWD_COMPANY_COOKIE_SECURE;

    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: userEmail, password: userPass, displayName: '登录回归用户' },
    });
    assert.equal(reg.statusCode, 201, reg.body);
    createdUserIds.push(reg.json().user.id as string);

    // Login with surrounding whitespace & uppercase email.
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: `  ${userEmail.toUpperCase()}  `, password: userPass },
    });
    assert.equal(login.statusCode, 200, login.body);
    const userSetCookie = rawSetCookie(login, 'dc_user_sid');
    assert.match(userSetCookie, /HttpOnly/i);
    assert.match(userSetCookie, /SameSite=Lax/i);
    const userCookie = cookiePair(userSetCookie);

    const meOk = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: userCookie },
    });
    assert.equal(meOk.statusCode, 200);
    assert.equal(meOk.json().user.email, userEmail);

    // User cookie cannot authenticate admin session.
    const adminDeniedWithUser = await app.inject({
      method: 'GET',
      url: '/api/admin/auth/me',
      headers: { cookie: userCookie },
    });
    assert.equal(adminDeniedWithUser.statusCode, 401);

    // Admin login & isolation.
    const [insertedAdmin] = await db
      .insert(adminUsers)
      .values({
        username: adminUser,
        displayName: '登录回归管理员',
        passwordHash: hashPassword(adminPass),
        isOwner: false,
      })
      .returning({ id: adminUsers.id });
    assert.ok(insertedAdmin);
    createdAdminIds.push(insertedAdmin.id);

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      payload: { username: `  ${adminUser}  `, password: adminPass },
    });
    assert.equal(adminLogin.statusCode, 200, adminLogin.body);
    const adminCookie = cookiePair(rawSetCookie(adminLogin, 'dc_admin_sid'));

    const adminMe = await app.inject({
      method: 'GET',
      url: '/api/admin/auth/me',
      headers: { cookie: adminCookie },
    });
    assert.equal(adminMe.statusCode, 200);

    const userDeniedWithAdmin = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: adminCookie },
    });
    assert.equal(userDeniedWithAdmin.statusCode, 401);

    // Logout sets matching cookie attributes and invalidates session immediately.
    const logoutUser = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: userCookie },
    });
    assert.equal(logoutUser.statusCode, 200);
    const clearedUser = rawSetCookie(logoutUser, 'dc_user_sid');
    assert.match(clearedUser, /HttpOnly/i);
    assert.match(clearedUser, /SameSite=Lax/i);
    assert.match(clearedUser, /Path=\//i);

    const meAfterLogout = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: userCookie },
    });
    assert.equal(meAfterLogout.statusCode, 401);

    const logoutAdmin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/logout',
      headers: { cookie: adminCookie },
    });
    assert.equal(logoutAdmin.statusCode, 200);
    const adminAfterLogout = await app.inject({
      method: 'GET',
      url: '/api/admin/auth/me',
      headers: { cookie: adminCookie },
    });
    assert.equal(adminAfterLogout.statusCode, 401);

    // Production mode: plain LAN HTTP omits Secure; proxied HTTPS includes Secure.
    process.env.NODE_ENV = 'production';
    const prodHttpLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: userEmail, password: userPass },
    });
    assert.equal(prodHttpLogin.statusCode, 200);
    assert.doesNotMatch(rawSetCookie(prodHttpLogin, 'dc_user_sid'), /;\s*Secure\b/i);

    const prodHttpsLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-proto': 'https' },
      payload: { email: userEmail, password: userPass },
    });
    assert.equal(prodHttpsLogin.statusCode, 200);
    assert.match(rawSetCookie(prodHttpsLogin, 'dc_user_sid'), /;\s*Secure\b/i);
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevSecureOverride === undefined) delete process.env.DOFWD_COMPANY_COOKIE_SECURE;
    else process.env.DOFWD_COMPANY_COOKIE_SECURE = prevSecureOverride;

    await app.close().catch(() => {});
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
    }
    if (createdAdminIds.length > 0) {
      await db.delete(adminUsers).where(inArray(adminUsers.id, createdAdminIds)).catch(() => {});
    }
    await redis.close().catch(() => {});
    await dbHandle.close().catch(() => {});
  }
});
