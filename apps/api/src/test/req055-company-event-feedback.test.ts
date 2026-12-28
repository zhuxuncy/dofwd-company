import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  createDb,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { ChatEventBus } from '../services/chat-events.js';
import { CompanyEventEmitter } from '../services/company-event-emitter.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-055 company feedback events: persistence, dedupe, targetUserId privacy isolation, cross-tenant 403, and SSE fanout', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Idempotent second run
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}:test-req055-${randomUUID().slice(0, 6)}`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });
  const chatEvents = new ChatEventBus(redis);
  const emitter = new CompanyEventEmitter({ db: dbHandle.db, chatEvents });

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    runtimeMeta: { apiPort: config.apiPort, gatewayPort: config.gatewayPort, s3Bucket: config.s3Bucket },
    registrationMode: 'open',
  });

  const tag = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `ev-a-${tag}@example.com`, password: 'StrongPassword123!', displayName: 'EvOwnerA' },
    });
    assert.equal(regA.statusCode, 201);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    const userAId = (regA.json() as { user: { id: string } }).user.id;
    createdUserIds.push(userAId);

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `ev-b-${tag}@example.com`, password: 'StrongPassword123!', displayName: 'EvMemberB' },
    });
    assert.equal(regB.statusCode, 201);
    const cookieB = cookieHeader(regB, 'dc_user_sid');
    const userBId = (regB.json() as { user: { id: string } }).user.id;
    createdUserIds.push(userBId);

    const regC = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `ev-c-${tag}@example.com`, password: 'StrongPassword123!', displayName: 'EvOutsiderC' },
    });
    assert.equal(regC.statusCode, 201);
    const cookieC = cookieHeader(regC, 'dc_user_sid');
    createdUserIds.push((regC.json() as { user: { id: string } }).user.id);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `事件测试公司 ${tag}`, slug: `ev-ent-${tag}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = (entRes.json() as { enterprise: { id: string } }).enterprise.id;
    createdEntIds.push(entId);

    // Invite user B into enterprise
    const inviteRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/invitations`,
      headers: { cookie: cookieA },
      payload: { email: `ev-b-${tag}@example.com`, role: 'member' },
    });
    if (inviteRes.statusCode === 201) {
      const token = (inviteRes.json() as { invitation?: { token?: string }; token?: string }).invitation?.token
        ?? (inviteRes.json() as { token?: string }).token;
      if (token) {
        await app.inject({
          method: 'POST',
          url: `/api/invitations/${token}/accept`,
          headers: { cookie: cookieB },
        });
      }
    }

    // 1) Subscribe to Redis Pub/Sub channel to confirm live company.event fanout
    const received: Array<{ type: string; eventCode?: string }> = [];
    const unsubscribe = await chatEvents.subscribe(entId, (ev) => {
      const inner = (ev.payload as { event?: { eventCode?: string } }).event;
      received.push({ type: ev.type, eventCode: inner?.eventCode });
    });

    // 2) Channel metric swing >= 20% escalates to important + celebrate
    const swing = await emitter.emitChannelSync({
      enterpriseId: entId,
      platform: 'xiaohongshu',
      accountLabel: '主号',
      ok: true,
      importedSnapshots: 2,
      importedContents: 5,
      metricName: '曝光量',
      previousValue: 1000,
      currentValue: 1450,
    });
    assert.ok(swing);
    assert.equal(swing.severity, 'important');
    assert.equal(swing.mood, 'celebrate');

    // 3) Evidence revoked is critical + alert
    const revoked = await emitter.emitProductOrEvidenceChange({
      enterpriseId: entId,
      action: 'evidence_revoked',
      title: '高危：证据已撤回 · E-01',
      summary: '级联挂起 1 个活动',
      affectedCount: 1,
    });
    assert.ok(revoked);
    assert.equal(revoked.severity, 'critical');
    assert.equal(revoked.mood, 'alert');

    // 4) Directed task event ONLY visible to user A, NOT user B
    const privateTaskEv = await emitter.emitInboxOrApprovalEvent({
      enterpriseId: entId,
      targetUserId: userAId,
      eventCode: 'task.assigned',
      title: '仅 A 可见的私密待办',
      summary: '内部核对',
    });
    assert.ok(privateTaskEv);
    assert.equal(privateTaskEv.targetUserId, userAId);

    // 5) Dedupe key prevents duplicate budget alerts in same window
    const dedupe1 = await emitter.emit({
      enterpriseId: entId,
      category: 'budget_alert',
      eventCode: 'budget.warn',
      severity: 'important',
      mood: 'alert',
      title: '月预算临近上限',
      summary: '85%',
      dedupeKey: `budget:2026-12:CNY:warn-${tag}`,
    });
    const dedupe2 = await emitter.emit({
      enterpriseId: entId,
      category: 'budget_alert',
      eventCode: 'budget.warn',
      severity: 'important',
      mood: 'alert',
      title: '月预算临近上限',
      summary: '85%',
      dedupeKey: `budget:2026-12:CNY:warn-${tag}`,
    });
    assert.ok(dedupe1);
    assert.equal(dedupe2, null);

    // Give pub/sub a brief tick
    await new Promise((r) => setTimeout(r, 120));
    unsubscribe();
    assert.ok(received.some((e) => e.type === 'company.event' && e.eventCode === 'channel.metric_swing'));
    assert.ok(received.some((e) => e.type === 'company.event' && e.eventCode === 'product.evidence_revoked'));

    // 6) User A sees all 4 events including private task event
    const listA = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/pet/events`,
      headers: { cookie: cookieA },
    });
    assert.equal(listA.statusCode, 200);
    const eventsA = (listA.json() as { events: Array<{ eventCode: string; targetUserId: string | null }> }).events;
    assert.ok(eventsA.some((e) => e.eventCode === 'task.assigned' && e.targetUserId === userAId));
    assert.ok(eventsA.some((e) => e.eventCode === 'product.evidence_revoked'));

    // 7) Category filter works
    const filteredA = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/pet/events?category=budget_alert`,
      headers: { cookie: cookieA },
    });
    assert.equal(filteredA.statusCode, 200);
    const budgetEvents = (filteredA.json() as { events: Array<{ category: string }> }).events;
    assert.equal(budgetEvents.length, 1);
    assert.equal(budgetEvents[0]!.category, 'budget_alert');

    // 8) Cross-tenant outsider C strictly blocked (403)
    const listC = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/pet/events`,
      headers: { cookie: cookieC },
    });
    assert.equal(listC.statusCode, 403);

    // 9) Bootstrap returns recent events as well
    const bootA = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/pet/bootstrap`,
      headers: { cookie: cookieA },
    });
    assert.equal(bootA.statusCode, 200);
    const bootEvents = (bootA.json() as { events?: unknown[] }).events;
    assert.ok(Array.isArray(bootEvents) && bootEvents.length >= 4);

    // 10) If user B accepted invite, verify user B never sees user A's directed event
    const listB = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/pet/events`,
      headers: { cookie: cookieB },
    });
    if (listB.statusCode === 200) {
      const eventsB = (listB.json() as { events: Array<{ targetUserId: string | null }> }).events;
      assert.ok(eventsB.every((e) => e.targetUserId === null || e.targetUserId === userBId));
    }
  } finally {
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await chatEvents.close();
    await app.close();
    await redis.close();
    storage.destroy();
    await dbHandle.pool.end();
  }
});
