/*
 * Adapted from @deepseek-ai/dsh-client-connection/src/client/rpc.ts and dsh-client-file-upload/src/client/runtime.ts, 0.2.2-rc.5.
 * MIT License — Copyright (c) 2026 DeepSeek. See LICENSE.DeepSeek.
 */
import { ApiError } from '../../api/client.ts';
import type { FileRef, ImageRef } from '../types.ts';
import { object, readFileRef, readImageRef, string } from './session-values.ts';

export function wireId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 15) | 64;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function checkEndpoint(endpoint: string): void {
  if (
    !/^[A-Za-z0-9_$.-]+\/[A-Za-z0-9_$.-]+$/.test(endpoint) ||
    endpoint.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    throw new Error('DSH 调用路径无效。');
  }
}

export function remoteFailure(raw: unknown): Error & { code: string; details: Record<string, unknown> } {
  const error = object(raw, 'error');
  return Object.assign(new Error(string(error.message, 'error.message')), {
    code: string(error.code, 'error.code'),
    details: object(error.details, 'error.details'),
  });
}

function resultValue(raw: unknown): unknown {
  const result = object(raw, 'result');
  if (result.ok === false) throw remoteFailure(result.error);
  if (result.ok !== true) throw new Error('DSH 响应缺少操作结果。');
  return result.value;
}

function rpcValue(raw: unknown, rpcId: string): unknown {
  const envelope = object(raw, 'RPC response');
  if (envelope.type !== 'server-response' || envelope.rpcId !== rpcId) {
    throw new Error('DSH 响应编号不匹配。');
  }
  return resultValue(envelope.result);
}

async function restoreBinary(root: Record<string, unknown>, raw: unknown, parts: FormData): Promise<void> {
  const attachment = object(raw, 'binary attachment');
  const part = string(attachment.part, 'part');
  const blob = parts.get(part);
  if (
    attachment.codec !== 'bytes' ||
    !(blob instanceof Blob) ||
    parts.getAll(part).length !== 1 ||
    !Array.isArray(attachment.path)
  ) {
    throw new Error('DSH 附件分段无效。');
  }
  parts.delete(part);
  let parent: Record<string, unknown> = root;
  let key = 'value';
  for (const segment of attachment.path) {
    const next = parent[key];
    if (
      !next ||
      typeof next !== 'object' ||
      !Object.hasOwn(next, segment) ||
      (Array.isArray(next)
        ? !Number.isSafeInteger(segment) || segment < 0 || segment >= next.length
        : typeof segment !== 'string')
    ) {
      throw new Error('DSH 二进制响应路径无效。');
    }
    key = String(segment);
    parent = next as Record<string, unknown>;
  }
  if (parent[key] !== null) throw new Error('DSH 二进制响应缺少占位符。');
  Object.defineProperty(parent, key, {
    value: new Uint8Array(await blob.arrayBuffer()),
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export async function readRpcResponse(response: Response, rpcId: string): Promise<unknown> {
  const ct = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (ct !== 'multipart/form-data') {
    return rpcValue(await response.json(), rpcId);
  }
  const parts = await response.formData();
  if (parts.getAll('metadata').length !== 1) {
    throw new Error('DSH 二进制响应缺少唯一元数据。');
  }
  const raw = object(JSON.parse(string(parts.get('metadata'), 'metadata')), 'metadata');
  parts.delete('metadata');
  const root: Record<string, unknown> = { value: rpcValue(raw, rpcId) };
  if (!Array.isArray(raw.attachments) || !raw.attachments.length) {
    throw new Error('DSH 二进制响应缺少附件。');
  }
  for (const attachment of raw.attachments) {
    await restoreBinary(root, attachment, parts);
  }
  if (!parts.keys().next().done) throw new Error('DSH 二进制响应含未声明的分段。');
  return root.value;
}

export type UploadReceipt =
  | { receiptId: string; image: ImageRef }
  | { receiptId: string; file: FileRef };

export function uploadFile(
  enterpriseId: string,
  sessionId: string,
  file: File,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
): Promise<UploadReceipt> {
  signal.throwIfAborted();
  const query = new URLSearchParams({ sessionId, name: file.name });
  const isImage = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type);
  if (isImage) query.set('mediaType', file.type);
  const uploadUrl = `/api/enterprises/${encodeURIComponent(enterpriseId)}/dsh/proxy/api/session/uploadFileBinary?${query}`;

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadUrl);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total) {
        onProgress(Math.round((e.loaded * 100) / e.total));
      }
    };
    const abort = () => xhr.abort();
    xhr.onabort = () => reject(signal.reason ?? new Error('上传已取消。'));
    xhr.onerror = () => reject(new Error('上传中断，请重试。'));
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    xhr.onload = () => {
      try {
        signal.throwIfAborted();
        if (xhr.status !== 200) {
          throw new ApiError(xhr.status, 'HTTP_ERROR', `DSH 附件上传失败（HTTP ${xhr.status}）。`);
        }
        const value = object(resultValue(JSON.parse(xhr.responseText)), 'upload receipt');
        const receiptId = string(value.receiptId, 'receiptId');
        resolve(
          isImage
            ? { receiptId, image: readImageRef(value.image) }
            : { receiptId, file: readFileRef(value.file) },
        );
      } catch (error) {
        reject(error);
      }
    };
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(file);
  });
}
