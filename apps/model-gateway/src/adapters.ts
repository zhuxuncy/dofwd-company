import {
  deriveModelCapabilities,
  detectMediaKind,
  isAudioOnlyModelId,
  isImageOnlyModelId,
  isNativeWebSearchVendor,
  isVideoOnlyModelId,
  type ModelProviderKind,
  type ModelPurpose,
  type ModelPurposeScope,
  type ModelVendor,
} from '@dofwd-company/contracts';

// 推理/思考模型的 max_tokens 同时包含思考过程与最终正文，默认 4096 避免思考链耗尽额度导致正文为空。
export const DEFAULT_MAX_OUTPUT_TOKENS = 4096;

export interface ProviderInvokeTarget {
  providerKind: ModelProviderKind;
  vendor?: ModelVendor;
  purposeScope?: ModelPurposeScope;
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string | null;
}

export interface ProviderImagePart {
  mimeType: string;
  dataBase64: string;
  name?: string;
}

export interface ProviderStreamDelta {
  kind: 'thinking' | 'text';
  delta: string;
}

export interface ProviderInferInput {
  systemPrompt?: string;
  prompt: string;
  images?: ProviderImagePart[];
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

export type AdapterOutcome =
  | {
      outcome: 'succeeded';
      responseText: string;
      reasoningText?: string | null;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      reasoningTokens: number;
      latencyMs: number;
      finishReason: string;
    }
  | {
      outcome: 'failed';
      errorMessage: string;
    }
  | {
      outcome: 'unknown';
      errorMessage: string;
    };

export type ProviderBalanceResult =
  | {
      supported: true;
      currency: 'CNY' | 'USD';
      totalBalanceMicro: number;
      grantedBalanceMicro: number;
      toppedUpBalanceMicro: number;
      rawJson: Record<string, unknown>;
      message: string;
    }
  | {
      supported: false;
      message: string;
    };

export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  sampleModel: string;
}

const NON_CHAT_MODEL_PATTERN =
  /embedding|whisper|tts|dall-e|moderation|rerank|speech|video|imagen|veo|music|realtime|transcri(?:be|ption)|sora|image-generation|gpt-image|chatgpt-image/i;

const PURE_NON_GENERATIVE_PATTERN = /embedding|moderation|rerank|text-embedding|bge-/i;

function mapDashScopeCapabilities(
  modelId: string,
  rawCaps: readonly string[],
  rawFeatures: readonly string[] = [],
): string[] {
  const out = new Set<string>();
  for (const cap of rawCaps) {
    switch (cap) {
      case 'TG':
      case 'Multimodal-Omni':
      case 'Realtime-Omni':
      case 'Realtime-Chatting':
        out.add('chat');
        break;
      case 'Reasoning':
        out.add('reasoning');
        break;
      case 'VU':
        out.add('vision');
        break;
      case 'IG':
        out.add('image');
        break;
      case 'VG':
        out.add('video');
        break;
      case 'TTS':
      case 'Realtime-Text-to-Speech':
      case 'ASR':
      case 'Realtime-ASR':
      case 'AU':
      case 'Realtime-Audio-Translate':
        out.add('audio');
        break;
      default:
        break;
    }
    if (cap === 'Multimodal-Omni' || cap === 'Realtime-Omni') {
      out.add('vision');
    }
  }
  const lower = modelId.toLowerCase();
  const isChatText = rawCaps.includes('TG') || rawCaps.includes('Multimodal-Omni');
  if (
    rawFeatures.includes('web-search') &&
    isChatText &&
    !lower.includes('realtime') &&
    !lower.startsWith('qwen-audio-')
  ) {
    out.add('web_search');
  }
  return [...out];
}

function deriveCapsMap(vendor: ModelVendor, ids: readonly string[]): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const id of ids) {
    const c = deriveModelCapabilities({ vendor, model: id, reasoningMode: 'auto' });
    const list: string[] = [];
    if (c.chat) list.push('chat');
    if (c.reasoning) list.push('reasoning');
    if (c.vision) list.push('vision');
    if (c.image) list.push('image');
    if (c.video) list.push('video');
    if (c.audio) list.push('audio');
    if (vendor === 'custom' && !c.mediaOnly) {
      if (!list.includes('reasoning')) list.push('reasoning');
      if (!list.includes('vision')) list.push('vision');
    }
    if (
      isNativeWebSearchVendor(vendor) &&
      c.chat &&
      !c.mediaOnly &&
      !id.toLowerCase().includes('realtime')
    ) {
      list.push('web_search');
    }
    map[id] = list;
  }
  return map;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function isTimeoutOrNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    error.name === 'TypeError' ||
    /timeout|aborted|fetch failed|econnreset|socket/i.test(error.message)
  );
}

/**
 * Extracts inline `<think>...</think>` reasoning blocks emitted by reasoning models
 * so raw tags never leak into visible chat prose.
 */
export function extractThinkTag(rawText: string): {
  cleanText: string;
  extractedReasoning: string | null;
} {
  const match = rawText.match(/<think>([\s\S]*?)<\/think>/i);
  if (!match) {
    return { cleanText: rawText, extractedReasoning: null };
  }
  const reasoning = match[1]?.trim() || null;
  const cleanText = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  return { cleanText, extractedReasoning: reasoning };
}

