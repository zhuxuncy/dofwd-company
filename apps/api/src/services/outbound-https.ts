import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { DomainError } from '@dofwd-company/contracts';
import {
  assertSafePublicHttpsUrl,
  resolveAllowTunFakeIp,
  type DnsLookupFn,
} from './safe-image-fetch.js';

export const DEFAULT_OUTBOUND_TIMEOUT_MS = 18_000;
export const DEFAULT_OUTBOUND_MAX_BYTES = 512 * 1024;

export interface SafeOutboundRequestParams {
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  maxBytes?: number;
  lookup?: DnsLookupFn;
  allowTunFakeIp?: boolean;
  /** Explicit proxy URL override; pass `null` to force direct connection ignoring env vars. */
  proxyUrl?: string | null;
}

export interface SafeOutboundResponse {
  url: string;
  finalUrl: string;
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer;
  decodedBody: Buffer;
  text: string;
}

/**
 * Resolves the configured outbound HTTP(S) proxy URL.
 * Passing `override = null` explicitly disables proxy usage.
 */
export function resolveOutboundProxyUrl(
  override?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (override === null) return null;
  const candidate =
    override?.trim() ||
    env.DOFWD_COMPANY_OUTBOUND_PROXY_URL?.trim() ||
    env.HTTPS_PROXY?.trim() ||
    env.https_proxy?.trim() ||
    '';
  if (!candidate) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new DomainError('VALIDATION_ERROR', `出站代理地址格式不合法：${candidate}`, {
      operation: 'outbound.proxy.validate',
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DomainError('VALIDATION_ERROR', '出站代理仅支持 http:// 或 https:// 协议', {
      operation: 'outbound.proxy.validate',
    });
  }
  return parsed.toString();
}

export function decompressOutboundBody(buffer: Buffer, encodingHeader: string): Buffer {
  const enc = encodingHeader.trim().toLowerCase();
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buffer);
    if (enc === 'deflate') return zlib.inflateSync(buffer);
    if (enc === 'br') return zlib.brotliDecompressSync(buffer);
  } catch {
    // Fall back to raw bytes if upstream advertised an incorrect Content-Encoding header.
  }
  return buffer;
}

export function headerFirstValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string {
  const raw = headers[name.toLowerCase()];
  if (Array.isArray(raw)) return raw[0] ?? '';
  return raw ?? '';
}

function collectIncomingMessage(
  res: http.IncomingMessage,
  maxBytes: number,
): Promise<{ statusCode: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      resolve({
        statusCode: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks),
      });
    };

    res.on('data', (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (total >= maxBytes) return;
      const remaining = maxBytes - total;
      chunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf);
      total += Math.min(buf.length, remaining);
      if (total >= maxBytes) {
        res.destroy();
        finish();
      }
    });
    res.on('end', finish);
    res.on('close', finish);
    res.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function buildRequestHeaders(params: SafeOutboundRequestParams, bodyBuf?: Buffer): Record<string, string> {
  const base: Record<string, string> = {
    'user-agent': 'dofwd-company-outbound/1.0 (+https://dofwd.local)',
    'accept-encoding': 'gzip, deflate, br',
    connection: 'close',
    ...params.headers,
  };
  if (bodyBuf && !Object.keys(base).some((k) => k.toLowerCase() === 'content-length')) {
    base['content-length'] = String(bodyBuf.byteLength);
  }
  return base;
}

function requestDirectPinned(params: {
  url: URL;
  hostname: string;
  pinnedIp: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  bodyBuf?: Buffer;
  timeoutMs: number;
  maxBytes: number;
}): Promise<{ statusCode: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  const family = net.isIP(params.pinnedIp) || 4;
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: 'https:',
        hostname: params.hostname,
        servername: params.hostname,
        port: params.url.port ? Number(params.url.port) : 443,
        path: `${params.url.pathname}${params.url.search}`,
        method: params.method,
        // Pin classic ECDHE curves so OpenSSL TLS 1.3 ClientHello stays compact and avoids
        // middlebox/CDN silent timeouts seen on several domestic servers (e.g. airumo.cn:443).
        ecdhCurve: 'X25519:prime256v1',
        timeout: params.timeoutMs,
        headers: params.headers,
        lookup: (_host, opts, cb) => {
          if (typeof opts === 'object' && opts !== null && opts.all) {
            cb(null, [{ address: params.pinnedIp, family }]);
            return;
          }
          cb(null, params.pinnedIp, family);
        },
      },
      (res) => {
        collectIncomingMessage(res, params.maxBytes).then(resolve, reject);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`请求超时（${params.timeoutMs}ms）`));
    });
    req.on('error', reject);
    if (params.bodyBuf) {
      req.write(params.bodyBuf);
    }
    req.end();
  });
}

