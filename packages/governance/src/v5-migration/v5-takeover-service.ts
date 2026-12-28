import { DEFAULT_DUTY_CATALOG, DomainError, ENTERPRISE_PERMISSIONS } from '@dofwd-company/contracts';
import {
  actors,
  budgetReservations,
  campaigns,
  channelActions,
  controlHistory,
  dutyDefinitions,
  enterpriseClockAnchors,
  enterpriseControlState,
  enterpriseMemberships,
  enterprises,
  evidenceFiles,
  evidenceItems,
  experienceMemories,
  ledgerEntries,
  projects,
  reviewVerdicts,
  roleBindings,
  workflowTasks,
  type AppDatabase,
} from '@dofwd-company/db';
import { appendAuditLog } from '../control-service.js';
import { reconcileV5Takeover, type V5ReconciliationReport } from './v5-reconciler.js';
import { freezeV5SourceGate, readAndVerifyV5Store } from './v5-sqlite-reader.js';

export interface V5TakeoverOptions {
  sourceDir: string;
  trialDir?: string;
  expectedSourceEnterprise?: string;
  targetEnterpriseSlug: string;
  targetEnterpriseName?: string;
  ownerUserId: string;
  mode: 'dry-run' | 'takeover';
  expectAlreadyFrozen?: boolean;
  putS3Object?: (input: { key: string; body: Buffer; contentType: string; sha256: string }) => Promise<void>;
}

interface NormalizedV5State {
  companyBudgetLimit: number | null;
  projects: Array<{ code: string; name: string; objective: string; budgetLimit: number; targetCount: number; channels: string[]; deadlineIso?: string }>;
  actors: Array<{ subjectCode: string; displayName: string; kind: 'human' | 'ai_agent'; principalKey: string; roles: string[]; capabilities: string[]; rights: string[]; relatedActorIds?: string[] }>;
  bindings: Array<{ oldId: string; subjectCode: string; roleCode: string; dutyKey: string; relation: 'lead' | 'execute' | 'assist' | 'review'; projectScope: string; effectiveFromIso: string; effectiveUntilIso: string; hasTrustedExpiryProof: boolean }>;
  reservations: Array<{ taskKey: string; projectCode: string; units: number; status: string }>;
  tasks: Array<{ oldId: string; projectCode: string; taskType: string; dedupKey: string; status: string; generation: number }>;
  actions: Array<{ oldId: string; projectCode: string; channel: string; actionKey: string; executorCode?: string; status: string; spendUnits: number }>;
  ledger: Array<{ oldId: string; actionKey: string; projectCode: string; accountantCode: string; spendUnits: number; conversions: number; netValueUnits: number; externalReceiptId?: string; revenueConfirmed?: boolean; note?: string }>;
  vetoes: Array<{ oldId: string; projectCode: string; reviewerCode: string; rationale: string }>;
  memories: Array<{ oldId: string; category: string; title: string; lessonText: string; hasTrustedExpiryProof: boolean; expiresAtIso?: string }>;
}

function asArray<T>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : [];
}

function extractNormalizedV5State(state: Record<string, unknown>): NormalizedV5State {
  const control = (state.control ?? {}) as Record<string, unknown>;
  const goals = (state.goals ?? {}) as Record<string, unknown>;
  const quota = (state.quota ?? {}) as Record<string, unknown>;
  return {
    companyBudgetLimit: typeof quota.companyLimit === 'number' ? quota.companyLimit : null,
    projects: asArray(goals.projects ?? state.projects),
    actors: asArray(control.actors ?? state.actors),
    bindings: asArray(control.bindings ?? state.bindings),
    reservations: asArray(quota.reservations ?? state.reservations),
    tasks: asArray(state.tasks),
    actions: asArray(state.actions),
    ledger: asArray(state.ledger),
    vetoes: asArray(state.vetoes),
    memories: asArray(state.memories),
  };
}

