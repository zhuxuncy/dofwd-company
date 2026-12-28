import type { EnterprisePermission, MembershipRole, ReviewDecision } from '@dofwd-company/contracts';

export interface AssignmentCandidate {
  userId: string;
  role: MembershipRole | string;
  permissions: readonly EnterprisePermission[];
}

export type RuleCheckResult =
  | { ok: true }
  | { ok: false; code: 'NOT_FOUND' | 'FORBIDDEN' | 'RECUSAL_CONFLICT'; message: string };

/**
 * Pure validation for assigning execution owner (`assignee`) and independent reviewer (`reviewer`)
 * to a marketing campaign.
 */
export function evaluateCampaignAssignmentInput(input: {
  assigneeUserId?: string | null;
  reviewerUserId?: string | null;
  assignee?: AssignmentCandidate | null;
  reviewer?: AssignmentCandidate | null;
  dualReviewEnabled: boolean;
  formalMemberCount: number;
}): RuleCheckResult {
  if (input.assigneeUserId) {
    if (!input.assignee) {
      return { ok: false, code: 'NOT_FOUND', message: '指定的执行跟进人不在当前公司成员名单中' };
    }
    if (!input.assignee.permissions.includes('campaign:create')) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        message: '指定的执行跟进人缺少「写稿与配图（campaign:create）」权限',
      };
    }
  }

  if (input.reviewerUserId) {
    if (!input.reviewer) {
      return { ok: false, code: 'NOT_FOUND', message: '指定的独立审校人不在当前公司成员名单中' };
    }
    if (!input.reviewer.permissions.includes('campaign:review')) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        message: '指定的独立审校人缺少「审稿与发布（campaign:review）」权限',
      };
    }
  }

  if (
    input.dualReviewEnabled &&
    input.formalMemberCount >= 2 &&
    input.assigneeUserId &&
    input.reviewerUserId &&
    input.assigneeUserId === input.reviewerUserId
  ) {
    return {
      ok: false,
      code: 'RECUSAL_CONFLICT',
      message: '多人双人复核已开启，执行跟进人与独立审校人不能为同一人',
    };
  }

  return { ok: true };
}

/**
 * Plan A review authority rule:
 * 1. When a campaign explicitly designates a `reviewerUserId`, only that reviewer OR the enterprise `owner`
 *    may submit a review verdict (others receive 403).
 * 2. When `dualReviewEnabled` is on and the company has >= 2 formal members, approving a campaign by its
 *    creator OR assigned executor is strictly blocked (409 RECUSAL_CONFLICT) — including for owners.
 */
export function evaluateHumanReviewAuthority(input: {
  callerUserId: string;
  callerRole: MembershipRole | string;
  reviewerUserId: string | null;
  createdByUserId: string;
  assigneeUserId: string | null;
  decision: ReviewDecision;
  dualReviewEnabled: boolean;
  formalMemberCount: number;
}): RuleCheckResult {
  if (
    input.reviewerUserId &&
    input.callerUserId !== input.reviewerUserId &&
    input.callerRole !== 'owner'
  ) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      message: '该活动已指派专属独立审校人，请由指定审校人审校，或由公司负责人改派/代审',
    };
  }

  if (
    input.decision === 'approved' &&
    input.dualReviewEnabled &&
    input.formalMemberCount >= 2 &&
    (input.callerUserId === input.createdByUserId ||
      (input.assigneeUserId !== null && input.callerUserId === input.assigneeUserId))
  ) {
    return {
      ok: false,
      code: 'RECUSAL_CONFLICT',
      message: '当前公司已开启多人双人复核，活动发起人或执行跟进人不能自己审核通过',
    };
  }

  return { ok: true };
}

/**
 * Single-owner guard against accidental AI overwrite in group channels (REQ-043).
 * Only the primary owner (`assigneeUserId ?? createdByUserId`), the designated reviewer during
 * a rejection-driven revision, or an enterprise `owner`/`admin` may trigger AI overwrite of an
 * existing campaign's formal deliverable.
 */
export function evaluateCampaignEditAuthority(input: {
  callerUserId: string;
  callerRole: MembershipRole | string;
  createdByUserId: string;
  assigneeUserId: string | null;
  reviewerUserId: string | null;
  isRejectionRevision?: boolean;
}): RuleCheckResult {
  if (input.callerRole === 'owner' || input.callerRole === 'admin') {
    return { ok: true };
  }
  const primaryOwnerUserId = input.assigneeUserId ?? input.createdByUserId;
  if (input.callerUserId === primaryOwnerUserId) {
    return { ok: true };
  }
  if (
    input.isRejectionRevision &&
    input.reviewerUserId &&
    input.callerUserId === input.reviewerUserId
  ) {
    return { ok: true };
  }
  return {
    ok: false,
    code: 'FORBIDDEN',
    message:
      '仅该活动主责人（或审校打回时的指定审校人、负责人/管理员）可驱动 AI 覆盖正式版本；你可以在群内留言提建议',
  };
}
