import { createHash, randomUUID } from 'node:crypto';
import { runRoleAgentTurn } from '@dofwd-company/agent-runtime';
import {
  CREATIVE_ARCHETYPE_CATALOG,
  DomainError,
  getChannelCreationWorkflow,
  resolveEffectiveCreationStage,
  type AiRoleKey,
  type ChatMentionEntry,
  type ContentFormat,
  type CreativeArchetype,
  type EnterprisePermission,
  type ImageAspectRatio,
  type LaunchCampaignRelayInput,
  type HandoffToHqInput,
  type MembershipRole,
  type VisualCardSlideInput,
  type VisualCardTheme,
} from '@dofwd-company/contracts';
import {
  campaignAssets,
  campaigns,
  chatMessages,
  chatRoomMembers,
  chatRooms,
  enterpriseMemberships,
  enterprises,
  evidenceItems,
  projects,
  users,
  videoProjects,
  type AppDatabase,
} from '@dofwd-company/db';
import {
  applyCampaignPipelineOutputs,
  createCampaign,
  createCampaignAsset,
  ensureDefaultCompanyRooms,
  evaluateCampaignEditAuthority,
  evaluateCampaignGuardrails,
  getEnterpriseBudget,
  getProductProfile,
  postAiRoleMessage,
  postSystemRoomMessage,
  resolveEffectiveSkillsForRole,
  resolveRuntimeKnowledgeForRole,
  resolveRuntimeMemoriesForRole,
  submitCampaignRevision,
  summarizeStructuredText,
  updateChatMessageCardPayload,
  type HydratedChatMessage,
} from '@dofwd-company/governance';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { ChatEventBus } from './chat-events.js';
import type { ModelGatewayClient, ModelRequestReceipt } from './gateway-client.js';
import {
  buildHardGuardrailsText,
  formatProductProfileForPrompt,
  parseStrictDeliverablesFromModelText,
  rewriteCampaignContent,
} from './marketing-ai.js';
import {
  allocateRoleContextSections,
  selectOnDemandRoleSkills,
} from './marketing-runner.js';
import type { StorageService } from './s3.js';
import { loadRuntimeSkillAssets } from './skill-runtime-assets.js';
import { autoDraftCampaignCards, renderAndPersistVisualCards } from './visual-assets-helper.js';
import { planAndCreateVideoProject } from '../video/project-service.js';
import { startVideoRender, syncRenderJobStatus } from '../video/render-service.js';
import { VideoStudioClient } from '../video/studio-client.js';
import { synthesizeProjectSpeech } from '../video/media-service.js';

export type RelayStepKey = 'positioning' | 'copy' | 'visuals' | 'guardrails' | 'growth';
export type RelayStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'stopped';

export interface RelayStepState {
  key: RelayStepKey;
  label: string;
  roleKey: AiRoleKey | 'system';
  status: RelayStepStatus;
  elapsedMs?: number;
  detail?: string;
  error?: string;
}

/** Per-currency cost accumulator — CNY and USD must NEVER be summed together. */
export interface RelayCostByCurrency {
  CNY?: number;
  USD?: number;
}

export interface PositioningValueProp {
  title: string;
  detail: string;
  evidenceId?: string | null;
  evidenceCode?: string | null;
}

export interface PositioningBrief {
  targetAudience: string;
  angle: string;
  valueProps: PositioningValueProp[];
  recommendedTitle: string;
  channel: string;
  contentFormat: ContentFormat;
  mediaMode: 'graphic' | 'video';
  summary: string;
  evidenceIds: string[];
  evidenceCodes: string[];
}

export interface StoryboardShotPlan {
  id: string;
  slot: string;
  text: string;
  seconds: number;
  visualSource: 'brand_screenshot' | 'title_card' | 'ai_image' | 'end_card';
  visualSourceLabel: string;
  brandScreenshotId?: string | null;
  brandScreenshotTitle?: string | null;
}

export interface CampaignRelayDeps {
  db: AppDatabase;
  gateway: ModelGatewayClient;
  storage: StorageService;
  chatEvents: ChatEventBus;
  videoStudio?: VideoStudioClient;
}

export interface RelayActorContext {
  id: string;
  displayName: string;
  role: MembershipRole;
  permissions: EnterprisePermission[];
}

interface HandoffResolution {
  formalMemberCount: number;
  dualReviewEnabled: boolean;
  enterpriseSlug: string;
  reviewerUserId: string | null;
  reviewerName: string | null;
  publisherUserId: string | null;
  publisherName: string | null;
}

// Tracks live Stage 2 relays in memory so `relay_stop` cancels upcoming steps cleanly
// while keeping already persisted drafts and media artifacts intact.
const activeRelayAborts = new Map<string, AbortController>();

export function stopCampaignRelay(progressMessageId: string): boolean {
  const controller = activeRelayAborts.get(progressMessageId);
  if (!controller) return false;
  controller.abort();
  return true;
}

function roundCost(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function addReceiptCost(
  current: RelayCostByCurrency,
  receipt?: Pick<ModelRequestReceipt, 'costMicroCny' | 'costMicroUsd'> | null,
): RelayCostByCurrency {
  if (!receipt) return { ...current };
  const next: RelayCostByCurrency = { ...current };
  const cnyDelta = Number(receipt.costMicroCny ?? 0) / 1_000_000;
  const usdDelta = Number(receipt.costMicroUsd ?? 0) / 1_000_000;
  if (cnyDelta > 0) next.CNY = roundCost((next.CNY ?? 0) + cnyDelta);
  if (usdDelta > 0) next.USD = roundCost((next.USD ?? 0) + usdDelta);
  return next;
}

function mergeCosts(a?: RelayCostByCurrency | null, b?: RelayCostByCurrency | null): RelayCostByCurrency {
  const out: RelayCostByCurrency = {};
  const cny = (Number(a?.CNY ?? 0) || 0) + (Number(b?.CNY ?? 0) || 0);
  const usd = (Number(a?.USD ?? 0) || 0) + (Number(b?.USD ?? 0) || 0);
  if (cny > 0) out.CNY = roundCost(cny);
  if (usd > 0) out.USD = roundCost(usd);
  return out;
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

export function resolveContentFormat(
  channel: string,
  explicit?: ContentFormat | null,
  mediaMode?: 'graphic' | 'video',
): ContentFormat {
  if (explicit) return explicit;
  if (mediaMode === 'video') return 'short_video';
  const norm = channel.trim().toLowerCase();
  if (norm.includes('zhihu') || norm.includes('知乎')) return 'zhihu';
  if (norm.includes('wechat') || norm.includes('公众号')) return 'wechat_article';
  if (norm.includes('landing') || norm.includes('落地页')) return 'landing_page';
  if (norm.includes('video') || norm.includes('视频') || norm.includes('douyin') || norm.includes('抖音')) {
    return 'short_video';
  }
  if (
    norm.includes('short') ||
    norm.includes('jike') ||
    norm.includes('即刻') ||
    norm === 'x' ||
    norm === 'twitter'
  ) {
    return 'short_post';
  }
  return 'xiaohongshu';
}

function aspectRatioForFormat(contentFormat: ContentFormat): ImageAspectRatio {
  if (contentFormat === 'short_video') return '9:16';
  if (contentFormat === 'landing_page' || contentFormat === 'zhihu' || contentFormat === 'wechat_article') {
    return '16:9';
  }
  return '3:4';
}

function clampHeadlineForFormat(headline: string, contentFormat: ContentFormat): string {
  const cleaned = headline.replace(/\s+/g, ' ').trim();
  if (contentFormat === 'xiaohongshu') {
    return [...cleaned].slice(0, 20).join('');
  }
  return cleaned.slice(0, 120);
}

function buildInitialSteps(positioningDone: boolean): RelayStepState[] {
  return [
    {
      key: 'positioning',
      label: '定位与选题',
      roleKey: 'role_a07',
      status: positioningDone ? 'done' : 'skipped',
      detail: positioningDone ? '已完成并确认' : '已按要求跳过定位直出',
    },
    { key: 'copy', label: '文案创作', roleKey: 'role_a04', status: 'pending' },
    { key: 'visuals', label: '视觉与分镜', roleKey: 'role_a04', status: 'pending' },
    { key: 'guardrails', label: '红线体检', roleKey: 'system', status: 'pending' },
    { key: 'growth', label: '投放与 UTM', roleKey: 'role_a05', status: 'pending' },
  ];
}

function updateStepInList(
  steps: RelayStepState[],
  key: RelayStepKey,
  patch: Partial<RelayStepState>,
): RelayStepState[] {
  return steps.map((s) => (s.key === key ? { ...s, ...patch } : s));
}

async function assertMonthlyBudgetNotExceeded(
  db: AppDatabase,
  enterpriseId: string,
): Promise<void> {
  const { status } = await getEnterpriseBudget(db, enterpriseId);
  if (!status || !status.blockOnCap) return;
  if (status.cny.state === 'exceeded') {
    throw new DomainError(
      'QUOTA_EXCEEDED',
      `本月人民币模型预算已达上限（已用 ¥${(status.cny.spentMicro / 1_000_000).toFixed(2)} / 上限 ¥${((status.cny.capMicro ?? 0) / 1_000_000).toFixed(2)}），已拦截发起新推广任务。请前往「公司模型」调整预算。`,
      { operation: 'campaign.relay.budget' },
    );
  }
  if (status.usd.state === 'exceeded') {
    throw new DomainError(
      'QUOTA_EXCEEDED',
      `本月美元模型预算已达上限（已用 $${(status.usd.spentMicro / 1_000_000).toFixed(2)} / 上限 $${((status.usd.capMicro ?? 0) / 1_000_000).toFixed(2)}），已拦截发起新推广任务。请前往「公司模型」调整预算。`,
      { operation: 'campaign.relay.budget' },
    );
  }
}

export async function resolveHandoffPeople(
  db: AppDatabase,
  enterpriseId: string,
  input: {
    channel: string;
    contentFormat?: string | null;
    explicitReviewerUserId?: string | null;
  },
): Promise<HandoffResolution> {
  const [[memberCountRow], [entRow]] = await Promise.all([
    db
      .select({ total: count() })
      .from(enterpriseMemberships)
      .where(eq(enterpriseMemberships.enterpriseId, enterpriseId)),
    db
      .select({
        slug: enterprises.slug,
        dualReviewEnabled: enterprises.dualReviewEnabled,
        defaultHandoffJson: enterprises.defaultHandoffJson,
      })
      .from(enterprises)
      .where(eq(enterprises.id, enterpriseId)),
  ]);

  const formalMemberCount = Number(memberCountRow?.total ?? 1);
  const dualReviewEnabled = Boolean(entRow?.dualReviewEnabled);
  const enterpriseSlug = entRow?.slug ?? enterpriseId;

  // 1-person companies skip explicit reviewer/publisher assignment so the solo owner unlocks directly.
  if (formalMemberCount <= 1) {
    return {
      formalMemberCount,
      dualReviewEnabled,
      enterpriseSlug,
      reviewerUserId: null,
      reviewerName: null,
      publisherUserId: null,
      publisherName: null,
    };
  }

  const defaults = entRow?.defaultHandoffJson ?? null;
  const reviewerUserId =
    input.explicitReviewerUserId ?? defaults?.defaultReviewerUserId ?? null;
  const formatKey = (input.contentFormat ?? '').trim().toLowerCase();
  const channelKey = input.channel.trim().toLowerCase();
  const publisherUserId =
    (formatKey && defaults?.defaultPublisherByPlatform?.[formatKey]) ||
    defaults?.defaultPublisherByPlatform?.[channelKey] ||
    null;

  const userIds = [...new Set([reviewerUserId, publisherUserId].filter((id): id is string => Boolean(id)))];
  const userRows =
    userIds.length > 0
      ? await db
          .select({ id: users.id, displayName: users.displayName })
          .from(users)
          .where(inArray(users.id, userIds))
      : [];
  const nameMap = new Map(userRows.map((u) => [u.id, u.displayName]));

  return {
    formalMemberCount,
    dualReviewEnabled,
    enterpriseSlug,
    reviewerUserId,
    reviewerName: reviewerUserId ? (nameMap.get(reviewerUserId) ?? null) : null,
    publisherUserId,
    publisherName: publisherUserId ? (nameMap.get(publisherUserId) ?? null) : null,
  };
}

async function resolveDefaultProjectCode(db: AppDatabase, enterpriseId: string): Promise<string> {
  const [activeProj] = await db
    .select({ code: projects.code })
    .from(projects)
    .where(and(eq(projects.enterpriseId, enterpriseId), eq(projects.active, true)))
    .orderBy(asc(projects.createdAt))
    .limit(1);
  if (activeProj?.code) return activeProj.code;

  const [firstProj] = await db
    .select({ code: projects.code })
    .from(projects)
    .where(eq(projects.enterpriseId, enterpriseId))
    .orderBy(asc(projects.createdAt))
    .limit(1);
  if (firstProj?.code) return firstProj.code;

  throw new DomainError(
    'CONFLICT',
    '当前公司尚未创建推广项目，请先在「团队治理 → 项目与预算」中配置默认项目',
    { operation: 'campaign.relay.project' },
  );
}

export async function ensureHqRoom(
  db: AppDatabase,
  enterpriseId: string,
  userId: string,
): Promise<{ id: string; title: string }> {
  await ensureDefaultCompanyRooms(db, enterpriseId, userId);
  const [hq] = await db
    .select({ id: chatRooms.id, title: chatRooms.title })
    .from(chatRooms)
    .where(and(eq(chatRooms.enterpriseId, enterpriseId), eq(chatRooms.slug, 'marketing-hq')))
    .limit(1);
  if (!hq) {
    throw new DomainError('NOT_FOUND', '未找到 # 营销总控台 频道', { operation: 'campaign.relay.hq' });
  }
  return hq;
}

export function pickMatchingBrandScreenshot(
  screenshots: Array<{ id: string; title: string; caption?: string; sceneTags?: string[] }>,
  text: string,
): { id: string; title: string; caption?: string; sceneTags?: string[] } | null {
  if (!screenshots || screenshots.length === 0) return null;
  const hay = text.toLowerCase();
  let best = screenshots[0]!;
  let bestScore = -1;
  for (const shot of screenshots) {
    let score = 0;
    const tokens = [shot.title, shot.caption ?? '', ...(shot.sceneTags ?? [])]
      .join(' ')
      .split(/[\s,，、/·|]+/)
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length >= 2);
    for (const token of tokens) {
      if (hay.includes(token)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = shot;
    }
  }
  return best;
}

function buildPublishCopyText(input: {
  headline: string;
  body: string;
  hashtags: string[];
  utmUrl: string;
}): string {
  const tagsLine = input.hashtags.length > 0 ? input.hashtags.map((t) => `#${t.replace(/^#/, '')}`).join(' ') : '';
  return [
    input.headline,
    '',
    input.body,
    tagsLine ? `\n${tagsLine}` : '',
    input.utmUrl ? `\n追踪链接：${input.utmUrl}` : '',
  ]
    .filter((s, idx, arr) => s !== '' || arr[idx - 1] !== '')
    .join('\n')
    .trim();
}

export function buildStandardUtm(input: {
  enterpriseSlug: string;
  campaignSlug: string;
  channel: string;
  adapterMode: string;
  destinationUrl?: string | null;
}): { utmCampaign: string; utmUrl: string } {
  const utmCampaign = input.campaignSlug;
  const basePath = input.destinationUrl?.trim() || `/p/${input.enterpriseSlug}/${input.campaignSlug}`;
  const sep = basePath.includes('?') ? '&' : '?';
  const utmUrl = `${basePath}${sep}utm_source=${encodeURIComponent(input.channel)}&utm_medium=${encodeURIComponent(input.adapterMode)}&utm_campaign=${encodeURIComponent(utmCampaign)}`;
  return { utmCampaign, utmUrl };
}

/**
 * External link / UTM URLs are prohibited on manual-export short-video platforms
 * (Douyin, Channels/视频号, etc.) so review cards and copy packs stay aligned with channel rules.
 */
export function channelProhibitsExternalUtm(
  channel: string,
  contentFormat: string,
  adapterMode: string,
): boolean {
  if (adapterMode === 'public_landing') return false;
  if (contentFormat === 'short_video') return true;
  return /video|douyin|抖音|shipinhao|视频号/i.test(channel);
}

/**
 * Atomically marks any earlier active `review_request` cards for the same campaign in a room
 * as `superseded` so at most one actionable review card is active at any point in time.
 */
async function supersedePriorReviewCards(
  deps: CampaignRelayDeps,
  input: {
    enterpriseId: string;
    roomId: string;
    campaignId: string;
    excludeMessageId?: string;
    reason?: string;
  },
): Promise<void> {
  const rows = await deps.db
    .select({
      id: chatMessages.id,
      cardPayloadJson: chatMessages.cardPayloadJson,
    })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.enterpriseId, input.enterpriseId),
        eq(chatMessages.roomId, input.roomId),
        eq(chatMessages.linkedCampaignId, input.campaignId),
        eq(chatMessages.cardType, 'review_request'),
      ),
    );
  const supersededAt = new Date().toISOString();
  for (const row of rows) {
    if (input.excludeMessageId && row.id === input.excludeMessageId) continue;
    const prev = (row.cardPayloadJson ?? {}) as Record<string, unknown>;
    if (prev.superseded === true || prev.status === 'superseded') continue;
    if (prev.verdict === 'approved' || prev.verdict === 'rejected') continue;
    const updated = await updateChatMessageCardPayload(deps.db, input.enterpriseId, row.id, {
      ...prev,
      superseded: true,
      supersededAt,
      supersededReason: input.reason ?? '已生成新版待审成品',
    });
    if (updated) {
      await deps.chatEvents.publish(input.enterpriseId, 'card.updated', {
        roomId: input.roomId,
        message: updated,
      });
    }
  }
}

