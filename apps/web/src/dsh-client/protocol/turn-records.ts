import type { AnsweredQuestion, PresentedFile, TurnRecord } from '../types.ts';
import { record } from './commands.ts';

export function jsonObject(text?: string): Record<string, unknown> | undefined {
  if (!text) return undefined;
  try {
    return record(JSON.parse(text));
  } catch {
    return undefined;
  }
}

export function questionAnswers(questions: unknown, result: unknown): AnsweredQuestion[] | undefined {
  const payload = record(result);
  const answers = payload?.answers;
  if (
    payload?.pending === true ||
    !Array.isArray(answers) ||
    !Array.isArray(questions) ||
    !questions.length ||
    answers.length !== questions.length
  ) {
    return undefined;
  }
  const byId = new Map<string, string[]>();
  for (const item of answers) {
    const answer = record(item);
    if (
      typeof answer?.id !== 'string' ||
      !Array.isArray(answer.selected) ||
      !answer.selected.every((s): s is string => typeof s === 'string') ||
      (answer.custom !== undefined && typeof answer.custom !== 'string') ||
      byId.has(answer.id)
    ) {
      return undefined;
    }
    byId.set(answer.id, [...answer.selected, ...(answer.custom?.trim() ? [answer.custom] : [])]);
  }
  const pairs: AnsweredQuestion[] = [];
  for (const item of questions) {
    const q = record(item);
    if (typeof q?.id !== 'string' || typeof q.question !== 'string' || !q.question.trim()) {
      return undefined;
    }
    const values = byId.get(q.id);
    if (!values) return undefined;
    pairs.push({ question: q.question, values });
    byId.delete(q.id);
  }
  return pairs;
}

interface Event {
  type: string;
  seq: number;
  data: unknown;
  timestampMs?: number;
}

export function turnRecord({ type, seq, data, timestampMs }: Event): TurnRecord | undefined {
  const fields = record(data);
  if (!fields) return undefined;
  const turn = fields.turn;
  if (type === 'compaction/end') {
    const summary = typeof fields.summary === 'string' && fields.summary.trim() ? fields.summary.trim() : undefined;
    return { kind: 'compacted', seq, timestampMs, summary };
  }
  if (type === 'command/done') {
    const result = record(fields.result);
    const text = typeof result?.text === 'string' ? result.text.trim() : '';
    if (result?.kind === 'success' && (fields.sourceEventSeq !== undefined || text.toLowerCase().startsWith('compacted '))) {
      return { kind: 'compacted', seq, timestampMs, summary: text || undefined };
    }
  }
  if (type === 'approval/asked' && typeof fields.id === 'string' && typeof fields.toolName === 'string') {
    const reason = typeof fields.reason === 'string' ? fields.reason.split('\n')[0] : undefined;
    return { kind: 'asked', seq, id: fields.id, toolName: fields.toolName, reason };
  }
  if (type === 'approval/decided' && typeof fields.id === 'string') {
    const outcome = fields.outcome;
    if (
      outcome === 'allowed-once' ||
      outcome === 'rejected' ||
      outcome === 'cancelled' ||
      outcome === 'unavailable'
    ) {
      return { kind: 'decided', seq, id: fields.id, outcome };
    }
  }
  if (
    type === 'tool/ptc-dispatch' &&
    fields.name === 'ask_user_question' &&
    !fields.isError &&
    Array.isArray(fields.content)
  ) {
    const block = record(fields.content[0]);
    const questions =
      block?.type === 'text' && typeof block.text === 'string'
        ? questionAnswers(record(fields.arguments)?.questions, jsonObject(block.text))
        : undefined;
    if (questions) return { kind: 'answer', seq, questions };
  }
  if (typeof turn !== 'number' || !Number.isSafeInteger(turn) || turn < 1) return undefined;
  if (type === 'turn/start') return { kind: 'start', seq, turn, timestampMs };
  if (type === 'turn/end') {
    const reason = record(fields.reason);
    const detail = reason?.kind === 'error' ? record(reason.error)?.message : undefined;
    return {
      kind: 'end',
      seq,
      turn,
      timestampMs,
      reason: typeof reason?.kind === 'string' ? reason.kind : 'unspecified',
      ...(typeof detail === 'string' && detail.trim() && { errorMessage: detail.trim() }),
    };
  }
  if (type === 'deliverables/presented' && typeof fields.callId === 'string' && Array.isArray(fields.files)) {
    const files: PresentedFile[] = [];
    for (const item of fields.files) {
      const file = record(item);
      if (
        typeof file?.path === 'string' &&
        file.path.trim() &&
        (file.description === undefined || typeof file.description === 'string')
      ) {
        files.push({ path: file.path, description: file.description });
      }
    }
    if (files.length) return { kind: 'files', seq, turn, files };
  }
  return undefined;
}
