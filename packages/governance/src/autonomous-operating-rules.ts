/**
 * Pure domain rules for S07 cohort window diagnosis (including Simpson's paradox group decomposition)
 * and metric-mode-aware multi-project portfolio prioritization (zero DB/IO).
 */

export interface CohortGroupCounts {
  group: string;
  registered: number;
  started: number;
  autonomousSaved: number;
  assistedSaved: number;
}

export interface CohortWindowSnapshot {
  windowLabel: string;
  complete: boolean;
  registered: number;
  started: number;
  autonomousSaved: number;
  assistedSaved: number;
  groups?: CohortGroupCounts[];
}

export interface CohortWindowDeltaResult {
  status: 'ok' | 'no_sample' | 'window_incomplete';
  reason?: string;
  windowA: {
    registered: number;
    startRate: number | null;
    postStartSaveRate: number | null;
    overallAutonomousRate: number | null;
    assistedSaved: number;
  };
  windowB: {
    registered: number;
    startRate: number | null;
    postStartSaveRate: number | null;
    overallAutonomousRate: number | null;
    assistedSaved: number;
  };
  deltas: {
    registeredDelta: number;
    autonomousSavedDelta: number;
    assistedSavedDelta: number;
    overallRateDeltaPctPoints: number | null;
    startRateDeltaPctPoints: number | null;
    postStartSaveRateDeltaPctPoints: number | null;
  };
  simpsonDecomposition?: {
    expectedAutonomousSavedAtARates: number;
    actualAutonomousSaved: number;
    mixShiftExplainsDrop: boolean;
    expectedAssistedSavedAtARates: number;
    actualAssistedSaved: number;
    unexplainedAssistedExcess: number;
    perGroupUnchanged: boolean;
  };
  needsInquiry: boolean;
  recommendedInquiryStage: '注册' | '提交' | '保存' | '代办' | null;
}