/**
 * Attaches structured `@mentions` metadata onto an AI/system chat message and increments
 * recipient `mentionUnreadCount` so auto-handoff reminders appear in the target member's room badge.
 */
export async function attachMessageMentions(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roomId: string;
    message: HydratedChatMessage;
    mentions: ChatMentionEntry[];
    linkedCampaignId?: string | null;
  },
): Promise<HydratedChatMessage> {
  if (input.mentions.length === 0 && !input.linkedCampaignId) {
    return input.message;
  }
  await db
    .update(chatMessages)
    .set({
      ...(input.mentions.length > 0 ? { mentionsJson: input.mentions } : {}),
      ...(input.linkedCampaignId ? { linkedCampaignId: input.linkedCampaignId } : {}),
    })
    .where(and(eq(chatMessages.id, input.message.id), eq(chatMessages.enterpriseId, input.enterpriseId)));

  const humanIds = [...new Set(input.mentions.filter((m) => m.kind === 'human').map((m) => m.id))];
  for (const userId of humanIds) {
    await db
      .insert(chatRoomMembers)
      .values({
        roomId: input.roomId,
        userId,
        lastReadAt: new Date(0),
        mentionUnreadCount: 1,
      })
      .onConflictDoUpdate({
        target: [chatRoomMembers.roomId, chatRoomMembers.userId],
        set: { mentionUnreadCount: sql`${chatRoomMembers.mentionUnreadCount} + 1` },
      });
  }

  return {
    ...input.message,
    mentions: input.mentions.length > 0 ? input.mentions : input.message.mentions,
    linkedCampaignId: input.linkedCampaignId ?? input.message.linkedCampaignId,
  };
}

export async function buildReviewRequestPayload(
  db: AppDatabase,
  enterpriseId: string,
  campaignId: string,
  extras?: {
    costByCurrency?: RelayCostByCurrency;
    elapsedMs?: number;
    growthPlan?: Record<string, unknown> | null;
    mediaMode?: 'graphic' | 'video';
    videoProjectId?: string | null;
    voiceSourceLabel?: string | null;
    verdict?: string | null;
    rationale?: string | null;
    reviewedByName?: string | null;
    reviewedAt?: string | null;
    overrideGuardrails?: boolean;
    overrideReason?: string | null;
  },
): Promise<{
  payload: Record<string, unknown>;
  handoff: HandoffResolution;
  campaign: typeof campaigns.$inferSelect;
}> {
  const [[camp], assetRows, guardrails] = await Promise.all([
    db
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId))),
    db
      .select({
        id: campaignAssets.id,
        kind: campaignAssets.kind,
        mimeType: campaignAssets.mimeType,
        aspectRatio: campaignAssets.aspectRatio,
        isCover: campaignAssets.isCover,
        prompt: campaignAssets.prompt,
        model: campaignAssets.model,
      })
      .from(campaignAssets)
      .where(and(eq(campaignAssets.enterpriseId, enterpriseId), eq(campaignAssets.campaignId, campaignId)))
      .orderBy(desc(campaignAssets.isCover), asc(campaignAssets.createdAt)),
    evaluateCampaignGuardrails(db, enterpriseId, campaignId),
  ]);
  if (!camp) {
    throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.review_card.build' });
  }

  const handoff = await resolveHandoffPeople(db, enterpriseId, {
    channel: camp.channel,
    contentFormat: camp.contentFormat,
    explicitReviewerUserId: camp.reviewerUserId,
  });

  const deliverables = (camp.deliverablesJson ?? {}) as {
    hashtags?: unknown;
    tags?: unknown;
    ctaLabel?: string;
    ctaUrl?: string;
  };
  const rawTags = Array.isArray(deliverables.hashtags)
    ? deliverables.hashtags
    : Array.isArray(deliverables.tags)
      ? deliverables.tags
      : [];
  const hashtags = rawTags.filter((t): t is string => typeof t === 'string');
  const workflowMeta = getChannelCreationWorkflow(camp.channel);
  const creativeArchetype = (camp.creativeArchetype ?? null) as CreativeArchetype | null;
  const effectiveStage = resolveEffectiveCreationStage({
    status: camp.status,
    creationStage: camp.creationStage,
    copyHeadline: camp.copyHeadline,
    copyBody: camp.copyBody,
    visualStoryboardJson: camp.visualStoryboardJson ?? null,
    assetCount: assetRows.length,
  });
  const headline = camp.copyHeadline ?? camp.title;
  const body = camp.copyBody ?? camp.brief;
  const { utmCampaign, utmUrl: rawUtmUrl } = buildStandardUtm({
    enterpriseSlug: handoff.enterpriseSlug,
    campaignSlug: camp.slug,
    channel: camp.channel,
    adapterMode: camp.adapterMode,
    destinationUrl: camp.destinationUrl,
  });
  const noExternalUtm = channelProhibitsExternalUtm(camp.channel, camp.contentFormat ?? '', camp.adapterMode);
  const utmUrl = noExternalUtm ? '' : rawUtmUrl;

  let resolvedVideoProjectId = extras?.videoProjectId ?? null;
  if (!resolvedVideoProjectId && camp.contentFormat === 'short_video') {
    const [latestVp] = await db
      .select({ id: videoProjects.id })
      .from(videoProjects)
      .where(and(eq(videoProjects.enterpriseId, enterpriseId), eq(videoProjects.campaignId, camp.id)))
      .orderBy(desc(videoProjects.updatedAt))
      .limit(1);
    resolvedVideoProjectId = latestVp?.id ?? null;
  }

  const assets = assetRows.map((a) => ({
    id: a.id,
    kind: a.kind,
    mimeType: a.mimeType,
    aspectRatio: a.aspectRatio,
    isCover: a.isCover,
    prompt: a.prompt,
    model: a.model,
    url: `/api/enterprises/${enterpriseId}/campaigns/${camp.id}/assets/${a.id}`,
  }));
  const videoAsset = assets.find((a) => a.kind === 'video_final') ?? null;
  const subtitleAsset = assets.find((a) => a.kind === 'video_subtitle') ?? null;
  const readyForPack = camp.status === 'approved' || camp.status === 'exported' || camp.status === 'published';

  const growthPlan = extras?.growthPlan ?? {
    summary:
      camp.growthNotes ??
      (noExternalUtm
        ? `建议在 ${camp.channel} 黄金时段发布，评论区或主页引导关注（本渠道禁挂外链，不附 UTM）。`
        : `建议在 ${camp.channel} 黄金时段发布，并在 24h/72h 回流数据观察互动与转化。`),
    utmCampaign: noExternalUtm ? '' : utmCampaign,
    utmUrl,
  };

  const payload: Record<string, unknown> = {
    campaignId: camp.id,
    title: camp.title,
    slug: camp.slug,
    headline,
    body,
    bodyPreview: body.slice(0, 320),
    hashtags,
    channel: camp.channel,
    contentFormat: camp.contentFormat,
    adapterMode: camp.adapterMode,
    mediaMode: extras?.mediaMode ?? (camp.contentFormat === 'short_video' || videoAsset ? 'video' : 'graphic'),
    status: camp.status,
    revisionNo: camp.revisionNo,
    ownerUserId: camp.assigneeUserId ?? camp.createdByUserId,
    destinationUrl: camp.destinationUrl,
    publishedUrl: camp.publishedUrl,
    externalPostId: camp.externalPostId,
    publishedAt: camp.publishedAt ? camp.publishedAt.toISOString() : null,
    creativeArchetype,
    creativeArchetypeMeta: creativeArchetype ? CREATIVE_ARCHETYPE_CATALOG[creativeArchetype] : null,
    creationStage: effectiveStage,
    visualStoryboard: camp.visualStoryboardJson ?? null,
    workflowMeta,
    assets,
    videoAsset,
    subtitleAsset,
    videoProjectId: resolvedVideoProjectId,
    videoRenderStatus: videoAsset ? 'completed' : 'not_rendered',
    voiceSourceLabel: extras?.voiceSourceLabel ?? null,
    guardrails,
    growthPlan,
    utmCampaign: noExternalUtm ? '' : utmCampaign,
    utmUrl,
    costByCurrency: extras?.costByCurrency ?? {},
    elapsedMs: extras?.elapsedMs ?? 0,
    formalMemberCount: handoff.formalMemberCount,
    dualReviewEnabled: handoff.dualReviewEnabled,
    reviewerUserId: handoff.reviewerUserId,
    reviewerName: handoff.reviewerName,
    publisherUserId: handoff.publisherUserId,
    publisherName: handoff.publisherName,
    publishPack: {
      ready: readyForPack,
      zipUrl: `/api/enterprises/${enterpriseId}/campaigns/${camp.id}/publish-pack.zip`,
      copyText: buildPublishCopyText({ headline, body, hashtags, utmUrl }),
      utmUrl,
      utmCampaign: noExternalUtm ? '' : utmCampaign,
      assetCount: assets.length,
    },
    verdict: extras?.verdict ?? null,
    rationale: extras?.rationale ?? null,
    reviewedByName: extras?.reviewedByName ?? null,
    reviewedAt: extras?.reviewedAt ?? null,
    overrideGuardrails: extras?.overrideGuardrails ?? false,
    overrideReason: extras?.overrideReason ?? null,
  };

  return { payload, handoff, campaign: camp };
}

