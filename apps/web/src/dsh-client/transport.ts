/*
 * Adapted from @deepseek-ai/dsh-api-gateway and dsh-client-connection (0.2.2-rc.5).
 * MIT License — Copyright (c) 2026 DeepSeek. See protocol/LICENSE.DeepSeek.
 */
import { ApiError, apiRequest } from '../api/client.ts';
import { object, string } from './protocol/session-values.ts';
import {
  checkEndpoint,
  readRpcResponse,
  remoteFailure,
  uploadFile,
  wireId,
  type UploadReceipt,
} from './protocol/wire.ts';

type CallArgs = Record<string, unknown>;
type FollowEndpoint = 'workspace/follow' | 'session/follow' | 'session/observeProjections';
export type DshConnectionState = 'waking' | 'online' | 'offline' | 'sleeping';

interface Callbacks {
  status: (state: DshConnectionState, message?: string) => void;
  event: (frame: unknown) => void;
  ready: () => void;
}

interface FollowRecovery {
  failures: number;
  timer?: ReturnType<typeof setTimeout>;
}

interface Subscription {
  endpoint: string;
  args: CallArgs;
  onItem: (value: unknown) => void;
  onError?: (error: Error) => void;
  onEnd?: () => void;
  recovery?: FollowRecovery;
}

const RETRYABLE_FOLLOW_ERRORS = new Set([
  'connection/reset',
  'gateway/context-unavailable',
  'gateway/invocation-unavailable',
  'gateway/service-unavailable',
  'gateway/internal',
]);

const recoveryDelay = (failures: number) => Math.min(10_000, 500 * 2 ** failures);
const aborted = () => new DOMException('连接已取消。', 'AbortError');
const errorOf = (reason: unknown) => (reason instanceof Error ? reason : new Error('无法连接到公司 DSH 容器。'));

export class EnterpriseDshTransport {
  readonly #enterpriseId: string;
  readonly #callbacks: Callbacks;
  readonly #lifetime = new AbortController();
  readonly #streams = new Map<string, Subscription>();
  #attempt?: AbortController;
  #opening?: Promise<void>;
  #startingHost?: Promise<unknown>;
  #stopping?: Promise<void>;
  #socket?: WebSocket;
  #clientId: string | null = null;
  #retry?: ReturnType<typeof setTimeout>;
  #failures = 0;

