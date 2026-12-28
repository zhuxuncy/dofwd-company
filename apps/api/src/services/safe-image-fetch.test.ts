import assert from 'node:assert/strict';
import test from 'node:test';
import { DomainError } from '@dofwd-company/contracts';
import {
  assertSafePublicHttpsUrl,
  fetchSafePublicImage,
  isPrivateOrReservedIp,
  type DnsLookupFn,
} from './safe-image-fetch.js';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9Qz8DAwMAAQQEAHwYDA/9p0r8AAAAASUVORK5CYII=',
  'base64',
);

const PUBLIC_LOOKUP: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];

test('isPrivateOrReservedIp blocks loopback, private, link-local, CGNAT, unspecified, and IPv4-mapped IPv6', () => {
  const blocked = [
    '0.0.0.0',
    '0.1.2.3',
    '10.0.0.1',
    '10.255.255.254',
    '100.64.0.1',
    '100.127.255.255',
    '127.0.0.1',
    '127.1.2.3',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '192.168.1.100',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    '::ffff:93.184.216.34',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'fe80::1%en0',
    'ff02::1',
    'not-an-ip',
  ];
  for (const ip of blocked) {
    assert.equal(isPrivateOrReservedIp(ip), true, `expected blocked IP: ${ip}`);
  }

  const allowed = [
    '93.184.216.34',
    '1.1.1.1',
    '8.8.8.8',
    '100.63.255.255',
    '100.128.0.1',
    '172.15.255.255',
    '172.32.0.1',
    '2606:2800:220:1:248:1893:25c8:1946',
  ];
  for (const ip of allowed) {
    assert.equal(isPrivateOrReservedIp(ip), false, `expected allowed public IP: ${ip}`);
  }
});

test('assertSafePublicHttpsUrl rejects non-https schemes, credentials, and private/metadata hosts', async () => {
  const rejectedUrls = [
    'http://example.com/logo.png',
    'file:///etc/passwd',
    'data:image/png;base64,AAAA',
    'https://user:pass@example.com/logo.png',
    'https://127.0.0.1/logo.png',
    'https://10.0.0.1/logo.png',
    'https://169.254.169.254/latest/meta-data/',
    'https://[::1]/logo.png',
    'https://[::ffff:127.0.0.1]/logo.png',
    'https://localhost/logo.png',
  ];

  for (const url of rejectedUrls) {
    await assert.rejects(
      () => assertSafePublicHttpsUrl(url, PUBLIC_LOOKUP),
      (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
      `expected rejection for URL: ${url}`,
    );
  }

  // Hostname resolving to a private IP must be rejected even if string looks public.
  await assert.rejects(
    () =>
      assertSafePublicHttpsUrl('https://evil.example.com/logo.png', async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ]),
    (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
  );
});

test('fetchSafePublicImage fetches valid HTTPS PNG and follows safe redirect', async () => {
  let calls = 0;
  const result = await fetchSafePublicImage('https://cdn.example.com/start', {
    lookup: PUBLIC_LOOKUP,
    fetchImpl: async (url, init) => {
      calls += 1;
      assert.equal(init?.redirect, 'manual');
      if (String(url).endsWith('/start')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.example.com/assets/brand-logo.png' },
        });
      }
      return new Response(VALID_PNG, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    },
  });

  assert.equal(calls, 2);
  assert.equal(result.mimeType, 'image/png');
  assert.equal(result.ext, 'png');
  assert.ok(result.filename.startsWith('brand-logo-'));
  assert.ok(result.filename.endsWith('.png'));
  assert.equal(result.finalUrl, 'https://cdn.example.com/assets/brand-logo.png');
  assert.deepEqual(result.buffer, VALID_PNG);
});

test('fetchSafePublicImage rejects redirect to private IP and >3 redirect hops', async () => {
  await assert.rejects(
    () =>
      fetchSafePublicImage('https://cdn.example.com/redirect-ssrf', {
        lookup: async (host) =>
          host === 'cdn.example.com'
            ? [{ address: '93.184.216.34', family: 4 }]
            : [{ address: '127.0.0.1', family: 4 }],
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://internal.example.com/secret.png' },
          }),
      }),
    (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
  );

  await assert.rejects(
    () =>
      fetchSafePublicImage('https://cdn.example.com/loop', {
        lookup: PUBLIC_LOOKUP,
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://cdn.example.com/loop' },
          }),
      }),
    (err: unknown) => err instanceof DomainError && err.message.includes('重定向次数超过上限'),
  );
});

