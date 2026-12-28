import type {
  NativeWebSearchVendor,
  WebSearchResultItem,
  WebSearchTimeRange,
  WebSearchTopic,
} from '@dofwd-company/contracts';

export interface NativeWebSearchParams {
  vendor: NativeWebSearchVendor;
  baseUrl: string;
  apiKey: string;
  model: string;
  query: string;
  maxResults?: number;
  timeRange?: WebSearchTimeRange;
  topic?: WebSearchTopic;
  includeDomains?: string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface NativeWebSearchOutcome {
  summary: string;
  results: WebSearchResultItem[];
  latencyMs: number;
}

const DEFAULT_TIMEOUT_MS = 45_000;

function safeHost(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname || null;
  } catch {
    return null;
  }
}

function dedupeResults(items: WebSearchResultItem[], maxResults: number): WebSearchResultItem[] {
  const seen = new Set<string>();
  const out: WebSearchResultItem[] = [];
  for (const item of items) {
    const url = item.url.trim();
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({
      title: item.title.trim() || safeHost(url) || url,
      url,
      snippet: item.snippet.replace(/\s+/g, ' ').trim().slice(0, 500),
      publishedAt: item.publishedAt ?? null,
      source: item.source?.trim() || safeHost(url),
    });
    if (out.length >= maxResults) break;
  }
  return out;
}

function extractMarkdownLinks(text: string, maxResults: number): WebSearchResultItem[] {
  const out: WebSearchResultItem[] = [];
  const regex = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    out.push({
      title: match[1]!.trim(),
      url: match[2]!.trim(),
      snippet: '',
      publishedAt: null,
      source: safeHost(match[2]!.trim()),
    });
    if (out.length >= maxResults * 2) break;
  }
  return dedupeResults(out, maxResults);
}

function buildSearchPrompt(params: NativeWebSearchParams, maxResults: number): string {
  const constraints: string[] = [];
  const timeLabels: Record<WebSearchTimeRange, string> = {
    any: '',
    day: '仅关注最近 24 小时内的信息',
    week: '优先关注最近一周内的信息',
    month: '优先关注最近一个月内的信息',
    year: '优先关注最近一年内的信息',
  };
  if (params.timeRange && timeLabels[params.timeRange]) {
    constraints.push(timeLabels[params.timeRange]);
  }
  if (params.topic === 'news') {
    constraints.push('优先检索新闻与最新动态');
  }
  if (params.includeDomains && params.includeDomains.length > 0) {
    constraints.push(`优先限定以下域名：${params.includeDomains.join('、')}`);
  }
  const extra = constraints.length > 0 ? `\n要求：${constraints.join('；')}。` : '';
  return `请联网检索以下关键词并整理最多 ${maxResults} 条最相关的客观事实摘要，保留来源链接；若未查到确切依据请直接说明。\n关键词：${params.query}${extra}`;
}

async function fetchJsonChecked(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  vendorLabel: string,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  if (!response.ok) {
    const brief = text.replace(/\s+/g, ' ').trim().slice(0, 220);
    throw new Error(`${vendorLabel} 自带联网调用失败（HTTP ${response.status}）${brief ? `：${brief}` : ''}`);
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`${vendorLabel} 返回内容不是合法 JSON`);
  }
}

