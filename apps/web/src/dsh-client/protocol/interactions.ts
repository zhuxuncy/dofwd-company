/*
 * Adapted from @deepseek-ai dsh-api-gateway/src/stream-protocol.ts, dsh-user-approval/src/types.ts and dsh-user-questions/src/types.ts (0.2.2-rc.5).
 * MIT License — Copyright (c) 2026 DeepSeek. See LICENSE.DeepSeek.
 */
import type { EnterpriseDshTransport } from '../transport.ts';

type ReplyTransport = Pick<EnterpriseDshTransport, 'rpc' | 'clientId'>;

export interface UserQuestion {
  id: string;
  question: string;
  detail?: string;
  header?: string;
  options?: readonly { label: string; description?: string }[];
  multiSelect?: boolean;
  intent?:
    | { kind: 'plan-review'; approve: string }
    | { kind: 'approval'; approve: string; reject: string; always?: string };
}

export interface QuestionAnswer {
  id: string;
  selected: readonly string[];
  custom?: string;
}

interface InteractionIdentity {
  id: string;
  sessionId: string;
  clientId: string;
  callId?: string;
}

export type ApprovalInteraction = InteractionIdentity & {
  kind: 'approval';
  channel: 'waterfall';
  eventId: string;
  toolName: string;
  reason?: string;
  displayReason?: Record<string, string>;
};

export type QuestionInteraction = InteractionIdentity & {
  kind: 'question';
  questions: readonly UserQuestion[];
  timed: boolean;
} & (
    | { channel: 'waterfall'; eventId: string }
    | { channel: 'continued'; eventId: null; callId: string }
  );

export type PendingInteraction = ApprovalInteraction | QuestionInteraction;

