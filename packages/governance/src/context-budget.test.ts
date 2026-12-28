import assert from 'node:assert/strict';
import test from 'node:test';
import { DomainError, OFFICIAL_SKILLS } from '@dofwd-company/contracts';
import {
  allocateContextBudget,
  extractCjkSearchTerms,
  grepTextBlocks,
  readTextSlice,
  scoreTextRelevance,
  selectOnDemandSkills,
  summarizeStructuredText,
} from './context-budget.js';

test('summarizeStructuredText returns short text untouched and preserves structure on long text', () => {
  const short = '# 简短标题\n\n核心结论一行说明。';
  const untouched = summarizeStructuredText(short, 2600);
  assert.equal(untouched.truncated, false);
  assert.equal(untouched.digest, short);
  assert.equal(untouched.totalChars, short.length);
  assert.deepEqual(untouched.headings, ['# 简短标题']);

  const longDoc = [
    '# 季度推广复盘总览',
    '核心结论：小红书 3:4 痛点对比卡片的互动率明显高于纯文字笔记，本轮优先放量图文轮播。',
    '背景说明：'.padEnd(900, '用于补充本次测试的时间窗与受众分层上下文。'),
    '## 渠道数据对比',
    '| 渠道 | 曝光 | 互动率 | 成本 |',
    '| --- | --- | --- | --- |',
    '| 小红书 | 12400 | 6.8% | CNY 120 |',
    '| 知乎 | 8600 | 4.2% | CNY 95 |',
    '- 核心证据 EV-12：转化提升 28.5%，数据来自官方看板 7 天同龄切片。',
    '详述段落：'.padEnd(1800, '这一段展开描述实验细节、封面配色微调和评论区置顶钩子观察。'),
    '## 合规守门与待补清单',
    '- [ ] 禁止使用“第一 / 保证 / 100%”等绝对化承诺词',
    '- [ ] 待补充最新实测截图证据 EV-19',
  ].join('\n');

  const compressed = summarizeStructuredText(longDoc, 900);
  assert.equal(compressed.truncated, true);
  assert.equal(compressed.totalChars, longDoc.length);
  assert.ok(compressed.digest.length <= 900, `digest length ${compressed.digest.length} exceeded 900`);
  assert.ok(compressed.headings.includes('# 季度推广复盘总览'));
  assert.ok(compressed.headings.includes('## 渠道数据对比'));
  assert.ok(compressed.headings.includes('## 合规守门与待补清单'));
  assert.match(compressed.digest, /核心结论：小红书/);
  assert.match(compressed.digest, /小红书 \| 12400 \| 6\.8%/);
  assert.match(compressed.digest, /禁止使用“第一 \/ 保证 \/ 100%”/);
  assert.match(compressed.digest, /EV-19/);
});

test('readTextSlice clamps offset and maxChars safely and paginates large documents', () => {
  const doc = 'A'.repeat(10000) + 'B'.repeat(10000);
  const page1 = readTextSlice(doc, -50, 8000, 16000);
  assert.equal(page1.offsetChars, 0);
  assert.equal(page1.nextOffsetChars, 8000);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.totalChars, 20000);
  assert.equal(page1.text.length, 8000);

  const page2 = readTextSlice(doc, page1.nextOffsetChars!, 50000, 16000);
  assert.equal(page2.offsetChars, 8000);
  assert.equal(page2.text.length, 12000);
  assert.equal(page2.hasMore, false);
  assert.equal(page2.nextOffsetChars, null);

  const tiny = readTextSlice(doc, 0, 0, 16000);
  assert.equal(tiny.text.length, 1);
  assert.equal(tiny.hasMore, true);

  const beyond = readTextSlice(doc, 999999, 100, 16000);
  assert.equal(beyond.offsetChars, 20000);
  assert.equal(beyond.text, '');
  assert.equal(beyond.hasMore, false);
  assert.equal(beyond.nextOffsetChars, null);
});

