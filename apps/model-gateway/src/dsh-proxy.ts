import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  calculateUsageCost,
  deriveModelCapabilities,
  dshProviderRouteFor,
  getModelReasoningProfile,
  isProtocolAllowedForProvider,
  resolveEffectivePricing,
  translateProxyPayload,
  wireProtocolForProvider,
  type DshWireProtocol,
  type ModelPricingCurrency,
  type ModelProviderKind,
  type ModelPurposeScope,
  type ModelReasoningMode,
  type ModelVendor,
  type ReferencePriceRule,
} from '@dofwd-company/contracts';
import {
  dshChatSessionBindings,
  dshGatewayTokens,
  enterprises,
  modelConnections,
  modelProviders,
  modelRequests,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import { decryptSecret } from './crypto.js';

const MAX_PROXY_REQUEST_BYTES = 32 * 1024 * 1024;
const UUID_PATTERN = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const DSH_TOKEN_PREFIX = 'dofwd_dsh_';
const STREAM_IDLE_TIMEOUT_MS = 120_000;
const TOTAL_TIMEOUT_MS = 600_000;

const STREAM_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store',
  'x-accel-buffering': 'no',
};

export interface DshProxyRouteMatch {
  kind: 'models' | 'generate';
  protocol?: DshWireProtocol;
  model?: string;
  stream?: boolean;
}

export interface DshProxyDeps {
  db: AppDatabase;
  masterKeyHex: string;
  fetchImpl?: typeof fetch;
  loadReferencePriceRules: (db: AppDatabase) => Promise<ReferencePriceRule[]>;
  enforceSpendBudgetsBeforeCall: (
    db: AppDatabase,
    input: {
      enterpriseId: string;
      userId?: string;
      providerScope: string;
      billingCurrency: ModelPricingCurrency | null;
    },
  ) => Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }>;
}

export interface ProxyUsageCounts {
  found: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
}

export function matchDshProxyRoute(path: string): DshProxyRouteMatch | null {
  if (path === '/v1/models') return { kind: 'models' };
  if (path === '/v1/chat/completions') return { kind: 'generate', protocol: 'openai-completions' };
  if (path === '/v1/responses') return { kind: 'generate', protocol: 'openai-responses' };
  if (path === '/v1/messages') return { kind: 'generate', protocol: 'anthropic-messages' };
  const geminiMatch = /^\/gemini\/models\/([^/:]+):(streamGenerateContent|generateContent)$/.exec(path);
  if (geminiMatch && geminiMatch[1]) {
    return {
      kind: 'generate',
      protocol: 'google-generative-ai',
      model: geminiMatch[1],
      stream: geminiMatch[2] === 'streamGenerateContent',
    };
  }
  return null;
}

function sendProxyError(
  res: ServerResponse,
  status: number,
  message: string,
  type = 'invalid_request_error',
  protocol?: DshWireProtocol,
): void {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  const error = protocol === 'google-generative-ai' ? { code: status, message } : { message, type };
  res.end(JSON.stringify(protocol === 'anthropic-messages' ? { type: 'error', error } : { error }));
}

function extractGatewayToken(headers: IncomingMessage['headers']): string {
  const candidates: Array<string | undefined> = [];
  const xApiKey = headers['x-api-key'];
  const xGoogKey = headers['x-goog-api-key'];
  if (typeof xApiKey === 'string') candidates.push(xApiKey.trim());
  if (typeof xGoogKey === 'string') candidates.push(xGoogKey.trim());
  const auth = headers.authorization;
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (!match || !match[1]) return '';
    candidates.push(match[1]);
  }
  if (candidates.length === 0) return '';
  const first = candidates[0];
  if (!first) return '';
  return candidates.every((c) => c === first) ? first : '';
}

async function verifyTokenRow(
  db: AppDatabase,
  token: string,
): Promise<{ enterpriseId: string; instanceId: string } | null> {
  if (!token.startsWith(DSH_TOKEN_PREFIX) || token.length < 40 || token.length > 128) {
    return null;
  }
  const digest = createHash('sha256').update(token).digest('hex');
  const [row] = await db
    .select({
      enterpriseId: dshGatewayTokens.enterpriseId,
      instanceId: dshGatewayTokens.instanceId,
    })
    .from(dshGatewayTokens)
    .innerJoin(enterprises, eq(enterprises.id, dshGatewayTokens.enterpriseId))
    .where(
      and(
        eq(dshGatewayTokens.digest, digest),
        isNull(dshGatewayTokens.revokedAt),
        gt(dshGatewayTokens.expiresAt, new Date()),
        eq(enterprises.status, 'active'),
      ),
    )
    .limit(1);
  return row ?? null;
}

