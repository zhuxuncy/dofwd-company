import {
  LlmAdapter,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm';

export interface GatewayImagePart {
  mimeType: string;
  dataBase64: string;
  name?: string;
}

export interface GatewayStreamDelta {
  kind: 'thinking' | 'text';
  delta: string;
}

export interface GatewayInferRequest {
  enterpriseId: string;
  userId?: string;
  providerId?: string;
  routingPurpose?: 'chat' | 'reasoning' | 'vision';
  requestKind?: 'chat' | 'reasoning' | 'vision';
  projectCode?: string;
  campaignId?: string;
  requestId: string;
  purpose: string;
  model?: string;
  systemPrompt?: string;
  prompt: string;
  images?: GatewayImagePart[];
  maxTokens?: number;
  temperature?: number;
}

export interface GatewayInferReceipt {
  id: string;
  requestId: string;
  model: string;
  status: 'in_flight' | 'succeeded' | 'failed' | 'unknown';
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  responseText: string | null;
  reasoningText?: string | null;
  reasoningTokens?: number;
  latencyMs?: number;
  errorMessage: string | null;
  finishReason: string | null;
}

export type GatewayInferFn = (
  input: GatewayInferRequest,
) => Promise<{ request: GatewayInferReceipt; idempotent?: boolean }>;

export type GatewayInferStreamFn = (
  input: GatewayInferRequest,
  onDelta: (delta: GatewayStreamDelta) => void,
) => Promise<{ request: GatewayInferReceipt; idempotent?: boolean }>;

export const GATEWAY_PROVIDER_ROUTE = 'dofwd-gateway';

class AsyncDeltaQueue<T> {
  private items: T[] = [];
  private closed = false;
  private waiters: Array<(result: IteratorResult<T>) => void> = [];

  push(item: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: item, done: false });
    else this.items.push(item);
  }

  close(): void {
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      waiter({ value: undefined, done: true });
    }
  }

  async next(): Promise<IteratorResult<T>> {
    if (this.items.length > 0) {
      return { value: this.items.shift()!, done: false };
    }
    if (this.closed) {
      return { value: undefined, done: true };
    }
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }
}

/**
 * Bridges DeepSeek Harness `LlmAdapter` calls strictly through `apps/model-gateway`.
 * No external provider HTTP request is ever issued directly from the runtime.
 */
export class GatewayLlmAdapter extends LlmAdapter {
  private lastReceipt: GatewayInferReceipt | null = null;
  private lastIdempotent = false;
  private lastError: unknown = null;

  constructor(
    private readonly gatewayInfer: GatewayInferFn,
    private readonly baseRequest: Omit<GatewayInferRequest, 'systemPrompt' | 'prompt' | 'maxTokens' | 'temperature'>,
    private readonly gatewayInferStream?: GatewayInferStreamFn,
    private readonly images?: GatewayImagePart[],
  ) {
    super();
  }

  getReceipt(): { receipt: GatewayInferReceipt | null; idempotent: boolean; error: unknown } {
    return { receipt: this.lastReceipt, idempotent: this.lastIdempotent, error: this.lastError };
  }

