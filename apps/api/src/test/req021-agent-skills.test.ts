import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { OFFICIAL_SKILLS } from '@dofwd-company/contracts';
import {
  adminUsers,
  auditLogs,
  createDb,
  deriveGatewayInternalToken,
  enterprises,
  loadRuntimeConfig,
  modelRequests,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { eq, inArray } from 'drizzle-orm';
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

test('REQ-021 integration: DeepSeek Harness runtime, 4 roles + official skills, custom CRUD, campaign override trace, gateway billing & invite_only registration', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl); // idempotency

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req021-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const internalToken = deriveGatewayInternalToken(config.sessionSecret);
  const gatewayModuleUrl = pathToFileURL(
    resolve(config.repoRoot, 'apps/model-gateway/dist/server.js'),
  ).href;
  const { buildGatewayServer } = (await import(gatewayModuleUrl)) as {
    buildGatewayServer: (opts: {
      db: typeof dbHandle.db;
      masterKeyHex: string;
      internalToken: string;
    }) => Server;
  };
  const gateway = buildGatewayServer({
    db: dbHandle.db,
    masterKeyHex: config.gatewayMasterKey,
    internalToken,
  });
  await new Promise<void>((resolveListen) => gateway.listen(0, '127.0.0.1', resolveListen));
  const gwPort = (gateway.address() as AddressInfo).port;
  const gwUrl = `http://127.0.0.1:${gwPort}`;

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: gwUrl,
    registrationMode: 'invite_only',
    runtimeMeta: { apiPort: 0, gatewayPort: gwPort, s3Bucket: config.s3Bucket },
  });

  const suffix = randomUUID().slice(0, 6);
  const adminUsername = `req021_admin_${suffix}`;
  const pass = 'StrongPass123!';
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];
  let createdAdminId = '';

  try {
    // 0. Check auth config exposes invite_only
    const authCfg = await app.inject({ method: 'GET', url: '/api/auth/config' });
    assert.equal(authCfg.statusCode, 200);
    assert.equal(authCfg.json().registrationMode, 'invite_only');

    // 1. Uninvited free registration is blocked with 403
    const uninvitedReg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `stranger-${suffix}@test.local`, displayName: '外部访客', password: pass },
    });
    assert.equal(uninvitedReg.statusCode, 403);

    // 2. Admin login + POST /api/admin/users creates internal users
    const [adminRow] = await dbHandle.db
      .insert(adminUsers)
      .values({ username: adminUsername, displayName: '平台管理员', passwordHash: hashPassword(pass), isOwner: true })
      .returning();
    createdAdminId = adminRow!.id;

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      payload: { username: adminUsername, password: pass },
    });
    assert.equal(adminLogin.statusCode, 200);
    const adminCookie = cookieHeader(adminLogin, 'dc_admin_sid');

    const createOwner = await app.inject({
      method: 'POST',
      url: '/api/admin/users',
      headers: { cookie: adminCookie },
      payload: { email: `owner-${suffix}@test.local`, displayName: '负责人甲', password: pass },
    });
    assert.equal(createOwner.statusCode, 201);
    const ownerId = createOwner.json().user.id as string;
    createdUserIds.push(ownerId);

    const createOther = await app.inject({
      method: 'POST',
      url: '/api/admin/users',
      headers: { cookie: adminCookie },
      payload: { email: `other-${suffix}@test.local`, displayName: '他司乙', password: pass },
    });
    assert.equal(createOther.statusCode, 201);
    createdUserIds.push(createOther.json().user.id as string);

    // Internal user can immediately log in
    const ownerLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: `owner-${suffix}@test.local`, password: pass },
    });
    assert.equal(ownerLogin.statusCode, 200);
    const ownerCookie = cookieHeader(ownerLogin, 'dc_user_sid');

    const otherLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: `other-${suffix}@test.local`, password: pass },
    });
    const otherCookie = cookieHeader(otherLogin, 'dc_user_sid');

    // 3. Create enterprise & configure zero-cost synthetic_mock provider
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerCookie },
      payload: {
        name: 'REQ021 验收公司',
        slug: `req021-${suffix}`,
        template: 'robot-marketing',
        autoActivateTeam: true,
        productPreset: 'airumo',
      },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    const otherEntRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: otherCookie },
      payload: {
        name: 'REQ021 他司',
        slug: `req021-other-${suffix}`,
        template: 'robot-marketing',
      },
    });
    assert.equal(otherEntRes.statusCode, 201);
    createdEntIds.push(otherEntRes.json().enterprise.id as string);

    // 4. Out-of-the-box 4 roles + official skills + runtime metadata (merged in REQ-041)
    const rolesRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/ai-roles`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(rolesRes.statusCode, 200);
    const rolesBody = rolesRes.json();
    assert.equal(rolesBody.runtime.engine, 'deepseek-harness');
    assert.equal(rolesBody.runtime.version, '0.3.0-rc.5');
    assert.equal(rolesBody.roles.length, 10);
    assert.equal(rolesBody.skills.length, OFFICIAL_SKILLS.length);

    // 5. Invite-link registration succeeds even in invite_only mode
    const invRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/invitations`,
      headers: { cookie: ownerCookie },
      payload: {
        kind: 'share_link',
        presetLabel: '运营成员',
        permissions: ['campaign:create', 'analytics:view'],
        expiresInDays: 7,
        maxUses: 1,
      },
    });
    assert.equal(invRes.statusCode, 201);
    const inviteToken = String(invRes.json().invitePath).split('/').pop()!;

    const invitedReg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `invited-${suffix}@test.local`,
        displayName: '受邀同事',
        password: pass,
        inviteToken,
      },
    });
    assert.equal(invitedReg.statusCode, 201);
    createdUserIds.push(invitedReg.json().user.id as string);

    // 6. Toggle official skill + CRUD custom skill + cross-enterprise 403
    const toggleRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/skills/official/content.zhihu_answer`,
      headers: { cookie: ownerCookie },
      payload: { enabled: false },
    });
    assert.equal(toggleRes.statusCode, 200);
    assert.equal(toggleRes.json().enabled, false);

    const customCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/skills/custom`,
      headers: { cookie: ownerCookie },
      payload: {
        roleKey: 'role_a04',
        name: 'AIRumo 场景开头规范',
        triggerHint: '面向小团队',
        instructions: '第一句必须点出多窗口来回切换的真实困扰',
        outputFormat: '短段落',
        guardChecklist: ['避免夸大收益'],
        enabled: true,
      },
    });
    assert.equal(customCreate.statusCode, 201);
    const customSkill = customCreate.json().skill;
    assert.equal(customSkill.version, 1);

    // Cross-enterprise 403 isolation
    const crossRead = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/ai-roles`,
      headers: { cookie: otherCookie },
    });
    assert.equal(crossRead.statusCode, 403);

    const crossDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/skills/custom/${customSkill.id}`,
      headers: { cookie: otherCookie },
    });
    assert.equal(crossDel.statusCode, 403);

    // Update custom skill increments version
    const customUpd = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/skills/custom/${customSkill.id}`,
      headers: { cookie: ownerCookie },
      payload: { instructions: '第一句点出多窗口切换痛点，第二句给出具体场景' },
    });
    assert.equal(customUpd.statusCode, 200);
    assert.equal(customUpd.json().skill.version, 2);

    // 7. Add synthetic_mock model provider & run campaign generation via DeepSeek Harness -> model-gateway
    const provRes = await app.inject({
      method: 'POST',
      url: '/api/personal/models/providers',
      headers: { cookie: ownerCookie },
      payload: {
        vendor: 'synthetic_mock',
        name: '零费用模拟模型',
        defaultModel: 'synthetic-mock-v1',
        enabled: true,
        isDefault: true,
      },
    });
    assert.equal(provRes.statusCode, 201);
    const providerId = provRes.json().provider.id as string;

    // Set account default to personal
    const defGet = await app.inject({
      method: 'GET',
      url: '/api/personal/models/defaults',
      headers: { cookie: ownerCookie },
    });
    await app.inject({
      method: 'POST',
      url: '/api/personal/models/defaults',
      headers: { cookie: ownerCookie },
      payload: {
        version: defGet.json().version,
        mode: 'personal',
        choices: { chat: providerId, reasoning: providerId, vision: providerId, image: null, video: null },
      },
    });

    const ctrlRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie: ownerCookie },
    });
    const firstProjectCode = ctrlRes.json().projects[0].code as string;

    // Create campaign with per-campaign skill override (activates disabled zhihu_answer ONLY for this campaign)
    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: ownerCookie },
      payload: {
        projectCode: firstProjectCode,
        slug: `req021-camp-${suffix}`,
        title: 'AIRumo 团队协作效率实测',
        channel: 'zhihu',
        adapterMode: 'manual_export',
        contentFormat: 'zhihu',
        targetAudience: '小团队负责人',
        brief: '结合真实使用场景拆解统一会话空间的价值。',
        selectedSkillKeys: [
          'positioning.goal_breakdown',
          'content.zhihu_answer',
          customSkill.skillKey,
          'growth.channel_pacing',
        ],
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201);
    const campId = campRes.json().campaign.id as string;

    const genRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/generate`,
      headers: { cookie: ownerCookie },
      payload: { providerId, asyncQueue: false },
    });
    assert.equal(genRes.statusCode, 200);
    const generated = genRes.json().campaign;
    assert.equal(generated.status, 'in_review');
    assert.ok(generated.executionTraceJson);
    assert.equal(generated.executionTraceJson.steps.length, 3);

    const copyStep = generated.executionTraceJson.steps.find((s: { stepKey: string }) => s.stepKey === 'copy');
    assert.ok(copyStep);
    assert.equal(copyStep.runtimeEngine, 'deepseek-harness');
    assert.equal(copyStep.runtimeVersion, '0.3.0-rc.5');
    assert.deepEqual(
      copyStep.skills.map((s: { skillKey: string }) => s.skillKey).sort(),
      ['content.zhihu_answer', customSkill.skillKey].sort(),
    );
    assert.equal(
      copyStep.skills.find((s: { skillKey: string }) => s.skillKey === customSkill.skillKey).version,
      2,
    );

    // Company default for content.zhihu_answer MUST remain disabled after per-campaign override
    const rolesAfter = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/ai-roles`,
      headers: { cookie: ownerCookie },
    });
    const zhihuAfter = rolesAfter.json().skills.find((s: { skillKey: string }) => s.skillKey === 'content.zhihu_answer');
    assert.equal(zhihuAfter.enabled, false);

    // Model gateway ledger recorded all 3 calls
    const reqRows = await dbHandle.db
      .select({ id: modelRequests.id, purpose: modelRequests.purpose, pricingSource: modelRequests.pricingSource })
      .from(modelRequests)
      .where(eq(modelRequests.enterpriseId, entId));
    assert.equal(reqRows.length, 3);
    assert.ok(reqRows.every((r) => r.pricingSource === 'free_mock'));

    // Delete custom skill succeeds
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/skills/custom/${customSkill.id}`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(delRes.statusCode, 200);
  } finally {
    await app.close();
    await new Promise<void>((resolveClose) => gateway.close(() => resolveClose()));
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(auditLogs).where(inArray(auditLogs.enterpriseId, createdEntIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (createdAdminId) {
      await dbHandle.db.delete(adminUsers).where(eq(adminUsers.id, createdAdminId));
    }
    await redis.close();
    await dbHandle.close();
  }
});
