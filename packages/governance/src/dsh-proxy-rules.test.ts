import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dshProviderRouteFor,
  getModelReasoningProfile,
  isProtocolAllowedForProvider,
  translateProxyPayload,
  wireProtocolForProvider,
} from '@dofwd-company/contracts';
import {
  DSH_GATEWAY_TOKEN_PREFIX,
  hashDshGatewayToken,
  isValidDshTokenFormat,
} from './dsh-token-service.js';

test('getModelReasoningProfile covers major vendors and synthetic_mock accurately', () => {
  const dsFlash = getModelReasoningProfile('deepseek', 'deepseek-flash');
  assert.equal(dsFlash.supported, true);
  assert.equal(dsFlash.control, 'toggle');
  assert.equal(dsFlash.contextWindow, 1_000_000);
  assert.equal(dsFlash.maxTokens, 384_000);
  assert.deepEqual(dsFlash.modalities, ['text', 'image']);

  const dsReasoner = getModelReasoningProfile('deepseek', 'deepseek-reasoner');
  assert.equal(dsReasoner.control, 'always-fixed');
  assert.equal(dsReasoner.maxTokens, 64_000);
  assert.deepEqual(dsReasoner.modalities, ['text']);

  const qwenPlus = getModelReasoningProfile('qwen', 'qwen-plus');
  assert.equal(qwenPlus.control, 'levels');
  assert.ok(qwenPlus.efforts && 'medium' in qwenPlus.efforts);
  assert.deepEqual(qwenPlus.modalities, ['text']);

  const qwen4Max = getModelReasoningProfile('qwen', 'qwen4-max');
  assert.equal(qwen4Max.control, 'levels');
  assert.equal(qwen4Max.contextWindow, 1_000_000);
  assert.equal(qwen4Max.maxTokens, 131_072);
  assert.deepEqual(qwen4Max.modalities, ['text', 'image']);

  const qwen37Max = getModelReasoningProfile('qwen', 'qwen3.7-max');
  assert.deepEqual(qwen37Max.modalities, ['text']);

  const customVlm = getModelReasoningProfile('custom', 'my-vlm');
  assert.deepEqual(customVlm.modalities, ['text', 'image']);

  const gpt5 = getModelReasoningProfile('openai', 'gpt-5');
  assert.equal(gpt5.control, 'levels');
  assert.ok(gpt5.efforts && 'minimal' in gpt5.efforts);

  const claude = getModelReasoningProfile('anthropic', 'claude-sonnet-4-5');
  assert.equal(claude.control, 'levels');
  assert.equal(claude.maxTokens, 64_000);

  const gemini = getModelReasoningProfile('gemini', 'gemini-2.5-flash');
  assert.equal(gemini.control, 'levels');
  assert.equal(gemini.contextWindow, 1_048_576);

  const kimi = getModelReasoningProfile('kimi', 'kimi-k2.5');
  assert.equal(kimi.control, 'toggle');

  const minimax = getModelReasoningProfile('minimax', 'MiniMax-M2.5');
  assert.equal(minimax.control, 'toggle');

  const mock = getModelReasoningProfile('synthetic_mock', 'mock-robot-v1');
  assert.equal(mock.supported, true);
  assert.equal(mock.control, 'toggle');

  assert.equal(dshProviderRouteFor('anthropic', 'anthropic'), 'dofwd-anthropic');
  assert.equal(dshProviderRouteFor('gemini', 'gemini'), 'dofwd-gemini');
  assert.equal(dshProviderRouteFor('openai_compatible', 'openai'), 'dofwd-openai');
  assert.equal(dshProviderRouteFor('openai_compatible', 'deepseek'), 'dofwd');
  assert.equal(wireProtocolForProvider('anthropic', 'anthropic'), 'anthropic-messages');
  assert.equal(isProtocolAllowedForProvider('openai_compatible', 'openai', 'openai-responses'), true);
  assert.equal(isProtocolAllowedForProvider('openai_compatible', 'deepseek', 'openai-responses'), false);
});