/**
 * Freeze-before-takeover migration engine from Airumo V5 SQLite dual-store into dofwd-company.
 * Enforces:
 * 1. Exact gate/stamp/witness/SHA-256 verification before any write
 * 2. Source store freeze (`frozen=1`) before cutover to prevent dual-write
 * 3. P0-03 strictness: bindings/memories lacking trusted historical expiry proof are flagged
 *    `missing_historical_proof` + `requiresManualReauth = true` (NEVER fabricated with `now`)
 * 4. Post-import reconciliation report with `oldId <-> newUuid` maps
 */
export async function runV5Takeover(
  db: AppDatabase,
  options: V5TakeoverOptions,
): Promise<V5ReconciliationReport> {
  const snap = await readAndVerifyV5Store(options.sourceDir, {
    expectedEnterprise: options.expectedSourceEnterprise,
    trialDir: options.trialDir,
  });

  if (options.mode === 'takeover' && options.expectAlreadyFrozen && snap.gate.frozen !== 1) {
    throw new DomainError('CONFLICT', '指定了 expectAlreadyFrozen，但 V5 源库尚未冻结', {
      operation: 'v5.takeover',
    });
  }

  const parsed = extractNormalizedV5State(snap.state);
  const pendingManualReauthItems: V5ReconciliationReport['pendingManualReauthItems'] = [];
  for (const b of parsed.bindings) {
    if (!b.hasTrustedExpiryProof) {
      pendingManualReauthItems.push({
        kind: 'binding',
        oldId: b.oldId,
        reason: 'P0-03：缺少可信历史到期依据，禁止用当前时间补造，须人工重授权',
      });
    }
  }
  for (const m of parsed.memories) {
    if (!m.hasTrustedExpiryProof) {
      pendingManualReauthItems.push({
        kind: 'memory',
        oldId: m.oldId,
        reason: 'P0-03：缺少可信历史到期依据，已隔离挂起待人工重授权',
      });
    }
  }

  const sourceLedgerNetSum = parsed.ledger.reduce((s, l) => s + l.netValueUnits, 0);
  const baseExpected = {
    mode: options.mode,
    sourceEnterprise: snap.gate.enterprise,
    sourceInstance: snap.gate.instance,
    sourceEpoch: snap.gate.epoch,
    sourceRev: snap.gate.rev,
    sourceHash: snap.gate.hash,
    sourceFrozen: snap.gate.frozen === 1,
    pendingManualReauthCount: pendingManualReauthItems.length,
    pendingManualReauthItems,
    idMaps: { projects: {}, actors: {}, tasks: {}, bindings: {}, evidence: {} } as V5ReconciliationReport['idMaps'],
  };

  if (options.mode === 'dry-run') {
    const counts = {
      projects: { source: parsed.projects.length, target: 0 },
      actors: { source: parsed.actors.length, target: 0 },
      bindings: { source: parsed.bindings.length, target: 0 },
      reservations: { source: parsed.reservations.length, target: 0 },
      tasks: { source: parsed.tasks.length, target: 0 },
      actions: { source: parsed.actions.length, target: 0 },
      ledgerEntries: { source: parsed.ledger.length, target: 0 },
      vetoes: { source: parsed.vetoes.length, target: 0 },
      memories: { source: parsed.memories.length, target: 0 },
      trialFiles: { source: snap.trialFiles.length, target: 0 },
    };
    return {
      ...baseExpected,
      targetEnterpriseId: null,
      counts,
      budgetConservation: {
        companyBudgetLimit: parsed.companyBudgetLimit,
        totalCommittedUnits: parsed.reservations
          .filter((r) => r.status !== 'released')
          .reduce((s, r) => s + r.units, 0),
        ok: true,
      },
      ledgerNetSumUnits: { source: sourceLedgerNetSum, target: 0, ok: true },
      diffs: [],
      ok: true,
    };
  }

  // Freeze source store atomically before importing to prevent dual-write
  let frozen = snap.gate.frozen === 1;
  if (!frozen) {
    await freezeV5SourceGate(options.sourceDir, {
      instance: snap.gate.instance,
      epoch: snap.gate.epoch,
      rev: snap.gate.rev,
      hash: snap.gate.hash,
    });
    frozen = true;
  }

  const now = new Date();
  const idMaps = baseExpected.idMaps;

  const enterpriseId = await db.transaction(async (tx) => {
    const [ent] = await tx
      .insert(enterprises)
      .values({
        name: options.targetEnterpriseName ?? `V5 接管 · ${snap.gate.enterprise}`,
        slug: options.targetEnterpriseSlug,
        template: 'airumo-sandbox',
        companyBudgetLimit: parsed.companyBudgetLimit,
        createdByUserId: options.ownerUserId,
      })
      .returning();
    if (!ent) throw new DomainError('PERMANENT_FAILURE', '创建目标企业失败', { operation: 'v5.takeover' });

    await tx.insert(enterpriseMemberships).values({
      enterpriseId: ent.id,
      userId: options.ownerUserId,
      role: 'owner',
      permissionsJson: [...ENTERPRISE_PERMISSIONS],
    });
    await tx.insert(enterpriseControlState).values({
      enterpriseId: ent.id,
      revision: Math.max(1, snap.gate.rev),
    });
    await tx.insert(enterpriseClockAnchors).values({
      enterpriseId: ent.id,
      lastMonotonicEpochMs: now.getTime(),
      lastWallClockAt: now,
      clockSource: 'v5_verified_anchor',
      clockDegraded: false,
    });
    await tx.insert(dutyDefinitions).values(
      DEFAULT_DUTY_CATALOG.map((d) => ({
        enterpriseId: ent.id,
        dutyKey: d.dutyKey,
        version: 1,
        name: d.name,
        capability: d.capability,
        requiredRight: d.requiredRight,
        independentKind: d.independentKind,
        outputSpec: d.outputSpec,
        acceptanceSpec: d.acceptanceSpec,
      })),
    );

    // Projects
    const defaultCampaignByProject = new Map<string, string>();
    for (const p of parsed.projects) {
      const [createdProj] = await tx
        .insert(projects)
        .values({
          enterpriseId: ent.id,
          code: p.code,
          name: p.name,
          objective: p.objective,
          active: true,
          budgetLimit: p.budgetLimit,
          targetCount: p.targetCount,
          deadlineAt: p.deadlineIso ? new Date(p.deadlineIso) : new Date(now.getTime() + 30 * 86_400_000),
          channelsJson: p.channels,
          successMetricMode: 'autonomous_trial_save',
          companyBudgetPoolKey: parsed.companyBudgetLimit !== null ? 'company_default' : null,
        })
        .returning();
      idMaps.projects[p.code] = createdProj!.id;

      const [anchorCamp] = await tx
        .insert(campaigns)
        .values({
          enterpriseId: ent.id,
          projectCode: p.code,
          slug: `v5-anchor-${p.code}`,
          title: `V5 接管基线（${p.name}）`,
          channel: p.channels[0] ?? 'search',
          adapterMode: 'simulated',
          targetAudience: 'V5 迁移延续',
          brief: p.objective,
          status: 'draft',
          createdByUserId: options.ownerUserId,
        })
        .returning();
      defaultCampaignByProject.set(p.code, anchorCamp!.id);
    }

    // Actors
    const actorIdByCode = new Map<string, string>();
    for (const a of parsed.actors) {
      const [createdActor] = await tx
        .insert(actors)
        .values({
          enterpriseId: ent.id,
          kind: a.kind,
          subjectCode: a.subjectCode,
          displayName: a.displayName,
          principalKey: a.principalKey,
          relatedActorIds: a.relatedActorIds ?? [],
          roles: a.roles,
          capabilities: a.capabilities,
          rights: a.rights,
        })
        .returning();
      actorIdByCode.set(a.subjectCode, createdActor!.id);
      idMaps.actors[a.subjectCode] = createdActor!.id;
    }

    // Bindings (strict P0-03 enforcement!)
    for (const b of parsed.bindings) {
      const actorId = actorIdByCode.get(b.subjectCode);
      if (!actorId) continue;
      const trusted = b.hasTrustedExpiryProof;
      const [createdBinding] = await tx
        .insert(roleBindings)
        .values({
          enterpriseId: ent.id,
          actorId,
          roleCode: b.roleCode,
          dutyKey: b.dutyKey,
          dutyVersion: 1,
          relation: b.relation,
          projectScope: b.projectScope,
          purpose: b.dutyKey,
          status: trusted ? 'active' : 'draft',
          effectiveFrom: new Date(b.effectiveFromIso),
          effectiveUntil: new Date(b.effectiveUntilIso),
          expiryProofSource: trusted ? 'v5_verified_anchor' : 'missing_historical_proof',
          requiresManualReauth: !trusted,
          controlRevision: Math.max(1, snap.gate.rev),
          createdByUserId: options.ownerUserId,
        })
        .returning();
      idMaps.bindings[b.oldId] = createdBinding!.id;
    }

    await tx.insert(controlHistory).values({
      enterpriseId: ent.id,
      revision: Math.max(1, snap.gate.rev),
      actionType: 'v5.takeover',
      actorUserId: options.ownerUserId,
      summary: `自 Airumo V5（instance=${snap.gate.instance} rev=${snap.gate.rev}）冻结并热切换接管`,
      diffJson: { sourceHash: snap.gate.hash, pendingManualReauthCount: pendingManualReauthItems.length },
    });

    // Budget reservations
    for (const r of parsed.reservations) {
      await tx.insert(budgetReservations).values({
        enterpriseId: ent.id,
        projectCode: r.projectCode,
        taskKey: r.taskKey,
        units: r.units,
        status: r.status,
        reason: 'V5 迁移延续',
        createdById: options.ownerUserId,
      });
    }

    // Tasks
    for (const t of parsed.tasks) {
      const campaignId = defaultCampaignByProject.get(t.projectCode);
      if (!campaignId) continue;
      const [createdTask] = await tx
        .insert(workflowTasks)
        .values({
          enterpriseId: ent.id,
          campaignId,
          projectCode: t.projectCode,
          taskType: t.taskType,
          dedupKey: t.dedupKey,
          status: t.status,
          generation: t.generation,
          createdByUserId: options.ownerUserId,
        })
        .returning();
      idMaps.tasks[t.oldId] = createdTask!.id;
    }

    // Channel actions
    const actionIdByKey = new Map<string, string>();
    for (const act of parsed.actions) {
      const campaignId = defaultCampaignByProject.get(act.projectCode);
      if (!campaignId) continue;
      const [createdAct] = await tx
        .insert(channelActions)
        .values({
          enterpriseId: ent.id,
          campaignId,
          projectCode: act.projectCode,
          adapterMode: 'simulated',
          channel: act.channel,
          actionKey: act.actionKey,
          executorActorId: act.executorCode ? (actorIdByCode.get(act.executorCode) ?? null) : null,
          status: act.status,
          actualSpendUnits: act.spendUnits,
        })
        .returning();
      actionIdByKey.set(act.actionKey, createdAct!.id);
    }

    // Ledger entries
    for (const l of parsed.ledger) {
      const actionId = actionIdByKey.get(l.actionKey);
      const campaignId = defaultCampaignByProject.get(l.projectCode);
      const accountantActorId = actorIdByCode.get(l.accountantCode);
      if (!actionId || !campaignId || !accountantActorId) continue;
      await tx.insert(ledgerEntries).values({
        enterpriseId: ent.id,
        actionId,
        campaignId,
        projectCode: l.projectCode,
        accountantActorId,
        entryKind: 'original',
        spendUnits: l.spendUnits,
        attributedConversions: l.conversions,
        netValueUnits: l.netValueUnits,
        receiptSource: l.externalReceiptId ? 'v5_migration' : null,
        externalReceiptId: l.externalReceiptId ?? null,
        revenueStatus: l.revenueConfirmed ? 'confirmed' : 'unknown',
        evidenceNote: l.note ?? 'V5 迁移原账',
        createdByUserId: options.ownerUserId,
      });
    }

    // Append-only vetoes
    for (const v of parsed.vetoes) {
      const campaignId = defaultCampaignByProject.get(v.projectCode);
      const reviewerActorId = actorIdByCode.get(v.reviewerCode);
      if (!campaignId || !reviewerActorId) continue;
      await tx.insert(reviewVerdicts).values({
        enterpriseId: ent.id,
        campaignId,
        revisionNo: 1,
        reviewerActorId,
        reviewerKind: 'human',
        decision: 'rejected',
        rationale: v.rationale,
        preservesVeto: true,
        createdByUserId: options.ownerUserId,
      });
    }

    // Experience memories (strict P0-03 enforcement!)
    for (const m of parsed.memories) {
      await tx.insert(experienceMemories).values({
        enterpriseId: ent.id,
        category: m.category,
        title: m.title,
        lessonText: m.lessonText,
        status: m.hasTrustedExpiryProof ? 'active' : 'quarantined',
        expiresAt: m.expiresAtIso ? new Date(m.expiresAtIso) : null,
        expiryProofSource: m.hasTrustedExpiryProof ? 'v5_verified_anchor' : 'missing_historical_proof',
        requiresManualReauth: !m.hasTrustedExpiryProof,
        createdByUserId: options.ownerUserId,
      });
    }

    // Trial files -> evidence_items + S3 upload
    if (snap.trialFiles.length > 0) {
      const [ev] = await tx
        .insert(evidenceItems)
        .values({
          enterpriseId: ent.id,
          projectCode: null,
          code: 'EV-V5-TRIAL',
          title: 'V5 独立试用成果迁移原件',
          claimText: '自 Airumo V5 trial 目录按 SHA-256 核验迁入',
          sourceType: 'asset',
          status: 'active',
          createdByUserId: options.ownerUserId,
        })
        .returning();
      idMaps.evidence['EV-V5-TRIAL'] = ev!.id;

      for (const f of snap.trialFiles) {
        const objectKey = `enterprises/${ent.id}/evidence/${ev!.id}/${f.relativePath}`;
        if (options.putS3Object) {
          await options.putS3Object({
            key: objectKey,
            body: f.content,
            contentType: 'application/octet-stream',
            sha256: f.sha256,
          });
        }
        await tx.insert(evidenceFiles).values({
          enterpriseId: ent.id,
          evidenceItemId: ev!.id,
          filename: f.relativePath,
          mimeType: 'application/octet-stream',
          sizeBytes: f.sizeBytes,
          objectKey,
          sha256: f.sha256,
          uploadedByUserId: options.ownerUserId,
        });
      }
    }

    await appendAuditLog(tx, {
      enterpriseId: ent.id,
      scope: 'enterprise',
      actorType: 'system',
      actorId: 'v5-takeover',
      action: 'v5.takeover_completed',
      targetType: 'enterprise',
      targetId: ent.id,
      outcome: 'allowed',
      metadata: {
        sourceEnterprise: snap.gate.enterprise,
        sourceInstance: snap.gate.instance,
        sourceRev: snap.gate.rev,
        sourceFrozen: frozen,
        pendingManualReauthCount: pendingManualReauthItems.length,
      },
    });
    return ent.id;
  });

  return reconcileV5Takeover(db, enterpriseId, {
    ...baseExpected,
    sourceFrozen: frozen,
    expectedCounts: {
      projects: parsed.projects.length,
      actors: parsed.actors.length,
      bindings: parsed.bindings.length,
      reservations: parsed.reservations.length,
      tasks: parsed.tasks.length,
      actions: parsed.actions.length,
      ledgerEntries: parsed.ledger.length,
      vetoes: parsed.vetoes.length,
      memories: parsed.memories.length,
      trialFiles: snap.trialFiles.length,
    },
    companyBudgetLimit: parsed.companyBudgetLimit,
    sourceLedgerNetSum,
  });
}
