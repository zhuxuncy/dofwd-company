import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  auditLogs,
  campaigns,
  createDb,
  enterpriseInvitations,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { eq, inArray } from 'drizzle-orm';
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

test('REQ-019 integration: direct & share-link invitations (hash-only, single-use, revoke), fine-grained 403 permissions, anti-escalation, owner transfer & smart dual review', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-m11-test`,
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
  const createdUserIds: string[] = [];
  let entId = '';

  try {
    // Register owner + operator + reviewer + finance + stranger
    const register = async (label: string) => {
      const email = `m11-${label}-${suffix}@test.local`;
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email, displayName: label, password: 'UserPass123!' },
      });
      assert.equal(res.statusCode, 201, res.body);
      const id = res.json().user.id as string;
      createdUserIds.push(id);
      return { id, email, cookie: cookieHeader(res, 'dc_user_sid') };
    };

    const owner = await register('Owner');
    const operator = await register('Operator');
    const reviewer = await register('Reviewer');
    const finance = await register('Finance');
    const stranger = await register('Stranger');

    // Create enterprise
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: owner.cookie },
      payload: {
        name: '协作权限测试公司',
        slug: `m11-ent-${suffix}`,
        template: 'robot-marketing',
        autoActivateTeam: true,
      },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    entId = entRes.json().enterprise.id as string;

    const snap = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie: owner.cookie },
    });
    const projectCode = snap.json().projects[0].code as string;
    const reviewerActor = snap.json().actors.find(
      (a: { kind: string; roles: string[] }) => a.kind === 'human' && a.roles.includes('A09'),
    );

    // 1. Direct email invite -> Operator accepts
    const directInv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/invitations`,
      headers: { cookie: owner.cookie },
      payload: {
        kind: 'direct_email',
        targetEmail: operator.email,
        presetLabel: '运营成员',
        permissions: ['product:edit', 'campaign:create', 'analytics:view'],
      },
    });
    assert.equal(directInv.statusCode, 201, directInv.body);
    const directInvId = directInv.json().invitation.id as string;

    // Stranger inbox must NOT see operator's invite
    const strangerInbox = await app.inject({
      method: 'GET',
      url: '/api/personal/invitations',
      headers: { cookie: stranger.cookie },
    });
    assert.equal(strangerInbox.json().invitations.length, 0);

    // Operator inbox sees and accepts
    const opInbox = await app.inject({
      method: 'GET',
      url: '/api/personal/invitations',
      headers: { cookie: operator.cookie },
    });
    assert.equal(opInbox.json().invitations.length, 1);
    const opAccept = await app.inject({
      method: 'POST',
      url: `/api/personal/invitations/${directInvId}/accept`,
      headers: { cookie: operator.cookie },
      payload: {},
    });
    assert.equal(opAccept.statusCode, 200, opAccept.body);

    // 2. Single-use share link -> hash-only check, public preview, Reviewer joins, 2nd join rejected 409
    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/invitations`,
      headers: { cookie: owner.cookie },
      payload: {
        kind: 'share_link',
        presetLabel: '审稿把关',
        permissions: ['campaign:review', 'analytics:view'],
        expiresInDays: 7,
        maxUses: 1,
      },
    });
    assert.equal(linkRes.statusCode, 201, linkRes.body);
    const rawToken = (linkRes.json().invitePath as string).replace('/invite/', '');
    const linkId = linkRes.json().invitation.id as string;

    const [storedLink] = await dbHandle.db
      .select()
      .from(enterpriseInvitations)
      .where(eq(enterpriseInvitations.id, linkId));
    assert.ok(storedLink?.tokenHash && storedLink.tokenHash !== rawToken, 'token must be hashed at rest');

    const preview = await app.inject({
      method: 'GET',
      url: `/api/public/invitations/${rawToken}`,
    });
    assert.equal(preview.statusCode, 200);
    assert.equal(preview.json().available, true);
    assert.ok(!preview.body.includes(owner.email), 'public preview must not leak owner email');

    const revJoin = await app.inject({
      method: 'POST',
      url: `/api/invitations/${rawToken}/accept`,
      headers: { cookie: reviewer.cookie },
      payload: {},
    });
    assert.equal(revJoin.statusCode, 200, revJoin.body);

    const exhaustedJoin = await app.inject({
      method: 'POST',
      url: `/api/invitations/${rawToken}/accept`,
      headers: { cookie: finance.cookie },
      payload: {},
    });
    assert.equal(exhaustedJoin.statusCode, 409, 'single-use link must reject second user');

    // Revoked link must reject join with 409
    const revokeLinkRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/invitations`,
      headers: { cookie: owner.cookie },
      payload: {
        kind: 'share_link',
        permissions: ['analytics:view'],
        maxUses: 5,
      },
    });
    const revToken = (revokeLinkRes.json().invitePath as string).replace('/invite/', '');
    const revLinkId = revokeLinkRes.json().invitation.id as string;
    await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/invitations/${revLinkId}`,
      headers: { cookie: owner.cookie },
    });
    const joinRevoked = await app.inject({
      method: 'POST',
      url: `/api/invitations/${revToken}/accept`,
      headers: { cookie: finance.cookie },
      payload: {},
    });
    assert.equal(joinRevoked.statusCode, 409);

    // 3. Join finance readonly via direct invite -> verify 403 permission boundaries
    const finInv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/invitations`,
      headers: { cookie: owner.cookie },
      payload: {
        kind: 'direct_email',
        targetEmail: finance.email,
        presetLabel: '财务只读',
        permissions: ['analytics:view'],
      },
    });
    await app.inject({
      method: 'POST',
      url: `/api/personal/invitations/${finInv.json().invitation.id}/accept`,
      headers: { cookie: finance.cookie },
      payload: {},
    });

    // Finance can read usage summary, cannot create campaign, edit budget, or invite others
    assert.equal(
      (await app.inject({ method: 'GET', url: `/api/enterprises/${entId}/usage/summary`, headers: { cookie: finance.cookie } })).statusCode,
      200,
    );
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: `/api/enterprises/${entId}/campaigns`,
          headers: { cookie: finance.cookie },
          payload: { projectCode, slug: `fin-no-${suffix}`, title: '无权', channel: 'social', adapterMode: 'manual_export', targetAudience: 'a', brief: 'blocked' },
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/enterprises/${entId}/usage/budget`,
          headers: { cookie: finance.cookie },
          payload: { enterpriseApplyScope: 'all', monthlyCnyCapMicro: 1000 },
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: `/api/enterprises/${entId}/invitations`,
          headers: { cookie: finance.cookie },
          payload: { kind: 'share_link', permissions: ['analytics:view'] },
        })
      ).statusCode,
      403,
    );

    // 4. Anti-escalation: give operator `members:manage` only (no `budget:manage`), verify cannot grant `budget:manage`
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/members/${operator.id}/permissions`,
      headers: { cookie: owner.cookie },
      payload: { permissions: ['product:edit', 'campaign:create', 'analytics:view', 'members:manage'] },
    });
    const escalate = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/members/${finance.id}/permissions`,
      headers: { cookie: operator.cookie },
      payload: { permissions: ['analytics:view', 'budget:manage'] },
    });
    assert.equal(escalate.statusCode, 403, 'non-owner must not grant unowned permission');

    // Cannot remove or demote owner
    const removeOwner = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/members/${owner.id}`,
      headers: { cookie: operator.cookie },
    });
    assert.equal(removeOwner.statusCode, 403);

    // 5. Smart dual-review: owner creates campaign, enables dual review -> self-approval blocked 409, Reviewer approves OK!
    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: owner.cookie },
      payload: {
        projectCode,
        slug: `dual-rev-${suffix}`,
        title: '双人复核测试稿',
        channel: 'social',
        adapterMode: 'manual_export',
        targetAudience: '创业者',
        brief: '验证双人复核防自审逻辑',
        citedEvidenceIds: [],
      },
    });
    assert.equal(campRes.statusCode, 201, campRes.body);
    const campId = campRes.json().campaign.id as string;

    // Move campaign to in_review with valid copy directly for focused dual-review test
    await dbHandle.db
      .update(campaigns)
      .set({ status: 'in_review', copyHeadline: '标题', copyBody: '这是一段足够长的测试文案用于验证双人复核机制。' })
      .where(eq(campaigns.id, campId));

    const enableDual = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/settings/dual-review`,
      headers: { cookie: owner.cookie },
      payload: { enabled: true },
    });
    assert.equal(enableDual.statusCode, 200);

    const selfApprove = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/reviews`,
      headers: { cookie: owner.cookie },
      payload: {
        reviewerActorId: reviewerActor.id,
        decision: 'approved',
        rationale: '试图自己审批',
      },
    });
    assert.equal(selfApprove.statusCode, 409, selfApprove.body);
    assert.equal(selfApprove.json().error.code, 'RECUSAL_CONFLICT');

    const otherApprove = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/reviews`,
      headers: { cookie: reviewer.cookie },
      payload: {
        reviewerActorId: reviewerActor.id,
        decision: 'approved',
        rationale: '独立审稿员核对通过',
      },
    });
    assert.equal(otherApprove.statusCode, 201, otherApprove.body);

    // 6. Owner transfer succeeds
    const transfer = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/members/transfer-owner`,
      headers: { cookie: owner.cookie },
      payload: { targetUserId: operator.id },
    });
    assert.equal(transfer.statusCode, 200, transfer.body);

    const membersAfter = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/members`,
      headers: { cookie: operator.cookie },
    });
    const newOwner = membersAfter.json().members.find((m: { userId: string }) => m.userId === operator.id);
    assert.equal(newOwner.role, 'owner');
  } finally {
    if (entId) {
      await dbHandle.db.delete(auditLogs).where(eq(auditLogs.enterpriseId, entId));
      await dbHandle.db.delete(enterprises).where(eq(enterprises.id, entId));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app.close();
    await redis.close();
    await dbHandle.close();
  }
});
