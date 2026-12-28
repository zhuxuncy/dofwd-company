import assert from 'node:assert/strict';
import test from 'node:test';
import { executeNativeModelWebSearch } from './native-web-search.js';

test('executeNativeModelWebSearch supports qwen enable_search and extracts search_info results', async () => {
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> = {};

  const out = await executeNativeModelWebSearch({
    vendor: 'qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    apiKey: 'sk-dashscope-test',
    model: 'qwen-plus',
    query: 'Coze Dify 对比',
    maxResults: 2,
    timeRange: 'month',
    fetchImpl: async (url, init) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Coze 偏工作流搭建，Dify 偏开源 LLMOps。' } }],
          search_info: {
            search_results: [
              { title: 'Coze 官网', url: 'https://coze.com', site_name: 'Coze' },
              { title: 'Dify 官网', url: 'https://dify.ai', site_name: 'Dify' },
              { title: '多余第三条', url: 'https://example.com/3', site_name: 'Example' },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  assert.equal(capturedUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(capturedBody.model, 'qwen-plus');
  assert.equal(capturedBody.enable_search, true);
  assert.equal(out.results.length, 2);
  assert.equal(out.results[0]!.url, 'https://coze.com');
  assert.equal(out.results[1]!.source, 'Dify');
  assert.ok(out.summary.includes('Coze'));
});

test('executeNativeModelWebSearch supports gemini, openai, and kimi two-turn builtin $web_search', async () => {
  // gemini
  const geminiOut = await executeNativeModelWebSearch({
    vendor: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiKey: 'gm-key',
    model: 'gemini-2.5-flash',
    query: 'Poe',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: 'Poe 是多模型聚合对话平台。' }] },
              groundingMetadata: {
                groundingChunks: [{ web: { title: 'Poe', uri: 'https://poe.com' } }],
              },
            },
          ],
        }),
        { status: 200 },
      ),
  });
  assert.equal(geminiOut.results[0]!.url, 'https://poe.com');

  // openai
  const openaiOut = await executeNativeModelWebSearch({
    vendor: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'oa-key',
    model: 'gpt-4o-mini',
    query: 'OpenAI',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          output: [
            {
              content: [
                {
                  text: 'OpenAI 最新动态摘要。',
                  annotations: [{ type: 'url_citation', title: 'OpenAI News', url: 'https://openai.com/news' }],
                },
              ],
            },
          ],
        }),
        { status: 200 },
      ),
  });
  assert.equal(openaiOut.results[0]!.url, 'https://openai.com/news');

  // kimi two-turn tool call echo
  let kimiCalls = 0;
  const kimiOut = await executeNativeModelWebSearch({
    vendor: 'kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    apiKey: 'km-key',
    model: 'moonshot-v1-8k',
    query: 'Kimi',
    fetchImpl: async () => {
      kimiCalls += 1;
      if (kimiCalls === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  tool_calls: [{ id: 'c1', type: 'function', function: { name: '$web_search', arguments: '{"query":"Kimi"}' } }],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: '详见 [Moonshot](https://moonshot.cn)。' } }],
        }),
        { status: 200 },
      );
    },
  });
  assert.equal(kimiCalls, 2);
  assert.equal(kimiOut.results[0]!.url, 'https://moonshot.cn');
});