export function redactSecret(text: string, secret: string | null | undefined): string {
  if (!secret || !text.includes(secret)) return text;
  return text.split(secret).join('[redacted]');
}

/**
 * KMP-based streaming secret redactor. Ensures an upstream API key split across
 * arbitrary SSE chunk boundaries (even 1 byte at a time) is never leaked downstream.
 */
export function createStreamRedactor(secret: string | null | undefined) {
  const key = secret ?? '';
  const fallback = new Uint32Array(key.length);
  for (let i = 1, len = 0; i < key.length; i += 1) {
    while (len > 0 && key[i] !== key[len]) len = fallback[len - 1] ?? 0;
    if (key[i] === key[len]) len += 1;
    fallback[i] = len;
  }

  let matched = 0;
  return {
    write(text: string): string {
      if (!key) return text;
      const safe: string[] = [];
      let cursor = 0;
      while (cursor < text.length) {
        if (matched === 0) {
          const next = text.indexOf(key[0]!, cursor);
          if (next < 0) {
            safe.push(text.slice(cursor));
            break;
          }
          if (next > cursor) safe.push(text.slice(cursor, next));
          cursor = next;
        }
        if (text[cursor] === key[matched]) {
          cursor += 1;
          matched += 1;
          if (matched === key.length) {
            safe.push('[redacted]');
            matched = 0;
          }
        } else {
          const keep = fallback[matched - 1] ?? 0;
          safe.push(key.slice(0, matched - keep));
          matched = keep;
        }
      }
      return safe.join('');
    },
    finish(): string {
      const tail = key.slice(0, matched);
      matched = 0;
      return tail;
    },
  };
}

function nonNegInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : 0;
}

function hasValidCounters(obj: unknown, keys: readonly string[]): obj is Record<string, unknown> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const record = obj as Record<string, unknown>;
  const present = keys.filter((k) => Object.hasOwn(record, k));
  return present.length > 0 && present.every((k) => typeof record[k] === 'number' && Number.isSafeInteger(record[k]) && (record[k] as number) >= 0);
}

const EMPTY_USAGE: ProxyUsageCounts = {
  found: false,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
};

function parseOpenAiCompletionsUsage(usage: unknown): ProxyUsageCounts | null {
  if (!hasValidCounters(usage, ['prompt_tokens', 'completion_tokens', 'input_tokens', 'output_tokens', 'total_tokens'])) {
    return null;
  }
  const ptDetails = usage.prompt_tokens_details as Record<string, unknown> | undefined;
  const ctDetails = usage.completion_tokens_details as Record<string, unknown> | undefined;
  return {
    found: true,
    inputTokens: nonNegInt(usage.prompt_tokens ?? usage.input_tokens),
    outputTokens: nonNegInt(usage.completion_tokens ?? usage.output_tokens),
    cacheReadTokens: nonNegInt(ptDetails?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cache_read_input_tokens),
    cacheWriteTokens: nonNegInt(usage.cache_creation_input_tokens ?? ptDetails?.cache_write_tokens),
    reasoningTokens: nonNegInt(ctDetails?.reasoning_tokens),
  };
}

function parseOpenAiResponsesUsage(usage: unknown): ProxyUsageCounts | null {
  if (!hasValidCounters(usage, ['input_tokens', 'output_tokens', 'total_tokens'])) {
    return null;
  }
  const inDetails = usage.input_tokens_details as Record<string, unknown> | undefined;
  const outDetails = usage.output_tokens_details as Record<string, unknown> | undefined;
  return {
    found: true,
    inputTokens: nonNegInt(usage.input_tokens),
    outputTokens: nonNegInt(usage.output_tokens),
    cacheReadTokens: nonNegInt(inDetails?.cached_tokens),
    cacheWriteTokens: 0,
    reasoningTokens: nonNegInt(outDetails?.reasoning_tokens),
  };
}

function parseGeminiUsage(meta: unknown): ProxyUsageCounts | null {
  if (!hasValidCounters(meta, ['promptTokenCount', 'candidatesTokenCount', 'thoughtsTokenCount', 'totalTokenCount'])) {
    return null;
  }
  const prompt = nonNegInt(meta.promptTokenCount);
  const candidates = nonNegInt(meta.candidatesTokenCount);
  const thoughts = nonNegInt(meta.thoughtsTokenCount);
  const reportedTotal = nonNegInt(meta.totalTokenCount);
  const outputTokens =
    thoughts > 0 && reportedTotal >= prompt + candidates + thoughts
      ? candidates + thoughts
      : Math.max(candidates, reportedTotal > prompt ? reportedTotal - prompt : 0);
  return {
    found: true,
    inputTokens: prompt,
    outputTokens,
    cacheReadTokens: nonNegInt(meta.cachedContentTokenCount),
    cacheWriteTokens: 0,
    reasoningTokens: thoughts,
  };
}