  override providerInfo(provider: string) {
    return {
      id: provider,
      name: 'dofwd model-gateway',
      description: 'Authenticated proxy enforcing AES key isolation, billing ledger, and monthly budgets',
    };
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const id = model || 'auto';
    return {
      provider,
      id,
      name: model || 'gateway-auto',
    };
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const userPrompt = options.messages
      .filter((msg) => msg.role === 'user')
      .map((msg) => {
        if (typeof msg.content === 'string') return msg.content;
        const parts: string[] = [];
        for (const block of msg.content) {
          if (block.type === 'text') {
            parts.push(block.text);
          } else if (block.type === 'file') {
            // Align with `@deepseek-ai/dsh-llm` FileBlock contract: project file refs as handle text.
            const ref = block.attachment as { name?: string; filename?: string; bytes?: number };
            const label = ref.name ?? ref.filename ?? 'attachment';
            parts.push(`[附件: ${label}${ref.bytes ? ` · ${ref.bytes} bytes` : ''}]`);
          }
        }
        return parts.join('\n');
      })
      .join('\n\n');

    const reqPayload: GatewayInferRequest = {
      ...this.baseRequest,
      systemPrompt: options.system,
      prompt: userPrompt,
      ...(this.images && this.images.length > 0 ? { images: this.images } : {}),
      maxTokens: options.maxTokens,
      temperature: options.temperature,
    };

    if (this.gatewayInferStream) {
      const queue = new AsyncDeltaQueue<GatewayStreamDelta>();
      let streamError: unknown = null;
      const donePromise = this.gatewayInferStream(reqPayload, (delta) => {
        if (delta.delta) queue.push(delta);
      })
        .catch((err) => {
          streamError = err;
          return null;
        })
        .finally(() => {
          queue.close();
        });

      let openKind: 'thinking' | 'text' | null = null;
      let blockIdx = -1;
      let reasoningBuf = '';
      let textBuf = '';

      const closeOpenBlock = (): StreamChunk | null => {
        if (openKind === 'thinking') {
          openKind = null;
          return {
            type: 'block-end',
            index: blockIdx,
            block: { type: 'reasoning', text: reasoningBuf },
          };
        }
        if (openKind === 'text') {
          openKind = null;
          return {
            type: 'block-end',
            index: blockIdx,
            block: { type: 'text', text: textBuf },
          };
        }
        return null;
      };

      while (true) {
        const next = await queue.next();
        if (next.done) break;
        const delta = next.value;
        if (openKind !== delta.kind) {
          const closing = closeOpenBlock();
          if (closing) yield closing;
          blockIdx += 1;
          openKind = delta.kind;
          yield {
            type: 'block-start',
            index: blockIdx,
            blockType: delta.kind === 'thinking' ? 'reasoning' : 'text',
          };
        }
        if (delta.kind === 'thinking') {
          reasoningBuf += delta.delta;
          yield { type: 'reasoning-delta', index: blockIdx, text: delta.delta };
        } else {
          textBuf += delta.delta;
          yield { type: 'text-delta', index: blockIdx, text: delta.delta };
        }
      }

      const closing = closeOpenBlock();
      if (closing) yield closing;

      const res = await donePromise;
      if (streamError) {
        this.lastError = streamError;
        throw streamError;
      }
      if (!res) {
        throw new Error('模型网关流式响应未返回回执');
      }

      this.lastReceipt = res.request;
      this.lastIdempotent = Boolean(res.idempotent);

      // If upstream returned a non-streamed idempotent receipt, emit its blocks once.
      if (blockIdx === -1) {
        let fallbackIdx = 0;
        const reasoning = res.request.reasoningText?.trim() ?? '';
        if (reasoning) {
          yield { type: 'block-start', index: fallbackIdx, blockType: 'reasoning' };
          yield { type: 'reasoning-delta', index: fallbackIdx, text: reasoning };
          yield { type: 'block-end', index: fallbackIdx, block: { type: 'reasoning', text: reasoning } };
          fallbackIdx += 1;
        }
        const text = res.request.responseText ?? '';
        if (text) {
          yield { type: 'block-start', index: fallbackIdx, blockType: 'text' };
          yield { type: 'text-delta', index: fallbackIdx, text };
          yield { type: 'block-end', index: fallbackIdx, block: { type: 'text', text } };
        }
      }

      yield {
        type: 'usage',
        usage: {
          inputTokens: res.request.inputTokens,
          outputTokens: res.request.outputTokens,
          totalTokens: res.request.inputTokens + res.request.outputTokens,
          cacheReadTokens: res.request.cacheReadTokens,
          cacheWriteTokens: res.request.cacheWriteTokens,
        },
      };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }

    let res: { request: GatewayInferReceipt; idempotent?: boolean };
    try {
      res = await this.gatewayInfer(reqPayload);
    } catch (err) {
      this.lastError = err;
      throw err;
    }

    this.lastReceipt = res.request;
    this.lastIdempotent = Boolean(res.idempotent);

    let blockIdx = 0;
    const reasoning = res.request.reasoningText?.trim() ?? '';
    if (reasoning) {
      yield { type: 'block-start', index: blockIdx, blockType: 'reasoning' };
      yield { type: 'reasoning-delta', index: blockIdx, text: reasoning };
      yield { type: 'block-end', index: blockIdx, block: { type: 'reasoning', text: reasoning } };
      blockIdx += 1;
    }

    const text = res.request.responseText ?? '';
    if (text) {
      yield { type: 'block-start', index: blockIdx, blockType: 'text' };
      yield { type: 'text-delta', index: blockIdx, text };
      yield { type: 'block-end', index: blockIdx, block: { type: 'text', text } };
    }

    yield {
      type: 'usage',
      usage: {
        inputTokens: res.request.inputTokens,
        outputTokens: res.request.outputTokens,
        totalTokens: res.request.inputTokens + res.request.outputTokens,
        cacheReadTokens: res.request.cacheReadTokens,
        cacheWriteTokens: res.request.cacheWriteTokens,
      },
    };

    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}
