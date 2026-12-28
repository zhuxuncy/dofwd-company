/*
 * Adapted from @deepseek-ai/dsh-attachment/src/types.ts and dsh-api-session-controller/src/types.ts (0.2.2-rc.5).
 * MIT License — Copyright (c) 2026 DeepSeek. See protocol/LICENSE.DeepSeek.
 */
export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

export interface ImageRef {
  attachmentId: string;
  mediaType: ImageMediaType;
  bytes: number;
  width: number;
  height: number;
  name?: string;
  originalDimensions?: { width: number; height: number };
}

export interface FileRef {
  attachmentId: string;
  name: string;
  bytes: number;
}

export interface ModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface SessionSummary {
  agentPreset?: string;
  id: string;
  title: string | null;
  blank: boolean | null;
  running: boolean;
  updatedAt: number;
}

export type DisplayPart =
  | { type: 'text' | 'reasoning'; text: string }
  | { type: 'image'; attachment: ImageRef }
  | { type: 'file'; attachment: FileRef };

export interface ToolPart {
  type: 'tool';
  id: string;
  name: string;
  arguments: string;
  result: readonly DisplayPart[] | null;
  failed: boolean;
  resultSeq?: number;
  errorReason?: string;
  meta?: unknown;
}

export type MessagePart = DisplayPart | ToolPart;

export interface AnsweredQuestion {
  question: string;
  values: string[];
}

export interface PresentedFile {
  path: string;
  description?: string;
}

export type TurnRecord =
  | { kind: 'start'; seq: number; turn: number; timestampMs?: number }
  | { kind: 'end'; seq: number; turn: number; timestampMs?: number; reason: string; errorMessage?: string }
  | { kind: 'files'; seq: number; turn: number; files: PresentedFile[] }
  | { kind: 'asked'; seq: number; id: string; toolName: string; reason?: string }
  | { kind: 'decided'; seq: number; id: string; outcome: 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable' }
  | { kind: 'answer'; seq: number; questions: AnsweredQuestion[] }
  | { kind: 'compacted'; seq: number; timestampMs?: number; summary?: string };

export interface ArchivedTopicSegment {
  sessionId: string;
  sequenceNo: number;
  topicLabel: string;
  archivedAt: string | null;
  messages: readonly ConversationMessage[];
  turnRecords: readonly TurnRecord[];
  firstSeq: number | null;
  cursor: number;
  hasMore: boolean;
}

interface TranscriptEntry {
  id: string;
  parts: readonly MessagePart[];
  seq: number | null;
  timestampMs?: number;
  turn?: number;
  step?: number;
  interrupted?: boolean;
  questions?: AnsweredQuestion[];
}

export interface ContextMessage extends TranscriptEntry {
  role: 'context';
  sourceKind: string | null;
  sections: readonly { name: string; text: string }[];
  collaboration?: CollaborationNotice;
}

export interface CollaborationNotice {
  kind: 'settlement' | 'relay' | 'report';
  senderId?: string;
  stopReason?: string;
  closing?: 'included' | 'relayed' | 'empty';
  body: string;
  detail: string;
}

export type ConversationMessage = (TranscriptEntry & { role: 'user' | 'assistant' | 'tool' }) | ContextMessage;

export interface LiveAttempt {
  id: string;
  startedAfterSeq: number;
  turn: number;
  step: number;
  nextIndex: number;
  blocks: ReadonlyMap<number, MessagePart | undefined>;
  closed: ReadonlySet<number>;
  settlement: { seq: number; kind: 'assistant/message' | 'assistant/attempt' } | null;
}

export interface Conversation {
  sessionId: string | null;
  agentPreset: string | null;
  permissionPreset: string | null;
  teamEnabled: boolean;
  title: string | null;
  model: ModelSelection | null;
  running: boolean;
  messages: readonly ConversationMessage[];
  turnRecords: readonly TurnRecord[];
  live: ConversationMessage | null;
  cursor: number;
  firstSeq: number | null;
  hasMore: boolean;
  revision: number;
  attempt: LiveAttempt | null;
}
