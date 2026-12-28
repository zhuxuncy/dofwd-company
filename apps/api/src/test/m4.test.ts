import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  campaigns,
  createDb,
  deriveGatewayInternalToken,
  enterprises,
  loadRuntimeConfig,
  modelRequests,
  runMigrations,
  users,
  workflowTasks,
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

async function waitForWorkerReady(child: ChildProcess, timeoutMs = 10_000): Promise<void> {
  await new Promise<void>((resolveReady, rejectReady) => {
    const timer = setTimeout(() => {
      rejectReady(new Error('timeout waiting for worker ready log'));
    }, timeoutMs);
    let output = '';
    child.stdout?.on('data', (chunk) => {
      output += String(chunk);
      if (output.includes('Worker 已就绪')) {
        clearTimeout(timer);
        resolveReady();
      }
    });
    child.stderr?.on('data', (chunk) => {
      output += String(chunk);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      rejectReady(new Error(`worker exited early code=${code} signal=${signal} log=${output}`));
    });
  });
}

test('M4 regression matrix: cross-enterprise 403 isolation, concurrent revision/budget races, and emergency stop universal gate', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-m4-matrix`,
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
  const gatewayServer = buildGatewayServer({
    db: dbHandle.db,
    masterKeyHex: config.gatewayMasterKey,
    internalToken,
  });
  await new Promise<void>((r) => gatewayServer.listen(0, '127.0.0.1', r));
  const gatewayPort = (gatewayServer.address() as AddressInfo).port;
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;

  const suffix = randomUUID().slice(0, 8);
  const emailA = `m4-a-${suffix}@test.local`;
  const emailB = `m4-b-${suffix}@test.local`;
  const createdEnterpriseIds: string[] = [];

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl,
  });

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: emailA, displayName: '甲企业负责人', password: 'UserPass123!' },
    });
    const cookieA = cookieHeader(regA, 'dc_user_sid');

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: emailB, displayName: '乙企业访客', password: 'UserPass123!' },
    });
    const cookieB = cookieHeader(regB, 'dc_user_sid');

    const entARes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: 'Airumo 沙盒回归企业', slug: `m4-ent-a-${suffix}`, template: 'airumo-sandbox' },
    });
    assert.equal(entARes.statusCode, 201, entARes.body);
    const entAId = entARes.json().enterprise.id as string;
    createdEnterpriseIds.push(entAId);

    const rejectBlank = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieB },
      payload: { name: '禁用空白公司', slug: `m4-blank-${suffix}`, template: 'blank' },
    });
    assert.equal(rejectBlank.statusCode, 400);

    const entBRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieB },
      payload: { name: '乙隔离公司', slug: `m4-ent-b-${suffix}`, template: 'robot-marketing' },
    });
    createdEnterpriseIds.push(entBRes.json().enterprise.id as string);

    // 1. Cross-enterprise 403 matrix across 14 endpoints
    const readPaths = [
      'control',
      'evidence',
      'budget',
      'models/providers',
      'models/requests',
      'campaigns',
      'tasks',
      'ledger',
      'portfolio/reviews',
      'research',
      'handovers',
      'tickets',
      'memories',
      'plugins',
    ];
    for (const seg of readPaths) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/enterprises/${entAId}/${seg}`,
        headers: { cookie: cookieB },
      });
      assert.equal(res.statusCode, 403, `expected 403 for /${seg}, got ${res.statusCode}`);
    }

    // 2. Concurrent optimistic revision lock race on control plane
    const snap = (
      await app.inject({ method: 'GET', url: `/api/enterprises/${entAId}/control`, headers: { cookie: cookieA } })
    ).json();
    const draftIds = (snap.bindings as Array<{ id: string; status: string }>)
      .filter((b) => b.status === 'draft')
      .map((b) => b.id);
    assert.ok(draftIds.length >= 3);

    const [commitRace1, commitRace2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/enterprises/${entAId}/control/commit`,
        headers: { cookie: cookieA },
        payload: { expectedRevision: snap.revision, bindingIds: [draftIds[0]] },
      }),
      app.inject({
        method: 'POST',
        url: `/api/enterprises/${entAId}/control/commit`,
        headers: { cookie: cookieA },
        payload: { expectedRevision: snap.revision, bindingIds: [draftIds[1]] },
      }),
    ]);
    const raceStatuses = [commitRace1.statusCode, commitRace2.statusCode].sort();
    assert.deepEqual(raceStatuses, [200, 409]);

    // 3. Concurrent budget cap race: 5 concurrent x 2 units against airumo-sandbox cap=2 (pilot.json) => exactly 1 succeed, 4 get 409
    const budgetRace = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        app.inject({
          method: 'POST',
          url: `/api/enterprises/${entAId}/budget/reservations`,
          headers: { cookie: cookieA },
          payload: { projectCode: 'launch', taskKey: `m4-race-${suffix}-${n}`, units: 2 },
        }),
      ),
    );
    const okCount = budgetRace.filter((r) => r.statusCode === 201).length;
    const conflictCount = budgetRace.filter((r) => r.statusCode === 409).length;
    assert.equal(okCount, 1, `expected 1 budget win, got ${okCount}`);
    assert.equal(conflictCount, 4, `expected 4 budget conflicts, got ${conflictCount}`);

    const budgetBody = (
      await app.inject({ method: 'GET', url: `/api/enterprises/${entAId}/budget`, headers: { cookie: cookieA } })
    ).json();
    const launchBudget = (budgetBody.projects as Array<{ projectCode: string; reservedUnits: number; remainingUnits: number }>)
      .find((p) => p.projectCode === 'launch')!;
    assert.equal(launchBudget.reservedUnits, 2);
    assert.equal(launchBudget.remainingUnits, 0);

    // 4. Commit remaining drafts & test global emergency stop universal 423 gate
    const snap2 = (
      await app.inject({ method: 'GET', url: `/api/enterprises/${entAId}/control`, headers: { cookie: cookieA } })
    ).json();
    const remainingDrafts = (snap2.bindings as Array<{ id: string; status: string }>)
      .filter((b) => b.status === 'draft')
      .map((b) => b.id);
    if (remainingDrafts.length > 0) {
      const cRest = await app.inject({
        method: 'POST',
        url: `/api/enterprises/${entAId}/control/commit`,
        headers: { cookie: cookieA },
        payload: { expectedRevision: snap2.revision, bindingIds: remainingDrafts },
      });
      assert.equal(cRest.statusCode, 200, cRest.body);
    }

    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/providers`,
      headers: { cookie: cookieA },
      payload: { providerKind: 'synthetic_mock', name: 'M4 模拟', defaultModel: 'mock-m4', enabled: true, isDefault: true },
    });
    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode: 'growth',
        slug: `stop-camp-${suffix}`,
        title: '停派拦截演练活动',
        channel: 'blog',
        adapterMode: 'simulated',
        targetAudience: '运维负责人',
        brief: '验证全局紧急停派全链路拦截。',
        citedEvidenceIds: [],
        budgetUnits: 1,
      },
    });
    const campId = campRes.json().campaign.id as string;

    const stopRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/control/emergency`,
      headers: { cookie: cookieA },
      payload: { projectScope: '*', mode: 'stop', reason: 'M4 全局紧急停派演练' },
    });
    assert.equal(stopRes.statusCode, 200, stopRes.body);
    const stopId = stopRes.json().stop.id as string;
    const stopRev = stopRes.json().revision as number;

    const blockedReview = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/campaigns/${campId}/reviews`,
      headers: { cookie: cookieA },
      payload: { decision: 'approved', rationale: '停派期间不应允许审查' },
    });
    assert.equal(blockedReview.statusCode, 423);

    const blockedPortfolio = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/portfolio/reviews`,
      headers: { cookie: cookieA },
      payload: { triggerCondition: '停派期间复盘' },
    });
    assert.equal(blockedPortfolio.statusCode, 423);

    const blockedResearch = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/research`,
      headers: { cookie: cookieA },
      payload: {
        topic: '停派期间研究',
        summary: '不应通过',
        sources: [{ url: 'https://example.com/a', title: 'A' }],
        counterEvidence: '反证信息完整',
        uncertaintyNote: '不确定性完整',
      },
    });
    assert.equal(blockedResearch.statusCode, 423);

    const blockedHandover = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/handovers`,
      headers: { cookie: cookieA },
      payload: { projectCode: 'growth', customerName: '客户X', stage: 'lead_intent', evidenceSummary: '停派拦截' },
    });
    assert.equal(blockedHandover.statusCode, 423);

    const blockedTicket = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/tickets`,
      headers: { cookie: cookieA },
      payload: { projectCode: 'growth', kind: 'defect', customerLabel: '客户X', sanitizedCase: '停派拦截测试' },
    });
    assert.equal(blockedTicket.statusCode, 423);

    // Lift stop => operations resume cleanly
    const liftRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/control/stops/${stopId}/lift`,
      headers: { cookie: cookieA },
      payload: { expectedRevision: stopRev, reason: '演练结束恢复' },
    });
    assert.equal(liftRes.statusCode, 200, liftRes.body);

    const resumedPortfolio = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/portfolio/reviews`,
      headers: { cookie: cookieA },
      payload: { triggerCondition: '解除停派后恢复复盘' },
    });
    assert.equal(resumedPortfolio.statusCode, 201, resumedPortfolio.body);
  } finally {
    await app.close();
    await new Promise<void>((r) => gatewayServer.close(() => r()));
    if (createdEnterpriseIds.length > 0) {
      await dbHandle.db.delete(modelRequests).where(inArray(modelRequests.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEnterpriseIds));
    }
    await dbHandle.db.delete(users).where(inArray(users.email, [emailA, emailB]));
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});

