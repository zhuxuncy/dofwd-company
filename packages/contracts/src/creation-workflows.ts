import { z } from 'zod';
import { IMAGE_ASPECT_RATIOS, type ImageAspectRatio } from './domains.js';
import {
  VISUAL_CARD_LAYOUTS,
  VISUAL_CARD_THEMES,
  type VisualCardLayout,
  type VisualCardTheme,
} from './visual-studio.js';

export const CREATIVE_ARCHETYPES = [
  'promo_poster',
  'product_news',
  'tutorial_guide',
  'comparison_review',
  'short_opinion',
  'longform_video',
] as const;
export type CreativeArchetype = (typeof CREATIVE_ARCHETYPES)[number];

export const VISUAL_MOODS = [
  'poster_impact',
  'editorial_news',
  'soft_tutorial',
  'crisp_comparison',
  'minimal_post',
  'story_longform',
] as const;
export type VisualMood = (typeof VISUAL_MOODS)[number];

export const CREATION_STAGES = [
  'brief',
  'copy_draft',
  'copy_approved',
  'storyboard_draft',
  'storyboard_approved',
  'visuals_ready',
  'in_review',
  'published',
] as const;
export type CreationStage = (typeof CREATION_STAGES)[number];

export interface CreativeArchetypeMeta {
  id: CreativeArchetype;
  label: string;
  purpose: string;
  audienceGoal: string;
  minImages: number;
  maxImages: number;
  visualMood: VisualMood;
  defaultTheme: VisualCardTheme;
  recommendedLayouts: readonly VisualCardLayout[];
  copyVisualRule: string;
}

export const CREATIVE_ARCHETYPE_CATALOG: Readonly<Record<CreativeArchetype, CreativeArchetypeMeta>> = {
  promo_poster: {
    id: 'promo_poster',
    label: '推广海报 / 活动公告',
    purpose: '单张强视觉记忆，一眼传达核心卖点与行动号召',
    audienceGoal: '立刻记住主张并产生点击/体验冲动',
    minImages: 1,
    maxImages: 1,
    visualMood: 'poster_impact',
    defaultTheme: 'glass',
    recommendedLayouts: ['promo_poster'],
    copyVisualRule: '少字高冲击：主标题聚焦一个钩子，卖点不超过 3 个短标签，底部只放 1 个明确 CTA。',
  },
  product_news: {
    id: 'product_news',
    label: '产品资讯 / 功能上新',
    purpose: '清晰准确发布更新亮点、适用变化与使用入口',
    audienceGoal: '30 秒内看懂上新了什么、对自己有什么用',
    minImages: 1,
    maxImages: 3,
    visualMood: 'editorial_news',
    defaultTheme: 'swiss',
    recommendedLayouts: ['news_brief', 'feature_spotlight', 'cta'],
    copyVisualRule: '事实优先、刊头清晰：先给快讯总览，再按需要补 1 张核心功能拆解与 1 张入口引导。',
  },
  tutorial_guide: {
    id: 'tutorial_guide',
    label: '种草科普 / 场景教程',
    purpose: '通过递进式图文把陌生功能讲成读者立刻能照做的实用指南',
    audienceGoal: '看懂价值、收藏备用并愿意亲自尝试',
    minImages: 3,
    maxImages: 6,
    visualMood: 'soft_tutorial',
    defaultTheme: 'glass',
    recommendedLayouts: ['editorial_cover', 'bento_grid', 'step_flow', 'feature_spotlight', 'cta'],
    copyVisualRule: '整组必须有清晰起承转合：钩子封面 → 全景/痛点 → 步骤/方法 → 边界与行动收口；严禁每页构图雷同。',
  },
  comparison_review: {
    id: 'comparison_review',
    label: '对比评测 / 选型指南',
    purpose: '用真实事实与维度对比帮助读者判断适不适合自己',
    audienceGoal: '信任结论并明确选型依据',
    minImages: 3,
    maxImages: 5,
    visualMood: 'crisp_comparison',
    defaultTheme: 'swiss',
    recommendedLayouts: ['editorial_cover', 'comparison', 'stat_highlight', 'cta'],
    copyVisualRule: '口径克制、证据可查：先给结论视角，再拆对比维度与关键指标，避免空洞拉踩。',
  },
  short_opinion: {
    id: 'short_opinion',
    label: '观点短评 / 轻互动短帖',
    purpose: '放大一句鲜明观点或关键数字，引发评论与转发共鸣',
    audienceGoal: '停下来认同/讨论，轻量互动',
    minImages: 0,
    maxImages: 2,
    visualMood: 'minimal_post',
    defaultTheme: 'editorial',
    recommendedLayouts: ['quote', 'stat_highlight'],
    copyVisualRule: '文字够强可不配图；若配图只挑 1 个金句或 1 组核心数字做视觉放大。',
  },
  longform_video: {
    id: 'longform_video',
    label: '深度长文 / 短视频脚本',
    purpose: '系统讲透一个议题或通过分秒视听脚本拉高完播与转化',
    audienceGoal: '完整消费内容并建立专业信任',
    minImages: 1,
    maxImages: 6,
    visualMood: 'story_longform',
    defaultTheme: 'editorial',
    recommendedLayouts: ['editorial_cover', 'feature_spotlight', 'step_flow', 'stat_highlight'],
    copyVisualRule: '长文先定大纲与全文再配封面及章节图；短视频先定分秒口播台词再规划分镜画面。',
  },
};