const ANTHROPIC_COUNTERS = [
  'input_tokens',
  'output_tokens',
  'cache_read_input_tokens',
  'cache_creation_input_tokens',
] as const;

export function extractProxyJsonUsage(protocol: DshWireProtocol, parsed: unknown): ProxyUsageCounts {
  if (!parsed || typeof parsed !== 'object') return { ...EMPTY_USAGE };
  const record = parsed as Record<string, unknown>;
  if (protocol === 'openai-completions') {
    return parseOpenAiCompletionsUsage(record.usage) ?? { ...EMPTY_USAGE };
  }
  if (protocol === 'openai-responses') {
    const resp = record.response as Record<string, unknown> | undefined;
    return parseOpenAiResponsesUsage(record.usage ?? resp?.usage) ?? { ...EMPTY_USAGE };
  }
  if (protocol === 'anthropic-messages') {
    if (!hasValidCounters(record.usage, ANTHROPIC_COUNTERS)) return { ...EMPTY_USAGE };
    const rawIn = nonNegInt(record.usage.input_tokens);
    const cacheRead = nonNegInt(record.usage.cache_read_input_tokens);
    const cacheWrite = nonNegInt(record.usage.cache_creation_input_tokens);
    return {
      found: true,
      inputTokens: rawIn + cacheRead + cacheWrite,
      outputTokens: nonNegInt(record.usage.output_tokens),
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      reasoningTokens: 0,
    };
  }
  return parseGeminiUsage(record.usageMetadata) ?? { ...EMPTY_USAGE };
}

export function createProxyUsageTap(protocol: DshWireProtocol) {
  let buffer = '';
  let dataLines: string[] = [];
  let latest: ProxyUsageCounts = { ...EMPTY_USAGE };
  let antInput = 0;
  let antCacheRead = 0;
  let antCacheWrite = 0;
  let antOutput = 0;
  let antSeen = false;

  const consumeEvent = (payload: string) => {
    if (!payload || payload === '[DONE]') return;
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    if (protocol === 'openai-completions') {
      const parsed = parseOpenAiCompletionsUsage(frame.usage);
      if (parsed) latest = parsed;
      return;
    }
    if (protocol === 'openai-responses') {
      const resp = frame.response as Record<string, unknown> | undefined;
      const parsed = parseOpenAiResponsesUsage(resp?.usage ?? frame.usage);
      if (parsed) latest = parsed;
      return;
    }
    if (protocol === 'anthropic-messages') {
      const msg = frame.message as Record<string, unknown> | undefined;
      if (hasValidCounters(msg?.usage, ANTHROPIC_COUNTERS)) {
        antSeen = true;
        const u = msg.usage;
        if (u.input_tokens !== undefined) antInput = nonNegInt(u.input_tokens);
        if (u.cache_read_input_tokens !== undefined) antCacheRead = nonNegInt(u.cache_read_input_tokens);
        if (u.cache_creation_input_tokens !== undefined) antCacheWrite = nonNegInt(u.cache_creation_input_tokens);
        if (u.output_tokens !== undefined) antOutput = Math.max(antOutput, nonNegInt(u.output_tokens));
      }
      if (hasValidCounters(frame.usage, ANTHROPIC_COUNTERS)) {
        antSeen = true;
        const u = frame.usage;
        if (u.input_tokens !== undefined) antInput = Math.max(antInput, nonNegInt(u.input_tokens));
        if (u.cache_read_input_tokens !== undefined) antCacheRead = Math.max(antCacheRead, nonNegInt(u.cache_read_input_tokens));
        if (u.cache_creation_input_tokens !== undefined) antCacheWrite = Math.max(antCacheWrite, nonNegInt(u.cache_creation_input_tokens));
        if (u.output_tokens !== undefined) antOutput = Math.max(antOutput, nonNegInt(u.output_tokens));
      }
      if (antSeen) {
        latest = {
          found: true,
          inputTokens: antInput + antCacheRead + antCacheWrite,
          outputTokens: antOutput,
          cacheReadTokens: antCacheRead,
          cacheWriteTokens: antCacheWrite,
          reasoningTokens: 0,
        };
      }
      return;
    }
    const parsed = parseGeminiUsage(frame.usageMetadata);
    if (parsed) latest = parsed;
  };

  const processLine = (rawLine: string) => {
    const line = rawLine.replace(/\r$/, '');
    if (!line) {
      if (dataLines.length > 0) {
        consumeEvent(dataLines.join('\n'));
        dataLines = [];
      }
      return;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''));
    }
  };

  return {
    feed(chunk: string) {
      if (!chunk) return;
      buffer += chunk;
      let idx = buffer.indexOf('\n');
      while (idx >= 0) {
        processLine(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
        idx = buffer.indexOf('\n');
      }
    },
    finish(): ProxyUsageCounts {
      if (buffer) {
        processLine(buffer);
        buffer = '';
      }
      if (dataLines.length > 0) {
        consumeEvent(dataLines.join('\n'));
        dataLines = [];
      }
      return latest;
    },
  };
}

