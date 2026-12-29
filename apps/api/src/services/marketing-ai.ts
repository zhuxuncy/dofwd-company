import { randomUUID } from 'node:crypto';
import { runRoleAgentTurn } from '@dofwd-company/agent-runtime';
import {
  CONTENT_FORMAT_CATALOG,
  DomainError,
  getContentFormatMeta,
  type CampaignDeliverables,
  type CampaignStoryboardScene,
  type ContentFormat,
  type ExecutionTraceStep,
  type MarketingIdeaItem,
} from '@dofwd-company/contracts';
import { campaigns, evidenceItems, type AppDatabase } from '@dofwd-company/db';
import {
  createExperienceMemory,
  evaluateCampaignGuardrails,
  getMarketingAnalytics,
  getProductProfile,
  isSafePublicPricingUrl,
  normalizePricingHtmlToText,
  resolveEffectiveSkillsForRole,
  resolveRuntimeKnowledgeForRole,
  resolveRuntimeMemoriesForRole,
  selectOnDemandSkills,
} from '@dofwd-company/governance';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { ModelGatewayClient } from './gateway-client.js';
import type { StorageService } from './s3.js';
import { loadRuntimeSkillAssets } from './skill-runtime-assets.js';
import { resolveBrandVisualPalette } from './visual-card-renderer.js';

export type ProductProfileView = NonNullable<Awaited<ReturnType<typeof getProductProfile>>>;

const STRUCTURED_JSON_KEY_HINT_RE = /"(?:titleOptions|body|headline|hashtags|storyboard|ctaLabel|landingHighlights)"\s*:/;

/**
 * Detects truncated or malformed structured JSON / fenced code outputs so callers never
 * leak raw ```` ```json ```` fragments into copy bodies, storyboards, rendered cards, or previews.
 */
export function isBrokenStructuredJson(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return false;
  const looksLikeStructuredPayload =
    trimmed.startsWith('```') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    (trimmed.includes('```json') && STRUCTURED_JSON_KEY_HINT_RE.test(trimmed)) ||
    STRUCTURED_JSON_KEY_HINT_RE.test(trimmed);
  if (!looksLikeStructuredPayload) return false;
  return extractJsonObject<unknown>(trimmed) === null;
}

const deliverablesOutputSchema = z.object({
  titleOptions: z.array(z.string().trim().min(1)).optional(),
  body: z
    .string()
    .trim()
    .min(1, '正文不能为空')
    .refine((val) => !isBrokenStructuredJson(val), '正文包含未闭合或损坏的结构化 JSON'),
  hashtags: z.array(z.string()).optional(),
  visualPrompt: z.string().optional(),
  storyboard: z
    .array(
      z.object({
        scene: z.string().optional(),
        duration: z.string().optional(),
        visual: z.string(),
        voiceover: z.string(),
        caption: z.string().optional(),
      }),
    )
    .optional(),
  landingHighlights: z
    .array(
      z.object({
        title: z.string(),
        desc: z.string(),
      }),
    )
    .optional(),
  ctaLabel: z.string().optional(),
});

const rewriteOutputSchema = z.object({
  headline: z
    .string()
    .trim()
    .min(1, '改写标题不能为空')
    .refine((val) => !isBrokenStructuredJson(val), '标题包含损坏的结构化 JSON'),
  body: z
    .string()
    .trim()
    .min(1, '改写正文不能为空')
    .refine((val) => !isBrokenStructuredJson(val), '正文包含未闭合或损坏的结构化 JSON'),
  hashtags: z.array(z.string()).optional(),
  summary: z.string().optional(),
});

function pickBoundedRoleSkills<T extends Parameters<typeof selectOnDemandSkills>[0][number]>(
  skills: readonly T[],
  ctx: {
    roleKey: 'role_a07' | 'role_a04' | 'role_a05' | 'role_a03';
    query: string;
    channel?: string | null;
    contentFormat?: string | null;
    mediaMode?: 'graphic' | 'video' | null;
    maxFullSkills?: number;
    pinnedSkillKeys?: readonly string[];
  },
): T[] {
  return selectOnDemandSkills(skills, {
    ...ctx,
    maxFullSkills: ctx.maxFullSkills ?? 3,
  }).fullSkills;
}

