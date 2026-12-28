import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createDb, enterprises, loadRuntimeConfig, runMigrations, users } from '@dofwd-company/db';
import { inArray } from 'drizzle-orm';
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

// Minimal valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf800f000485018084a98c210000000049454e44ae426082',
  'hex',
);

test('Enterprise custom logo: magic-byte validation, S3 isolation, cross-enterprise 403, and reset to default', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-m6-logo`,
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
  });

  const suffix = randomUUID().slice(0, 8);
  const emailA = `m6-a-${suffix}@test.local`;
  const emailB = `m6-b-${suffix}@test.local`;
  const createdEnterpriseIds: string[] = [];

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: emailA, displayName: '公司甲', password: 'UserPass123!' },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const cookieA = cookieHeader(regA, 'dc_user_sid');

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: emailB, displayName: '公司乙', password: 'UserPass123!' },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    const cookieB = cookieHeader(regB, 'dc_user_sid');

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: 'Logo 验收公司', slug: `m6-logo-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = entRes.json().enterprise.id as string;
    createdEnterpriseIds.push(entId);
    assert.equal(entRes.json().enterprise.logoUrl, null);

    // Default logo not stored yet -> 404
    const getEmpty = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/logo`,
      headers: { cookie: cookieA },
    });
    assert.equal(getEmpty.statusCode, 404);

    // Reject SVG masquerading as image
    const svgRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/logo`,
      headers: { cookie: cookieA, 'content-type': 'application/octet-stream' },
      payload: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8'),
    });
    assert.equal(svgRes.statusCode, 400);

    // Reject plain text
    const txtRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/logo`,
      headers: { cookie: cookieA, 'content-type': 'application/octet-stream' },
      payload: Buffer.from('not an image', 'utf8'),
    });
    assert.equal(txtRes.statusCode, 400);

    // Upload real PNG
    const uploadRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/logo`,
      headers: { cookie: cookieA, 'content-type': 'application/octet-stream' },
      payload: TINY_PNG,
    });
    assert.equal(uploadRes.statusCode, 200, uploadRes.body);
    const logoUrl = uploadRes.json().logoUrl as string;
    assert.match(logoUrl, new RegExp(`^/api/enterprises/${entId}/logo\\?v=`));

    // List returns versioned logoUrl and never exposes raw S3 key
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
    });
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.json().enterprises[0].logoUrl, logoUrl);
    assert.equal(listRes.body.includes('logoObjectKey'), false);

    // Owner reads exact PNG bytes back
    const getOk = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/logo`,
      headers: { cookie: cookieA },
    });
    assert.equal(getOk.statusCode, 200);
    assert.equal(getOk.headers['content-type'], 'image/png');
    assert.equal(getOk.headers['x-content-type-options'], 'nosniff');
    assert.ok(getOk.rawPayload.equals(TINY_PNG));

    // Cross-enterprise user B strictly rejected with 403
    const crossRead = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/logo`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossRead.statusCode, 403);

    const crossUpload = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/logo`,
      headers: { cookie: cookieB, 'content-type': 'application/octet-stream' },
      payload: TINY_PNG,
    });
    assert.equal(crossUpload.statusCode, 403);

    // Reset back to default
    const resetRes = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/logo`,
      headers: { cookie: cookieA },
    });
    assert.equal(resetRes.statusCode, 200);
    assert.equal(resetRes.json().logoUrl, null);

    const getAfterReset = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/logo`,
      headers: { cookie: cookieA },
    });
    assert.equal(getAfterReset.statusCode, 404);
  } finally {
    await app.close();
    if (createdEnterpriseIds.length > 0) {
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEnterpriseIds));
    }
    await dbHandle.db.delete(users).where(inArray(users.email, [emailA, emailB]));
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