export interface ChannelWorkflowStage {
  key: 'brief' | 'copy' | 'storyboard' | 'visuals' | 'review' | 'publish';
  label: string;
  requiresUserGate: boolean;
  summary: string;
}

export interface ChannelCreationWorkflow {
  channel: string;
  label: string;
  defaultAspectRatio: ImageAspectRatio;
  mediaMode: 'cards' | 'longform_cards' | 'light_post' | 'video' | 'landing';
  stages: readonly ChannelWorkflowStage[];
}

export const CHANNEL_CREATION_WORKFLOWS: Readonly<Record<string, ChannelCreationWorkflow>> = {
  xiaohongshu: {
    channel: 'xiaohongshu',
    label: '小红书图文',
    defaultAspectRatio: '3:4',
    mediaMode: 'cards',
    stages: [
      { key: 'brief', label: '调研选题', requiresUserGate: false, summary: '明确作品目的、事实依据与受众' },
      { key: 'copy', label: '文案定稿', requiresUserGate: true, summary: '产出标题、口语正文与标签，确认后进入配图规划' },
      { key: 'storyboard', label: '图片组企划', requiresUserGate: true, summary: '确定张数、整组叙事弧线与每张角色/含义/递进' },
      { key: 'visuals', label: '出图自检', requiresUserGate: false, summary: '按企划逐张出图并视觉自检，支持单张原位精修' },
      { key: 'review', label: '红线审校', requiresUserGate: true, summary: '红线体检与人工 L3 审校批准' },
      { key: 'publish', label: '发布回填', requiresUserGate: false, summary: '导出发布并回填真实小红书笔记链接' },
    ],
  },
  wechat_oa: {
    channel: 'wechat_oa',
    label: '微信公众号长文',
    defaultAspectRatio: '16:9',
    mediaMode: 'longform_cards',
    stages: [
      { key: 'brief', label: '大纲核验', requiresUserGate: false, summary: '确定论点结构与证据材料' },
      { key: 'copy', label: '长文定稿', requiresUserGate: true, summary: '完成全文与小标题排版并确认' },
      { key: 'storyboard', label: '配图规划', requiresUserGate: true, summary: '规划 1 张主封面与 1–3 张章节视觉图' },
      { key: 'visuals', label: '出图自检', requiresUserGate: false, summary: '渲染封面与章节图并核对文字清晰度' },
      { key: 'review', label: '红线审校', requiresUserGate: true, summary: '合规校验与人工批准' },
      { key: 'publish', label: '发布回填', requiresUserGate: false, summary: '手动发布并回填文章链接' },
    ],
  },
  x: {
    channel: 'x',
    label: '即刻 / X 短帖',
    defaultAspectRatio: '16:9',
    mediaMode: 'light_post',
    stages: [
      { key: 'brief', label: '选题定位', requiresUserGate: false, summary: '提炼单一核心观点或数据钩子' },
      { key: 'copy', label: '短帖定稿', requiresUserGate: true, summary: '完成短帖/串推正文并确认' },
      { key: 'storyboard', label: '按需配图', requiresUserGate: false, summary: '决定 0–2 张轻配图（纯文字够强可跳过）' },
      { key: 'visuals', label: '出图自检', requiresUserGate: false, summary: '如需配图则生成并视觉自检' },
      { key: 'review', label: '红线审校', requiresUserGate: true, summary: '人工审校批准' },
      { key: 'publish', label: '发布回填', requiresUserGate: false, summary: '发布并回填帖子链接' },
    ],
  },
  douyin: {
    channel: 'douyin',
    label: '抖音短视频',
    defaultAspectRatio: '9:16',
    mediaMode: 'video',
    stages: [
      { key: 'brief', label: '选题钩子', requiresUserGate: false, summary: '明确前 3 秒钩子与核心结论' },
      { key: 'copy', label: '口播脚本', requiresUserGate: true, summary: '先定分秒口播台词并确认' },
      { key: 'storyboard', label: '分镜规划', requiresUserGate: true, summary: '确认每镜画面来源与视觉衔接' },
      { key: 'visuals', label: '素材合成', requiresUserGate: false, summary: '绑定画面、配音字幕并合成 MP4 预览' },
      { key: 'review', label: '红线审校', requiresUserGate: true, summary: '人工审校批准' },
      { key: 'publish', label: '发布回填', requiresUserGate: false, summary: '发布并回填视频链接' },
    ],
  },
  bilibili: {
    channel: 'bilibili',
    label: 'B 站视频 / 图文',
    defaultAspectRatio: '16:9',
    mediaMode: 'video',
    stages: [
      { key: 'brief', label: '选题大纲', requiresUserGate: false, summary: '确认讲解视角与事实来源' },
      { key: 'copy', label: '脚本定稿', requiresUserGate: true, summary: '完成分段口播/正文并确认' },
      { key: 'storyboard', label: '封面与分镜', requiresUserGate: true, summary: '规划横版封面与关键画面' },
      { key: 'visuals', label: '制作合成', requiresUserGate: false, summary: '完成视觉素材与合成预览' },
      { key: 'review', label: '红线审校', requiresUserGate: true, summary: '人工审校批准' },
      { key: 'publish', label: '发布回填', requiresUserGate: false, summary: '发布并回填稿件链接' },
    ],
  },
  zhihu: {
    channel: 'zhihu',
    label: '知乎深度答疑',
    defaultAspectRatio: '16:9',
    mediaMode: 'longform_cards',
    stages: [
      { key: 'brief', label: '问题拆解', requiresUserGate: false, summary: '明确核心论点与引用证据' },
      { key: 'copy', label: '正文定稿', requiresUserGate: true, summary: '完成结构化论证与正文并确认' },
      { key: 'storyboard', label: '结构图规划', requiresUserGate: false, summary: '按需规划 1–2 张核心框架/对比图' },
      { key: 'visuals', label: '出图自检', requiresUserGate: false, summary: '生成结构图并复核清晰度' },
      { key: 'review', label: '红线审校', requiresUserGate: true, summary: '合规校验与人工批准' },
      { key: 'publish', label: '发布回填', requiresUserGate: false, summary: '发布并回填回答链接' },
    ],
  },
  landing_page: {
    channel: 'landing_page',
    label: '公开落地页',
    defaultAspectRatio: '16:9',
    mediaMode: 'landing',
    stages: [
      { key: 'brief', label: '转化目标', requiresUserGate: false, summary: '确认受众与单一转化动作' },
      { key: 'copy', label: '页面文案', requiresUserGate: true, summary: '定稿主标题、卖点模块与 CTA' },
      { key: 'storyboard', label: '头图规划', requiresUserGate: false, summary: '规划主视觉与证据截图' },
      { key: 'visuals', label: '素材就绪', requiresUserGate: false, summary: '完成视觉素材与预览' },
      { key: 'review', label: '红线审校', requiresUserGate: true, summary: '人工批准后可上线' },
      { key: 'publish', label: '上线追踪', requiresUserGate: false, summary: '发布公开页并观察转化漏斗' },
    ],
  },
};

