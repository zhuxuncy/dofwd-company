/**
 * Multi-platform pre-publish redline guardrails.
 * Rule design inspired by CzzzzzzJ/mdldm-maitian ("麦田", MIT License)
 * and adapted for dofwd-company's multi-enterprise campaign review flow.
 */
import type {
  GuardrailPlatform,
  PublishGuardrailIssue,
  PublishGuardrailReport,
} from '@dofwd-company/contracts';

const PLATFORM_LABELS: Record<GuardrailPlatform, string> = {
  xiaohongshu: '小红书',
  douyin: '抖音',
  bilibili: '哔哩哔哩',
  x: 'X',
  wechat_article: '微信公众号',
  zhihu: '知乎',
  short_post: '短帖',
  landing_page: '专属落地页',
  other: '通用渠道',
};

const EXTERNAL_URL_RE = /https?:\/\/[^\s<>()]+/i;
const BARE_DOMAIN_RE = /\b(?:www\.[a-z0-9-]+\.[a-z]{2,}|[a-z0-9-]+\.(?:com|cn|net|io|ai|app|me|co|org)\/[^\s]*)/i;
const HARD_DIVERSION_TERMS = [
  '加微',
  '加V',
  '加v',
  '微信号',
  'vx:',
  'vx：',
  'wx:',
  'wx：',
  '私信我',
  '私信领',
  '评论区领',
  '主页领',
  '看主页',
  '戳主页',
  '搜公众号',
  '淘宝搜',
  '站外联系',
  '站外领',
] as const;

const SENSITIVE_ABSOLUTE_TERMS = [
  '全网第一',
  '最牛',
  '100%有效',
  '国家级',
  '永久免费',
  '稳赚不赔',
  '顶级唯一',
] as const;

const OVERSEAS_MODEL_RE =
  /\b(?:Claude|ChatGPT|GPT-?4[o\w-]*|GPT-?5[\w-]*|OpenAI|Gemini|Midjourney|Sora|Anthropic)\b/i;

const HASHTAG_RE = /#([^\s#]{1,32})/g;

export interface GuardrailEvaluationInput {
  contentFormat?: string | null;
  channel?: string | null;
  slug?: string | null;
  title?: string | null;
  headline?: string | null;
  body?: string | null;
  hashtags?: string[] | null;
  destinationUrl?: string | null;
  coverAspectRatio?: string | null;
  hasVideoAsset?: boolean;
  xhsOverseasModelGuardEnabled?: boolean;
  now?: Date;
}

export function inferGuardrailPlatform(
  contentFormat?: string | null,
  channel?: string | null,
): GuardrailPlatform {
  const raw = `${contentFormat ?? ''} ${channel ?? ''}`.toLowerCase();
  if (raw.includes('xiaohongshu') || raw.includes('xhs') || raw.includes('小红书')) return 'xiaohongshu';
  if (raw.includes('douyin') || raw.includes('short_video') || raw.includes('抖音') || raw.includes('短视频')) {
    return 'douyin';
  }
  if (raw.includes('bilibili') || raw.includes('bili') || raw.includes('b站') || raw.includes('哔哩')) {
    return 'bilibili';
  }
  if (raw.includes('wechat_article') || raw.includes('wechat_oa') || raw.includes('公众号')) {
    return 'wechat_article';
  }
  if (raw.includes('zhihu') || raw.includes('知乎')) return 'zhihu';
  if (raw.includes('landing_page') || raw.includes('落地页')) return 'landing_page';
  if (/(^|[\s_-])(x|twitter)([\s_-]|$)/.test(raw)) return 'x';
  if (raw.includes('short_post') || raw.includes('短帖')) return 'short_post';
  return 'other';
}

export function buildStandardUtmUrl(
  baseUrl: string,
  platform: string,
  campaignSlug: string,
): string | null {
  const trimmed = baseUrl.trim();
  if (!trimmed) return null;
  try {
    const isRelative = trimmed.startsWith('/');
    const parsed = new URL(trimmed, isRelative ? 'https://placeholder.local' : undefined);
    if (!isRelative && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.searchParams.has('utm_source')) {
      parsed.searchParams.set('utm_source', platform || 'channel');
    }
    if (!parsed.searchParams.has('utm_medium')) {
      parsed.searchParams.set('utm_medium', 'organic');
    }
    parsed.searchParams.set('utm_campaign', campaignSlug || 'campaign');
    return isRelative ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.toString();
  } catch {
    return null;
  }
}

function findMatchedTerm(text: string, terms: readonly string[]): string | null {
  const lower = text.toLowerCase();
  for (const term of terms) {
    if (lower.includes(term.toLowerCase())) return term;
  }
  return null;
}

