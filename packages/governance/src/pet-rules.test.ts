import assert from 'node:assert/strict';
import test from 'node:test';
import { decryptPetSecret, encryptPetSecret, maskPetSecretHint } from './pet-crypto.js';
import {
  assertSafeExternalHttpUrl,
  BUILTIN_WALLE_PACK_MANIFEST,
  classifyBalanceTier,
  computeTodoReminderIntervalMs,
  formatPetNotification,
  isTodoReminderDue,
  pickWeightedClip,
} from './pet-rules.js';

test('pickWeightedClip respects weights and avoids consecutive repeats', () => {
  const clips = BUILTIN_WALLE_PACK_MANIFEST.animations.idle;
  const picked = pickWeightedClip(clips, clips[0]!.id, () => 0.1);
  assert.ok(picked);
  assert.notEqual(picked.id, clips[0]!.id);
  assert.equal(pickWeightedClip([], null), null);
  assert.equal(pickWeightedClip([clips[0]!], clips[0]!.id)?.id, clips[0]!.id);
});

test('computeTodoReminderIntervalMs tightens reminders near deadline', () => {
  const now = new Date('2026-12-28T12:00:00Z');
  const min = 60_000;
  assert.equal(computeTodoReminderIntervalMs(new Date(now.getTime() + 10 * min), now), 5 * min);
  assert.equal(computeTodoReminderIntervalMs(new Date(now.getTime() - 5 * min), now), 5 * min);
  assert.equal(computeTodoReminderIntervalMs(new Date(now.getTime() + 90 * min), now), 15 * min);
  assert.equal(computeTodoReminderIntervalMs(new Date(now.getTime() + 4 * 60 * min), now), 45 * min);
  assert.equal(computeTodoReminderIntervalMs(new Date(now.getTime() + 12 * 60 * min), now), 120 * min);
  assert.equal(computeTodoReminderIntervalMs(new Date(now.getTime() + 48 * 60 * min), now), 360 * min);
  assert.equal(isTodoReminderDue(new Date(now.getTime() + 30 * min), null, now), true);
  assert.equal(isTodoReminderDue(new Date(now.getTime() + 48 * 60 * min), null, now), false);
});

test('classifyBalanceTier distinguishes abundant, healthy, low, critical', () => {
  const thresholds = { lowRatio: 0.25, criticalRatio: 0.1, lowAmount: 20, criticalAmount: 5 };
  assert.equal(classifyBalanceTier({ remainingRatio: 0.8, remainingAmount: 80, thresholds }), 'abundant');
  assert.equal(classifyBalanceTier({ remainingRatio: 0.4, remainingAmount: 40, thresholds }), 'healthy');
  assert.equal(classifyBalanceTier({ remainingRatio: 0.2, remainingAmount: 40, thresholds }), 'low');
  assert.equal(classifyBalanceTier({ remainingRatio: 0.5, remainingAmount: 4, thresholds }), 'critical');
  assert.equal(classifyBalanceTier({ remainingRatio: null, remainingAmount: null, thresholds }), 'unknown');
});

test('formatPetNotification formats title fallback, short sentence extension, and prefixes', () => {
  const completed = formatPetNotification({
    kind: 'completed',
    sessionName: '小红书图文策划',
    eventName: '任务完成',
    content: '搞定啦。我已经为你生成了 4 张高清卡片和完整文案，点击查看。后续还可以继续调整。',
  });
  assert.equal(completed.title, '小红书图文策划');
  assert.match(completed.body, /^搞定啦。 我已经为你生成了/);

  const approval = formatPetNotification({
    kind: 'approval',
    eventName: '审批请求',
    content: '更新产品基线',
  });
  assert.equal(approval.title, '审批请求');
  assert.equal(approval.body, '需要批准：更新产品基线');

  const question = formatPetNotification({
    kind: 'question',
    eventName: '提问',
    content: '目标人群选哪个？',
  });
  assert.equal(question.body, '待回答：目标人群选哪个？');
});

test('assertSafeExternalHttpUrl blocks private and loopback addresses', () => {
  assert.equal(assertSafeExternalHttpUrl('https://api.deepseek.com/user/balance').hostname, 'api.deepseek.com');
  assert.throws(() => assertSafeExternalHttpUrl('http://127.0.0.1:3200/health'));
  assert.throws(() => assertSafeExternalHttpUrl('http://localhost:8080'));
  assert.throws(() => assertSafeExternalHttpUrl('http://192.168.1.1/api'));
  assert.throws(() => assertSafeExternalHttpUrl('http://169.254.169.254/latest/meta-data'));
  assert.throws(() => assertSafeExternalHttpUrl('file:///etc/passwd'));
});

test('pet-crypto round-trips AES-256-GCM envelope and masks hints', () => {
  const secret = 'test-session-secret-0123456789abcdef';
  const apiKey = 'sk-example-secret-1234567890';
  const env = encryptPetSecret(apiKey, secret);
  assert.notEqual(env, apiKey);
  assert.equal(decryptPetSecret(env, secret), apiKey);
  assert.equal(maskPetSecretHint(apiKey), 'sk-e••••7890');
  assert.equal(maskPetSecretHint('short'), '••••');
});