test('fetchSafePublicImage rejects non-image magic bytes and payloads exceeding 12MB', async () => {
  await assert.rejects(
    () =>
      fetchSafePublicImage('https://cdn.example.com/fake.png', {
        lookup: PUBLIC_LOOKUP,
        fetchImpl: async () =>
          new Response(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          }),
      }),
    (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
  );

  // Oversized chunked stream without content-length header must abort hard at 12MB.
  const chunkSize = 1024 * 1024;
  let emitted = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (emitted < 14) {
        emitted += 1;
        controller.enqueue(new Uint8Array(chunkSize));
      } else {
        controller.close();
      }
    },
  });

  await assert.rejects(
    () =>
      fetchSafePublicImage('https://cdn.example.com/huge.png', {
        lookup: PUBLIC_LOOKUP,
        fetchImpl: async () => new Response(stream, { status: 200 }),
      }),
    (err: unknown) => err instanceof DomainError && err.message.includes('12MB'),
  );
});

test('TUN Fake-IP exemption only allows DNS-resolved benchmark ranges and never literal IPs', async () => {
  const { isTunFakeIp, resolveAllowTunFakeIp } = await import('./safe-image-fetch.js');

  assert.equal(isTunFakeIp('198.18.0.239'), true);
  assert.equal(isTunFakeIp('198.19.255.1'), true);
  assert.equal(isTunFakeIp('2001:2::ee'), true);
  assert.equal(isTunFakeIp('198.20.0.1'), false);
  assert.equal(isTunFakeIp('127.0.0.1'), false);
  assert.equal(isTunFakeIp('10.0.0.1'), false);
  assert.equal(isTunFakeIp('192.168.1.1'), false);
  assert.equal(isTunFakeIp('169.254.169.254'), false);
  assert.equal(isTunFakeIp('::1'), false);

  assert.equal(resolveAllowTunFakeIp({ NODE_ENV: 'development' }), true);
  assert.equal(resolveAllowTunFakeIp({ NODE_ENV: 'production' }), false);
  assert.equal(resolveAllowTunFakeIp({ NODE_ENV: 'production', DOFWD_COMPANY_ALLOW_TUN_FAKE_IP: 'true' }), true);
  assert.equal(resolveAllowTunFakeIp({ NODE_ENV: 'development', DOFWD_COMPANY_ALLOW_TUN_FAKE_IP: 'false' }), false);

  const tunLookup: DnsLookupFn = async () => [
    { address: '2001:2::ee', family: 6 },
    { address: '198.18.0.239', family: 4 },
  ];

  // Disabled by default when option is false/omitted
  await assert.rejects(
    () => assertSafePublicHttpsUrl('https://openai.com/', tunLookup, { allowTunFakeIp: false }),
    (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
  );

  // Allowed when explicitly enabled, and IPv4 is sorted ahead of IPv6
  const ok = await assertSafePublicHttpsUrl('https://openai.com/', tunLookup, { allowTunFakeIp: true });
  assert.deepEqual(ok.resolvedAddresses, ['198.18.0.239', '2001:2::ee']);

  // Literal Fake-IP URLs and real private DNS results are ALWAYS blocked even with allowTunFakeIp: true
  await assert.rejects(
    () => assertSafePublicHttpsUrl('https://198.18.0.239/', tunLookup, { allowTunFakeIp: true }),
    (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
  );
  await assert.rejects(
    () => assertSafePublicHttpsUrl('https://[2001:2::ee]/', tunLookup, { allowTunFakeIp: true }),
    (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
  );
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.5', '192.168.1.1', '169.254.169.254', '::1']) {
    await assert.rejects(
      () =>
        assertSafePublicHttpsUrl(
          'https://evil.example.com/',
          async () => [{ address: ip, family: ip.includes(':') ? 6 : 4 }],
          { allowTunFakeIp: true },
        ),
      (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
      `real private IP ${ip} must remain blocked`,
    );
  }
});
