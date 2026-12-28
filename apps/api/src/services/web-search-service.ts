import {
  DomainError,
  type CompanyWebSearchInput,
  type WebSearchExecutionResult,
  type WebSearchProviderScope,
  type WebSearchResultItem,
  type WebSearchVendor,
} from '@dofwd-company/contracts';
import {
  performSafeOutboundHttpsRequest,
  type SafeOutboundRequestParams,
  type SafeOutboundResponse,
} from './outbound-https.js';

export type OutboundRequestFn = (params: SafeOutboundRequestParams) => Promise<SafeOutboundResponse>;

export interface ExecuteWebSearchParams {
  provider: {
    id: string;
    scope: WebSearchProviderScope;
    vendor: WebSearchVendor;
    name: string;
    baseUrl: string;
    defaultMaxResults: number;
  };
  apiKey: string;
  input: CompanyWebSearchInput;
  proxyUrl?: string | null;
  allowTunFakeIp?: boolean;
  requestImpl?: OutboundRequestFn;
}

const MAX_SNIPPET_CHARS = 500;
const SEARCH_TIMEOUT_MS = 15_000;
const SEARCH_MAX_BYTES = 512 * 1024;

function truncateSnippet(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_SNIPPET_CHARS) return normalized;
  return `${normalized.slice(0, MAX_SNIPPET_CHARS - 1)}…`;
}

function safeSourceHost(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname || null;
  } catch {
    return null;
  }
}

function parseJsonBody(text: string, vendorLabel: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('响应不是 JSON 对象');
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new DomainError(
      'RETRYABLE_INFRA_ERROR',
      `${vendorLabel} 返回格式异常：${err instanceof Error ? err.message : String(err)}`,
      { operation: 'web_search.parse' },
    );
  }
}

function normalizeHttpError(statusCode: number, vendorLabel: string, text: string): DomainError {
  const brief = text.replace(/\s+/g, ' ').trim().slice(0, 180);
  if (statusCode === 401 || statusCode === 403) {
    return new DomainError('VALIDATION_ERROR', `${vendorLabel} 鉴权失败（HTTP ${statusCode}），请核对 API Key`, {
      operation: 'web_search.upstream_auth',
    });
  }
  if (statusCode === 429) {
    return new DomainError('QUOTA_EXCEEDED', `${vendorLabel} 触发限流或额度不足（HTTP 429）`, {
      operation: 'web_search.upstream_rate_limit',
    });
  }
  return new DomainError(
    'RETRYABLE_INFRA_ERROR',
    `${vendorLabel} 请求失败（HTTP ${statusCode}）${brief ? `：${brief}` : ''}`,
    { operation: 'web_search.upstream_error' },
  );
}

function mapBraveFreshness(timeRange: CompanyWebSearchInput['timeRange']): string | undefined {
  switch (timeRange) {
    case 'day':
      return 'pd';
    case 'week':
      return 'pw';
    case 'month':
      return 'pm';
    case 'year':
      return 'py';
    default:
      return undefined;
  }
}

function mapBochaFreshness(timeRange: CompanyWebSearchInput['timeRange']): string {
  switch (timeRange) {
    case 'day':
      return 'oneDay';
    case 'week':
      return 'oneWeek';
    case 'month':
      return 'oneMonth';
    case 'year':
      return 'oneYear';
    default:
      return 'noLimit';
  }
}

function mapSerperTbs(timeRange: CompanyWebSearchInput['timeRange']): string | undefined {
  switch (timeRange) {
    case 'day':
      return 'qdr:d';
    case 'week':
      return 'qdr:w';
    case 'month':
      return 'qdr:m';
    case 'year':
      return 'qdr:y';
    default:
      return undefined;
  }
}

function buildMockResults(query: string, maxResults: number): WebSearchResultItem[] {
  const count = Math.max(1, Math.min(maxResults, 5));
  const now = new Date().toISOString();
  const slug = encodeURIComponent(query.slice(0, 40));
  return Array.from({ length: count }, (_, idx) => ({
    title: `[模拟测试] ${query} - 示例参考 #${idx + 1}`,
    url: `https://example.com/mock-search/${slug}/${idx + 1}`,
    snippet: `离线合成模拟结果（第 ${idx + 1} 条）：仅用于验证搜索配置、MCP 工具链路与日志计费，不代表真实网页数据或对外宣传依据。`,
    publishedAt: now,
    source: 'mock.local',
  }));
}