test('M4 worker SIGKILL crash and lease-takeover recovery drill', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const suffix = randomUUID().slice(0, 8);
  const testPrefix = `dof-m4-worker-${suffix}`;
  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: testPrefix,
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
  const gatewayServer = buildGatewayServer({
    db: dbHandle.db,
    masterKeyHex: config.gatewayMasterKey,
    internalToken,
  });
  await new Promise<void>((r) => gatewayServer.listen(0, '127.0.0.1', r));
  const gatewayPort = (gatewayServer.address() as AddressInfo).port;
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;

  const email = `m4-worker-${suffix}@test.local`;
  let entId = '';
  let worker1: ChildProcess | null = null;
  let worker2: ChildProcess | null = null;

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl,
  });

  try {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, displayName: '崩溃演练管理员', password: 'UserPass123!' },
    });
    const cookie = cookieHeader(reg, 'dc_user_sid');
    const userId = reg.json().user.id as string;

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: 'Worker 崩溃恢复演练', slug: `m4-worker-${suffix}`, template: 'robot-marketing' },
    });
    entId = entRes.json().enterprise.id as string;

    const snap = (await app.inject({ method: 'GET', url: `/api/enterprises/${entId}/control`, headers: { cookie } })).json();
    const draftIds = (snap.bindings as Array<{ id: string; status: string }>).filter((b) => b.status === 'draft').map((b) => b.id);
    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/commit`,
      headers: { cookie },
      payload: { expectedRevision: snap.revision, bindingIds: draftIds },
    });
    const marketerActor = (snap.actors as Array<{ id: string; subjectCode: string }>).find((a) => a.subjectCode === 'ai-marketer')!;

    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/providers`,
      headers: { cookie },
      payload: { providerKind: 'synthetic_mock', name: 'M4 恢复模拟', defaultModel: 'mock-recover', enabled: true, isDefault: true },
    });

    const evRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/evidence`,
      headers: { cookie },
      payload: { code: 'EV-REC-01', title: '演练证据', claimText: '用于验证异步撤证兜底。', sourceType: 'claim', projectCode: null },
    });
    const evId = evRes.json().item.id as string;

    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie },
      payload: {
        projectCode: 'embodied-launch',
        slug: `recover-${suffix}`,
        title: '断点恢复演练活动',
        channel: 'wechat',
        adapterMode: 'simulated',
        targetAudience: '制造团队',
        brief: '验证 Worker SIGKILL 后复用已保存的 Step 1 产出。',
        citedEvidenceIds: [evId],
        budgetUnits: 1,
      },
    });
    const campId = campRes.json().campaign.id as string;

    // Seed an expired leased task with step 1 (`position`) already persisted
    const [seededTask] = await dbHandle.db
      .insert(workflowTasks)
      .values({
        enterpriseId: entId,
        campaignId: campId,
        projectCode: 'embodied-launch',
        taskType: 'marketing_pipeline',
        dedupKey: `sigkill-drill-${suffix}`,
        status: 'leased',
        generation: 1,
        attemptCount: 1,
        maxAttempts: 3,
        leaseOwner: 'crashed-worker',
        leaseExpiresAt: new Date(Date.now() - 5_000),
        stepStateJson: {
          position: {
            actorId: marketerActor.id,
            actorName: '产品营销助手',
            text: '已持久化的步骤一产出',
            requestId: 'pre-saved-step1',
          },
        },
        createdByUserId: userId,
      })
      .returning();
    assert.ok(seededTask);

    const workerEntry = resolve(config.repoRoot, 'apps/worker/dist/main.js');
    const workerEnv = {
      ...process.env,
      DOFWD_COMPANY_GATEWAY_PORT: String(gatewayPort),
      DOFWD_COMPANY_REDIS_PREFIX: testPrefix,
    };

    // Start worker 1 and kill it hard with SIGKILL
    worker1 = spawn(process.execPath, [workerEntry], { env: workerEnv, stdio: 'pipe' });
    await waitForWorkerReady(worker1);
    const killExit = new Promise<NodeJS.Signals | null>((resolveExit) => {
      worker1!.once('exit', (_code, signal) => resolveExit(signal));
    });
    worker1.kill('SIGKILL');
    assert.equal(await killExit, 'SIGKILL');
    worker1 = null;

    // Start replacement worker 2 and dispatch task for recovery
    worker2 = spawn(process.execPath, [workerEntry], { env: workerEnv, stdio: 'pipe' });
    await waitForWorkerReady(worker2);
    await redis.enqueueMarketingTask({ enterpriseId: entId, taskId: seededTask.id });

    // Poll DB until worker 2 recovers the expired lease and completes remaining steps
    let recovered: typeof workflowTasks.$inferSelect | undefined;
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      const [row] = await dbHandle.db.select().from(workflowTasks).where(eq(workflowTasks.id, seededTask.id));
      if (row && row.status === 'succeeded') {
        recovered = row;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    assert.ok(recovered, 'expected worker 2 to recover expired task to succeeded');
    assert.equal(recovered.generation, 2);
    assert.equal(recovered.attemptCount, 2);
    assert.equal((recovered.stepStateJson.position as { requestId: string }).requestId, 'pre-saved-step1');

    // Only step 2 (copy) and step 3 (growth) should have hit model-gateway!
    const reqs = await dbHandle.db
      .select()
      .from(modelRequests)
      .where(eq(modelRequests.enterpriseId, entId));
    assert.equal(reqs.length, 2, `expected 2 model calls (copy+growth), got ${reqs.length}`);

    const [updatedCamp] = await dbHandle.db.select().from(campaigns).where(eq(campaigns.id, campId));
    assert.equal(updatedCamp?.status, 'in_review');
    assert.ok(updatedCamp?.copyHeadline && updatedCamp.growthNotes);

    // Async evidence revocation safety-net via Redis pub/sub handled by worker 2
    await redis.publishEvidenceRevoked({
      enterpriseId: entId,
      evidenceItemId: evId,
      code: 'EV-REC-01',
      affectedProjectCodes: ['embodied-launch'],
    });
    let suspended = false;
    const revDeadline = Date.now() + 8_000;
    while (Date.now() < revDeadline) {
      const [row] = await dbHandle.db.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, campId));
      if (row?.status === 'suspended_evidence_revoked') {
        suspended = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(suspended, true, 'expected worker 2 to asynchronously suspend campaign on evidence:revoked');
  } finally {
    worker1?.kill('SIGKILL');
    worker2?.kill('SIGTERM');
    await app.close();
    await new Promise<void>((r) => gatewayServer.close(() => r()));
    if (entId) {
      await dbHandle.db.delete(modelRequests).where(inArray(modelRequests.enterpriseId, [entId]));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, [entId]));
    }
    await dbHandle.db.delete(users).where(inArray(users.email, [email]));
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