  constructor(enterpriseId: string, callbacks: Callbacks) {
    this.#enterpriseId = enterpriseId;
    this.#callbacks = callbacks;
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const resume = () => {
        if (!this.#clientId && !this.#opening && !this.#stopping && this.#retry !== undefined) {
          clearTimeout(this.#retry);
          this.#retry = undefined;
          this.#failures = 0;
          void this.#connect(false).catch(() => undefined);
        }
      };
      window.addEventListener('online', resume, { signal: this.#lifetime.signal });
      document.addEventListener(
        'visibilitychange',
        () => {
          if (document.visibilityState === 'visible') resume();
        },
        { signal: this.#lifetime.signal },
      );
    }
  }

  get enterpriseId(): string {
    return this.#enterpriseId;
  }

  get clientId(): string | null {
    return this.#clientId;
  }

  #basePath(): string {
    return `/api/enterprises/${encodeURIComponent(this.#enterpriseId)}/dsh`;
  }

  probeStatus(): Promise<void> {
    if (this.#lifetime.signal.aborted) return Promise.resolve();
    if (this.#clientId || this.#opening || this.#stopping) return Promise.resolve();
    return this.#connect(false).catch(() => undefined);
  }

  wake(): Promise<void> {
    if (this.#lifetime.signal.aborted) return Promise.reject(aborted());
    if (this.#stopping) return this.#stopping.then(() => this.wake());
    if (this.#clientId) return Promise.resolve();
    const opening = this.#connect(true);
    return opening.then(() => (this.#clientId ? undefined : this.wake()));
  }

  #connect(wakeHost: boolean): Promise<void> {
    if (this.#opening) return this.#opening;
    clearTimeout(this.#retry);
    this.#retry = undefined;
    const attempt = new AbortController();
    this.#attempt = attempt;
    if (wakeHost) {
      this.#callbacks.status('waking');
    }
    const opening = this.#open(wakeHost, attempt)
      .catch((reason) => {
        if (!attempt.signal.aborted) {
          this.#callbacks.status('offline', errorOf(reason).message);
          if (!wakeHost && !(reason instanceof ApiError && (reason.status === 401 || reason.status === 403))) {
            this.#scheduleRetry();
          }
        }
        throw reason;
      })
      .finally(() => {
        if (this.#opening === opening) this.#opening = undefined;
      });
    this.#opening = opening;
    return opening;
  }

  async #open(wakeHost: boolean, attempt: AbortController): Promise<void> {
    if (wakeHost) {
      const starting = apiRequest(`${this.#basePath()}/wake`, {
        method: 'POST',
        body: '{}',
        signal: this.#lifetime.signal,
      });
      this.#startingHost = starting;
      try {
        await starting;
      } finally {
        if (this.#startingHost === starting) this.#startingHost = undefined;
      }
    } else {
      const res = await apiRequest<{ status: { state: string } }>(`${this.#basePath()}/status`, {
        signal: attempt.signal,
      });
      attempt.signal.throwIfAborted();
      if (res.status.state === 'stopped') {
        this.#callbacks.status('sleeping');
        return;
      }
      if (res.status.state !== 'running') {
        this.#callbacks.status('sleeping');
        return;
      }
    }

    attempt.signal.throwIfAborted();
    const wsUrl = new URL(`${this.#basePath()}/proxy/api/remote.mux`, location.href);
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(wsUrl);
    this.#socket = socket;
    await this.#handshake(socket, attempt);
  }

  #handshake(socket: WebSocket, attempt: AbortController): Promise<void> {
    const eventsId = wireId();
    return new Promise((resolve, reject) => {
      let ready = false;
      const close = () => {
        if (socket.readyState < 2) socket.close();
        if (!ready) reject(aborted());
      };
      const timer = setTimeout(() => {
        reject(new Error('等待公司 DSH 连接就绪超时。'));
        socket.close();
      }, 15_000);
      attempt.signal.addEventListener('abort', close, { once: true });
      socket.onopen = () => {
        if (attempt.signal.aborted) return;
        this.#send({ type: 'open', streamId: eventsId, endpoint: '$events', payload: { args: {} } });
      };
      socket.onmessage = ({ data }) => {
        if (attempt.signal.aborted || this.#socket !== socket) return;
        try {
          if (typeof data !== 'string') throw new Error('DSH mux 收到无效帧。');
          const frame = object(JSON.parse(data), 'mux frame');
          const streamId = string(frame.streamId, 'streamId');
          if (streamId !== eventsId) {
            this.#deliver(streamId, frame);
            return;
          }
          if (frame.type === 'error') throw remoteFailure(frame.error);
          if (frame.type !== 'item') throw new Error('DSH 事件流中断。');
          const event = object(frame.value, '$events item');
          if (!ready) {
            if (
              event.type !== 'ready' ||
              typeof event.clientId !== 'string' ||
              !event.clientId ||
              typeof object(event.host, '$events host').home !== 'string'
            ) {
              throw new Error('DSH 连接就绪响应无效。');
            }
            clearTimeout(timer);
            this.#clientId = event.clientId;
            this.#failures = 0;
            ready = true;
            for (const [id, stream] of this.#streams) this.#openStream(id, stream);
            this.#callbacks.status('online');
            this.#callbacks.ready();
            resolve();
          } else {
            this.#callbacks.event(event);
          }
        } catch (error) {
          reject(error);
          socket.close();
        }
      };
      socket.onerror = () => {
        if (!ready) reject(new Error('无法建立公司 DSH WebSocket 连接。'));
      };
      socket.onclose = () => {
        clearTimeout(timer);
        attempt.signal.removeEventListener('abort', close);
        if (this.#socket !== socket || attempt.signal.aborted) return;
        this.#socket = undefined;
        this.#clientId = null;
        if (!ready) {
          reject(new Error('DSH 连接在就绪前关闭。'));
          return;
        }
        attempt.abort();
        this.#callbacks.status('offline', '与公司 DSH 容器的连接已中断。');
        this.#scheduleRetry();
      };
    });
  }

  #scheduleRetry(): void {
    clearTimeout(this.#retry);
    this.#retry = undefined;
    const delayMs = recoveryDelay(this.#failures++);
    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      void this.#connect(false).catch(() => undefined);
    }, delayMs);
  }

  #send(frame: object): void {
    if (!this.#socket || this.#socket.readyState !== 1) throw new Error('DSH 连接已关闭。');
    this.#socket.send(JSON.stringify(frame));
  }

  #openStream(streamId: string, { endpoint, args, recovery }: Subscription): void {
    clearTimeout(recovery?.timer);
    this.#send({ type: 'open', streamId, endpoint, payload: { args } });
  }

  #deliver(id: string, frame: Record<string, unknown>): void {
    const stream = this.#streams.get(id);
    if (!stream) return;
    if (frame.type === 'item') {
      stream.onItem(frame.value);
      return;
    }
    if (frame.type !== 'end' && frame.type !== 'error') {
      throw new Error('无效的 DSH 流响应。');
    }
    const error = frame.type === 'error' ? remoteFailure(frame.error) : undefined;
    const recovery = stream.recovery;
    if (!recovery) {
      this.#streams.delete(id);
    } else if (!error || RETRYABLE_FOLLOW_ERRORS.has(error.code)) {
      recovery.timer = setTimeout(() => {
        if (this.#clientId && this.#socket?.readyState === 1 && this.#streams.get(id) === stream) {
          this.#openStream(id, stream);
        }
      }, recoveryDelay(recovery.failures++));
    }
    if (error) stream.onError?.(error);
    else stream.onEnd?.();
  }

  follow(
    endpoint: FollowEndpoint,
    args: CallArgs,
    onItem: Subscription['onItem'],
    onError: NonNullable<Subscription['onError']>,
  ): () => void {
    return this.#subscribe({ endpoint, args, onItem, onError, recovery: { failures: 0 } });
  }

  stream(
    endpoint: string,
    args: CallArgs,
    onItem: Subscription['onItem'],
    onError?: Subscription['onError'],
    onEnd?: Subscription['onEnd'],
  ): () => void {
    return this.#subscribe({ endpoint, args, onItem, onError, onEnd });
  }

  #subscribe(stream: Subscription): () => void {
    this.#lifetime.signal.throwIfAborted();
    checkEndpoint(stream.endpoint);
    const id = wireId();
    this.#streams.set(id, stream);
    if (this.#clientId) this.#openStream(id, stream);
    return () => {
      clearTimeout(stream.recovery?.timer);
      if (this.#streams.delete(id) && this.#clientId && this.#socket?.readyState === 1) {
        this.#send({ type: 'cancel', streamId: id });
      }
    };
  }

  async #operationSignal(signal?: AbortSignal): Promise<AbortSignal> {
    signal?.throwIfAborted();
    await this.wake();
    if (!this.#clientId || !this.#attempt) throw new Error('公司 DSH 容器尚未启动，请重试。');
    const combined = signal ? AbortSignal.any([this.#attempt.signal, signal]) : this.#attempt.signal;
    combined.throwIfAborted();
    return combined;
  }

  async rpc<T>(
    method: string,
    args: CallArgs,
    signal?: AbortSignal,
    headers?: Record<string, string>,
  ): Promise<T> {
    checkEndpoint(method);
    const active = await this.#operationSignal(signal);
    const rpcId = wireId();
    const response = await fetch(`${this.#basePath()}/proxy/api/${method}`, {
      method: 'POST',
      credentials: 'include',
      signal: active,
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', method, rpcId, payload: { args } }),
    });
    if (!response.ok) {
      let message = `DSH 请求失败（HTTP ${response.status}）`;
      try {
        const body = (await response.json()) as { error?: { message?: string; code?: string } };
        if (body?.error?.message) message = body.error.message;
        throw new ApiError(response.status, body?.error?.code ?? 'HTTP_ERROR', message);
      } catch (err) {
        if (err instanceof ApiError) throw err;
        throw new ApiError(response.status, 'HTTP_ERROR', message);
      }
    }
    const value = await readRpcResponse(response, rpcId);
    active.throwIfAborted();
    return value as T;
  }

  async upload(
    sessionId: string,
    file: File,
    signal: AbortSignal,
    onProgress: (percent: number) => void,
  ): Promise<UploadReceipt> {
    const active = await this.#operationSignal(signal);
    return uploadFile(this.#enterpriseId, sessionId, file, active, onProgress);
  }

  sleep(): Promise<void> {
    if (this.#lifetime.signal.aborted) return Promise.reject(aborted());
    if (this.#stopping) return this.#stopping;
    this.#disconnect();
    this.#callbacks.status('sleeping');
    const stopping = Promise.resolve(this.#startingHost)
      .catch(() => undefined)
      .then(() =>
        apiRequest<void>(`${this.#basePath()}/stop`, {
          method: 'POST',
          body: '{}',
          signal: this.#lifetime.signal,
        }),
      )
      .catch((error) => {
        if (!this.#lifetime.signal.aborted) {
          this.#callbacks.status('offline', errorOf(error).message);
        }
        throw error;
      })
      .finally(() => {
        if (this.#stopping === stopping) this.#stopping = undefined;
      });
    this.#stopping = stopping;
    return stopping;
  }

  #disconnect(): void {
    clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#attempt?.abort();
    this.#opening = undefined;
    this.#socket = undefined;
    this.#clientId = null;
  }

  dispose(): void {
    this.#lifetime.abort();
    this.#disconnect();
    for (const stream of this.#streams.values()) clearTimeout(stream.recovery?.timer);
    this.#streams.clear();
  }
}
