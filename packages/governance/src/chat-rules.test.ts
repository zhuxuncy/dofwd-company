import assert from 'node:assert/strict';
import test from 'node:test';
import { parseChatMentionsAndCommand } from '@dofwd-company/contracts';

const HUMANS = [
  { userId: 'u-alice', displayName: '林晓' },
  { userId: 'u-bob', displayName: '周明' },
];

test('parseChatMentionsAndCommand keeps plain group messages free of AI triggers', () => {
  const plain = parseChatMentionsAndCommand('大家今天小红书数据看了吗？下午对一下。', HUMANS);
  assert.equal(plain.slashCommand, null);
  assert.deepEqual(plain.aiRoleKeys, []);
  assert.deepEqual(plain.humanUserIds, []);
  assert.deepEqual(plain.mentions, []);
});

test('parseChatMentionsAndCommand parses AI mentions by Chinese name or roleKey and human mentions', () => {
  const res = parseChatMentionsAndCommand('请 @role_a07 和 @role_a04 配合 @林晓 看下这个选题', HUMANS);
  assert.equal(res.slashCommand, null);
  assert.deepEqual(res.aiRoleKeys, ['role_a04', 'role_a07']);
  assert.deepEqual(res.humanUserIds, ['u-alice']);
  assert.equal(res.mentions.length, 3);
});

test('parseChatMentionsAndCommand parses slash commands and aliases cleanly', () => {
  const ideas = parseChatMentionsAndCommand('/策划选题 小红书种草方向', HUMANS);
  assert.equal(ideas.slashCommand?.key, 'ideas');
  assert.equal(ideas.commandArgs, '小红书种草方向');

  const task = parseChatMentionsAndCommand('/task @周明 补充落地页对比表', HUMANS);
  assert.equal(task.slashCommand?.key, 'task');
  assert.deepEqual(task.humanUserIds, ['u-bob']);
  assert.equal(task.commandArgs, '@周明 补充落地页对比表');

  const review = parseChatMentionsAndCommand('/review', HUMANS);
  assert.equal(review.slashCommand?.key, 'review');
  assert.equal(review.commandArgs, '');
});