function invokeSyntheticMock(target: ProviderInvokeTarget, input: ProviderInferInput): AdapterOutcome {
  if (input.prompt.includes('[SIMULATE_TIMEOUT]')) {
    return {
      outcome: 'unknown',
      errorMessage: '模拟上游超时：结果不确定，禁止同 requestId 盲目重试',
    };
  }
  if (input.prompt.includes('[SIMULATE_ERROR]')) {
    return {
      outcome: 'failed',
      errorMessage: '模拟上游拒绝：请求参数不合法',
    };
  }

  const inputTokens = estimateTokens(`${input.systemPrompt ?? ''}\n${input.prompt}`) + (input.images?.length ?? 0) * 120;
  const snippet = input.prompt.replace(/\s+/g, ' ').slice(0, 60);
  const imageNote =
    input.images && input.images.length > 0
      ? `已查看 ${input.images.length} 张附件图片（${input.images.map((im) => im.name || 'image').join('、')}）。`
      : '';
  const responseText = `[合成模拟 · ${target.model}] 已收到指令「${snippet}」。${imageNote}本响应来自零费用 synthetic_mock 提供商，仅用于连通性与幂等回执验收。`;
  const outputTokens = estimateTokens(responseText);
  const shouldEmitThinking =
    /reason|think|r1|qwq/i.test(target.model) ||
    /\[REASONING\]|定位|复盘|分析|策划|总结|思考/i.test(input.prompt) ||
    Boolean(input.images?.length);
  const reasoningText = shouldEmitThinking
    ? `1. 已核验当前指令意图与角色边界。${input.images?.length ? `\n2. 已接收 ${input.images.length} 张图片并准备视觉解析。` : '\n2. 已对齐公司产品档案、生效 Skill 与授权参考资料（零越权读取）。'}\n3. 组织结构化结论并确保不编造未授权数据。`
    : null;

  return {
    outcome: 'succeeded',
    responseText,
    reasoningText,
    inputTokens,
    outputTokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: reasoningText ? estimateTokens(reasoningText) : 0,
    latencyMs: 12,
    finishReason: 'stop',
  };
}

