import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  createDb,
  enterprises,
  evidenceFiles,
  experienceMemories,
  loadRuntimeConfig,
  roleBindings,
  runMigrations,
  users,
} from '@dofwd-company/db';
import {
  computeV5StateDigest,
  formatReconciliationMarkdown,
  readAndVerifyV5Store,
  runV5Takeover,
  verifyEffectiveDutyAuthority,
} from '@dofwd-company/governance';
import { and, eq, inArray } from 'drizzle-orm';
import { StorageService } from '../services/s3.js';

function buildSyntheticV5Store(dir: string, trialDir: string, enterpriseName: string) {
  const instance = `inst-${randomUUID().slice(0, 8)}`;
  const epoch = 3;
  const rev = 7;
  const nowIso = new Date().toISOString();
  const futureIso = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const pastIso = new Date(Date.now() - 86_400_000).toISOString();

  const state: Record<string, unknown> = {
    goals: {
      projects: [
        {
          code: 'launch',
          name: '首发验证',
          objective: '自主完成首件保存',
          budgetLimit: 2,
          targetCount: 5,
          channels: ['search'],
        },
        {
          code: 'trial',
          name: '试用验证',
          objective: '追踪自主与协助保存',
          budgetLimit: 2,
          targetCount: 5,
          channels: ['landing'],
        },
      ],
    },
    quota: {
      companyLimit: 6,
      reservations: [
        { taskKey: 'v5-res-1', projectCode: 'launch', units: 1, status: 'settled' },
        { taskKey: 'v5-res-2', projectCode: 'trial', units: 1, status: 'reserved' },
      ],
    },
    control: {
      actors: [
        {
          subjectCode: 'editor',
          displayName: '编辑甲',
          kind: 'human',
          principalKey: 'human:editor',
          roles: ['A04'],
          capabilities: ['copy'],
          rights: ['draft_campaign'],
        },
        {
          subjectCode: 'accountant',
          displayName: '会计乙',
          kind: 'human',
          principalKey: 'human:accountant',
          roles: ['A03'],
          capabilities: ['ledger'],
          rights: ['post_ledger'],
        },
        {
          subjectCode: 'reviewer',
          displayName: '独审丙',
          kind: 'human',
          principalKey: 'human:reviewer',
          roles: ['A09'],
          capabilities: ['review'],
          rights: ['review_campaign'],
        },
      ],
      bindings: [
        {
          oldId: 'b-valid-copy',
          subjectCode: 'editor',
          roleCode: 'A04',
          dutyKey: 'copy',
          relation: 'lead',
          projectScope: 'launch',
          effectiveFromIso: pastIso,
          effectiveUntilIso: futureIso,
          hasTrustedExpiryProof: true,
        },
        {
          oldId: 'b-missing-proof-ledger',
          subjectCode: 'accountant',
          roleCode: 'A03',
          dutyKey: 'ledger',
          relation: 'lead',
          projectScope: '*',
          effectiveFromIso: pastIso,
          effectiveUntilIso: futureIso,
          hasTrustedExpiryProof: false,
        },
      ],
    },
    tasks: [
      {
        oldId: 't-inflight',
        projectCode: 'trial',
        taskType: 'campaign_flow',
        dedupKey: 'v5-res-2',
        status: 'queued',
        generation: 0,
      },
    ],
    actions: [
      {
        oldId: 'act-1',
        projectCode: 'launch',
        channel: 'search',
        actionKey: 'v5-act-1',
        executorCode: 'editor',
        status: 'sent',
        spendUnits: 1,
      },
    ],
    ledger: [
      {
        oldId: 'led-1',
        actionKey: 'v5-act-1',
        projectCode: 'launch',
        accountantCode: 'accountant',
        spendUnits: 1,
        conversions: 0,
        netValueUnits: -1,
        externalReceiptId: 'v5-rcpt-001',
        revenueConfirmed: false,
        note: 'V5 迁移原账',
      },
    ],
    vetoes: [
      {
        oldId: 'veto-1',
        projectCode: 'launch',
        reviewerCode: 'reviewer',
        rationale: '历史否决不得清除',
      },
    ],
    memories: [
      {
        oldId: 'mem-trusted',
        category: 'marketing',
        title: '有据记忆',
        lessonText: '保留已证实规则',
        hasTrustedExpiryProof: true,
        expiresAtIso: futureIso,
      },
      {
        oldId: 'mem-no-proof',
        category: 'marketing',
        title: '缺到期依据记忆',
        lessonText: '必须挂起隔离',
        hasTrustedExpiryProof: false,
      },
    ],
  };

  const hash = computeV5StateDigest(state);
  const witness = JSON.stringify([epoch, rev, hash]);
  const docJson = JSON.stringify(state);

  const gateDb = new DatabaseSync(join(dir, 'gate.sqlite'));
  gateDb.exec('PRAGMA journal_mode=DELETE');
  gateDb.exec(
    'CREATE TABLE gate (id INTEGER PRIMARY KEY, enterprise TEXT, instance TEXT, active TEXT, epoch INTEGER, rev INTEGER, hash TEXT, frozen INTEGER)',
  );
  gateDb
    .prepare('INSERT INTO gate (id, enterprise, instance, active, epoch, rev, hash, frozen) VALUES (1, ?, ?, ?, ?, ?, ?, 0)')
    .run(enterpriseName, instance, 'a', epoch, rev, hash);
  gateDb.close();

  const aDb = new DatabaseSync(join(dir, 'a.sqlite'));
  aDb.exec('PRAGMA journal_mode=DELETE');
  aDb.exec('CREATE TABLE stamp (id INTEGER PRIMARY KEY, instance TEXT, rev INTEGER, epoch INTEGER, frozen INTEGER, witness TEXT)');
  aDb.exec('CREATE TABLE document (id INTEGER PRIMARY KEY, doc TEXT)');
  aDb
    .prepare('INSERT INTO stamp (id, instance, rev, epoch, frozen, witness) VALUES (1, ?, ?, ?, 0, ?)')
    .run(instance, rev, epoch, '');
  aDb.prepare('INSERT INTO document (id, doc) VALUES (1, ?)').run(docJson);
  aDb.close();

  const bDb = new DatabaseSync(join(dir, 'b.sqlite'));
  bDb.exec('PRAGMA journal_mode=DELETE');
  bDb.exec('CREATE TABLE stamp (id INTEGER PRIMARY KEY, instance TEXT, rev INTEGER, epoch INTEGER, frozen INTEGER, witness TEXT)');
  bDb.exec('CREATE TABLE entries (pos INTEGER PRIMARY KEY, name TEXT, body TEXT)');
  bDb
    .prepare('INSERT INTO stamp (id, instance, rev, epoch, frozen, witness) VALUES (1, ?, ?, 0, 0, ?)')
    .run(instance, rev, witness);
  bDb.close();

  mkdirSync(trialDir, { recursive: true });
  const trialContent = Buffer.from(`trial-artifact-${nowIso}`, 'utf8');
  writeFileSync(join(trialDir, 'brief-save.txt'), trialContent);
  return { hash, trialSha256: createHash('sha256').update(trialContent).digest('hex') };
}