async function generatePositioningBrief(
  deps: CampaignRelayDeps,
  input: {
    enterpriseId: string;
    userId: string;
    goal: string;
    channel: string;
    contentFormat: ContentFormat;
    mediaMode: 'graphic' | 'video';
    costByCurrency: RelayCostByCurrency;
  },
): Promise<{ brief: PositioningBrief; costByCurrency: RelayCostByCurrency }> {
  const [profile, activeEvidence] = await Promise.all([
    getProductProfile(deps.db, input.enterpriseId),
    deps.db
      .select({
        id: evidenceItems.id,
        code: evidenceItems.code,
        title: evidenceItems.title,
        claimText: evidenceItems.claimText,
      })
      .from(evidenceItems)
      .where(and(eq(evidenceItems.enterpriseId, input.enterpriseId), eq(evidenceItems.status, 'active')))
      .limit(10),
  ]);

  let cost = { ...input.costByCurrency };
  const productName = profile?.productName?.trim() || '产品';
  const fallbackTitle = clampHeadlineForFormat(
    input.goal.replace(/\s+/g, ' ').trim() || `${productName} ${input.channel} 推广`,
    input.contentFormat,
  );
  const fallbackValueProps: PositioningValueProp[] = (profile?.valueProps ?? [])
    .slice(0, 3)
    .map((vp, idx) => ({
      title: vp.title,
      detail: vp.detail,
      evidenceId: activeEvidence[idx]?.id ?? null,
      evidenceCode: activeEvidence[idx]?.code ?? null,
    }));
  if (fallbackValueProps.length === 0) {
    fallbackValueProps.push({
      title: '核心场景价值',
      detail: profile?.tagline || input.goal.slice(0, 80),
      evidenceId: activeEvidence[0]?.id ?? null,
      evidenceCode: activeEvidence[0]?.code ?? null,
    });
  }

  const fallbackBrief: PositioningBrief = {
    targetAudience: profile?.targetAudiences?.[0] || '核心目标用户与小团队负责人',
    angle: `围绕「${input.goal.slice(0, 48)}」切入真实工作痛点与前后对比`,
    valueProps: fallbackValueProps,
    recommendedTitle: fallbackTitle,
    channel: input.channel,
    contentFormat: input.contentFormat,
    mediaMode: input.mediaMode,
    summary: `面向 ${profile?.targetAudiences?.[0] || '目标用户'}，以真实痛点对比切入「${input.goal}」，引用 ${activeEvidence.length} 条有效 L2 证据。`,
    evidenceIds: activeEvidence.slice(0, 3).map((e) => e.id),
    evidenceCodes: activeEvidence.slice(0, 3).map((e) => e.code),
  };

  try {
    const posQuery = `${input.goal} ${input.channel} ${input.contentFormat}`;
    const [skills, knowledgeDocs, memories] = await Promise.all([
      resolveEffectiveSkillsForRole(deps.db, input.enterpriseId, 'role_a07'),
      resolveRuntimeKnowledgeForRole(deps.db, input.enterpriseId, 'role_a07', `${input.goal} ${input.channel}`),
      resolveRuntimeMemoriesForRole(deps.db, input.enterpriseId, 'role_a07'),
    ]);
    const selectedPosSkills = selectOnDemandRoleSkills(skills, {
      roleKey: 'role_a07',
      query: posQuery,
      channel: input.channel,
      contentFormat: input.contentFormat,
      mediaMode: input.mediaMode,
    });
    const skillAssets = await loadRuntimeSkillAssets({
      db: deps.db,
      storage: deps.storage,
      enterpriseId: input.enterpriseId,
      activeSkills: selectedPosSkills.fullSkills,
    });
    const evidenceText = activeEvidence.map((e) => `[${e.code}] ${e.title}: ${e.claimText}`).join('\n');
    const posCtx = allocateRoleContextSections({
      coreProfileText: formatProductProfileForPrompt(profile),
      fullSkills: selectedPosSkills.fullSkills,
      indexOnlySkills: selectedPosSkills.indexOnlySkills,
      skillAssetsChars: skillAssets.reduce((sum, a) => sum + a.content.length + a.relativePath.length + 32, 0),
      hardGuardrailsChars: buildHardGuardrailsText(profile)?.length ?? 0,
      evidenceText: evidenceText || undefined,
      knowledgeDocs,
      memories,
      historyEpisodesText: input.goal,
      query: posQuery,
    });
    const turn = await runRoleAgentTurn({
      stepKey: 'relay_positioning',
      roleKey: 'role_a07',
      skills: selectedPosSkills.fullSkills,
      skillAssets,
      knowledgeDocs: posCtx.knowledgeDocs,
      memories: posCtx.memories,
      evidenceCodes: activeEvidence.map((e) => e.code),
      evidenceText: posCtx.evidenceText,
      hardGuardrailsText: buildHardGuardrailsText(profile),
      extraContextText: posCtx.skillIndexText || undefined,
      maxSystemChars: posCtx.maxSystemChars,
      taskPrompt: [
        `请为推广目标「${posCtx.historyEpisodesText}」（渠道：${input.channel}，形态：${input.mediaMode === 'video' ? '短视频' : '图文'}，格式：${input.contentFormat}）输出结构化定位简报。`,
        `产品档案：\n${posCtx.coreProfileText}`,
        '仅返回 JSON 对象：{ "targetAudience": "...", "angle": "...", "recommendedTitle": "...", "summary": "...", "valueProps": [{ "title": "...", "detail": "...", "evidenceCode": "..." }] }。',
      ].join('\n\n'),
      maxTokens: 2048,
      gatewayInfer: async (req) => {
        const res = await deps.gateway.infer(req);
        cost = addReceiptCost(cost, res.request);
        return res;
      },
      enterpriseId: input.enterpriseId,
      userId: input.userId,
      routingPurpose: 'reasoning',
      requestKind: 'reasoning',
      requestId: `relay-pos:${randomUUID().slice(0, 8)}`,
      purpose: 'campaign.relay.positioning',
    });
    const parsed = extractJsonObject<{
      targetAudience?: string;
      angle?: string;
      recommendedTitle?: string;
      summary?: string;
      valueProps?: Array<{ title?: string; detail?: string; evidenceCode?: string }>;
    }>(turn.text);
    if (parsed && (parsed.targetAudience || parsed.angle || parsed.recommendedTitle)) {
      const evByCode = new Map(activeEvidence.map((e) => [e.code, e]));
      const valueProps: PositioningValueProp[] = Array.isArray(parsed.valueProps) && parsed.valueProps.length > 0
        ? parsed.valueProps.slice(0, 4).map((vp) => {
            const matchedEv = vp.evidenceCode ? evByCode.get(vp.evidenceCode) : undefined;
            return {
              title: String(vp.title || '核心卖点').slice(0, 60),
              detail: String(vp.detail || '').slice(0, 200),
              evidenceId: matchedEv?.id ?? null,
              evidenceCode: matchedEv?.code ?? (vp.evidenceCode || null),
            };
          })
        : fallbackBrief.valueProps;
      const citedIds = [...new Set(valueProps.map((v) => v.evidenceId).filter((id): id is string => Boolean(id)))];
      const citedCodes = [...new Set(valueProps.map((v) => v.evidenceCode).filter((c): c is string => Boolean(c)))];
      return {
        brief: {
          targetAudience: String(parsed.targetAudience || fallbackBrief.targetAudience).slice(0, 120),
          angle: String(parsed.angle || fallbackBrief.angle).slice(0, 240),
          valueProps,
          recommendedTitle: clampHeadlineForFormat(
            String(parsed.recommendedTitle || fallbackBrief.recommendedTitle),
            input.contentFormat,
          ),
          channel: input.channel,
          contentFormat: input.contentFormat,
          mediaMode: input.mediaMode,
          summary: String(parsed.summary || fallbackBrief.summary).slice(0, 500),
          evidenceIds: citedIds.length > 0 ? citedIds : fallbackBrief.evidenceIds,
          evidenceCodes: citedCodes.length > 0 ? citedCodes : fallbackBrief.evidenceCodes,
        },
        costByCurrency: cost,
      };
    }
  } catch {
    // Graceful deterministic fallback when no chat model is configured or in offline test runs.
  }

  return { brief: fallbackBrief, costByCurrency: cost };
}

async function resolveVideoVoiceSource(
  gateway: ModelGatewayClient,
  enterpriseId: string,
): Promise<{
  voiceSource: 'cloud_tts' | 'local_free_tts';
  voiceSourceLabel: string;
  modelId: string;
  providerId?: string;
}> {
  try {
    const opts = await gateway.getSpeechOptions(enterpriseId);
    const cloud = opts.models.find((m) => m.providerKind === 'cloud' && !m.isLocalFree);
    if (cloud) {
      return {
        voiceSource: 'cloud_tts',
        voiceSourceLabel: `云端配音 · ${cloud.label}`,
        modelId: cloud.id,
        providerId: cloud.providerId,
      };
    }
    const local = opts.models.find((m) => m.isLocalFree);
    if (local) {
      return {
        voiceSource: 'local_free_tts',
        voiceSourceLabel: '免费本地中文配音兜底',
        modelId: local.id,
      };
    }
  } catch {
    // Fall back transparently to local free Chinese TTS labeling.
  }
  return {
    voiceSource: 'local_free_tts',
    voiceSourceLabel: '免费本地中文配音兜底',
    modelId: 'macos-speech',
  };
}

function buildStoryboardShots(input: {
  title: string;
  body: string;
  ctaText: string;
  screenshots: Array<{ id: string; title: string; caption?: string; sceneTags?: string[] }>;
}): StoryboardShotPlan[] {
  const lines = input.body
    .split(/\n+/)
    .map((l) => l.replace(/^[\-\*•\d.、\s【】]+/, '').trim())
    .filter((l) => l.length >= 6 && !l.startsWith('#'))
    .slice(0, 3);
  const rawTexts = lines.length > 0 ? lines : [input.title, '直观演示核心操作流程', '对比提效前后变化'];

  const shots: StoryboardShotPlan[] = rawTexts.map((text, idx) => {
    const slot = `S${String(idx + 1).padStart(2, '0')}`;
    const hasScreenshot = input.screenshots.length > 0 && idx > 0;
    if (hasScreenshot) {
      const matched = pickMatchingBrandScreenshot(input.screenshots, text);
      return {
        id: `shot_${idx + 1}_${slot}`,
        slot,
        text: text.slice(0, 64),
        seconds: 5,
        visualSource: 'brand_screenshot',
        visualSourceLabel: `L1 真截图 · ${matched?.title ?? '产品界面'}`,
        brandScreenshotId: matched?.id ?? null,
        brandScreenshotTitle: matched?.title ?? null,
      };
    }
    if (idx === 0) {
      return {
        id: `shot_${idx + 1}_${slot}`,
        slot,
        text: text.slice(0, 64),
        seconds: 4,
        visualSource: 'title_card',
        visualSourceLabel: '零费用高清中文标题卡',
      };
    }
    return {
      id: `shot_${idx + 1}_${slot}`,
      slot,
      text: text.slice(0, 64),
      seconds: 5,
      visualSource: 'title_card',
      visualSourceLabel: '零费用高清中文标题卡',
    };
  });

  shots.push({
    id: `shot_${shots.length + 1}_END`,
    slot: `S${String(shots.length + 1).padStart(2, '0')}`,
    text: input.ctaText.slice(0, 48) || '立即体验',
    seconds: 4,
    visualSource: 'end_card',
    visualSourceLabel: '片尾品牌卡（公司 Logo + CTA）',
  });
  return shots;
}

