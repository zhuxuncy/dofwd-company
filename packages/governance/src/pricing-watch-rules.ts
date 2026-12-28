import { createHash } from 'node:crypto';

const PRICE_KEYWORD_PATTERN =
  /[¥$￥]|CNY|USD|RMB|元|美元|百万|千|1M|token|缓存|cache|命中|input|output|输入|输出|价格|定价|计费|单价|qwen|deepseek|kimi|minimax|claude|gemini|gpt|wanx?|imagen/i;

/**
 * Strips scripts/styles/markup from an official pricing page so change detection
 * ignores pure layout churn and compares meaningful visible text lines.
 */
export function normalizePricingHtmlToText(html: string): string {
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style[\s\S]*?<\/style>/gi, '\n')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '\n')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '\n')
    .replace(/<!--[\s\S]*?-->/g, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|td|th|br|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"');

  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 2);

  return lines.join('\n');
}

export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Builds a concise line-level diff summary prioritizing lines mentioning prices,
 * currencies, cache tiers, or model names.
 */
export function buildPricingDiffSummary(prevText: string, nextText: string, maxChars = 1600): string {
  const prevSet = new Set(prevText.split('\n').map((l) => l.trim()).filter(Boolean));
  const nextSet = new Set(nextText.split('\n').map((l) => l.trim()).filter(Boolean));

  const removedAll: string[] = [];
  const addedAll: string[] = [];

  for (const line of prevSet) {
    if (!nextSet.has(line)) removedAll.push(line);
  }
  for (const line of nextSet) {
    if (!prevSet.has(line)) addedAll.push(line);
  }

  const pickPriority = (lines: string[]) => {
    const keyed = lines.filter((l) => PRICE_KEYWORD_PATTERN.test(l) || /\d+(\.\d+)?/.test(l));
    return (keyed.length > 0 ? keyed : lines).slice(0, 12);
  };

  const parts: string[] = [];
  for (const line of pickPriority(removedAll)) {
    parts.push(`- ${line.slice(0, 140)}`);
  }
  for (const line of pickPriority(addedAll)) {
    parts.push(`+ ${line.slice(0, 140)}`);
  }

  const summary = parts.length > 0 ? parts.join('\n') : '页面内容已变更（未检测到明显的数字或价格关键字行）。';
  return summary.length > maxChars ? `${summary.slice(0, maxChars - 1)}…` : summary;
}

/**
 * Enforces HTTPS-only public targets to prevent SSRF against internal/metadata networks.
 */
export function isSafePublicPricingUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (!host) return false;
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return false;
  }
  if (/^127\./.test(host)) return false;
  if (/^10\./.test(host)) return false;
  if (/^192\.168\./.test(host)) return false;
  if (/^169\.254\./.test(host)) return false;
  if (/^0\./.test(host)) return false;
  const m172 = /^172\.(\d{1,3})\./.exec(host);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return false;
  return true;
}