export function getChannelCreationWorkflow(channel?: string | null): ChannelCreationWorkflow {
  const key = (channel ?? '').trim().toLowerCase();
  if (key && CHANNEL_CREATION_WORKFLOWS[key]) return CHANNEL_CREATION_WORKFLOWS[key]!;
  if (key.includes('小红书') || key.includes('xhs')) return CHANNEL_CREATION_WORKFLOWS.xiaohongshu!;
  if (key.includes('公众号') || key.includes('wechat')) return CHANNEL_CREATION_WORKFLOWS.wechat_oa!;
  if (key.includes('即刻') || key.includes('twitter') || key === 'x') return CHANNEL_CREATION_WORKFLOWS.x!;
  if (key.includes('抖音') || key.includes('douyin')) return CHANNEL_CREATION_WORKFLOWS.douyin!;
  if (key.includes('b站') || key.includes('bilibili')) return CHANNEL_CREATION_WORKFLOWS.bilibili!;
  if (key.includes('知乎') || key.includes('zhihu')) return CHANNEL_CREATION_WORKFLOWS.zhihu!;
  if (key.includes('landing') || key.includes('落地页')) return CHANNEL_CREATION_WORKFLOWS.landing_page!;
  return CHANNEL_CREATION_WORKFLOWS.xiaohongshu!;
}

