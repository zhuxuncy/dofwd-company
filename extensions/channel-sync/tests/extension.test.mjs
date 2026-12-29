import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  extractXhsReportedNoteCount,
  formatSyncSummary,
  normalizeBilibiliArchives,
  normalizeBilibiliFans,
  normalizeDouyinVideos,
  normalizeWechatOaSummary,
  normalizeXFollowerText,
  normalizeXhsFanHistory,
  normalizeXhsNotes,
  parseMetricCount,
} from '../src/collectors.js';
import {
  buildOriginPermissionPattern,
  buildSyncPayload,
  parsePairingConfig,
  pingBinding,
  pushSyncData,
  signPayloadHmacSha256,
} from '../src/protocol.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

test('manifest.json is valid MV3 and strictly omits cookies permission', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(!manifest.permissions.includes('cookies'), 'cookies permission must never be requested');
  assert.ok(!(manifest.optional_permissions || []).includes('cookies'));
  assert.ok(manifest.optional_host_permissions.includes('https://*/*'));
  assert.ok(manifest.optional_host_permissions.includes('http://*/*'));
  assert.equal(manifest.background.type, 'module');
  for (const s of ['16', '48', '128']) {
    assert.ok(fs.existsSync(path.join(EXT_ROOT, manifest.icons[s])), `missing icon ${s}`);
  }
});

test('parsePairingConfig validates protocol v1 and rejects malformed configs', () => {
  const good = parsePairingConfig(
    JSON.stringify({
      protocolVersion: 1,
      platform: 'xiaohongshu',
      accountName: 'Airumo 官方小红书',
      endpoint: 'http://127.0.0.1:5190/api/webhooks/channels/11111111-1111-1111-1111-111111111111',
      pingEndpoint: 'http://127.0.0.1:5190/api/webhooks/channels/11111111-1111-1111-1111-111111111111/ping',
      token: 'a'.repeat(32),
    }),
  );
  assert.equal(good.platform, 'xiaohongshu');
  assert.equal(good.accountId, '11111111-1111-1111-1111-111111111111');

  assert.equal(
    buildOriginPermissionPattern('http://192.168.0.104:5190/api/webhooks/channels/abc'),
    'http://192.168.0.104/*',
  );
  assert.equal(
    buildOriginPermissionPattern('https://company.example.com:8443/api/webhooks/channels/abc'),
    'https://company.example.com/*',
  );
  assert.throws(() => buildOriginPermissionPattern('not-a-url'));

  assert.throws(() => parsePairingConfig('not-json'));
  assert.throws(() => parsePairingConfig({ protocolVersion: 2, platform: 'xiaohongshu', token: 'a'.repeat(32) }));
  assert.throws(() =>
    parsePairingConfig({
      protocolVersion: 1,
      platform: 'unknown_platform',
      accountName: 'x',
      endpoint: 'http://127.0.0.1:3200/api/webhooks/channels/abc',
      token: 'a'.repeat(32),
    }),
  );
});

test('signPayloadHmacSha256 matches Node crypto HMAC and buildSyncPayload strips cookies/HTML', async () => {
  const secret = 'test-secret-0123456789abcdef';
  const body = '{"hello":"world"}';
  const webCryptoSig = await signPayloadHmacSha256(body, secret);
  const nodeSig = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  assert.equal(webCryptoSig, nodeSig);

  const sanitized = buildSyncPayload({
    platform: 'xiaohongshu',
    pageHost: 'creator.xiaohongshu.com',
    submissionId: 'ext-test-1',
    snapshots: [
      {
        snapshotDate: '2026-12-25',
        followers: 1200.6,
        views: -5,
        likes: 100,
        bookmarks: 50,
        comments: 10,
        shares: 5,
        clicks: 20,
        cookie: 'SECRET_COOKIE_SHOULD_BE_STRIPPED',
        rawHtml: '<div>strip me</div>',
      },
    ],
    contents: [
      {
        externalContentId: 'note-1',
        title: '测试笔记',
        contentUrl: 'javascript:alert(1)',
        views: 3000,
        cookie: 'NEVER_LEAK',
      },
    ],
  });
  assert.equal(sanitized.snapshots[0].followers, 1201);
  assert.equal(sanitized.snapshots[0].views, 0);
  assert.equal(sanitized.snapshots[0].cookie, undefined);
  assert.equal(sanitized.snapshots[0].rawHtml, undefined);
  assert.equal(sanitized.contents[0].contentUrl, null);
  assert.equal(sanitized.contents[0].cookie, undefined);
});