async function readProxyJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buf.length;
    if (bytes > MAX_PROXY_REQUEST_BYTES) {
      throw Object.assign(new Error('请求体超过网关限制'), { inputStatus: 413 });
    }
    chunks.push(buf);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not object');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw Object.assign(new Error('请求 JSON 格式无效'), { inputStatus: 400 });
  }
}

function buildUpstreamTarget(
  provider: typeof modelProviders.$inferSelect,
  protocol: DshWireProtocol,
  stream: boolean,
  reqUrl: string,
  apiKey: string | null,
  anthropicBeta?: string | string[],
): { url: string; headers: Record<string, string> } {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (protocol === 'anthropic-messages') {
    const base = (provider.baseUrl || 'https://api.anthropic.com').replace(/\/$/, '');
    headers['anthropic-version'] = '2023-06-01';
    if (apiKey) headers['x-api-key'] = apiKey;
    if (typeof anthropicBeta === 'string' && anthropicBeta.trim()) {
      headers['anthropic-beta'] = anthropicBeta.trim();
    }
    return { url: `${base}/v1/messages`, headers };
  }
  if (protocol === 'google-generative-ai') {
    const base = (provider.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
    const action = stream ? 'streamGenerateContent' : 'generateContent';
    const wantSse = new URL(reqUrl, 'http://gateway.local').searchParams.get('alt') === 'sse';
    const qs = stream && wantSse ? '?alt=sse' : '';
    if (apiKey) headers['x-goog-api-key'] = apiKey;
    return {
      url: `${base}/v1beta/models/${encodeURIComponent(provider.defaultModel)}:${action}${qs}`,
      headers,
    };
  }
  const base = (provider.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const path = protocol === 'openai-responses' ? '/responses' : '/chat/completions';
  return { url: `${base}${path}`, headers };
}

function sanitizeUpstreamError(
  status: number,
  rawText: string,
  secret: string | null,
): { status: number; message: string } {
  const cleaned = redactSecret(rawText, secret);
  try {
    const parsed = JSON.parse(cleaned) as {
      error?: { message?: string };
      base_resp?: { status_msg?: string };
      message?: string;
    };
    const msg = parsed?.error?.message ?? parsed?.base_resp?.status_msg ?? parsed?.message;
    if (typeof msg === 'string' && msg.trim()) {
      return {
        status: status >= 400 && status < 600 ? status : 502,
        message: redactSecret(msg, secret).trim().slice(0, 400),
      };
    }
  } catch {
    // Fall through to generic status message.
  }
  if (status === 401 || status === 403) return { status: 422, message: '上游模型服务拒绝了凭据或权限不足' };
  if (status === 402) return { status: 422, message: '模型提供商账户余额不足' };
  if (status === 429) return { status: 429, message: '模型提供商请求过于频繁，请稍后重试' };
  if (status === 400 || status === 404 || status === 422) {
    return { status: 422, message: '所选模型不可用或不支持当前请求参数' };
  }
  return { status: 502, message: '上游模型服务暂时不可用，请稍后重试' };
}

async function pipeProtectedStream(
  body: ReadableStream<Uint8Array>,
  res: ServerResponse,
  secret: string | null,
  signal: AbortSignal,
  onChunk: (text: string) => void,
): Promise<void> {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const redactor = createStreamRedactor(secret);
  const reader = body.getReader();

  const readNext = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(Object.assign(new Error('上游流式响应空闲超时'), { inputStatus: 504 }));
          }, STREAM_IDLE_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await readNext();
      if (done) break;
      if (!value) continue;
      const safeChunk = redactor.write(decoder.decode(value, { stream: true }));
      if (!safeChunk) continue;
      onChunk(safeChunk);
      if (!res.write(safeChunk)) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = () => {
            cleanup();
            resolve();
          };
          const onClose = () => {
            cleanup();
            reject(new Error('aborted'));
          };
          const cleanup = () => {
            res.off('drain', onDrain);
            res.off('close', onClose);
          };
          res.once('drain', onDrain);
          res.once('close', onClose);
        });
      }
    }
    const tail = redactor.write(decoder.decode()) + redactor.finish();
    if (tail && !res.destroyed) {
      onChunk(tail);
      res.write(tail);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  } finally {
    reader.releaseLock();
  }
}