async function runTavily(
  params: ExecuteWebSearchParams,
  maxResults: number,
  requestImpl: OutboundRequestFn,
): Promise<WebSearchResultItem[]> {
  const payload: Record<string, unknown> = {
    api_key: params.apiKey,
    query: params.input.query,
    max_results: maxResults,
    topic: params.input.topic ?? 'general',
    include_answer: false,
  };
  if (params.input.timeRange && params.input.timeRange !== 'any') {
    payload.time_range = params.input.timeRange;
  }
  if (params.input.includeDomains && params.input.includeDomains.length > 0) {
    payload.include_domains = params.input.includeDomains;
  }

  const res = await requestImpl({
    url: params.provider.baseUrl,
    method: 'POST',
    headers: {
      authorization: `Bearer ${params.apiKey}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(payload),
    timeoutMs: SEARCH_TIMEOUT_MS,
    maxBytes: SEARCH_MAX_BYTES,
    proxyUrl: params.proxyUrl,
    allowTunFakeIp: params.allowTunFakeIp,
  });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw normalizeHttpError(res.statusCode, 'Tavily', res.text);
  }
  const data = parseJsonBody(res.text, 'Tavily');
  const rawList = Array.isArray(data.results) ? data.results : [];
  return rawList.slice(0, maxResults).map((entry) => {
    const item = entry as Record<string, unknown>;
    const url = typeof item.url === 'string' ? item.url : '';
    return {
      title: typeof item.title === 'string' ? item.title.trim() : url,
      url,
      snippet: truncateSnippet(item.content ?? item.snippet),
      publishedAt: typeof item.published_date === 'string' ? item.published_date : null,
      source: safeSourceHost(url),
    };
  }).filter((item) => Boolean(item.url));
}

async function runBocha(
  params: ExecuteWebSearchParams,
  maxResults: number,
  requestImpl: OutboundRequestFn,
): Promise<WebSearchResultItem[]> {
  const query =
    params.input.includeDomains && params.input.includeDomains.length > 0
      ? `${params.input.query} (${params.input.includeDomains.map((d) => `site:${d}`).join(' OR ')})`
      : params.input.query;

  const res = await requestImpl({
    url: params.provider.baseUrl,
    method: 'POST',
    headers: {
      authorization: `Bearer ${params.apiKey}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      query,
      count: maxResults,
      summary: true,
      freshness: mapBochaFreshness(params.input.timeRange),
    }),
    timeoutMs: SEARCH_TIMEOUT_MS,
    maxBytes: SEARCH_MAX_BYTES,
    proxyUrl: params.proxyUrl,
    allowTunFakeIp: params.allowTunFakeIp,
  });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw normalizeHttpError(res.statusCode, '博查 Bocha', res.text);
  }
  const data = parseJsonBody(res.text, '博查 Bocha');
  const inner = (data.data && typeof data.data === 'object' ? data.data : data) as Record<string, unknown>;
  const webPages = (inner.webPages && typeof inner.webPages === 'object' ? inner.webPages : {}) as Record<string, unknown>;
  const rawList = Array.isArray(webPages.value) ? webPages.value : [];
  return rawList.slice(0, maxResults).map((entry) => {
    const item = entry as Record<string, unknown>;
    const url = typeof item.url === 'string' ? item.url : '';
    return {
      title: typeof item.name === 'string' ? item.name.trim() : url,
      url,
      snippet: truncateSnippet(item.summary ?? item.snippet),
      publishedAt:
        typeof item.datePublished === 'string'
          ? item.datePublished
          : typeof item.dateLastCrawled === 'string'
            ? item.dateLastCrawled
            : null,
      source: typeof item.siteName === 'string' && item.siteName.trim()
        ? item.siteName.trim()
        : safeSourceHost(url),
    };
  }).filter((item) => Boolean(item.url));
}

