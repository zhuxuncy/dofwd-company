import {
  DomainError,
  type ImageAspectRatio,
  type ModelPricing,
  type ModelProviderKind,
  type ModelProviderScope,
  type ModelPurposeScope,
  type ModelReasoningMode,
  type ModelRegion,
  type ModelRequestKind,
  type ModelVendor,
} from '@dofwd-company/contracts';
import { deriveGatewayInternalToken } from '@dofwd-company/db';

export interface PublicModelConnection {
  id: string;
  scope: ModelProviderScope;
  enterpriseId: string | null;
  ownerUserId: string | null;
  providerKind: ModelProviderKind;
  vendor: ModelVendor;
  region: ModelRegion;
  name: string;
  baseUrl: string;
  keyHint: string | null;
  enabled: boolean;
  discoveredModelsJson: string[];
  discoveredModelCapsJson?: Record<string, string[]>;
  modelsSyncedAt: string | null;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicModelProvider {
  id: string;
  connectionId?: string | null;
  scope: ModelProviderScope;
  enterpriseId: string | null;
  ownerUserId: string | null;
  providerKind: ModelProviderKind;
  vendor: ModelVendor;
  region: ModelRegion;
  purposeScope: ModelPurposeScope;
  reasoningMode: ModelReasoningMode;
  name: string;
  baseUrl: string;
  defaultModel: string;
  keyHint: string | null;
  pricingJson: ModelPricing | null;
  enabled: boolean;
  isDefault: boolean;
  isReasoningDefault?: boolean;
  isVisionDefault?: boolean;
  isImageDefault: boolean;
  isVideoDefault: boolean;
  isAudioDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ModelRequestReceipt {
  id: string;
  enterpriseId: string;
  providerId: string;
  userId?: string | null;
  providerScope?: string;
  vendor?: string;
  requestKind?: string;
  projectCode?: string | null;
  campaignId?: string | null;
  requestId: string;
  purpose: string;
  model: string;
  status: 'in_flight' | 'succeeded' | 'failed' | 'unknown';
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  imageCount?: number;
  latencyMs?: number;
  billingCurrency?: string | null;
  costMicroCny?: number;
  costMicroUsd: number;
  pricingSource?: string;
  finishReason: string | null;
  responseText: string | null;
  reasoningText?: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export class ModelGatewayClient {
  private readonly baseUrl: string;
  private readonly internalToken: string;

  constructor(options: { baseUrl: string; sessionSecret: string }) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.internalToken = deriveGatewayInternalToken(options.sessionSecret);
  }

  private async request<T>(
    path: string,
    method: string,
    body?: unknown,
    timeoutMs = 95_000,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-gateway-token': this.internalToken,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new DomainError(
        'RETRYABLE_INFRA_ERROR',
        `模型网关暂不可用：${error instanceof Error ? error.message : String(error)}`,
        { operation: 'model-gateway.fetch' },
      );
    }

    const text = await response.text();
    const parsed = text ? (JSON.parse(text) as { error?: { code?: string; message?: string } }) : {};
    if (!response.ok) {
      const code = parsed.error?.code;
      const msg = parsed.error?.message ?? `模型网关返回 HTTP ${response.status}`;
      if (response.status === 404) throw new DomainError('NOT_FOUND', msg, { operation: 'model-gateway' });
      if (response.status === 409) throw new DomainError('CONFLICT', msg, { operation: 'model-gateway' });
      if (response.status === 401) throw new DomainError('UNAUTHORIZED', msg, { operation: 'model-gateway' });
      if (response.status === 403) throw new DomainError('FORBIDDEN', msg, { operation: 'model-gateway' });
      if (response.status === 429) throw new DomainError('QUOTA_EXCEEDED', msg, { operation: 'model-gateway' });
      if (response.status === 400) throw new DomainError('VALIDATION_ERROR', msg, { operation: 'model-gateway' });
      throw new DomainError(
        code === 'VALIDATION_ERROR' ? 'VALIDATION_ERROR' : 'PERMANENT_FAILURE',
        msg,
        { operation: 'model-gateway' },
      );
    }
    return parsed as T;
  }

