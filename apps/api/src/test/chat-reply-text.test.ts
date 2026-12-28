import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAiReplyText } from '../services/chat-orchestrator.js';

test('resolveAiReplyText returns normal text as-is', () => {
  const out = resolveAiReplyText({
    text: '这是完整的定位简报正文。',
    reasoningText: '已分析受众与卖点',
    finishReason: 'stop',
    roleName: '产品定位参谋',
  });
  assert.equal(out, '这是完整的定位简报正文。');
});

test('resolveAiReplyText surfaces clear limit message when finishReason is length/max_tokens', () => {
  for (const finishReason of ['length', 'max_tokens', 'MAX_TOKENS']) {
    const out = resolveAiReplyText({
      text: '',
      reasoningText: '思考过程占满输出额度',
      finishReason,
      roleName: '产品定位参谋',
    });
    assert.ok(out.includes('输出上限'), `expected limit message for ${finishReason}, got: ${out}`);
    assert.ok(!out.includes('已收到请求'), `must not mask truncation as ack for ${finishReason}`);
  }
});

test('resolveAiReplyText handles reasoning-only and completely empty outputs honestly', () => {
  const reasoningOnly = resolveAiReplyText({
    text: '   ',
    reasoningText: '仅输出了推理草稿',
    finishReason: 'stop',
    roleName: '产品定位参谋',
  });
  assert.ok(reasoningOnly.includes('仅返回了思考过程'), reasoningOnly);

  const completelyEmpty = resolveAiReplyText({
    text: '',
    reasoningText: null,
    finishReason: 'stop',
    roleName: '产品定位参谋',
  });
  assert.ok(completelyEmpty.includes('未返回正文内容'), completelyEmpty);
});
