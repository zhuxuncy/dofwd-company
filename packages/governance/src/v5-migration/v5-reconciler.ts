import {
  actors,
  budgetReservations,
  channelActions,
  evidenceFiles,
  experienceMemories,
  ledgerEntries,
  projects,
  reviewVerdicts,
  roleBindings,
  workflowTasks,
  type AppDatabase,
} from '@dofwd-company/db';
import { eq } from 'drizzle-orm';

export interface V5ReconciliationReport {
  mode: 'dry-run' | 'takeover';
  sourceEnterprise: string;
  sourceInstance: string;
  sourceEpoch: number;
  sourceRev: number;
  sourceHash: string;
  sourceFrozen: boolean;
  targetEnterpriseId: string | null;
  counts: {
    projects: { source: number; target: number };
    actors: { source: number; target: number };
    bindings: { source: number; target: number };
    reservations: { source: number; target: number };
    tasks: { source: number; target: number };
    actions: { source: number; target: number };
    ledgerEntries: { source: number; target: number };
    vetoes: { source: number; target: number };
    memories: { source: number; target: number };
    trialFiles: { source: number; target: number };
  };
  budgetConservation: {
    companyBudgetLimit: number | null;
    totalCommittedUnits: number;
    ok: boolean;
  };
  ledgerNetSumUnits: {
    source: number;
    target: number;
    ok: boolean;
  };
  pendingManualReauthCount: number;
  pendingManualReauthItems: Array<{ kind: 'binding' | 'memory'; oldId: string; reason: string }>;
  idMaps: {
    projects: Record<string, string>;
    actors: Record<string, string>;
    tasks: Record<string, string>;
    bindings: Record<string, string>;
    evidence: Record<string, string>;
  };
  diffs: string[];
  ok: boolean;
}

