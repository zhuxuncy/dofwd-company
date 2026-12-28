import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { DomainError } from '@dofwd-company/contracts';
import { detectRasterMime } from './visual-assets-helper.js';

export const SAFE_IMAGE_MAX_BYTES = 12 * 1024 * 1024;
export const SAFE_IMAGE_TIMEOUT_MS = 10_000;
export const SAFE_IMAGE_MAX_REDIRECTS = 3;

export interface LookupAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string, options: { all: true; verbatim?: boolean }) => Promise<LookupAddress[]>;

export interface SafeImageFetchOptions {
  lookup?: DnsLookupFn;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

export interface SafeFetchedImage {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  ext: string;
  filename: string;
  finalUrl: string;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isPrivateOrReservedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  // 0.0.0.0/8 unspecified / current network
  if (a === 0) return true;
  // 10.0.0.0/8 RFC1918 private
  if (a === 10) return true;
  // 100.64.0.0/10 CGNAT (RFC6598)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 loopback
  if (a === 127) return true;
  // 169.254.0.0/16 link-local & cloud metadata (e.g. 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 RFC1918 private
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 IETF protocol assignments & 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  // 192.168.0.0/16 RFC1918 private
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 benchmark testing
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 TEST-NET-2 & 203.0.113.0/24 TEST-NET-3
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
  if (a >= 224) return true;
  return false;
}

function expandIpv6Groups(raw: string): number[] | null {
  let normalized = raw.toLowerCase();
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1) to two 16-bit hex groups.
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.includes('.')) {
    const ipv4 = parseIpv4Octets(normalized.slice(lastColon + 1));
    if (!ipv4) return null;
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };

  if (halves.length === 2) {
    const left = parseSide(halves[0]!);
    const right = parseSide(halves[1]!);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...Array<number>(missing).fill(0), ...right];
  }

  const all = parseSide(normalized);
  if (!all || all.length !== 8) return null;
  return all;
}

/**
 * Pure IP check blocking loopback, RFC1918 private, link-local/cloud metadata,
 * CGNAT, unspecified, multicast, reserved, and IPv4-mapped IPv6 addresses.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  let ip = rawIp.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }

  const family = net.isIP(ip);
  if (family === 4) {
    const octets = parseIpv4Octets(ip);
    return !octets || isPrivateOrReservedIpv4(octets);
  }
  if (family !== 6) {
    return true;
  }

  const groups = expandIpv6Groups(ip);
  if (!groups) return true;

  const allZeroPrefix = groups.slice(0, 6).every((g) => g === 0);
  // :: (unspecified), ::1 (loopback), and ::/96 IPv4-compatible addresses
  if (allZeroPrefix) return true;

  // ::ffff:0:0/96 IPv4-mapped IPv6 — block outright to prevent bypass tricks
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return true;
  }

  // ::ffff:0:0:0/96 IPv4-translated
  if (groups.slice(0, 4).every((g) => g === 0) && groups[4] === 0xffff && groups[5] === 0) {
    return true;
  }

  const first = groups[0]!;
  // fc00::/7 unique local IPv6 (fc00..fdff)
  if ((first & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfe80) return true;
  // fec0::/10 deprecated site-local
  if ((first & 0xffc0) === 0xfec0) return true;
  // ff00::/8 multicast
  if ((first & 0xff00) === 0xff00) return true;
  // 2001:2::/48 benchmarking (RFC 5180, also used by TUN Fake-IP stacks)
  if (first === 0x2001 && groups[1] === 0x0002 && groups[2] === 0x0000) return true;
  // 2001:db8::/32 documentation
  if (first === 0x2001 && groups[1] === 0x0db8) return true;
  // 2002::/16 6to4 (embeds IPv4)
  if (first === 0x2002) return true;
  // 64:ff9b::/96 & 64:ff9b:1::/48 NAT64
  if (first === 0x0064 && groups[1] === 0xff9b) return true;

  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.+$/, '');
  if (!lower) return true;
  if (lower === 'localhost' || lower.endsWith('.localhost')) return true;
  if (lower.endsWith('.local') || lower.endsWith('.internal')) return true;
  return false;
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

export interface SafePublicUrlOptions {
  /**
   * When true, allows DNS-resolved (never literal!) RFC 2544 / RFC 5180 benchmark ranges
   * used by local TUN Fake-IP proxies (198.18.0.0/15 and 2001:2::/48).
   */
  allowTunFakeIp?: boolean;
  /**
   * When true, skips local DNS checks because the caller will dial via a trusted
   * explicit outbound HTTP CONNECT proxy. Scheme, credentials, local hostnames,
   * and private/reserved literal IPs are still strictly rejected.
   */
  skipDnsForProxy?: boolean;
}

