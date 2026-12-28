/*
 * Based on dsh-api-session-controller/src/{types,client/transport}.ts (0.2.2-rc.5).
 * MIT License — Copyright (c) 2026 DeepSeek. See LICENSE.DeepSeek.
 */
import type { Conversation } from '../types.ts';
import {
  appendEvent,
  joinMessages,
  projectEvent,
  readEvent,
  readPage,
  readTranscript,
  reconcileSettlement,
} from './session-history.ts';
import { advanceAssistant, restoreAssistant } from './session-stream.ts';
import { object, SessionGapError, string } from './session-values.ts';
import { turnRecord } from './turn-records.ts';

export { readFileRef, readImageRef, readModel, SessionGapError } from './session-values.ts';

export function emptyConversation(): Conversation {
  return {
    sessionId: null,
    agentPreset: null,
    permissionPreset: null,
    teamEnabled: false,
    title: null,
    model: null,
    running: false,
    messages: [],
    live: null,
    turnRecords: [],
    cursor: -1,
    firstSeq: null,
    hasMore: false,
    revision: 0,
    attempt: null,
  };
}

function project(state: Conversation, values: Record<string, unknown>): Conversation {
  const next = { ...state };
  if (Object.hasOwn(values, 'title')) {
    next.title = values.title === null ? null : string(values.title, 'projection.title');
  }
  if (typeof values.agentPreset === 'string') next.agentPreset = values.agentPreset;
  if (values.permissions && typeof values.permissions === 'object' && !Array.isArray(values.permissions)) {
    const perm = values.permissions as Record<string, unknown>;
    if (typeof perm.currentValue === 'string') next.permissionPreset = perm.currentValue;
  }
  if (values.agentTeam && typeof values.agentTeam === 'object' && !Array.isArray(values.agentTeam)) {
    const team = values.agentTeam as Record<string, unknown>;
    if (typeof team.enabled === 'boolean') next.teamEnabled = team.enabled;
  }
  if (Object.hasOwn(values, 'modelSelection')) {
    const selection = object(values.modelSelection, 'modelSelection projection').next;
    next.model =
      selection === null
        ? null
        : {
            provider: string(object(selection, 'modelSelection.next').provider, 'provider'),
            model: string(object(selection, 'modelSelection.next').model, 'model'),
            ...(typeof object(selection, 'modelSelection.next').reasoningEffort === 'string'
              ? { reasoningEffort: string(object(selection, 'modelSelection.next').reasoningEffort, 'reasoningEffort') }
              : {}),
          };
  }
  return next;
}

function snapshot(frame: Record<string, unknown>): Conversation {
  const header = object(frame.header, 'session header');
  const id = string(header.id, 'session header.id');
  const page = readPage(frame);
  if ((page.events.at(-1)?.seq ?? -1) !== page.cursor) {
    throw new SessionGapError('Incomplete session snapshot');
  }
  let state: Conversation = {
    ...emptyConversation(),
    sessionId: id,
    agentPreset: typeof header.agentPreset === 'string' ? header.agentPreset : null,
    firstSeq: page.first,
    cursor: page.cursor,
    hasMore: page.hasMore,
    messages: readTranscript(page.events),
    turnRecords: page.events.flatMap((event) => turnRecord(event) ?? []),
  };
  for (const event of page.events) state = projectEvent(state, event);
  const projection = object(frame.projections, 'snapshot.projections');
  state = project(state, object(projection.values, 'snapshot.projections.values'));
  if (frame.assistantStream === undefined) {
    throw new SessionGapError('Session snapshot omitted assistantStream');
  }
  state = restoreAssistant(state, frame.assistantStream);
  if (state.attempt) {
    for (const event of page.events) state = reconcileSettlement(state, event);
  }
  return state.attempt ? { ...state, running: true } : state;
}

export function reduceSessionFrame(previous: Conversation, value: unknown): Conversation {
  const frame = object(value, 'session frame');
  if (frame.type === 'snapshot') return snapshot(frame);
  if (previous.sessionId === null) {
    throw new SessionGapError('Session follow needs an opening snapshot');
  }
  switch (frame.type) {
    case 'event':
      return appendEvent(previous, readEvent(frame));
    case 'assistant-stream':
      return advanceAssistant(previous, frame.frame);
    default:
      throw new Error('Invalid DSH session follow frame.type');
  }
}

export function prependHistory(previous: Conversation, value: unknown): Conversation {
  if (!previous.hasMore || previous.firstSeq === null) return previous;
  const page = readPage(value);
  if (page.cursor > previous.cursor) {
    throw new SessionGapError('History page is newer than the session window');
  }
  const boundary = previous.firstSeq;
  if (page.first !== null && page.first >= boundary) return previous;
  const uncovered = page.events.filter((event) => event.seq < boundary);
  if (uncovered.at(-1)?.seq !== boundary - 1) {
    throw new SessionGapError('History page does not meet the loaded session window');
  }
  return {
    ...previous,
    messages: joinMessages(readTranscript(uncovered), previous.messages),
    turnRecords: [
      ...uncovered.flatMap((event) => turnRecord(event) ?? []),
      ...previous.turnRecords,
    ],
    firstSeq: page.first,
    hasMore: page.hasMore,
  };
}
