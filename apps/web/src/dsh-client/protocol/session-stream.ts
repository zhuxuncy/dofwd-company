/*
 * Adapted from dsh-api-session-controller/src/client/sessions/assistant-stream.ts and dsh-llm/src/assistant-stream.ts (0.2.2-rc.5).
 * MIT License — Copyright (c) 2026 DeepSeek. See LICENSE.DeepSeek.
 */
import type { Conversation, LiveAttempt, MessagePart } from '../types.ts';
import { array, integer, object, readPart, SessionGapError, string, tool } from './session-values.ts';

function start(value: Record<string, unknown>): LiveAttempt {
  return {
    id: string(value.attemptId, 'attemptId'),
    startedAfterSeq: integer(value.startedAfterSeq, 'startedAfterSeq', -1),
    turn: integer(value.turn, 'turn'),
    step: integer(value.step, 'step'),
    nextIndex: 0,
    blocks: new Map(),
    closed: new Set(),
    settlement: null,
  };
}

function applyChunk(
  blocks: Map<number, MessagePart | undefined>,
  closed: Set<number>,
  value: unknown,
): void {
  const chunk = object(value, 'assistant chunk');
  const kind = string(chunk.type, 'chunk.type');
  if (kind === 'finish' || kind === 'usage') return;
  const index = integer(chunk.index, 'chunk.index');
  if (closed.has(index)) return;
  const old = blocks.get(index);
  switch (kind) {
    case 'block-start':
      if (!blocks.has(index)) blocks.set(index, undefined);
      return;
    case 'block-end': {
      const part = readPart(chunk.block);
      blocks.set(index, part);
      closed.add(index);
      return;
    }
    case 'text-delta':
    case 'reasoning-delta': {
      const type = kind === 'text-delta' ? 'text' : 'reasoning';
      if (old && old.type !== type) {
        throw new SessionGapError('Assistant block type changed during streaming');
      }
      blocks.set(index, { type, text: (old?.text ?? '') + string(chunk.text, 'chunk.text') });
      return;
    }
    case 'tool-call-delta': {
      if (old && old.type !== 'tool') {
        throw new SessionGapError('Assistant tool block changed during streaming');
      }
      const id = string(chunk.id, 'chunk.id') || old?.id || '';
      const name = chunk.name === undefined ? (old?.name ?? '') : string(chunk.name, 'chunk.name');
      const args = (old?.arguments ?? '') + string(chunk.argumentsDelta, 'chunk.argumentsDelta');
      blocks.set(index, tool(id, name, args));
      return;
    }
    default:
      throw new Error(`Unsupported DSH stream chunk ${kind}`);
  }
}

function restoreAttempt(value: unknown): LiveAttempt {
  const raw = object(value, 'activeAttempt');
  const attempt = start(raw);
  const blocks = new Map<number, MessagePart | undefined>();
  const closed = new Set<number>();
  let count = 0;
  for (const item of array(raw.stream, 'activeAttempt.stream')) {
    const run = object(item, 'compact assistant stream record');
    if (run.type === 'chunk') {
      applyChunk(blocks, closed, run.chunk);
      count += 1;
      continue;
    }
    const types: Record<string, string> = {
      'text-chunks': 'text-delta',
      'reasoning-chunks': 'reasoning-delta',
      'tool-call-chunks': 'tool-call-delta',
    };
    const kind = string(run.type, 'stream record.type');
    const type = types[kind];
    if (!type) throw new Error(`Invalid DSH compact stream type ${kind}`);
    const members = array(kind === 'tool-call-chunks' ? run.args : run.texts, 'compact stream members');
    if (!members.length || array(run.dt, 'compact stream dt').length !== members.length - 1) {
      throw new Error('Invalid DSH compact stream run length');
    }
    const joined = members.map((part) => string(part, 'compact stream fragment')).join('');
    applyChunk(blocks, closed, {
      type,
      index: run.index,
      id: run.id,
      name: run.name,
      text: joined,
      argumentsDelta: joined,
    });
    count += members.length;
  }
  if (count !== integer(raw.nextIndex, 'activeAttempt.nextIndex')) {
    throw new SessionGapError('Assistant snapshot chunk count mismatch');
  }
  return { ...attempt, blocks, closed, nextIndex: count };
}

function publish(state: Conversation, attempt: LiveAttempt | null, revision: number): Conversation {
  const live =
    attempt && !attempt.settlement
      ? {
          id: attempt.id,
          role: 'assistant' as const,
          seq: null,
          turn: attempt.turn,
          step: attempt.step,
          parts: Array.from(attempt.blocks.values()).filter(
            (part): part is MessagePart => part !== undefined,
          ),
        }
      : null;
  return { ...state, revision, attempt, live };
}

export function restoreAssistant(state: Conversation, value: unknown): Conversation {
  const baseline = object(value, 'assistantStream baseline');
  return publish(
    state,
    baseline.activeAttempt === undefined ? null : restoreAttempt(baseline.activeAttempt),
    integer(baseline.revision, 'assistantStream.revision'),
  );
}

export function advanceAssistant(state: Conversation, value: unknown): Conversation {
  const frame = object(value, 'assistant-stream.frame');
  const revision = integer(frame.revision, 'assistant frame.revision');
  if (revision <= state.revision) return state;
  if (revision !== state.revision + 1) throw new SessionGapError('Skipped assistant stream revision');
  if (frame.type === 'start') {
    if (state.attempt) {
      throw new SessionGapError('Assistant attempt started before the previous attempt ended');
    }
    return publish(state, start(frame), revision);
  }
  if (frame.type !== 'chunk' && frame.type !== 'end') {
    throw new Error('Invalid DSH assistant frame.type');
  }
  const attempt = state.attempt;
  const id = string(frame.attemptId, 'frame.attemptId');
  if (!attempt) return { ...state, revision };
  if (id !== attempt.id || integer(frame.index, 'frame.index') !== attempt.nextIndex) {
    throw new SessionGapError('Assistant attempt or chunk index mismatch');
  }
  if (frame.type === 'chunk') {
    const blocks = new Map(attempt.blocks);
    const closed = new Set(attempt.closed);
    applyChunk(blocks, closed, frame.chunk);
    return publish(state, { ...attempt, blocks, closed, nextIndex: attempt.nextIndex + 1 }, revision);
  }
  const outcome = object(frame.outcome, 'assistant outcome');
  if (outcome.kind === 'committed') {
    if (
      !attempt.settlement ||
      outcome.seq !== attempt.settlement.seq ||
      outcome.eventType !== attempt.settlement.kind
    ) {
      throw new SessionGapError('Assistant end references a missing durable settlement');
    }
  } else if (outcome.kind !== 'abandoned' || attempt.settlement) {
    throw new SessionGapError('Invalid terminal assistant outcome');
  }
  return publish(state, null, revision);
}