export const visualStoryboardSlotSchema = z.object({
  slotIndex: z.number().int().min(1).max(9),
  role: z.string().trim().min(1, '请填写槽位角色').max(40),
  meaning: z.string().trim().min(1, '请填写该张图表达的含义').max(200),
  relationToPrev: z.string().trim().max(200).optional(),
  readerTakeaway: z.string().trim().min(1, '请填写读者看完的收获或动作').max(160),
  layout: z.enum(VISUAL_CARD_LAYOUTS),
  visualSpec: z.string().trim().max(300).optional(),
  linkedAssetId: z.string().uuid().nullable().optional(),
  status: z.enum(['planned', 'rendered', 'needs_revision']).default('planned'),
});
export type VisualStoryboardSlot = z.infer<typeof visualStoryboardSlotSchema>;

export const visualStoryboardSchema = z.object({
  archetype: z.enum(CREATIVE_ARCHETYPES),
  channel: z.string().trim().min(1).max(48),
  purposeSummary: z.string().trim().min(1, '请填写创作目的摘要').max(240),
  setNarrative: z.string().trim().min(1, '请填写整组图片共同表达的叙事弧线').max(400),
  visualMood: z.enum(VISUAL_MOODS),
  recommendedTheme: z.enum(VISUAL_CARD_THEMES).default('glass'),
  aspectRatio: z.enum(IMAGE_ASPECT_RATIOS).default('3:4'),
  imageCount: z.number().int().min(0).max(9),
  countRationale: z.string().trim().min(1, '请说明为什么是这个张数').max(240),
  autoRunAll: z.boolean().default(false),
  confirmedAt: z.string().nullable().optional(),
  slots: z.array(visualStoryboardSlotSchema).max(9),
});
export type VisualStoryboardSpec = z.infer<typeof visualStoryboardSchema>;