export async function reconcileV5Takeover(
  db: AppDatabase,
  enterpriseId: string,
  expected: Omit<
    V5ReconciliationReport,
    'targetEnterpriseId' | 'counts' | 'budgetConservation' | 'ledgerNetSumUnits' | 'diffs' | 'ok'
  > & {
    expectedCounts: {
      projects: number;
      actors: number;
      bindings: number;
      reservations: number;
      tasks: number;
      actions: number;
      ledgerEntries: number;
      vetoes: number;
      memories: number;
      trialFiles: number;
    };
    companyBudgetLimit: number | null;
    sourceLedgerNetSum: number;
  },
): Promise<V5ReconciliationReport> {
  const [
    projRows,
    actorRows,
    bindingRows,
    resRows,
    taskRows,
    actionRows,
    ledgerRows,
    verdictRows,
    memoryRows,
    fileRows,
  ] = await Promise.all([
    db.select().from(projects).where(eq(projects.enterpriseId, enterpriseId)),
    db.select().from(actors).where(eq(actors.enterpriseId, enterpriseId)),
    db.select().from(roleBindings).where(eq(roleBindings.enterpriseId, enterpriseId)),
    db.select().from(budgetReservations).where(eq(budgetReservations.enterpriseId, enterpriseId)),
    db.select().from(workflowTasks).where(eq(workflowTasks.enterpriseId, enterpriseId)),
    db.select().from(channelActions).where(eq(channelActions.enterpriseId, enterpriseId)),
    db.select().from(ledgerEntries).where(eq(ledgerEntries.enterpriseId, enterpriseId)),
    db.select().from(reviewVerdicts).where(eq(reviewVerdicts.enterpriseId, enterpriseId)),
    db.select().from(experienceMemories).where(eq(experienceMemories.enterpriseId, enterpriseId)),
    db.select().from(evidenceFiles).where(eq(evidenceFiles.enterpriseId, enterpriseId)),
  ]);

  const vetoCount = verdictRows.filter((v) => v.decision === 'rejected').length;
  const totalCommittedUnits = resRows
    .filter((r) => r.status === 'reserved' || r.status === 'settled' || r.status === 'reconcile_required')
    .reduce((sum, r) => sum + Number(r.units), 0);
  const targetLedgerNetSum = ledgerRows.reduce((sum, l) => sum + Number(l.netValueUnits), 0);

  const counts = {
    projects: { source: expected.expectedCounts.projects, target: projRows.length },
    actors: { source: expected.expectedCounts.actors, target: actorRows.length },
    bindings: { source: expected.expectedCounts.bindings, target: bindingRows.length },
    reservations: { source: expected.expectedCounts.reservations, target: resRows.length },
    tasks: { source: expected.expectedCounts.tasks, target: taskRows.length },
    actions: { source: expected.expectedCounts.actions, target: actionRows.length },
    ledgerEntries: { source: expected.expectedCounts.ledgerEntries, target: ledgerRows.length },
    vetoes: { source: expected.expectedCounts.vetoes, target: vetoCount },
    memories: { source: expected.expectedCounts.memories, target: memoryRows.length },
    trialFiles: { source: expected.expectedCounts.trialFiles, target: fileRows.length },
  };

  const diffs: string[] = [];
  for (const [k, v] of Object.entries(counts)) {
    if (v.source !== v.target) {
      diffs.push(`${k} 数量不一致：源 ${v.source}，目标 ${v.target}`);
    }
  }
  const budgetOk =
    expected.companyBudgetLimit === null || totalCommittedUnits <= expected.companyBudgetLimit;
  if (!budgetOk) {
    diffs.push(`总预算超限：已占用 ${totalCommittedUnits} > 公司上限 ${expected.companyBudgetLimit}`);
  }
  const ledgerOk = expected.sourceLedgerNetSum === targetLedgerNetSum;
  if (!ledgerOk) {
    diffs.push(`账本净值不一致：源 ${expected.sourceLedgerNetSum}，目标 ${targetLedgerNetSum}`);
  }

  return {
    mode: expected.mode,
    sourceEnterprise: expected.sourceEnterprise,
    sourceInstance: expected.sourceInstance,
    sourceEpoch: expected.sourceEpoch,
    sourceRev: expected.sourceRev,
    sourceHash: expected.sourceHash,
    sourceFrozen: expected.sourceFrozen,
    targetEnterpriseId: enterpriseId,
    counts,
    budgetConservation: {
      companyBudgetLimit: expected.companyBudgetLimit,
      totalCommittedUnits,
      ok: budgetOk,
    },
    ledgerNetSumUnits: {
      source: expected.sourceLedgerNetSum,
      target: targetLedgerNetSum,
      ok: ledgerOk,
    },
    pendingManualReauthCount: expected.pendingManualReauthCount,
    pendingManualReauthItems: expected.pendingManualReauthItems,
    idMaps: expected.idMaps,
    diffs,
    ok: diffs.length === 0,
  };
}

export function formatReconciliationMarkdown(report: V5ReconciliationReport): string {
  const lines = [
    `# Airumo V5 接管对账报告`,
    '',
    `- 模式：\`${report.mode}\``,
    `- 源企业：\`${report.sourceEnterprise}\`（instance \`${report.sourceInstance}\`，epoch \`${report.sourceEpoch}\`，rev \`${report.sourceRev}\`）`,
    `- 源库冻结防双写：${report.sourceFrozen ? '✅ 已冻结' : '⚠️ 未冻结（仅演练）'}`,
    `- 目标企业 ID：\`${report.targetEnterpriseId ?? 'dry-run'}\``,
    `- 综合结论：${report.ok ? '✅ 0 差异通过' : `❌ 存在 ${report.diffs.length} 项差异`}`,
    '',
    '## 计数对账',
    '| 集合 | 源数量 | 目标数量 |',
    '| --- | ---: | ---: |',
    ...Object.entries(report.counts).map(([k, v]) => `| ${k} | ${v.source} | ${v.target} |`),
    '',
    `- 预算守恒：已占用 ${report.budgetConservation.totalCommittedUnits} / 上限 ${report.budgetConservation.companyBudgetLimit ?? '不限'}`,
    `- 账本净值：源 ${report.ledgerNetSumUnits.source} / 目标 ${report.ledgerNetSumUnits.target}`,
    `- P0-03 缺历史到期依据待重授权条目：${report.pendingManualReauthCount}`,
  ];
  if (report.diffs.length > 0) {
    lines.push('', '## 差异明细', ...report.diffs.map((d) => `- ${d}`));
  }
  return lines.join('\n');
}
