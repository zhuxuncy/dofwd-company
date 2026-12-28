/*
 * Adapted from @deepseek-ai/dsh-api-session-controller and dsh-api-workspace-controller (0.2.2-rc.5).
 * MIT License — Copyright (c) 2026 DeepSeek. See LICENSE.DeepSeek.
 */
import type { EnterpriseDshTransport } from '../transport.ts';
import type { ImageRef, ModelSelection } from '../types.ts';

export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function rpcCode(error: unknown): unknown {
  return record(error)?.code;
}

export async function openWorkspace(transport: EnterpriseDshTransport): Promise<string> {
  const value = await transport.rpc<unknown>('workspace/create', {
    request: { path: '/home/dsh/workspace' },
  });
  const id = record(record(value)?.workspace)?.workspaceId;
  if (typeof id !== 'string' || !id) throw new Error('工作区返回的编号无效。');
  return id;
}

export async function createSession(
  transport: EnterpriseDshTransport,
  request: { workspaceId: string; agentPreset: string; sessionId: string },
  signal: AbortSignal,
): Promise<string> {
  const send = () => transport.rpc<unknown>('session/create', { request }, signal);
  let result: unknown;
  try {
    result = await send();
  } catch (reason) {
    if (rpcCode(reason) !== 'agent-preset/not-found') throw reason;
    // The container plugin debounces newly written managed presets before registering them.
    await new Promise((resolve) => setTimeout(resolve, 600));
    signal.throwIfAborted();
    result = await send();
  }
  const id = record(result)?.sessionId;
  if (typeof id !== 'string' || !id) throw new Error('新对话返回的编号无效。');
  return id;
}

export async function setSessionModel(
  transport: EnterpriseDshTransport,
  request: ModelSelection & { sessionId: string },
  signal: AbortSignal,
): Promise<ModelSelection> {
  const send = () =>
    transport.rpc<{ selected: ModelSelection }>('session/selectModel', { request }, signal);
  try {
    return (await send()).selected;
  } catch (error) {
    if (rpcCode(error) !== 'session/model-unavailable') throw error;
    await new Promise((resolve) => setTimeout(resolve, 600));
    signal.throwIfAborted();
    return (await send()).selected;
  }
}

export async function readImage(
  transport: EnterpriseDshTransport,
  sessionId: string,
  attachment: ImageRef,
  signal?: AbortSignal,
): Promise<Blob> {
  const value = await transport.rpc<unknown>(
    'session/attachment',
    { request: { sessionId, attachment } },
    signal,
  );
  signal?.throwIfAborted();
  const response = record(value);
  const image = record(response?.attachment);
  const mime = image?.mediaType;
  if (
    image?.attachmentId !== attachment.attachmentId ||
    typeof response?.data !== 'string' ||
    typeof mime !== 'string' ||
    !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime)
  ) {
    throw new Error('图片回执无效。');
  }
  const bytes = Uint8Array.from(atob(response.data), (char) => char.charCodeAt(0));
  if (bytes.length !== image.bytes) throw new Error('读取到的图片不完整。');
  return new Blob([bytes], { type: mime });
}

export type PresentedFilePreviewResult =
  | { status: 'too-large'; bytes: number }
  | { status: 'ok'; bytes: Uint8Array; version: string };

async function readPresentedFileChunks(
  transport: Pick<EnterpriseDshTransport, 'rpc'>,
  sessionId: string,
  path: string,
  signal: AbortSignal,
  maxBytes?: number,
): Promise<
  | { status: 'too-large'; bytes: number }
  | { status: 'ok'; chunks: Uint8Array[]; totalBytes: number; version: string }
> {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let version: string | undefined;
  let size: number | undefined;
  for (;;) {
    const chunk = record(
      await transport.rpc(
        'workspaceFiles/readBytes',
        { workspaceFileScopeId: sessionId, path, options: { range: { offset } } },
        signal,
      ),
    );
    signal.throwIfAborted();
    const data = chunk?.data;
    if (
      !(data instanceof Uint8Array) ||
      chunk?.offset !== offset ||
      typeof chunk.version !== 'string' ||
      typeof chunk.eof !== 'boolean' ||
      (!data.length && !chunk.eof)
    ) {
      throw new Error('文件读取不完整，请重试。');
    }
    if (
      chunk.bytes !== undefined &&
      (typeof chunk.bytes !== 'number' ||
        !Number.isSafeInteger(chunk.bytes) ||
        chunk.bytes < offset + data.length ||
        chunk.eof !== (offset + data.length === chunk.bytes))
    ) {
      throw new Error('文件读取不完整，请重试。');
    }
    if (offset && (chunk.version !== version || size !== chunk.bytes)) {
      throw new Error('文件已更新，请重新下载。');
    }
    version = chunk.version;
    size = typeof chunk.bytes === 'number' ? chunk.bytes : undefined;
    if (
      maxBytes !== undefined &&
      ((size !== undefined && size > maxBytes) || offset + data.length > maxBytes)
    ) {
      return { status: 'too-large', bytes: size ?? offset + data.length };
    }
    chunks.push(new Uint8Array(data));
    offset += data.length;
    if (chunk.eof) {
      return { status: 'ok', chunks, totalBytes: offset, version };
    }
  }
}

export async function readPresentedFile(
  transport: Pick<EnterpriseDshTransport, 'rpc'>,
  sessionId: string,
  path: string,
  signal: AbortSignal,
): Promise<Blob> {
  const result = await readPresentedFileChunks(transport, sessionId, path, signal);
  if (result.status !== 'ok') throw new Error('文件读取不完整，请重试。');
  return new Blob(
    result.chunks.map((c) => new Uint8Array(c).buffer),
    { type: 'application/octet-stream' },
  );
}

/**
 * Reads a presented deliverable for inline online preview, short-circuiting immediately
 * when the declared or streamed byte length exceeds `maxBytes`.
 */
export async function readPresentedFilePreview(
  transport: Pick<EnterpriseDshTransport, 'rpc'>,
  sessionId: string,
  path: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<PresentedFilePreviewResult> {
  const result = await readPresentedFileChunks(transport, sessionId, path, signal, maxBytes);
  if (result.status === 'too-large') return result;
  const merged = new Uint8Array(result.totalBytes);
  let pos = 0;
  for (const chunk of result.chunks) {
    merged.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return { status: 'ok', bytes: merged, version: result.version };
}
