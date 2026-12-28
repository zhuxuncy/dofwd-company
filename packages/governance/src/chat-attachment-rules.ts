import { DomainError } from '@dofwd-company/contracts';
import { sanitizeFilename } from './evidence-rules.js';

export const MAX_CHAT_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_CHAT_AI_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_CHAT_AI_IMAGES = 4;
export const MAX_CHAT_AI_TEXT_CHARS = 12_000;

export const ALLOWED_CHAT_ATTACHMENT_MIME_TYPES = new Set([
  // Images
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  // Documents & text
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  // Audio
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/mp4',
  'audio/m4a',
  'audio/webm',
  'audio/ogg',
  // Video
  'video/mp4',
  'video/webm',
]);

export type ChatAttachmentKind = 'image' | 'audio' | 'video' | 'file';

export function classifyChatAttachmentKind(mimeType: string): ChatAttachmentKind {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (normalized.startsWith('image/')) return 'image';
  if (normalized.startsWith('audio/')) return 'audio';
  if (normalized.startsWith('video/')) return 'video';
  return 'file';
}

export function isTextExtractableMime(mimeType: string): boolean {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  return (
    normalized === 'text/plain' ||
    normalized === 'text/markdown' ||
    normalized === 'text/csv' ||
    normalized === 'application/json'
  );
}

function inferFallbackMimeFromFilename(filename: string): string {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.m4a')) return 'audio/m4a';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  return '';
}

export function validateChatAttachmentUpload(input: {
  filename: string;
  mimeType: string;
  sizeBytes: number;
}): { safeFilename: string; normalizedMime: string; kind: ChatAttachmentKind } {
  const rawMime = input.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  const normalizedMime =
    rawMime && rawMime !== 'application/octet-stream'
      ? rawMime
      : inferFallbackMimeFromFilename(input.filename);

  if (!ALLOWED_CHAT_ATTACHMENT_MIME_TYPES.has(normalizedMime)) {
    throw new DomainError('VALIDATION_ERROR', `不支持的对话附件类型：${normalizedMime || '未知'}`, {
      operation: 'chat.attachment.upload',
      field: 'mimeType',
    });
  }
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    throw new DomainError('VALIDATION_ERROR', '附件内容不能为空', {
      operation: 'chat.attachment.upload',
      field: 'sizeBytes',
    });
  }
  if (input.sizeBytes > MAX_CHAT_ATTACHMENT_BYTES) {
    throw new DomainError('VALIDATION_ERROR', '单个对话附件不能超过 10MB', {
      operation: 'chat.attachment.upload',
      field: 'sizeBytes',
    });
  }

  return {
    safeFilename: sanitizeFilename(input.filename),
    normalizedMime,
    kind: classifyChatAttachmentKind(normalizedMime),
  };
}

export function buildChatAttachmentObjectKey(
  enterpriseId: string,
  roomId: string,
  fileId: string,
  safeFilename: string,
): string {
  return `enterprises/${enterpriseId}/chat/${roomId}/${fileId}-${sanitizeFilename(safeFilename)}`;
}

export function buildChatAttachmentMetaKey(
  enterpriseId: string,
  roomId: string,
  fileId: string,
): string {
  return `enterprises/${enterpriseId}/chat/${roomId}/${fileId}.meta.json`;
}

export function assertChatAttachmentKeyInRoom(
  objectKey: string,
  enterpriseId: string,
  roomId: string,
): void {
  const expectedPrefix = `enterprises/${enterpriseId}/chat/${roomId}/`;
  if (!objectKey.startsWith(expectedPrefix) || objectKey.includes('..')) {
    throw new DomainError('FORBIDDEN', '对话附件存储路径越权或不合法', {
      operation: 'chat.attachment.access',
      field: 'objectKey',
    });
  }
}