export const VISUAL_MOOD_LABELS: Readonly<Record<VisualMood, string>> = {
  poster_impact: '海报强视觉',
  editorial_news: '快讯刊头风',
  soft_tutorial: '柔和递进教程',
  crisp_comparison: '清晰对比评测',
  minimal_post: '极简观点卡',
  story_longform: '叙事杂志风',
};

export const CREATION_STAGE_LABELS: Readonly<Record<CreationStage, string>> = {
  brief: '调研选题',
  copy_draft: '文案待确认',
  copy_approved: '文案已确认',
  storyboard_draft: '企划待确认',
  storyboard_approved: '企划已确认',
  visuals_ready: '出图完成',
  in_review: '待人工审校',
  published: '已发布追踪',
};

/**
 * Resolves the effective creation stage for both new workflow-tracked campaigns
 * and legacy campaigns where `creationStage` is null.
 */
export function resolveEffectiveCreationStage(input: {
  status?: string | null;
  creationStage?: string | null;
  copyHeadline?: string | null;
  copyBody?: string | null;
  visualStoryboardJson?: VisualStoryboardSpec | null;
  assetCount?: number;
}): CreationStage {
  if (input.status === 'published') return 'published';
  if (input.status === 'approved' || input.status === 'exported' || input.status === 'in_review') {
    return 'in_review';
  }
  const explicit = input.creationStage as CreationStage | null | undefined;
  if (explicit && (CREATION_STAGES as readonly string[]).includes(explicit)) {
    return explicit;
  }
  const storyboard = input.visualStoryboardJson ?? null;
  if (storyboard) {
    if (
      storyboard.slots.length > 0 &&
      storyboard.slots.every((s) => Boolean(s.linkedAssetId) || s.status === 'rendered')
    ) {
      return 'visuals_ready';
    }
    if (storyboard.confirmedAt || storyboard.autoRunAll) return 'storyboard_approved';
    return 'storyboard_draft';
  }
  if ((input.assetCount ?? 0) > 0 && input.copyHeadline && input.copyBody) {
    return 'visuals_ready';
  }
  if (input.copyHeadline?.trim() && input.copyBody?.trim()) {
    return 'copy_draft';
  }
  return 'brief';
}

/**
 * Extracts a stable platform post ID from common published post URLs.
 */
export function extractExternalPostIdFromUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;
  if (host.includes('xiaohongshu.com')) {
    const m = /\/(?:explore|discovery\/item|note)\/([0-9a-zA-Z]{8,36})/.exec(path);
    return m?.[1] ?? null;
  }
  if (host === 'x.com' || host.endsWith('.x.com') || host.includes('twitter.com')) {
    const m = /\/status\/(\d{6,30})/.exec(path);
    return m?.[1] ?? null;
  }
  if (host.includes('bilibili.com')) {
    const m = /\/video\/(BV[0-9a-zA-Z]+|av\d+)/i.exec(path);
    return m?.[1] ?? null;
  }
  if (host.includes('douyin.com')) {
    const m = /\/video\/(\d{6,30})/.exec(path);
    return m?.[1] ?? null;
  }
  if (host.includes('zhihu.com')) {
    const m = /\/question\/\d+\/answer\/(\d+)|\/p\/(\d+)/.exec(path);
    return m?.[1] ?? m?.[2] ?? null;
  }
  return null;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }
  // IPv4 private / link-local / loopback ranges
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  // IPv6 ULA / link-local
  if (/^(fc|fd|fe80)/i.test(host)) return true;
  return false;
}

/**
 * Validates an external published post URL before persisting it on a campaign.
 * Throws a plain Error with a clear Chinese message when invalid or unsafe.
 */
export function validatePublishUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('请填写已发布作品链接');
  }
  if (trimmed.length > 1000) {
    throw new Error('发布链接长度不能超过 1000 字符');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('发布链接格式不正确，请填写完整的 https:// 或 http:// 链接');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('发布链接仅支持 https:// 或 http:// 协议');
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('发布链接不能指向本地或内网地址');
  }
  return parsed.toString();
}
