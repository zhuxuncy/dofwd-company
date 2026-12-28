import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { performSafeOutboundHttpsRequest, resolveOutboundProxyUrl } from './outbound-https.js';
import { extractReadableWebpage, fetchSafePublicWebpage } from './safe-web-fetch.js';

test('extractReadableWebpage extracts title, meta description, headings and strips scripts/styles', () => {
  const html = `
    <!doctype html>
    <html lang="zh">
      <head>
        <title>Airumo &amp; AI 更新日志</title>
        <meta name="description" content="连接联系人、群聊与 AI" />
        <style>.hidden { display: none; }</style>
        <script>console.log("secret");</script>
      </head>
      <body>
        <h1>最新版本 v2.0</h1>
        <p>支持桌面端与 Web 端同步。</p>
        <ul><li>功能 A</li><li>功能 B</li></ul>
      </body>
    </html>
  `;
  const result = extractReadableWebpage(html);
  assert.equal(result.title, 'Airumo & AI 更新日志');
  assert.equal(result.description, '连接联系人、群聊与 AI');
  assert.ok(result.text.includes('最新版本 v2.0'));
  assert.ok(result.text.includes('支持桌面端与 Web 端同步。'));
  assert.ok(result.text.includes('- 功能 A'));
  assert.ok(!result.text.includes('console.log'));
  assert.ok(!result.text.includes('display: none'));
});

test('fetchSafePublicWebpage blocks http, localhost, internal hostnames, and private DNS resolutions', async () => {
  const blockedUrls = [
    'http://example.com/',
    'https://localhost/secret',
    'https://127.0.0.1/admin',
    'https://host.docker.internal:3202/v1/models',
    'https://metadata.local/latest',
    'https://198.18.0.239/',
  ];
  for (const url of blockedUrls) {
    await assert.rejects(
      () => fetchSafePublicWebpage(url, { allowTunFakeIp: true, proxyUrl: null }),
      (err: unknown) => err instanceof Error,
      `expected ${url} to be blocked`,
    );
  }

  for (const privateIp of ['10.0.0.1', '169.254.169.254', '192.168.1.2', '::1']) {
    await assert.rejects(
      () =>
        fetchSafePublicWebpage('https://public.example.com/news', {
          allowTunFakeIp: true,
          proxyUrl: null,
          lookup: async () => [{ address: privateIp, family: privateIp.includes(':') ? 6 : 4 }],
        }),
      /不允许|内网|本地|保留|公网/,
      `expected DNS -> ${privateIp} to be blocked`,
    );
  }

  // With allowTunFakeIp disabled, DNS -> 198.18.0.239 must also be blocked.
  await assert.rejects(
    () =>
      fetchSafePublicWebpage('https://dify.ai/', {
        allowTunFakeIp: false,
        proxyUrl: null,
        lookup: async () => [{ address: '198.18.1.13', family: 4 }],
      }),
    /不允许|内网|本地|保留|公网/,
  );
});

test('resolveOutboundProxyUrl respects precedence and explicit null disable', () => {
  assert.equal(resolveOutboundProxyUrl(null, { HTTPS_PROXY: 'http://127.0.0.1:7890' }), null);
  assert.equal(
    resolveOutboundProxyUrl(undefined, {
      DOFWD_COMPANY_OUTBOUND_PROXY_URL: 'http://127.0.0.1:7891',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
    }),
    'http://127.0.0.1:7891/',
  );
  assert.equal(
    resolveOutboundProxyUrl(undefined, { https_proxy: 'http://127.0.0.1:7892' }),
    'http://127.0.0.1:7892/',
  );
  assert.throws(() => resolveOutboundProxyUrl('ftp://127.0.0.1:21'));
});

test('performSafeOutboundHttpsRequest initiates HTTP CONNECT tunnel via configured proxy and blocks literal private targets', async () => {
  let receivedTarget = '';
  let receivedAuth = '';

  const proxy = http.createServer();
  proxy.on('connect', (req, clientSocket) => {
    receivedTarget = req.url ?? '';
    receivedAuth = String(req.headers['proxy-authorization'] ?? '');
    clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    clientSocket.end();
  });

  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const port = (proxy.address() as AddressInfo).port;
  const proxyUrl = `http://alice:secret@127.0.0.1:${port}`;

  try {
    // Private literal target must still be rejected BEFORE even dialing the proxy.
    await assert.rejects(
      () => performSafeOutboundHttpsRequest({ url: 'https://127.0.0.1/secret', proxyUrl }),
      /不允许|私有|保留/,
    );
    assert.equal(receivedTarget, '');

    // Public hostname reaches the CONNECT proxy with Basic auth and reports handshake error honestly.
    await assert.rejects(
      () => performSafeOutboundHttpsRequest({ url: 'https://dify.ai/', proxyUrl, timeoutMs: 3_000 }),
      /CONNECT 握手失败（HTTP 502）/,
    );
    assert.equal(receivedTarget, 'dify.ai:443');
    assert.equal(
      receivedAuth,
      `Basic ${Buffer.from('alice:secret', 'utf8').toString('base64')}`,
    );
  } finally {
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  }
});