test('extractCjkSearchTerms and scoreTextRelevance handle exact, ASCII, and CJK 2-gram fallback', () => {
  const terms = extractCjkSearchTerms('小红书 3:4 Card 排版');
  assert.ok(terms.includes('小红'));
  assert.ok(terms.includes('红书'));
  assert.ok(terms.includes('card'));
  assert.ok(terms.includes('排版'));

  const exact = scoreTextRelevance('小红书封面', '小红书封面设计规范：3:4 竖版');
  const fuzzy = scoreTextRelevance('小红书封面', '小红书种草笔记高点击封面文案指南');
  const unrelated = scoreTextRelevance('小红书封面', '财务报销流程与发票抬头规范');

  assert.ok(exact >= 0.85 && exact <= 1);
  assert.ok(fuzzy > 0 && fuzzy < exact);
  assert.equal(unrelated, 0);
  assert.equal(scoreTextRelevance('', 'abc'), 0);
  assert.equal(scoreTextRelevance('abc', ''), 0);
});

test('grepTextBlocks supports literal exact grep, Chinese 2-gram fallback, and safe regex', () => {
  const blocks = [
    {
      id: 'ev-1',
      scope: 'evidence',
      title: '小红书实测数据',
      text: '第 1 行：说明背景。\n第 2 行：小红书 3:4 高清卡片互动率提升 28.5%。\n第 3 行：编号 EV-2026-01。',
    },
    {
      id: 'kb-1',
      scope: 'knowledge',
      title: '知乎客观评测模板',
      text: '开头 3 行直接给结论与适用边界。\n使用客观维度对比表，不拉踩竞品。',
    },
  ];

  // Literal exact match
  const exact = grepTextBlocks(blocks, { query: '互动率提升', maxMatches: 5, snippetRadius: 30 });
  assert.equal(exact.length, 1);
  assert.equal(exact[0]!.id, 'ev-1');
  assert.equal(exact[0]!.matchMode, 'exact');
  assert.equal(exact[0]!.matchCount, 1);
  assert.equal(exact[0]!.snippets[0]!.line, 2);

  // Chinese 2-gram fallback when literal substring yields zero hits
  const fallback = grepTextBlocks(blocks, { query: '小红书种草卡片' });
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0]!.id, 'ev-1');
  assert.equal(fallback[0]!.matchMode, 'fuzzy_2gram');

  // Safe regex match
  const regexHits = grepTextBlocks(blocks, { query: 'EV-\\d{4}-\\d{2}', regex: true });
  assert.equal(regexHits.length, 1);
  assert.equal(regexHits[0]!.matchMode, 'regex');
  assert.equal(regexHits[0]!.snippets[0]!.line, 3);

  // Zero-width regex should terminate safely
  const zeroWidth = grepTextBlocks(blocks, { query: '^', regex: true, maxMatches: 2 });
  assert.equal(zeroWidth.length, 2);
});

test('grepTextBlocks rejects ReDoS nested quantifiers and overlong regex patterns', () => {
  const blocks = [{ id: 'a', scope: 'knowledge', title: 't', text: 'aaaaaaaaaaaa' }];

  for (const dangerous of ['(.+)+', '(a*)*', '((a+))+', '(a{2,})+', '(a|b*)+', 'a'.repeat(121)]) {
    assert.throws(
      () => grepTextBlocks(blocks, { query: dangerous, regex: true }),
      (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
      `expected VALIDATION_ERROR for pattern: ${dangerous}`,
    );
  }
});

test('selectOnDemandSkills narrows 13 role_a04 skills to Top 3 full + 10 index-only', () => {
  const roleContentSkills = OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a04').map((s) => ({
    skillKey: s.skillKey,
    roleKey: s.roleKey,
    name: s.name,
    description: s.triggerHint + ' — 这是一段补充说明，用于检验索引摘要严格截断到 90 字符以内，避免污染常驻提示词预算。',
    instructions: s.instructions,
  }));
  assert.equal(roleContentSkills.length, 13);

  const selected = selectOnDemandSkills(roleContentSkills, {
    roleKey: 'role_a04',
    query: '帮我写一篇小红书种草图文并设计多页高清卡片',
    channel: 'xiaohongshu',
    mediaMode: 'graphic',
  });

  assert.equal(selected.fullSkills.length, 3);
  assert.equal(selected.indexOnlySkills.length, 10);
  const fullKeys = selected.fullSkills.map((s) => s.skillKey);
  assert.ok(fullKeys.includes('content.xiaohongshu_note'), `expected xiaohongshu_note in ${fullKeys}`);
  assert.ok(fullKeys.includes('content.social_card_design'), `expected social_card_design in ${fullKeys}`);
  for (const entry of selected.indexOnlySkills) {
    assert.ok(entry.description.length <= 90, `index description too long: ${entry.description.length}`);
  }

  // Video routing selects video skills instead of social card design
  const videoSelected = selectOnDemandSkills(roleContentSkills, {
    roleKey: 'role_a04',
    query: '做一个 60 秒抖音口播短视频分镜脚本并准备配音剪辑',
    channel: 'douyin',
    mediaMode: 'video',
  });
  const videoKeys = videoSelected.fullSkills.map((s) => s.skillKey);
  assert.ok(videoKeys.includes('content.short_video_script'), `expected short_video_script in ${videoKeys}`);
  assert.ok(videoKeys.includes('content.video_production'), `expected video_production in ${videoKeys}`);

  // Explicitly pinned compliance skill is always included even if maxFullSkills is small
  const pinnedSelected = selectOnDemandSkills(roleContentSkills, {
    roleKey: 'role_a04',
    query: '知乎深度回答',
    channel: 'zhihu',
    maxFullSkills: 2,
    pinnedSkillKeys: ['content.compliance_self_check'],
  });
  assert.equal(pinnedSelected.fullSkills.length, 2);
  assert.ok(pinnedSelected.fullSkills.some((s) => s.skillKey === 'content.compliance_self_check'));
  assert.ok(pinnedSelected.fullSkills.some((s) => s.skillKey === 'content.zhihu_answer'));
});

