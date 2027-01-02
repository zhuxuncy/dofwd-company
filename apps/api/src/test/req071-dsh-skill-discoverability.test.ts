import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import {
  DSH_SKILL_NAME_RE,
  OFFICIAL_SKILLS,
  isValidDshSkillName,
} from '@dofwd-company/contracts';
import {
  createDb,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { collectCompanyRoleSkillBundles } from '../dsh/config.js';
import { CompanyDshManager, runWriteRuntimeLocally } from '../dsh/manager.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

async function waitForCondition(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await delay(50);
  }
  assert.ok(check(), `timed out waiting for filesystem state after ${timeoutMs}ms`);
}

function listStableSkillDirs(dir: string): string[] {
  return readdirSync(dir).filter((entry) => !entry.startsWith('.stage-'));
}

test('REQ-071: DSH skill discoverability, toggle hot-refresh, and empty role directory cleanup', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req071-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });
  const suffix = randomUUID().slice(0, 8);
  const stubRootDir = join('/tmp', `dofwd-req071-dsh-${suffix}`);
  let homeDir = '';

  const dshManager = new CompanyDshManager({
    db: dbHandle.db,
    storage,
    gatewayProxyUrl: 'http://127.0.0.1:3202/v1',
    mcpUrl: 'http://127.0.0.1:3200/api/dsh/mcp',
    mode: 'stub',
    stubRootDir,
    namespace: `req071-${suffix}`,
    stubLauncher: async (info) => {
      homeDir = info.homeDir;
      return { port: 0, cookie: 'stub=1' };
    },
  });

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: 'http://127.0.0.1:3202',
    registrationMode: 'open',
    dshManager,
  });

  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    // Reject invalid skill folder names with dots or underscores in write-runtime.mjs.
    await assert.rejects(() =>
      runWriteRuntimeLocally(join('/tmp', `dofwd-req071-bad-${suffix}`), {
        roleSkills: [
          {
            roleKey: 'role_a04',
            skillKey: 'content.xiaohongshu_note',
            files: [{ path: 'SKILL.md', content: '---\nname: content-xiaohongshu-note\n---\nbody' }],
          },
        ],
      }),
    );

    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req071-${suffix}@example.com`,
        password: 'Password123!',
        displayName: 'REQ071 Owner',
      },
    });
    assert.equal(reg.statusCode, 201, reg.body);
    createdUserIds.push(reg.json().user.id as string);
    const cookie = cookieHeader(reg, 'dc_user_sid');

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: `REQ071 Co ${suffix}`, slug: `req071-co-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const enterpriseId = entRes.json().enterprise.id as string;
    createdEntIds.push(enterpriseId);

    // 1. Default bundles: A04 has exactly 12 valid kebab-case skills.
    const defaultBundles = await collectCompanyRoleSkillBundles(dbHandle.db, storage, enterpriseId);
    const a04Default = defaultBundles.filter((b) => b.roleKey === 'role_a04');
    assert.equal(a04Default.length, 12, 'A04 default enabled count must be 12');

    for (const bundle of defaultBundles) {
      assert.ok(isValidDshSkillName(bundle.skillKey), `invalid DSH name: ${bundle.skillKey}`);
      assert.match(bundle.skillKey, DSH_SKILL_NAME_RE);
      const md = bundle.files.find((f) => f.path === 'SKILL.md')?.content ?? '';
      assert.match(md, new RegExp(`^name:\\s*${bundle.skillKey}$`, 'm'));
      assert.match(md, /^display_name:\s*.+$/m);
      assert.match(md, /^description:\s*.+$/m);
    }

    // 2. Wake stub DSH instance and verify files are written under normalized directories.
    await dshManager.ensureRunning(enterpriseId);
    const a04Dir = join(homeDir, '.dsh/dofwd-role-skills/role_a04/skills');
    const xhsDir = join(a04Dir, 'content-xiaohongshu-note');
    assert.ok(existsSync(join(xhsDir, 'SKILL.md')));
    assert.equal(listStableSkillDirs(a04Dir).length, 12);
    const xhsMd = readFileSync(join(xhsDir, 'SKILL.md'), 'utf8');
    assert.match(xhsMd, /^name:\s*content-xiaohongshu-note$/m);
    assert.match(xhsMd, /^skill_key:\s*content\.xiaohongshu_note$/m);

    // 3. Disabling a skill via API automatically removes it from the running DSH directory.
    const disableRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${enterpriseId}/skills/official/content.xiaohongshu_note`,
      headers: { cookie },
      payload: { enabled: false },
    });
    assert.equal(disableRes.statusCode, 200, disableRes.body);
    await waitForCondition(() => !existsSync(xhsDir) && listStableSkillDirs(a04Dir).length === 11);

    // 4. Re-enabling restores the directory automatically.
    const enableRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${enterpriseId}/skills/official/content.xiaohongshu_note`,
      headers: { cookie },
      payload: { enabled: true },
    });
    assert.equal(enableRes.statusCode, 200, enableRes.body);
    await waitForCondition(() => existsSync(join(xhsDir, 'SKILL.md')) && listStableSkillDirs(a04Dir).length === 12);

    // 5. Enabling all 36 official skills (including T01 and default-off skills) yields 36 valid unique bundles.
    for (const seed of OFFICIAL_SKILLS) {
      if (seed.defaultEnabled) continue;
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/enterprises/${enterpriseId}/skills/official/${encodeURIComponent(seed.skillKey)}`,
        headers: { cookie },
        payload: { enabled: true },
      });
      assert.equal(res.statusCode, 200, res.body);
    }
    const allBundles = await collectCompanyRoleSkillBundles(dbHandle.db, storage, enterpriseId);
    assert.equal(allBundles.length, 36, 'all 36 official skills must be collected when enabled');
    const seenPerRole = new Set<string>();
    for (const bundle of allBundles) {
      assert.ok(isValidDshSkillName(bundle.skillKey));
      const key = `${bundle.roleKey}:${bundle.skillKey}`;
      assert.ok(!seenPerRole.has(key), `collision detected for ${key}`);
      seenPerRole.add(key);
    }

    // 6. Disabling every skill of a role clears its skills/ directory completely (no stale SKILL.md left behind).
    const t01Skills = OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_t01');
    assert.ok(t01Skills.length > 0);
    await dshManager.syncCompanyConfig(enterpriseId);
    const t01Dir = join(homeDir, '.dsh/dofwd-role-skills/role_t01/skills');
    await waitForCondition(() => listStableSkillDirs(t01Dir).length === t01Skills.length);

    for (const seed of t01Skills) {
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/enterprises/${enterpriseId}/skills/official/${encodeURIComponent(seed.skillKey)}`,
        headers: { cookie },
        payload: { enabled: false },
      });
      assert.equal(res.statusCode, 200, res.body);
    }
    await waitForCondition(() => listStableSkillDirs(t01Dir).length === 0);
  } finally {
    await dshManager.close().catch(() => {});
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app.close();
    await redis.close();
    await dbHandle.close();
  }
});