  createConnection(input: {
    scope: ModelProviderScope;
    enterpriseId: string | null;
    ownerUserId?: string | null;
    providerKind?: ModelProviderKind;
    vendor: ModelVendor;
    region?: ModelRegion;
    name: string;
    baseUrl?: string;
    apiKey?: string;
    enabled?: boolean;
    createdById: string;
  }) {
    return this.request<{ connection: PublicModelConnection }>('/internal/connections', 'POST', input);
  }

  updateConnection(
    connectionId: string,
    input: {
      vendor?: ModelVendor;
      region?: ModelRegion;
      name?: string;
      baseUrl?: string;
      apiKey?: string;
      enabled?: boolean;
    },
  ) {
    return this.request<{ connection: PublicModelConnection }>(
      `/internal/connections/${connectionId}`,
      'PATCH',
      input,
    );
  }

  testConnection(connectionId: string) {
    return this.request<{
      ok: boolean;
      latencyMs: number;
      message: string;
      models: string[];
      connection: PublicModelConnection;
    }>(`/internal/connections/${connectionId}/test`, 'POST');
  }

  syncConnectionModels(connectionId: string) {
    return this.request<{ models: string[]; connection: PublicModelConnection }>(
      `/internal/connections/${connectionId}/sync-models`,
      'POST',
    );
  }

  probeConnection(input: {
    connectionId?: string;
    vendor: ModelVendor;
    region?: ModelRegion;
    baseUrl?: string;
    apiKey?: string;
  }) {
    return this.request<{ ok: boolean; latencyMs: number; message: string; models: string[] }>(
      '/internal/connections/probe',
      'POST',
      input,
    );
  }

  ensureConnectionModel(
    connectionId: string,
    input: {
      model: string;
      purposeScope?: ModelPurposeScope;
      reasoningMode?: ModelReasoningMode;
      name?: string;
      createdById: string;
    },
  ) {
    return this.request<{ provider: PublicModelProvider; created: boolean }>(
      `/internal/connections/${connectionId}/ensure-model`,
      'POST',
      input,
    );
  }

  createProvider(input: {
    connectionId?: string;
    scope: ModelProviderScope;
    enterpriseId: string | null;
    ownerUserId?: string | null;
    providerKind: ModelProviderKind;
    vendor?: ModelVendor;
    region?: ModelRegion;
    purposeScope?: ModelPurposeScope;
    reasoningMode?: ModelReasoningMode;
    name: string;
    baseUrl?: string;
    defaultModel: string;
    apiKey?: string;
    pricingJson?: ModelPricing | null;
    enabled?: boolean;
    isDefault?: boolean;
    isReasoningDefault?: boolean;
    isVisionDefault?: boolean;
    isImageDefault?: boolean;
    isVideoDefault?: boolean;
    isAudioDefault?: boolean;
    createdById: string;
  }) {
    return this.request<{ provider: PublicModelProvider }>('/internal/providers', 'POST', input);
  }

  updateProvider(
    providerId: string,
    input: {
      connectionId?: string;
      vendor?: ModelVendor;
      region?: ModelRegion;
      purposeScope?: ModelPurposeScope;
      reasoningMode?: ModelReasoningMode;
      name?: string;
      baseUrl?: string;
      defaultModel?: string;
      apiKey?: string;
      pricingJson?: ModelPricing | null;
      enabled?: boolean;
      isDefault?: boolean;
      isReasoningDefault?: boolean;
      isVisionDefault?: boolean;
      isImageDefault?: boolean;
      isVideoDefault?: boolean;
      isAudioDefault?: boolean;
    },
  ) {
    return this.request<{ provider: PublicModelProvider }>(
      `/internal/providers/${providerId}`,
      'PATCH',
      input,
    );
  }

