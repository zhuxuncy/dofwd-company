import assert from 'node:assert/strict';
import test from 'node:test';
import { DomainError } from '@dofwd-company/contracts';
import type { SafeOutboundRequestParams, SafeOutboundResponse } from './outbound-https.js';
import { executeWebSearchWithProvider } from './web-search-service.js';

function fakeRes(statusCode: number, body: unknown): SafeOutboundResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    url: 'https://example.test/',
    finalUrl: 'https://example.test/',
    statusCode,
    headers: { 'content-type': 'application/json' },
    rawBody: Buffer.from(text),
    decodedBody: Buffer.from(text),
    text,
  };
}

test('executeWebSearchWithProvider handles mock, tavily, bocha, brave, and serper payloads', async () => {
  // mock
  const mockOut = await executeWebSearchWithProvider({
    provider: { id: 'p-mock', scope: 'enterprise', vendor: 'mock', name: 'Mock', baseUrl: 'https://mock.local/search', defaultMaxResults: 3 },
    apiKey: '',
    input: { query: 'AI 协作工具' },
  });
  assert.equal(mockOut.isMock, true);
  assert.equal(mockOut.results.length, 3);
  assert.ok(mockOut.results[0]!.title.includes('[模拟测试]'));

  // tavily
  let captured: SafeOutboundRequestParams | null = null;
  const tavilyOut = await executeWebSearchWithProvider({
    provider: { id: 'p1', scope: 'platform', vendor: 'tavily', name: 'Tavily', baseUrl: 'https://api.tavily.com/search', defaultMaxResults: 5 },
    apiKey: 'tvly-secret',
    input: { query: 'Coze 竞品', maxResults: 2, timeRange: 'month', topic: 'news', includeDomains: ['coze.com'] },
    requestImpl: async (req) => {
      captured = req;
      return fakeRes(200, {
        results: [
          { title: 'Coze 更新', url: 'https://coze.com/blog', content: '新增工作流能力', published_date: '2026-12-01' },
        ],
      });
    },
  });
  assert.equal(captured!.method, 'POST');
  assert.equal(captured!.headers?.authorization, 'Bearer tvly-secret');
  const tavilyBody = JSON.parse(String(captured!.body));
  assert.equal(tavilyBody.time_range, 'month');
  assert.equal(tavilyBody.topic, 'news');
  assert.deepEqual(tavilyBody.include_domains, ['coze.com']);
  assert.equal(tavilyOut.results[0]!.source, 'coze.com');

  // bocha
  const bochaOut = await executeWebSearchWithProvider({
    provider: { id: 'p2', scope: 'enterprise', vendor: 'bocha', name: '博查', baseUrl: 'https://api.bochaai.com/v1/web-search', defaultMaxResults: 5 },
    apiKey: 'bc-secret',
    input: { query: 'Dify 对比', timeRange: 'week' },
    requestImpl: async (req) => {
      captured = req;
      return fakeRes(200, {
        data: {
          webPages: {
            value: [
              { name: 'Dify 文档', url: 'https://dify.ai/docs', summary: '开源 LLMOps 平台', siteName: 'Dify', datePublished: '2026-12-20' },
            ],
          },
        },
      });
    },
  });
  assert.equal(JSON.parse(String(captured!.body)).freshness, 'oneWeek');
  assert.equal(bochaOut.results[0]!.source, 'Dify');

  // brave
  const braveOut = await executeWebSearchWithProvider({
    provider: { id: 'p3', scope: 'platform', vendor: 'brave', name: 'Brave', baseUrl: 'https://api.search.brave.com/res/v1/web/search', defaultMaxResults: 5 },
    apiKey: 'br-secret',
    input: { query: 'Poe', maxResults: 3, timeRange: 'day' },
    requestImpl: async (req) => {
      captured = req;
      return fakeRes(200, {
        web: { results: [{ title: 'Poe', url: 'https://poe.com', description: 'Multi-model chat', age: '1 day ago' }] },
      });
    },
  });
  assert.equal(captured!.method, 'GET');
  assert.equal(captured!.headers?.['x-subscription-token'], 'br-secret');
  assert.ok(captured!.url.includes('freshness=pd'));
  assert.equal(braveOut.results[0]!.title, 'Poe');

  // serper news
  const serperOut = await executeWebSearchWithProvider({
    provider: { id: 'p4', scope: 'platform', vendor: 'serper', name: 'Serper', baseUrl: 'https://google.serper.dev/search', defaultMaxResults: 5 },
    apiKey: 'sp-secret',
    input: { query: 'OpenAI', topic: 'news', timeRange: 'year' },
    requestImpl: async (req) => {
      captured = req;
      return fakeRes(200, {
        news: [{ title: 'OpenAI News', link: 'https://openai.com/news', snippet: 'Release note', date: '2026-12', source: 'OpenAI' }],
      });
    },
  });
  assert.equal(captured!.url, 'https://google.serper.dev/news');
  assert.equal(captured!.headers?.['x-api-key'], 'sp-secret');
  assert.equal(JSON.parse(String(captured!.body)).tbs, 'qdr:y');
  assert.equal(serperOut.results[0]!.source, 'OpenAI');
});

test('executeWebSearchWithProvider maps 401 and 429 cleanly', async () => {
  await assert.rejects(
    () =>
      executeWebSearchWithProvider({
        provider: { id: 'p1', scope: 'platform', vendor: 'tavily', name: 'Tavily', baseUrl: 'https://api.tavily.com/search', defaultMaxResults: 5 },
        apiKey: 'bad',
        input: { query: 'test' },
        requestImpl: async () => fakeRes(401, { error: 'invalid key' }),
      }),
    (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
  );

  await assert.rejects(
    () =>
      executeWebSearchWithProvider({
        provider: { id: 'p1', scope: 'platform', vendor: 'tavily', name: 'Tavily', baseUrl: 'https://api.tavily.com/search', defaultMaxResults: 5 },
        apiKey: 'k',
        input: { query: 'test' },
        requestImpl: async () => fakeRes(429, { error: 'rate limit' }),
      }),
    (err: unknown) => err instanceof DomainError && err.code === 'QUOTA_EXCEEDED',
  );
});
