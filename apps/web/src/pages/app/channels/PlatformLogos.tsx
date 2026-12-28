import type { CreatorPlatform } from '../../../api/client';

export interface PlatformConfig {
  key: CreatorPlatform;
  label: string;
  shortTag: string;
  handlePlaceholder: string;
  supportsOfficialApi: boolean;
  externalIdLabel?: string;
  externalIdPlaceholder?: string;
  credentialLabel: string;
  credentialPlaceholder: string;
  recommendedMethodLabel: string;
  apiStatusBadge: string;
  apiRealityGuide: string;
  brandColor: string;
  csvExampleUrl: string;
  csvSampleTitlePrefix: string;
}

export const CREATOR_PLATFORM_CONFIG: readonly PlatformConfig[] = [
  {
    key: 'xiaohongshu',
    label: '小红书',
    shortTag: '图文 / 笔记',
    handlePlaceholder: '例如：@Airumo官方 或小红书号',
    supportsOfficialApi: false,
    credentialLabel: '',
    credentialPlaceholder: '',
    recommendedMethodLabel: '推荐：创作者后台导出 CSV 上传，或日常快捷录入',
    apiStatusBadge: '仅 CSV / Webhook',
    apiRealityGuide:
      '小红书开放平台当前主要面向电商与商家，不向普通创作者开放数据导出 API。建议直接从创作者后台导出 CSV 表格拖入上传，或使用下方加密 Webhook 接收自动化采集脚本推送。',
    brandColor: '#FF2442',
    csvExampleUrl: 'https://www.xiaohongshu.com/explore/sample-note-01',
    csvSampleTitlePrefix: 'xhs',
  },
  {
    key: 'douyin',
    label: '抖音',
    shortTag: '短视频',
    handlePlaceholder: '例如：@Airumo 或抖音号',
    supportsOfficialApi: true,
    externalIdLabel: 'OpenID / 外部账号 ID（选填）',
    externalIdPlaceholder: '抖音开放平台返回的 open_id',
    credentialLabel: '开放平台 Access Token',
    credentialPlaceholder: '粘贴企业开发者 OAuth Access Token',
    recommendedMethodLabel: '推荐：CSV 上传 / 快捷录入（官方接口需企业审核）',
    apiStatusBadge: '开放平台 OAuth',
    apiRealityGuide:
      '抖音开放平台视频与粉丝数据接口需要企业资质与应用审核。日常建议先用 CSV 上传或快捷录入；如已完成企业应用对接，可在此保存凭证（当前组织直连适配器需另行绑定 OAuth 端点），也可使用 Webhook 同步。',
    brandColor: '#111114',
    csvExampleUrl: 'https://www.douyin.com/video/sample-01',
    csvSampleTitlePrefix: 'dy',
  },
  {
    key: 'x',
    label: 'X',
    shortTag: '全球推文',
    handlePlaceholder: '例如：@airumo_app',
    supportsOfficialApi: true,
    externalIdLabel: 'X 数字 User ID（选填，留空自动按 @Handle 查询）',
    externalIdPlaceholder: '例如：1728394021849',
    credentialLabel: 'X API v2 Bearer Token',
    credentialPlaceholder: '粘贴 X Developer Portal 生成的 Bearer Token',
    recommendedMethodLabel: '支持：CSV / 快捷录入，或配置 API v2 Bearer Token 直连',
    apiStatusBadge: 'API v2 按量直连',
    apiRealityGuide:
      'X 已切换为按量预付费（Pay-per-Use）计费，读取自有账号公开指标成本很低。填入 Bearer Token 并确保填写了 @Handle 或 User ID，即可一键拉取粉丝与点赞等公开指标；也可随时使用 CSV 或快捷录入兜底。',
    brandColor: '#111114',
    csvExampleUrl: 'https://x.com/airumo_app/status/sample01',
    csvSampleTitlePrefix: 'x',
  },
  {
    key: 'bilibili',
    label: '哔哩哔哩',
    shortTag: '中长视频',
    handlePlaceholder: '例如：Airumo官方 或 UID',
    supportsOfficialApi: true,
    externalIdLabel: 'UP 主 UID / OpenID（选填）',
    externalIdPlaceholder: '例如：3546123456',
    credentialLabel: '开放平台凭证（Access Token）',
    credentialPlaceholder: '粘贴 B 站开放平台授权 Access Token',
    recommendedMethodLabel: '推荐：创作中心 CSV 上传 / 快捷录入',
    apiStatusBadge: '开放平台 OAuth',
    apiRealityGuide:
      '哔哩哔哩开放平台深度创作数据接口需要应用与场景审核。日常建议先从创作中心导出 CSV 或快捷录入；如需自动化采集，可优先使用下方加密 Webhook 推送，或保存凭证待组织 OAuth 端点接入。',
    brandColor: '#00AEEC',
    csvExampleUrl: 'https://www.bilibili.com/video/BV1sample01',
    csvSampleTitlePrefix: 'bili',
  },
  {
    key: 'wechat_oa',
    label: '微信公众号',
    shortTag: '图文长文',
    handlePlaceholder: '例如：Airumo 或公众号微信号',
    supportsOfficialApi: true,
    externalIdLabel: '公众号原始 ID / AppID（选填）',
    externalIdPlaceholder: '例如：wx1234567890abcdef',
    credentialLabel: '接口 Access Token（仅已认证公众号）',
    credentialPlaceholder: '粘贴公众号服务端获取的 access_token',
    recommendedMethodLabel: '已认证号可直连 Data Cube；未认证号用 CSV / 快捷录入',
    apiStatusBadge: '已认证公众号接口',
    apiRealityGuide:
      '微信公众号 Data Cube（getusersummary）仅限已认证公众号调用，可填入有效期 2 小时的 access_token 拉取昨日粉丝净增数据。未认证的个人订阅号请直接导出后台 CSV 上传或快捷录入。',
    brandColor: '#07C160',
    csvExampleUrl: 'https://mp.weixin.qq.com/s/sample-01',
    csvSampleTitlePrefix: 'wx',
  },
];

