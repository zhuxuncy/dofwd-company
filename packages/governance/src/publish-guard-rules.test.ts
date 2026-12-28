import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildStandardUtmUrl,
  evaluatePublishGuardrails,
  inferGuardrailPlatform,
} from './publish-guard-rules.js';

test('inferGuardrailPlatform maps formats and channels cleanly', () => {
  assert.equal(inferGuardrailPlatform('xiaohongshu', 'social'), 'xiaohongshu');
  assert.equal(inferGuardrailPlatform('short_video', 'douyin'), 'douyin');
  assert.equal(inferGuardrailPlatform(null, 'bilibili'), 'bilibili');
  assert.equal(inferGuardrailPlatform('short_post', 'x'), 'x');
  assert.equal(inferGuardrailPlatform('wechat_article', 'wechat_oa'), 'wechat_article');
});

test('xiaohongshu blocks title >20 chars, external URLs, and hard traffic diversion', () => {
  const report = evaluatePublishGuardrails({
    contentFormat: 'xiaohongshu',
    title: '这是一个非常非常非常长绝对超过二十个字的小红书笔记标题示例',
    body: '详情见 https://example.com/demo 或者直接私信我领取资料，全网第一好用！',
    coverAspectRatio: '16:9',
    xhsOverseasModelGuardEnabled: false,
  });

  assert.equal(report.ok, false);
  assert.equal(report.blockingCount, 3);
  const ids = new Set(report.issues.map((i) => i.id));
  assert.ok(ids.has('xhs_title_length'));
  assert.ok(ids.has('xhs_external_url'));
  assert.ok(ids.has('xhs_hard_diversion'));
  assert.ok(ids.has('xhs_cover_ratio'));
  assert.ok(ids.has('xhs_sensitive_claims'));
  assert.ok(!ids.has('xhs_overseas_model_name'));
});

test('xiaohongshu overseas model warning honors enterprise toggle (default off)', () => {
  const base = {
    contentFormat: 'xiaohongshu',
    title: '工作台实测对比',
    body: '我们对比了 Claude 与 GPT-4 在群聊总结上的响应速度。',
    coverAspectRatio: '3:4',
  };

  const disabled = evaluatePublishGuardrails({ ...base, xhsOverseasModelGuardEnabled: false });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.warningCount, 0);

  const enabled = evaluatePublishGuardrails({ ...base, xhsOverseasModelGuardEnabled: true });
  assert.equal(enabled.ok, true);
  assert.equal(enabled.warningCount, 1);
  assert.equal(enabled.issues[0]?.id, 'xhs_overseas_model_name');
  assert.equal(enabled.issues[0]?.severity, 'warning');
});

test('douyin blocks title >30 chars and >5 unique hashtags, warns on faststart', () => {
  const report = evaluatePublishGuardrails({
    contentFormat: 'short_video',
    channel: 'douyin',
    title: '这条抖音视频标题故意写得非常非常长明显超过了三十个字符的上限测试用',
    body: '一起看看效率提升 #效率 #AI #办公 #协作 #工具 #效率',
    hashtags: ['产品', '团队'],
    hasVideoAsset: true,
    coverAspectRatio: '16:9',
  });

  assert.equal(report.ok, false);
  const ids = new Set(report.issues.map((i) => i.id));
  assert.ok(ids.has('dy_title_length'));
  assert.ok(ids.has('dy_hashtag_limit'));
  assert.ok(ids.has('dy_cover_ratio'));
  assert.ok(ids.has('dy_video_faststart'));
});

test('bilibili/x/wechat warn on missing utm_campaign and build standard URL', () => {
  const report = evaluatePublishGuardrails({
    contentFormat: 'wechat_article',
    channel: 'wechat_oa',
    slug: 'launch-q1',
    title: '新品发布复盘',
    body: '体验入口在文末。',
    destinationUrl: 'https://airumo.cn/zh/',
    coverAspectRatio: '16:9',
  });

  assert.equal(report.ok, true);
  assert.equal(report.blockingCount, 0);
  assert.equal(report.issues[0]?.id, 'utm_campaign_missing');
  assert.equal(
    report.suggestedUtmUrl,
    'https://airumo.cn/zh/?utm_source=wechat_article&utm_medium=organic&utm_campaign=launch-q1',
  );

  const alreadyTagged = evaluatePublishGuardrails({
    contentFormat: 'bilibili',
    channel: 'bilibili',
    slug: 'bili-demo',
    title: 'B站实测',
    body: '查看 https://airumo.cn/zh/?utm_campaign=bili-demo',
    coverAspectRatio: '16:9',
  });
  assert.equal(alreadyTagged.warningCount, 0);
  assert.equal(buildStandardUtmUrl('/p/acme/launch', 'x', 'launch'), '/p/acme/launch?utm_source=x&utm_medium=organic&utm_campaign=launch');
});
