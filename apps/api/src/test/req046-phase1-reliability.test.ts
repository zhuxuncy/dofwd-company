import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isBrokenStructuredJson,
  parseDeliverablesFromModelText,
  parseStrictDeliverablesFromModelText,
} from '../services/marketing-ai.js';
import {
  buildStandardUtm,
  channelProhibitsExternalUtm,
} from '../services/campaign-relay.js';
import { boundGroupMessagesForContext } from '../services/chat-orchestrator.js';
import { selectOnDemandRoleSkills } from '../services/marketing-runner.js';

const BROKEN_FENCED_JSON = [
  '```json',
  '{',
  '  "titleOptions": [',
  '    "群里定完需求，别再切三个窗口了",',
  '  ],',
  '  "body": "3–13s（痛点）手指反复选中复制 |',
].join('\n');

test('REQ-046 Phase 1: broken or truncated JSON is strictly rejected and never leaks into body', () => {
  assert.equal(isBrokenStructuredJson(BROKEN_FENCED_JSON), true);
  assert.equal(isBrokenStructuredJson('{"titleOptions":["a"],"body":"b"}'), false);
  assert.equal(isBrokenStructuredJson('这是一段正常中文说明，不含 JSON 源码。'), false);

  const strict = parseStrictDeliverablesFromModelText({
    rawText: BROKEN_FENCED_JSON,
    format: 'short_video',
    title: 'Airumo 短视频',
    targetAudience: '小团队负责人',
    brief: '展示群聊与 AI 协同',
    evidenceCodes: ['EV-01'],
    profile: null,
  });
  assert.equal(strict.ok, false);
  if (!strict.ok) {
    assert.ok(strict.reason.includes('JSON'));
  }

  const fallback = parseDeliverablesFromModelText({
    rawText: BROKEN_FENCED_JSON,
    format: 'short_video',
    title: 'Airumo 短视频',
    targetAudience: '小团队负责人',
    brief: '展示群聊与 AI 协同',
    evidenceCodes: ['EV-01'],
    profile: null,
  });
  assert.equal(fallback.body.includes('```json'), false);
  assert.equal(fallback.body.includes('"titleOptions"'), false);

  const valid = parseStrictDeliverablesFromModelText({
    rawText: '```json\n{"titleOptions":["3秒看懂 Airumo"],"body":"这是一段完整的口播稿正文内容。","hashtags":["效率工具"],"ctaLabel":"免费体验"}\n```',
    format: 'short_video',
    title: 'Airumo 短视频',
    targetAudience: '小团队负责人',
    brief: '展示群聊与 AI 协同',
    evidenceCodes: [],
    profile: null,
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.body, '这是一段完整的口播稿正文内容。');
    assert.equal(valid.value.titleOptions[0], '3秒看懂 Airumo');
  }
});

test('REQ-046 Phase 1: channelProhibitsExternalUtm blocks external UTM on short video while keeping buildStandardUtm compatible', () => {
  assert.equal(channelProhibitsExternalUtm('video', 'short_video', 'manual_export'), true);
  assert.equal(channelProhibitsExternalUtm('douyin', 'short_video', 'manual_export'), true);
  assert.equal(channelProhibitsExternalUtm('视频号', 'short_post', 'manual_export'), true);
  assert.equal(channelProhibitsExternalUtm('xiaohongshu', 'xiaohongshu', 'manual_export'), false);
  assert.equal(channelProhibitsExternalUtm('landing', 'short_video', 'public_landing'), false);

  const utm = buildStandardUtm({
    enterpriseSlug: 'airumo',
    campaignSlug: 'demo-1',
    channel: 'xiaohongshu',
    adapterMode: 'manual_export',
    destinationUrl: null,
  });
  assert.equal(
    utm.utmUrl,
    '/p/airumo/demo-1?utm_source=xiaohongshu&utm_medium=manual_export&utm_campaign=demo-1',
  );
});

test('REQ-046 Phase 1: selectOnDemandRoleSkills caps full skills even on vague adjustment prompt', () => {
  const skills = Array.from({ length: 12 }, (_, idx) => ({
    id: `sk-${idx}`,
    enterpriseId: 'ent-1',
    skillKey: `skill-${idx}`,
    name: `技能 ${idx}`,
    roleKey: 'role_a04' as const,
    source: 'platform' as const,
    version: 1,
    enabled: true,
    defaultEnabled: true,
    triggerHint: `触发词 ${idx}`,
    instructions: `指令内容 ${idx}`,
    outputFormat: '',
    guardChecklist: [],
    skillMd: `---\nname: skill-${idx}\n---\n指令内容 ${idx}`,
    files: [],
    updatedAt: new Date().toISOString(),
  }));

  const selected = selectOnDemandRoleSkills(skills, {
    roleKey: 'role_a04',
    query: '我要调整',
  });
  assert.ok(selected.fullSkills.length <= 3, `expected <=3 full skills, got ${selected.fullSkills.length}`);
  assert.equal(selected.indexOnlySkills.length, 12 - selected.fullSkills.length);
});

test('REQ-046 Phase 1: boundGroupMessagesForContext preserves recent long script without truncating at 1000 chars', () => {
  const longScript = '【0-5s 开场】'.concat('痛点与画面描述'.repeat(260), '【42-47s CTA】立即免费体验');
  assert.ok(longScript.length > 1800);

  const olderLong = '早期消息'.repeat(400);
  const messages = [
    { sender: '成员', content: olderLong },
    { sender: '成员', content: '确认需求' },
    { sender: '成员', content: '继续' },
    { sender: '内容创作专家', content: longScript },
    { sender: '成员', content: '好的，按这个剧本生成短视频' },
  ];

  const lines = boundGroupMessagesForContext(messages);
  const olderLine = lines.find((l) => l.startsWith('成员: 早期消息'));
  const scriptLine = lines.find((l) => l.startsWith('内容创作专家: '));
  assert.ok(olderLine && olderLine.length <= 1010, 'older message should stay capped near 1000 chars');
  assert.ok(scriptLine && scriptLine.includes('【42-47s CTA】立即免费体验'), 'recent script must remain intact');
});
