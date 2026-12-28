import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  AI_ROLE_KEYS,
  ADVISORY_ONLY_AI_ROLE_KEYS,
  normalizeAiRoleKey,
} from '@dofwd-company/contracts';
import {
  actors,
  createDb,
  enterprises,
  loadRuntimeConfig,
  projects,
  roleBindings,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { commitDrafts, createTaskThread } from '@dofwd-company/governance';
import { and, eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { ROLE_PRESET_ID } from '../dsh/config.js';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import { ModelGatewayClient } from '../services/gateway-client.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-047 Phase 2: 9+1 DSH presets, foreground 9-role MCP gate, advisory-only locks & 410 IM retirement', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Idempotency check on 0034_nine_role_skills_and_memories.sql
  await runMigrations(config.databaseUrl);

  // 1. Contract & preset 9+1 sanity
  assert.equal(AI_ROLE_KEYS.length, 10);
  assert.equal(Object.keys(ROLE_PRESET_ID).length, 10);
  assert.equal(ROLE_PRESET_ID.role_a01, 'role-a01');
  assert.equal(ROLE_PRESET_ID.role_t01, 'role-t01');
  assert.equal(normalizeAiRoleKey('role_positioning'), 'role_a07');
  assert.equal(normalizeAiRoleKey('role_content'), 'role_a04');
  assert.equal(normalizeAiRoleKey('role_growth'), 'role_a05');
  assert.equal(normalizeAiRoleKey('role_analytics'), 'role_a03');
  assert.deepEqual([...ADVISORY_ONLY_AI_ROLE_KEYS].sort(), ['role_a03', 'role_a09', 'role_t01']);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req047p2-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });
  const gateway = new ModelGatewayClient({
    baseUrl: `http://127.0.0.1:${config.gatewayPort}`,
    sessionSecret: config.sessionSecret,
  });
  const chatEvents = new ChatEventBus(redis);
  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: `http://127.0.0.1:${config.gatewayPort}`,
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `p2-${suffix}@test.local`, password: 'StrongPassword1!', displayName: 'P2 Owner' },
    });
    assert.equal(reg.statusCode, 201, reg.body);
    const cookie = cookieHeader(reg, 'dc_user_sid');
    const ownerId = reg.json().user.id as string;
    createdUserIds.push(ownerId);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: `Nine Role Ent ${suffix}`, slug: `nr-${suffix}`, template: 'airumo-sandbox' },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    // 2. Legacy IM write routes MUST return 410 GONE; read-only GET stays available
    const legacyPost = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie },
      payload: { kind: 'campaign_room', title: 'Old Group' },
    });
    assert.equal(legacyPost.statusCode, 410, legacyPost.body);
    assert.equal(legacyPost.json().code, 'LEGACY_IM_RETIRED');

    const legacyGet = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie },
    });
    assert.equal(legacyGet.statusCode, 200, legacyGet.body);

    const thread = await createTaskThread(dbHandle.db, {
      enterpriseId: entId,
      userId: ownerId,
      dshSessionId: `sess-p2-${suffix}`,
      title: 'Nine role test thread',
      visibility: 'private',
    });

    const baseActor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId: ownerId,
      displayName: 'P2 Owner',
      role: 'owner',
      permissions: ['product:edit', 'campaign:create', 'campaign:review', 'analytics:view', 'budget:manage', 'governance:stop'],
      dshSessionId: thread.dshSessionId,
      roleKey: 'role_a04',
      roomId: null,
      roomKind: 'task_thread',
      isGroupSession: false,
      isCoordinator: true,
    };

    const mcpDeps = {
      db: dbHandle.db,
      storage,
      gateway,
      chatEvents,
    };

    // 3. Explicit projectCode REQUIRED when >=2 projects exist
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, baseActor, 'company_create_campaign_draft', {
          title: 'Ambiguous Project Campaign',
          channel: 'search',
          targetAudience: '团队',
          brief: '缺 projectCode',
        }),
      /projectCode|活跃项目|显式指定/,
    );

    // 4. Vacant role MUST block MCP write tool with controlCenterHint: true (no coordinator substitution!)
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, baseActor, 'company_create_campaign_draft', {
          projectCode: 'launch',
          title: 'Vacant Role Campaign',
          channel: 'search',
          targetAudience: '团队',
          brief: '当前九岗均为 draft，应阻塞',
        }),
      (err: unknown) => {
        const e = err as { details?: { governanceCode?: string; controlCenterHint?: boolean } };
        assert.equal(e.details?.governanceCode, 'VACANT');
        assert.equal(e.details?.controlCenterHint, true);
        return true;
      },
    );

    // Check duty authority returns structured controlCenterHint when vacant
    const checkVacant = (await executeCompanyMcpTool(mcpDeps, baseActor, 'company_check_duty_authority', {
      projectCode: 'launch',
      dutyKey: 'copy',
    })) as { ok: boolean; code: string; controlCenterHint: boolean };
    assert.equal(checkVacant.ok, false);
    assert.equal(checkVacant.code, 'VACANT');
    assert.equal(checkVacant.controlCenterHint, true);

    // Activate all draft bindings via Control Center commit
    const drafts = await dbHandle.db
      .select()
      .from(roleBindings)
      .where(and(eq(roleBindings.enterpriseId, entId), eq(roleBindings.status, 'draft')));
    await commitDrafts(dbHandle.db, entId, ownerId, {
      expectedRevision: 0,
      bindingIds: drafts.map((d) => d.id),
    });

    // Now copy duty is active -> campaign draft creation succeeds!
    const createdCamp = (await executeCompanyMcpTool(mcpDeps, baseActor, 'company_create_campaign_draft', {
      projectCode: 'launch',
      title: 'Governed Launch Campaign',
      channel: 'search',
      targetAudience: '小团队',
      brief: '经九岗校验创建',
    })) as { campaign: { id: string } };
    assert.ok(createdCamp.campaign.id);

    // 5. Advisory-only roles (A03, A09, T01) MUST be blocked from direct write tools, allowed to submit opinions
    for (const advisoryRole of ['role_a03', 'role_a09', 'role_t01'] as const) {
      const subActor: VerifiedMcpActor = {
        ...baseActor,
        isCoordinator: false,
        roleKey: advisoryRole,
      };
      await assert.rejects(
        () =>
          executeCompanyMcpTool(mcpDeps, subActor, 'company_create_campaign_draft', {
            projectCode: 'launch',
            title: 'Should Fail',
            channel: 'search',
            targetAudience: '团队',
            brief: '越权测试',
          }),
        /独立意见\/草案角色|禁止直接调用写入工具/,
      );
    }

    const a09Actor: VerifiedMcpActor = { ...baseActor, isCoordinator: false, roleKey: 'role_a09' };
    const opinion = (await executeCompanyMcpTool(mcpDeps, a09Actor, 'company_submit_advisory_opinion', {
      kind: 'review_opinion',
      projectCode: 'launch',
      targetId: createdCamp.campaign.id,
      summary: '核验依据完整，建议提交真人独审确认',
      suggestion: 'approve_candidate',
    })) as { advisoryOnly: boolean; kind: string };
    assert.equal(opinion.advisoryOnly, true);
    assert.equal(opinion.kind, 'review_opinion');

    // A03 advisory opinion also works cleanly
    const a03Actor: VerifiedMcpActor = { ...baseActor, isCoordinator: false, roleKey: 'role_a03' };
    const ledgerOp = (await executeCompanyMcpTool(mcpDeps, a03Actor, 'company_submit_advisory_opinion', {
      kind: 'ledger_opinion',
      projectCode: 'launch',
      targetId: createdCamp.campaign.id,
      summary: '成本待回执核对，建议保留 unknown 收入',
    })) as { advisoryOnly: boolean; kind: string };
    assert.equal(ledgerOp.advisoryOnly, true);
    assert.equal(ledgerOp.kind, 'ledger_opinion');

    assert.ok(actors && projects);
  } finally {
    await app.close();
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    await dbHandle.close();
  }
});
