/*
 * Adapted from dsh-session/src/types.ts and dsh-api-session-controller/src/history.ts (0.2.2-rc.5).
 * MIT License — Copyright (c) 2026 DeepSeek. See LICENSE.DeepSeek.
 */
import type { Conversation, ConversationMessage, DisplayPart, MessagePart, ToolPart } from '../types.ts';
import { record } from './commands.ts';
import { collaborationNotice } from './collaboration-notice.ts';
import { array, bool, integer, object, readModel, readPart, SessionGapError, string, tool } from './session-values.ts';
import { jsonObject, questionAnswers, turnRecord } from './turn-records.ts';

interface EventView {
  seq: number;
  timestampMs: number;
  type: string;
  data: unknown;
  appended: boolean;
}

export function readEvent(value: unknown): EventView {
  const wrapper = object(value, 'journal record');
  if (wrapper.type !== 'event') throw new Error('Invalid DSH journal record.type');
  const event = object(wrapper.event, 'journal event');
  const timestampMs = integer(event.time, 'event.time', Number.MIN_SAFE_INTEGER);
  const type = string(event.type, 'event.type');
  if (!Object.hasOwn(event, 'data')) throw new Error('Missing DSH event.data');
  return {
    seq: integer(event.seq, 'event.seq'),
    timestampMs,
    type,
    data: event.data,
    appended: event.surfaceOp === 'append',
  };
}

function parts(value: unknown): MessagePart[] {
  return array(value, 'message.content')
    .map(readPart)
    .filter((part): part is MessagePart => part !== undefined);
}

function snapshotSections(source: Record<string, unknown> | undefined) {
  if (source?.form !== 'snapshot' || !Array.isArray(source.sections)) return [];
  const sections: { name: string; text: string }[] = [];
  for (const item of source.sections) {
    const section = record(item);
    if (typeof section?.name !== 'string' || !section.name || typeof section.text !== 'string') return [];
    sections.push({ name: section.name, text: section.text });
  }
  return sections;
}

function inputMessage(data: Record<string, unknown>, { seq, timestampMs }: EventView): ConversationMessage | null {
  if (data.role !== 'user') throw new Error('Invalid DSH user/message message.role');
  const id = string(data.id, 'message.id');
  const source = record(data.source);
  if (
    source?.kind === 'runtime-context' ||
    source?.kind === 'time-context' ||
    source?.kind === 'skill-catalog'
  ) {
    return null;
  }
  if (source?.kind === 'user') {
    return { id, seq, timestampMs, role: 'user', parts: parts(data.content) };
  }
  if (
    source?.kind === 'user-question-reply' &&
    source.outcome === 'answered' &&
    typeof source.callId === 'string'
  ) {
    const content = parts(data.content);
    const text = content.find((part) => part.type === 'text');
    const payload = text && 'text' in text ? jsonObject(text.text) : undefined;
    const questions = questionAnswers(payload?.questions, payload);
    return questions
      ? { id, seq, timestampMs, role: 'user', parts: [], questions }
      : { id, seq, timestampMs, role: 'context', sourceKind: 'user-question-reply', parts: [], sections: [] };
  }
  const sections = snapshotSections(source);
  const content = sections.length ? [] : parts(data.content);
  const collaboration = collaborationNotice(source, content);
  return {
    id,
    seq,
    timestampMs,
    role: 'context',
    sourceKind: typeof source?.kind === 'string' ? source.kind : null,
    sections,
    parts: content,
    ...(collaboration && { collaboration }),
  };
}

function messageOf(event: EventView): ConversationMessage | null {
  if (event.type === 'tool/call') {
    const call = object(event.data, 'tool/call.data');
    const part = tool(
      string(call.callId, 'tool/call.callId'),
      string(call.name, 'tool/call.name'),
      string(call.arguments, 'tool/call.arguments'),
    );
    return {
      id: `tool-${event.seq}`,
      role: 'tool',
      seq: event.seq,
      parts: [part],
      turn: integer(call.turn, 'tool/call.turn'),
      step: integer(call.step, 'tool/call.step'),
    };
  }
  if (!event.appended || !['user/message', 'assistant/message', 'tool/result'].includes(event.type)) {
    return null;
  }
  const data = object(event.data, `${event.type}.data`);
  if (event.type === 'user/message') return inputMessage(data, event);
  const msg = object(data.message, 'event.data.message');
  const id = string(msg.id, 'message.id');
  const content = parts(msg.content);
  const step = { turn: integer(data.turn, 'message.turn'), step: integer(data.step, 'message.step') };
  if (event.type === 'tool/result') {
    const part = tool(string(msg.toolCallId, 'toolResult.toolCallId'), '', '');
    const result = content.filter((item): item is DisplayPart => item.type !== 'tool');
    const error = record(data.error);
    return {
      id,
      role: 'tool',
      seq: event.seq,
      ...step,
      parts: [
        {
          ...part,
          result,
          failed: msg.isError === true,
          resultSeq: event.seq,
          ...(data.meta !== undefined && { meta: data.meta }),
          ...(typeof error?.reason === 'string' && { errorReason: error.reason }),
        },
      ],
    };
  }
  if (msg.role !== 'assistant') throw new Error('Invalid DSH assistant/message message.role');
  return {
    id,
    role: 'assistant',
    seq: event.seq,
    timestampMs: event.timestampMs,
    ...step,
    parts: content,
    ...(data.interrupted === true && { interrupted: true }),
  };
}