function buildGraphicSlides(input: {
  title: string;
  headline: string;
  body: string;
  brandName: string;
  ctaLabel: string;
  tagline: string;
  screenshots: Array<{ id: string; title: string; caption?: string; sceneTags?: string[] }>;
}): VisualCardSlideInput[] {
  const sentences = input.body
    .split(/\n+/)
    .map((l) => l.replace(/^[\-\*•\d.、\s]+/, '').trim())
    .filter((l) => l.length >= 6 && !l.startsWith('#'));
  const matchedShot = pickMatchingBrandScreenshot(input.screenshots, `${input.headline} ${input.body}`);

  return [
    {
      layout: 'cover',
      eyebrow: input.brandName,
      title: input.headline.slice(0, 24) || input.title.slice(0, 24),
      subtitle: (sentences[0] ?? input.body).slice(0, 52),
      footer: '向右滑看核心要点',
    },
    {
      layout: matchedShot ? 'screenshot_showcase' : 'comparison',
      eyebrow: matchedShot ? '真实界面' : '前后对比',
      title: matchedShot ? matchedShot.title.slice(0, 20) : '旧做法 vs 新体验',
      subtitle: matchedShot ? (matchedShot.caption || sentences[1] || '一目了然的协作流程').slice(0, 48) : undefined,
      screenshotBrandAssetId: matchedShot?.id ?? null,
      leftTitle: matchedShot ? undefined : '常见痛点',
      leftItems: matchedShot ? undefined : [sentences[0]?.slice(0, 26) || '窗口分散，来回切换', '上下文丢失在聊天里'],
      rightTitle: matchedShot ? undefined : `${input.brandName} 方案`,
      rightItems: matchedShot ? undefined : [sentences[1]?.slice(0, 26) || '统一工作台高效协作', '关键证据可追溯核验'],
      footer: input.brandName,
    },
    {
      layout: 'bullet_list',
      eyebrow: '核心亮点',
      title: '3 个可直接感知的改善',
      bullets:
        sentences.length >= 2
          ? sentences.slice(0, 3).map((s) => s.slice(0, 38))
          : ['聚焦核心痛点，交付清晰可用方案', '品牌 Logo 与真实截图统一视觉风格', '内置发布前红线体检，审校更省心'],
      footer: input.brandName,
    },
    {
      layout: 'cta',
      eyebrow: '立即行动',
      title: input.ctaLabel.slice(0, 22),
      subtitle: input.tagline.slice(0, 52),
      bullets: [input.ctaLabel.slice(0, 14)],
      footer: input.brandName,
    },
  ];
}

async function emitCardUpdate(
  deps: CampaignRelayDeps,
  enterpriseId: string,
  messageId: string,
  patch: Record<string, unknown>,
): Promise<HydratedChatMessage> {
  const updated = await updateChatMessageCardPayload(deps.db, enterpriseId, messageId, patch);
  await deps.chatEvents.publish(enterpriseId, 'card.updated', {
    roomId: updated.roomId,
    message: updated,
  });
  return updated;
}

/**
 * Stage 1 entry point: validates monthly budget, optionally invokes `role_a07`
 * to emit a `positioning_confirm` card, or jumps directly into Stage 2 with a single
 * dynamic `relay_progress` card when `skipPositioning` is true.
 */
export async function launchCampaignRelay(
  deps: CampaignRelayDeps,
  input: {
    enterpriseId: string;
    roomId: string;
    actor: RelayActorContext;
    request: LaunchCampaignRelayInput;
  },
): Promise<
  | {
      mode: 'positioning_confirm';
      message: HydratedChatMessage;
      positioning: PositioningBrief;
    }
  | {
      mode: 'relay_progress';
      message: HydratedChatMessage;
      progressMessage: HydratedChatMessage;
      reviewMessage?: HydratedChatMessage | null;
      storyboardMessage?: HydratedChatMessage | null;
      campaignId?: string | null;
      status: string;
    }
> {
  await assertMonthlyBudgetNotExceeded(deps.db, input.enterpriseId);

  const mediaMode = input.request.mediaMode ?? 'graphic';
  const contentFormat = resolveContentFormat(input.request.channel, input.request.contentFormat, mediaMode);
  const handoff = await resolveHandoffPeople(deps.db, input.enterpriseId, {
    channel: input.request.channel,
    contentFormat,
  });

  if (input.request.skipPositioning) {
    const profile = await getProductProfile(deps.db, input.enterpriseId);
    const activeEv = await deps.db
      .select({ id: evidenceItems.id, code: evidenceItems.code })
      .from(evidenceItems)
      .where(and(eq(evidenceItems.enterpriseId, input.enterpriseId), eq(evidenceItems.status, 'active')))
      .limit(3);
    const brief: PositioningBrief = {
      targetAudience: profile?.targetAudiences?.[0] || '核心目标用户',
      angle: `直出「${input.request.goal.slice(0, 48)}」`,
      valueProps: (profile?.valueProps ?? []).slice(0, 3).map((v) => ({ title: v.title, detail: v.detail })),
      recommendedTitle: clampHeadlineForFormat(input.request.goal, contentFormat),
      channel: input.request.channel,
      contentFormat,
      mediaMode,
      summary: `已跳过定位确认，直接进入创作接力：${input.request.goal}`,
      evidenceIds: activeEv.map((e) => e.id),
      evidenceCodes: activeEv.map((e) => e.code),
    };

    const progressMsg = await postAiRoleMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.roomId,
      roleKey: 'role_a04',
      content: `已启动「${brief.recommendedTitle}」推广接力（进度将在本卡实时更新）：`,
      cardType: 'relay_progress',
      cardPayload: {
        status: 'running',
        collapsed: false,
        title: brief.recommendedTitle,
        goal: input.request.goal,
        channel: input.request.channel,
        contentFormat,
        mediaMode,
        skipStoryboardConfirm: Boolean(input.request.skipStoryboardConfirm),
        ownerUserId: input.actor.id,
        positioning: brief,
        steps: buildInitialSteps(false),
        costByCurrency: {},
        elapsedMs: 0,
        startedAt: new Date().toISOString(),
        sourceWeeklyReportRef: input.request.sourceWeeklyReportRef ?? null,
      },
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
      roomId: input.roomId,
      message: progressMsg,
    });

    const result = await executeContentAndGrowthRelay(deps, {
      enterpriseId: input.enterpriseId,
      progressMessageId: progressMsg.id,
      actor: input.actor,
    });
    return { mode: 'relay_progress', message: result.progressMessage, ...result };
  }

  const { brief, costByCurrency } = await generatePositioningBrief(deps, {
    enterpriseId: input.enterpriseId,
    userId: input.actor.id,
    goal: input.request.goal,
    channel: input.request.channel,
    contentFormat,
    mediaMode,
    costByCurrency: {},
  });

  const confirmMsg = await postAiRoleMessage(deps.db, {
    enterpriseId: input.enterpriseId,
    roomId: input.roomId,
    roleKey: 'role_a07',
    content: `已完成「${brief.recommendedTitle}」的定位与选题简报，确认后将自动交给内容创作专家继续接力：`,
    cardType: 'positioning_confirm',
    cardPayload: {
      status: 'pending',
      ownerUserId: input.actor.id,
      initiatorUserId: input.actor.id,
      goal: input.request.goal,
      title: brief.recommendedTitle,
      recommendedTitle: brief.recommendedTitle,
      targetAudience: brief.targetAudience,
      angle: brief.angle,
      valueProps: brief.valueProps,
      summary: brief.summary,
      channel: brief.channel,
      contentFormat: brief.contentFormat,
      mediaMode: brief.mediaMode,
      skipStoryboardConfirm: Boolean(input.request.skipStoryboardConfirm),
      evidenceIds: brief.evidenceIds,
      evidenceCodes: brief.evidenceCodes,
      costByCurrency,
      formalMemberCount: handoff.formalMemberCount,
      reviewerUserId: handoff.reviewerUserId,
      reviewerName: handoff.reviewerName,
      publisherUserId: handoff.publisherUserId,
      publisherName: handoff.publisherName,
      sourceWeeklyReportRef: input.request.sourceWeeklyReportRef ?? null,
    },
  });
  await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
    roomId: input.roomId,
    message: confirmMsg,
  });
  await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', { roomId: input.roomId });
  await deps.chatEvents.publish(input.enterpriseId, 'task.updated', { reason: 'positioning_confirm' });

  return { mode: 'positioning_confirm', message: confirmMsg, positioning: brief };
}

/**
 * Resumable Stage 2 orchestrator: updates ONE `relay_progress` card in-place across
 * `copy -> visuals -> guardrails -> growth`, supports `relay_stop`, `relay_retry_step`,
 * and `relay_fallback_cards` (zero-cost pure-theme HD Chinese cards with Logo & L1 screenshots).
 */