test('allocateContextBudget redistributes unused slack and honors per-section maxChars', () => {
  const longSection = [
    '# 长文档',
    '开头摘要结论：保留重要结构。',
    '| 指标 | 数值 |',
    '| 曝光 | 9999 |',
    '正文展开：'.padEnd(2500, '重复详细说明信息。'),
    '## 守门清单',
    '- [ ] 不得越权访问私有空间',
  ].join('\n');

  const allocated = allocateContextBudget(
    [
      { key: 'empty', weight: 20, content: '' },
      { key: 'short', weight: 30, content: '简短核心信息（仅 20 字）。' },
      { key: 'capped', weight: 20, content: 'C'.repeat(1200), maxChars: 300 },
      { key: 'long', weight: 30, content: longSection, required: true },
    ],
    2000,
  );

  assert.equal(allocated.budgetChars, 2000);
  assert.ok(allocated.totalChars <= 2000, `totalChars ${allocated.totalChars} exceeded 2000`);
  assert.equal(allocated.sections.empty!.truncated, false);
  assert.equal(allocated.sections.short!.truncated, false);
  assert.equal(allocated.sections.capped!.truncated, true);
  assert.ok(allocated.sections.capped!.text.length <= 300);
  // Slack from empty/short/capped must flow to `long` so it gets far more than its raw 30% (600 chars)
  assert.ok(
    allocated.sections.long!.text.length > 1100,
    `expected long section to receive slack (>1100 chars), got ${allocated.sections.long!.text.length}`,
  );
  assert.match(allocated.sections.long!.text, /不得越权访问私有空间/);
  assert.deepEqual(allocated.truncatedKeys.sort(), ['capped', 'long']);
});

test('allocateContextBudget redistributes slack proportionally across multiple overflowing sections', () => {
  const multi = allocateContextBudget(
    [
      { key: 'a', weight: 50, content: 'A'.repeat(10) },
      { key: 'b', weight: 49, content: 'B'.repeat(2000) },
      { key: 'c', weight: 1, content: 'C'.repeat(2000) },
    ],
    1000,
  );

  assert.equal(multi.sections.a!.text.length, 10);
  assert.equal(multi.sections.a!.truncated, false);
  // Freed slack (490 chars from `a`) must distribute 49:1 between `b` and `c`, not dump onto `c`.
  assert.ok(
    multi.sections.b!.text.length >= 960,
    `expected b (weight 49) to receive ~970 chars, got ${multi.sections.b!.text.length}`,
  );
  assert.ok(
    multi.sections.c!.text.length <= 25,
    `expected c (weight 1) to receive ~19-20 chars, got ${multi.sections.c!.text.length}`,
  );
  assert.ok(multi.totalChars <= 1000);
});