async function runBrave(
  params: ExecuteWebSearchParams,
  maxResults: number,
  requestImpl: OutboundRequestFn,
): Promise<WebSearchResultItem[]> {
  const urlObj = new URL(params.provider.baseUrl);
  const query =
    params.input.includeDomains && params.input.includeDomains.length > 0
      ? `${params.input.query} (${params.input.includeDomains.map((d) => `site:${d}`).join(' OR ')})`
      : params.input.query;
  urlObj.searchParams.set('q', query);
  urlObj.searchParams.set('count', String(maxResults));
  const freshness = mapBraveFreshness(params.input.timeRange);
  if (freshness) urlObj.searchParams.set('freshness', freshness);

  const res = await requestImpl({
    url: urlObj.toString(),
    method: 'GET',
    headers: {
      'x-subscription-token': params.apiKey,
      accept: 'application/json',
    },
    timeoutMs: SEARCH_TIMEOUT_MS,
    maxBytes: SEARCH_MAX_BYTES,
    proxyUrl: params.proxyUrl,
    allowTunFakeIp: params.allowTunFakeIp,
  });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw normalizeHttpError(res.statusCode, 'Brave Search', res.text);
  }
  const data = parseJsonBody(res.text, 'Brave Search');
  const webObj = (data.web && typeof data.web === 'object' ? data.web : {}) as Record<string, unknown>;
  const rawList = Array.isArray(webObj.results) ? webObj.results : [];
  return rawList.slice(0, maxResults).map((entry) => {
    const item = entry as Record<string, unknown>;
    const url = typeof item.url === 'string' ? item.url : '';
    return {
      title: typeof item.title === 'string' ? item.title.trim() : url,
      url,
      snippet: truncateSnippet(item.description ?? item.snippet),
      publishedAt: typeof item.age === 'string' ? item.age : null,
      source: safeSourceHost(url),
    };
  }).filter((item) => Boolean(item.url));
}

async function runSerper(
  params: ExecuteWebSearchParams,
  maxResults: number,
  requestImpl: OutboundRequestFn,
): Promise<WebSearchResultItem[]> {
  let targetUrl = params.provider.baseUrl;
  if (params.input.topic === 'news' && targetUrl.endsWith('/search')) {
    targetUrl = `${targetUrl.slice(0, -'/search'.length)}/news`;
  }
  const query =
    params.input.includeDomains && params.input.includeDomains.length > 0
      ? `${params.input.query} (${params.input.includeDomains.map((d) => `site:${d}`).join(' OR ')})`
      : params.input.query;

  const payload: Record<string, unknown> = {
    q: query,
    num: maxResults,
  };
  const tbs = mapSerperTbs(params.input.timeRange);
  if (tbs) payload.tbs = tbs;

  const res = await requestImpl({
    url: targetUrl,
    method: 'POST',
    headers: {
      'x-api-key': params.apiKey,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(payload),
    timeoutMs: SEARCH_TIMEOUT_MS,
    maxBytes: SEARCH_MAX_BYTES,
    proxyUrl: params.proxyUrl,
    allowTunFakeIp: params.allowTunFakeIp,
  });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw normalizeHttpError(res.statusCode, 'Serper', res.text);
  }
  const data = parseJsonBody(res.text, 'Serper');
  const rawList =
    params.input.topic === 'news' && Array.isArray(data.news)
      ? data.news
      : Array.isArray(data.organic)
        ? data.organic
        : [];
  return rawList.slice(0, maxResults).map((entry) => {
    const item = entry as Record<string, unknown>;
    const url = typeof item.link === 'string' ? item.link : typeof item.url === 'string' ? item.url : '';
    return {
      title: typeof item.title === 'string' ? item.title.trim() : url,
      url,
      snippet: truncateSnippet(item.snippet),
      publishedAt: typeof item.date === 'string' ? item.date : null,
      source: typeof item.source === 'string' && item.source.trim() ? item.source.trim() : safeSourceHost(url),
    };
  }).filter((item) => Boolean(item.url));
}

export async function executeWebSearchWithProvider(
  params: ExecuteWebSearchParams,
): Promise<WebSearchExecutionResult> {
  const startedAt = Date.now();
  const maxResults = Math.min(
    10,
    Math.max(1, params.input.maxResults ?? params.provider.defaultMaxResults ?? 5),
  );
  const requestImpl = params.requestImpl ?? performSafeOutboundHttpsRequest;

  let results: WebSearchResultItem[];
  switch (params.provider.vendor) {
    case 'mock':
      results = buildMockResults(params.input.query, maxResults);
      break;
    case 'tavily':
      results = await runTavily(params, maxResults, requestImpl);
      break;
    case 'bocha':
      results = await runBocha(params, maxResults, requestImpl);
      break;
    case 'brave':
      results = await runBrave(params, maxResults, requestImpl);
      break;
    case 'serper':
      results = await runSerper(params, maxResults, requestImpl);
      break;
    default:
      throw new DomainError('VALIDATION_ERROR', `不支持的搜索厂商：${String(params.provider.vendor)}`, {
        operation: 'web_search.dispatch',
      });
  }

  return {
    vendor: params.provider.vendor,
    providerId: params.provider.id,
    providerName: params.provider.name,
    scope: params.provider.scope,
    query: params.input.query,
    results,
    latencyMs: Math.max(1, Date.now() - startedAt),
    isMock: params.provider.vendor === 'mock',
  };
}