export async function executeContentAndGrowthRelay(
  deps: CampaignRelayDeps,
  input: {
    enterpriseId: string;
    progressMessageId: string;
    actor: RelayActorContext;
    forceFallbackCards?: boolean;
    overrideCampaignId?: string | null;
  },
): Promise<{
  progressMessage: HydratedChatMessage;
  reviewMessage?: HydratedChatMessage | null;
  storyboardMessage?: HydratedChatMessage | null;
  campaignId?: string | null;
  status: string;
}> {
  const { chatMessages } = await import('@dofwd-company/db');
  const [msgRow] = await deps.db
    .select()
    .from(chatMessages)
    .where(and(eq(chatMessages.id, input.progressMessageId), eq(chatMessages.enterpriseId, input.enterpriseId)));
  if (!msgRow) {
    throw new DomainError('NOT_FOUND', '接力进度卡不存在', { operation: 'campaign.relay.execute' });
  }
  const existingPayload = (msgRow.cardPayloadJson ?? {}) as Record<string, unknown>;
  const existingCampaignId =
    input.overrideCampaignId ??
    (typeof existingPayload.campaignId === 'string' ? existingPayload.campaignId : msgRow.linkedCampaignId);

  if (existingCampaignId) {
    const [existingCamp] = await deps.db
      .select({
        createdByUserId: campaigns.createdByUserId,
        assigneeUserId: campaigns.assigneeUserId,
        reviewerUserId: campaigns.reviewerUserId,
      })
      .from(campaigns)
      .where(and(eq(campaigns.id, existingCampaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (existingCamp) {
      const editCheck = evaluateCampaignEditAuthority({
        callerUserId: input.actor.id,
        callerRole: input.actor.role,
        createdByUserId: existingCamp.createdByUserId,
        assigneeUserId: existingCamp.assigneeUserId,
        reviewerUserId: existingCamp.reviewerUserId,
        isRejectionRevision: false,
      });
      if (!editCheck.ok) {
        throw new DomainError(editCheck.code, editCheck.message, {
          operation: 'campaign.relay.edit_authority',
        });
      }
    }
  }

  const startedAtMs = Date.now();
  const baseElapsedMs = Number(existingPayload.elapsedMs ?? 0) || 0;
  let cost: RelayCostByCurrency = { ...((existingPayload.costByCurrency as RelayCostByCurrency | undefined) ?? {}) };
  let steps: RelayStepState[] = Array.isArray(existingPayload.steps)
    ? (existingPayload.steps as RelayStepState[]).map((s) => ({ ...s }))
    : buildInitialSteps(true);
  const positioning = (existingPayload.positioning ?? {}) as PositioningBrief;
  const mediaMode: 'graphic' | 'video' =
    existingPayload.mediaMode === 'video' || positioning.mediaMode === 'video' ? 'video' : 'graphic';
  const channel = String(existingPayload.channel ?? positioning.channel ?? 'xiaohongshu');
  const contentFormat = resolveContentFormat(
    channel,
    (existingPayload.contentFormat ?? positioning.contentFormat) as ContentFormat | undefined,
    mediaMode,
  );
  const goal = String(existingPayload.goal ?? positioning.recommendedTitle ?? '推广任务');
  const skipStoryboardConfirm = Boolean(existingPayload.skipStoryboardConfirm);
  const title = String(existingPayload.title ?? positioning.recommendedTitle ?? goal.slice(0, 48));

  const abortController = new AbortController();
  activeRelayAborts.set(input.progressMessageId, abortController);
  let lastProgressMsg: HydratedChatMessage | null = null;
  let campaignId: string | null = existingCampaignId ?? null;
  let currentCopyHeadline = typeof existingPayload.copyHeadline === 'string' ? existingPayload.copyHeadline : '';
  let currentCopyBody = typeof existingPayload.copyBody === 'string' ? existingPayload.copyBody : '';
  let currentHashtags: string[] = Array.isArray(existingPayload.hashtags)
    ? (existingPayload.hashtags as string[])
    : [];
  let currentCtaLabel = typeof existingPayload.ctaLabel === 'string' ? existingPayload.ctaLabel : '';

  const elapsedNow = () => baseElapsedMs + (Date.now() - startedAtMs);

  const handleStopped = async () => {
    steps = steps.map((s) => (s.status === 'pending' || s.status === 'running' ? { ...s, status: 'stopped' } : s));
    lastProgressMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
      status: 'stopped',
      steps,
      campaignId,
      costByCurrency: cost,
      elapsedMs: elapsedNow(),
      stoppedAt: new Date().toISOString(),
    });
    return { progressMessage: lastProgressMsg, campaignId, status: 'stopped' };
  };

  try {
    await assertMonthlyBudgetNotExceeded(deps.db, input.enterpriseId);
    const profile = await getProductProfile(deps.db, input.enterpriseId);
    const brandName = profile?.productName?.trim() || 'dofwd';
    const handoff = await resolveHandoffPeople(deps.db, input.enterpriseId, { channel, contentFormat });

    // Step 2: copywriting (resume skips if already done & campaign exists)
    const copyState = steps.find((s) => s.key === 'copy');
    if (copyState?.status !== 'done' || !campaignId) {
      if (abortController.signal.aborted) return await handleStopped();
      const stepT0 = Date.now();
      steps = updateStepInList(steps, 'copy', { status: 'running', error: undefined });
      lastProgressMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
        status: 'running',
        steps,
        costByCurrency: cost,
        elapsedMs: elapsedNow(),
      });

      const evidenceIds = positioning.evidenceIds ?? [];
      const evidenceCodes = positioning.evidenceCodes ?? [];
      let rawText = '';
      let copyRepairCtx: {
        skills: Awaited<ReturnType<typeof resolveEffectiveSkillsForRole>>;
        skillAssets: Awaited<ReturnType<typeof loadRuntimeSkillAssets>>;
        knowledgeDocs: Awaited<ReturnType<typeof resolveRuntimeKnowledgeForRole>>;
        memories: Awaited<ReturnType<typeof resolveRuntimeMemoriesForRole>>;
        evidenceText?: string;
        skillIndexText: string;
        maxSystemChars: number;
        historyEpisodesText: string;
      } | null = null;
      try {
        const copyQuery = `${title} ${channel} ${contentFormat} ${positioning.angle ?? ''} ${goal}`;
        const [skills, knowledgeDocs, memories, citedEvRows] = await Promise.all([
          resolveEffectiveSkillsForRole(deps.db, input.enterpriseId, 'role_a04'),
          resolveRuntimeKnowledgeForRole(deps.db, input.enterpriseId, 'role_a04', `${title} ${channel} ${contentFormat}`),
          resolveRuntimeMemoriesForRole(deps.db, input.enterpriseId, 'role_a04'),
          evidenceIds.length > 0
            ? deps.db
                .select({
                  code: evidenceItems.code,
                  title: evidenceItems.title,
                  claimText: evidenceItems.claimText,
                })
                .from(evidenceItems)
                .where(
                  and(
                    eq(evidenceItems.enterpriseId, input.enterpriseId),
                    eq(evidenceItems.status, 'active'),
                    inArray(evidenceItems.id, evidenceIds),
                  ),
                )
            : Promise.resolve([]),
        ]);
        const selectedCopySkills = selectOnDemandRoleSkills(skills, {
          roleKey: 'role_a04',
          query: copyQuery,
          channel,
          contentFormat,
          mediaMode,
        });
        const skillAssets = await loadRuntimeSkillAssets({
          db: deps.db,
          storage: deps.storage,
          enterpriseId: input.enterpriseId,
          activeSkills: selectedCopySkills.fullSkills,
        });
        const evidenceText = citedEvRows
          .map((e) => `[${e.code}] ${e.title}: ${e.claimText}`)
          .join('\n');
        const positioningHandoff = [
          `定位目标受众：${positioning.targetAudience ?? '目标用户'}`,
          `切入角度：${positioning.angle ?? goal}`,
          positioning.summary ? `定位摘要：${positioning.summary}` : '',
          Array.isArray(positioning.valueProps) && positioning.valueProps.length > 0
            ? `核心卖点：\n${positioning.valueProps.map((v) => `- ${v.title}：${v.detail}${v.evidenceCode ? ` [${v.evidenceCode}]` : ''}`).join('\n')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n');
        const copyCtx = allocateRoleContextSections({
          coreProfileText: formatProductProfileForPrompt(profile),
          fullSkills: selectedCopySkills.fullSkills,
          indexOnlySkills: selectedCopySkills.indexOnlySkills,
          skillAssetsChars: skillAssets.reduce((sum, a) => sum + a.content.length + a.relativePath.length + 32, 0),
          hardGuardrailsChars: buildHardGuardrailsText(profile)?.length ?? 0,
          evidenceText: evidenceText || undefined,
          knowledgeDocs,
          memories,
          historyEpisodesText: positioningHandoff,
          query: copyQuery,
        });
        copyRepairCtx = {
          skills: selectedCopySkills.fullSkills,
          skillAssets,
          knowledgeDocs: copyCtx.knowledgeDocs,
          memories: copyCtx.memories,
          evidenceText: copyCtx.evidenceText,
          skillIndexText: copyCtx.skillIndexText,
          maxSystemChars: copyCtx.maxSystemChars,
          historyEpisodesText: copyCtx.historyEpisodesText,
        };
        const turn = await runRoleAgentTurn({
          stepKey: 'relay_copy',
          roleKey: 'role_a04',
          skills: selectedCopySkills.fullSkills,
          skillAssets,
          knowledgeDocs: copyCtx.knowledgeDocs,
          memories: copyCtx.memories,
          evidenceCodes,
          evidenceText: copyCtx.evidenceText,
          hardGuardrailsText: buildHardGuardrailsText(profile),
          extraContextText: copyCtx.skillIndexText || undefined,
          maxSystemChars: copyCtx.maxSystemChars,
          taskPrompt: [
            `请依据定位简报撰写「${channel}」（格式：${contentFormat}）推广文案，避免夸张极限词，贴近真人表达。`,
            copyCtx.historyEpisodesText,
            `产品档案：\n${copyCtx.coreProfileText}`,
            '请仅返回 JSON：{ "titleOptions": ["标题"], "body": "正文", "hashtags": ["标签"], "ctaLabel": "按钮文案" }',
          ].join('\n\n'),
          maxTokens: 4096,
          gatewayInfer: async (req) => {
            const res = await deps.gateway.infer(req);
            cost = addReceiptCost(cost, res.request);
            return res;
          },
          enterpriseId: input.enterpriseId,
          userId: input.actor.id,
          routingPurpose: 'chat',
          requestKind: 'chat',
          campaignId: campaignId ?? undefined,
          requestId: `relay-copy:${randomUUID().slice(0, 8)}`,
          purpose: 'campaign.relay.copy',
        });
        rawText = turn.text;
      } catch {
        // Fallback keeps relay progressing cleanly when no chat provider is configured.
      }

      const copyInput = {
        format: contentFormat,
        title,
        targetAudience: positioning.targetAudience ?? '核心目标用户',
        brief: goal,
        destinationUrl: profile?.downloadUrl || profile?.websiteUrl || null,
        evidenceCodes,
        profile,
      };
      const isSyntheticMockCopy = rawText.includes('[合成模拟');
      let strictResult = parseStrictDeliverablesFromModelText({ rawText, ...copyInput });
      if (!strictResult.ok && !isSyntheticMockCopy && rawText.trim().length > 0 && copyRepairCtx) {
        // Attempt one targeted JSON repair before failing the step cleanly.
        try {
          const repairTurn = await runRoleAgentTurn({
            stepKey: 'relay_copy_repair',
            roleKey: 'role_a04',
            skills: copyRepairCtx.skills,
            skillAssets: copyRepairCtx.skillAssets,
            knowledgeDocs: copyRepairCtx.knowledgeDocs,
            memories: copyRepairCtx.memories,
            evidenceCodes,
            evidenceText: copyRepairCtx.evidenceText,
            hardGuardrailsText: buildHardGuardrailsText(profile),
            extraContextText: copyRepairCtx.skillIndexText || undefined,
            maxSystemChars: copyRepairCtx.maxSystemChars,
            taskPrompt: [
              `上一次文案输出未通过 JSON 校验（原因：${strictResult.reason}）。请修复并仅输出一个完整合法的 JSON 对象，不要截断或添加多余解释。`,
              '结构要求：{ "titleOptions": ["标题"], "body": "完整正文（不得是 JSON 源码）", "hashtags": ["标签"], "ctaLabel": "按钮文案" }',
              copyRepairCtx.historyEpisodesText,
              `上一次输出片段：\n${rawText.slice(0, 1200)}`,
            ].join('\n\n'),
            maxTokens: 4096,
            gatewayInfer: async (req) => {
              const res = await deps.gateway.infer(req);
              cost = addReceiptCost(cost, res.request);
              return res;
            },
            enterpriseId: input.enterpriseId,
            userId: input.actor.id,
            routingPurpose: 'chat',
            requestKind: 'chat',
            campaignId: campaignId ?? undefined,
            requestId: `relay-copy-repair:${randomUUID().slice(0, 8)}`,
            purpose: 'campaign.relay.copy.repair',
          });
          rawText = repairTurn.text;
          strictResult = parseStrictDeliverablesFromModelText({ rawText, ...copyInput });
        } catch (repairErr) {
          strictResult = {
            ok: false,
            reason: `JSON 修复重试失败：${repairErr instanceof Error ? repairErr.message : '模型暂不可用'}`,
          };
        }
      }

      if (!strictResult.ok && !isSyntheticMockCopy) {
        const failReason = rawText.trim()
          ? `文案阶段输出未通过校验（${strictResult.reason}），已阻断下游拆镜与生图避免产出废图`
          : '文案阶段未能获取模型输出，已暂停等待重试';
        steps = updateStepInList(steps, 'copy', {
          status: 'failed',
          elapsedMs: Date.now() - stepT0,
          error: failReason,
        });
        lastProgressMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
          status: 'failed',
          failedStepKey: 'copy',
          canRetry: true,
          canFallbackCards: false,
          error: failReason,
          steps,
          campaignId,
          costByCurrency: cost,
          elapsedMs: elapsedNow(),
        });
        return { progressMessage: lastProgressMsg, campaignId, status: 'failed' };
      }

      const structured = strictResult.ok
        ? strictResult.value
        : parseStrictDeliverablesFromModelText({
            rawText: JSON.stringify({
              titleOptions: [title],
              body: `面向${copyInput.targetAudience}：${goal}`,
              hashtags: [brandName],
              ctaLabel: profile?.ctaText ?? '立即免费体验',
            }),
            ...copyInput,
          }).ok
          ? (
              parseStrictDeliverablesFromModelText({
                rawText: JSON.stringify({
                  titleOptions: [title],
                  body: `面向${copyInput.targetAudience}：${goal}`,
                  hashtags: [brandName],
                  ctaLabel: profile?.ctaText ?? '立即免费体验',
                }),
                ...copyInput,
              }) as { ok: true; value: NonNullable<ReturnType<typeof parseStrictDeliverablesFromModelText> extends { ok: true; value: infer V } ? V : never> }
            ).value
          : {
              format: contentFormat,
              titleOptions: [title],
              body: `面向${copyInput.targetAudience}：${goal}`,
              hashtags: [brandName],
              ctaLabel: profile?.ctaText ?? '立即免费体验',
            };
      currentCopyHeadline = clampHeadlineForFormat(structured.titleOptions[0] ?? title, contentFormat);
      currentCopyBody = structured.body;
      currentHashtags = structured.hashtags ?? [brandName];
      currentCtaLabel = structured.ctaLabel ?? profile?.ctaText ?? '立即免费体验';

      if (!campaignId) {
        const projectCode = await resolveDefaultProjectCode(deps.db, input.enterpriseId);
        const created = await createCampaign(deps.db, {
          enterpriseId: input.enterpriseId,
          userId: input.actor.id,
          projectCode,
          slug: `relay-${randomUUID().slice(0, 6)}`,
          title: title.slice(0, 80),
          channel,
          adapterMode: contentFormat === 'landing_page' ? 'public_landing' : 'manual_export',
          contentFormat,
          targetAudience: positioning.targetAudience ?? '核心目标用户',
          brief: goal,
          citedEvidenceIds: evidenceIds,
          budgetUnits: 1,
          reviewerUserId: handoff.formalMemberCount >= 2 ? handoff.reviewerUserId : null,
          assigneeUserId: input.actor.id,
        });
        campaignId = created.id;
      }

      await deps.db
        .update(campaigns)
        .set({
          copyHeadline: currentCopyHeadline,
          copyBody: currentCopyBody,
          positioningJson: positioning as unknown as Record<string, unknown>,
          deliverablesJson: structured as unknown as Record<string, unknown>,
          updatedAt: new Date(),
        })
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));

      steps = updateStepInList(steps, 'copy', {
        status: 'done',
        elapsedMs: Date.now() - stepT0,
        detail: `已产出「${currentCopyHeadline.slice(0, 18)}」`,
      });
      lastProgressMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
        status: 'running',
        steps,
        campaignId,
        copyHeadline: currentCopyHeadline,
        copyBody: currentCopyBody,
        hashtags: currentHashtags,
        ctaLabel: currentCtaLabel,
        costByCurrency: cost,
        elapsedMs: elapsedNow(),
      });
    }

    // Step 3: visuals (graphic cards OR video storyboard confirm)
    const visualsState = steps.find((s) => s.key === 'visuals');
    if (visualsState?.status !== 'done' || input.forceFallbackCards) {
      if (abortController.signal.aborted) return await handleStopped();
      const stepT0 = Date.now();
      steps = updateStepInList(steps, 'visuals', { status: 'running', error: undefined });
      lastProgressMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
        status: 'running',
        steps,
        costByCurrency: cost,
        elapsedMs: elapsedNow(),
      });

      if (mediaMode === 'video' && !input.forceFallbackCards) {
        const shots = buildStoryboardShots({
          title,
          body: currentCopyBody,
          ctaText: currentCtaLabel || profile?.ctaText || '立即体验',
          screenshots: profile?.brandScreenshots ?? [],
        });
        const voiceInfo = await resolveVideoVoiceSource(deps.gateway, input.enterpriseId);
        const studioClient = deps.videoStudio ?? new VideoStudioClient();
        const project = await planAndCreateVideoProject(
          deps.db,
          studioClient,
          {
            enterpriseId: input.enterpriseId,
            userId: input.actor.id,
            role: input.actor.role,
            permissions: input.actor.permissions,
          },
          {
            script: shots.map((s) => `${s.text} [${Math.min(6, Math.max(4, s.seconds))}s]`).join('\n'),
            title,
            format: 'portrait',
            sourceMode: 'library',
            roomId: msgRow.roomId,
            campaignId,
            visibility: 'team',
          },
        );

        steps = updateStepInList(steps, 'visuals', {
          status: skipStoryboardConfirm ? 'running' : 'done',
          elapsedMs: Date.now() - stepT0,
          detail: skipStoryboardConfirm ? '正在自动合成视频' : `已拆 ${shots.length} 镜，等待确认`,
        });

        if (!skipStoryboardConfirm) {
          lastProgressMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
            status: 'awaiting_storyboard',
            steps,
            campaignId,
            videoProjectId: project.id,
            costByCurrency: cost,
            elapsedMs: elapsedNow(),
          });
          const sbMsg = await postAiRoleMessage(deps.db, {
            enterpriseId: input.enterpriseId,
            roomId: msgRow.roomId,
            roleKey: 'role_a04',
            content: `已完成「${title}」短视频分镜拆解（优先使用 L1 真截图与零费用高清中文标题卡，${voiceInfo.voiceSourceLabel}）：`,
            cardType: 'video_storyboard_confirm',
            cardPayload: {
              status: 'pending',
              ownerUserId: input.actor.id,
              campaignId,
              videoProjectId: project.id,
              progressMessageId: input.progressMessageId,
              title,
              shots,
              voiceSource: voiceInfo.voiceSource,
              voiceSourceLabel: voiceInfo.voiceSourceLabel,
              voiceModelId: voiceInfo.modelId,
              voiceProviderId: voiceInfo.providerId ?? null,
              endCardLogoUrl: profile?.brandLogo?.url ?? null,
              ctaText: currentCtaLabel || profile?.ctaText || '立即体验',
              costByCurrency: cost,
            },
            linkedCampaignId: campaignId,
          });
          await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
            roomId: msgRow.roomId,
            message: sbMsg,
          });
          await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', { roomId: msgRow.roomId });
          return {
            progressMessage: lastProgressMsg,
            storyboardMessage: sbMsg,
            campaignId,
            status: 'awaiting_storyboard',
          };
        }

        // Skip confirm: immediately run storyboard completion & return final review card.
        return await completeVideoStoryboardRelay(deps, {
          enterpriseId: input.enterpriseId,
          actor: input.actor,
          progressMessageId: input.progressMessageId,
          campaignId: campaignId!,
          videoProjectId: project.id,
          shots,
          voiceSourceLabel: voiceInfo.voiceSourceLabel,
          voiceModelId: voiceInfo.modelId,
          voiceProviderId: voiceInfo.providerId,
          costByCurrency: cost,
          baseElapsedMs: elapsedNow(),
        });
      }

      // Graphic path: render HD Chinese PNG cards (auto-embedding real Logo, darkLogo, fontStyle & scene-matched L1 screenshot).
      try {
        const theme: VisualCardTheme =
          profile?.brandDefaultTheme ||
          (contentFormat === 'zhihu' ? 'editorial' : contentFormat === 'short_video' ? 'dark_tech' : 'glass');
        const slides = buildGraphicSlides({
          title,
          headline: currentCopyHeadline || title,
          body: currentCopyBody || goal,
          brandName,
          ctaLabel: currentCtaLabel || profile?.ctaText || '立即免费体验',
          tagline: profile?.tagline || goal,
          screenshots: profile?.brandScreenshots ?? [],
        });
        const rendered = await renderAndPersistVisualCards({
          db: deps.db,
          storage: deps.storage,
          enterpriseId: input.enterpriseId,
          campaignId,
          campaignTitle: title,
          userId: input.actor.id,
          role: input.actor.role,
          permissions: input.actor.permissions,
          input: {
            theme,
            aspectRatio: aspectRatioForFormat(contentFormat),
            brandName,
            brandAccent: profile?.brandAccent || undefined,
            fontStyle: profile?.brandFontStyle || 'modern_sans',
            setFirstAsCover: true,
            slides,
          },
        });
        steps = updateStepInList(steps, 'visuals', {
          status: 'done',
          elapsedMs: Date.now() - stepT0,
          detail: input.forceFallbackCards
            ? `已用零费用纯主题卡片生成 ${rendered.length} 张`
            : `已渲染 ${rendered.length} 张高清中文卡片（含品牌 Logo）`,
        });
        lastProgressMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
          status: 'running',
          steps,
          renderedAssetCount: rendered.length,
          costByCurrency: cost,
          elapsedMs: elapsedNow(),
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : '视觉卡片生成失败';
        steps = updateStepInList(steps, 'visuals', {
          status: 'failed',
          elapsedMs: Date.now() - stepT0,
          error: errMsg,
        });
        lastProgressMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
          status: 'failed',
          failedStepKey: 'visuals',
          canRetry: true,
          canFallbackCards: true,
          error: errMsg,
          steps,
          campaignId,
          costByCurrency: cost,
          elapsedMs: elapsedNow(),
        });
        return { progressMessage: lastProgressMsg, campaignId, status: 'failed' };
      }
    }

    // Step 4: REQ-036 guardrails & move to in_review
    return await finishGuardrailsGrowthAndReview(deps, {
      enterpriseId: input.enterpriseId,
      roomId: msgRow.roomId,
      progressMessageId: input.progressMessageId,
      campaignId: campaignId!,
      actor: input.actor,
      channel,
      contentFormat,
      mediaMode,
      title,
      headline: currentCopyHeadline || title,
      body: currentCopyBody || goal,
      steps,
      costByCurrency: cost,
      baseElapsedMs: elapsedNow(),
      abortSignal: abortController.signal,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const activeStep = steps.find((s) => s.status === 'running')?.key ?? 'copy';
    steps = updateStepInList(steps, activeStep, { status: 'failed', error: errMsg });
    lastProgressMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
      status: 'failed',
      failedStepKey: activeStep,
      canRetry: true,
      canFallbackCards: activeStep === 'visuals',
      error: errMsg,
      steps,
      campaignId,
      costByCurrency: cost,
      elapsedMs: elapsedNow(),
    });
    return { progressMessage: lastProgressMsg, campaignId, status: 'failed' };
  } finally {
    activeRelayAborts.delete(input.progressMessageId);
  }
}

async function finishGuardrailsGrowthAndReview(
  deps: CampaignRelayDeps,
  input: {
    enterpriseId: string;
    roomId: string;
    progressMessageId: string;
    campaignId: string;
    actor: RelayActorContext;
    channel: string;
    contentFormat: ContentFormat;
    mediaMode: 'graphic' | 'video';
    title: string;
    headline: string;
    body: string;
    steps: RelayStepState[];
    costByCurrency: RelayCostByCurrency;
    baseElapsedMs: number;
    videoProjectId?: string | null;
    voiceSourceLabel?: string | null;
    abortSignal?: AbortSignal;
  },
): Promise<{
  progressMessage: HydratedChatMessage;
  reviewMessage?: HydratedChatMessage | null;
  campaignId: string;
  status: string;
}> {
  const t0 = Date.now();
  let steps = [...input.steps];
  let cost = { ...input.costByCurrency };
  const elapsedNow = () => input.baseElapsedMs + (Date.now() - t0);

  if (input.abortSignal?.aborted) {
    steps = steps.map((s) => (s.status === 'pending' || s.status === 'running' ? { ...s, status: 'stopped' } : s));
    const stoppedMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
      status: 'stopped',
      steps,
      costByCurrency: cost,
      elapsedMs: elapsedNow(),
    });
    return { progressMessage: stoppedMsg, campaignId: input.campaignId, status: 'stopped' };
  }

  // Step 4: Guardrails check
  const g0 = Date.now();
  steps = updateStepInList(steps, 'guardrails', { status: 'running', error: undefined });
  await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
    status: 'running',
    steps,
    costByCurrency: cost,
    elapsedMs: elapsedNow(),
  });
  const guardrails = await evaluateCampaignGuardrails(deps.db, input.enterpriseId, input.campaignId);
  steps = updateStepInList(steps, 'guardrails', {
    status: 'done',
    elapsedMs: Date.now() - g0,
    detail:
      guardrails.blockingCount > 0
        ? `检出 ${guardrails.blockingCount} 项阻断红线`
        : guardrails.warningCount > 0
          ? `0 阻断 · ${guardrails.warningCount} 项提醒`
          : '全部通过',
  });

  if (input.abortSignal?.aborted) {
    steps = steps.map((s) => (s.status === 'pending' || s.status === 'running' ? { ...s, status: 'stopped' } : s));
    const stoppedMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
      status: 'stopped',
      steps,
      costByCurrency: cost,
      elapsedMs: elapsedNow(),
    });
    return { progressMessage: stoppedMsg, campaignId: input.campaignId, status: 'stopped' };
  }

  // Step 5: Growth pacing + standard UTM
  const gr0 = Date.now();
  steps = updateStepInList(steps, 'growth', { status: 'running', error: undefined });
  await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
    status: 'running',
    steps,
    costByCurrency: cost,
    elapsedMs: elapsedNow(),
  });

  const [campRow] = await deps.db
    .select({ slug: campaigns.slug, adapterMode: campaigns.adapterMode, destinationUrl: campaigns.destinationUrl })
    .from(campaigns)
    .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
  const handoff = await resolveHandoffPeople(deps.db, input.enterpriseId, {
    channel: input.channel,
    contentFormat: input.contentFormat,
  });
  const { utmCampaign, utmUrl: rawUtmUrl } = buildStandardUtm({
    enterpriseSlug: handoff.enterpriseSlug,
    campaignSlug: campRow?.slug ?? input.campaignId.slice(0, 8),
    channel: input.channel,
    adapterMode: campRow?.adapterMode ?? 'manual_export',
    destinationUrl: campRow?.destinationUrl,
  });
  const noExternalUtm = channelProhibitsExternalUtm(
    input.channel,
    input.contentFormat,
    campRow?.adapterMode ?? 'manual_export',
  );
  const utmUrl = noExternalUtm ? '' : rawUtmUrl;

  let growthNotes = noExternalUtm
    ? `建议在 ${input.channel} 晚间 19:00–21:30 发布，首小时重点回复评论区；该渠道严禁外链，不附 UTM 链接，建议通过口播与主页引导转化，满 3 天/7 天自动提醒复盘。`
    : `建议在 ${input.channel} 晚间 19:00–21:30 发布，首小时重点回复评论区；追踪参数 utm_campaign=${utmCampaign}，满 3 天/7 天自动提醒复盘。`;
  try {
    const profile = await getProductProfile(deps.db, input.enterpriseId);
    const growthQuery = `${input.title} ${input.channel} ${input.contentFormat} ${input.mediaMode}`;
    const [skills, knowledgeDocs, memories] = await Promise.all([
      resolveEffectiveSkillsForRole(deps.db, input.enterpriseId, 'role_a05'),
      resolveRuntimeKnowledgeForRole(deps.db, input.enterpriseId, 'role_a05', `${input.title} ${input.channel}`),
      resolveRuntimeMemoriesForRole(deps.db, input.enterpriseId, 'role_a05'),
    ]);
    const selectedGrowthSkills = selectOnDemandRoleSkills(skills, {
      roleKey: 'role_a05',
      query: growthQuery,
      channel: input.channel,
      contentFormat: input.contentFormat,
      mediaMode: input.mediaMode,
    });
    const growthCtx = allocateRoleContextSections({
      coreProfileText: formatProductProfileForPrompt(profile),
      fullSkills: selectedGrowthSkills.fullSkills,
      indexOnlySkills: selectedGrowthSkills.indexOnlySkills,
      hardGuardrailsChars: buildHardGuardrailsText(profile)?.length ?? 0,
      knowledgeDocs,
      memories,
      historyEpisodesText: `标题：${input.headline}\n正文摘要：${summarizeStructuredText(input.body, 800).digest}`,
      query: growthQuery,
    });
    const turn = await runRoleAgentTurn({
      stepKey: 'relay_growth',
      roleKey: 'role_a05',
      skills: selectedGrowthSkills.fullSkills,
      knowledgeDocs: growthCtx.knowledgeDocs,
      memories: growthCtx.memories,
      evidenceCodes: [],
      hardGuardrailsText: buildHardGuardrailsText(profile),
      extraContextText: growthCtx.skillIndexText || undefined,
      maxSystemChars: growthCtx.maxSystemChars,
      taskPrompt: `请为「${input.title}」（渠道：${input.channel}，形态：${input.mediaMode}）给出 100 字以内的发布时机、冷启动互动动作与止损建议。${noExternalUtm ? '注意：本渠道严禁外链，本单不附 UTM 链接，请勿建议挂外链。' : ''}\n\n产品摘要：\n${summarizeStructuredText(growthCtx.coreProfileText, 1000).digest}`,
      maxTokens: 1024,
      gatewayInfer: async (req) => {
        const res = await deps.gateway.infer(req);
        cost = addReceiptCost(cost, res.request);
        return res;
      },
      enterpriseId: input.enterpriseId,
      userId: input.actor.id,
      routingPurpose: 'chat',
      requestKind: 'chat',
      campaignId: input.campaignId,
      requestId: `relay-growth:${randomUUID().slice(0, 8)}`,
      purpose: 'campaign.relay.growth',
    });
    if (turn.text.trim()) {
      growthNotes = noExternalUtm
        ? turn.text.trim().slice(0, 480)
        : `${turn.text.trim().slice(0, 480)}\n追踪参数：utm_campaign=${utmCampaign}`;
    }
  } catch {
    // Graceful deterministic fallback keeps growth plan complete.
  }

  await applyCampaignPipelineOutputs(deps.db, {
    enterpriseId: input.enterpriseId,
    campaignId: input.campaignId,
    positioningJson: { source: 'campaign_relay' },
    copyHeadline: input.headline,
    copyBody: input.body,
    growthNotes,
    authorActorIds: [],
  });

  steps = updateStepInList(steps, 'growth', {
    status: 'done',
    elapsedMs: Date.now() - gr0,
    detail: noExternalUtm ? '渠道禁外链，已生成无外链投放建议' : `已生成 UTM (${utmCampaign})`,
  });

  const finalElapsedMs = elapsedNow();
  const progressMessage = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
    status: 'completed',
    collapsed: true,
    steps,
    campaignId: input.campaignId,
    costByCurrency: cost,
    elapsedMs: finalElapsedMs,
    completedAt: new Date().toISOString(),
  });

  await supersedePriorReviewCards(deps, {
    enterpriseId: input.enterpriseId,
    roomId: input.roomId,
    campaignId: input.campaignId,
    reason: '已生成新版待审成品',
  });

  const reviewBuilt = await buildReviewRequestPayload(deps.db, input.enterpriseId, input.campaignId, {
    costByCurrency: cost,
    elapsedMs: finalElapsedMs,
    growthPlan: { summary: growthNotes, utmCampaign: noExternalUtm ? '' : utmCampaign, utmUrl },
    mediaMode: input.mediaMode,
    videoProjectId: input.videoProjectId ?? null,
    voiceSourceLabel: input.voiceSourceLabel ?? null,
  });

  const mentions: ChatMentionEntry[] =
    reviewBuilt.handoff.formalMemberCount >= 2 && reviewBuilt.handoff.reviewerUserId && reviewBuilt.handoff.reviewerName
      ? [{ kind: 'human', id: reviewBuilt.handoff.reviewerUserId, label: reviewBuilt.handoff.reviewerName }]
      : [];
  const reviewPromptLine =
    reviewBuilt.handoff.formalMemberCount <= 1
      ? `已完成「${input.title}」全套成品与红线体检，请确认后解锁发布包：`
      : reviewBuilt.handoff.reviewerName
        ? `已完成「${input.title}」全套成品与红线体检，请指定审校人 @${reviewBuilt.handoff.reviewerName} 审校：`
        : `已完成「${input.title}」全套成品与红线体检，请具备审校权限的同事把关：`;

  const rawReviewMessage = await postAiRoleMessage(deps.db, {
    enterpriseId: input.enterpriseId,
    roomId: input.roomId,
    roleKey: 'role_a05',
    content: reviewPromptLine,
    cardType: 'review_request',
    cardPayload: reviewBuilt.payload,
    linkedCampaignId: input.campaignId,
  });
  const reviewMessage = await attachMessageMentions(deps.db, {
    enterpriseId: input.enterpriseId,
    roomId: input.roomId,
    message: rawReviewMessage,
    mentions,
  });
  await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
    roomId: input.roomId,
    message: reviewMessage,
  });
  await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', {
    roomId: input.roomId,
    mentionedUserIds: mentions.filter((m) => m.kind === 'human').map((m) => m.id),
  });
  await deps.chatEvents.publish(input.enterpriseId, 'task.updated', {
    reason: 'review_requested',
    campaignId: input.campaignId,
  });

  return { progressMessage, reviewMessage, campaignId: input.campaignId, status: 'completed' };
}

/**
 * Completes the video storyboard relay: renders HD Chinese title cards + Company Logo/CTA end-card,
 * attempts live video-studio render when online (gracefully falling back to storyboard cards + SRT draft),
 * runs REQ-036 video guardrails, and posts the upgraded `review_request` card.
 */
export async function completeVideoStoryboardRelay(
  deps: CampaignRelayDeps,
  input: {
    enterpriseId: string;
    actor: RelayActorContext;
    progressMessageId: string;
    campaignId: string;
    videoProjectId: string;
    shots: StoryboardShotPlan[];
    voiceSourceLabel: string;
    voiceModelId?: string;
    voiceProviderId?: string;
    costByCurrency?: RelayCostByCurrency;
    baseElapsedMs?: number;
  },
): Promise<{
  progressMessage: HydratedChatMessage;
  reviewMessage?: HydratedChatMessage | null;
  campaignId: string;
  status: string;
}> {
  const { chatMessages } = await import('@dofwd-company/db');
  const [msgRow] = await deps.db
    .select()
    .from(chatMessages)
    .where(and(eq(chatMessages.id, input.progressMessageId), eq(chatMessages.enterpriseId, input.enterpriseId)));
  if (!msgRow) {
    throw new DomainError('NOT_FOUND', '接力进度卡不存在', { operation: 'campaign.relay.video_complete' });
  }
  const existingPayload = (msgRow.cardPayloadJson ?? {}) as Record<string, unknown>;
  let steps: RelayStepState[] = Array.isArray(existingPayload.steps)
    ? (existingPayload.steps as RelayStepState[]).map((s) => ({ ...s }))
    : buildInitialSteps(true);
  const cost = mergeCosts(existingPayload.costByCurrency as RelayCostByCurrency | undefined, input.costByCurrency);
  const t0 = Date.now();
  const baseElapsed = input.baseElapsedMs ?? (Number(existingPayload.elapsedMs ?? 0) || 0);

  const [camp] = await deps.db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
  if (!camp) {
    throw new DomainError('NOT_FOUND', '关联的推广活动不存在', { operation: 'campaign.relay.video_complete' });
  }
  const profile = await getProductProfile(deps.db, input.enterpriseId);
  const brandName = profile?.productName?.trim() || 'dofwd';

  try {
  // Render HD Chinese storyboard title cards + Company Logo/CTA end-card PNGs so the campaign always has crisp visuals.
  steps = updateStepInList(steps, 'visuals', { status: 'running', detail: '正在合成片头/分镜/片尾卡与配音' });
  await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
    status: 'running',
    steps,
    costByCurrency: cost,
  });

  const slides: VisualCardSlideInput[] = input.shots.map((shot, idx) => {
    const isEnd = shot.visualSource === 'end_card' || idx === input.shots.length - 1;
    if (isEnd) {
      return {
        layout: 'cta',
        eyebrow: brandName,
        title: shot.text.slice(0, 22),
        subtitle: profile?.tagline?.slice(0, 48) || '扫码或点击链接立即体验',
        bullets: [profile?.ctaText?.slice(0, 14) || '立即体验'],
        footer: brandName,
      };
    }
    if (shot.brandScreenshotId) {
      return {
        layout: 'screenshot_showcase',
        eyebrow: shot.slot,
        title: shot.brandScreenshotTitle?.slice(0, 20) || camp.title.slice(0, 20),
        subtitle: shot.text.slice(0, 48),
        screenshotBrandAssetId: shot.brandScreenshotId,
        footer: brandName,
      };
    }
    return {
      layout: idx === 0 ? 'cover' : 'bullet_list',
      eyebrow: `${brandName} · ${shot.slot}`,
      title: shot.text.slice(0, 22),
      subtitle: idx === 0 ? camp.title.slice(0, 48) : undefined,
      bullets: idx === 0 ? undefined : [shot.text.slice(0, 44)],
      footer: brandName,
    };
  });

  await renderAndPersistVisualCards({
    db: deps.db,
    storage: deps.storage,
    enterpriseId: input.enterpriseId,
    campaignId: camp.id,
    campaignTitle: camp.title,
    userId: input.actor.id,
    role: input.actor.role,
    permissions: input.actor.permissions,
    input: {
      theme: profile?.brandDefaultTheme || 'dark_tech',
      aspectRatio: '9:16',
      brandName,
      brandAccent: profile?.brandAccent || undefined,
      fontStyle: profile?.brandFontStyle || 'modern_sans',
      setFirstAsCover: true,
      slides,
    },
  });

  // Persist a standard SRT subtitle draft onto the campaign so the publish pack ZIP always includes subtitle.srt.
  const srtLines: string[] = [];
  let cursorSec = 0;
  const fmtSrt = (sec: number) => {
    const h = String(Math.floor(sec / 3600)).padStart(2, '0');
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${h}:${m}:${s},000`;
  };
  input.shots.forEach((shot, i) => {
    const dur = Math.max(2, shot.seconds || 4);
    srtLines.push(`${i + 1}\n${fmtSrt(cursorSec)} --> ${fmtSrt(cursorSec + dur)}\n${shot.text}\n`);
    cursorSec += dur;
  });
  const srtBuffer = Buffer.from(srtLines.join('\n'), 'utf8');
  const srtSha = createHash('sha256').update(srtBuffer).digest('hex');
  const srtKey = `enterprises/${input.enterpriseId}/campaigns/${camp.id}/assets/${randomUUID()}.srt`;
  await deps.storage.putObject({
    key: srtKey,
    body: srtBuffer,
    contentType: 'application/x-subrip',
    sha256: srtSha,
  });
  await createCampaignAsset(deps.db, {
    enterpriseId: input.enterpriseId,
    campaignId: camp.id,
    providerId: null,
    model: 'relay-srt-v1',
    prompt: `${camp.title} 字幕 SRT`,
    aspectRatio: '9:16',
    objectKey: srtKey,
    mimeType: 'application/x-subrip',
    sizeBytes: srtBuffer.length,
    sha256: srtSha,
    isCover: false,
    kind: 'video_subtitle',
    userId: input.actor.id,
  });

  // Best-effort speech synthesis & standalone video-studio render when online.
  let renderDetail = `已生成 ${slides.length} 张分镜卡与 SRT 字幕（${input.voiceSourceLabel}）`;
  const studioClient = deps.videoStudio ?? new VideoStudioClient();
  const actor = {
    enterpriseId: input.enterpriseId,
    userId: input.actor.id,
    role: input.actor.role,
    permissions: input.actor.permissions,
  };
  try {
    if (input.voiceModelId) {
      await synthesizeProjectSpeech(deps.db, deps.gateway, deps.storage, actor, input.videoProjectId, {
        operation: 'voice',
        submissionId: `relay-tts:${input.videoProjectId.slice(0, 8)}:${randomUUID().slice(0, 6)}`,
        modelId: input.voiceModelId,
        providerId: input.voiceProviderId,
        text: input.shots.map((s) => s.text).join('。'),
        autoAdopt: true,
      }).catch(() => undefined);
    }
    const started = await startVideoRender(
      deps.db,
      studioClient,
      deps.storage,
      deps.chatEvents,
      actor,
      input.videoProjectId,
      {},
    );
    if (started.activeRenderJob?.id) {
      await syncRenderJobStatus(
        deps.db,
        studioClient,
        deps.storage,
        deps.chatEvents,
        actor,
        input.videoProjectId,
        started.activeRenderJob.id,
      ).catch(() => undefined);
      renderDetail = `已提交视频合成并附带分镜卡/SRT（${input.voiceSourceLabel}）`;
    }
  } catch {
    renderDetail = `视频制片引擎离线，已生成全套分镜卡（含片尾 Logo）与 SRT 字幕（可前往视频工作台一键合成）`;
  }

  steps = updateStepInList(steps, 'visuals', {
    status: 'done',
    elapsedMs: Date.now() - t0,
    detail: renderDetail,
  });

  return await finishGuardrailsGrowthAndReview(deps, {
    enterpriseId: input.enterpriseId,
    roomId: msgRow.roomId,
    progressMessageId: input.progressMessageId,
    campaignId: camp.id,
    actor: input.actor,
    channel: camp.channel,
    contentFormat: 'short_video',
    mediaMode: 'video',
    title: camp.title,
    headline: camp.copyHeadline ?? camp.title,
    body: camp.copyBody ?? camp.brief,
    steps,
    costByCurrency: cost,
    baseElapsedMs: baseElapsed + (Date.now() - t0),
    videoProjectId: input.videoProjectId,
    voiceSourceLabel: input.voiceSourceLabel,
  });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const activeStep = steps.find((s) => s.status === 'running')?.key ?? 'visuals';
    steps = updateStepInList(steps, activeStep, {
      status: 'failed',
      elapsedMs: Date.now() - t0,
      error: errMsg,
    });
    const failedMsg = await emitCardUpdate(deps, input.enterpriseId, input.progressMessageId, {
      status: 'failed',
      failedStepKey: activeStep,
      canRetry: true,
      canFallbackCards: activeStep === 'visuals',
      error: errMsg,
      steps,
      campaignId: camp.id,
      videoProjectId: input.videoProjectId,
      costByCurrency: cost,
      elapsedMs: baseElapsed + (Date.now() - t0),
    });
    return { progressMessage: failedMsg, campaignId: camp.id, status: 'failed' };
  }
}

/**
 * Automatically invoked after a Plan A `review_reject` verdict: checks single-owner/reviewer
 * authority, calls `role_a04` with the rejection rationale, saves a new substantive revision,
 * re-runs guardrails, and posts a fresh `review_request` card.
 */
export async function reviseCampaignFromRejection(
  deps: CampaignRelayDeps,
  input: {
    enterpriseId: string;
    roomId: string;
    campaignId: string;
    actor: RelayActorContext;
    rationale: string;
    regenerateCards?: boolean;
    isPostApprovalRevision?: boolean;
  },
): Promise<{ reviewMessage: HydratedChatMessage; campaignId: string }> {
  const [camp] = await deps.db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
  if (!camp) {
    throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.relay.revise' });
  }
  if (camp.archivedAt) {
    throw new DomainError('CONFLICT', '活动已归档，请先取消归档再发起 AI 修订', {
      operation: 'campaign.relay.revise',
    });
  }

  const editCheck = evaluateCampaignEditAuthority({
    callerUserId: input.actor.id,
    callerRole: input.actor.role,
    createdByUserId: camp.createdByUserId,
    assigneeUserId: camp.assigneeUserId,
    reviewerUserId: camp.reviewerUserId,
    isRejectionRevision: true,
  });
  if (!editCheck.ok) {
    throw new DomainError(editCheck.code, editCheck.message, {
      operation: 'campaign.relay.revise.authority',
    });
  }

  const instructionPrefix = input.isPostApprovalRevision ? '审校后微调重做意见' : '审校驳回修改意见';
  const digestRationale = summarizeStructuredText(input.rationale, 1800).digest;
  const contentSkills = await resolveEffectiveSkillsForRole(
    deps.db,
    input.enterpriseId,
    'role_a04',
    camp.selectedSkillKeys ?? undefined,
  );
  const selectedRevisionSkills = selectOnDemandRoleSkills(contentSkills, {
    roleKey: 'role_a04',
    query: `${camp.title} ${camp.channel} ${digestRationale}`,
    channel: camp.channel,
    contentFormat: camp.contentFormat,
    mediaMode: camp.contentFormat === 'short_video' ? 'video' : 'graphic',
    pinnedSkillKeys: camp.selectedSkillKeys ?? undefined,
  });
  const suggestion = await rewriteCampaignContent({
    db: deps.db,
    gateway: deps.gateway,
    storage: deps.storage,
    enterpriseId: input.enterpriseId,
    userId: input.actor.id,
    campaignId: camp.id,
    instruction: `${instructionPrefix}：${digestRationale}`,
    stylePreset: 'custom',
    selectedSkillKeys: selectedRevisionSkills.fullSkills.map((s) => s.skillKey),
  });

  const nextHeadline = suggestion.headline || camp.copyHeadline || camp.title;
  const nextBody = suggestion.body || camp.copyBody || camp.brief;

  await submitCampaignRevision(deps.db, {
    enterpriseId: input.enterpriseId,
    campaignId: camp.id,
    userId: input.actor.id,
    headline: nextHeadline,
    body: nextBody,
    summary: input.isPostApprovalRevision
      ? `审校后 AI 微调重做：${input.rationale}`
      : `按驳回意见自动修订：${input.rationale}`,
    appendTraceStep: suggestion.traceStep as unknown as Record<string, unknown> | undefined,
  });

  let cardsRegenerated = false;
  if (input.regenerateCards) {
    try {
      const draft = await autoDraftCampaignCards(deps.db, input.enterpriseId, {
        title: camp.title,
        brief: camp.brief,
        contentFormat: camp.contentFormat,
        maskedHeadline: nextHeadline,
        maskedBody: nextBody,
        deliverablesJson: (camp.deliverablesJson ?? null) as {
          altTitles?: string[];
          coverText?: string;
          callToAction?: string;
          cta?: string;
        } | null,
      });
      const profile = await getProductProfile(deps.db, input.enterpriseId);
      await renderAndPersistVisualCards({
        db: deps.db,
        storage: deps.storage,
        enterpriseId: input.enterpriseId,
        campaignId: camp.id,
        campaignTitle: camp.title,
        userId: input.actor.id,
        role: input.actor.role,
        permissions: input.actor.permissions,
        input: {
          theme: profile?.brandDefaultTheme || draft.theme,
          aspectRatio: aspectRatioForFormat(
            resolveContentFormat(camp.channel, camp.contentFormat as ContentFormat | null),
          ),
          brandName: draft.brandName,
          brandAccent: profile?.brandAccent || undefined,
          fontStyle: profile?.brandFontStyle || 'modern_sans',
          setFirstAsCover: true,
          slides: draft.slides,
        },
      });
      cardsRegenerated = true;
    } catch {
      // Keep the copy revision and fresh review_request card even if optional card re-render fails.
    }
  }

  await supersedePriorReviewCards(deps, {
    enterpriseId: input.enterpriseId,
    roomId: input.roomId,
    campaignId: camp.id,
    reason: input.isPostApprovalRevision ? '已根据微调意见生成新版' : '已根据驳回意见生成新版',
  });

  const reviewBuilt = await buildReviewRequestPayload(deps.db, input.enterpriseId, camp.id, {
    costByCurrency: {},
  });
  const mentions: ChatMentionEntry[] =
    reviewBuilt.handoff.formalMemberCount >= 2 && reviewBuilt.handoff.reviewerUserId && reviewBuilt.handoff.reviewerName
      ? [{ kind: 'human', id: reviewBuilt.handoff.reviewerUserId, label: reviewBuilt.handoff.reviewerName }]
      : [];

  const promptContent = input.isPostApprovalRevision
    ? `已根据微调意见「${input.rationale.slice(0, 60)}」完成新版修订${cardsRegenerated ? '并重绘高清配图' : ''}，请重新审校新版成品：`
    : `已根据驳回意见「${input.rationale.slice(0, 60)}」完成修订并更新红线体检，请重新审校新版成品：`;

  const rawReviewMessage = await postAiRoleMessage(deps.db, {
    enterpriseId: input.enterpriseId,
    roomId: input.roomId,
    roleKey: 'role_a04',
    content: promptContent,
    cardType: 'review_request',
    cardPayload: reviewBuilt.payload,
    linkedCampaignId: camp.id,
  });
  const reviewMessage = await attachMessageMentions(deps.db, {
    enterpriseId: input.enterpriseId,
    roomId: input.roomId,
    message: rawReviewMessage,
    mentions,
  });
  await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
    roomId: input.roomId,
    message: reviewMessage,
  });
  await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', {
    roomId: input.roomId,
    mentionedUserIds: mentions.filter((m) => m.kind === 'human').map((m) => m.id),
  });
  await deps.chatEvents.publish(input.enterpriseId, 'task.updated', {
    reason: 'review_revised',
    campaignId: camp.id,
  });

  return { reviewMessage, campaignId: camp.id };
}