function lastUserMessageText(incoming: Record<string, unknown>): string {
  const msgs = incoming.messages;
  if (!Array.isArray(msgs)) return '';
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i] as { role?: string; content?: unknown } | undefined;
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      return m.content
        .filter((part): part is { type?: string; text?: string } => Boolean(part && typeof part === 'object'))
        .map((part) => (part.type === 'text' ? (part.text ?? '') : ''))
        .join(' ');
    }
  }
  return '';
}

function firstToolName(incoming: Record<string, unknown>): string | null {
  const tools = incoming.tools;
  if (!Array.isArray(tools) || tools.length === 0) return null;
  const first = tools[0] as { function?: { name?: string }; name?: string } | undefined;
  return first?.function?.name ?? first?.name ?? null;
}

async function handleSyntheticMockProxy(input: {
  res: ServerResponse;
  incoming: Record<string, unknown>;
  provider: typeof modelProviders.$inferSelect;
  inFlightId: string;
  resolvedPricing: ReturnType<typeof resolveEffectivePricing>;
  requestKind: 'chat' | 'reasoning';
  db: AppDatabase;
  startedAt: number;
}): Promise<void> {
  const userText = lastUserMessageText(input.incoming);
  const wantStream = input.incoming.stream === true;
  const toolName = firstToolName(input.incoming);
  const triggerToolCall = Boolean(toolName && userText.includes('[SIMULATE_TOOL_CALL]'));
  const reasoningText = `已核验公司级模型代理与会话上下文（${input.provider.defaultModel}）。`;
  const replyText = triggerToolCall
    ? ''
    : `[合成模拟 · ${input.provider.defaultModel}] 已通过 DSH 标准代理收到消息：${userText.slice(0, 80)}`;
  const inputTokens = Math.max(8, Math.ceil((userText.length + 32) / 4));
  const outputTokens = triggerToolCall ? 18 : Math.max(12, Math.ceil(replyText.length / 4));
  const reasoningTokens = Math.max(4, Math.ceil(reasoningText.length / 4));
  const toolCallId = `call_${randomUUID().slice(0, 8)}`;

  const cost = calculateUsageCost(
    { requestKind: input.requestKind, inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
    input.resolvedPricing,
  );
  await input.db
    .update(modelRequests)
    .set({
      status: 'succeeded',
      responseText: triggerToolCall ? `tool_calls:${toolName}` : replyText,
      inputTokens,
      outputTokens,
      reasoningTokens,
      latencyMs: Math.max(1, Date.now() - input.startedAt),
      billingCurrency: cost.billingCurrency,
      costMicroCny: cost.costMicroCny,
      costMicroUsd: cost.costMicroUsd,
      pricingSource: cost.pricingSource,
      pricingSnapshotJson: cost.pricingSnapshot,
      finishReason: triggerToolCall ? 'tool_calls' : 'stop',
      completedAt: new Date(),
    })
    .where(eq(modelRequests.id, input.inFlightId));

  const created = Math.floor(Date.now() / 1000);
  const reqId = `chatcmpl-mock-${randomUUID().slice(0, 8)}`;
  const usagePayload = {
    prompt_tokens: inputTokens,
    completion_tokens: outputTokens,
    total_tokens: inputTokens + outputTokens,
    completion_tokens_details: { reasoning_tokens: reasoningTokens },
  };

  if (!wantStream) {
    input.res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    input.res.end(
      JSON.stringify({
        id: reqId,
        object: 'chat.completion',
        created,
        model: input.provider.defaultModel,
        choices: [
          {
            index: 0,
            message: triggerToolCall
              ? {
                  role: 'assistant',
                  content: null,
                  reasoning_content: reasoningText,
                  tool_calls: [
                    {
                      id: toolCallId,
                      type: 'function',
                      function: { name: toolName, arguments: '{}' },
                    },
                  ],
                }
              : {
                  role: 'assistant',
                  content: replyText,
                  reasoning_content: reasoningText,
                },
            finish_reason: triggerToolCall ? 'tool_calls' : 'stop',
          },
        ],
        usage: usagePayload,
      }),
    );
    return;
  }

  input.res.writeHead(200, STREAM_HEADERS);
  const writeFrame = (obj: unknown) => {
    input.res.write(`data: ${JSON.stringify(obj)}\n\n`);
  };
  writeFrame({
    id: reqId,
    object: 'chat.completion.chunk',
    created,
    model: input.provider.defaultModel,
    choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: reasoningText }, finish_reason: null }],
  });
  if (triggerToolCall) {
    writeFrame({
      id: reqId,
      object: 'chat.completion.chunk',
      created,
      model: input.provider.defaultModel,
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: toolCallId,
                type: 'function',
                function: { name: toolName, arguments: '{}' },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    });
    writeFrame({
      id: reqId,
      object: 'chat.completion.chunk',
      created,
      model: input.provider.defaultModel,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    });
  } else {
    for (let i = 0; i < replyText.length; i += 16) {
      writeFrame({
        id: reqId,
        object: 'chat.completion.chunk',
        created,
        model: input.provider.defaultModel,
        choices: [{ index: 0, delta: { content: replyText.slice(i, i + 16) }, finish_reason: null }],
      });
    }
    writeFrame({
      id: reqId,
      object: 'chat.completion.chunk',
      created,
      model: input.provider.defaultModel,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    });
  }
  writeFrame({
    id: reqId,
    object: 'chat.completion.chunk',
    created,
    model: input.provider.defaultModel,
    choices: [],
    usage: usagePayload,
  });
  input.res.end('data: [DONE]\n\n');
}