export const PLATFORM_CONFIG_MAP: Record<CreatorPlatform, PlatformConfig> = Object.fromEntries(
  CREATOR_PLATFORM_CONFIG.map((cfg) => [cfg.key, cfg]),
) as Record<CreatorPlatform, PlatformConfig>;

export const CHANNEL_SOURCE_LABELS: Record<string, string> = {
  official_api: '官方 API',
  csv_import: 'CSV 导入',
  json_import: '快捷录入',
  webhook: 'Webhook',
};

function formatOffsetDate(daysOffset: number): string {
  const date = new Date(Date.now() + daysOffset * 86_400_000);
  return date.toISOString().slice(0, 10);
}

/**
 * Generates a UTF-8 CSV template matching parseChannelCsv bilingual aliases so users can
 * fill numbers in Excel / Numbers and upload directly without renaming columns.
 */
export function buildPlatformCsvTemplate(platform: CreatorPlatform): {
  filename: string;
  content: string;
} {
  const cfg = PLATFORM_CONFIG_MAP[platform];
  const yesterday = formatOffsetDate(-1);
  const today = formatOffsetDate(0);
  const lines = [
    '日期,粉丝数,阅读量,点赞,收藏,评论,转发,导流点击',
    `${yesterday},1280,8600,420,210,36,24,118`,
    `${today},1345,10450,530,285,48,31,152`,
    '',
    '作品ID,标题,链接,发布时间,阅读量,点赞,收藏,评论,分享,点击',
    `${cfg.csvSampleTitlePrefix}-sample-01,示例：把多平台灵感整理到同一个协作空间,${cfg.csvExampleUrl},${yesterday},6200,310,165,28,19,86`,
  ];
  return {
    filename: `${platform}-channel-template.csv`,
    content: `\uFEFF${lines.join('\n')}\n`,
  };
}