/**
 * Packages a 1-on-1 DM deliverable into an official `review_request` card in `# 营销总控台`,
 * enforcing the single-owner guard and running REQ-036 guardrails.
 */
export async function handoffDeliverableToHq(
  deps: CampaignRelayDeps,
  input: {
    enterpriseId: string;
    sourceRoomId: string;
    actor: RelayActorContext;
    request: HandoffToHqInput;
  },
): Promise<{
  hqRoomId: string;
  campaignId: string;
  reviewMessage: HydratedChatMessage;
  sourceNotice?: HydratedChatMessage;
}> {
  const hq = await ensureHqRoom(deps.db, input.enterpriseId, input.actor.id);
  let campaignId = input.request.campaignId ?? null;

  if (campaignId) {
    const [camp] = await deps.db
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!camp) {
      throw new DomainError('NOT_FOUND', '要投递的推广活动不存在', { operation: 'campaign.handoff' });
    }
    const editCheck = evaluateCampaignEditAuthority({
      callerUserId: input.actor.id,
      callerRole: input.actor.role,
      createdByUserId: camp.createdByUserId,
      assigneeUserId: camp.assigneeUserId,
      reviewerUserId: camp.reviewerUserId,
      isRejectionRevision: false,
    });
    if (!editCheck.ok) {
      throw new DomainError(editCheck.code, editCheck.message, {
        operation: 'campaign.handoff.authority',
      });
    }
    if (input.request.headline || input.request.body) {
      await deps.db
        .update(campaigns)
        .set({
          ...(input.request.headline ? { copyHeadline: input.request.headline } : {}),
          ...(input.request.body ? { copyBody: input.request.body } : {}),
          status: camp.status === 'draft' || camp.status === 'revision_required' ? 'in_review' : camp.status,
          updatedAt: new Date(),
        })
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    } else if (camp.status === 'draft' || camp.status === 'revision_required') {
      await deps.db
        .update(campaigns)
        .set({ status: 'in_review', updatedAt: new Date() })
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    }
  } else {
    const channel = input.request.channel || 'xiaohongshu';
    const contentFormat = resolveContentFormat(channel, input.request.contentFormat);
    const title = (input.request.title || input.request.headline || '私聊投递成品').slice(0, 80);
    const headline = clampHeadlineForFormat(input.request.headline || title, contentFormat);
    const body = input.request.body || headline;
    const projectCode = await resolveDefaultProjectCode(deps.db, input.enterpriseId);
    const handoff = await resolveHandoffPeople(deps.db, input.enterpriseId, { channel, contentFormat });

    const created = await createCampaign(deps.db, {
      enterpriseId: input.enterpriseId,
      userId: input.actor.id,
      projectCode,
      slug: `dm-${randomUUID().slice(0, 6)}`,
      title,
      channel,
      adapterMode: contentFormat === 'landing_page' ? 'public_landing' : 'manual_export',
      contentFormat,
      targetAudience: '产品核心用户',
      brief: body.slice(0, 300),
      citedEvidenceIds: [],
      budgetUnits: 1,
      reviewerUserId: handoff.formalMemberCount >= 2 ? handoff.reviewerUserId : null,
      assigneeUserId: input.actor.id,
    });
    campaignId = created.id;
    await deps.db
      .update(campaigns)
      .set({
        copyHeadline: headline,
        copyBody: body,
        deliverablesJson: {
          format: contentFormat,
          hashtags: input.request.tags ?? [],
          sourceAssetUrls: input.request.assetUrls ?? [],
        },
        status: 'in_review',
        updatedAt: new Date(),
      })
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
  }

  const reviewBuilt = await buildReviewRequestPayload(deps.db, input.enterpriseId, campaignId, {});
  const mentions: ChatMentionEntry[] =
    reviewBuilt.handoff.formalMemberCount >= 2 && reviewBuilt.handoff.reviewerUserId && reviewBuilt.handoff.reviewerName
      ? [{ kind: 'human', id: reviewBuilt.handoff.reviewerUserId, label: reviewBuilt.handoff.reviewerName }]
      : [];

  const rawReviewMessage = await postAiRoleMessage(deps.db, {
    enterpriseId: input.enterpriseId,
    roomId: hq.id,
    roleKey: 'role_a04',
    content:
      reviewBuilt.handoff.formalMemberCount >= 2 && reviewBuilt.handoff.reviewerName
        ? `${input.actor.displayName} 从私聊草稿桌投递了「${reviewBuilt.campaign.title}」，请 @${reviewBuilt.handoff.reviewerName} 审校：`
        : `${input.actor.displayName} 从私聊草稿桌投递了「${reviewBuilt.campaign.title}」，已完成红线体检，请确认：`,
    cardType: 'review_request',
    cardPayload: reviewBuilt.payload,
    linkedCampaignId: campaignId,
  });
  const reviewMessage = await attachMessageMentions(deps.db, {
    enterpriseId: input.enterpriseId,
    roomId: hq.id,
    message: rawReviewMessage,
    mentions,
  });
  await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
    roomId: hq.id,
    message: reviewMessage,
  });
  await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', {
    roomId: hq.id,
    mentionedUserIds: mentions.filter((m) => m.kind === 'human').map((m) => m.id),
  });
  await deps.chatEvents.publish(input.enterpriseId, 'task.updated', {
    reason: 'dm_handoff_to_hq',
    campaignId,
  });

  let sourceNotice: HydratedChatMessage | undefined;
  if (input.sourceRoomId !== hq.id) {
    const rawNotice = await postSystemRoomMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.sourceRoomId,
      content: `已将「${reviewBuilt.campaign.title}」打包投递到 # ${hq.title} 发起审校。`,
    });
    sourceNotice = await attachMessageMentions(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.sourceRoomId,
      message: rawNotice,
      mentions: [],
      linkedCampaignId: campaignId,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
      roomId: input.sourceRoomId,
      message: sourceNotice,
    });
  }

  return { hqRoomId: hq.id, campaignId, reviewMessage, sourceNotice };
}
