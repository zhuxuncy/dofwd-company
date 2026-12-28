import { DomainError } from '@dofwd-company/contracts';

export const MAX_EVIDENCE_FILE_BYTES = 10 * 1024 * 1024;

export const ALLOWED_EVIDENCE_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export function sanitizeFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? 'file';
  const cleaned = base
    .replace(/[^\w.\-\u4e00-\u9fa5]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[._]+/, '')
    .slice(0, 80);
  return cleaned || 'file';
}

export function buildEvidenceObjectKey(
  enterpriseId: string,
  itemId: string,
  fileId: string,
  filename: string,
): string {
  const safeName = sanitizeFilename(filename);
  return `enterprises/${enterpriseId}/evidence/${itemId}/${fileId}-${safeName}`;
}

export function assertObjectKeyBelongsToEnterprise(objectKey: string, enterpriseId: string): void {
  const expectedPrefix = `enterprises/${enterpriseId}/evidence/`;
  if (!objectKey.startsWith(expectedPrefix) || objectKey.includes('..')) {
    throw new DomainError('FORBIDDEN', '对象存储路径越权或不合法', {
      operation: 'evidence.file.access',
      field: 'objectKey',
    });
  }
}

export function validateEvidenceUpload(input: {
  filename: string;
  mimeType: string;
  sizeBytes: number;
}): { safeFilename: string; normalizedMime: string } {
  const normalizedMime = input.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_EVIDENCE_MIME_TYPES.has(normalizedMime)) {
    throw new DomainError('VALIDATION_ERROR', `不支持的文件类型：${normalizedMime || '未知'}`, {
      operation: 'evidence.file.upload',
      field: 'mimeType',
    });
  }
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    throw new DomainError('VALIDATION_ERROR', '文件内容不能为空', {
      operation: 'evidence.file.upload',
      field: 'sizeBytes',
    });
  }
  if (input.sizeBytes > MAX_EVIDENCE_FILE_BYTES) {
    throw new DomainError('VALIDATION_ERROR', '单个附件不能超过 10MB', {
      operation: 'evidence.file.upload',
      field: 'sizeBytes',
    });
  }
  return {
    safeFilename: sanitizeFilename(input.filename),
    normalizedMime,
  };
}

export function isEvidenceScopeAffected(itemProjectCode: string | null, targetProjectCode: string): boolean {
  if (itemProjectCode === null) return true;
  return itemProjectCode === targetProjectCode;
}

const REVOKED_PLACEHOLDER = '[已撤回证据: 已限制引用]';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replaces revoked evidence codes (both bracketed like `[EV-001]` and standalone `EV-001`)
 * with a restricted-citation placeholder while keeping surrounding copy intact.
 */
export function maskRevokedCitations(text: string, revokedCodes: readonly string[]): string {
  let result = text;
  const uniqueCodes = [...new Set(revokedCodes.map((c) => c.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  for (const code of uniqueCodes) {
    const escaped = escapeRegExp(code);
    const bracketPattern = new RegExp(`\\[${escaped}\\]`, 'g');
    const barePattern = new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, 'g');
    result = result.replace(bracketPattern, REVOKED_PLACEHOLDER);
    result = result.replace(barePattern, REVOKED_PLACEHOLDER);
  }
  return result;
}