  testProvider(providerId: string) {
    return this.request<{ ok: boolean; latencyMs: number; message: string; sampleModel: string }>(
      `/internal/providers/${providerId}/test`,
      'POST',
    );
  }

  fetchCatalog(input: {
    providerId?: string;
    vendor: ModelVendor;
    region?: ModelRegion;
    purposeScope?: 'all' | ModelPurposeScope;
    baseUrl?: string;
    apiKey?: string;
  }) {
    return this.request<{ models: string[] }>('/internal/providers/catalog', 'POST', input);
  }

  probeProvider(input: {
    providerId?: string;
    vendor: ModelVendor;
    region?: ModelRegion;
    purposeScope?: ModelPurposeScope;
    baseUrl?: string;
    model: string;
    apiKey?: string;
  }) {
    return this.request<{ ok: boolean; latencyMs: number; message: string; sampleModel: string }>(
      '/internal/providers/probe',
      'POST',
      input,
    );
  }

  async infer(input: {
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    routingPurpose?: 'chat' | 'reasoning' | 'vision';
    requestKind?: ModelRequestKind;
    projectCode?: string;
    campaignId?: string;
    requestId: string;
    purpose: string;
    model?: string;
    systemPrompt?: string;
    prompt: string;
    images?: Array<{ mimeType: string; dataBase64: string; name?: string }>;
    maxTokens?: number;
    temperature?: number;
  }) {
    const res = await this.request<{
      request: ModelRequestReceipt;
      idempotent: boolean;
      reasoningText?: string | null;
    }>('/internal/infer', 'POST', input);
    if (res.reasoningText && !res.request.reasoningText) {
      res.request.reasoningText = res.reasoningText;
    }
    return res;
  }

