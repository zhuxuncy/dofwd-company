import type { TicketKind, TicketStatus } from '@dofwd-company/contracts';
import { areActorsRelated, type RuleActor } from './control-rules.js';

export interface RawResearchSource {
  url: string;
  title: string;
  publisher?: string;
}

export interface DedupedResearchSource extends RawResearchSource {
  canonicalUrl: string;
}

export function canonicalizeSourceUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hostname = parsed.hostname.toLowerCase();
    parsed.hash = '';
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^utm_/i.test(key) || key === 'ref' || key === 'fbclid' || key === 'gclid') {
        parsed.searchParams.delete(key);
      }
    }
    const sorted = [...parsed.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
    parsed.search = '';
    for (const [k, v] of sorted) parsed.searchParams.append(k, v);
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
    return parsed.toString();
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export function deduplicateResearchSources(sources: readonly RawResearchSource[]): {
  deduped: DedupedResearchSource[];
  rawCount: number;
  dedupedCount: number;
  removedCount: number;
} {
  const seen = new Set<string>();
  const deduped: DedupedResearchSource[] = [];
  for (const src of sources) {
    const canonicalUrl = canonicalizeSourceUrl(src.url);
    if (seen.has(canonicalUrl)) continue;
    seen.add(canonicalUrl);
    deduped.push({ ...src, canonicalUrl });
  }
  return {
    deduped,
    rawCount: sources.length,
    dedupedCount: deduped.length,
    removedCount: sources.length - deduped.length,
  };
}

export function evaluateHandoverAcceptance(input: {
  initiatorActorId: string;
  recipientActorId: string;
  actors: readonly RuleActor[];
}): { ok: boolean; reason?: string } {
  if (areActorsRelated(input.actors, input.initiatorActorId, input.recipientActorId)) {
    return {
      ok: false,
      reason: '发起人及其同源关联方不得代接本人发起的商务交接',
    };
  }
  return { ok: true };
}

export function evaluateRepairDispatch(input: {
  ticketKind: TicketKind;
  ticketStatus: TicketStatus;
  pluginEnabled: boolean;
}): { ok: boolean; reason?: string } {
  if (!input.pluginEnabled) {
    return {
      ok: false,
      reason: '技术修复插件（technical_repair）当前已停用，禁止派单给 T01',
    };
  }
  if (input.ticketKind !== 'defect') {
    return {
      ok: false,
      reason: '仅 defect 缺陷类工单可派修给 T01 技术接件，需求建议交由 A01 评估',
    };
  }
  if (input.ticketStatus !== 'triaged' && input.ticketStatus !== 'reopened') {
    return {
      ok: false,
      reason: `当前工单状态 ${input.ticketStatus} 不允许派修`,
    };
  }
  return { ok: true };
}

export function evaluateQaVerification(input: {
  repairActorId: string;
  qaActorId: string;
  actors: readonly RuleActor[];
}): { ok: boolean; reason?: string } {
  if (areActorsRelated(input.actors, input.repairActorId, input.qaActorId)) {
    return {
      ok: false,
      reason: '修复人及其同源关联方不得对本人修复工单执行独立质检',
    };
  }
  return { ok: true };
}

export function evaluateCustomerRetest(input: {
  qaPassed: boolean | null;
  customerSignoffName: string;
  internalActorNames: readonly string[];
}): { ok: boolean; reason?: string } {
  if (input.qaPassed !== true) {
    return {
      ok: false,
      reason: '工单尚未通过 A09 独立质检，禁止进入客户复验结案',
    };
  }
  const normalizedSignoff = input.customerSignoffName.trim().toLowerCase();
  const isInternalImpersonation = input.internalActorNames.some(
    (name) => name.trim().toLowerCase() === normalizedSignoff,
  );
  if (isInternalImpersonation) {
    return {
      ok: false,
      reason: '客户确认人不得与内部客服或修复人员同名代签',
    };
  }
  return { ok: true };
}

export interface ProjectPortfolioInput {
  projectCode: string;
  projectName: string;
  budgetLimit: number;
  committedUnits: number;
  conversionCount: number;
  netValueUnits: number | null;
  ledgerEntryCount?: number;
  unknownRevenueCount?: number;
  successMetricMode?: 'autonomous_trial_save' | 'lead_conversion';
}

export interface ProjectPortfolioRecommendation {
  projectCode: string;
  projectName: string;
  utilizationPct: number;
  conversionCount: number;
  netValueUnits: number | null;
  action: 'increase_focus' | 'hold_and_optimize' | 'stop_loss_review';
  rationale: string;
}

export function computePortfolioRecommendations(
  projects: readonly ProjectPortfolioInput[],
): { recommendations: ProjectPortfolioRecommendation[]; requiresHumanDecision: boolean } {
  let requiresHumanDecision = false;
  const recommendations: ProjectPortfolioRecommendation[] = projects.map((p) => {
    const utilizationPct = p.budgetLimit > 0 ? Math.round((p.committedUnits / p.budgetLimit) * 100) : 0;
    const missingLedger = p.netValueUnits === null || p.ledgerEntryCount === 0;
    if (utilizationPct >= 90 || (p.netValueUnits !== null && p.netValueUnits < -10)) {
      requiresHumanDecision = true;
      return {
        projectCode: p.projectCode,
        projectName: p.projectName,
        utilizationPct,
        conversionCount: p.conversionCount,
        netValueUnits: p.netValueUnits,
        action: 'stop_loss_review',
        rationale:
          utilizationPct >= 90
            ? `预算占用已达 ${utilizationPct}%，触发超范围人工拍板条件`
            : `净值 ${p.netValueUnits} 低于止损阈值，建议用户确认是否调整方向`,
      };
    }
    if (missingLedger) {
      return {
        projectCode: p.projectCode,
        projectName: p.projectName,
        utilizationPct,
        conversionCount: p.conversionCount,
        netValueUnits: null,
        action: 'hold_and_optimize',
        rationale: '缺少独立核算账本记录（净值未知），不凭缺账建议追加投入',
      };
    }
    if ((p.unknownRevenueCount ?? 0) > 0 && p.netValueUnits! <= 0) {
      return {
        projectCode: p.projectCode,
        projectName: p.projectName,
        utilizationPct,
        conversionCount: p.conversionCount,
        netValueUnits: p.netValueUnits,
        action: 'hold_and_optimize',
        rationale: `存在 ${p.unknownRevenueCount} 笔未知收入分录且已确认净值未转正（${p.netValueUnits}），暂不建议追加投入`,
      };
    }
    if (p.conversionCount > 0 && p.netValueUnits! >= 0) {
      return {
        projectCode: p.projectCode,
        projectName: p.projectName,
        utilizationPct,
        conversionCount: p.conversionCount,
        netValueUnits: p.netValueUnits,
        action: 'increase_focus',
        rationale: `已产生 ${p.conversionCount} 个有效成果且净值已核实（${p.netValueUnits}），建议在既定预算内优先倾斜资源`,
      };
    }
    return {
      projectCode: p.projectCode,
      projectName: p.projectName,
      utilizationPct,
      conversionCount: p.conversionCount,
      netValueUnits: p.netValueUnits,
      action: 'hold_and_optimize',
      rationale: '保持当前预算节奏，继续收集有效成果与独立核算反馈',
    };
  });

  return { recommendations, requiresHumanDecision };
}
