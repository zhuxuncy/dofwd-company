import { createHash } from 'node:crypto';
import type { CampaignStatus, ReviewDecision } from '@dofwd-company/contracts';
import { areActorsRelated, type RuleActor } from './control-rules.js';

export const MIN_SUBSTANTIVE_REVISION_CHARS = 20;

export function computeCopyHash(headline: string, body: string): string {
  const normalized = `${headline}\n${body}`.replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(normalized).digest('hex');
}

export function evaluateRevisionSubstantiveness(input: {
  newHeadline: string;
  newBody: string;
  lastRejectedCopyHash: string | null;
}): { ok: boolean; hash: string; reason?: string } {
  const compactLen = `${input.newHeadline}${input.newBody}`.replace(/\s+/g, '').length;
  const hash = computeCopyHash(input.newHeadline, input.newBody);

  if (compactLen < MIN_SUBSTANTIVE_REVISION_CHARS) {
    return {
      ok: false,
      hash,
      reason: `修订文案实质内容过短（当前 ${compactLen} 字，至少需要 ${MIN_SUBSTANTIVE_REVISION_CHARS} 个非空白字符）`,
    };
  }
  if (input.lastRejectedCopyHash && hash === input.lastRejectedCopyHash) {
    return {
      ok: false,
      hash,
      reason: '修订文案与上次被否决版本完全一致，请完成实质性修改后再提审',
    };
  }
  return { ok: true, hash };
}

export interface ReviewEvaluationResult {
  ok: boolean;
  code?: 'FORBIDDEN' | 'RECUSAL_CONFLICT' | 'CONFLICT';
  reason?: string;
}

/**
 * Enforces A09 independent review governance:
 * 1) AI agents may only leave `advisory_only` opinions and never approve or reject.
 * 2) Reviewers related to any author (self, same principalKey, alias link) must recuse.
 * 3) Reassigning to a new reviewer never clears an active veto before a new revision.
 */
export function evaluateReviewSubmission(input: {
  reviewerActor: RuleActor;
  authorActorIds: readonly string[];
  actors: readonly RuleActor[];
  decision: ReviewDecision;
  vetoActive: boolean;
  revisionNo: number;
  lastRejectedRevisionNo: number;
}): ReviewEvaluationResult {
  if (input.reviewerActor.kind === 'ai_agent' && input.decision !== 'advisory_only') {
    return {
      ok: false,
      code: 'FORBIDDEN',
      reason: 'AI 代理仅可提交 advisory_only 辅助建议，无权批准或否决正式发布',
    };
  }

  if (input.decision !== 'advisory_only') {
    const related = input.authorActorIds.some((authorId) =>
      areActorsRelated(input.actors, input.reviewerActor.id, authorId),
    );
    if (related) {
      return {
        ok: false,
        code: 'RECUSAL_CONFLICT',
        reason: `审查主体「${input.reviewerActor.displayName}」与本活动创作参与方存在同源或关联关系，必须回避`,
      };
    }
  }

  if (
    input.decision === 'approved' &&
    input.vetoActive &&
    input.revisionNo <= input.lastRejectedRevisionNo
  ) {
    return {
      ok: false,
      code: 'CONFLICT',
      reason: '当前版本存在有效否决（veto_active），改派审查人不得解除否决，须先提交实质修订稿',
    };
  }

  return { ok: true };
}

export function evaluatePublishEligibility(input: {
  status: CampaignStatus;
  vetoActive: boolean;
  hasRevokedEvidence: boolean;
  activeStopReason: string | null;
}): { ok: boolean; code?: 'EMERGENCY_STOPPED' | 'CONFLICT'; reason?: string } {
  if (input.activeStopReason) {
    return {
      ok: false,
      code: 'EMERGENCY_STOPPED',
      reason: `当前范围处于紧急停派/接管状态，禁止发布：${input.activeStopReason}`,
    };
  }
  if (input.hasRevokedEvidence) {
    return {
      ok: false,
      code: 'CONFLICT',
      reason: '活动引用了已撤回的产品证据，已禁止发布，请修订并移除失效引用',
    };
  }
  if (input.vetoActive) {
    return {
      ok: false,
      code: 'CONFLICT',
      reason: '活动仍处于否决保留状态，禁止发布',
    };
  }
  if (input.status !== 'approved') {
    return {
      ok: false,
      code: 'CONFLICT',
      reason: `当前状态 ${input.status} 尚未通过独立审核批准，禁止发布`,
    };
  }
  return { ok: true };
}

export function evaluateLedgerRecusal(input: {
  accountantActor: RuleActor;
  involvedActorIds: readonly string[];
  actors: readonly RuleActor[];
}): { ok: boolean; reason?: string } {
  const conflicted = input.involvedActorIds.some((actorId) =>
    areActorsRelated(input.actors, input.accountantActor.id, actorId),
  );
  if (conflicted) {
    return {
      ok: false,
      reason: `核算主体「${input.accountantActor.displayName}」与本活动创作或发布方存在同源或关联关系，不得自记收益`,
    };
  }
  return { ok: true };
}

export function computeNetValueUnits(spendUnits: number, attributedConversions: number): number {
  return attributedConversions * 10 - spendUnits;
}