async function runQwenNativeSearch(
  params: NativeWebSearchParams,
  maxResults: number,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ summary: string; results: WebSearchResultItem[] }> {
  const base = (params.baseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/$/, '');
  const endpoint = `${base}/chat/completions`;
  const data = await fetchJsonChecked(
    fetchImpl,
    endpoint,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        messages: [
          {
            role: 'system',
            content: '你是客观联网检索助手。只总结搜索结果中可核实的事实，不编造链接或数据。',
          },
          { role: 'user', content: buildSearchPrompt(params, maxResults) },
        ],
        enable_search: true,
        search_options: {
          enable_source: true,
          enable_citation: true,
          forced_search: true,
          search_strategy: 'standard',
        },
        temperature: 0.2,
        max_tokens: 1200,
      }),
    },
    '通义千问 Qwen',
    timeoutMs,
  );

  const choices = Array.isArray(data.choices) ? (data.choices as Array<Record<string, unknown>>) : [];
  const message = (choices[0]?.message ?? {}) as Record<string, unknown>;
  const summary = typeof message.content === 'string' ? message.content.trim() : '';

  const searchInfo = (data.search_info ?? message.search_info ?? {}) as Record<string, unknown>;
  const rawResults = Array.isArray(searchInfo.search_results)
    ? (searchInfo.search_results as Array<Record<string, unknown>>)
    : [];
  const parsed = dedupeResults(
    rawResults.map((item) => ({
      title: typeof item.title === 'string' ? item.title : '',
      url: typeof item.url === 'string' ? item.url : '',
      snippet: typeof item.snippet === 'string' ? item.snippet : typeof item.text === 'string' ? item.text : '',
      publishedAt: typeof item.published_at === 'string' ? item.published_at : null,
      source: typeof item.site_name === 'string' ? item.site_name : null,
    })),
    maxResults,
  );

  return {
    summary,
    results: parsed.length > 0 ? parsed : extractMarkdownLinks(summary, maxResults),
  };
}

