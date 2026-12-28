import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { AI_ROLE_KEYS, OFFICIAL_SKILLS } from '@dofwd-company/contracts';
import {
  chatMessages,
  chatRoomMembers,
  chatRooms,
  createDb,
  enterpriseCustomSkills,
  enterprises,
  experienceMemories,
  knowledgeDocs,
  loadRuntimeConfig,
  memberTasks,
  memberWorkspaceItems,
  memberWorkspaceShares,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { and, eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { ROLE_PRESET_ID } from '../dsh/config.js';
import { executeCompanyMcpTool } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import { ModelGatewayClient } from '../services/gateway-client.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

test('REQ-041: 4 AI roles, 22 official skills (12 content), idempotent 0026 legacy data migration & video MCP gating', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;

  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req041-test`,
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
  const chatEvents = new ChatEventBus(redis);
  const gateway = new ModelGatewayClient({
    baseUrl: `http://127.0.0.1:${config.gatewayPort}`,
    sessionSecret: config.sessionSecret,
  });

  const suffix = randomUUID().slice(0, 6);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    // 1. Contract & DSH role invariants (updated for REQ-047 9+1 roles & REQ-048 36 skills)
    assert.deepEqual([...AI_ROLE_KEYS], [
      'role_a01',
      'role_a02',
      'role_a03',
      'role_a04',
      'role_a05',
      'role_a06',
      'role_a07',
      'role_a08',
      'role_a09',
      'role_t01',
    ]);
    assert.equal(Object.keys(ROLE_PRESET_ID).length, 10);
    assert.equal('role_visual' in ROLE_PRESET_ID, false);
    assert.equal(OFFICIAL_SKILLS.length, 36);
    assert.equal(OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a04').length, 13);
    assert.ok(OFFICIAL_SKILLS.some((s) => s.skillKey === 'content.humanize_polish'));

    // 2. Register user & create enterprise
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req041-${suffix}@dofwd.local`,
        password: `Req041!${suffix}Aa`,
        displayName: '收口验收人',
      },
    });
    assert.equal(reg.statusCode, 201, reg.body);
    const cookie = cookieHeader(reg, 'dc_user_sid');
    const userId = reg.json().user.id as string;
    createdUserIds.push(userId);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: `MergeRole-${suffix}`, slug: `mr-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    // 3. Verify /ai-roles returns strictly 4 roles & 22 official skills
    const rolesRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/ai-roles`,
      headers: { cookie },
    });
    assert.equal(rolesRes.statusCode, 200, rolesRes.body);
    const rolesBody = rolesRes.json() as {
      roles: Array<{ roleKey: string }>;
      skills: Array<{ skillKey: string; roleKey: string }>;
    };
    assert.equal(rolesBody.roles.length, 10);
    assert.ok(!rolesBody.roles.some((r) => r.roleKey === 'role_visual'));
    assert.equal(rolesBody.skills.length, 36);
    assert.equal(rolesBody.skills.filter((s) => s.roleKey === 'role_a04').length, 13);

    // 4. Create a campaign so we can test member_ws_items_campaign_ai_role_uq conflict handling
    const ctrlRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie },
    });
    const projectCode = ctrlRes.json().projects[0].code as string;
    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie },
      payload: {
        projectCode,
        slug: `merge-camp-${suffix}`,
        title: '视觉合并冲突回归活动',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '产品负责人',
        brief: '验证历史 role_visual 资产平滑归并',
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201, campRes.body);
    const campId = campRes.json().campaign.id as string;

    // 5. Seed rich legacy role_visual data across all migrated tables + historical DM/message
    await db.insert(enterpriseCustomSkills).values({
      enterpriseId: entId,
      roleKey: 'role_visual',
      skillKey: `custom.legacy_visual_${suffix}`,
      name: '旧视觉自定义技能',
      instructions: '保留并迁移至 role_a04',
    });

    const [contentItem] = await db
      .insert(memberWorkspaceItems)
      .values({
        enterpriseId: entId,
        ownerType: 'ai_role',
        ownerRoleKey: 'role_a04',
        itemType: 'copy_draft',
        title: '同活动既有内容草稿',
        content: 'content draft',
        tagsJson: ['draft'],
        visibility: 'enterprise',
        sourceCampaignId: campId,
        createdByUserId: userId,
      })
      .returning();
    const [legacyVisualItem] = await db
      .insert(memberWorkspaceItems)
      .values({
        enterpriseId: entId,
        ownerType: 'ai_role',
        ownerRoleKey: 'role_visual',
        itemType: 'visual_asset',
        title: '同活动历史视觉封面',
        content: 'legacy visual cover',
        tagsJson: ['cover'],
        visibility: 'enterprise',
        sourceCampaignId: campId,
        createdByUserId: userId,
      })
      .returning();
    await db.insert(memberWorkspaceItems).values({
      enterpriseId: entId,
      ownerType: 'ai_role',
      ownerRoleKey: 'role_visual',
      itemType: 'visual_asset',
      title: '无活动历史配图',
      content: 'standalone cover',
      tagsJson: [],
      visibility: 'private',
      createdByUserId: userId,
    });

    // Duplicate shares (both role_a04 and role_visual on the same item)
    await db.insert(memberWorkspaceShares).values([
      {
        enterpriseId: entId,
        itemId: contentItem!.id,
        targetType: 'ai_role',
        targetRoleKey: 'role_a04',
        sharedByUserId: userId,
      },
      {
        enterpriseId: entId,
        itemId: contentItem!.id,
        targetType: 'ai_role',
        targetRoleKey: 'role_visual',
        sharedByUserId: userId,
      },
    ]);

    const [kd] = await db
      .insert(knowledgeDocs)
      .values({
        enterpriseId: entId,
        title: '历史视觉知识文档',
        category: 'brand_guide',
        content: '色彩规范',
        roleKeysJson: ['role_visual', 'role_a04'],
        createdByUserId: userId,
      })
      .returning();

    const [mem] = await db
      .insert(experienceMemories)
      .values({
        enterpriseId: entId,
        roleKey: 'role_visual',
        category: 'creative',
        title: '历史视觉经验',
        lessonText: '留白 30% 点击更高',
        createdByUserId: userId,
      })
      .returning();

    const [task] = await db
      .insert(memberTasks)
      .values({
        enterpriseId: entId,
        title: '历史视觉任务',
        assigneeType: 'ai_role',
        assigneeRoleKey: 'role_visual',
        assignerUserId: userId,
      })
      .returning();

    const [legacyDm] = await db
      .insert(chatRooms)
      .values({
        enterpriseId: entId,
        kind: 'dm_ai',
        title: '视觉配图师',
        dmAiRoleKey: 'role_visual',
        dmPairKey: `dm_ai:${userId}:role_visual`,
        createdByUserId: userId,
      })
      .returning();
    await db.insert(chatRoomMembers).values({
      roomId: legacyDm!.id,
      userId,
    });
    await db.insert(chatMessages).values({
      enterpriseId: entId,
      roomId: legacyDm!.id,
      senderType: 'ai_role',
      senderRoleKey: 'role_visual',
      content: '这是一条历史视觉回复消息',
    });

    // 6. Execute 0026 SQL migration TWICE to assert full idempotency and conflict safety
    const sqlPath = fileURLToPath(
      new URL('../../../../packages/db/migrations/0026_merge_role_visual_into_content.sql', import.meta.url),
    );
    const migrationSql = readFileSync(sqlPath, 'utf8');
    await dbHandle.pool.query(migrationSql);
    await dbHandle.pool.query(migrationSql);

    // Assert all legacy rows migrated cleanly without data loss
    const customRows = await db
      .select()
      .from(enterpriseCustomSkills)
      .where(eq(enterpriseCustomSkills.enterpriseId, entId));
    assert.equal(customRows[0]?.roleKey, 'role_a04');

    const [migratedConflict] = await db
      .select()
      .from(memberWorkspaceItems)
      .where(eq(memberWorkspaceItems.id, legacyVisualItem!.id));
    assert.equal(migratedConflict?.ownerRoleKey, 'role_a04');
    assert.equal(migratedConflict?.sourceCampaignId, null);
    assert.ok(migratedConflict?.tagsJson.includes(`campaign:${campId}`));
    assert.ok(migratedConflict?.tagsJson.includes('migrated_from:role_visual'));

    const sharesAfter = await db
      .select()
      .from(memberWorkspaceShares)
      .where(and(eq(memberWorkspaceShares.itemId, contentItem!.id), eq(memberWorkspaceShares.targetType, 'ai_role')));
    assert.equal(sharesAfter.length, 1);
    assert.equal(sharesAfter[0]?.targetRoleKey, 'role_a04');

    const [kdAfter] = await db.select().from(knowledgeDocs).where(eq(knowledgeDocs.id, kd!.id));
    assert.deepEqual(kdAfter?.roleKeysJson, ['role_a04']);

    const [memAfter] = await db.select().from(experienceMemories).where(eq(experienceMemories.id, mem!.id));
    assert.equal(memAfter?.roleKey, 'role_a04');

    const [taskAfter] = await db.select().from(memberTasks).where(eq(memberTasks.id, task!.id));
    assert.equal(taskAfter?.assigneeRoleKey, 'role_a04');

    // 7. Legacy DM is hidden from sidebar aiDirectRooms, while DB history stays readable with friendly label
    const roomsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie },
    });
    assert.equal(roomsRes.statusCode, 200);
    const roomsBody = roomsRes.json() as {
      aiDirectRooms: Array<{ dmAiRoleKey: string }>;
      aiRoles: Array<{ roleKey: string }>;
    };
    assert.equal(roomsBody.aiRoles.length, 4);
    assert.ok(!roomsBody.aiDirectRooms.some((r) => r.dmAiRoleKey === 'role_visual'));

    const msgsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/rooms/${legacyDm!.id}/messages`,
      headers: { cookie },
    });
    assert.equal(msgsRes.statusCode, 200);
    const msgs = msgsRes.json().messages as Array<{ senderRoleKey: string; senderName: string; content: string }>;
    assert.equal(msgs[0]?.senderRoleKey, 'role_visual');
    assert.equal(msgs[0]?.senderName, '原视觉配图师');
    assert.equal(msgs[0]?.content, '这是一条历史视觉回复消息');

    // 8. Verify company_video_* MCP tools strictly block all 3 non-content roles
    const mcpDeps = { db, gateway, storage, chatEvents };
    for (const blockedRole of ['role_a07', 'role_a05', 'role_a03'] as const) {
      await assert.rejects(
        () =>
          executeCompanyMcpTool(
            mcpDeps,
            {
              enterpriseId: entId,
              userId,
              displayName: '收口验收人',
              role: 'owner',
              permissions: ['campaign:create', 'analytics:view'],
              roomId: legacyDm!.id,
              roomKind: 'channel',
              roleKey: blockedRole,
              isGroupSession: true,
              dshSessionId: `sess-${blockedRole}`,
            },
            'company_video_workbench_search',
            { query: 'test' },
          ),
        /role_a04|内容创作专家/,
      );
    }
  } finally {
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app.close();
    await chatEvents.close();
    await redis.close();
    await dbHandle.close();
  }
});