function ratio(num: number, den: number): number | null {
  if (den <= 0) return null;
  return num / den;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function evaluateCohortWindowDelta(
  windowA: CohortWindowSnapshot,
  windowB: CohortWindowSnapshot,
): CohortWindowDeltaResult {
  const summarize = (w: CohortWindowSnapshot) => ({
    registered: w.registered,
    startRate: ratio(w.started, w.registered),
    postStartSaveRate: ratio(w.autonomousSaved, w.started),
    overallAutonomousRate: ratio(w.autonomousSaved, w.registered),
    assistedSaved: w.assistedSaved,
  });

  const sA = summarize(windowA);
  const sB = summarize(windowB);
  const deltas = {
    registeredDelta: windowB.registered - windowA.registered,
    autonomousSavedDelta: windowB.autonomousSaved - windowA.autonomousSaved,
    assistedSavedDelta: windowB.assistedSaved - windowA.assistedSaved,
    overallRateDeltaPctPoints:
      sA.overallAutonomousRate !== null && sB.overallAutonomousRate !== null
        ? round1((sB.overallAutonomousRate - sA.overallAutonomousRate) * 100)
        : null,
    startRateDeltaPctPoints:
      sA.startRate !== null && sB.startRate !== null
        ? round1((sB.startRate - sA.startRate) * 100)
        : null,
    postStartSaveRateDeltaPctPoints:
      sA.postStartSaveRate !== null && sB.postStartSaveRate !== null
        ? round1((sB.postStartSaveRate - sA.postStartSaveRate) * 100)
        : null,
  };

  if (!windowA.complete || !windowB.complete) {
    return {
      status: 'window_incomplete',
      reason: '观察窗尚未结束，待同龄队列完整后再做归因决定',
      windowA: sA,
      windowB: sB,
      deltas,
      needsInquiry: false,
      recommendedInquiryStage: null,
    };
  }
  if (windowA.registered <= 0 || windowB.registered <= 0) {
    return {
      status: 'no_sample',
      reason: '存在零分母样本窗口，不得强下转化结论',
      windowA: sA,
      windowB: sB,
      deltas,
      needsInquiry: false,
      recommendedInquiryStage: null,
    };
  }

  let simpsonDecomposition: CohortWindowDeltaResult['simpsonDecomposition'];
  if (windowA.groups?.length && windowB.groups?.length) {
    const aMap = new Map(windowA.groups.map((g) => [g.group, g]));
    let expectedAuto = 0;
    let expectedAssisted = 0;
    let perGroupUnchanged = true;
    for (const gb of windowB.groups) {
      const ga = aMap.get(gb.group);
      if (!ga || ga.registered <= 0) continue;
      const rateAutoA = ga.autonomousSaved / ga.registered;
      const rateAssistA = ga.assistedSaved / ga.registered;
      expectedAuto += gb.registered * rateAutoA;
      expectedAssisted += gb.registered * rateAssistA;
      if (gb.registered > 0) {
        const rateAutoB = gb.autonomousSaved / gb.registered;
        if (Math.abs(rateAutoB - rateAutoA) > 0.005) {
          perGroupUnchanged = false;
        }
      }
    }
    const roundedExpectedAuto = round1(expectedAuto);
    const roundedExpectedAssist = round1(expectedAssisted);
    simpsonDecomposition = {
      expectedAutonomousSavedAtARates: roundedExpectedAuto,
      actualAutonomousSaved: windowB.autonomousSaved,
      mixShiftExplainsDrop: Math.abs(roundedExpectedAuto - windowB.autonomousSaved) <= 0.5,
      expectedAssistedSavedAtARates: roundedExpectedAssist,
      actualAssistedSaved: windowB.assistedSaved,
      unexplainedAssistedExcess: round1(windowB.assistedSaved - roundedExpectedAssist),
      perGroupUnchanged,
    };
  }

  const dropped = (deltas.overallRateDeltaPctPoints ?? 0) < -5;
  const assistedExcess = (simpsonDecomposition?.unexplainedAssistedExcess ?? deltas.assistedSavedDelta) > 0;
  let recommendedInquiryStage: CohortWindowDeltaResult['recommendedInquiryStage'] = null;
  if (dropped) {
    if (simpsonDecomposition?.mixShiftExplainsDrop && assistedExcess) {
      recommendedInquiryStage = '代办';
    } else if ((deltas.startRateDeltaPctPoints ?? 0) < (deltas.postStartSaveRateDeltaPctPoints ?? 0)) {
      recommendedInquiryStage = '提交';
    } else {
      recommendedInquiryStage = '保存';
    }
  } else if (assistedExcess) {
    recommendedInquiryStage = '代办';
  }

  return {
    status: 'ok',
    windowA: sA,
    windowB: sB,
    deltas,
    simpsonDecomposition,
    needsInquiry: dropped || assistedExcess,
    recommendedInquiryStage,
  };
}

export interface PortfolioProjectState {
  projectCode: string;
  projectName: string;
  successMetricMode: 'autonomous_trial_save' | 'lead_conversion';
  budgetLimit: number;
  committedUnits: number;
  targetCount: number;
  registeredCount: number;
  startedCount: number;
  autonomousSaveCount: number;
  assistedSaveCount: number;
  leadReservationCount: number;
  unsettledPendingActions: number;
  hasActiveAnomaly: boolean;
  isHeldOrStopped: boolean;
  holdReason?: string;
}

export interface PortfolioNextRoundEvaluation {
  decisionKind:
    | 'continue_draft'
    | 'hold_and_inquire'
    | 'adjust_proposal'
    | 'pause_new_actions'
    | 'stop_completed'
    | 'escalate_human';
  selectedProjectCode: string | null;
  reason: string;
  stopCondition: string;
  rejectedAlternatives: Array<{ projectCode: string; reason: string; need?: '注册' | '提交' | '保存' }>;
  requiresHumanL3: boolean;
}

/**
 * Metric-mode-aware portfolio decision rule matching Airumo V5 priority.js semantics.
 * For `autonomous_trial_save` projects, lead reservations and assisted saves NEVER
 * count toward goal attainment or trigger resource concentration.
 */
export function evaluatePortfolioNextRound(input: {
  companyRemainingQuota: number;
  projects: readonly PortfolioProjectState[];
  anomalyRequiresPause?: boolean;
}): PortfolioNextRoundEvaluation {
  if (input.projects.length === 0) {
    return {
      decisionKind: 'stop_completed',
      selectedProjectCode: null,
      reason: '当前授权范围内无活跃项目',
      stopCondition: '无活跃项目可继续推进',
      rejectedAlternatives: [],
      requiresHumanL3: false,
    };
  }

  const metricProgress = (p: PortfolioProjectState) =>
    p.successMetricMode === 'autonomous_trial_save'
      ? p.autonomousSaveCount
      : p.leadReservationCount + p.autonomousSaveCount;

  if (input.projects.every((p) => metricProgress(p) >= p.targetCount)) {
    return {
      decisionKind: 'stop_completed',
      selectedProjectCode: null,
      reason: '全部授权项目已达成目标口径指标，停止新增投入',
      stopCondition: '目标全部达成',
      rejectedAlternatives: input.projects.map((p) => ({ projectCode: p.projectCode, reason: '已达标' })),
      requiresHumanL3: false,
    };
  }

  if (input.anomalyRequiresPause) {
    return {
      decisionKind: 'pause_new_actions',
      selectedProjectCode: null,
      reason: '观察窗出现未归因自主完成下降或代办激增异常，在授权内暂缓新增投放并发起内部取证',
      stopCondition: '待最小取证结果核实并进入下一复查窗',
      rejectedAlternatives: input.projects.map((p) => ({
        projectCode: p.projectCode,
        reason: '存在未归因异常，暂缓追加额度',
        need: p.successMetricMode === 'autonomous_trial_save' ? '保存' : undefined,
      })),
      requiresHumanL3: false,
    };
  }

  const eligible: PortfolioProjectState[] = [];
  const rejected: PortfolioNextRoundEvaluation['rejectedAlternatives'] = [];

  for (const p of input.projects) {
    const remaining = p.budgetLimit - p.committedUnits;
    if (p.isHeldOrStopped) {
      rejected.push({ projectCode: p.projectCode, reason: p.holdReason ?? '项目已暂停/停派' });
    } else if (p.unsettledPendingActions > 0) {
      rejected.push({ projectCode: p.projectCode, reason: `尚有 ${p.unsettledPendingActions} 笔已交接动作待独立核算` });
    } else if (p.hasActiveAnomaly) {
      rejected.push({
        projectCode: p.projectCode,
        reason: '项目存在活跃异常待核证',
        need: p.successMetricMode === 'autonomous_trial_save' ? '保存' : undefined,
      });
    } else if (metricProgress(p) >= p.targetCount) {
      rejected.push({ projectCode: p.projectCode, reason: '项目已达标，保留额度给未达标项目' });
    } else if (input.companyRemainingQuota <= 0 || remaining <= 0) {
      rejected.push({ projectCode: p.projectCode, reason: '公司或项目可用额度为零' });
    } else if (p.successMetricMode === 'autonomous_trial_save' && p.autonomousSaveCount === 0 && p.registeredCount > 0) {
      // Evidence gap: do NOT let lead_reservation or assisted_save masquerade as progress.
      rejected.push({
        projectCode: p.projectCode,
        reason: '仅有注册/预约/代办记录，缺少有效自主保存凭证，需先核实保存链路',
        need: '保存',
      });
    } else {
      eligible.push(p);
    }
  }

  if (eligible.length === 0) {
    const quotaZero = input.companyRemainingQuota <= 0;
    return {
      decisionKind: quotaZero ? 'escalate_human' : 'hold_and_inquire',
      selectedProjectCode: null,
      reason: quotaZero
        ? '公司总可用额度已耗尽，停止新增并提请负责人决定是否追加预算或结束'
        : '当前无满足证据与额度门槛的可投项目，保留额度并核实缺口',
      stopCondition: quotaZero ? '额度耗尽，等待人工 L3 决定' : '待缺证核实或下次观察窗到期',
      rejectedAlternatives: rejected,
      requiresHumanL3: quotaZero,
    };
  }

  // Sort eligible by verified metric progress DESC, then remaining gap DESC.
  // Detect strict ties on the last quota unit -> hold rather than arbitrary pick.
  const scored = [...eligible].sort((a, b) => {
    const scoreDiff = metricProgress(b) - metricProgress(a);
    if (scoreDiff !== 0) return scoreDiff;
    return (b.targetCount - metricProgress(b)) - (a.targetCount - metricProgress(a));
  });

  if (
    input.companyRemainingQuota === 1 &&
    scored.length >= 2 &&
    metricProgress(scored[0]!) === metricProgress(scored[1]!)
  ) {
    return {
      decisionKind: 'hold_and_inquire',
      selectedProjectCode: null,
      reason: `最后 1 份额度在「${scored[0]!.projectCode}」与「${scored[1]!.projectCode}」间平局，按规则保留额度避免武断倾注`,
      stopCondition: '需新证据打破平局或人工拍板',
      rejectedAlternatives: [
        ...rejected,
        ...scored.map((p) => ({ projectCode: p.projectCode, reason: '最后一份额度竞争平局，暂缓预占' })),
      ],
      requiresHumanL3: false,
    };
  }

  const chosen = scored[0]!;
  for (const other of scored.slice(1)) {
    rejected.push({
      projectCode: other.projectCode,
      reason: `本轮优先将唯一名额给「${chosen.projectCode}」（已验证指标 ${metricProgress(chosen)} vs ${metricProgress(other)}）`,
    });
  }

  return {
    decisionKind: 'continue_draft',
    selectedProjectCode: chosen.projectCode,
    reason: `选择「${chosen.projectName}」推进限额草稿送审（口径：${chosen.successMetricMode}，已验证成果 ${metricProgress(chosen)}/${chosen.targetCount}）`,
    stopCondition: '仅预占 1 份额度草稿送审；若出现撤证、停派或未结异常立即暂停',
    rejectedAlternatives: rejected,
    requiresHumanL3: false,
  };
}