  async inferStream(
    input: {
      enterpriseId: string;
      userId?: string;
      providerId?: string;
      routingPurpose?: 'chat' | 'reasoning' | 'vision';
      requestKind?: ModelRequestKind;
      projectCode?: string;
      campaignId?: string;
      requestId: string;
      purpose: string;
      model?: string;
      systemPrompt?: string;
      prompt: string;
      images?: Array<{ mimeType: string; dataBase64: string; name?: string }>;
      maxTokens?: number;
      temperature?: number;
    },
    onDelta: (delta: { kind: 'thinking' | 'text'; delta: string }) => void,
    timeoutMs = 155_000,
  ): Promise<{ request: ModelRequestReceipt; idempotent: boolean; reasoningText?: string | null }> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/internal/infer-stream`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'x-gateway-token': this.internalToken,
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new DomainError(
        'RETRYABLE_INFRA_ERROR',
        `模型网关流式连接暂不可用：${error instanceof Error ? error.message : String(error)}`,
        { operation: 'model-gateway.infer-stream' },
      );
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!response.ok || !contentType.includes('text/event-stream')) {
      const text = await response.text();
      const parsed = text
        ? (JSON.parse(text) as {
            request?: ModelRequestReceipt;
            idempotent?: boolean;
            reasoningText?: string | null;
            error?: { code?: string; message?: string };
          })
        : {};
      if (!response.ok) {
        const code = parsed.error?.code;
        const msg = parsed.error?.message ?? `模型网关返回 HTTP ${response.status}`;
        if (response.status === 404) throw new DomainError('NOT_FOUND', msg, { operation: 'model-gateway' });
        if (response.status === 409) throw new DomainError('CONFLICT', msg, { operation: 'model-gateway' });
        if (response.status === 401) throw new DomainError('UNAUTHORIZED', msg, { operation: 'model-gateway' });
        if (response.status === 403) throw new DomainError('FORBIDDEN', msg, { operation: 'model-gateway' });
        if (response.status === 429) throw new DomainError('QUOTA_EXCEEDED', msg, { operation: 'model-gateway' });
        if (response.status === 400) throw new DomainError('VALIDATION_ERROR', msg, { operation: 'model-gateway' });
        throw new DomainError(
          code === 'VALIDATION_ERROR' ? 'VALIDATION_ERROR' : 'PERMANENT_FAILURE',
          msg,
          { operation: 'model-gateway' },
        );
      }
      if (parsed.request) {
        if (parsed.reasoningText && !parsed.request.reasoningText) {
          parsed.request.reasoningText = parsed.reasoningText;
        }
        return {
          request: parsed.request,
          idempotent: Boolean(parsed.idempotent),
          reasoningText: parsed.reasoningText ?? null,
        };
      }
      throw new DomainError('PERMANENT_FAILURE', '模型网关未返回流式响应体', {
        operation: 'model-gateway.infer-stream',
      });
    }

    if (!response.body) {
      throw new DomainError('PERMANENT_FAILURE', '模型网关流式响应体为空', {
        operation: 'model-gateway.infer-stream',
      });
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalPayload: { request: ModelRequestReceipt; idempotent: boolean; reasoningText?: string | null } | null = null;
    let streamError: DomainError | null = null;

    const processFrame = (block: string) => {
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const rawLine of block.split('\n')) {
        const line = rawLine.replace(/\r$/, '');
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (dataLines.length === 0) return;
      const rawData = dataLines.join('\n');
      try {
        const parsed = JSON.parse(rawData) as Record<string, unknown>;
        if (eventName === 'delta') {
          const kind = parsed.kind === 'thinking' ? 'thinking' : 'text';
          const delta = typeof parsed.delta === 'string' ? parsed.delta : '';
          if (delta) onDelta({ kind, delta });
        } else if (eventName === 'done') {
          const reqReceipt = parsed.request as ModelRequestReceipt;
          const reasoningText = typeof parsed.reasoningText === 'string' ? parsed.reasoningText : null;
          if (reasoningText && !reqReceipt.reasoningText) {
            reqReceipt.reasoningText = reasoningText;
          }
          finalPayload = {
            request: reqReceipt,
            idempotent: Boolean(parsed.idempotent),
            reasoningText,
          };
        } else if (eventName === 'error') {
          const errObj = parsed.error as { message?: string } | undefined;
          streamError = new DomainError('PERMANENT_FAILURE', errObj?.message ?? '流式推理失败', {
            operation: 'model-gateway.infer-stream',
          });
        }
      } catch {
        // Ignore malformed frame.
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep = buffer.indexOf('\n\n');
      while (sep !== -1) {
        processFrame(buffer.slice(0, sep));
        buffer = buffer.slice(sep + 2);
        sep = buffer.indexOf('\n\n');
      }
    }
    if (buffer.trim()) {
      processFrame(buffer);
    }

    if (streamError) throw streamError;
    if (!finalPayload) {
      throw new DomainError('RETRYABLE_INFRA_ERROR', '流式推理提前中断，未收到完成回执', {
        operation: 'model-gateway.infer-stream',
      });
    }
    return finalPayload;
  }

  generateAudio(input: {
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    projectCode?: string;
    campaignId?: string;
    requestId: string;
    purpose: string;
    prompt: string;
    voice?: string;
  }) {
    return this.request<{
      request: ModelRequestReceipt;
      mediaBase64: string;
      mimeType: string;
      durationSeconds: number;
    }>('/internal/generate-audio', 'POST', input, 65_000);
  }

  generateVideo(input: {
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    projectCode?: string;
    campaignId?: string;
    requestId: string;
    purpose: string;
    prompt: string;
    durationSeconds?: number;
    firstFrameBase64?: string;
    firstFrameMimeType?: string;
    aspectRatio?: 'landscape' | 'portrait';
  }) {
    return this.request<{
      request: ModelRequestReceipt;
      mediaBase64: string;
      mimeType: string;
      durationSeconds: number;
    }>('/internal/generate-video', 'POST', input, 180_000);
  }

  getSpeechOptions(enterpriseId: string) {
    return this.request<{
      models: Array<{
        id: string;
        label: string;
        providerKind: 'local' | 'cloud' | 'synthetic_mock';
        providerId?: string;
        vendor: string;
        isLocalFree: boolean;
        supportsDelivery: boolean;
        supportsTranscribe: boolean;
        voices: Array<{ id: string; label: string; locale?: string }>;
        rateHint: string;
      }>;
    }>('/internal/speech/options', 'POST', { enterpriseId }, 15_000);
  }

  estimateSpeech(input: {
    modelId: string;
    text?: string;
    durationMs?: number;
    isLocalFree?: boolean;
  }) {
    return this.request<{
      modelId: string;
      units: number;
      unitKind: 'characters' | 'milliseconds';
      estimatedMicroUsd: number;
      estimatedMicroCny: number;
      isLocalFree: boolean;
      rateHint: string;
    }>('/internal/speech/estimate', 'POST', input, 15_000);
  }

  synthesizeSpeech(input: {
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    modelId: string;
    voiceId?: string;
    text: string;
    delivery?: { speed?: number; emotion?: string };
    submissionId: string;
    projectCode?: string;
    campaignId?: string;
  }) {
    return this.request<{
      wavBase64: string;
      mimeType: 'audio/wav';
      durationMs: number;
      isLocalFree: boolean;
      costMicroUsd: number;
      costMicroCny: number;
      modelId: string;
      voiceId: string;
    }>('/internal/speech/synthesize', 'POST', input, 90_000);
  }

  transcribeSpeech(input: {
    enterpriseId: string;
    modelId?: string;
    textHint?: string;
    durationMs?: number;
    audioBase64?: string;
    submissionId: string;
  }) {
    return this.request<{
      text: string;
      words: Array<{ text: string; startMs: number; endMs: number }>;
      cues: Array<{ startMs: number; endMs: number; text: string }>;
      durationMs: number;
      isLocalFree: boolean;
      costMicroUsd: number;
      costMicroCny: number;
      modelId: string;
    }>('/internal/speech/transcribe', 'POST', input, 75_000);
  }

  generateImage(input: {
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    projectCode?: string;
    campaignId?: string;
    requestId: string;
    purpose: string;
    prompt: string;
    aspectRatio?: ImageAspectRatio;
    referenceImageBase64?: string;
    referenceImageMimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
    referenceImages?: Array<{
      base64: string;
      mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
    }>;
  }) {
    return this.request<{
      request: ModelRequestReceipt;
      imageBase64: string;
      mimeType: string;
      revisedPrompt: string | null;
    }>('/internal/generate-image', 'POST', input, 210_000);
  }

  syncProviderBalance(providerId: string, fetchedById: string) {
    return this.request<{
      supported: boolean;
      snapshot: {
        id: string;
        providerId: string;
        vendor: string;
        currency: string;
        totalBalanceMicro: number;
        grantedBalanceMicro: number;
        toppedUpBalanceMicro: number;
        fetchedAt: string;
      } | null;
      message: string;
    }>(`/internal/providers/${providerId}/balance`, 'POST', { fetchedById });
  }

  nativeWebSearch(input: {
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    connectionId?: string;
    query: string;
    maxResults?: number;
    timeRange?: 'any' | 'day' | 'week' | 'month' | 'year';
    topic?: 'general' | 'news';
    includeDomains?: string[];
  }) {
    return this.request<
      | {
          available: false;
          conflict?: boolean;
          query: string;
          summary: string;
          results: Array<{
            title: string;
            url: string;
            snippet: string;
            publishedAt: string | null;
            source: string | null;
          }>;
          message: string;
        }
      | {
          available: true;
          providerId: string | null;
          connectionId?: string | null;
          providerName: string;
          vendor: 'qwen' | 'gemini' | 'openai' | 'kimi';
          model: string;
          scope: 'enterprise' | 'platform';
          query: string;
          summary: string;
          results: Array<{
            title: string;
            url: string;
            snippet: string;
            publishedAt: string | null;
            source: string | null;
          }>;
          latencyMs: number;
        }
    >('/internal/web-search', 'POST', input, 55_000);
  }
}