async function invokeOpenAiCompatible(
  target: ProviderInvokeTarget,
  input: ProviderInferInput,
): Promise<AdapterOutcome> {
  const endpoint = `${target.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const messages: Array<{ role: string; content: string | Array<Record<string, unknown>> }> = [];
  if (input.systemPrompt?.trim()) {
    messages.push({ role: 'system', content: input.systemPrompt.trim() });
  }
  if (input.images && input.images.length > 0) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: input.prompt },
        ...input.images.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` },
        })),
      ],
    });
  } else {
    messages.push({ role: 'user', content: input.prompt });
  }

  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;

  const startedAt = Date.now();
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: target.model,
        messages,
        max_tokens: input.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
        temperature: input.temperature ?? 0.4,
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? 90_000),
    });

    const rawText = await response.text();
    if (!response.ok) {
      return {
        outcome: 'failed',
        errorMessage: `上游返回 HTTP ${response.status}：${rawText.slice(0, 240)}`,
      };
    }

    const parsed = JSON.parse(rawText) as {
      choices?: Array<{
        message?: {
          content?: string;
          reasoning_content?: string;
          reasoning?: string;
        };
        finish_reason?: string;
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_cache_hit_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };
    const choice = parsed.choices?.[0];
    const rawContent = choice?.message?.content ?? '';
    const explicitReasoning =
      choice?.message?.reasoning_content?.trim() ||
      choice?.message?.reasoning?.trim() ||
      null;
    const { cleanText, extractedReasoning } = explicitReasoning
      ? { cleanText: rawContent, extractedReasoning: explicitReasoning }
      : extractThinkTag(rawContent);
    const responseText = cleanText;
    const cacheReadTokens = Number(
      parsed.usage?.prompt_tokens_details?.cached_tokens ??
        parsed.usage?.prompt_cache_hit_tokens ??
        0,
    );
    const reasoningTokens = Number(parsed.usage?.completion_tokens_details?.reasoning_tokens ?? 0);
    return {
      outcome: 'succeeded',
      responseText,
      reasoningText: extractedReasoning,
      inputTokens: Number(parsed.usage?.prompt_tokens ?? estimateTokens(input.prompt)),
      outputTokens: Number(parsed.usage?.completion_tokens ?? estimateTokens(responseText)),
      cacheReadTokens: Number.isFinite(cacheReadTokens) ? Math.max(0, cacheReadTokens) : 0,
      cacheWriteTokens: 0,
      reasoningTokens: Number.isFinite(reasoningTokens) ? Math.max(0, reasoningTokens) : 0,
      latencyMs: Date.now() - startedAt,
      finishReason: choice?.finish_reason ?? 'stop',
    };
  } catch (error) {
    if (isTimeoutOrNetworkError(error)) {
      return {
        outcome: 'unknown',
        errorMessage: `网络或超时异常（结果不确定）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return {
      outcome: 'failed',
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

async function invokeAnthropic(target: ProviderInvokeTarget, input: ProviderInferInput): Promise<AdapterOutcome> {
  const base = (target.baseUrl || 'https://api.anthropic.com').replace(/\/$/, '');
  const endpoint = `${base}/v1/messages`;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
  };
  if (target.apiKey) headers['x-api-key'] = target.apiKey;

  const userContent =
    input.images && input.images.length > 0
      ? [
          ...input.images.map((img) => ({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType, data: img.dataBase64 },
          })),
          { type: 'text', text: input.prompt },
        ]
      : input.prompt;
  const body: Record<string, unknown> = {
    model: target.model,
    max_tokens: input.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    messages: [{ role: 'user', content: userContent }],
  };
  if (input.systemPrompt?.trim()) body.system = input.systemPrompt.trim();
  if (input.temperature !== undefined) body.temperature = input.temperature;

  const startedAt = Date.now();
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs ?? 90_000),
    });
    const rawText = await response.text();
    if (!response.ok) {
      return {
        outcome: 'failed',
        errorMessage: `Anthropic 返回 HTTP ${response.status}：${rawText.slice(0, 240)}`,
      };
    }

    const parsed = JSON.parse(rawText) as {
      content?: Array<{ type?: string; text?: string; thinking?: string }>;
      stop_reason?: string;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
    };
    const responseText = (parsed.content ?? [])
      .filter((item) => item.type === 'text')
      .map((item) => item.text ?? '')
      .join('');
    const reasoningText = (parsed.content ?? [])
      .filter((item) => item.type === 'thinking')
      .map((item) => item.thinking ?? '')
      .join('\n')
      .trim() || null;
    const rawInput = Number(parsed.usage?.input_tokens ?? estimateTokens(input.prompt));
    const cacheReadTokens = Math.max(0, Number(parsed.usage?.cache_read_input_tokens ?? 0));
    const cacheWriteTokens = Math.max(0, Number(parsed.usage?.cache_creation_input_tokens ?? 0));
    return {
      outcome: 'succeeded',
      responseText,
      reasoningText,
      // Normalize Anthropic inputTokens to include cache reads so billing math matches OpenAI.
      inputTokens: rawInput + cacheReadTokens,
      outputTokens: Number(parsed.usage?.output_tokens ?? estimateTokens(responseText)),
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens: reasoningText ? estimateTokens(reasoningText) : 0,
      latencyMs: Date.now() - startedAt,
      finishReason: parsed.stop_reason ?? 'end_turn',
    };
  } catch (error) {
    if (isTimeoutOrNetworkError(error)) {
      return {
        outcome: 'unknown',
        errorMessage: `Anthropic 网络或超时异常（结果不确定）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return {
      outcome: 'failed',
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

async function invokeGemini(target: ProviderInvokeTarget, input: ProviderInferInput): Promise<AdapterOutcome> {
  const base = (target.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
  const endpoint = `${base}/v1beta/models/${encodeURIComponent(target.model)}:generateContent`;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (target.apiKey) headers['x-goog-api-key'] = target.apiKey;

  const geminiParts: Array<Record<string, unknown>> = [];
  if (input.images && input.images.length > 0) {
    for (const img of input.images) {
      geminiParts.push({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } });
    }
  }
  geminiParts.push({ text: input.prompt });
  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts: geminiParts }],
    generationConfig: {
      maxOutputTokens: input.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      temperature: input.temperature ?? 0.4,
    },
  };
  if (input.systemPrompt?.trim()) {
    body.systemInstruction = { parts: [{ text: input.systemPrompt.trim() }] };
  }

  const startedAt = Date.now();
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs ?? 90_000),
    });

    const rawText = await response.text();
    if (!response.ok) {
      return {
        outcome: 'failed',
        errorMessage: `Gemini 返回 HTTP ${response.status}：${rawText.slice(0, 240)}`,
      };
    }

    const parsed = JSON.parse(rawText) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        finishReason?: string;
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        cachedContentTokenCount?: number;
        thoughtsTokenCount?: number;
      };
    };
    const candidate = parsed.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const responseText = parts
      .filter((p) => !p.thought)
      .map((p) => p.text ?? '')
      .join('');
    const reasoningText = parts
      .filter((p) => Boolean(p.thought))
      .map((p) => p.text ?? '')
      .join('\n')
      .trim() || null;
    return {
      outcome: 'succeeded',
      responseText,
      reasoningText,
      inputTokens: Number(parsed.usageMetadata?.promptTokenCount ?? estimateTokens(input.prompt)),
      outputTokens: Number(parsed.usageMetadata?.candidatesTokenCount ?? estimateTokens(responseText)),
      cacheReadTokens: Math.max(0, Number(parsed.usageMetadata?.cachedContentTokenCount ?? 0)),
      cacheWriteTokens: 0,
      reasoningTokens: Math.max(0, Number(parsed.usageMetadata?.thoughtsTokenCount ?? 0)),
      latencyMs: Date.now() - startedAt,
      finishReason: candidate?.finishReason ?? 'STOP',
    };
  } catch (error) {
    if (isTimeoutOrNetworkError(error)) {
      return {
        outcome: 'unknown',
        errorMessage: `Gemini 网络或超时异常（结果不确定）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return {
      outcome: 'failed',
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function invokeProvider(
  target: ProviderInvokeTarget,
  input: ProviderInferInput,
): Promise<AdapterOutcome> {
  const vendor = target.vendor ?? target.providerKind;
  const mediaKind = detectMediaKind(vendor, target.model);
  if (target.purposeScope === 'audio' || mediaKind === 'audio') {
    return {
      outcome: 'failed',
      errorMessage: '纯音频/语音模型不能用于文本推理调用，请在默认模型中单独指定对话或推理模型',
    };
  }
  if (target.purposeScope === 'video' || mediaKind === 'video') {
    return {
      outcome: 'failed',
      errorMessage: '纯视频生成模型不能用于文本推理调用，请在默认模型中单独指定对话或推理模型',
    };
  }
  if (target.purposeScope === 'image' || mediaKind === 'image') {
    return {
      outcome: 'failed',
      errorMessage: '纯图片生成模型不能用于文本推理调用，请在默认模型中单独指定对话或推理模型',
    };
  }
  if (target.providerKind === 'synthetic_mock') {
    return invokeSyntheticMock(target, input);
  }
  if (target.providerKind === 'anthropic') {
    return invokeAnthropic(target, input);
  }
  if (target.providerKind === 'gemini') {
    return invokeGemini(target, input);
  }
  return invokeOpenAiCompatible(target, input);
}

/**
 * Splits inline `<think>...</think>` tags incrementally during SSE streaming so
 * thinking tokens flow cleanly to the collapsible Thinking block and never flash in prose.
 */
function createThinkTagStreamSplitter(onDelta: (delta: ProviderStreamDelta) => void) {
  let inThink = false;
  let pending = '';
  let textBuf = '';
  let thinkingBuf = '';

  const emitThinking = (chunk: string) => {
    if (!chunk) return;
    thinkingBuf += chunk;
    onDelta({ kind: 'thinking', delta: chunk });
  };
  const emitText = (chunk: string) => {
    if (!chunk) return;
    textBuf += chunk;
    onDelta({ kind: 'text', delta: chunk });
  };

  return {
    push(raw: string) {
      pending += raw;
      while (pending.length > 0) {
        if (!inThink) {
          const openIdx = pending.search(/<think>/i);
          if (openIdx !== -1) {
            if (openIdx > 0) emitText(pending.slice(0, openIdx));
            pending = pending.slice(openIdx + '<think>'.length);
            inThink = true;
            continue;
          }
          // Hold back a short suffix that could be the prefix of `<think>`.
          const partialIdx = pending.lastIndexOf('<');
          if (partialIdx !== -1 && '<think>'.startsWith(pending.slice(partialIdx).toLowerCase())) {
            if (partialIdx > 0) emitText(pending.slice(0, partialIdx));
            pending = pending.slice(partialIdx);
            break;
          }
          emitText(pending);
          pending = '';
        } else {
          const closeIdx = pending.search(/<\/think>/i);
          if (closeIdx !== -1) {
            if (closeIdx > 0) emitThinking(pending.slice(0, closeIdx));
            pending = pending.slice(closeIdx + '</think>'.length);
            inThink = false;
            continue;
          }
          const partialIdx = pending.lastIndexOf('<');
          if (partialIdx !== -1 && '</think>'.startsWith(pending.slice(partialIdx).toLowerCase())) {
            if (partialIdx > 0) emitThinking(pending.slice(0, partialIdx));
            pending = pending.slice(partialIdx);
            break;
          }
          emitThinking(pending);
          pending = '';
        }
      }
    },
    flush() {
      if (pending) {
        if (inThink) emitThinking(pending);
        else emitText(pending);
        pending = '';
      }
      return {
        text: textBuf.trim(),
        thinking: thinkingBuf.trim() || null,
      };
    },
  };
}

async function consumeSseFrames(
  response: Response,
  onFrame: (eventName: string, data: string) => void,
): Promise<void> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (block: string) => {
    const lines = block.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const rawLine of lines) {
      const line = rawLine.replace(/\r$/, '');
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length > 0) {
      onFrame(eventName, dataLines.join('\n'));
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep = buffer.indexOf('\n\n');
    while (sep !== -1) {
      dispatchBlock(buffer.slice(0, sep));
      buffer = buffer.slice(sep + 2);
      sep = buffer.indexOf('\n\n');
    }
  }
  if (buffer.trim()) {
    dispatchBlock(buffer);
  }
}

async function invokeSyntheticMockStream(
  target: ProviderInvokeTarget,
  input: ProviderInferInput,
  onDelta: (delta: ProviderStreamDelta) => void,
): Promise<AdapterOutcome> {
  const outcome = invokeSyntheticMock(target, input);
  if (outcome.outcome !== 'succeeded') return outcome;

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const chunkSize = 14;
  if (outcome.reasoningText) {
    for (let i = 0; i < outcome.reasoningText.length; i += chunkSize) {
      onDelta({ kind: 'thinking', delta: outcome.reasoningText.slice(i, i + chunkSize) });
      await sleep(6);
    }
  }
  for (let i = 0; i < outcome.responseText.length; i += chunkSize) {
    onDelta({ kind: 'text', delta: outcome.responseText.slice(i, i + chunkSize) });
    await sleep(6);
  }
  return outcome;
}

async function invokeOpenAiCompatibleStream(
  target: ProviderInvokeTarget,
  input: ProviderInferInput,
  onDelta: (delta: ProviderStreamDelta) => void,
): Promise<AdapterOutcome> {
  const endpoint = `${target.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const messages: Array<{ role: string; content: string | Array<Record<string, unknown>> }> = [];
  if (input.systemPrompt?.trim()) {
    messages.push({ role: 'system', content: input.systemPrompt.trim() });
  }
  if (input.images && input.images.length > 0) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: input.prompt },
        ...input.images.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` },
        })),
      ],
    });
  } else {
    messages.push({ role: 'user', content: input.prompt });
  }

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
  };
  if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;

  const startedAt = Date.now();
  let emittedAny = false;
  let explicitReasoning = '';
  let finishReason = 'stop';
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let reasoningTokens = 0;
  const splitter = createThinkTagStreamSplitter((d) => {
    emittedAny = true;
    onDelta(d);
  });

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: target.model,
        messages,
        max_tokens: input.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
        temperature: input.temperature ?? 0.4,
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? 150_000),
    });

    if (!response.ok) {
      const rawText = await response.text().catch(() => '');
      return {
        outcome: 'failed',
        errorMessage: `上游返回 HTTP ${response.status}：${rawText.slice(0, 240)}`,
      };
    }

    await consumeSseFrames(response, (_ev, data) => {
      if (data === '[DONE]') return;
      let parsed: {
        choices?: Array<{
          delta?: { content?: string; reasoning_content?: string; reasoning?: string };
          finish_reason?: string | null;
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_cache_hit_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
          completion_tokens_details?: { reasoning_tokens?: number };
        };
      };
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      const choice = parsed.choices?.[0];
      if (choice?.delta) {
        const r = choice.delta.reasoning_content ?? choice.delta.reasoning;
        if (typeof r === 'string' && r.length > 0) {
          explicitReasoning += r;
          emittedAny = true;
          onDelta({ kind: 'thinking', delta: r });
        }
        if (typeof choice.delta.content === 'string' && choice.delta.content.length > 0) {
          splitter.push(choice.delta.content);
        }
      }
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (parsed.usage) {
        inputTokens = Number(parsed.usage.prompt_tokens ?? inputTokens);
        outputTokens = Number(parsed.usage.completion_tokens ?? outputTokens);
        cacheReadTokens = Math.max(
          0,
          Number(
            parsed.usage.prompt_tokens_details?.cached_tokens ??
              parsed.usage.prompt_cache_hit_tokens ??
              cacheReadTokens,
          ),
        );
        reasoningTokens = Math.max(
          0,
          Number(parsed.usage.completion_tokens_details?.reasoning_tokens ?? reasoningTokens),
        );
      }
    });

    const flushed = splitter.flush();
    const reasoningText = explicitReasoning.trim() || flushed.thinking;
    return {
      outcome: 'succeeded',
      responseText: flushed.text,
      reasoningText,
      inputTokens: inputTokens || estimateTokens(input.prompt),
      outputTokens: outputTokens || estimateTokens(flushed.text),
      cacheReadTokens,
      cacheWriteTokens: 0,
      reasoningTokens: reasoningTokens || (reasoningText ? estimateTokens(reasoningText) : 0),
      latencyMs: Date.now() - startedAt,
      finishReason,
    };
  } catch (error) {
    if (isTimeoutOrNetworkError(error)) {
      return {
        outcome: 'unknown',
        errorMessage: `流式网络或超时异常（结果不确定）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return {
      outcome: 'failed',
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

async function invokeAnthropicStream(
  target: ProviderInvokeTarget,
  input: ProviderInferInput,
  onDelta: (delta: ProviderStreamDelta) => void,
): Promise<AdapterOutcome> {
  const base = (target.baseUrl || 'https://api.anthropic.com').replace(/\/$/, '');
  const endpoint = `${base}/v1/messages`;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
    accept: 'text/event-stream',
  };
  if (target.apiKey) headers['x-api-key'] = target.apiKey;

  const userContent =
    input.images && input.images.length > 0
      ? [
          ...input.images.map((img) => ({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType, data: img.dataBase64 },
          })),
          { type: 'text', text: input.prompt },
        ]
      : input.prompt;
  const body: Record<string, unknown> = {
    model: target.model,
    max_tokens: input.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    messages: [{ role: 'user', content: userContent }],
    stream: true,
  };
  if (input.systemPrompt?.trim()) body.system = input.systemPrompt.trim();
  if (input.temperature !== undefined) body.temperature = input.temperature;

  const startedAt = Date.now();
  let textBuf = '';
  let thinkingBuf = '';
  let rawInputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let finishReason = 'end_turn';

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs ?? 150_000),
    });
    if (!response.ok) {
      const rawText = await response.text().catch(() => '');
      return {
        outcome: 'failed',
        errorMessage: `Anthropic 返回 HTTP ${response.status}：${rawText.slice(0, 240)}`,
      };
    }

    await consumeSseFrames(response, (ev, data) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }
      if (ev === 'message_start') {
        const usage = (parsed.message as { usage?: Record<string, unknown> } | undefined)?.usage;
        if (usage) {
          rawInputTokens = Number(usage.input_tokens ?? rawInputTokens);
          cacheReadTokens = Math.max(0, Number(usage.cache_read_input_tokens ?? cacheReadTokens));
          cacheWriteTokens = Math.max(0, Number(usage.cache_creation_input_tokens ?? cacheWriteTokens));
        }
      } else if (ev === 'content_block_delta') {
        const delta = parsed.delta as { type?: string; text?: string; thinking?: string } | undefined;
        if (delta?.type === 'thinking_delta' && delta.thinking) {
          thinkingBuf += delta.thinking;
          onDelta({ kind: 'thinking', delta: delta.thinking });
        } else if (delta?.type === 'text_delta' && delta.text) {
          textBuf += delta.text;
          onDelta({ kind: 'text', delta: delta.text });
        }
      } else if (ev === 'message_delta') {
        const delta = parsed.delta as { stop_reason?: string } | undefined;
        if (delta?.stop_reason) finishReason = delta.stop_reason;
        const usage = parsed.usage as { output_tokens?: number } | undefined;
        if (usage?.output_tokens !== undefined) {
          outputTokens = Number(usage.output_tokens);
        }
      }
    });

    const reasoningText = thinkingBuf.trim() || null;
    return {
      outcome: 'succeeded',
      responseText: textBuf,
      reasoningText,
      inputTokens: (rawInputTokens || estimateTokens(input.prompt)) + cacheReadTokens,
      outputTokens: outputTokens || estimateTokens(textBuf),
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens: reasoningText ? estimateTokens(reasoningText) : 0,
      latencyMs: Date.now() - startedAt,
      finishReason,
    };
  } catch (error) {
    if (isTimeoutOrNetworkError(error)) {
      return {
        outcome: 'unknown',
        errorMessage: `Anthropic 流式网络或超时异常（结果不确定）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return {
      outcome: 'failed',
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

async function invokeGeminiStream(
  target: ProviderInvokeTarget,
  input: ProviderInferInput,
  onDelta: (delta: ProviderStreamDelta) => void,
): Promise<AdapterOutcome> {
  const base = (target.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
  const endpoint = `${base}/v1beta/models/${encodeURIComponent(target.model)}:streamGenerateContent?alt=sse`;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
  };
  if (target.apiKey) headers['x-goog-api-key'] = target.apiKey;

  const geminiParts: Array<Record<string, unknown>> = [];
  if (input.images && input.images.length > 0) {
    for (const img of input.images) {
      geminiParts.push({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } });
    }
  }
  geminiParts.push({ text: input.prompt });
  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts: geminiParts }],
    generationConfig: {
      maxOutputTokens: input.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      temperature: input.temperature ?? 0.4,
    },
  };
  if (input.systemPrompt?.trim()) {
    body.systemInstruction = { parts: [{ text: input.systemPrompt.trim() }] };
  }

  const startedAt = Date.now();
  let textBuf = '';
  let thinkingBuf = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let reasoningTokens = 0;
  let finishReason = 'STOP';

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs ?? 150_000),
    });
    if (!response.ok) {
      const rawText = await response.text().catch(() => '');
      return {
        outcome: 'failed',
        errorMessage: `Gemini 返回 HTTP ${response.status}：${rawText.slice(0, 240)}`,
      };
    }

    await consumeSseFrames(response, (_ev, data) => {
      let parsed: {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
          finishReason?: string;
        }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          cachedContentTokenCount?: number;
          thoughtsTokenCount?: number;
        };
      };
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      const candidate = parsed.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (!part.text) continue;
        if (part.thought) {
          thinkingBuf += part.text;
          onDelta({ kind: 'thinking', delta: part.text });
        } else {
          textBuf += part.text;
          onDelta({ kind: 'text', delta: part.text });
        }
      }
      if (candidate?.finishReason) finishReason = candidate.finishReason;
      if (parsed.usageMetadata) {
        inputTokens = Number(parsed.usageMetadata.promptTokenCount ?? inputTokens);
        outputTokens = Number(parsed.usageMetadata.candidatesTokenCount ?? outputTokens);
        cacheReadTokens = Math.max(0, Number(parsed.usageMetadata.cachedContentTokenCount ?? cacheReadTokens));
        reasoningTokens = Math.max(0, Number(parsed.usageMetadata.thoughtsTokenCount ?? reasoningTokens));
      }
    });

    const reasoningText = thinkingBuf.trim() || null;
    return {
      outcome: 'succeeded',
      responseText: textBuf,
      reasoningText,
      inputTokens: inputTokens || estimateTokens(input.prompt),
      outputTokens: outputTokens || estimateTokens(textBuf),
      cacheReadTokens,
      cacheWriteTokens: 0,
      reasoningTokens: reasoningTokens || (reasoningText ? estimateTokens(reasoningText) : 0),
      latencyMs: Date.now() - startedAt,
      finishReason,
    };
  } catch (error) {
    if (isTimeoutOrNetworkError(error)) {
      return {
        outcome: 'unknown',
        errorMessage: `Gemini 流式网络或超时异常（结果不确定）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return {
      outcome: 'failed',
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function invokeProviderStream(
  target: ProviderInvokeTarget,
  input: ProviderInferInput,
  onDelta: (delta: ProviderStreamDelta) => void,
): Promise<AdapterOutcome> {
  const vendor = target.vendor ?? target.providerKind;
  const mediaKind = detectMediaKind(vendor, target.model);
  if (target.purposeScope === 'audio' || mediaKind === 'audio') {
    return {
      outcome: 'failed',
      errorMessage: '纯音频/语音模型不能用于文本推理调用，请在默认模型中单独指定对话或推理模型',
    };
  }
  if (target.purposeScope === 'video' || mediaKind === 'video') {
    return {
      outcome: 'failed',
      errorMessage: '纯视频生成模型不能用于文本推理调用，请在默认模型中单独指定对话或推理模型',
    };
  }
  if (target.purposeScope === 'image' || mediaKind === 'image') {
    return {
      outcome: 'failed',
      errorMessage: '纯图片生成模型不能用于文本推理调用，请在默认模型中单独指定对话或推理模型',
    };
  }
  if (target.providerKind === 'synthetic_mock') {
    return invokeSyntheticMockStream(target, input, onDelta);
  }
  if (target.providerKind === 'anthropic') {
    return invokeAnthropicStream(target, input, onDelta);
  }
  if (target.providerKind === 'gemini') {
    return invokeGeminiStream(target, input, onDelta);
  }
  return invokeOpenAiCompatibleStream(target, input, onDelta);
}

function filterCatalogByPurpose(
  vendor: string,
  ids: string[],
  purposeScope: 'all' | ModelPurposeScope,
): string[] {
  const unique = [...new Set(ids.filter((id) => typeof id === 'string' && id.trim().length > 0))];
  if (purposeScope === 'audio') {
    return unique.filter((id) => isAudioOnlyModelId(vendor, id));
  }
  if (purposeScope === 'image') {
    return unique.filter((id) => isImageOnlyModelId(vendor, id));
  }
  if (purposeScope === 'video') {
    return unique.filter((id) => isVideoOnlyModelId(vendor, id));
  }
  if (purposeScope === 'all') {
    const allowed = unique.filter(
      (id) => detectMediaKind(vendor, id) !== null || !PURE_NON_GENERATIVE_PATTERN.test(id),
    );
    return allowed.length > 0 ? allowed : unique;
  }
  const chatIds = unique.filter((id) => !NON_CHAT_MODEL_PATTERN.test(id) && detectMediaKind(vendor, id) === null);
  return chatIds.length > 0 ? chatIds : unique.filter((id) => detectMediaKind(vendor, id) === null);
}

async function fetchJsonWithTimeout(url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`获取官方模型目录失败（HTTP ${res.status}）${body ? `：${body.slice(0, 160)}` : ''}`);
  }
  return res.json();
}

export async function fetchProviderCatalog(
  target: Pick<ProviderInvokeTarget, 'providerKind' | 'vendor' | 'baseUrl' | 'apiKey'>,
  purposeScope: 'all' | ModelPurposeScope = 'all',
): Promise<{ models: string[]; modelCaps?: Record<string, string[]> }> {
  const vendor = target.vendor ?? (target.providerKind === 'synthetic_mock' ? 'synthetic_mock' : 'custom');
  if (target.providerKind === 'synthetic_mock' || vendor === 'synthetic_mock') {
    const models =
      purposeScope === 'audio'
        ? ['mock-audio-v1']
        : purposeScope === 'image'
          ? ['mock-image-v1', 'mock-image-hd-v1']
          : purposeScope === 'video'
            ? ['mock-video-v1']
            : purposeScope === 'chat'
              ? ['mock-robot-v1', 'mock-reasoner-v1', 'mock-vision-v1']
              : ['mock-robot-v1', 'mock-reasoner-v1', 'mock-vision-v1', 'mock-image-v1', 'mock-video-v1', 'mock-audio-v1'];
    return { models, modelCaps: deriveCapsMap('synthetic_mock', models) };
  }

  const base = target.baseUrl.replace(/\/$/, '');
  if (!base) {
    throw new Error('缺少 Base URL，无法获取模型目录');
  }

  if (target.providerKind === 'gemini') {
    const headers: Record<string, string> = {};
    if (target.apiKey) headers['x-goog-api-key'] = target.apiKey;
    const allIds: string[] = [];
    let pageToken = '';
    for (let page = 0; page < 5; page += 1) {
      const qs = pageToken
        ? `?pageSize=1000&pageToken=${encodeURIComponent(pageToken)}`
        : '?pageSize=1000';
      const data = (await fetchJsonWithTimeout(`${base}/v1beta/models${qs}`, headers)) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
        nextPageToken?: string;
      };
      for (const row of data.models ?? []) {
        const methods = row.supportedGenerationMethods ?? [];
        const id = String(row.name ?? '').replace(/^models\//, '').trim();
        if (!id) continue;
        if (
          methods.includes('generateContent') ||
          methods.includes('predict') ||
          methods.includes('predictLongRunning') ||
          detectMediaKind(vendor, id) !== null
        ) {
          allIds.push(id);
        }
      }
      if (!data.nextPageToken) break;
      pageToken = data.nextPageToken;
    }
    const models = filterCatalogByPurpose(vendor, allIds, purposeScope);
    return { models, modelCaps: deriveCapsMap(vendor, models) };
  }

  if (target.providerKind === 'anthropic') {
    const headers: Record<string, string> = { 'anthropic-version': '2023-06-01' };
    if (target.apiKey) headers['x-api-key'] = target.apiKey;
    const data = (await fetchJsonWithTimeout(`${base}/v1/models?limit=1000`, headers)) as {
      data?: Array<{ id?: string }>;
    };
    const ids = (data.data ?? []).map((row) => String(row.id ?? ''));
    const models = filterCatalogByPurpose(vendor, ids, purposeScope);
    return { models, modelCaps: deriveCapsMap(vendor, models) };
  }

  const headers: Record<string, string> = {};
  if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;

  if (vendor === 'qwen') {
    try {
      const origin = new URL(base).origin;
      const modelCaps: Record<string, string[]> = {};
      const orderedIds: string[] = [];
      const seen = new Set<string>();
      for (let page = 1; page <= 10; page += 1) {
        const data = (await fetchJsonWithTimeout(
          `${origin}/api/v1/models?page_size=100&page_no=${page}`,
          headers,
        )) as {
          output?: {
            total?: number;
            models?: Array<{ model?: string; capabilities?: string[]; features?: string[] }>;
          };
        };
        const rows = data.output?.models ?? [];
        for (const row of rows) {
          const id = String(row.model ?? '').trim();
          if (!id || seen.has(id)) continue;
          const mapped = mapDashScopeCapabilities(id, row.capabilities ?? [], row.features ?? []);
          if (mapped.length === 0) continue;
          seen.add(id);
          orderedIds.push(id);
          modelCaps[id] = mapped;
        }
        const total = Number(data.output?.total ?? 0);
        if (rows.length < 100 || (total > 0 && page * 100 >= total)) break;
      }
      if (orderedIds.length > 0) {
        const models =
          purposeScope === 'all'
            ? orderedIds
            : orderedIds.filter((id) => modelCaps[id]?.includes(purposeScope));
        const filteredCaps: Record<string, string[]> = {};
        for (const id of models) {
          if (modelCaps[id]) filteredCaps[id] = modelCaps[id]!;
        }
        return { models, modelCaps: filteredCaps };
      }
    } catch {
      // Fallback to OpenAI-compatible /models below.
    }
  }

  const data = (await fetchJsonWithTimeout(`${base}/models`, headers)) as {
    data?: Array<{ id?: string }>;
  };
  const ids = (data.data ?? []).map((row) => String(row.id ?? ''));
  const models = filterCatalogByPurpose(vendor, ids, purposeScope);
  return { models, modelCaps: deriveCapsMap(vendor, models) };
}

export async function testProviderConnectivity(target: ProviderInvokeTarget): Promise<ProviderTestResult> {
  const started = Date.now();
  const vendor = target.vendor ?? target.providerKind;
  const mediaKind =
    target.purposeScope === 'audio'
      ? 'audio'
      : target.purposeScope === 'video'
        ? 'video'
        : target.purposeScope === 'image'
          ? 'image'
          : detectMediaKind(vendor, target.model);

  if (mediaKind) {
    const label = mediaKind === 'audio' ? '音频/语音' : mediaKind === 'video' ? '视频生成' : '图片生成';
    const skipHint =
      mediaKind === 'audio' ? '未触发音频合成/识别' : mediaKind === 'video' ? '未触发视频生成' : '未触发出图';
    if (target.providerKind === 'synthetic_mock') {
      return {
        ok: true,
        latencyMs: Date.now() - started,
        message: `${label}模型目录验证通过（合成模拟，${skipHint}）`,
        sampleModel: target.model,
      };
    }
    try {
      const catalog = await fetchProviderCatalog(target, mediaKind);
      const matched = catalog.models.includes(target.model);
      return {
        ok: matched || catalog.models.length > 0,
        latencyMs: Date.now() - started,
        message: matched
          ? `${label}模型目录验证通过（${skipHint}）`
          : catalog.models.length > 0
            ? `目录连通正常，未在官方目录中匹配到 ${target.model}（${skipHint}）`
            : `接口连通但未返回支持的${label}模型（${skipHint}）`,
        sampleModel: target.model,
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: error instanceof Error ? error.message : String(error),
        sampleModel: target.model,
      };
    }
  }

  if (target.providerKind === 'synthetic_mock') {
    return {
      ok: true,
      latencyMs: Date.now() - started,
      message: '合成模拟提供商就绪（零费用）',
      sampleModel: target.model,
    };
  }

  if (target.providerKind === 'openai_compatible') {
    try {
      const modelsUrl = `${target.baseUrl.replace(/\/$/, '')}/models`;
      const headers: Record<string, string> = {};
      if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;
      const res = await fetch(modelsUrl, { headers, signal: AbortSignal.timeout(8_000) });
      if (res.ok) {
        return {
          ok: true,
          latencyMs: Date.now() - started,
          message: 'OpenAI 兼容接口连通正常',
          sampleModel: target.model,
        };
      }
    } catch {
      // Fallback to a minimal chat completion probe below.
    }
  }

  const probe = await invokeProvider(target, {
    prompt: 'Reply with OK.',
    maxTokens: 16,
    temperature: 0,
    timeoutMs: 12_000,
  });

  if (probe.outcome === 'succeeded') {
    return {
      ok: true,
      latencyMs: Date.now() - started,
      message: '模型调用连通正常',
      sampleModel: target.model,
    };
  }

  return {
    ok: false,
    latencyMs: Date.now() - started,
    message: probe.errorMessage,
    sampleModel: target.model,
  };
}

function toMicro(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 1_000_000);
}

/**
 * Fetches live account balance for vendors whose standard API key supports it
 * (DeepSeek, Kimi, and deterministic synthetic_mock). Other vendors require
 * manual reconciliation from their official billing consoles.
 */
export async function fetchProviderBalance(
  target: Pick<ProviderInvokeTarget, 'providerKind' | 'vendor' | 'baseUrl' | 'apiKey'>,
): Promise<ProviderBalanceResult> {
  const vendor = (target.vendor ?? target.providerKind).toLowerCase();

  if (target.providerKind === 'synthetic_mock' || vendor === 'synthetic_mock') {
    return {
      supported: true,
      currency: 'CNY',
      totalBalanceMicro: 100_000_000,
      grantedBalanceMicro: 20_000_000,
      toppedUpBalanceMicro: 80_000_000,
      rawJson: { simulated: true, available: true },
      message: '合成模拟账户余额（测试用）',
    };
  }

  if (vendor === 'deepseek') {
    if (!target.apiKey) {
      return { supported: false, message: '未配置 DeepSeek API Key，无法同步官方余额' };
    }
    const base = target.baseUrl || 'https://api.deepseek.com/v1';
    const origin = new URL(base).origin;
    const res = await fetch(`${origin}/user/balance`, {
      headers: { authorization: `Bearer ${target.apiKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`DeepSeek 余额接口返回 HTTP ${res.status}：${body.slice(0, 160)}`);
    }
    const parsed = (await res.json()) as {
      is_available?: boolean;
      balance_infos?: Array<{
        currency?: string;
        total_balance?: string | number;
        granted_balance?: string | number;
        topped_up_balance?: string | number;
      }>;
    };
    const info =
      parsed.balance_infos?.find((i) => i.currency === 'CNY') ??
      parsed.balance_infos?.[0];
    if (!info) {
      throw new Error('DeepSeek 余额接口未返回 balance_infos 数据');
    }
    const currency = info.currency === 'USD' ? 'USD' : 'CNY';
    return {
      supported: true,
      currency,
      totalBalanceMicro: toMicro(info.total_balance),
      grantedBalanceMicro: toMicro(info.granted_balance),
      toppedUpBalanceMicro: toMicro(info.topped_up_balance),
      rawJson: { is_available: parsed.is_available ?? true, currency },
      message: `已同步 DeepSeek 官方余额（${currency}）`,
    };
  }

  if (vendor === 'kimi') {
    if (!target.apiKey) {
      return { supported: false, message: '未配置 Kimi API Key，无法同步官方余额' };
    }
    const base = (target.baseUrl || 'https://api.moonshot.cn/v1').replace(/\/$/, '');
    const res = await fetch(`${base}/users/me/balance`, {
      headers: { authorization: `Bearer ${target.apiKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Kimi 余额接口返回 HTTP ${res.status}：${body.slice(0, 160)}`);
    }
    const parsed = (await res.json()) as {
      data?: {
        available_balance?: number;
        cash_balance?: number;
        voucher_balance?: number;
      };
    };
    const d = parsed.data;
    if (!d) {
      throw new Error('Kimi 余额接口未返回 data 字段');
    }
    return {
      supported: true,
      currency: 'CNY',
      totalBalanceMicro: toMicro(d.available_balance),
      grantedBalanceMicro: toMicro(d.voucher_balance),
      toppedUpBalanceMicro: toMicro(d.cash_balance),
      rawJson: { available: d.available_balance ?? 0 },
      message: '已同步 Kimi 官方余额（CNY）',
    };
  }

  return {
    supported: false,
    message: '该厂商普通 API Key 暂不支持自动查询余额，请在官方控制台查看账单后手工录入对账',
  };
}