function extractJsonObject<T>(rawText: string): T | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? trimmed).trim();
  const startObj = candidate.indexOf('{');
  const startArr = candidate.indexOf('[');
  const start =
    startObj === -1 ? startArr : startArr === -1 ? startObj : Math.min(startObj, startArr);
  if (start === -1) return null;
  const endChar = candidate[start] === '[' ? ']' : '}';
  const end = candidate.lastIndexOf(endChar);
  if (end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

export function formatProductProfileForPrompt(profile: ProductProfileView | null): string {
  if (!profile) return '未配置产品档案（请仅基于活动简报与有效证据输出，不要编造未验证参数）。';
  const props = profile.valueProps.map((v) => `- ${v.title}：${v.detail}`).join('\n');
  const palette = resolveBrandVisualPalette(profile.brandDefaultTheme ?? 'glass', profile.brandAccent);
  const visualRuleLine = `品牌视觉规范（默认主题 ${palette.theme}，字体 ${profile.brandFontStyle || 'modern_sans'}）：${palette.promptPaletteLine}`;
  return [
    `产品名称：${profile.productName}`,
    profile.tagline ? `一句话定位：${profile.tagline}` : '',
    profile.websiteUrl ? `官网：${profile.websiteUrl}` : '',
    profile.downloadUrl ? `下载/体验链接：${profile.downloadUrl}` : '',
    profile.summary ? `简介：${profile.summary}` : '',
    profile.targetAudiences.length ? `目标人群：${profile.targetAudiences.join('；')}` : '',
    props ? `核心卖点：\n${props}` : '',
    profile.useCases.length ? `典型场景：${profile.useCases.join('；')}` : '',
    profile.differentiators.length ? `差异化优势：${profile.differentiators.join('；')}` : '',
    profile.brandTone ? `品牌口吻：${profile.brandTone}` : '',
    visualRuleLine,
    profile.ctaText ? `推荐 CTA：${profile.ctaText}` : '',
    profile.operatingPrinciples?.length
      ? `经营取舍原则（L1 硬红线）：\n${profile.operatingPrinciples.map((p) => `- ${p}`).join('\n')}`
      : '',
    profile.forbiddenClaims.length ? `禁用夸大表述（严格避免）：${profile.forbiddenClaims.join('、')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildHardGuardrailsText(profile: ProductProfileView | null): string | undefined {
  if (!profile) return undefined;
  const parts: string[] = [];
  if (profile.operatingPrinciples?.length) {
    parts.push(`经营取舍原则（L1）：\n${profile.operatingPrinciples.map((p) => `- ${p}`).join('\n')}`);
  }
  if (profile.forbiddenClaims?.length) {
    parts.push(`禁用夸大表述：${profile.forbiddenClaims.join('、')}`);
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

function buildFallbackDeliverables(input: {
  format: ContentFormat;
  title: string;
  targetAudience: string;
  brief: string;
  destinationUrl?: string | null;
  evidenceCodes: string[];
  profile: ProductProfileView | null;
  rawModelText: string;
}): CampaignDeliverables {
  const productName = input.profile?.productName || input.title;
  const tagline = input.profile?.tagline || input.brief.slice(0, 60);
  const ctaUrl = input.destinationUrl || input.profile?.downloadUrl || input.profile?.websiteUrl || '';
  const ctaLabel = input.profile?.ctaText || `立即了解 ${productName}`;
  const valueProps = input.profile?.valueProps ?? [];
  const vpLines = valueProps.slice(0, 3).map((v, i) => `${i + 1}. ${v.title}：${v.detail}`);
  const evNote = input.evidenceCodes.length > 0 ? `\n\n依据编号：${input.evidenceCodes.join('、')}` : '';
  const cleanRaw =
    input.rawModelText.includes('[合成模拟') || isBrokenStructuredJson(input.rawModelText)
      ? ''
      : input.rawModelText.trim();

  if (input.format === 'short_video') {
    const storyboard: CampaignStoryboardScene[] = [
      {
        scene: '开场钩子',
        duration: '0–3s',
        visual: '屏幕分屏对比：一边是来回切聊天窗口和 AI 网页，一边是整洁的统一会话空间',
        voiceover: `还在微信、文档和 AI 网页之间来回切换吗？看看 ${productName} 怎么把它们合并到一个空间。`,
        caption: '告别多窗口来回切换',
      },
      {
        scene: '核心痛点拆解',
        duration: '3–12s',
        visual: '快速演示联系人私聊、群聊话题与 AI 对话同框切换',
        voiceover: tagline,
        caption: `${productName} · ${input.targetAudience}`,
      },
      {
        scene: '核心能力展示',
        duration: '12–35s',
        visual: '逐条弹出产品核心能力卡片与真实使用界面',
        voiceover: valueProps.slice(0, 2).map((v) => `${v.title}，${v.detail}`).join('；') || input.brief,
        caption: valueProps[0]?.title ?? '核心体验亮点',
      },
      {
        scene: '行动引导',
        duration: '35–45s',
        visual: `定格产品画面与官网地址 ${ctaUrl || '官网主页'}`,
        voiceover: `${ctaLabel}，现在就能在主页体验。`,
        caption: ctaLabel,
      },
    ];
    return {
      format: 'short_video',
      titleOptions: [
        `3 秒看懂 ${productName}：为什么我把群聊和 AI 搬进了同一个桌面`,
        `${input.title}（45 秒口播分镜稿）`,
      ],
      body:
        cleanRaw ||
        storyboard.map((s) => `【${s.duration} · ${s.scene}】\n画面：${s.visual}\n口播：${s.voiceover}`).join('\n\n') +
          evNote,
      hashtags: [productName, '效率工具', 'AI协作', '生产力推荐'],
      storyboard,
      ctaLabel,
      ctaUrl,
    };
  }

  if (input.format === 'landing_page') {
    const landingHighlights =
      valueProps.length > 0
        ? valueProps.slice(0, 4).map((v) => ({ title: v.title, desc: v.detail }))
        : [{ title: '核心价值', desc: input.brief }];
    return {
      format: 'landing_page',
      titleOptions: [`${productName} · ${tagline}`, input.title],
      body:
        cleanRaw ||
        [
          input.profile?.summary || input.brief,
          '',
          `面向人群：${input.targetAudience}`,
          vpLines.length ? `\n核心亮点：\n${vpLines.join('\n')}` : '',
        ]
          .filter(Boolean)
          .join('\n') + evNote,
      hashtags: [productName, '产品官网', 'AI空间'],
      landingHighlights,
      ctaLabel,
      ctaUrl,
    };
  }

  if (input.format === 'short_post') {
    return {
      format: 'short_post',
      titleOptions: [`刚试完 ${productName}，聊点真实感受`, input.title],
      body:
        cleanRaw ||
        `${tagline}\n\n给「${input.targetAudience}」总结 3 个最直观的体验：\n${vpLines.join('\n') || `- ${input.brief}`}\n\n${ctaLabel}${ctaUrl ? `：${ctaUrl}` : ''}${evNote}`,
      hashtags: [productName, 'AI工具', '工作流'],
      visualPrompt: `极简浅色桌面界面特写，展示 ${productName} 的统一会话窗口与清晰层次，Tahoe 玻璃质感`,
      ctaLabel,
      ctaUrl,
    };
  }

  const defaultTitleOptions =
    input.format === 'xiaohongshu'
      ? [
          [...input.title.trim()].slice(0, 20).join(''),
          [...`${productName}实战笔记`].slice(0, 20).join(''),
          [...`${input.title.trim()}`].slice(0, 18).join('') + '实测',
        ]
      : [
          `${input.title}：${productName} 实战体验`,
          `面向${input.targetAudience}｜如何用 ${productName} 把沟通和 AI 合二为一`,
          `别再在聊天框和 AI 网页之间反复横跳了｜${productName}`,
        ];

  return {
    format: input.format,
    titleOptions: defaultTitleOptions,
    body:
      cleanRaw ||
      [
        `如果你是「${input.targetAudience}」，一定很熟悉每天在多个聊天窗口和 AI 工具之间来回切换的割裂感。`,
        '',
        input.profile?.summary || input.brief,
        '',
        vpLines.length > 0 ? `为什么值得试试 ${productName}？\n${vpLines.join('\n')}` : `本次聚焦：\n${input.brief}`,
        '',
        input.profile?.useCases?.length
          ? `典型使用场景：\n${input.profile.useCases.slice(0, 3).map((u) => `• ${u}`).join('\n')}`
          : '',
        '',
        input.format === 'xiaohongshu'
          ? ctaLabel
          : `${ctaLabel}${ctaUrl ? ` → ${ctaUrl}` : ''}`,
      ]
        .filter((s) => s !== '')
        .join('\n') + evNote,
    hashtags: [productName, 'AI协作', '效率神器', '桌面端工具'],
    visualPrompt: `Clean Tahoe liquid glass desktop showcase for ${productName}, focused conversation & AI agent workspace, crisp daylight tones`,
    ctaLabel,
    ctaUrl,
  };
}

export function parseStrictDeliverablesFromModelText(input: {
  rawText: string;
  format: ContentFormat;
  title: string;
  targetAudience: string;
  brief: string;
  destinationUrl?: string | null;
  evidenceCodes: string[];
  profile: ProductProfileView | null;
}): { ok: true; value: CampaignDeliverables } | { ok: false; reason: string } {
  const raw = input.rawText.trim();
  if (!raw) {
    return { ok: false, reason: '模型返回内容为空' };
  }
  const parsed = extractJsonObject<unknown>(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      reason: isBrokenStructuredJson(raw)
        ? '模型输出的结构化 JSON 未闭合或被截断'
        : '模型未按要求返回有效 JSON 对象',
    };
  }
  const checked = deliverablesOutputSchema.safeParse(parsed);
  if (!checked.success) {
    const firstIssue = checked.error.issues[0];
    return {
      ok: false,
      reason: firstIssue
        ? `结构化文案校验失败（${firstIssue.path.join('.') || 'body'}）：${firstIssue.message}`
        : '结构化文案校验失败',
    };
  }
  const valid = checked.data;
  const fallback = buildFallbackDeliverables({ ...input, rawModelText: '' });
  const titleOptions = valid.titleOptions?.filter((t) => t.trim().length > 0).slice(0, 5) ?? [];
  const hashtags = valid.hashtags
    ? valid.hashtags
        .filter((h) => h.trim().length > 0)
        .map((h) => h.replace(/^#/, '').trim())
        .slice(0, 12)
    : fallback.hashtags;
  return {
    ok: true,
    value: {
      format: input.format,
      titleOptions: titleOptions.length > 0 ? titleOptions : fallback.titleOptions,
      body: valid.body.trim(),
      hashtags,
      visualPrompt: typeof valid.visualPrompt === 'string' ? valid.visualPrompt.trim() : fallback.visualPrompt,
      storyboard: valid.storyboard
        ? (valid.storyboard.filter(
            (s) => typeof s.voiceover === 'string' && typeof s.visual === 'string',
          ) as CampaignStoryboardScene[])
        : fallback.storyboard,
      landingHighlights: valid.landingHighlights
        ? valid.landingHighlights.slice(0, 6)
        : fallback.landingHighlights,
      ctaLabel: valid.ctaLabel?.trim() ? valid.ctaLabel.trim() : fallback.ctaLabel,
      ctaUrl: input.destinationUrl || fallback.ctaUrl,
    },
  };
}

export function parseDeliverablesFromModelText(input: {
  rawText: string;
  format: ContentFormat;
  title: string;
  targetAudience: string;
  brief: string;
  destinationUrl?: string | null;
  evidenceCodes: string[];
  profile: ProductProfileView | null;
}): CampaignDeliverables {
  const strict = parseStrictDeliverablesFromModelText(input);
  if (strict.ok) return strict.value;
  return buildFallbackDeliverables({ ...input, rawModelText: input.rawText });
}

export async function generateMarketingIdeas(input: {
  db: AppDatabase;
  gateway: ModelGatewayClient;
  storage?: StorageService;
  enterpriseId: string;
  userId: string;
  count: number;
  focusGoal?: string;
  channels?: ContentFormat[];
  selectedSkillKeys?: string[];
}): Promise<{ ideas: MarketingIdeaItem[]; usedFallback: boolean; modelNotice: string; traceStep?: ExecutionTraceStep }> {
  const profile = await getProductProfile(input.db, input.enterpriseId);
  const activeEvidence = await input.db
    .select({ code: evidenceItems.code, title: evidenceItems.title, claimText: evidenceItems.claimText })
    .from(evidenceItems)
    .where(and(eq(evidenceItems.enterpriseId, input.enterpriseId), eq(evidenceItems.status, 'active')))
    .limit(10);

  const selectedFormats =
    input.channels && input.channels.length > 0
      ? input.channels
      : (['xiaohongshu', 'zhihu', 'short_post', 'short_video', 'landing_page'] as ContentFormat[]);

  const [allSkills, knowledgeDocs, memories] = await Promise.all([
    resolveEffectiveSkillsForRole(
      input.db,
      input.enterpriseId,
      'role_a07',
      input.selectedSkillKeys,
    ),
    resolveRuntimeKnowledgeForRole(
      input.db,
      input.enterpriseId,
      'role_a07',
      `${input.focusGoal ?? ''} ${selectedFormats.join(' ')}`,
    ),
    resolveRuntimeMemoriesForRole(input.db, input.enterpriseId, 'role_a07'),
  ]);
  const skills = pickBoundedRoleSkills(
    allSkills.map((s) => ({ ...s, description: s.triggerHint || s.name })),
    {
      roleKey: 'role_a07',
      query: `${input.focusGoal ?? ''} ${selectedFormats.join(' ')}`.trim() || '推广选题策划',
      pinnedSkillKeys: input.selectedSkillKeys,
      maxFullSkills: 3,
    },
  );
  const skillAssets = await loadRuntimeSkillAssets({
    db: input.db,
    storage: input.storage,
    enterpriseId: input.enterpriseId,
    activeSkills: skills,
  });
  const evidenceText = activeEvidence.map((e) => `[${e.code}] ${e.title}: ${e.claimText}`).join('\n');
  const prompt = [
    `请围绕下方产品档案规划 ${input.count} 个可直接落地的推广选题。`,
    input.focusGoal ? `本轮推广重点目标：${input.focusGoal}` : '',
    `可选内容格式：${selectedFormats.join(', ')}`,
    '产品档案：',
    formatProductProfileForPrompt(profile),
    '请仅返回 JSON 数组，每项包含：title, contentFormat, channel, adapterMode ("public_landing" 或 "manual_export"), targetAudience, angle, brief。',
  ]
    .filter(Boolean)
    .join('\n\n');

  let rawText = '';
  let modelNotice = '已由默认大模型生成选题建议';
  let traceStep: ExecutionTraceStep | undefined;
  try {
    const turn = await runRoleAgentTurn({
      stepKey: 'ideas',
      roleKey: 'role_a07',
      skills,
      skillAssets,
      knowledgeDocs,
      memories,
      evidenceCodes: activeEvidence.map((e) => e.code),
      evidenceText: evidenceText || undefined,
      hardGuardrailsText: buildHardGuardrailsText(profile),
      taskPrompt: prompt,
      maxTokens: 4096,
      gatewayInfer: (req) => input.gateway.infer(req),
      enterpriseId: input.enterpriseId,
      userId: input.userId,
      routingPurpose: 'chat',
      requestId: `ideas:${randomUUID()}`,
      purpose: 'marketing.ideas',
    });
    rawText = turn.text;
    traceStep = turn.traceStep;
  } catch (err) {
    modelNotice = `当前默认模型暂未就绪（${err instanceof Error ? err.message : '未配置模型'}），已基于产品档案生成结构化启动选题`;
  }

  const parsed = extractJsonObject<MarketingIdeaItem[]>(rawText);
  if (Array.isArray(parsed) && parsed.length > 0) {
    const validIdeas = parsed
      .filter((item) => item && typeof item.title === 'string' && typeof item.brief === 'string')
      .slice(0, input.count)
      .map((item) => {
        const meta = getContentFormatMeta(item.contentFormat) ?? CONTENT_FORMAT_CATALOG[0]!;
        return {
          title: item.title.trim(),
          contentFormat: meta.id,
          channel: item.channel?.trim() || meta.defaultChannel,
          adapterMode: (meta.id === 'landing_page' ? 'public_landing' : 'manual_export') as 'public_landing' | 'manual_export',
          targetAudience: item.targetAudience?.trim() || profile?.targetAudiences[0] || '目标用户',
          angle: item.angle?.trim() || '场景痛点切入',
          brief: item.brief.trim(),
        };
      });
    if (validIdeas.length > 0) {
      return { ideas: validIdeas, usedFallback: false, modelNotice, traceStep };
    }
  }

  const productName = profile?.productName || '你的产品';
  const tagline = profile?.tagline || '聚焦真实场景，提升团队协作效率';
  const audiences = profile?.targetAudiences?.length ? profile.targetAudiences : ['核心目标用户', '小团队负责人'];
  const vps = profile?.valueProps ?? [];

  const templateIdeas: MarketingIdeaItem[] = [
    {
      title: `告别多窗口切换｜我用 ${productName} 把沟通和 AI 收拢进同一个空间`,
      contentFormat: 'xiaohongshu',
      channel: 'xiaohongshu',
      adapterMode: 'manual_export',
      targetAudience: audiences[0]!,
      angle: '真实办公痛点 + 前后对比',
      brief: `以第一人称分享日常工作里频繁切换聊天窗口与 AI 工具的痛点，突出 ${productName}「${tagline}」与核心卖点「${vps[0]?.title || '一体化体验'}」，文末自然引导了解官网。`,
    },
    {
      title: `如何把 AI 真正引入团队日常沟通，而不是每人各开一个对话框？`,
      contentFormat: 'zhihu',
      channel: 'zhihu',
      adapterMode: 'manual_export',
      targetAudience: audiences[1] ?? audiences[0]!,
      angle: '方法论拆解 + 理性对比',
      brief: `回答团队使用 AI 的协作痛点，对比传统群聊和独立 AI 网页的割裂，结合 ${productName} 的「${vps[1]?.title || '协作能力'}」给出可落地的实践框架。`,
    },
    {
      title: `45 秒看懂 ${productName}：人和 AI 同一个群聊协作是什么体验`,
      contentFormat: 'short_video',
      channel: 'video',
      adapterMode: 'manual_export',
      targetAudience: audiences[0]!,
      angle: '黄金前 3 秒分屏演示',
      brief: `制作 45 秒横竖屏皆可的口播演示脚本，开头 3 秒直击切窗口痛点，中段演示核心能力，结尾引导前往官网下载或体验 Web 端。`,
    },
    {
      title: `${productName} 效率先行者体验专题页`,
      contentFormat: 'landing_page',
      channel: 'landing',
      adapterMode: 'public_landing',
      targetAudience: audiences[0]!,
      angle: '专题导流 + 种子用户留资',
      brief: `面向新访客的专属落地页，清晰呈现 ${productName} 核心价值与已核验依据，主按钮导流官网体验/下载，右侧收集试用预约与内测反馈。`,
    },
    {
      title: `一条短帖讲清 ${productName}：${vps[0]?.title || '更专注的工作空间'}`,
      contentFormat: 'short_post',
      channel: 'social',
      adapterMode: 'manual_export',
      targetAudience: audiences[0]!,
      angle: '金句 Hook + 社群转发',
      brief: `适合即刻 / X / 微信群的短平快种草帖，150 字以内讲清适合谁、解决什么问题、怎么马上试。`,
    },
    {
      title: `我们为什么做 ${productName}：从个人对话空间到人机协作工作流`,
      contentFormat: 'wechat_article',
      channel: 'wechat',
      adapterMode: 'manual_export',
      targetAudience: audiences[1] ?? audiences[0]!,
      angle: '深度产品故事 + 使用指南',
      brief: `结构化长文拆解设计理念、核心场景与多端使用方式，结尾提供清晰下载/体验入口。`,
    },
  ];

  const filtered = templateIdeas.filter((item) => selectedFormats.includes(item.contentFormat));
  const finalIdeas = (filtered.length > 0 ? filtered : templateIdeas).slice(0, input.count);
  return {
    ideas: finalIdeas,
    usedFallback: true,
    modelNotice: rawText.includes('[合成模拟') ? '当前为合成模拟模型，已基于产品档案生成可直接建稿的选题模板' : modelNotice,
    traceStep,
  };
}

export async function rewriteCampaignContent(input: {
  db: AppDatabase;
  gateway: ModelGatewayClient;
  storage?: StorageService;
  enterpriseId: string;
  userId: string;
  campaignId: string;
  instruction: string;
  stylePreset: 'shorter' | 'xiaohongshu' | 'professional' | 'contrast' | 'custom';
  selectedSkillKeys?: string[];
}) {
  const [camp] = await input.db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
  if (!camp) throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.rewrite' });

  const [profile, allSkills, knowledgeDocs, memories, guardrails] = await Promise.all([
    getProductProfile(input.db, input.enterpriseId),
    resolveEffectiveSkillsForRole(
      input.db,
      input.enterpriseId,
      'role_a04',
      input.selectedSkillKeys ?? camp.selectedSkillKeys ?? undefined,
    ),
    resolveRuntimeKnowledgeForRole(
      input.db,
      input.enterpriseId,
      'role_a04',
      `${camp.title} ${camp.channel} ${input.instruction}`,
    ),
    resolveRuntimeMemoriesForRole(input.db, input.enterpriseId, 'role_a04'),
    evaluateCampaignGuardrails(input.db, input.enterpriseId, camp.id),
  ]);
  const skills = pickBoundedRoleSkills(
    allSkills.map((s) => ({ ...s, description: s.triggerHint || s.name })),
    {
      roleKey: 'role_a04',
      query: `${camp.title} ${camp.channel} ${input.instruction}`,
      channel: camp.channel,
      contentFormat: camp.contentFormat,
      mediaMode: camp.contentFormat === 'short_video' ? 'video' : 'graphic',
      pinnedSkillKeys: input.selectedSkillKeys ?? camp.selectedSkillKeys ?? undefined,
      maxFullSkills: 3,
    },
  );
  const skillAssets = await loadRuntimeSkillAssets({
    db: input.db,
    storage: input.storage,
    enterpriseId: input.enterpriseId,
    activeSkills: skills,
  });
  const styleHint: Record<typeof input.stylePreset, string> = {
    shorter: '精简篇幅约 40%，节奏更紧凑，首句直接抛结论或痛点',
    xiaohongshu: '更符合小红书阅读习惯：短段落、情绪共鸣自然、条理清晰、带 4-6 个标签',
    professional: '更克制专业、适合知乎与技术/产品负责人阅读，避免口水话',
    contrast: '强化「改用前 vs 改用后」的场景对比感，让价值一眼看懂',
    custom: input.instruction,
  };
  const blockingIssues = guardrails.issues.filter((iss) => iss.severity === 'blocking');
  const guardrailBlock =
    blockingIssues.length > 0
      ? `必须一并修复的红线阻断项：\n${blockingIssues.map((iss) => `- ${iss.title}：${iss.detail}`).join('\n')}`
      : '';

  const prompt = [
    `请根据改写要求优化下方推广稿，保持事实准确，严禁编造参数。`,
    `风格指引：${styleHint[input.stylePreset]}`,
    `补充要求：${input.instruction}`,
    guardrailBlock,
    `产品背景：\n${formatProductProfileForPrompt(profile)}`,
    `原标题：${camp.copyHeadline ?? camp.title}`,
    `原正文：\n${camp.copyBody ?? camp.brief}`,
    '请仅返回完整合法 JSON 对象（不要截断、不要附带额外解释）：{ "headline": "...", "body": "...", "hashtags": ["..."], "summary": "改动说明" }',
  ]
    .filter(Boolean)
    .join('\n\n');

  let rawText = '';
  let traceStep: ExecutionTraceStep | undefined;
  let lastError: unknown = null;
  try {
    // Note: single-campaign rewrite instructions are short-term context ONLY and NEVER persist to L4 long-term memories.
    const turn = await runRoleAgentTurn({
      stepKey: 'rewrite',
      roleKey: 'role_a04',
      skills,
      skillAssets,
      knowledgeDocs,
      memories,
      evidenceCodes: camp.citedEvidenceCodes ?? [],
      hardGuardrailsText: buildHardGuardrailsText(profile),
      taskPrompt: prompt,
      maxTokens: 4096,
      gatewayInfer: (req) => input.gateway.infer(req),
      enterpriseId: input.enterpriseId,
      userId: input.userId,
      routingPurpose: 'chat',
      requestKind: 'chat',
      projectCode: camp.projectCode,
      campaignId: camp.id,
      requestId: `rewrite:${camp.id}:${randomUUID().slice(0, 8)}`,
      purpose: 'campaign.rewrite',
    });
    rawText = turn.text;
    traceStep = turn.traceStep;
  } catch (err) {
    lastError = err;
  }

  const isSyntheticMock = rawText.includes('[合成模拟');
  if (lastError) {
    throw new DomainError(
      'RETRYABLE_INFRA_ERROR',
      `AI 修订调用失败，已保留原版本未覆盖（${lastError instanceof Error ? lastError.message : '模型暂不可用'}）`,
      { operation: 'campaign.rewrite' },
    );
  }

  const parseRewrite = (text: string) => {
    const parsed = extractJsonObject<unknown>(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const checked = rewriteOutputSchema.safeParse(parsed);
    return checked.success ? checked.data : null;
  };

  let validated = parseRewrite(rawText);
  // Real models get one targeted JSON repair retry instead of silently degrading to fake string concatenation.
  if (!validated && !isSyntheticMock) {
    const repairPrompt = [
      '上一次输出的改写结果不是完整合法的 JSON 对象，请修复格式并仅输出一个完整 JSON 对象，不要截断或附加 Markdown 解释。',
      '字段要求：{ "headline": "修订后标题", "body": "修订后正文", "hashtags": ["标签"], "summary": "改动说明" }',
      guardrailBlock,
      `补充要求：${input.instruction}`,
      `上一次输出片段：\n${rawText.slice(0, 1200)}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    try {
      const repairTurn = await runRoleAgentTurn({
        stepKey: 'rewrite_repair',
        roleKey: 'role_a04',
        skills,
        skillAssets,
        knowledgeDocs,
        memories,
        evidenceCodes: camp.citedEvidenceCodes ?? [],
        hardGuardrailsText: buildHardGuardrailsText(profile),
        taskPrompt: repairPrompt,
        maxTokens: 4096,
        gatewayInfer: (req) => input.gateway.infer(req),
        enterpriseId: input.enterpriseId,
        userId: input.userId,
        routingPurpose: 'chat',
        requestKind: 'chat',
        projectCode: camp.projectCode,
        campaignId: camp.id,
        requestId: `rewrite-repair:${camp.id}:${randomUUID().slice(0, 8)}`,
        purpose: 'campaign.rewrite.repair',
      });
      rawText = repairTurn.text;
      traceStep = repairTurn.traceStep;
      validated = parseRewrite(rawText);
    } catch (err) {
      throw new DomainError(
        'RETRYABLE_INFRA_ERROR',
        `AI 修订格式修复重试失败，已保留原版本（${err instanceof Error ? err.message : '模型暂不可用'}）`,
        { operation: 'campaign.rewrite.repair' },
      );
    }
  }

  if (validated) {
    return {
      headline: validated.headline.trim(),
      body: validated.body.trim(),
      hashtags: Array.isArray(validated.hashtags) ? validated.hashtags.map(String).slice(0, 10) : [],
      summary: validated.summary?.trim() || `已按「${styleHint[input.stylePreset]}」完成改写`,
      usedFallback: false,
      traceStep,
    };
  }

  // Deterministic rewrite is strictly restricted to explicit `synthetic_mock` automated test providers.
  if (isSyntheticMock) {
    const baseBody = (camp.copyBody ?? camp.brief).trim();
    const baseHeadline = (camp.copyHeadline ?? camp.title).trim();
    const maxTitleChars = camp.contentFormat === 'xiaohongshu' ? 20 : camp.contentFormat === 'short_video' ? 30 : 120;
    const prefix =
      input.stylePreset === 'contrast'
        ? '【对比视角】'
        : input.stylePreset === 'xiaohongshu'
          ? '【种草精修】'
          : input.stylePreset === 'professional'
            ? '【深度拆解】'
            : input.stylePreset === 'shorter'
              ? '【精简版】'
              : '【改写版】';
    const revisedBody =
      input.stylePreset === 'shorter'
        ? `${baseBody.split('\n').filter(Boolean).slice(0, 4).join('\n\n')}\n\n（精简改写：${input.instruction}）`
        : `${baseBody}\n\n---\n${prefix}${input.instruction}\n${profile?.ctaText ? `行动引导：${profile.ctaText}` : ''}`.trim();
    return {
      headline: [...`${prefix}${baseHeadline}`].slice(0, maxTitleChars).join(''),
      body: revisedBody,
      hashtags: profile ? [profile.productName, 'AI协作', '效率工具'] : ['推广内容'],
      summary: `已按「${input.instruction}」生成新版本（synthetic_mock）`,
      usedFallback: true,
      traceStep,
    };
  }

  throw new DomainError(
    'RETRYABLE_INFRA_ERROR',
    'AI 修订未能返回合法完整的 JSON 稿件（已自动重试 1 次），已保留原版本未覆盖，请重试或补充更具体的修改要求。',
    { operation: 'campaign.rewrite' },
  );
}

export async function generateMarketingReviewInsights(input: {
  db: AppDatabase;
  gateway: ModelGatewayClient;
  storage?: StorageService;
  enterpriseId: string;
  userId: string;
}) {
  const analytics = await getMarketingAnalytics(input.db, input.enterpriseId);
  const profile = await getProductProfile(input.db, input.enterpriseId);
  const [allSkills, knowledgeDocs, memories] = await Promise.all([
    resolveEffectiveSkillsForRole(input.db, input.enterpriseId, 'role_a03'),
    resolveRuntimeKnowledgeForRole(input.db, input.enterpriseId, 'role_a03', '复盘 ROI'),
    resolveRuntimeMemoriesForRole(input.db, input.enterpriseId, 'role_a03'),
  ]);
  const skills = pickBoundedRoleSkills(
    allSkills.map((s) => ({ ...s, description: s.triggerHint || s.name })),
    {
      roleKey: 'role_a03',
      query: '复盘 ROI 渠道效果',
      maxFullSkills: 3,
    },
  );
  const skillAssets = await loadRuntimeSkillAssets({
    db: input.db,
    storage: input.storage,
    enterpriseId: input.enterpriseId,
    activeSkills: skills,
  });

  const prompt = [
    `请对 ${profile?.productName || '当前产品'} 的推广数据做简洁复盘，并给出 3 条下周可直接执行的动作。`,
    `汇总数据：${JSON.stringify(analytics.summary)}`,
    `渠道表现：${JSON.stringify(analytics.byFormat)}`,
    `Top 活动：${JSON.stringify(analytics.topCampaigns.slice(0, 5))}`,
    '请仅返回 JSON 对象：{ "summary": "...", "topWins": ["..."], "bottlenecks": ["..."], "nextActions": ["..."] }',
  ].join('\n\n');

  let rawText = '';
  let traceStep: ExecutionTraceStep | undefined;
  try {
    const turn = await runRoleAgentTurn({
      stepKey: 'review_insights',
      roleKey: 'role_a03',
      skills,
      skillAssets,
      knowledgeDocs,
      memories,
      hardGuardrailsText: buildHardGuardrailsText(profile),
      evidenceCodes: [],
      taskPrompt: prompt,
      maxTokens: 4096,
      gatewayInfer: (req) => input.gateway.infer(req),
      enterpriseId: input.enterpriseId,
      userId: input.userId,
      routingPurpose: 'chat',
      requestKind: 'reasoning',
      requestId: `review-insights:${randomUUID().slice(0, 8)}`,
      purpose: 'marketing.review_insights',
    });
    rawText = turn.text;
    traceStep = turn.traceStep;
  } catch {
    rawText = '';
  }

  const parsed = extractJsonObject<{
    summary?: string;
    topWins?: string[];
    bottlenecks?: string[];
    nextActions?: string[];
  }>(rawText);
  if (parsed && typeof parsed.summary === 'string') {
    return {
      summary: parsed.summary,
      topWins: Array.isArray(parsed.topWins) ? parsed.topWins.map(String).slice(0, 5) : [],
      bottlenecks: Array.isArray(parsed.bottlenecks) ? parsed.bottlenecks.map(String).slice(0, 5) : [],
      nextActions: Array.isArray(parsed.nextActions) ? parsed.nextActions.map(String).slice(0, 5) : [],
      traceStep,
      generatedAt: new Date().toISOString(),
    };
  }

  const bestChannel = analytics.byFormat[0];
  const s = analytics.summary;
  return {
    summary: `当前共创建 ${s.totalCampaigns} 条推广内容（已发布 ${s.publishedCampaigns} 条），累计曝光 ${s.totalViews}、互动 ${s.totalInteractions}、官网导流点击 ${s.totalCtaClicks}、留资 ${s.totalConversions}。`,
    topWins: [
      bestChannel
        ? `「${bestChannel.format}」表现领先（曝光 ${bestChannel.views}，导流 ${bestChannel.ctaClicks}，留资 ${bestChannel.conversions}）。`
        : '产品档案与推广流程已就绪，可先上线第一批跨渠道内容。',
      s.totalConversions > 0 ? `已成功沉淀 ${s.totalConversions} 条带来源归因的真实线索。` : '推广内容已接入统一的事实依据校验，避免夸大表述。',
    ],
    bottlenecks: [
      s.totalViews === 0 ? '尚未回填外部内容平台曝光/互动数据，难以判断哪类选题点击率更高。' : '',
      s.totalCtaClicks > 0 && s.totalConversions === 0
        ? '已有导流点击但留资为 0，建议检查落地页首屏价值主张与试用门槛。'
        : '',
      s.publishedCampaigns === 0 ? '当前暂无已发布内容，建议优先通过人工审稿上线 1 个落地页 + 2 条社媒稿。' : '',
    ].filter(Boolean),
    nextActions: [
      '用「AI 灵感选题」同时建 1 个专属落地页 + 1 条小红书图文 + 1 条短视频脚本形成组合拳。',
      '在内容发出 24 小时后回到「推广内容与活动」抽屉回填阅读/点赞/收藏/点击数据。',
      `复查转化率最高的标题句式，沉淀进 ${profile?.productName || '产品'} 的下周内容模板。`,
    ],
    traceStep,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Generates 1–3 structured L4 experience memory candidates from current marketing analytics.
 * Strictly inserts every item with `status = 'candidate'`; human review is required before activation.
 */
export async function generateMemoryCandidatesFromAnalytics(input: {
  db: AppDatabase;
  gateway: ModelGatewayClient;
  enterpriseId: string;
  userId: string;
  maxCandidates: number;
}) {
  const analytics = await getMarketingAnalytics(input.db, input.enterpriseId);
  const profile = await getProductProfile(input.db, input.enterpriseId);
  const [skills, knowledgeDocs] = await Promise.all([
    resolveEffectiveSkillsForRole(input.db, input.enterpriseId, 'role_a03'),
    resolveRuntimeKnowledgeForRole(input.db, input.enterpriseId, 'role_a03', '经验沉淀 复盘'),
  ]);

  const prompt = [
    `请基于下方推广复盘数据，提炼最多 ${input.maxCandidates} 条可复用的经验候选（供人工审核后入库，禁止凭空编造）。`,
    `汇总数据：${JSON.stringify(analytics.summary)}`,
    `渠道表现：${JSON.stringify(analytics.byFormat)}`,
    `Top 活动：${JSON.stringify(analytics.topCampaigns.slice(0, 5))}`,
    '请仅返回 JSON 数组，每项包含：title, lessonText, roleKey ("role_a04"|"role_a07"|"role_a05"|"role_a03"), applicableScope, counterExample。',
  ].join('\n\n');

  let rawText = '';
  let traceStep: ExecutionTraceStep | undefined;
  const generationRequestId = `mem-cand:${randomUUID().slice(0, 8)}`;
  try {
    const turn = await runRoleAgentTurn({
      stepKey: 'extract_memory_candidates',
      roleKey: 'role_a03',
      skills,
      knowledgeDocs,
      hardGuardrailsText: buildHardGuardrailsText(profile),
      evidenceCodes: [],
      taskPrompt: prompt,
      maxTokens: 4096,
      gatewayInfer: (req) => input.gateway.infer(req),
      enterpriseId: input.enterpriseId,
      userId: input.userId,
      routingPurpose: 'chat',
      requestKind: 'reasoning',
      requestId: generationRequestId,
      purpose: 'memory.generate_candidates',
    });
    rawText = turn.text;
    traceStep = turn.traceStep;
  } catch {
    rawText = '';
  }

  const parsed = extractJsonObject<
    Array<{
      title?: string;
      lessonText?: string;
      roleKey?: string;
      applicableScope?: string;
      counterExample?: string;
    }>
  >(rawText);

  const validRoles = new Set(['role_a07', 'role_a04', 'role_a05', 'role_a03']);
  const draftItems =
    Array.isArray(parsed) && parsed.length > 0
      ? parsed
          .filter((item) => item && typeof item.title === 'string' && typeof item.lessonText === 'string')
          .slice(0, input.maxCandidates)
          .map((item) => {
            const normalizedRole =
              item.roleKey === 'role_visual'
                ? 'role_a04'
                : item.roleKey && validRoles.has(item.roleKey)
                  ? item.roleKey
                  : 'role_a04';
            return {
              title: item.title!.trim().slice(0, 120),
              lessonText: item.lessonText!.trim().slice(0, 3000),
              roleKey: normalizedRole as
                | 'role_a07'
                | 'role_a04'
                | 'role_a05'
                | 'role_a03',
              applicableScope: (item.applicableScope ?? '').trim().slice(0, 300),
              counterExample: (item.counterExample ?? '').trim().slice(0, 500),
            };
          })
      : [];

  const usedFallback = draftItems.length === 0;
  const fallbackItems = (() => {
    const s = analytics.summary;
    const best = analytics.byFormat[0];
    const items: Array<{
      title: string;
      lessonText: string;
      roleKey: 'role_a07' | 'role_a04' | 'role_a05' | 'role_a03';
      applicableScope: string;
      counterExample: string;
    }> = [];
    if (best) {
      items.push({
        title: `优先复用高响应渠道「${best.format}」的切入角度`,
        lessonText: `近期「${best.format}」累计曝光 ${best.views}、导流点击 ${best.ctaClicks}、留资 ${best.conversions}。下一轮策划可保留该渠道作为主试水阵地，每次仅调整标题或封面单变量对照。`,
        roleKey: 'role_a05',
        applicableScope: `${profile?.productName || '当前产品'} · ${best.format}`,
        counterExample: '样本量为 0 或未完成 72 小时观察时，不得直接判定渠道优劣。',
      });
    }
    items.push({
      title: '首行直击真实办公痛点并绑定可核验依据',
      lessonText: `围绕 ${s.totalCampaigns} 条推广内容的复盘观察：优先用“旧做法摩擦 → 统一空间变化”做开头，并严格标注有效证据编号，能减少审核返工并提升内容可信度。`,
      roleKey: 'role_a04',
      applicableScope: '小红书 / 知乎 / 短视频口播',
      counterExample: '禁止使用“保证暴涨”“绝对第一”等夸大词替代事实依据。',
    });
    return items.slice(0, input.maxCandidates);
  })();

  const toInsert = usedFallback ? fallbackItems : draftItems;
  const today = new Date().toISOString().slice(0, 10);
  const candidates = [];
  for (const item of toInsert) {
    const saved = await createExperienceMemory(input.db, {
      enterpriseId: input.enterpriseId,
      userId: input.userId,
      category: 'marketing',
      roleKey: item.roleKey,
      title: usedFallback ? `[待验证假设] ${item.title}`.slice(0, 120) : item.title,
      lessonText: item.lessonText,
      applicableScope: item.applicableScope,
      counterExample: item.counterExample,
      sourceRef: usedFallback ? `fallback-template:${today}` : `review-analytics:${today}`,
      originKind: usedFallback ? 'fallback_template' : 'model_generated',
      generationRequestId: usedFallback ? null : generationRequestId,
      sampleSnapshotJson: analytics.summary as unknown as Record<string, unknown>,
    });
    candidates.push(saved);
  }

  return { candidates, usedFallback, traceStep };
}

export interface ProductProfileDraft {
  productName: string;
  tagline: string;
  websiteUrl: string;
  downloadUrl: string;
  summary: string;
  targetAudiences: string[];
  valueProps: Array<{ title: string; detail: string; proofHint?: string }>;
  useCases: string[];
  differentiators: string[];
  ctaText: string;
  brandTone: string;
  forbiddenClaims: string[];
  operatingPrinciples: string[];
}

function cleanStringArray(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

function cleanValueProps(
  value: unknown,
): Array<{ title: string; detail: string; proofHint?: string }> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ title: string; detail: string; proofHint?: string }> = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 80) : '';
    const detail = typeof rec.detail === 'string' ? rec.detail.trim().slice(0, 240) : '';
    if (!title || !detail) continue;
    const proofHint =
      typeof rec.proofHint === 'string' && rec.proofHint.trim()
        ? rec.proofHint.trim().slice(0, 160)
        : undefined;
    out.push({ title, detail, ...(proofHint ? { proofHint } : {}) });
    if (out.length >= 20) break;
  }
  return out;
}

function sanitizeSafeHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
  } catch {
    return '';
  }
  return '';
}

function buildHeuristicProductDraft(sourceText: string, sourceUrl?: string): ProductProfileDraft {
  const lines = sourceText
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .filter(Boolean);
  const firstLine = (lines[0] ?? '').replace(/^[-*•]\s*/, '').slice(0, 80);
  const bulletLines = lines
    .filter((l) => /^[-*•\d]+[.)、]?\s+/.test(l))
    .map((l) => l.replace(/^[-*•\d]+[.)、]?\s+/, '').trim())
    .filter((l) => l.length >= 4);

  const valueProps = bulletLines.slice(0, 5).map((line) => {
    const sep = line.search(/[：:——-]/);
    if (sep > 1 && sep < 24) {
      return {
        title: line.slice(0, sep).trim().slice(0, 40),
        detail: line.slice(sep + 1).trim().slice(0, 200) || line.slice(0, 200),
      };
    }
    return {
      title: line.slice(0, 18),
      detail: line.slice(0, 200),
    };
  });

  const url = sourceUrl ? sanitizeSafeHttpUrl(sourceUrl) : '';
  return {
    productName: firstLine.slice(0, 40),
    tagline: lines[1]?.replace(/^[-*•]\s*/, '').slice(0, 120) ?? '',
    websiteUrl: url,
    downloadUrl: url,
    summary: sourceText.replace(/\s+/g, ' ').trim().slice(0, 240),
    targetAudiences: [],
    valueProps,
    useCases: [],
    differentiators: [],
    ctaText: '',
    brandTone: '',
    forbiddenClaims: [],
    operatingPrinciples: [],
  };
}