/**
 * Identifies benchmark-testing Fake-IP ranges commonly synthesized by local TUN
 * proxy clients (Clash / Mihomo / Surge): IPv4 198.18.0.0/15 and IPv6 2001:2::/48.
 */
export function isTunFakeIp(rawIp: string): boolean {
  let ip = rawIp.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }

  const family = net.isIP(ip);
  if (family === 4) {
    const octets = parseIpv4Octets(ip);
    if (!octets) return false;
    return octets[0] === 198 && (octets[1] === 18 || octets[1] === 19);
  }
  if (family === 6) {
    const groups = expandIpv6Groups(ip);
    if (!groups) return false;
    // 2001:2::/48 (RFC 5180 benchmarking)
    return groups[0] === 0x2001 && groups[1] === 0x0002 && groups[2] === 0x0000;
  }
  return false;
}

/**
 * Resolves whether DNS-returned TUN Fake-IP addresses may pass SSRF validation.
 * Enabled by default only outside production; explicit env values always win.
 */
export function resolveAllowTunFakeIp(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.DOFWD_COMPANY_ALLOW_TUN_FAKE_IP?.trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  return env.NODE_ENV !== 'production';
}

export async function assertSafePublicHttpsUrl(
  rawUrl: string,
  lookup: DnsLookupFn = (host, opts) => dnsLookup(host, opts),
  options: SafePublicUrlOptions = {},
): Promise<{ url: URL; hostname: string; resolvedAddresses: string[] }> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new DomainError('VALIDATION_ERROR', '图片 URL 不能为空', {
      operation: 'image.fetch.validate',
      field: 'imageUrl',
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new DomainError('VALIDATION_ERROR', '请输入合法的公开 HTTPS 图片链接', {
      operation: 'image.fetch.validate',
      field: 'imageUrl',
    });
  }

  if (parsed.protocol !== 'https:') {
    throw new DomainError('VALIDATION_ERROR', '仅支持 https:// 开头的公开图片链接', {
      operation: 'image.fetch.validate',
      field: 'imageUrl',
    });
  }

  if (parsed.username || parsed.password) {
    throw new DomainError('VALIDATION_ERROR', '图片链接不允许携带账号密码', {
      operation: 'image.fetch.validate',
      field: 'imageUrl',
    });
  }

  const host = stripBrackets(parsed.hostname);
  if (isBlockedHostname(host)) {
    throw new DomainError('VALIDATION_ERROR', '不允许访问本地或内网地址', {
      operation: 'image.fetch.validate',
      field: 'imageUrl',
    });
  }

  if (net.isIP(host) !== 0) {
    // Literal IP URLs are NEVER granted TUN Fake-IP exemption.
    if (isPrivateOrReservedIp(host)) {
      throw new DomainError('VALIDATION_ERROR', '不允许访问私有、环回或保留 IP 地址', {
        operation: 'image.fetch.validate',
        field: 'imageUrl',
      });
    }
    return { url: parsed, hostname: host, resolvedAddresses: [host] };
  }

  if (options.skipDnsForProxy) {
    return { url: parsed, hostname: host, resolvedAddresses: [] };
  }

  let records: LookupAddress[];
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new DomainError('VALIDATION_ERROR', `无法解析图片域名：${host}`, {
      operation: 'image.fetch.dns',
      field: 'imageUrl',
    });
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new DomainError('VALIDATION_ERROR', `图片域名无可用解析结果：${host}`, {
      operation: 'image.fetch.dns',
      field: 'imageUrl',
    });
  }

  const allowTunFakeIp = Boolean(options.allowTunFakeIp);
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      if (allowTunFakeIp && isTunFakeIp(record.address)) {
        continue;
      }
      throw new DomainError('VALIDATION_ERROR', '图片域名解析到内网或受限 IP，已拒绝访问', {
        operation: 'image.fetch.ssrf',
        field: 'imageUrl',
      });
    }
  }

  // Prefer IPv4 addresses ahead of IPv6 because several local TUN stacks route 198.18.x.x reliably
  // while leaving synthesized 2001:2::x IPv6 sockets unreachable.
  const ordered = [...records].sort((a, b) => {
    const aV4 = net.isIP(a.address) === 4 ? 0 : 1;
    const bV4 = net.isIP(b.address) === 4 ? 0 : 1;
    return aV4 - bV4;
  });

  return {
    url: parsed,
    hostname: host,
    resolvedAddresses: ordered.map((r) => r.address),
  };
}

