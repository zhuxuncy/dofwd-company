/*
 * Wire shapes from @deepseek-ai/dsh-llm/src/types.ts and dsh-attachment/src/types.ts, 0.2.2-rc.5.
 * MIT License — Copyright (c) 2026 DeepSeek. See LICENSE.DeepSeek.
 */
import type { FileRef, ImageMediaType, ImageRef, MessagePart, ModelSelection, ToolPart } from '../types.ts';

export function object(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`DSH ${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function array(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`DSH ${field} must be an array`);
  return value;
}

export function string(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`DSH ${field} must be a string`);
  return value;
}

export function integer(value: unknown, field: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    throw new Error(`Invalid DSH ${field}`);
  }
  return value;
}

export function bool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`DSH ${field} must be a boolean`);
  return value;
}

export class SessionGapError extends Error {}

export function readModel(value: unknown): ModelSelection {
  const v = object(value, 'model selection');
  return {
    provider: string(v.provider, 'provider'),
    model: string(v.model, 'model'),
    ...(v.reasoningEffort === undefined ? {} : { reasoningEffort: string(v.reasoningEffort, 'reasoningEffort') }),
  };
}

export function tool(id: string, name: string, args: string): ToolPart {
  return { type: 'tool', id, name, arguments: args, result: null, failed: false };
}

export function readImageRef(value: unknown): ImageRef {
  const v = object(value, 'image attachment');
  const mediaType = string(v.mediaType, 'image.mediaType');
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mediaType)) {
    throw new Error('Invalid DSH image.mediaType');
  }
  const dims = v.originalDimensions === undefined ? undefined : object(v.originalDimensions, 'image.originalDimensions');
  return {
    attachmentId: string(v.attachmentId, 'image.attachmentId'),
    mediaType: mediaType as ImageMediaType,
    bytes: integer(v.bytes, 'image.bytes'),
    width: integer(v.width, 'image.width', 1),
    height: integer(v.height, 'image.height', 1),
    ...(v.name === undefined ? {} : { name: string(v.name, 'image.name') }),
    ...(dims && {
      originalDimensions: {
        width: integer(dims.width, 'originalDimensions.width', 1),
        height: integer(dims.height, 'originalDimensions.height', 1),
      },
    }),
  };
}

export function readFileRef(value: unknown): FileRef {
  const v = object(value, 'file attachment');
  return {
    attachmentId: string(v.attachmentId, 'file.attachmentId'),
    bytes: integer(v.bytes, 'file.bytes'),
    name: string(v.name, 'file.name'),
  };
}

export function readPart(value: unknown): MessagePart | undefined {
  const v = object(value, 'content block');
  switch (string(v.type, 'block.type')) {
    case 'text': return { type: 'text', text: string(v.text, 'text.text') };
    case 'reasoning': return { type: 'reasoning', text: string(v.text, 'reasoning.text') };
    case 'image': return { type: 'image', attachment: readImageRef(v.attachment) };
    case 'file': return { type: 'file', attachment: readFileRef(v.attachment) };
    case 'tool-call':
      return tool(string(v.id, 'tool-call.id'), string(v.name, 'tool-call.name'), string(v.arguments, 'tool-call.arguments'));
    default:
      return undefined;
  }
}