function computeExtractedFieldsAndWarnings(draft: ProductProfileDraft): {
  extractedFields: string[];
  warnings: string[];
} {
  const fieldLabels: Array<[keyof ProductProfileDraft, string]> = [
    ['productName', '产品名称'],
    ['tagline', '一句话定位'],
    ['websiteUrl', '官网链接'],
    ['downloadUrl', '下载/体验链接'],
    ['summary', '产品简介'],
    ['valueProps', '核心卖点'],
    ['targetAudiences', '目标受众'],
    ['useCases', '典型使用场景'],
    ['differentiators', '差异化优势'],
    ['ctaText', '主按钮文案'],
    ['brandTone', '品牌口吻'],
    ['operatingPrinciples', '经营取舍原则'],
    ['forbiddenClaims', '禁用夸大话术'],
  ];

  const extractedFields: string[] = [];
  const missingCritical: string[] = [];
  const criticalSet = new Set<keyof ProductProfileDraft>([
    'productName',
    'summary',
    'valueProps',
    'targetAudiences',
    'operatingPrinciples',
    'forbiddenClaims',
  ]);

  for (const [key, label] of fieldLabels) {
    const val = draft[key];
    const hasVal = Array.isArray(val) ? val.length > 0 : Boolean(val.trim());
    if (hasVal) {
      extractedFields.push(label);
    } else if (criticalSet.has(key)) {
      missingCritical.push(label);
    }
  }

  const warnings: string[] = [];
  if (missingCritical.length > 0) {
    warnings.push(`原文未明确提及以下字段，填入后请人工补充：${missingCritical.join('、')}`);
  }
  return { extractedFields, warnings };
}