async function readResponseWithCap(response: Response, maxBytes: number): Promise<Buffer> {
  const declaredLen = response.headers.get('content-length');
  if (declaredLen !== null) {
    const parsedLen = Number(declaredLen);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      throw new DomainError('VALIDATION_ERROR', '图片体积超过 12MB 上限', {
        operation: 'image.fetch.size',
        field: 'imageUrl',
      });
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new DomainError('VALIDATION_ERROR', '图片体积超过 12MB 上限', {
            operation: 'image.fetch.size',
            field: 'imageUrl',
          });
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock?.();
    }
    return Buffer.concat(chunks, total);
  }

  const ab = await response.arrayBuffer();
  if (ab.byteLength > maxBytes) {
    throw new DomainError('VALIDATION_ERROR', '图片体积超过 12MB 上限', {
      operation: 'image.fetch.size',
      field: 'imageUrl',
    });
  }
  return Buffer.from(ab);
}

function deriveSafeFilename(finalUrl: string, ext: string, buffer: Buffer): string {
  const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 8);
  try {
    const parsed = new URL(finalUrl);
    const rawBase = path.posix.basename(parsed.pathname || '');
    const withoutExt = rawBase.replace(/\.[a-z0-9]{1,8}$/i, '');
    const cleaned = withoutExt.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
    if (cleaned) return `${cleaned}-${hash}.${ext}`;
  } catch {
    // Fall through to hash-based filename
  }
  return `image-${hash}.${ext}`;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

export async function fetchSafePublicImage(
  rawUrl: string,
  options: SafeImageFetchOptions = {},
): Promise<SafeFetchedImage> {
  const lookup = options.lookup ?? ((host, opts) => dnsLookup(host, opts));
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? SAFE_IMAGE_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? SAFE_IMAGE_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? SAFE_IMAGE_MAX_REDIRECTS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let currentUrl = rawUrl;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const validated = await assertSafePublicHttpsUrl(currentUrl, lookup);

      let response: Response;
      try {
        response = await fetchImpl(validated.url.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            Accept: 'image/png,image/jpeg,image/webp,*/*;q=0.5',
            'User-Agent': 'dofwd-company-image-fetcher/1.0',
          },
        });
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw new DomainError('RETRYABLE_INFRA_ERROR', '拉取图片超时（10 秒），请稍后重试或改为本地上传', {
            operation: 'image.fetch.timeout',
            field: 'imageUrl',
          });
        }
        throw new DomainError('RETRYABLE_INFRA_ERROR', '拉取图片失败，请检查链接是否可公开访问', {
          operation: 'image.fetch.network',
          field: 'imageUrl',
        });
      }

      if (isRedirectStatus(response.status)) {
        const location = response.headers.get('location');
        if (!location) {
          throw new DomainError('VALIDATION_ERROR', '图片链接重定向缺少目标地址', {
            operation: 'image.fetch.redirect',
            field: 'imageUrl',
          });
        }
        if (hop >= maxRedirects) {
          throw new DomainError('VALIDATION_ERROR', `图片链接重定向次数超过上限（${maxRedirects} 次）`, {
            operation: 'image.fetch.redirect',
            field: 'imageUrl',
          });
        }
        currentUrl = new URL(location, validated.url).toString();
        continue;
      }

      if (!response.ok) {
        throw new DomainError('VALIDATION_ERROR', `图片链接返回错误状态码：HTTP ${response.status}`, {
          operation: 'image.fetch.http_status',
          field: 'imageUrl',
        });
      }

      const buffer = await readResponseWithCap(response, maxBytes);
      if (buffer.length === 0) {
        throw new DomainError('VALIDATION_ERROR', '图片内容为空', {
          operation: 'image.fetch.empty',
          field: 'imageUrl',
        });
      }

      const { mimeType, ext } = detectRasterMime(buffer);
      const finalUrl = validated.url.toString();
      return {
        buffer,
        mimeType,
        ext,
        filename: deriveSafeFilename(finalUrl, ext, buffer),
        finalUrl,
      };
    }

    throw new DomainError('VALIDATION_ERROR', '图片链接重定向次数超过上限', {
      operation: 'image.fetch.redirect',
      field: 'imageUrl',
    });
  } finally {
    clearTimeout(timer);
  }
}