test('REQ-047 Phase 5: V5 SQLite dry-run, freeze-before-takeover, reconciliation & P0-03 quarantine', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const tmpRoot = mkdtempSync(join(tmpdir(), 'dofwd-v5-takeover-'));
  const storeDir = join(tmpRoot, 'store');
  const trialDir = join(tmpRoot, 'trial');
  mkdirSync(storeDir, { recursive: true });

  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });
  const suffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];
  const uploadedS3Keys: string[] = [];

  try {
    const built = buildSyntheticV5Store(storeDir, trialDir, 'airumo-v5-synth');

    const [owner] = await db
      .insert(users)
      .values({
        email: `req047-v5-${suffix}@test.local`,
        passwordHash: 'test-hash',
        displayName: 'V5 Takeover Owner',
      })
      .returning();
    assert.ok(owner);
    createdUserIds.push(owner.id);

    // 1. Dry-run verifies invariants without freezing or writing PG
    const dryReport = await runV5Takeover(db, {
      sourceDir: storeDir,
      trialDir,
      expectedSourceEnterprise: 'airumo-v5-synth',
      targetEnterpriseSlug: `v5-dry-${suffix}`,
      ownerUserId: owner.id,
      mode: 'dry-run',
    });
    assert.equal(dryReport.ok, true);
    assert.equal(dryReport.sourceFrozen, false);
    assert.equal(dryReport.targetEnterpriseId, null);
    assert.equal(dryReport.pendingManualReauthCount, 2);
    assert.match(formatReconciliationMarkdown(dryReport), /0 差异通过/);

    // 2. Real takeover freezes source gate, imports into PG + S3, reconciles to 0 diffs
    const liveReport = await runV5Takeover(db, {
      sourceDir: storeDir,
      trialDir,
      expectedSourceEnterprise: 'airumo-v5-synth',
      targetEnterpriseSlug: `v5-live-${suffix}`,
      targetEnterpriseName: `V5 接管测试 ${suffix}`,
      ownerUserId: owner.id,
      mode: 'takeover',
      putS3Object: (input) => {
        uploadedS3Keys.push(input.key);
        return storage.putObject(input);
      },
    });
    assert.equal(liveReport.ok, true, liveReport.diffs.join('; '));
    assert.equal(liveReport.sourceFrozen, true);
    assert.ok(liveReport.targetEnterpriseId);
    createdEntIds.push(liveReport.targetEnterpriseId);
    assert.equal(liveReport.diffs.length, 0);
    assert.equal(liveReport.ledgerNetSumUnits.ok, true);
    assert.equal(liveReport.budgetConservation.ok, true);

    // 3. Re-reading source gate confirms frozen=1 (dual-write prevented)
    const afterSnap = await readAndVerifyV5Store(storeDir, { expectedEnterprise: 'airumo-v5-synth' });
    assert.equal(afterSnap.gate.frozen, 1);

    // 4. P0-03 enforcement: valid proved copy duty works; missing-proof ledger duty is quarantined & blocked
    const copyAuth = await verifyEffectiveDutyAuthority(db, liveReport.targetEnterpriseId, {
      projectCode: 'launch',
      dutyKey: 'copy',
    });
    assert.equal(copyAuth.ok, true);

    const ledgerAuth = await verifyEffectiveDutyAuthority(db, liveReport.targetEnterpriseId, {
      projectCode: 'launch',
      dutyKey: 'ledger',
    });
    assert.equal(ledgerAuth.ok, false);

    const entBindings = await db
      .select()
      .from(roleBindings)
      .where(eq(roleBindings.enterpriseId, liveReport.targetEnterpriseId));
    const quarantinedBinding = entBindings.find((b) => b.dutyKey === 'ledger');
    assert.equal(quarantinedBinding?.status, 'draft');
    assert.equal(quarantinedBinding?.expiryProofSource, 'missing_historical_proof');
    assert.equal(quarantinedBinding?.requiresManualReauth, true);

    const entMemories = await db
      .select()
      .from(experienceMemories)
      .where(eq(experienceMemories.enterpriseId, liveReport.targetEnterpriseId));
    const memNoProof = entMemories.find((m) => m.title === '缺到期依据记忆');
    assert.equal(memNoProof?.status, 'quarantined');
    assert.equal(memNoProof?.expiryProofSource, 'missing_historical_proof');
    assert.equal(memNoProof?.requiresManualReauth, true);

    // 5. Verify trial file digest in PG matches real S3 bytes
    const files = await db
      .select()
      .from(evidenceFiles)
      .where(and(eq(evidenceFiles.enterpriseId, liveReport.targetEnterpriseId)));
    assert.equal(files.length, 1);
    assert.equal(files[0]?.sha256, built.trialSha256);
    const s3File = await storage.getObjectBuffer(files[0]!.objectKey);
    assert.equal(createHash('sha256').update(s3File.buffer).digest('hex'), built.trialSha256);
  } finally {
    for (const key of uploadedS3Keys) {
      await storage.deleteObject(key).catch(() => {});
    }
    storage.destroy();
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await dbHandle.close();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