async function fetchPublicWebsiteText(sourceUrl: string): Promise<string> {
  const { fetchSafePublicWebpage } = await import('./safe-web-fetch.js');
  const page = await fetchSafePublicWebpage(sourceUrl, { maxChars: 12_000 });
  const combined = [page.title, page.description, page.text].filter(Boolean).join('\n').trim();
  if (combined.length < 40) {
    throw new DomainError(
      'VALIDATION_ERROR',
      '该网页正文内容过少（可能为前端动态渲染或访问受限），请改用「粘贴文本」或「上传文档」整理',
      { operation: 'product_profile.extract_draft', field: 'sourceUrl' },
    );
  }
  return combined.slice(0, 12_000);
}

/**
 * Extracts a structured L1 product profile draft from text or a public HTTPS website URL.
 * Strictly read-only: NEVER writes to the database so a human must review and save explicitly.
 */
export async function extractProductProfileDraft(
  deps: { db: AppDatabase; gateway: ModelGatewayClient },
  input: {
    enterpriseId: string;
    userId: string;
    sourceMode: 'text' | 'url';
    sourceText?: string;
    sourceUrl?: string;
  },
): Promise<{
  draft: ProductProfileDraft;
  extractedFields: string[];
  warnings: string[];
  sourceKind: 'text' | 'url';
  modelId: string;
  usedHeuristic: boolean;
}> {
  const rawText =
    input.sourceMode === 'url'
      ? await fetchPublicWebsiteText(input.sourceUrl ?? '')
      : (input.sourceText ?? '').trim().slice(0, 12_000);

  if (rawText.length < 10) {
    throw new DomainError('VALIDATION_ERROR', '请提供至少 10 字的产品资料文本', {
      operation: 'product_profile.extract_draft',
      field: 'sourceText',
    });
  }

  const inferRes = await deps.gateway.infer({
    enterpriseId: input.enterpriseId,
    userId: input.userId,
    routingPurpose: 'chat',
    requestKind: 'chat',
    requestId: `profile-extract:${randomUUID()}`,
    purpose: 'product_profile.extract_draft',
    maxTokens: 2048,
    temperature: 0.2,
    systemPrompt: [
      '你是严格忠实于原文的产品档案整理助手。',
      '只提取原文明确出现的事实，严禁编造任何未出现的功能、价格、用户数、上线时间或客户案例。',
      '找不到依据的字段留空字符串 "" 或空数组 []。',
      '仅输出一个合法 JSON 对象，字段如下：',
      '{ "productName": "", "tagline": "", "websiteUrl": "", "downloadUrl": "", "summary": "", "targetAudiences": [], "valueProps": [{"title": "", "detail": ""}], "useCases": [], "differentiators": [], "ctaText": "", "brandTone": "", "forbiddenClaims": [], "operatingPrinciples": [] }',
    ].join('\n'),
    prompt: [
      input.sourceMode === 'url' && input.sourceUrl ? `来源官网：${input.sourceUrl}` : '',
      '产品原始资料：',
      rawText,
    ]
      .filter(Boolean)
      .join('\n\n'),
  });

  const modelText = (inferRes.request.responseText ?? '').trim();
  const parsed = extractJsonObject<Record<string, unknown>>(modelText);

  let draft: ProductProfileDraft;
  let usedHeuristic = false;
  if (parsed && typeof parsed === 'object') {
    const websiteFallback = input.sourceMode === 'url' ? sanitizeSafeHttpUrl(input.sourceUrl) : '';
    draft = {
      productName: typeof parsed.productName === 'string' ? parsed.productName.trim().slice(0, 80) : '',
      tagline: typeof parsed.tagline === 'string' ? parsed.tagline.trim().slice(0, 160) : '',
      websiteUrl: sanitizeSafeHttpUrl(parsed.websiteUrl) || websiteFallback,
      downloadUrl: sanitizeSafeHttpUrl(parsed.downloadUrl) || websiteFallback,
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 2000) : '',
      targetAudiences: cleanStringArray(parsed.targetAudiences, 20, 80),
      valueProps: cleanValueProps(parsed.valueProps),
      useCases: cleanStringArray(parsed.useCases, 20, 200),
      differentiators: cleanStringArray(parsed.differentiators, 20, 200),
      ctaText: typeof parsed.ctaText === 'string' ? parsed.ctaText.trim().slice(0, 80) : '',
      brandTone: typeof parsed.brandTone === 'string' ? parsed.brandTone.trim().slice(0, 160) : '',
      forbiddenClaims: cleanStringArray(parsed.forbiddenClaims, 30, 80),
      operatingPrinciples: cleanStringArray(parsed.operatingPrinciples, 20, 200),
    };
  } else {
    draft = buildHeuristicProductDraft(rawText, input.sourceUrl);
    usedHeuristic = true;
  }

  const { extractedFields, warnings } = computeExtractedFieldsAndWarnings(draft);
  if (usedHeuristic) {
    warnings.unshift('当前模型未返回标准结构化 JSON，已按原文要点做基础拆解，请重点核对后再保存。');
  }

  return {
    draft,
    extractedFields,
    warnings,
    sourceKind: input.sourceMode,
    modelId: inferRes.request.model,
    usedHeuristic,
  };
}