export function triggerCsvTemplateDownload(platform: CreatorPlatform): void {
  const { filename, content } = buildPlatformCsvTemplate(platform);
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function PlatformGlyph({ platform }: { platform: CreatorPlatform }) {
  switch (platform) {
    case 'xiaohongshu':
      // Crisp stylized open-notebook / bold "RED" stamp mark that stays legible at 18px-36px.
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4.6 7.4C4.6 6.74 5.14 6.2 5.8 6.2h4.2c1.1 0 2 .9 2 2v9.6c-.55-.42-1.24-.66-2-.66H5.8c-.66 0-1.2-.54-1.2-1.2V7.4Z"
            fill="#FFFFFF"
          />
          <path
            d="M19.4 7.4c0-.66-.54-1.2-1.2-1.2H14c-1.1 0-2 .9-2 2v9.6c.55-.42 1.24-.66 2-.66h4.2c.66 0 1.2-.54 1.2-1.2V7.4Z"
            fill="#FFFFFF"
            fillOpacity="0.88"
          />
          <rect x="6.5" y="9.1" width="3.5" height="1.45" rx="0.72" fill="#FF2442" />
          <rect x="6.5" y="12.2" width="2.8" height="1.45" rx="0.72" fill="#FF2442" />
          <circle cx="15.8" cy="10.2" r="1.45" fill="#FF2442" />
          <rect x="14.1" y="12.8" width="3.4" height="1.4" rx="0.7" fill="#FF2442" />
        </svg>
      );
    case 'douyin':
      // Iconic chromatic-offset musical note mark.
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M14.35 4.2v9.75a3.35 3.35 0 1 1-2.55-3.25V7.9a6.05 6.05 0 1 0 5.3 6v-5.3a5.8 5.8 0 0 0 3.35 1.07V6.95a3.38 3.38 0 0 1-3.35-2.75h-2.75Z"
            fill="#25F4EE"
            transform="translate(-0.7 -0.45)"
          />
          <path
            d="M14.35 4.2v9.75a3.35 3.35 0 1 1-2.55-3.25V7.9a6.05 6.05 0 1 0 5.3 6v-5.3a5.8 5.8 0 0 0 3.35 1.07V6.95a3.38 3.38 0 0 1-3.35-2.75h-2.75Z"
            fill="#FE2C55"
            transform="translate(0.7 0.45)"
          />
          <path
            d="M14.35 4.2v9.75a3.35 3.35 0 1 1-2.55-3.25V7.9a6.05 6.05 0 1 0 5.3 6v-5.3a5.8 5.8 0 0 0 3.35 1.07V6.95a3.38 3.38 0 0 1-3.35-2.75h-2.75Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case 'x':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M17.65 4.5h2.52l-5.5 6.28 6.47 8.72h-5.07l-3.97-5.2-4.55 5.2H5.03l5.88-6.72L4.7 4.5h5.2l3.59 4.75L17.65 4.5Zm-.88 13.48h1.4L9.14 5.94H7.64l9.13 12.04Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case 'bilibili':
      // Classic Bilibili rounded TV with antennae & angled eyes.
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M7.6 4.7 10.3 7.4M16.4 4.7 13.7 7.4"
            stroke="#FFFFFF"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
          <rect
            x="4.2"
            y="7.8"
            width="15.6"
            height="11"
            rx="3.1"
            stroke="#FFFFFF"
            strokeWidth="1.9"
            fill="#FFFFFF"
            fillOpacity="0.16"
          />
          <path
            d="M8.3 12.3l1.9.75M15.7 12.3l-1.9.75"
            stroke="#FFFFFF"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
          <path
            d="M10.4 15.35c.5.5 2.7.5 3.2 0"
            stroke="#FFFFFF"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'wechat_oa':
      // Classic WeChat dual overlapping speech bubbles.
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M9.8 5.4c-3.45 0-6.25 2.34-6.25 5.22 0 1.63.9 3.09 2.3 4.05l-.58 2.02 2.27-1.14c.71.19 1.47.29 2.26.29.27 0 .54-.01.8-.04a4.4 4.4 0 0 1-.23-1.41c0-2.73 2.66-4.95 5.95-4.95.15 0 .3 0 .45.02C15.96 7.12 13.18 5.4 9.8 5.4Z"
            fill="#FFFFFF"
          />
          <circle cx="7.7" cy="9.6" r="0.85" fill="#07C160" />
          <circle cx="11.4" cy="9.6" r="0.85" fill="#07C160" />
          <path
            d="M15.95 10.6c-2.78 0-5.05 1.88-5.05 4.2 0 2.32 2.27 4.2 5.05 4.2.62 0 1.21-.09 1.76-.26l1.82.91-.46-1.61c1.16-.77 1.93-1.94 1.93-3.24 0-2.32-2.27-4.2-5.05-4.2Z"
            fill="#FFFFFF"
          />
          <circle cx="14.3" cy="14.2" r="0.72" fill="#07C160" />
          <circle cx="17.5" cy="14.2" r="0.72" fill="#07C160" />
        </svg>
      );
  }
}

export function PlatformLogo({
  platform,
  size = 28,
}: {
  platform: CreatorPlatform;
  size?: number;
}) {
  const isDarkBg = platform === 'douyin' || platform === 'x';
  const cfg = PLATFORM_CONFIG_MAP[platform];
  return (
    <span
      className={`ch-logo-badge ${isDarkBg ? 'is-dark-brand' : ''}`}
      style={{
        width: size,
        height: size,
        backgroundColor: cfg.brandColor,
        borderRadius: Math.max(6, Math.round(size * 0.28)),
      }}
      aria-hidden="true"
    >
      <span
        className="ch-logo-glyph"
        style={{ width: Math.round(size * 0.68), height: Math.round(size * 0.68) }}
      >
        <PlatformGlyph platform={platform} />
      </span>
    </span>
  );
}

export function PlatformPill({
  platform,
  size = 18,
}: {
  platform: CreatorPlatform;
  size?: number;
}) {
  const cfg = PLATFORM_CONFIG_MAP[platform];
  return (
    <span className="ch-platform-pill">
      <PlatformLogo platform={platform} size={size} />
      <span>{cfg.label}</span>
    </span>
  );
}