test('5-platform metric parsers and fail-fast guards work accurately', () => {
  assert.equal(parseMetricCount('1,280'), 1280);
  assert.equal(parseMetricCount('1.5万'), 15000);
  assert.equal(parseMetricCount('2.4k'), 2400);
  assert.equal(parseMetricCount('abc'), null);

  const xhsFans = normalizeXhsFanHistory(
    { data: { thirty: { fans_count: 1300, fans_list: [{ date: '2026-12-24', count: 1280 }] } } },
    '2026-12-25',
  );
  assert.equal(xhsFans.length, 2);
  assert.equal(xhsFans[0].followers, 1280);
  assert.equal(xhsFans[1].followers, 1300);

  const xhsNotes = normalizeXhsNotes([
    { id: 'abc123', title: '公开笔记', unpublished: false, time: '2026-12-24 10:30', stats: ['1.2万', '45', '320', '180', '22'] },
    { id: 'draft999', title: '草稿跳过', unpublished: true, stats: [] },
  ]);
  assert.equal(xhsNotes.length, 1);
  assert.equal(xhsNotes[0].views, 12000);
  assert.throws(() => normalizeXhsNotes([{ id: '', title: 'bad', stats: [] }]));

  // En-dash dates & friend-only visibility notes
  assert.equal(extractXhsReportedNoteCount('全部 1 已发布 审核中 未通过'), 1);
  assert.equal(extractXhsReportedNoteCount('全部 0 暂无笔记'), 0);
  const xhsEnDash = normalizeXhsNotes([
    {
      id: '6b3334fd000000001b029e78',
      title: '没有自己的Agent? 4步挑个能用的',
      unpublished: false,
      time: '2026–12–29 12:20',
      stats: ['4', '0', '0', '0', '0'],
    },
  ]);
  assert.equal(xhsEnDash.length, 1);
  assert.equal(xhsEnDash[0].views, 4);
  assert.equal(xhsEnDash[0].publishedAt, '2026-12-29T04:20:00.000Z');
  assert.equal(
    formatSyncSummary({
      snapshots: [{ snapshotDate: '2026-12-29', followers: 0 }],
      snapshotsUpserted: 31,
      contents: xhsEnDash,
      contentsUpserted: 1,
      deduplicated: false,
    }),
    '粉丝 0（31 天快照）· 作品 1 条',
  );

  const dy = normalizeDouyinVideos([
    {
      aweme_id: '7400001',
      item_title: '抖音短视频',
      publish_time: 1730000000,
      status: { in_reviewing: false },
      statistics: { play_count: 8800, digg_count: 340, comment_count: 18, collect_count: 95, share_count: 12 },
    },
    { aweme_id: '7400002', item_title: '审核中跳过', status: { in_reviewing: true }, statistics: { play_count: 0 } },
  ]);
  assert.equal(dy.length, 1);
  assert.equal(dy[0].views, 8800);

  const biliFans = normalizeBilibiliFans(
    { data: { total_fans: 500, incr_fans: 10 } },
    {
      data: {
        tendency: [
          { date_key: Math.floor(new Date('2026-12-24T12:00:00Z').getTime() / 1000), total_inc: 15 },
          { date_key: Math.floor(new Date('2026-12-23T12:00:00Z').getTime() / 1000), total_inc: 5 },
        ],
      },
    },
    '2026-12-25',
  );
  assert.equal(biliFans.find((s) => s.snapshotDate === '2026-12-25').followers, 500);
  assert.equal(biliFans.find((s) => s.snapshotDate === '2026-12-24').followers, 490);
  assert.equal(biliFans.find((s) => s.snapshotDate === '2026-12-23').followers, 475);

  assert.throws(() => normalizeBilibiliArchives({ code: -101 }), /未登录/);
  const biliArc = normalizeBilibiliArchives({
    code: 0,
    data: {
      arc_audits: [
        {
          Archive: { bvid: 'BV1xx411c7mD', title: 'B站演示视频', pubdate: 1730000000, state: 0 },
          stat: { view: 6600, like: 280, reply: 32, favorite: 190, share: 41 },
        },
      ],
    },
  });
  assert.equal(biliArc.length, 1);
  assert.equal(biliArc[0].externalContentId, 'BV1xx411c7mD');

  const xSnap = normalizeXFollowerText('1.2K Followers', '2026-12-25');
  assert.equal(xSnap[0].followers, 1200);

  const wx = normalizeWechatOaSummary({ followers: '2,340', articles: [] }, '2026-12-25');
  assert.equal(wx.snapshots[0].followers, 2340);
  assert.throws(() => normalizeWechatOaSummary({ followers: null }));
});

test('pingBinding and pushSyncData send signed headers and parse receipts', async () => {
  const seen = [];
  const mockFetch = async (url, init) => {
    seen.push({ url, init });
    if (init.method === 'GET') {
      return new Response(
        JSON.stringify({ ok: true, protocolVersion: 1, enterprise: { id: 'e1', name: 'Airumo' }, account: { id: 'a1', displayName: '主号', platform: 'xiaohongshu' } }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({ ok: true, deduplicated: false, snapshotsUpserted: 1, contentsUpserted: 0 }),
      { status: 200 },
    );
  };
  const binding = parsePairingConfig({
    protocolVersion: 1,
    platform: 'xiaohongshu',
    accountName: '主号',
    endpoint: 'http://127.0.0.1:3200/api/webhooks/channels/11111111-1111-1111-1111-111111111111',
    token: 'b'.repeat(32),
  });
  const ping = await pingBinding(binding, mockFetch);
  assert.equal(ping.account.id, 'a1');
  assert.ok(seen[0].init.headers['x-channel-webhook-signature'].startsWith('sha256='));

  const payload = buildSyncPayload({
    platform: 'xiaohongshu',
    pageHost: 'creator.xiaohongshu.com',
    submissionId: 'sub-1',
    snapshots: [{ snapshotDate: '2026-12-25', followers: 100 }],
  });
  const receipt = await pushSyncData(binding, payload, mockFetch);
  assert.equal(receipt.snapshotsUpserted, 1);
  assert.ok(seen[1].init.headers['x-channel-webhook-signature'].startsWith('sha256='));
});