function countUniqueHashtags(body: string, explicitTags?: string[] | null): string[] {
  const unique = new Set<string>();
  for (const tag of explicitTags ?? []) {
    const clean = tag.replace(/^#+/, '').trim().toLowerCase();
    if (clean) unique.add(clean);
  }
  for (const match of body.matchAll(HASHTAG_RE)) {
    const clean = (match[1] ?? '').trim().toLowerCase();
    if (clean) unique.add(clean);
  }
  return [...unique];
}

function charCount(text: string): number {
  return [...text.trim()].length;
}

export function evaluatePublishGuardrails(input: GuardrailEvaluationInput): PublishGuardrailReport {
  const platform = inferGuardrailPlatform(input.contentFormat, input.channel);
  const titleText = (input.headline?.trim() || input.title?.trim() || '').trim();
  const bodyText = (input.body ?? '').trim();
  const combined = `${titleText}\n${bodyText}`;
  const xhsModelGuard = Boolean(input.xhsOverseasModelGuardEnabled);
  const issues: PublishGuardrailIssue[] = [];
  let suggestedUtmUrl: string | null = null;

  const push = (issue: PublishGuardrailIssue) => issues.push(issue);

  const matchedUrl = EXTERNAL_URL_RE.exec(combined)?.[0] ?? BARE_DOMAIN_RE.exec(combined)?.[0] ?? null;
  const matchedDiversion = findMatchedTerm(combined, HARD_DIVERSION_TERMS);
  const matchedSensitive = findMatchedTerm(combined, SENSITIVE_ABSOLUTE_TERMS);

  if (platform === 'xiaohongshu') {
    const titleLen = charCount(titleText);
    if (titleLen > 20) {
      push({
        id: 'xhs_title_length',
        platform,
        severity: 'blocking',
        title: `小红书标题超出 20 字（当前 ${titleLen} 字）`,
        detail: '小红书笔记标题硬上限为 20 个字符，超出部分将被截断或影响推荐分发，请精简标题后再审。',
        matched: titleText.slice(0, 26),
      });
    }
    if (matchedUrl) {
      push({
        id: 'xhs_external_url',
        platform,
        severity: 'blocking',
        title: '小红书正文或标题包含外链',
        detail: '小红书严禁在笔记中直接出现外部网址或域名，极易触发判罚或限流，请移除后改用合规引导。',
        matched: matchedUrl,
      });
    }
    if (matchedDiversion) {
      push({
        id: 'xhs_hard_diversion',
        platform,
        severity: 'blocking',
        title: '小红书包含硬导流违禁词',
        detail: `检测到「${matchedDiversion}」等站外引流表达，请改为场景化价值收尾。`,
        matched: matchedDiversion,
      });
    }
    if (input.coverAspectRatio && input.coverAspectRatio !== '3:4' && input.coverAspectRatio !== '1:1') {
      push({
        id: 'xhs_cover_ratio',
        platform,
        severity: 'warning',
        title: `封面比例建议为 3:4 竖版（当前 ${input.coverAspectRatio}）`,
        detail: '小红书双列信息流中 3:4（1080×1440）点击率与首屏完整度最佳，建议补充竖版封面。',
      });
    }
    if (matchedSensitive) {
      push({
        id: 'xhs_sensitive_claims',
        platform,
        severity: 'warning',
        title: '存在绝对化/敏感宣传词风险',
        detail: `检测到「${matchedSensitive}」，建议替换为可核验的具体事实或 L2 证据数据。`,
        matched: matchedSensitive,
      });
    }
    if (xhsModelGuard) {
      const modelMatch = OVERSEAS_MODEL_RE.exec(combined)?.[0];
      if (modelMatch) {
        push({
          id: 'xhs_overseas_model_name',
          platform,
          severity: 'warning',
          title: '检测到海外模型品牌词（企业已开启提醒）',
          detail: `检测到「${modelMatch}」，按企业小红书风控策略建议改为通用表述（如“主流大模型 / AI 助手”）。`,
          matched: modelMatch,
        });
      }
    }
  } else if (platform === 'douyin') {
    const titleLen = charCount(titleText);
    if (titleLen > 30) {
      push({
        id: 'dy_title_length',
        platform,
        severity: 'blocking',
        title: `抖音标题超出 30 字（当前 ${titleLen} 字）`,
        detail: '抖音作品标题超过 30 字会影响首屏钩子展示，建议控制在 30 字以内。',
        matched: titleText.slice(0, 36),
      });
    }
    const tags = countUniqueHashtags(bodyText, input.hashtags);
    if (tags.length > 5) {
      push({
        id: 'dy_hashtag_limit',
        platform,
        severity: 'blocking',
        title: `抖音话题标签超过 5 个（当前 ${tags.length} 个）`,
        detail: '过多标签会稀释人群标签精准度，请精简至 5 个核心话题以内。',
        matched: tags.slice(0, 7).map((t) => `#${t}`).join(' '),
      });
    }
    if (matchedUrl) {
      push({
        id: 'dy_external_url',
        platform,
        severity: 'blocking',
        title: '抖音内容包含外链网址',
        detail: '抖音口播或文案中直接放置外链易触发限流或下架，请移除外部网址。',
        matched: matchedUrl,
      });
    }
    if (matchedDiversion) {
      push({
        id: 'dy_hard_diversion',
        platform,
        severity: 'blocking',
        title: '抖音包含硬导流话术',
        detail: `检测到「${matchedDiversion}」，请改为合规互动引导。`,
        matched: matchedDiversion,
      });
    }
    if (input.coverAspectRatio && input.coverAspectRatio !== '9:16' && input.coverAspectRatio !== '3:4') {
      push({
        id: 'dy_cover_ratio',
        platform,
        severity: 'warning',
        title: `抖音封面建议为 9:16 竖屏（当前 ${input.coverAspectRatio}）`,
        detail: '竖屏 9:16（1080×1920）在抖音推荐流体验最佳。',
      });
    }
    if (input.hasVideoAsset || input.contentFormat === 'short_video') {
      push({
        id: 'dy_video_faststart',
        platform,
        severity: 'warning',
        title: '成片上传前建议确认 MP4 faststart（moov 前置）',
        detail: '开启 -movflags +faststart 可加快抖音与移动端首帧秒开，避免黑屏加载。',
      });
    }
    if (matchedSensitive) {
      push({
        id: 'dy_sensitive_claims',
        platform,
        severity: 'warning',
        title: '存在绝对化/敏感宣传词风险',
        detail: `检测到「${matchedSensitive}」，建议替换为可核验的客观描述。`,
        matched: matchedSensitive,
      });
    }
  } else {
    // Bilibili / X / WeChat OA / Zhihu / Short post / Landing page
    const candidateBaseUrl = (input.destinationUrl?.trim() || EXTERNAL_URL_RE.exec(bodyText)?.[0] || '').trim();
    if (candidateBaseUrl) {
      const hasUtmCampaign = /[?&]utm_campaign=/i.test(candidateBaseUrl);
      if (!hasUtmCampaign) {
        suggestedUtmUrl = buildStandardUtmUrl(
          candidateBaseUrl,
          platform === 'other' ? (input.channel ?? 'channel') : platform,
          input.slug?.trim() || 'campaign',
        );
        push({
          id: 'utm_campaign_missing',
          platform,
          severity: 'warning',
          title: '链接缺少 utm_campaign 归因参数',
          detail: '建议附带标准 utm_campaign 参数，以便在「推广效果复盘」中准确追踪导流点击与留资漏斗。',
          matched: candidateBaseUrl,
        });
      }
    }
    if (
      (platform === 'bilibili' || platform === 'wechat_article') &&
      input.coverAspectRatio &&
      input.coverAspectRatio !== '16:9' &&
      input.coverAspectRatio !== '4:3'
    ) {
      push({
        id: 'media_aspect_ratio',
        platform,
        severity: 'warning',
        title: `${PLATFORM_LABELS[platform]}封面建议为横版 16:9（当前 ${input.coverAspectRatio}）`,
        detail: '横版封面在订阅流与播放器预览中裁切最少。',
      });
    }
    if (input.hasVideoAsset) {
      push({
        id: 'video_faststart',
        platform,
        severity: 'warning',
        title: '视频成片建议确认 MP4 faststart（moov 前置）',
        detail: '确保导出时已启用 faststart 以提升浏览器与移动端秒开速度。',
      });
    }
    if (matchedSensitive) {
      push({
        id: 'sensitive_claims',
        platform,
        severity: 'warning',
        title: '存在绝对化/敏感宣传词风险',
        detail: `检测到「${matchedSensitive}」，建议替换为可核验的客观描述。`,
        matched: matchedSensitive,
      });
    }
  }

  const blockingCount = issues.filter((i) => i.severity === 'blocking').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  return {
    platform,
    platformLabel: PLATFORM_LABELS[platform],
    checkedAt: (input.now ?? new Date()).toISOString(),
    ok: blockingCount === 0,
    blockingCount,
    warningCount,
    issues,
    suggestedUtmUrl,
    xhsOverseasModelGuardEnabled: xhsModelGuard,
  };
}
