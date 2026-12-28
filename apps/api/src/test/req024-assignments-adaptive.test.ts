import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { ENTERPRISE_PERMISSIONS } from '@dofwd-company/contracts';
import {
  auditLogs,
  createDb,
  deriveGatewayInternalToken,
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
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-024 integration: 10 permissions, assignable members, Plan A review authority, dual-review recusal & revoke reassignment alert', async () => {
  assert.equal(ENTERPRISE_PERMISSIONS.length, 10);
  assert.ok(ENTERPRISE_PERMISSIONS.includes('channels:manage'));
  assert.ok(ENTERPRISE_PERMISSIONS.includes('channels:view'));
  assert.ok(ENTERPRISE_PERMISSIONS.includes('models:manage'));

  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl); // idempotency check for 0016

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req024-test`,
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

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: `http://127.0.0.1:${gwPort}`,
    registrationMode: 'open',
    runtimeMeta: { apiPort: 0, gatewayPort: gwPort, s3Bucket: config.s3Bucket },
  });

  const suffix = randomUUID().slice(0, 6);
  const pass = 'StrongPass123!';
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    async function registerAndJoin(label: string, entId: string | null, ownerCookie: string | null, perms: string[]) {
      const reg = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email: `req024-${label}-${suffix}@test.local`, displayName: `成员_${label}`, password: pass },
      });
      assert.equal(reg.statusCode, 201);
      const userId = reg.json().user.id as string;
      const cookie = cookieHeader(reg, 'dc_user_sid');
      createdUserIds.push(userId);
      if (entId && ownerCookie) {
        const inv = await app.inject({
          method: 'POST',
          url: `/api/enterprises/${entId}/invitations`,
          headers: { cookie: ownerCookie },
          payload: {
            kind: 'share_link',
            presetLabel: label,
            permissions: perms,
            expiresInDays: 3,
            maxUses: 1,
          },
        });
        assert.equal(inv.statusCode, 201);
        const token = String(inv.json().invitePath).split('/').pop()!;
        const acc = await app.inject({
          method: 'POST',
          url: `/api/invitations/${token}/accept`,
          headers: { cookie },
          payload: {},
        });
        assert.equal(acc.statusCode, 200);
      }
      return { userId, cookie };
    }

    const owner = await registerAndJoin('owner', null, null, []);
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: owner.cookie },
      payload: {
        name: 'REQ024 任务指派验收公司',
        slug: `req024-${suffix}`,
        template: 'robot-marketing',
        autoActivateTeam: true,
        productPreset: 'airumo',
      },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    const operator = await registerAndJoin('op', entId, owner.cookie, ['campaign:create', 'analytics:view']);
    const reviewer = await registerAndJoin('rev', entId, owner.cookie, ['campaign:review']);
    const otherReviewer = await registerAndJoin('rev2', entId, owner.cookie, ['campaign:review']);

    // Enable dual review
    const dr = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/settings/dual-review`,
      headers: { cookie: owner.cookie },
      payload: { enabled: true },
    });
    assert.equal(dr.statusCode, 200);

    // Assignable members endpoint accessible to any member
    const assignRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/members/assignable`,
      headers: { cookie: operator.cookie },
    });
    assert.equal(assignRes.statusCode, 200);
    assert.equal(assignRes.json().members.length, 4);

    // Configure synthetic_mock model
    const provRes = await app.inject({
      method: 'POST',
      url: '/api/personal/models/providers',
      headers: { cookie: owner.cookie },
      payload: {
        vendor: 'synthetic_mock',
        name: '零费用模拟模型',
        defaultModel: 'synthetic-mock-v1',
        enabled: true,
        isDefault: true,
      },
    });
    const providerId = provRes.json().provider.id as string;

    const ctrlRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie: owner.cookie },
    });
    const projectCode = ctrlRes.json().projects[0].code as string;

    // 1. Same person as assignee & reviewer blocked with 409 RECUSAL_CONFLICT
    const badCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: owner.cookie },
      payload: {
        projectCode,
        slug: `req024-bad-${suffix}`,
        title: '冲突指派测试',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        targetAudience: '效率工具用户',
        brief: '测试同人冲突',
        assigneeUserId: owner.userId,
        reviewerUserId: owner.userId,
        budgetUnits: 1,
      },
    });
    assert.equal(badCreate.statusCode, 409);

    // 2. Valid assignment: operator follows up, reviewer reviews
    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: operator.cookie },
      payload: {
        projectCode,
        slug: `req024-ok-${suffix}`,
        title: 'AIRumo 指派与方案 A 审校测试',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '效率工具用户',
        brief: '验证真人指派、筛选与方案 A 审校权。',
        assigneeUserId: operator.userId,
        reviewerUserId: reviewer.userId,
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201);
    const campId = campRes.json().campaign.id as string;

    // Generate copy so campaign enters in_review
    const genRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/generate`,
      headers: { cookie: owner.cookie },
      payload: { providerId, asyncQueue: false },
    });
    assert.equal(genRes.statusCode, 200);

    // Scope filtering checks
    const assignedList = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns?scope=assigned_to_me`,
      headers: { cookie: operator.cookie },
    });
    assert.equal(assignedList.json().campaigns.length, 1);
    assert.equal(assignedList.json().campaigns[0].id, campId);

    const reviewList = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns?scope=review_by_me`,
      headers: { cookie: reviewer.cookie },
    });
    assert.equal(reviewList.json().campaigns.length, 1);
    assert.equal(reviewList.json().campaigns[0].id, campId);

    // 3. Plan A: otherReviewer (NOT designated, NOT owner) gets 403
    const deniedReview = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/reviews`,
      headers: { cookie: otherReviewer.cookie },
      payload: { decision: 'approved', rationale: '越权代审尝试' },
    });
    assert.equal(deniedReview.statusCode, 403);

    // Plan A: Owner fallback approve succeeds (owner did not create or execute this campaign)
    const ownerFallbackApprove = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/reviews`,
      headers: { cookie: owner.cookie },
      payload: { decision: 'approved', rationale: '负责人兜底代审通过' },
    });
    assert.equal(ownerFallbackApprove.statusCode, 201, ownerFallbackApprove.body);

    // 4. Revoke reviewer's `campaign:review` -> open campaign clears reviewer & sets assignmentAlert
    const revokePerm = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/members/${reviewer.userId}/permissions`,
      headers: { cookie: owner.cookie },
      payload: { permissions: ['analytics:view'] },
    });
    assert.equal(revokePerm.statusCode, 200);

    const reassignList = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns?scope=needs_reassign`,
      headers: { cookie: owner.cookie },
    });
    assert.equal(reassignList.json().campaigns.length, 1);
    assert.equal(reassignList.json().campaigns[0].reviewerUserId, null);
    assert.ok(reassignList.json().campaigns[0].assignmentAlert?.includes('审校'));

    // Reassign clears the alert
    const reassignRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/campaigns/${campId}/assignment`,
      headers: { cookie: owner.cookie },
      payload: { reviewerUserId: otherReviewer.userId },
    });
    assert.equal(reassignRes.statusCode, 200);
    assert.equal(reassignRes.json().campaign.assignmentAlert, null);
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
    await redis.close();
    await dbHandle.close();
  }
});