function isRec(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyStr(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isQuestion(value: unknown): value is UserQuestion {
  return (
    isRec(value) &&
    isNonEmptyStr(value.id) &&
    isNonEmptyStr(value.question) &&
    (value.multiSelect === undefined || typeof value.multiSelect === 'boolean') &&
    (value.header === undefined || typeof value.header === 'string') &&
    (value.detail === undefined || typeof value.detail === 'string') &&
    (value.intent === undefined ||
      (isRec(value.intent) &&
        isNonEmptyStr(value.intent.approve) &&
        (value.intent.kind === 'plan-review' ||
          (value.intent.kind === 'approval' &&
            isNonEmptyStr(value.intent.reject) &&
            (value.intent.always === undefined || isNonEmptyStr(value.intent.always)))))) &&
    (value.options === undefined ||
      (Array.isArray(value.options) &&
        value.options.every(
          (option) =>
            isRec(option) &&
            isNonEmptyStr(option.label) &&
            (option.description === undefined || typeof option.description === 'string'),
        )))
  );
}

function readQuestions(value: unknown, blocking = false): readonly UserQuestion[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    !value.every(isQuestion) ||
    new Set(value.map((q) => q.id)).size !== value.length
  ) {
    throw new Error('Invalid DSH user-questions/request field: questions');
  }
  for (const q of value) {
    if (q.intent?.kind !== 'approval') continue;
    const labels = [q.intent.approve, q.intent.reject, ...(q.intent.always ? [q.intent.always] : [])];
    if (
      !blocking ||
      value.length !== 1 ||
      q.multiSelect ||
      !q.detail?.trim() ||
      new Set(labels).size !== labels.length ||
      q.options?.length !== labels.length ||
      labels.some((label) => !q.options?.some((option) => option.label === label))
    ) {
      throw new Error('Invalid DSH user-questions/request field: approval');
    }
  }
  return value;
}

function callKey(sessionId: string, callId: string): string {
  return JSON.stringify([sessionId, callId]);
}

export function readInteraction(frame: unknown, clientId: string | null): PendingInteraction | null {
  if (
    !clientId ||
    !isRec(frame) ||
    frame.type !== 'waterfall' ||
    (frame.event !== 'approval/request' && frame.event !== 'user-questions/request')
  ) {
    return null;
  }
  const { eventId, agentId: sessionId, request } = frame;
  if (!isNonEmptyStr(eventId) || !isNonEmptyStr(sessionId) || !isRec(request)) {
    throw new Error('Invalid DSH waterfall identity or request.');
  }
  const identity = { id: eventId, eventId, sessionId, clientId };
  if (frame.event === 'approval/request') {
    if (!isNonEmptyStr(request.toolName)) {
      throw new Error('Invalid DSH approval/request field: toolName');
    }
    const displayReason = request.displayReason;
    return {
      ...identity,
      kind: 'approval',
      channel: 'waterfall',
      toolName: request.toolName,
      ...(isNonEmptyStr(request.callId) && { callId: request.callId }),
      ...(isNonEmptyStr(request.reason) && { reason: request.reason }),
      ...(isRec(displayReason) &&
        typeof displayReason.en === 'string' &&
        Object.values(displayReason).every((v) => typeof v === 'string') && {
          displayReason: displayReason as Record<string, string>,
        }),
    };
  }
  const wait = request.wait;
  if (
    wait !== undefined &&
    (!isRec(wait) || !isNonEmptyStr(wait.callId) || (wait.timed !== undefined && typeof wait.timed !== 'boolean'))
  ) {
    throw new Error('Invalid DSH user-questions/request field: wait');
  }
  const callId = isRec(wait) && isNonEmptyStr(wait.callId) ? wait.callId : undefined;
  return {
    ...identity,
    kind: 'question',
    channel: 'waterfall',
    questions: readQuestions(request.questions, wait === undefined),
    ...(callId && { id: callKey(sessionId, callId), callId }),
    timed: isRec(wait) && wait.timed === true,
  };
}

export function reduceInteractionFrame(
  current: readonly PendingInteraction[],
  frame: unknown,
  clientId: string | null,
): PendingInteraction[] {
  const live = current.filter((item) => item.clientId === clientId);
  if (isRec(frame) && frame.type === 'cancel') {
    return live.filter((item) => item.eventId !== frame.eventId);
  }
  const item = readInteraction(frame, clientId);
  return item ? mergeInteractions(live, [item]) : live;
}

export function mergeInteractions(
  current: readonly PendingInteraction[],
  incoming: readonly PendingInteraction[],
  projectedSession?: string,
): PendingInteraction[] {
  const next = new Map(incoming.map((item) => [item.id, item]));
  const ordered: PendingInteraction[] = [];
  for (const previous of current) {
    const replacement = next.get(previous.id);
    if (replacement) {
      ordered.push(replacement);
      next.delete(previous.id);
    } else if (previous.channel !== 'continued' || previous.sessionId !== projectedSession) {
      ordered.push(previous);
    }
  }
  return [...ordered, ...next.values()];
}

export function pendingFromProjection(
  sessionId: string,
  projection: unknown,
  clientId: string | null,
  inbox?: unknown,
): QuestionInteraction[] {
  if (!clientId || !isRec(projection) || !Array.isArray(projection.active)) return [];
  const queued = new Set<string>();
  if (isRec(inbox)) {
    for (const queue of [inbox['next-step'], inbox['next-turn']]) {
      if (!Array.isArray(queue)) continue;
      for (const message of queue) {
        const source = isRec(message) ? message.source : null;
        if (isRec(source) && source.kind === 'user-question-reply' && isNonEmptyStr(source.callId)) {
          queued.add(source.callId);
        }
      }
    }
  }
  return projection.active.flatMap((row) => {
    if (!isRec(row) || row.state !== 'continued' || !isNonEmptyStr(row.callId) || queued.has(row.callId)) {
      return [];
    }
    return [
      {
        kind: 'question' as const,
        channel: 'continued' as const,
        id: callKey(sessionId, row.callId),
        clientId,
        sessionId,
        callId: row.callId,
        eventId: null,
        questions: readQuestions(row.questions),
        timed: false,
      },
    ];
  });
}

function requireCurrentClient(transport: ReplyTransport, item: PendingInteraction): void {
  if (!transport.clientId || item.clientId !== transport.clientId) {
    throw new Error('交互连接已变更，请等待会话恢复。');
  }
}

async function waterfallResult(
  transport: ReplyTransport,
  item: PendingInteraction,
  outcome: Record<string, unknown>,
): Promise<void> {
  requireCurrentClient(transport, item);
  if (item.channel !== 'waterfall') throw new Error('该前台交互已结束。');
  await transport.rpc('$events/result', { clientId: item.clientId, eventId: item.eventId, outcome });
}

export async function respondApproval(
  transport: ReplyTransport,
  item: PendingInteraction,
  allow: boolean,
): Promise<void> {
  if (item.kind !== 'approval') throw new Error('此操作需要当前审批决定。');
  await waterfallResult(transport, item, {
    kind: 'result',
    value: allow ? 'allowed-once' : 'rejected',
  });
}

function validateAnswers(asked: readonly UserQuestion[], answers: readonly QuestionAnswer[]): void {
  if (!Array.isArray(answers) || answers.length !== asked.length) {
    throw new Error('请为每个问题提供一项回答。');
  }
  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  for (const q of asked) {
    const answer = byId.get(q.id);
    if (
      !answer ||
      !Array.isArray(answer.selected) ||
      !answer.selected.every(isNonEmptyStr) ||
      (answer.custom !== undefined && typeof answer.custom !== 'string') ||
      new Set(answer.selected).size !== answer.selected.length ||
      answer.selected.some((label: string) => !q.options?.some((option) => option.label === label)) ||
      (q.intent?.kind === 'approval' && (answer.selected.length !== 1 || Boolean(answer.custom))) ||
      (!q.multiSelect && answer.selected.length + Number(Boolean(answer.custom?.trim())) > 1)
    ) {
      throw new Error('回答与所提问题的编号或选项不匹配。');
    }
  }
}

export async function respondUserQuestion(
  transport: ReplyTransport,
  item: PendingInteraction,
  answers: readonly QuestionAnswer[],
): Promise<void> {
  if (item.kind !== 'question') throw new Error('此操作需要当前追问。');
  requireCurrentClient(transport, item);
  validateAnswers(item.questions, answers);
  if (item.channel === 'continued') {
    const accepted = await transport.rpc<unknown>('userQuestions/answer', {
      agentId: item.sessionId,
      callId: item.callId,
      answer: { answers },
    });
    if (accepted !== true) throw new Error('追问已失效，答案未提交。');
    return;
  }
  await waterfallResult(transport, item, { kind: 'result', value: { answers } });
}
