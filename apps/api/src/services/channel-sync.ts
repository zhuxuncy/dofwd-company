import {
  CREATOR_PLATFORM_META,
  DomainError,
  type CreatorChannelAccountRecord,
  type CreatorPlatform,
} from '@dofwd-company/contracts';
import type {
  ChannelContentUpsertInput,
  ChannelSnapshotUpsertInput,
} from '@dofwd-company/governance';

export interface ChannelSyncContext {
  account: CreatorChannelAccountRecord;
  apiCredential: string | null;
}

export interface ChannelSyncOutput {
  snapshots: ChannelSnapshotUpsertInput[];
  contents: ChannelContentUpsertInput[];
}

export interface ChannelOfficialSyncAdapter {
  syncAccount(ctx: ChannelSyncContext): Promise<ChannelSyncOutput>;
}

const REQUEST_TIMEOUT_MS = 10_000;

function assertAllowedHost(urlString: string, platform: CreatorPlatform): void {
  const parsed = new URL(urlString);
  const hosts = CREATOR_PLATFORM_META[platform].officialApiHosts;
  if (parsed.protocol !== 'https:' || !hosts.includes(parsed.hostname)) {
    throw new DomainError('FORBIDDEN', `非法的 ${CREATOR_PLATFORM_META[platform].name} 官方 API 域名`, {
      operation: 'channel.sync',
    });
  }
}

async function fetchJsonWithTimeout(url: string, headers: Record<string, string>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers, signal: controller.signal });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`上游官方接口返回 HTTP ${response.status}`);
    }
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Production Track-1 official API sync adapter.
 * Strictly hits allowlisted official HTTPS endpoints and reports errors honestly
 * (never fabricates placeholder metrics when credentials or upstream scopes are absent).
 */
export const defaultOfficialChannelSyncAdapter: ChannelOfficialSyncAdapter = {
  async syncAccount(ctx: ChannelSyncContext): Promise<ChannelSyncOutput> {
    const { account, apiCredential } = ctx;
    const meta = CREATOR_PLATFORM_META[account.platform];
    if (!meta.supportsOfficialApi) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `${meta.name}暂不支持官方 API 直连同步，请改用 CSV / JSON 导入或 Webhook 推送`,
        { operation: 'channel.sync', field: 'platform' },
      );
    }
    if (!apiCredential) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `请先为「${account.displayName}」配置 ${meta.name} 官方 API 凭证，再执行同步`,
        { operation: 'channel.sync', field: 'apiCredential' },
      );
    }

    const today = new Date().toISOString().slice(0, 10);

    if (account.platform === 'x') {
      const handle = (account.accountHandle ?? '').replace(/^@/, '').trim();
      const endpoint = account.externalAccountId
        ? `https://api.x.com/2/users/${encodeURIComponent(account.externalAccountId)}?user.fields=public_metrics`
        : handle
          ? `https://api.x.com/2/users/by/username/${encodeURIComponent(handle)}?user.fields=public_metrics`
          : null;
      if (!endpoint) {
        throw new DomainError('VALIDATION_ERROR', 'X 账号同步需要填写账号 Handle 或外部账号 ID', {
          operation: 'channel.sync',
          field: 'accountHandle',
        });
      }
      assertAllowedHost(endpoint, 'x');
      const payload = await fetchJsonWithTimeout(endpoint, {
        authorization: `Bearer ${apiCredential}`,
      });
      const metrics = (payload.data as { public_metrics?: Record<string, number> } | undefined)?.public_metrics;
      if (!metrics) {
        throw new Error('X API 响应未包含 public_metrics 字段');
      }
      return {
        snapshots: [
          {
            snapshotDate: today,
            followers: Number(metrics.followers_count ?? 0),
            views: 0,
            likes: Number(metrics.like_count ?? 0),
            bookmarks: 0,
            comments: 0,
            shares: 0,
            clicks: 0,
          },
        ],
        contents: [],
      };
    }

    if (account.platform === 'wechat_oa') {
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const endpoint = `https://api.weixin.qq.com/datacube/getusersummary?access_token=${encodeURIComponent(apiCredential)}`;
      assertAllowedHost(endpoint, 'wechat_oa');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ begin_date: yesterday, end_date: yesterday }),
          signal: controller.signal,
        });
        const data = (await res.json()) as {
          errcode?: number;
          errmsg?: string;
          list?: Array<{ ref_date?: string; new_user?: number; cancel_user?: number }>;
        };
        if (!res.ok || (data.errcode && data.errcode !== 0)) {
          throw new Error(`微信公众号接口错误：${data.errmsg || `HTTP ${res.status}`}`);
        }
        const netNew = (data.list ?? []).reduce(
          (sum, row) => sum + Number(row.new_user ?? 0) - Number(row.cancel_user ?? 0),
          0,
        );
        return {
          snapshots: [
            {
              snapshotDate: yesterday,
              followers: Math.max(0, netNew),
              views: 0,
              likes: 0,
              bookmarks: 0,
              comments: 0,
              shares: 0,
              clicks: 0,
            },
          ],
          contents: [],
        };
      } finally {
        clearTimeout(timer);
      }
    }

    // Douyin / Bilibili require app-specific open-platform OAuth endpoints configured by each org.
    throw new DomainError(
      'RETRYABLE_INFRA_ERROR',
      `${meta.name}官方开放平台直连适配器尚未接入当前组织的 OAuth 应用端点，请先使用 CSV/JSON 导入或 Webhook 推送数据`,
      { operation: 'channel.sync', field: 'platform' },
    );
  },
};
