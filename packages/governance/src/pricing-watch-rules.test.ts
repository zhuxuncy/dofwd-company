import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPricingDiffSummary,
  isSafePublicPricingUrl,
  normalizePricingHtmlToText,
} from './pricing-watch-rules.js';

test('normalizePricingHtmlToText strips scripts, styles, and tags cleanly', () => {
  const html = `
    <html>
      <head><style>.x{color:red}</style><script>alert(1)</script></head>
      <body>
        <h1>DeepSeek 定价</h1>
        <p>缓存命中输入：¥0.20 / 百万 Token</p>
      </body>
    </html>
  `;
  const text = normalizePricingHtmlToText(html);
  assert.ok(!text.includes('alert(1)'));
  assert.ok(!text.includes('.x{'));
  assert.ok(text.includes('DeepSeek 定价'));
  assert.ok(text.includes('¥0.20'));
});

test('buildPricingDiffSummary prioritizes changed price lines', () => {
  const prev = '页头导航\nDeepSeek 缓存命中输入：¥0.20 / 百万 Token\n版权所有';
  const next = '页头导航\nDeepSeek 缓存命中输入：¥0.50 / 百万 Token\n版权所有';
  const diff = buildPricingDiffSummary(prev, next);
  assert.ok(diff.includes('- DeepSeek 缓存命中输入：¥0.20'));
  assert.ok(diff.includes('+ DeepSeek 缓存命中输入：¥0.50'));
  assert.ok(!diff.includes('页头导航'));
});

test('isSafePublicPricingUrl blocks HTTP, localhost, and private networks', () => {
  assert.equal(isSafePublicPricingUrl('https://api-docs.deepseek.com/zh-cn/quick_start/pricing'), true);
  assert.equal(isSafePublicPricingUrl('http://api-docs.deepseek.com/pricing'), false);
  assert.equal(isSafePublicPricingUrl('https://127.0.0.1/pricing'), false);
  assert.equal(isSafePublicPricingUrl('https://localhost:8080/pricing'), false);
  assert.equal(isSafePublicPricingUrl('https://10.0.0.1/pricing'), false);
  assert.equal(isSafePublicPricingUrl('https://172.20.1.5/pricing'), false);
  assert.equal(isSafePublicPricingUrl('https://192.168.1.10/pricing'), false);
  assert.equal(isSafePublicPricingUrl('https://169.254.169.254/latest/meta-data'), false);
  assert.equal(isSafePublicPricingUrl('https://service.internal/pricing'), false);
});