interface ToolPosition {
  row: number;
  block: number;
}

function appendRow(
  rows: ConversationMessage[],
  positions: Map<string, ToolPosition>,
  row: ConversationMessage,
): void {
  const callKey = (id: string) => `${row.turn}/${row.step}/${id}`;
  const incoming = row.parts[0];
  if (row.role === 'tool' && incoming?.type === 'tool') {
    const position = positions.get(callKey(incoming.id));
    if (position) {
      const target = rows[position.row];
      const prior = target?.parts[position.block];
      if (target && prior?.type === 'tool') {
        const settled = incoming.result !== null ? incoming : prior;
        const block: ToolPart = {
          ...settled,
          name: incoming.name || prior.name,
          arguments: incoming.arguments || prior.arguments,
        };
        const blocks = target.parts.slice();
        blocks[position.block] = block;
        rows[position.row] = { ...target, parts: blocks };
        return;
      }
    }
  }
  row.parts.forEach((part, block) => {
    if (row.role !== 'context' && part.type === 'tool') {
      positions.set(callKey(part.id), { row: rows.length, block });
    }
  });
  rows.push(row);
}

export function joinMessages(
  earlier: readonly ConversationMessage[],
  later: readonly ConversationMessage[],
): ConversationMessage[] {
  const output: ConversationMessage[] = [];
  const positions = new Map<string, ToolPosition>();
  for (const row of earlier) appendRow(output, positions, row);
  for (const row of later) appendRow(output, positions, row);
  return output;
}

export function readPage(value: unknown) {
  const page = object(value, 'history page');
  const cursor = integer(page.cursor, 'history cursor', -1);
  const events = array(page.records, 'history records').map(readEvent);
  let last = (events[0]?.seq ?? 0) - 1;
  for (const event of events) {
    if (event.seq !== ++last || event.seq > cursor) {
      throw new SessionGapError('Noncontiguous DSH history page');
    }
  }
  const hasMore = bool(page.hasMore, 'history hasMore');
  const first = events[0]?.seq ?? null;
  if (hasMore !== (first !== null && first > 0)) {
    throw new SessionGapError('DSH history boundary disagrees with hasMore');
  }
  return { cursor, events, hasMore, first };
}

export function projectEvent(state: Conversation, event: EventView): Conversation {
  switch (event.type) {
    case 'turn/start':
    case 'turn/end':
      return { ...state, running: event.type === 'turn/start' };
    case 'session/title':
      return { ...state, title: string(object(event.data, 'session/title').title, 'session title') };
    case 'model/selection':
      return { ...state, model: readModel(event.data) };
    case 'agent-preset/selected':
      return {
        ...state,
        agentPreset: string(object(event.data, 'agent-preset/selected').agentPreset, 'agentPreset'),
      };
    case 'permission/preset': {
      const preset = object(event.data, 'permission/preset').preset;
      return typeof preset === 'string' ? { ...state, permissionPreset: preset } : state;
    }
    case 'team/mode': {
      const enabled = object(event.data, 'team/mode').enabled;
      if (typeof enabled !== 'boolean') throw new Error('Invalid DSH team/mode.enabled');
      return { ...state, teamEnabled: enabled };
    }
    default:
      return state;
  }
}

export function readTranscript(events: readonly EventView[]): ConversationMessage[] {
  const rows: ConversationMessage[] = [];
  const positions = new Map<string, ToolPosition>();
  for (const event of events) {
    const message = messageOf(event);
    if (message) appendRow(rows, positions, message);
  }
  return rows;
}

export function appendEvent(state: Conversation, event: EventView): Conversation {
  if (event.seq <= state.cursor) return state;
  if (event.seq !== state.cursor + 1) throw new SessionGapError('Skipped durable DSH event');
  const message = messageOf(event);
  let messages = state.messages;
  if (message) {
    messages = message.role === 'tool' ? joinMessages(messages, [message]) : [...messages, message];
  }
  const extra = turnRecord(event);
  const next = projectEvent(
    {
      ...state,
      messages,
      turnRecords: extra ? [...state.turnRecords, extra] : state.turnRecords,
      cursor: event.seq,
      firstSeq: state.firstSeq ?? event.seq,
    },
    event,
  );
  return reconcileSettlement(next, event);
}

export function reconcileSettlement(state: Conversation, event: EventView): Conversation {
  const attempt = state.attempt;
  if (!attempt || event.seq <= attempt.startedAfterSeq) return state;
  if (event.type !== 'assistant/attempt' && (event.type !== 'assistant/message' || !event.appended)) {
    return state;
  }
  const data = object(event.data, 'assistant settlement');
  if (data.turn !== attempt.turn || data.step !== attempt.step) return state;
  return {
    ...state,
    live: null,
    attempt: { ...attempt, settlement: { seq: event.seq, kind: event.type } },
  };
}