export async function handleDshProxyRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: DshProxyDeps,
  route: DshProxyRouteMatch,
): Promise<void> {
  const method = req.method ?? 'GET';
  const token = extractGatewayToken(req.headers);
  const grant = await verifyTokenRow(deps.db, token);
  if (!grant) {
    sendProxyError(res, 401, '网关令牌无效或已失效，请重新打开协作工作台', 'authentication_error', route.protocol);
    return;
  }

  if (route.kind === 'models') {
    if (method !== 'GET') {
      sendProxyError(res, 405, '不支持的请求方法');
      return;
    }
    const rows = await deps.db
      .select({
        id: modelProviders.id,
        scope: modelProviders.scope,
        providerKind: modelProviders.providerKind,
        vendor: modelProviders.vendor,
        purposeScope: modelProviders.purposeScope,
        reasoningMode: modelProviders.reasoningMode,
        name: modelProviders.name,
        defaultModel: modelProviders.defaultModel,
        isDefault: modelProviders.isDefault,
        connectionEnabled: modelConnections.enabled,
      })
      .from(modelProviders)
      .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
      .where(
        and(
          eq(modelProviders.enabled, true),
          or(
            and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, grant.enterpriseId)),
            eq(modelProviders.scope, 'platform'),
          ),
        ),
      )
      .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt));

    const data = rows
      .filter((row) => {
        if (row.connectionEnabled === false) return false;
        const caps = deriveModelCapabilities({
          vendor: row.vendor as ModelVendor,
          model: row.defaultModel,
          purposeScope: row.purposeScope as ModelPurposeScope,
          reasoningMode: row.reasoningMode as ModelReasoningMode,
        });
        return !caps.mediaOnly;
      })
      .map((row) => ({
        id: row.id,
        object: 'model',
        owned_by: row.vendor,
        name: row.name,
        model: row.defaultModel,
        scope: row.scope,
        is_default: row.isDefault,
        dshProvider: dshProviderRouteFor(row.providerKind as ModelProviderKind, row.vendor as ModelVendor),
        wireProtocol: wireProtocolForProvider(row.providerKind as ModelProviderKind, row.vendor as ModelVendor),
        reasoning: getModelReasoningProfile(
          row.vendor as ModelVendor,
          row.defaultModel,
          row.reasoningMode as ModelReasoningMode,
        ),
      }));

    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ object: 'list', data }));
    return;
  }

  if (method !== 'POST' || !route.protocol) {
    sendProxyError(res, 405, '不支持的请求方法', 'invalid_request_error', route.protocol);
    return;
  }

  let incoming: Record<string, unknown>;
  try {
    incoming = await readProxyJsonBody(req);
  } catch (err) {
    const status = (err as { inputStatus?: number }).inputStatus ?? 400;
    sendProxyError(
      res,
      status,
      err instanceof Error ? err.message : '请求 JSON 格式无效',
      'invalid_request_error',
      route.protocol,
    );
    return;
  }

  const rawModelId = route.model ?? (typeof incoming.model === 'string' ? incoming.model.trim() : '');
  if (!UUID_PATTERN.test(rawModelId)) {
    sendProxyError(res, 400, '模型标识无效（需为平台登记的模型 UUID）', 'invalid_request_error', route.protocol);
    return;
  }
  const modelId = rawModelId.toLowerCase();

  const [joined] = await deps.db
    .select({
      provider: modelProviders,
      connectionEnabled: modelConnections.enabled,
    })
    .from(modelProviders)
    .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
    .where(eq(modelProviders.id, modelId))
    .limit(1);

  const provider = joined?.provider;
  if (
    !provider ||
    provider.scope === 'personal' ||
    (provider.scope === 'enterprise' && provider.enterpriseId !== grant.enterpriseId)
  ) {
    sendProxyError(res, 403, '无权访问所选模型', 'permission_error', route.protocol);
    return;
  }
  if (!provider.enabled || joined?.connectionEnabled === false) {
    sendProxyError(
      res,
      409,
      joined?.connectionEnabled === false
        ? '所属供应商已停用，严禁静默切换计费来源'
        : '所选模型已停用，严禁静默切换计费来源',
      'invalid_request_error',
      route.protocol,
    );
    return;
  }

  const vendor = provider.vendor as ModelVendor;
  const providerKind = provider.providerKind as ModelProviderKind;
  const caps = deriveModelCapabilities({
    vendor,
    model: provider.defaultModel,
    purposeScope: provider.purposeScope as ModelPurposeScope,
    reasoningMode: provider.reasoningMode as ModelReasoningMode,
  });
  if (caps.mediaOnly) {
    sendProxyError(res, 400, '纯媒体生成模型不能用于对话代理调用', 'invalid_request_error', route.protocol);
    return;
  }
  if (!isProtocolAllowedForProvider(providerKind, vendor, route.protocol)) {
    sendProxyError(res, 400, '所选模型与此接口协议不匹配', 'invalid_request_error', route.protocol);
    return;
  }

  // Attribute usage & quotas to the real last human actor when DSH runtime supplies session id.
  let actorUserId: string | undefined;
  const rawSessionId = req.headers['x-dofwd-session-id'];
  if (typeof rawSessionId === 'string' && rawSessionId.trim()) {
    const [binding] = await deps.db
      .select({ lastActorUserId: dshChatSessionBindings.lastActorUserId })
      .from(dshChatSessionBindings)
      .where(
        and(
          eq(dshChatSessionBindings.enterpriseId, grant.enterpriseId),
          eq(dshChatSessionBindings.dshSessionId, rawSessionId.trim()),
        ),
      )
      .limit(1);
    if (binding?.lastActorUserId) {
      actorUserId = binding.lastActorUserId;
    }
  }

  const requestKind: 'chat' | 'reasoning' =
    incoming.reasoning_effort !== undefined ||
    (incoming.thinking && typeof incoming.thinking === 'object' && (incoming.thinking as { type?: string }).type === 'enabled')
      ? 'reasoning'
      : 'chat';

  const referenceCatalog = await deps.loadReferencePriceRules(deps.db);
  const resolvedPricing = resolveEffectivePricing({
    vendor,
    providerKind,
    model: provider.defaultModel,
    requestKind,
    customPricing: provider.pricingJson,
    referenceCatalog,
  });

  const guard = await deps.enforceSpendBudgetsBeforeCall(deps.db, {
    enterpriseId: grant.enterpriseId,
    userId: actorUserId,
    providerScope: provider.scope,
    billingCurrency: resolvedPricing.billingCurrency,
  });
  if (!guard.ok) {
    const errType = guard.status === 429 ? 'rate_limit_error' : 'permission_error';
    sendProxyError(res, guard.status, guard.message, errType, route.protocol);
    return;
  }

  const startedAt = Date.now();
  const [inFlight] = await deps.db
    .insert(modelRequests)
    .values({
      enterpriseId: grant.enterpriseId,
      providerId: provider.id,
      userId: actorUserId ?? null,
      providerScope: provider.scope,
      vendor,
      requestKind,
      requestId: `dsh:${randomUUID()}`,
      purpose: `dsh.${route.protocol}`,
      model: provider.defaultModel,
      status: 'in_flight',
      billingCurrency: resolvedPricing.billingCurrency,
      pricingSource: resolvedPricing.pricingSource,
      pricingSnapshotJson: resolvedPricing.pricingSnapshot,
    })
    .returning();

  if (!inFlight) {
    sendProxyError(res, 500, '创建代理调用账本记录失败', 'server_error', route.protocol);
    return;
  }

  const recordFailure = async (errorMessage: string) => {
    await deps.db
      .update(modelRequests)
      .set({
        status: 'failed',
        errorMessage: errorMessage.slice(0, 500),
        latencyMs: Math.max(1, Date.now() - startedAt),
        completedAt: new Date(),
      })
      .where(eq(modelRequests.id, inFlight.id))
      .catch(() => {});
  };

  const recordSuccess = async (usage: ProxyUsageCounts) => {
    const cost = calculateUsageCost(
      {
        requestKind,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
      },
      resolvedPricing,
    );
    await deps.db
      .update(modelRequests)
      .set({
        status: 'succeeded',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        reasoningTokens: usage.reasoningTokens,
        latencyMs: Math.max(1, Date.now() - startedAt),
        billingCurrency: cost.billingCurrency,
        costMicroCny: cost.costMicroCny,
        costMicroUsd: cost.costMicroUsd,
        pricingSource: cost.pricingSource,
        pricingSnapshotJson: cost.pricingSnapshot,
        finishReason: 'stop',
        completedAt: new Date(),
      })
      .where(eq(modelRequests.id, inFlight.id))
      .catch(() => {});
  };

  if (providerKind === 'synthetic_mock') {
    await handleSyntheticMockProxy({
      res,
      incoming,
      provider,
      inFlightId: inFlight.id,
      resolvedPricing,
      requestKind,
      db: deps.db,
      startedAt,
    });
    return;
  }

  const apiKey = provider.encryptedApiKey
    ? decryptSecret(provider.encryptedApiKey, deps.masterKeyHex)
    : null;
  const translated = translateProxyPayload({
    vendor,
    providerKind,
    model: provider.defaultModel,
    protocol: route.protocol,
    payload: incoming,
    reasoningMode: provider.reasoningMode as ModelReasoningMode,
  });

  const wantStream = route.stream ?? translated.stream === true;
  if (
    route.protocol === 'openai-completions' &&
    wantStream &&
    ['deepseek', 'qwen', 'kimi', 'openai'].includes(vendor)
  ) {
    const rawOpts = translated.stream_options;
    if (rawOpts && (typeof rawOpts !== 'object' || Array.isArray(rawOpts))) {
      await recordFailure('stream_options 必须是对象');
      sendProxyError(res, 400, 'stream_options 必须是对象', 'invalid_request_error', route.protocol);
      return;
    }
    const streamOpts = (rawOpts as Record<string, unknown> | undefined) ?? {};
    if (!('include_usage' in streamOpts)) {
      translated.stream_options = { ...streamOpts, include_usage: true };
    }
  }

  const upstreamTarget = buildUpstreamTarget(
    provider,
    route.protocol,
    wantStream,
    req.url ?? '/',
    apiKey,
    req.headers['anthropic-beta'],
  );

  const closed = new AbortController();
  const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(TOTAL_TIMEOUT_MS)]);
  res.once('close', () => closed.abort());

  const fetchImpl = deps.fetchImpl ?? fetch;
  let upstream: Response;
  try {
    upstream = await fetchImpl(upstreamTarget.url, {
      method: 'POST',
      headers: upstreamTarget.headers,
      body: JSON.stringify(translated),
      signal,
      redirect: 'error',
    });
  } catch (err) {
    const msg = redactSecret(err instanceof Error ? err.message : String(err), apiKey);
    await recordFailure(`上游连接失败：${msg}`);
    sendProxyError(res, 502, '上游模型服务暂时不可用，请稍后重试', 'server_error', route.protocol);
    return;
  }

  if (!upstream.ok) {
    const rawErr = await upstream.text().catch(() => '');
    const sanitized = sanitizeUpstreamError(upstream.status, rawErr, apiKey);
    await recordFailure(`HTTP ${upstream.status}: ${sanitized.message}`);
    res.setHeader('x-dofwd-upstream-status', String(upstream.status));
    sendProxyError(res, sanitized.status, sanitized.message, 'upstream_error', route.protocol);
    return;
  }

  const contentType = (upstream.headers.get('content-type') ?? 'application/json').toLowerCase();
  if (contentType.includes('text/event-stream') && upstream.body) {
    res.writeHead(200, STREAM_HEADERS);
    const tap = createProxyUsageTap(route.protocol);
    let completed = false;
    try {
      await pipeProtectedStream(upstream.body, res, apiKey, signal, (chunk) => tap.feed(chunk));
      completed = true;
    } catch (err) {
      if (!completed && !res.destroyed) {
        const msg = redactSecret(err instanceof Error ? err.message : '流式转发中断', apiKey);
        await recordFailure(msg);
      }
    } finally {
      const usage = tap.finish();
      if (completed || usage.found) {
        await recordSuccess(usage);
      } else if (!res.destroyed) {
        await recordFailure('流式响应提前中断');
      }
    }
    if (!res.destroyed) res.end();
    return;
  }

  const rawBody = redactSecret(await upstream.text(), apiKey);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    // Non-JSON response forwarded verbatim after secret redaction.
  }
  await recordSuccess(extractProxyJsonUsage(route.protocol, parsed));
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(rawBody);
}
