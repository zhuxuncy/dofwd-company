import type { ChannelAdapterMode, ContentFormat } from './domains.js';

export interface ProductValueProp {
  title: string;
  detail: string;
  proofHint?: string;
}

export interface ProductProfileData {
  productName: string;
  tagline: string;
  websiteUrl: string;
  downloadUrl: string;
  summary: string;
  targetAudiences: string[];
  valueProps: ProductValueProp[];
  useCases: string[];
  differentiators: string[];
  ctaText: string;
  brandTone: string;
  forbiddenClaims: string[];
  operatingPrinciples?: string[];
}

export interface CampaignStoryboardScene {
  scene: string;
  duration: string;
  visual: string;
  voiceover: string;
  caption?: string;
}

export interface CampaignDeliverables {
  format: ContentFormat;
  titleOptions: string[];
  body: string;
  hashtags: string[];
  visualPrompt?: string;
  storyboard?: CampaignStoryboardScene[];
  ctaLabel?: string;
  ctaUrl?: string;
  landingHighlights?: Array<{ title: string; desc: string }>;
}

export interface CampaignMetrics {
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  manualClicks: number;
  updatedAt?: string;
}

export interface MarketingIdeaItem {
  title: string;
  contentFormat: ContentFormat;
  channel: string;
  adapterMode: ChannelAdapterMode;
  targetAudience: string;
  angle: string;
  brief: string;
}

export interface ContentFormatMeta {
  id: ContentFormat;
  label: string;
  shortLabel: string;
  defaultChannel: string;
  defaultAdapterMode: ChannelAdapterMode;
  description: string;
}

export const CONTENT_FORMAT_CATALOG: readonly ContentFormatMeta[] = [
  {
    id: 'xiaohongshu',
    label: '小红书图文',
    shortLabel: '小红书',
    defaultChannel: 'xiaohongshu',
    defaultAdapterMode: 'manual_export',
    description: '高点击封面标题 + 分段种草正文 + 话题标签 + 配图建议',
  },
  {
    id: 'zhihu',
    label: '知乎深度回答',
    shortLabel: '知乎',
    defaultChannel: 'zhihu',
    defaultAdapterMode: 'manual_export',
    description: '场景痛点拆解 + 方案对比 + 真实依据引用',
  },
  {
    id: 'wechat_article',
    label: '公众号长文',
    shortLabel: '公众号',
    defaultChannel: 'wechat',
    defaultAdapterMode: 'manual_export',
    description: '完整故事线、章节结构与文末引导下载/试用',
  },
  {
    id: 'short_post',
    label: '即刻 / X / 社群短帖',
    shortLabel: '短帖',
    defaultChannel: 'social',
    defaultAdapterMode: 'manual_export',
    description: '精炼 hook + 一句话卖点 + 行动链接，适合快速转发',
  },
  {
    id: 'short_video',
    label: '短视频口播脚本',
    shortLabel: '短视频',
    defaultChannel: 'video',
    defaultAdapterMode: 'manual_export',
    description: 'B站 / 抖音 / 视频号黄金前 3 秒开场与分镜脚本表',
  },
  {
    id: 'landing_page',
    label: '专属推广落地页',
    shortLabel: '落地页',
    defaultChannel: 'landing',
    defaultAdapterMode: 'public_landing',
    description: '生成免登录专题页，直达官网下载与收集试用留资',
  },
];

export function getContentFormatMeta(format?: string | null): ContentFormatMeta | undefined {
  if (!format) return undefined;
  return CONTENT_FORMAT_CATALOG.find((item) => item.id === format);
}