async function runGeminiNativeSearch(
  params: NativeWebSearchParams,
  maxResults: number,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ summary: string; results: WebSearchResultItem[] }> {
  const base = (params.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
  const endpoint = `${base}/v1beta/models/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
  const data = await fetchJsonChecked(
    fetchImpl,
    endpoint,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: buildSearchPrompt(params, maxResults) }] }],
        tools: [{ google_search: {} }],
      }),
    },
    'Gemini',
    timeoutMs,
  );

  const candidates = Array.isArray(data.candidates) ? (data.candidates as Array<Record<string, unknown>>) : [];
  const first = candidates[0] ?? {};
  const content = (first.content ?? {}) as Record<string, unknown>;
  const parts = Array.isArray(content.parts) ? (content.parts as Array<Record<string, unknown>>) : [];
  const summary = parts
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('\n')
    .trim();

  const grounding = (first.groundingMetadata ?? {}) as Record<string, unknown>;
  const chunks = Array.isArray(grounding.groundingChunks)
    ? (grounding.groundingChunks as Array<Record<string, unknown>>)
    : [];
  const results = dedupeResults(
    chunks
      .map((chunk) => (chunk.web ?? {}) as Record<string, unknown>)
      .map((web) => ({
        title: typeof web.title === 'string' ? web.title : '',
        url: typeof web.uri === 'string' ? web.uri : '',
        snippet: '',
        publishedAt: null,
        source: typeof web.title === 'string' ? web.title : null,
      })),
    maxResults,
  );

  return {
    summary,
    results: results.length > 0 ? results : extractMarkdownLinks(summary, maxResults),
  };
}

async function runOpenAiNativeSearch(
  params: NativeWebSearchParams,
  maxResults: number,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ summary: string; results: WebSearchResultItem[] }> {
  const base = (params.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
  const endpoint = `${base}/responses`;
  const data = await fetchJsonChecked(
    fetchImpl,
    endpoint,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        input: buildSearchPrompt(params, maxResults),
        tools: [{ type: 'web_search_preview' }],
      }),
    },
    'OpenAI',
    timeoutMs,
  );

  const summaryParts: string[] = [];
  const citations: WebSearchResultItem[] = [];
  if (typeof data.output_text === 'string' && data.output_text.trim()) {
    summaryParts.push(data.output_text.trim());
  }
  const output = Array.isArray(data.output) ? (data.output as Array<Record<string, unknown>>) : [];
  for (const item of output) {
    const contentList = Array.isArray(item.content) ? (item.content as Array<Record<string, unknown>>) : [];
    for (const part of contentList) {
      if (summaryParts.length === 0 && typeof part.text === 'string' && part.text.trim()) {
        summaryParts.push(part.text.trim());
      }
      const annotations = Array.isArray(part.annotations)
        ? (part.annotations as Array<Record<string, unknown>>)
        : [];
      for (const ann of annotations) {
        if (ann.type === 'url_citation' && typeof ann.url === 'string') {
          citations.push({
            title: typeof ann.title === 'string' ? ann.title : '',
            url: ann.url,
            snippet: '',
            publishedAt: null,
            source: safeHost(ann.url),
          });
        }
      }
    }
  }
  const summary = summaryParts.join('\n').trim();
  const deduped = dedupeResults(citations, maxResults);
  return {
    summary,
    results: deduped.length > 0 ? deduped : extractMarkdownLinks(summary, maxResults),
  };
}

async function runKimiNativeSearch(
  params: NativeWebSearchParams,
  maxResults: number,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ summary: string; results: WebSearchResultItem[] }> {
  const base = (params.baseUrl || 'https://api.moonshot.cn/v1').replace(/\/$/, '');
  const endpoint = `${base}/chat/completions`;
  const headers = {
    'content-type': 'application/json',
    authorization: `Bearer ${params.apiKey}`,
  };
  const tools = [{ type: 'builtin_function', function: { name: '$web_search' } }];
  const messages: Array<Record<string, unknown>> = [
    {
      role: 'system',
      content: '你是客观联网检索助手。只总结搜索结果中可核实的事实，并附上来源链接。',
    },
    { role: 'user', content: buildSearchPrompt(params, maxResults) },
  ];

  let data = await fetchJsonChecked(
    fetchImpl,
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: params.model, messages, tools, temperature: 0.2 }),
    },
    'Kimi',
    timeoutMs,
  );

  const firstChoice = (Array.isArray(data.choices) ? data.choices[0] : null) as Record<string, unknown> | null;
  if (firstChoice?.finish_reason === 'tool_calls') {
    const assistantMsg = (firstChoice.message ?? {}) as Record<string, unknown>;
    const toolCalls = Array.isArray(assistantMsg.tool_calls)
      ? (assistantMsg.tool_calls as Array<Record<string, unknown>>)
      : [];
    messages.push(assistantMsg);
    for (const call of toolCalls) {
      const fn = (call.function ?? {}) as Record<string, unknown>;
      if (fn.name === '$web_search') {
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: '$web_search',
          content: typeof fn.arguments === 'string' ? fn.arguments : '{}',
        });
      }
    }
    data = await fetchJsonChecked(
      fetchImpl,
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: params.model, messages, tools, temperature: 0.2 }),
      },
      'Kimi',
      timeoutMs,
    );
  }

  const finalChoices = Array.isArray(data.choices) ? (data.choices as Array<Record<string, unknown>>) : [];
  const finalMsg = (finalChoices[0]?.message ?? {}) as Record<string, unknown>;
  const summary = typeof finalMsg.content === 'string' ? finalMsg.content.trim() : '';
  return {
    summary,
    results: extractMarkdownLinks(summary, maxResults),
  };
}

/**
 * Executes web search using a configured model provider's native search capability
 * (`qwen`, `gemini`, `openai`, `kimi`) so companies need zero extra search API keys.
 */
export async function executeNativeModelWebSearch(
  params: NativeWebSearchParams,
): Promise<NativeWebSearchOutcome> {
  const startedAt = Date.now();
  const maxResults = Math.min(10, Math.max(1, params.maxResults ?? 5));
  const fetchImpl = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let out: { summary: string; results: WebSearchResultItem[] };
  switch (params.vendor) {
    case 'qwen':
      out = await runQwenNativeSearch(params, maxResults, fetchImpl, timeoutMs);
      break;
    case 'gemini':
      out = await runGeminiNativeSearch(params, maxResults, fetchImpl, timeoutMs);
      break;
    case 'openai':
      out = await runOpenAiNativeSearch(params, maxResults, fetchImpl, timeoutMs);
      break;
    case 'kimi':
      out = await runKimiNativeSearch(params, maxResults, fetchImpl, timeoutMs);
      break;
  }

  return {
    summary: out.summary,
    results: out.results,
    latencyMs: Math.max(1, Date.now() - startedAt),
  };
}
