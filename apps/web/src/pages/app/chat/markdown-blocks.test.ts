import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMarkdownBlocks, splitStreamingSmartFence } from './markdown-blocks.ts';

test('terminates and parses previously crashing heading and fence edge cases', () => {
  const inputs = [
    '#',
    '##',
    '###',
    '##### 五级标题',
    '###### 六级标题',
    '#小红书标签 #效率工具',
    '```c++\nint main() { return 0; }\n```',
    '```json title="demo"\n{"ok":true}\n```',
    '```mermaid\nflowchart TD\nA-->B',
    '$$\n\\frac{a}{b}',
    '| 项目 | 内容 |',
    '| 项目 | 内容 |\n|---|\n| 缺列 |',
  ];

  for (const raw of inputs) {
    const blocks = parseMarkdownBlocks(raw);
    assert.ok(Array.isArray(blocks) && blocks.length >= 1, `expected blocks for: ${JSON.stringify(raw)}`);
  }

  const h5 = parseMarkdownBlocks('##### 五级标题');
  assert.deepEqual(h5, [{ type: 'heading', level: 5, text: '五级标题' }]);

  const h6 = parseMarkdownBlocks('###### 六级标题');
  assert.deepEqual(h6, [{ type: 'heading', level: 6, text: '六级标题' }]);

  const hashTag = parseMarkdownBlocks('#小红书标签 #效率工具');
  assert.deepEqual(hashTag, [{ type: 'paragraph', text: '#小红书标签 #效率工具' }]);

  const cppFence = parseMarkdownBlocks('```c++\nint main() { return 0; }\n```');
  assert.deepEqual(cppFence, [{ type: 'code_fence', lang: 'c++', code: 'int main() { return 0; }' }]);

  const titledFence = parseMarkdownBlocks('```json title="demo"\n{"ok":true}\n```');
  assert.deepEqual(titledFence, [{ type: 'code_fence', lang: 'json', code: '{"ok":true}' }]);

  const mermaidPending = splitStreamingSmartFence('前文说明\n```mermaid\nflowchart TD\nA-->B', true);
  assert.equal(mermaidPending.stableText, '前文说明');
  assert.equal(mermaidPending.pendingLabel, '正在绘制流程图…');

  const mathPending = splitStreamingSmartFence('公式如下\n$$\nE=mc^2', true);
  assert.equal(mathPending.stableText, '公式如下');
  assert.equal(mathPending.pendingLabel, '正在排版数学公式…');

  const cPlusPlusFencePending = splitStreamingSmartFence('代码\n```c++\nint x = 1;', true);
  assert.equal(cPlusPlusFencePending.pendingLabel, null);

  const req051Cases: Array<[string, string]> = [
    ['trend', '正在生成趋势图…'],
    ['funnel', '正在生成漏斗图…'],
    ['ranking', '正在整理内容排行榜…'],
    ['preview-card', '正在排版预览卡片…'],
    ['compare', '正在生成对比卡片…'],
    ['actions', '正在准备快捷操作…'],
    ['html-widget', '正在构建离线交互预览…'],
    ['ui-sandbox', '正在构建离线交互预览…'],
  ];
  for (const [lang, expected] of req051Cases) {
    const res = splitStreamingSmartFence(`摘要\n\`\`\`${lang}\n{"partial":`, true);
    assert.equal(res.stableText, '摘要', `stableText mismatch for ${lang}`);
    assert.equal(res.pendingLabel, expected, `pendingLabel mismatch for ${lang}`);
  }
});

test('survives character-by-character streaming prefix stress test on 7,000+ char brief', () => {
  const section = [
    '# AIRumo · 30 天推广定位交接简报（Positioning Brief）',
    '',
    '> 产出：产品定位参谋｜供内容创作专家 / 渠道增长分析师直接衔接。',
    '',
    '---',
    '',
    '## 1. 目标与约束校准',
    '',
    '| 项目 | 内容 | 备注 |',
    '|---|---|---|',
    '| 预算红线 | CNY 200；建议 160 元投入试水，40 元留作机动 | 待负责人确认 |',
    '| 总体止损规则 | 单条内容发布后 72 小时有效点击 < 20 或留资 = 0 → 停止追加 | 有机分发 |',
    '',
    '### 1.1 受众痛点清单',
    '- 一天切了 17 个窗口：群聊讨论完，还得去网页再问一次 AI',
    '- [x] 已完成竞品对照边界声明',
    '- [ ] 待补齐真实留资截图证据 #证据',
    '',
    '```json title="brief"',
    '{"budget":200,"targetLeads":50,"unit":"CNY"}',
    '```',
    '',
    '$$',
    '\\text{单条留资成本} = \\frac{200}{50} = 4 \\text{ 元/条}',
    '$$',
    '',
  ].join('\n');

  const fullDoc = section.repeat(16);
  assert.ok(fullDoc.length >= 7000, `expected >= 7000 chars, got ${fullDoc.length}`);

  const startedAt = Date.now();
  // Step every 1 char through the first 1,500 chars and every 5 chars across the entire doc
  // to cover every partial heading `#`, `##`, fence ```` ``` ````, table pipe, and math token.
  for (let len = 1; len <= fullDoc.length; len += len <= 1500 ? 1 : 5) {
    const prefix = fullDoc.slice(0, len);
    const { stableText } = splitStreamingSmartFence(prefix, true);
    const blocks = parseMarkdownBlocks(stableText);
    assert.ok(Array.isArray(blocks));
  }
  const finalBlocks = parseMarkdownBlocks(fullDoc);
  const elapsedMs = Date.now() - startedAt;

  assert.ok(finalBlocks.length > 50);
  assert.ok(elapsedMs < 2000, `prefix stress test took too long: ${elapsedMs}ms`);
});
