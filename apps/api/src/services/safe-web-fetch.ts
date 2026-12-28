import { DomainError } from '@dofwd-company/contracts';
import {
  DEFAULT_OUTBOUND_MAX_BYTES,
  DEFAULT_OUTBOUND_TIMEOUT_MS,
  headerFirstValue,
  performSafeOutboundHttpsRequest,
} from './outbound-https.js';
import type { DnsLookupFn } from './safe-image-fetch.js';

export const SAFE_WEB_MAX_BYTES = DEFAULT_OUTBOUND_MAX_BYTES;
export const SAFE_WEB_TIMEOUT_MS = DEFAULT_OUTBOUND_TIMEOUT_MS;
export const SAFE_WEB_MAX_REDIRECTS = 3;
export const SAFE_WEB_DEFAULT_MAX_CHARS = 12_000;
export const SAFE_WEB_MAX_CHARS_CAP = 24_000;

export interface SafeWebFetchOptions {
  lookup?: DnsLookupFn;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  maxChars?: number;
  allowTunFakeIp?: boolean;
  proxyUrl?: string | null;
}

export interface SafeFetchedWebpage {
  url: string;
  finalUrl: string;
  statusCode: number;
  title: string;
  description: string;
  contentType: string;
  text: string;
  truncated: boolean;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/gi, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

/**
 * Converts HTML into compact readable text while extracting `<title>` and meta description.
 */
export function extractReadableWebpage(rawHtml: string): {
  title: string;
  description: string;
  text: string;
} {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawHtml);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]!.replace(/\s+/g, ' ').trim()) : '';

  const descMetaMatch =
    /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["'][^>]*>/i.exec(rawHtml) ??
    /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["'][^>]*>/i.exec(rawHtml);
  const description = descMetaMatch
    ? decodeHtmlEntities(descMetaMatch[1]!.replace(/\s+/g, ' ').trim())
    : '';

  const cleaned = rawHtml
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|canvas|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|main|nav|blockquote|pre)>/gi, '\n')
    .replace(/<(?:li)\b[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ');

  const lines = decodeHtmlEntities(cleaned)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  return {
    title,
    description,
    text: lines.join('\n'),
  };
}

/**
 * Fetches a public HTTPS webpage with SSRF protection (and optional proxy / TUN Fake-IP
 * compatibility) re-verified on every redirect hop.
 */
export async function fetchSafePublicWebpage(
  rawUrl: string,
  options: SafeWebFetchOptions = {},
): Promise<SafeFetchedWebpage> {
  const timeoutMs = options.timeoutMs ?? SAFE_WEB_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? SAFE_WEB_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? SAFE_WEB_MAX_REDIRECTS;
  const maxChars = Math.min(
    SAFE_WEB_MAX_CHARS_CAP,
    Math.max(500, Math.floor(options.maxChars ?? SAFE_WEB_DEFAULT_MAX_CHARS)),
  );

  let currentUrl = rawUrl.trim();
  let hops = 0;

  while (true) {
    let response;
    try {
      response = await performSafeOutboundHttpsRequest({
        url: currentUrl,
        method: 'GET',
        timeoutMs,
        maxBytes,
        lookup: options.lookup,
        allowTunFakeIp: options.allowTunFakeIp,
        proxyUrl: options.proxyUrl,
        headers: {
          'user-agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,application/json;q=0.7,*/*;q=0.5',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
      });
    } catch (err) {
      if (err instanceof DomainError && err.code === 'VALIDATION_ERROR') {
        const message = err.message
          .replaceAll('目标 URL', '网页 URL')
          .replaceAll('目标链接', '网页链接')
          .replaceAll('目标域名', '网页域名');
        throw new DomainError('VALIDATION_ERROR', message, {
          operation: 'web.fetch.validate',
          field: 'url',
        });
      }
      if (err instanceof DomainError) {
        throw new DomainError(
          err.code,
          err.message.replace('外部 HTTPS 请求失败：', '抓取公开网页失败：'),
          { operation: 'web.fetch.request', field: 'url' },
        );
      }
      throw new DomainError(
        'RETRYABLE_INFRA_ERROR',
        `抓取公开网页失败：${err instanceof Error ? err.message : String(err)}`,
        { operation: 'web.fetch.request', field: 'url' },
      );
    }

    const status = response.statusCode;
    if (status >= 300 && status < 400) {
      const location = headerFirstValue(response.headers, 'location').trim();
      if (!location) {
        throw new DomainError('RETRYABLE_INFRA_ERROR', `网页重定向响应（HTTP ${status}）缺少 Location 头`, {
          operation: 'web.fetch.redirect',
          field: 'url',
        });
      }
      if (hops >= maxRedirects) {
        throw new DomainError('VALIDATION_ERROR', `网页重定向次数超过上限（${maxRedirects} 次）`, {
          operation: 'web.fetch.redirect',
          field: 'url',
        });
      }
      currentUrl = new URL(location, response.finalUrl).toString();
      hops += 1;
      continue;
    }

    if (status < 200 || status >= 300) {
      const hint = status === 403 ? '（可能启用了反爬或访问限制）' : '';
      throw new DomainError(
        'RETRYABLE_INFRA_ERROR',
        `目标网页拒绝访问或返回状态异常（HTTP ${status}）${hint}`,
        { operation: 'web.fetch.status', field: 'url' },
      );
    }

    const contentType = headerFirstValue(response.headers, 'content-type').toLowerCase();
    if (
      contentType &&
      !contentType.includes('text/') &&
      !contentType.includes('application/xhtml+xml') &&
      !contentType.includes('application/json') &&
      !contentType.includes('application/xml')
    ) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `不支持读取非文本类型网页内容（${contentType.split(';')[0]}）`,
        { operation: 'web.fetch.content_type', field: 'url' },
      );
    }

    const isHtml = !contentType || contentType.includes('html') || contentType.includes('xml');
    const extracted = isHtml
      ? extractReadableWebpage(response.text)
      : { title: '', description: '', text: response.text.trim() };

    const truncated = extracted.text.length > maxChars;
    return {
      url: rawUrl.trim(),
      finalUrl: response.finalUrl,
      statusCode: status,
      title: extracted.title,
      description: extracted.description,
      contentType: contentType.split(';')[0]?.trim() || 'text/html',
      text: truncated ? extracted.text.slice(0, maxChars) : extracted.text,
      truncated,
    };
  }
}
