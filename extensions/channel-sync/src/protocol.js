export const EXTENSION_VERSION = '0.1.0';
export const PROTOCOL_VERSION = 1;
export const SUPPORTED_PLATFORMS = ['xiaohongshu', 'douyin', 'x', 'bilibili', 'wechat_oa'];

const MAX_ITEMS_PER_PUSH = 200;

export const PLATFORM_LABELS = {
  xiaohongshu: '小红书',
  douyin: '抖音',
  x: 'X',
  bilibili: '哔哩哔哩',
  wechat_oa: '微信公众号',
};

function assertHttpUrl(raw, label) {
  let parsed;
  try {
    parsed = new URL(String(raw ?? '').trim());
  } catch {
    throw new Error(`${label} 不是合法的 URL 地址`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} 仅支持 http/https 协议`);
  }
  return parsed.toString();
}

export function buildOriginPermissionPattern(urlStr) {
  const parsed = new URL(assertHttpUrl(urlStr, 'endpoint'));
  // Chrome MV3 host permission match patterns forbid port numbers.
  return `${parsed.protocol}//${parsed.hostname}/*`;
}

function toSafeMetricInt(val) {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(1_000_000_000, Math.round(n));
}

function sanitizeOptionalUrl(raw) {
  if (!raw) return null;
  try {
    const parsed = new URL(String(raw).trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 500);
    }
    return null;
  } catch {
    return null;
  }
}

export function parsePairingConfig(rawText) {
  let parsed;
  try {
    parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText;
  } catch {
    throw new Error('配对配置不是合法的 JSON，请重新从 dofwd-company 点击「复制插件配置」');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('配对配置格式不正确');
  }
  if (parsed.protocolVersion !== PROTOCOL_VERSION) {
    throw new Error(`不支持的协议版本：${String(parsed.protocolVersion)}（当前插件支持 v${PROTOCOL_VERSION}）`);
  }
  const platform = String(parsed.platform ?? '').trim();
  if (!SUPPORTED_PLATFORMS.includes(platform)) {
    throw new Error(`不支持的平台标识：${platform}`);
  }
  const endpoint = assertHttpUrl(parsed.endpoint, 'endpoint');
  const pingEndpoint = assertHttpUrl(parsed.pingEndpoint || `${endpoint.replace(/\/$/, '')}/ping`, 'pingEndpoint');
  const token = String(parsed.token ?? '').trim();
  if (token.length < 16) {
    throw new Error('配对密钥 token 缺失或长度异常');
  }
  const accountName = String(parsed.accountName ?? '').trim().slice(0, 100);
  if (!accountName) {
    throw new Error('配对配置缺少 accountName');
  }
  const accountIdMatch = new URL(endpoint).pathname.match(/\/api\/webhooks\/channels\/([^/]+)\/?$/);
  const accountId = accountIdMatch ? accountIdMatch[1] : String(Date.now());

  return {
    id: `${platform}:${accountId}`,
    accountId,
    protocolVersion: PROTOCOL_VERSION,
    platform,
    accountName,
    accountHandle: null,
    enterpriseName: null,
    endpoint,
    pingEndpoint,
    token,
  };
}

export async function signPayloadHmacSha256(rawBody, secret) {
  const enc = new TextEncoder();
  const keyBytes = enc.encode(String(secret));
  const msgBytes = typeof rawBody === 'string' ? enc.encode(rawBody) : rawBody;
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, msgBytes);
  const hex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `sha256=${hex}`;
}

/**
 * Strict allowlist sanitizer ensuring no cookies, raw HTML, or unexpected keys
 * ever leave the user's browser even if a collector object contains extra fields.
 */
export function buildSyncPayload({ platform, pageHost, snapshots = [], contents = [], submissionId }) {
  const cleanSnapshots = snapshots
    .filter((s) => s && /^\d{4}-\d{2}-\d{2}$/.test(String(s.snapshotDate ?? '')))
    .slice(0, MAX_ITEMS_PER_PUSH)
    .map((s) => ({
      snapshotDate: String(s.snapshotDate),
      followers: toSafeMetricInt(s.followers),
      views: toSafeMetricInt(s.views),
      likes: toSafeMetricInt(s.likes),
      bookmarks: toSafeMetricInt(s.bookmarks),
      comments: toSafeMetricInt(s.comments),
      shares: toSafeMetricInt(s.shares),
      clicks: toSafeMetricInt(s.clicks),
    }));

  const cleanContents = contents
    .filter((c) => c && String(c.externalContentId ?? '').trim() && String(c.title ?? '').trim())
    .slice(0, MAX_ITEMS_PER_PUSH)
    .map((c) => ({
      externalContentId: String(c.externalContentId).trim().slice(0, 160),
      title: String(c.title).trim().slice(0, 240),
      contentUrl: sanitizeOptionalUrl(c.contentUrl),
      publishedAt: c.publishedAt ? String(c.publishedAt).slice(0, 64) : null,
      views: toSafeMetricInt(c.views),
      likes: toSafeMetricInt(c.likes),
      bookmarks: toSafeMetricInt(c.bookmarks),
      comments: toSafeMetricInt(c.comments),
      shares: toSafeMetricInt(c.shares),
      clicks: toSafeMetricInt(c.clicks),
    }));

  const payload = {
    clientMeta: {
      sourceApp: 'chrome_extension',
      extensionVersion: EXTENSION_VERSION,
      pageHost: String(pageHost || `${platform}.local`).slice(0, 120),
    },
    snapshots: cleanSnapshots,
    contents: cleanContents,
  };
  if (submissionId) {
    payload.submissionId = String(submissionId).trim().slice(0, 120);
  }
  return payload;
}

async function readErrorMessage(response) {
  try {
    const data = await response.json();
    return data?.error?.message || `服务端返回 HTTP ${response.status}`;
  } catch {
    return `服务端返回 HTTP ${response.status}`;
  }
}

export async function pingBinding(binding, fetchImpl = fetch) {
  const sig = await signPayloadHmacSha256('', binding.token);
  const response = await fetchImpl(binding.pingEndpoint, {
    method: 'GET',
    headers: {
      'x-channel-webhook-token': binding.token,
      'x-channel-webhook-signature': sig,
    },
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  const data = await response.json();
  if (!data?.ok || !data?.account?.id) {
    throw new Error('服务端 /ping 响应格式异常');
  }
  return data;
}

export async function pushSyncData(binding, payload, fetchImpl = fetch) {
  const rawBody = JSON.stringify(payload);
  const sig = await signPayloadHmacSha256(rawBody, binding.token);
  const response = await fetchImpl(binding.endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-channel-webhook-token': binding.token,
      'x-channel-webhook-signature': sig,
    },
    body: rawBody,
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  return response.json();
}