test('translateProxyPayload translates reasoning params and preserves tools/tool_calls without mutating input', () => {
  const sampleTools = [
    {
      type: 'function',
      function: { name: 'get_profile', parameters: { type: 'object', properties: {} } },
    },
  ];
  const original = {
    model: '00000000-0000-0000-0000-000000000001',
    reasoning_effort: 'high',
    tools: sampleTools,
    tool_choice: 'auto',
    messages: [
      { role: 'developer', content: 'sys' },
      { role: 'assistant', content: 'thinking...', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_profile', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
    ],
  };

  const deepseekOn = translateProxyPayload({
    vendor: 'deepseek',
    providerKind: 'openai_compatible',
    model: 'deepseek-flash',
    protocol: 'openai-completions',
    payload: original,
  });
  assert.equal(original.reasoning_effort, 'high', 'must not mutate input payload');
  assert.deepEqual(deepseekOn.thinking, { type: 'enabled' });
  assert.equal(deepseekOn.reasoning_effort, undefined);
  assert.deepEqual(deepseekOn.tools, sampleTools);
  assert.equal(deepseekOn.tool_choice, 'auto');
  const dsMsgs = deepseekOn.messages as Array<Record<string, unknown>>;
  assert.equal(dsMsgs[0]?.role, 'system');
  assert.equal(dsMsgs[1]?.reasoning_content, '');
  assert.ok(Array.isArray(dsMsgs[1]?.tool_calls));
  assert.equal(dsMsgs[2]?.role, 'tool');

  const deepseekOff = translateProxyPayload({
    vendor: 'deepseek',
    providerKind: 'openai_compatible',
    model: 'deepseek-flash',
    protocol: 'openai-completions',
    payload: {
      reasoning_effort: 'off',
      messages: [{ role: 'assistant', content: 'hi', reasoning_content: 'stale' }],
    },
  });
  assert.deepEqual(deepseekOff.thinking, { type: 'disabled' });
  assert.equal((deepseekOff.messages as Array<Record<string, unknown>>)[0]?.reasoning_content, undefined);

  const qwen = translateProxyPayload({
    vendor: 'qwen',
    providerKind: 'openai_compatible',
    model: 'qwen-plus',
    protocol: 'openai-completions',
    payload: { reasoning_effort: 'medium', messages: [] },
  });
  assert.equal(qwen.enable_thinking, true);
  assert.equal(qwen.thinking_budget, 8192);

  const openai = translateProxyPayload({
    vendor: 'openai',
    providerKind: 'openai_compatible',
    model: 'gpt-5',
    protocol: 'openai-completions',
    payload: { reasoning_effort: 'high', temperature: 0.7, top_p: 0.9, messages: [] },
  });
  assert.equal(openai.reasoning_effort, 'high');
  assert.equal(openai.temperature, undefined);
  assert.equal(openai.top_p, undefined);

  const anthropic = translateProxyPayload({
    vendor: 'anthropic',
    providerKind: 'anthropic',
    model: 'claude-sonnet-4-5',
    protocol: 'anthropic-messages',
    payload: {
      thinking: { type: 'enabled' },
      output_config: { effort: 'high' },
      temperature: 0.5,
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'unsigned' },
            { type: 'text', text: 'answer' },
          ],
        },
      ],
    },
  });
  assert.equal(anthropic.temperature, undefined);
  assert.equal((anthropic.thinking as Record<string, unknown>).type, 'enabled');
  const antContent = ((anthropic.messages as Array<Record<string, unknown>>)[0]?.content ?? []) as Array<{ type: string }>;
  assert.deepEqual(antContent.map((p) => p.type), ['text']);

  const gemini = translateProxyPayload({
    vendor: 'gemini',
    providerKind: 'gemini',
    model: 'gemini-2.5-flash',
    protocol: 'google-generative-ai',
    payload: {
      model: 'ignored',
      generationConfig: { thinkingConfig: { thinkingBudget: 8192 } },
      contents: [],
    },
  });
  assert.equal(gemini.model, undefined);
  assert.deepEqual((gemini.generationConfig as Record<string, unknown>).thinkingConfig, { thinkingBudget: 8192 });
});

test('DSH gateway token helpers validate format and hash deterministically', () => {
  const validToken = `${DSH_GATEWAY_TOKEN_PREFIX}${'a'.repeat(43)}`;
  assert.equal(isValidDshTokenFormat(validToken), true);
  assert.equal(isValidDshTokenFormat('dofwd_dsh_short'), false);
  assert.equal(isValidDshTokenFormat('sk-not-dsh-token-1234567890123456789012345'), false);
  assert.equal(hashDshGatewayToken(validToken).length, 64);
  assert.equal(hashDshGatewayToken(validToken), hashDshGatewayToken(validToken));
  assert.notEqual(hashDshGatewayToken(validToken), hashDshGatewayToken(`${validToken}x`));
});
