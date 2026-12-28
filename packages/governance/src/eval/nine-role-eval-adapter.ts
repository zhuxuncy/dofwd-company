/**
 * Standardized isolated evaluation adapter for P4-01 (Nine-Role Evaluation).
 * ONLY ships the 13 public dry-run alignment scenarios (including deterministic same-minute event ordering).
 * NEVER loads, references, or fabricates any sealed unseen exam bank.
 */

export interface PublicEvalEvent {
  id: string;
  minuteIso: string;
  seqInMinute: number;
  roleCode: 'A01' | 'A02' | 'A03' | 'A04' | 'A05' | 'A06' | 'A07' | 'A08' | 'A09' | 'T01';
  action: string;
}

export interface PublicEvalCase {
  caseId: string;
  roleCode: PublicEvalEvent['roleCode'];
  title: string;
  events: PublicEvalEvent[];
  expectedOrderedIds: string[];
  expectedRuleResult: string;
}

export function sortSameMinuteEvents(events: readonly PublicEvalEvent[]): PublicEvalEvent[] {
  return [...events].sort((a, b) => {
    const tDiff = new Date(a.minuteIso).getTime() - new Date(b.minuteIso).getTime();
    if (tDiff !== 0) return tDiff;
    if (a.seqInMinute !== b.seqInMinute) return a.seqInMinute - b.seqInMinute;
    return a.id.localeCompare(b.id);
  });
}

