import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeWebhookSignature,
  decryptChannelSecret,
  encryptChannelSecret,
  hashWebhookToken,
  maskChannelSecretHint,
  verifyWebhookSignature,
  verifyWebhookToken,
} from './channel-crypto.js';
import { parseChannelCsv } from './channel-csv.js';

const SECRET = 'unit-test-session-secret-0123456789abcdef';

test('channel AES-256-GCM envelope encrypts/decrypts and detects tampering', () => {
  const plaintext = 'x-bearer-token-super-secret-value';
  const envelope = encryptChannelSecret(plaintext, SECRET);
  assert.notEqual(envelope, plaintext);
  assert.equal(envelope.split(':').length, 3);
  assert.equal(decryptChannelSecret(envelope, SECRET), plaintext);

  const [iv, tag, data] = envelope.split(':');
  const tampered = `${iv}:${tag}:${data!.slice(0, -2)}${data!.endsWith('00') ? '11' : '00'}`;
  assert.throws(() => decryptChannelSecret(tampered, SECRET));
  assert.throws(() => decryptChannelSecret(envelope, 'wrong-secret'));
});

test('webhook HMAC-SHA256 signature and token verification reject invalid inputs', () => {
  const body = Buffer.from(JSON.stringify({ snapshots: [], contents: [] }), 'utf8');
  const secret = 'whsec_test_1234567890abcdef';
  const sig = computeWebhookSignature(body, secret);

  assert.equal(verifyWebhookSignature(body, secret, sig), true);
  assert.equal(verifyWebhookSignature(body, secret, `sha256=${sig}`), true);
  assert.equal(verifyWebhookSignature(body, secret, '0'.repeat(64)), false);
  assert.equal(verifyWebhookSignature(body, 'other-secret', sig), false);
  assert.equal(verifyWebhookSignature(Buffer.from('modified'), secret, sig), false);

  const tokenHash = hashWebhookToken(secret);
  assert.equal(verifyWebhookToken(secret, tokenHash), true);
  assert.equal(verifyWebhookToken('bad-token', tokenHash), false);
  assert.equal(maskChannelSecretHint('sk-1234567890abcdef'), 'sk-1••••cdef');
  assert.equal(maskChannelSecretHint('short'), '••••');
});

test('parseChannelCsv handles UTF-8 BOM, quoted commas, and bilingual snapshot headers', () => {
  const csv = [
    '\uFEFF日期,粉丝数,阅读量,点赞,收藏,评论,转发,导流点击',
    '2026-12-20,"1,250",8400,320,140,28,15,96',
    '2026/12/21,1290,9100,410,190,34,20,112',
  ].join('\r\n');
  const result = parseChannelCsv(csv);
  assert.equal(result.snapshots.length, 2);
  assert.equal(result.contents.length, 0);
  assert.deepEqual(result.snapshots[0], {
    snapshotDate: '2026-12-20',
    followers: 1250,
    views: 8400,
    likes: 320,
    bookmarks: 140,
    comments: 28,
    shares: 15,
    clicks: 96,
  });
  assert.equal(result.snapshots[1]?.snapshotDate, '2026-12-21');
});

test('parseChannelCsv handles content rows and rejects invalid input', () => {
  const csv = [
    '作品ID,标题,链接,发布时间,阅读量,点赞,收藏,评论,分享,点击',
    'xhs-001,"Airumo 实战, 效率翻倍",https://example.com/post/1,2026-12-22,5200,280,150,22,18,64',
  ].join('\n');
  const result = parseChannelCsv(csv);
  assert.equal(result.contents.length, 1);
  assert.equal(result.contents[0]?.externalContentId, 'xhs-001');
  assert.equal(result.contents[0]?.title, 'Airumo 实战, 效率翻倍');
  assert.equal(result.contents[0]?.views, 5200);

  assert.throws(() => parseChannelCsv('只有一行表头'));
  assert.throws(() => parseChannelCsv('未知列A,未知列B\n1,2'));
  assert.throws(() => parseChannelCsv('日期,阅读量\n2026-12-20,abc'));

  // Combined multi-section CSV (snapshots + contents separated by blank line)
  const combined = [
    '日期,粉丝数,阅读量,点赞,收藏,评论,转发,导流点击',
    '2026-12-22,1280,8600,420,210,36,24,118',
    '',
    '作品ID,标题,阅读量,点赞,收藏,评论,分享,点击',
    'xhs-002,多段 CSV 测试,3200,150,80,12,9,40',
  ].join('\n');
  const parsedCombined = parseChannelCsv(combined);
  assert.equal(parsedCombined.snapshots.length, 1);
  assert.equal(parsedCombined.contents.length, 1);
  assert.equal(parsedCombined.contents[0]?.externalContentId, 'xhs-002');
});