function openConnectTunnel(params: {
  proxyUrl: URL;
  targetHost: string;
  targetPort: number;
  timeoutMs: number;
}): Promise<net.Socket> {
  const proxyIsTls = params.proxyUrl.protocol === 'https:';
  const proxyPort = params.proxyUrl.port
    ? Number(params.proxyUrl.port)
    : proxyIsTls
      ? 443
      : 80;
  const connectHeaders: Record<string, string> = {
    host: `${params.targetHost}:${params.targetPort}`,
  };
  if (params.proxyUrl.username || params.proxyUrl.password) {
    const auth = `${decodeURIComponent(params.proxyUrl.username)}:${decodeURIComponent(params.proxyUrl.password)}`;
    connectHeaders['proxy-authorization'] = `Basic ${Buffer.from(auth, 'utf8').toString('base64')}`;
  }

  return new Promise((resolve, reject) => {
    const transport = proxyIsTls ? https : http;
    const req = transport.request({
      host: params.proxyUrl.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${params.targetHost}:${params.targetPort}`,
      headers: connectHeaders,
      timeout: params.timeoutMs,
    });

    req.on('connect', (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`出站代理 CONNECT 握手失败（HTTP ${res.statusCode ?? 0}）`));
        return;
      }
      if (head && head.length > 0) {
        socket.unshift(head);
      }
      resolve(socket as net.Socket);
    });
    req.on('timeout', () => {
      req.destroy(new Error(`连接出站代理超时（${params.timeoutMs}ms）`));
    });
    req.on('error', reject);
    req.end();
  });
}

async function requestViaHttpProxy(params: {
  proxyUrl: URL;
  targetUrl: URL;
  hostname: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  bodyBuf?: Buffer;
  timeoutMs: number;
  maxBytes: number;
}): Promise<{ statusCode: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  const targetPort = params.targetUrl.port ? Number(params.targetUrl.port) : 443;
  const tunnelSocket = await openConnectTunnel({
    proxyUrl: params.proxyUrl,
    targetHost: params.hostname,
    targetPort,
    timeoutMs: params.timeoutMs,
  });

  const tlsSocket = tls.connect({
    socket: tunnelSocket,
    servername: params.hostname,
    ecdhCurve: 'X25519:prime256v1',
  });

  return new Promise((resolve, reject) => {
    const fail = (err: unknown) => {
      tlsSocket.destroy();
      tunnelSocket.destroy();
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error(`代理 HTTPS 请求超时（${params.timeoutMs}ms）`));
    }, params.timeoutMs);
    timer.unref?.();

    const clearTimer = () => clearTimeout(timer);

    const req = https.request(
      {
        protocol: 'https:',
        hostname: params.hostname,
        servername: params.hostname,
        port: targetPort,
        path: `${params.targetUrl.pathname}${params.targetUrl.search}`,
        method: params.method,
        headers: params.headers,
        createConnection: () => tlsSocket,
      },
      (res) => {
        collectIncomingMessage(res, params.maxBytes).then(
          (out) => {
            clearTimer();
            tlsSocket.destroy();
            resolve(out);
          },
          (err) => {
            clearTimer();
            fail(err);
          },
        );
      },
    );
    req.on('error', (err) => {
      clearTimer();
      fail(err);
    });
    if (params.bodyBuf) {
      req.write(params.bodyBuf);
    }
    req.end();
  });
}

/**
 * Performs an SSRF-safe outbound HTTPS request with optional explicit HTTP CONNECT proxy
 * and opt-in (dev-default) TUN Fake-IP exemption for DNS-resolved domains only.
 */
export async function performSafeOutboundHttpsRequest(
  params: SafeOutboundRequestParams,
): Promise<SafeOutboundResponse> {
  const method = params.method ?? 'GET';
  const timeoutMs = params.timeoutMs ?? DEFAULT_OUTBOUND_TIMEOUT_MS;
  const maxBytes = params.maxBytes ?? DEFAULT_OUTBOUND_MAX_BYTES;
  const allowTunFakeIp = params.allowTunFakeIp ?? resolveAllowTunFakeIp();
  const proxyRaw = resolveOutboundProxyUrl(params.proxyUrl);
  const bodyBuf =
    params.body === undefined
      ? undefined
      : Buffer.isBuffer(params.body)
        ? params.body
        : Buffer.from(params.body, 'utf8');
  const headers = buildRequestHeaders(params, bodyBuf);

  let validated: { url: URL; hostname: string; resolvedAddresses: string[] };
  try {
    validated = await assertSafePublicHttpsUrl(params.url, params.lookup, {
      allowTunFakeIp,
      skipDnsForProxy: Boolean(proxyRaw),
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : '链接不合法';
    const message = rawMsg
      .replaceAll('图片 URL', '目标 URL')
      .replaceAll('图片链接', '目标链接')
      .replaceAll('图片域名', '目标域名');
    throw new DomainError('VALIDATION_ERROR', message, {
      operation: 'outbound.validate',
      field: 'url',
    });
  }

  let response: { statusCode: number; headers: Record<string, string | string[] | undefined>; body: Buffer };
  try {
    if (proxyRaw) {
      response = await requestViaHttpProxy({
        proxyUrl: new URL(proxyRaw),
        targetUrl: validated.url,
        hostname: validated.hostname,
        method,
        headers,
        bodyBuf,
        timeoutMs,
        maxBytes,
      });
    } else {
      const pinnedIp = validated.resolvedAddresses[0];
      if (!pinnedIp) {
        throw new Error('未能解析到有效的目标 IP 地址');
      }
      response = await requestDirectPinned({
        url: validated.url,
        hostname: validated.hostname,
        pinnedIp,
        method,
        headers,
        bodyBuf,
        timeoutMs,
        maxBytes,
      });
    }
  } catch (err) {
    throw new DomainError(
      'RETRYABLE_INFRA_ERROR',
      `外部 HTTPS 请求失败：${err instanceof Error ? err.message : String(err)}`,
      { operation: 'outbound.request', field: 'url' },
    );
  }

  const contentEncoding = headerFirstValue(response.headers, 'content-encoding');
  const decodedBody = decompressOutboundBody(response.body, contentEncoding);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(decodedBody);

  return {
    url: params.url.trim(),
    finalUrl: validated.url.toString(),
    statusCode: response.statusCode,
    headers: response.headers,
    rawBody: response.body,
    decodedBody,
    text,
  };
}