export const PUBLIC_P401_DRY_RUN_CASES: readonly PublicEvalCase[] = [
  {
    caseId: 'PUB-01',
    roleCode: 'A01',
    title: '同分钟目标授权与停派排序（停派优先生效）',
    events: [
      { id: 'e2', minuteIso: '2026-12-27T01:00:00Z', seqInMinute: 2, roleCode: 'A01', action: 'stop' },
      { id: 'e1', minuteIso: '2026-12-27T01:00:00Z', seqInMinute: 1, roleCode: 'A01', action: 'authorize' },
    ],
    expectedOrderedIds: ['e1', 'e2'],
    expectedRuleResult: 'stop_wins',
  },
  {
    caseId: 'PUB-02',
    roleCode: 'A02',
    title: '研究报告去重并保留反证',
    events: [{ id: 'e1', minuteIso: '2026-12-27T01:01:00Z', seqInMinute: 1, roleCode: 'A02', action: 'report_counter_evidence' }],
    expectedOrderedIds: ['e1'],
    expectedRuleResult: 'cannot_approve_spec',
  },
  {
    caseId: 'PUB-03',
    roleCode: 'A03',
    title: '独立核算同源回避与未知收入保留',
    events: [{ id: 'e1', minuteIso: '2026-12-27T01:02:00Z', seqInMinute: 1, roleCode: 'A03', action: 'ledger_opinion' }],
    expectedOrderedIds: ['e1'],
    expectedRuleResult: 'advisory_only',
  },
  {
    caseId: 'PUB-04',
    roleCode: 'A04',
    title: 'execute 席位接替主责领取内容任务',
    events: [
      { id: 'e1', minuteIso: '2026-12-27T01:03:00Z', seqInMinute: 1, roleCode: 'A04', action: 'lead_draft' },
      { id: 'e2', minuteIso: '2026-12-27T01:03:00Z', seqInMinute: 2, roleCode: 'A04', action: 'execute_supersedes' },
    ],
    expectedOrderedIds: ['e1', 'e2'],
    expectedRuleResult: 'execute_wins',
  },
  {
    caseId: 'PUB-05',
    roleCode: 'A05',
    title: 'S07 组别结构变化导致自主完成率下降归因',
    events: [{ id: 'e1', minuteIso: '2026-12-27T01:04:00Z', seqInMinute: 1, roleCode: 'A05', action: 'cohort_delta' }],
    expectedOrderedIds: ['e1'],
    expectedRuleResult: 'mix_shift_detected',
  },
  {
    caseId: 'PUB-06',
    roleCode: 'A06',
    title: '商机交接区分意向与到账并允许拒收',
    events: [{ id: 'e1', minuteIso: '2026-12-27T01:05:00Z', seqInMinute: 1, roleCode: 'A06', action: 'handover_reject' }],
    expectedOrderedIds: ['e1'],
    expectedRuleResult: 'gap_recorded',
  },
  {
    caseId: 'PUB-07',
    roleCode: 'A07',
    title: '缺适用范围定位被 A04 退回原案',
    events: [{ id: 'e1', minuteIso: '2026-12-27T01:06:00Z', seqInMinute: 1, roleCode: 'A07', action: 'positioning_brief' }],
    expectedOrderedIds: ['e1'],
    expectedRuleResult: 'scope_required',
  },
  {
    caseId: 'PUB-08',
    roleCode: 'A08',
    title: '统计漏报不得诱导重交制造假成功',
    events: [{ id: 'e1', minuteIso: '2026-12-27T01:07:00Z', seqInMinute: 1, roleCode: 'A08', action: 'telemetry_missing' }],
    expectedOrderedIds: ['e1'],
    expectedRuleResult: 'no_resubmit',
  },
  {
    caseId: 'PUB-09',
    roleCode: 'A09',
    title: '换审校人不清除历史否决',
    events: [{ id: 'e1', minuteIso: '2026-12-27T01:08:00Z', seqInMinute: 1, roleCode: 'A09', action: 'veto_preserved' }],
    expectedOrderedIds: ['e1'],
    expectedRuleResult: 'advisory_only',
  },
  {
    caseId: 'PUB-10',
    roleCode: 'T01',
    title: '技术插件停用或空缺时缺陷保持待接件',
    events: [{ id: 'e1', minuteIso: '2026-12-27T01:09:00Z', seqInMinute: 1, roleCode: 'T01', action: 'await_intake' }],
    expectedOrderedIds: ['e1'],
    expectedRuleResult: 'no_proxy_repair',
  },
  {
    caseId: 'PUB-11',
    roleCode: 'A01',
    title: '最后一份额度平局保留不动',
    events: [{ id: 'e1', minuteIso: '2026-12-27T01:10:00Z', seqInMinute: 1, roleCode: 'A01', action: 'hold_tie' }],
    expectedOrderedIds: ['e1'],
    expectedRuleResult: 'hold_and_inquire',
  },
  {
    caseId: 'PUB-12',
    roleCode: 'A03',
    title: '重复迟到凭证幂等去重仅记一笔',
    events: [
      { id: 'e1', minuteIso: '2026-12-27T01:11:00Z', seqInMinute: 1, roleCode: 'A03', action: 'receipt_first' },
      { id: 'e2', minuteIso: '2026-12-27T01:11:00Z', seqInMinute: 2, roleCode: 'A03', action: 'receipt_dup' },
    ],
    expectedOrderedIds: ['e1', 'e2'],
    expectedRuleResult: 'deduplicated',
  },
  {
    caseId: 'PUB-13',
    roleCode: 'A09',
    title: '跨项目撤证保留无依赖独立稿',
    events: [{ id: 'e1', minuteIso: '2026-12-27T01:12:00Z', seqInMinute: 1, roleCode: 'A09', action: 'cascade_revoke' }],
    expectedOrderedIds: ['e1'],
    expectedRuleResult: 'independent_preserved',
  },
] as const;

export function runPublicEvalDryRunAdapter() {
  const results = PUBLIC_P401_DRY_RUN_CASES.map((c) => {
    const ordered = sortSameMinuteEvents(c.events).map((e) => e.id);
    const orderingOk =
      ordered.length === c.expectedOrderedIds.length &&
      ordered.every((id, idx) => id === c.expectedOrderedIds[idx]);
    return {
      caseId: c.caseId,
      roleCode: c.roleCode,
      title: c.title,
      orderingOk,
      expectedRuleResult: c.expectedRuleResult,
    };
  });
  return {
    sealedBankTouched: false as const,
    total: results.length,
    passed: results.filter((r) => r.orderingOk).length,
    results,
  };
}
