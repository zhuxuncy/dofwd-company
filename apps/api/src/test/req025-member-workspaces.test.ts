import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  auditLogs,
  createDb,
  deriveGatewayInternalToken,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { saveAiDeliverableToWorkspace } from '@dofwd-company/governance';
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

test('REQ-025 integration: private-by-default member workspaces, explicit sharing, S3 files, AI role archive & cross-enterprise isolation', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl); // idempotency check for 0017

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req025-test`,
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
    async function registerAndJoin(label: string, entId: string | null, ownerCookie: string | null) {
      const reg = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email: `req025-${label}-${suffix}@test.local`, displayName: `成员_${label}`, password: pass },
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
            permissions: ['product:edit', 'campaign:create', 'analytics:view'],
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

    const owner = await registerAndJoin('owner', null, null);
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: owner.cookie },
      payload: { name: `REQ025公司-${suffix}`, slug: `req025-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    const otherOwner = await registerAndJoin('other-owner', null, null);
    const ent2Res = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: otherOwner.cookie },
      payload: { name: `REQ025他司-${suffix}`, slug: `req025-other-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(ent2Res.statusCode, 201);
    const ent2Id = ent2Res.json().enterprise.id as string;
    createdEntIds.push(ent2Id);

    const memberA = await registerAndJoin('A', entId, owner.cookie);
    const memberB = await registerAndJoin('B', entId, owner.cookie);
    const memberC = await registerAndJoin('C', entId, owner.cookie);

    // 1. Member A creates an item (even if trying to pass visibility:'enterprise', server forces 'private')
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/workspaces/items`,
      headers: { cookie: memberA.cookie },
      payload: {
        ownerType: 'human',
        itemType: 'note',
        title: 'A 的私有选题草稿',
        summary: '仅 A 与负责人可见',
        content: '这是尚未定稿的内部灵感。',
        tags: ['草稿'],
        visibility: 'enterprise',
      },
    });
    assert.equal(createRes.statusCode, 201);
    const itemA = createRes.json().item;
    assert.equal(itemA.visibility, 'private');

    // Upload an attachment to Member A's private item
    const fileBytes = Buffer.from('# 私有附件内容\nAirumo draft', 'utf8');
    const uploadRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}/files`,
      headers: {
        cookie: memberA.cookie,
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent('draft-note.md'),
        'x-file-mime': 'text/markdown',
      },
      payload: fileBytes,
    });
    assert.equal(uploadRes.statusCode, 201);
    const fileId = uploadRes.json().file.id as string;

    // 2. Member B & C cannot see A's private item in list, directory count, detail, or file download
    const dirB = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/directory`,
      headers: { cookie: memberB.cookie },
    });
    assert.equal(dirB.statusCode, 200);
    const spaceAForB = dirB.json().entries.find((e: { ownerId: string }) => e.ownerId === memberA.userId);
    assert.equal(spaceAForB.visibleItemCount, 0);

    const getBBlocked = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}`,
      headers: { cookie: memberB.cookie },
    });
    assert.equal(getBBlocked.statusCode, 403);

    const dlBBlocked = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}/files/${fileId}/download`,
      headers: { cookie: memberB.cookie },
    });
    assert.equal(dlBBlocked.statusCode, 403);

    // Owner CAN view private item
    const getOwner = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}`,
      headers: { cookie: owner.cookie },
    });
    assert.equal(getOwner.statusCode, 200);

    // Cross-enterprise access blocked
    const crossEnt = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}`,
      headers: { cookie: otherOwner.cookie },
    });
    assert.equal(crossEnt.statusCode, 403);

    // 3. Explicit targeted share validation & grant to B + AI role
    const badShare = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}/sharing`,
      headers: { cookie: memberA.cookie },
      payload: { visibility: 'shared', targetUserIds: [], targetRoleKeys: [] },
    });
    assert.equal(badShare.statusCode, 400);

    const shareRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}/sharing`,
      headers: { cookie: memberA.cookie },
      payload: {
        visibility: 'shared',
        targetUserIds: [memberB.userId],
        targetRoleKeys: ['role_a04'],
        note: '请 B 帮忙核对并供内容 AI 参考',
      },
    });
    assert.equal(shareRes.statusCode, 200);
    assert.equal(shareRes.json().item.visibility, 'shared');
    assert.equal(shareRes.json().item.shares.length, 2);

    // B now sees item in shared_with_me and can download file; C still gets 403
    const sharedForB = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items?scope=shared_with_me`,
      headers: { cookie: memberB.cookie },
    });
    assert.equal(sharedForB.statusCode, 200);
    assert.equal(sharedForB.json().items.length, 1);
    assert.equal(sharedForB.json().items[0].id, itemA.id);
    assert.equal(sharedForB.json().items[0].canManage, false);

    const dlBAllowed = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}/files/${fileId}/download`,
      headers: { cookie: memberB.cookie },
    });
    assert.equal(dlBAllowed.statusCode, 200);
    assert.equal(dlBAllowed.body, fileBytes.toString('utf8'));

    const getCBlocked = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}`,
      headers: { cookie: memberC.cookie },
    });
    assert.equal(getCBlocked.statusCode, 403);

    // 4. Revert to private clears shares and immediately restores 403 for B
    const revertRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}/sharing`,
      headers: { cookie: memberA.cookie },
      payload: { visibility: 'private' },
    });
    assert.equal(revertRes.statusCode, 200);
    assert.equal(revertRes.json().item.visibility, 'private');
    assert.equal(revertRes.json().item.shares.length, 0);

    const getBAgain = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}`,
      headers: { cookie: memberB.cookie },
    });
    assert.equal(getBAgain.statusCode, 403);

    // 5. Switch to enterprise visibility -> C can see it in enterprise tab
    const entPubRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}/sharing`,
      headers: { cookie: memberA.cookie },
      payload: { visibility: 'enterprise' },
    });
    assert.equal(entPubRes.statusCode, 200);

    const entListC = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items?scope=enterprise`,
      headers: { cookie: memberC.cookie },
    });
    assert.equal(entListC.statusCode, 200);
    assert.equal(entListC.json().items.some((i: { id: string }) => i.id === itemA.id), true);

    // 6. AI role deliverable archive (idempotent upsert, defaults to private)
    const projRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie: owner.cookie },
    });
    const projectCode = projRes.json().projects[0].code as string;
    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: memberA.cookie },
      payload: {
        projectCode,
        slug: `ws-camp-${suffix}`,
        title: 'Airumo AI 归档验证',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        targetAudience: '产品经理',
        brief: '验证 AI 角色工作空间自动归档与默认私有隔离。',
        budgetUnits: 1,
        citedEvidenceIds: [],
      },
    });
    assert.equal(campRes.statusCode, 201);
    const campId = campRes.json().campaign.id as string;

    await saveAiDeliverableToWorkspace(dbHandle.db, {
      enterpriseId: entId,
      sourceCampaignId: campId,
      ownerRoleKey: 'role_a07',
      itemType: 'positioning_brief',
      title: '首版定位简报',
      summary: '初版',
      content: '初版定位正文',
      createdByUserId: memberA.userId,
    });
    await saveAiDeliverableToWorkspace(dbHandle.db, {
      enterpriseId: entId,
      sourceCampaignId: campId,
      ownerRoleKey: 'role_a07',
      itemType: 'positioning_brief',
      title: '修订定位简报',
      summary: '复跑幂等覆盖',
      content: '修订后的定位正文',
      createdByUserId: memberA.userId,
    });

    const aiSpaceA = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items?scope=space&ownerType=ai_role&ownerId=role_a07`,
      headers: { cookie: memberA.cookie },
    });
    assert.equal(aiSpaceA.statusCode, 200);
    assert.equal(aiSpaceA.json().items.length, 1);
    assert.equal(aiSpaceA.json().items[0].title, '修订定位简报');
    assert.equal(aiSpaceA.json().items[0].visibility, 'private');

    // Member B must NOT see A's private AI deliverable
    const aiSpaceB = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items?scope=space&ownerType=ai_role&ownerId=role_a07`,
      headers: { cookie: memberB.cookie },
    });
    assert.equal(aiSpaceB.statusCode, 200);
    assert.equal(aiSpaceB.json().items.length, 0);

    // 7. Delete item cleans up S3 attachment and DB row
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}`,
      headers: { cookie: memberA.cookie },
    });
    assert.equal(delRes.statusCode, 200);
    const afterDel = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/workspaces/items/${itemA.id}`,
      headers: { cookie: memberA.cookie },
    });
    assert.equal(afterDel.statusCode, 404);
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
    storage.destroy();
    await dbHandle.close();
  }
});
