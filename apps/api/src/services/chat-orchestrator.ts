import { createHash, randomUUID } from 'node:crypto';
import { runRoleAgentTurn, type GatewayImagePart } from '@dofwd-company/agent-runtime';
import {
  AI_ROLE_SPEC_MAP,
  type AiRoleKey,
  type ChatExecutionTraceMeta,
  type ChatMessageAttachment,
  type ChatSubagentStep,
  type ChatThinkingMeta,
  type EnterprisePermission,
  type ExecutionTraceStep,
  type MembershipRole,
  type ParsedChatInput,
} from '@dofwd-company/contracts';
import {
  campaigns,
  chatMessages,
  evidenceItems,
  projects,
  users,
  type AppDatabase,
} from '@dofwd-company/db';
import {
  assertChatAttachmentKeyInRoom,
  buildChatAttachmentMetaKey,
  buildChatAttachmentObjectKey,
  createCampaign,
  createCampaignAsset,
  createExperienceMemory,
  createMemberTask,
  createWorkspaceItem,
  enqueueOrGetTask,
  findLatestOrLinkedCampaign,
  getChannelDashboard,
  getMarketingAnalytics,
  getProductProfile,
  isTextExtractableMime,
  listRecentEpisodesForContext,
  MAX_CHAT_AI_IMAGE_BYTES,
  MAX_CHAT_AI_IMAGES,
  MAX_CHAT_AI_TEXT_CHARS,
  postAiRoleMessage,
  postSystemRoomMessage,
  resolveEffectiveSkillsForRole,
  resolveRuntimeKnowledgeForRole,
  resolveRuntimeMemoriesForRole,
  resolveWorkspaceContextForAi,
  saveMemoryEpisode,
  updateMemberTask,
  type HydratedChatMessage,
  type HydratedMemberTask,
} from '@dofwd-company/governance';
import { enterpriseMemberships } from '@dofwd-company/db';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { ChatEventBus } from './chat-events.js';
import type { ModelGatewayClient } from './gateway-client.js';
import {
  buildHardGuardrailsText,
  formatProductProfileForPrompt,
  generateMarketingIdeas,
} from './marketing-ai.js';
import {
  allocateRoleContextSections,
  runMarketingTaskPipeline,
  selectOnDemandRoleSkills,
} from './marketing-runner.js';
import type { StorageService } from './s3.js';
import { loadRuntimeSkillAssets } from './skill-runtime-assets.js';
import { planAndCreateVideoProject } from '../video/project-service.js';
import { VideoStudioClient } from '../video/studio-client.js';

export interface ChatOrchestratorDeps {
  db: AppDatabase;
  gateway: ModelGatewayClient;
  storage: StorageService;
  chatEvents: ChatEventBus;
}

export interface ChatRoomContext {
  id: string;
  kind: string;
  title?: string;
  dmAiRoleKey: string | null;
  campaignId: string | null;
}

function slugSuffix(): string {
  return randomUUID().slice(0, 6);
}

/**
 * Resolves the visible AI reply text without silently masking truncated or empty outputs
 * behind a fake acknowledgment message.
 */
export function resolveAiReplyText(input: {
  text: string;
  reasoningText?: string | null;
  finishReason?: string | null;
  roleName: string;
}): string {
  if (input.text.trim()) {
    return input.text;
  }
  const normalizedReason = (input.finishReason ?? '').trim().toLowerCase();
  if (normalizedReason === 'length' || normalizedReason === 'max_tokens') {
    return '模型深度思考阶段已达到本次输出上限，未能生成最终正文。请重试，或将任务拆分为更聚焦的单步指令。';
  }
  if (input.reasoningText?.trim()) {
    return '模型本次仅返回了思考过程而未输出正文结论，请重新发送或补充要求再试。';
  }
  return `已收到请求（${input.roleName}），但模型本次未返回正文内容，请稍后重试。`;
}

function buildExecutionMetaPayload(turn: {
  reasoningText: string | null;
  durationMs: number;
  receipt: { reasoningTokens?: number; latencyMs?: number };
  traceStep: ExecutionTraceStep;
}): {
  thinking?: ChatThinkingMeta;
  executionTrace: ChatExecutionTraceMeta;
} {
  const executionTrace: ChatExecutionTraceMeta = {
    roleName: turn.traceStep.roleName,
    model: turn.traceStep.model ?? 'auto',
    runtimeEngine: turn.traceStep.runtimeEngine,
    runtimeVersion: turn.traceStep.runtimeVersion,
    durationMs: turn.durationMs,
    skills: turn.traceStep.skills.map((s) => ({
      skillKey: s.skillKey,
      name: s.name,
      ...(s.loadedFiles && s.loadedFiles.length > 0 ? { loadedFiles: s.loadedFiles } : {}),
    })),
    ...(turn.traceStep.knowledgeDocs && turn.traceStep.knowledgeDocs.length > 0
      ? { knowledgeDocs: turn.traceStep.knowledgeDocs.map((d) => ({ title: d.title, category: d.source })) }
      : {}),
    ...(turn.traceStep.memories && turn.traceStep.memories.length > 0
      ? { memories: turn.traceStep.memories.map((m) => ({ title: m.title })) }
      : {}),
    ...(turn.traceStep.evidenceCodes.length > 0
      ? { evidenceCodes: turn.traceStep.evidenceCodes }
      : {}),
  };

  if (turn.reasoningText?.trim()) {
    return {
      thinking: {
        text: turn.reasoningText.trim(),
        durationMs: turn.receipt.latencyMs ?? turn.durationMs,
        ...(turn.receipt.reasoningTokens ? { tokens: turn.receipt.reasoningTokens } : {}),
      },
      executionTrace,
    };
  }
  return { executionTrace };
}

function buildSubagentsFromCampaignTrace(
  fresh: {
    executionTraceJson: Record<string, unknown> | null;
    positioningJson: Record<string, unknown> | null;
    copyHeadline: string | null;
    growthNotes: string | null;
  } | undefined,
): ChatSubagentStep[] {
  const rawSteps = Array.isArray(fresh?.executionTraceJson?.steps)
    ? (fresh!.executionTraceJson!.steps as ExecutionTraceStep[])
    : [];
  const stepMeta: Record<string, { stage: string; summary: string }> = {
    position: {
      stage: '第 1 步 · 定位策划',
      summary: String(fresh?.positioningJson?.summary ?? '').slice(0, 120),
    },
    copy: {
      stage: '第 2 步 · 稿件撰写',
      summary: String(fresh?.copyHeadline ?? '').slice(0, 120),
    },
    growth: {
      stage: '第 3 步 · 投放建议',
      summary: String(fresh?.growthNotes ?? '').slice(0, 120),
    },
  };
  return rawSteps.map((s) => ({
    roleKey: s.roleKey,
    roleName: s.roleName,
    stage: stepMeta[s.stepKey]?.stage ?? s.stepKey,
    status: 'done' as const,
    skills: s.skills.map((sk) => sk.name),
    summary: stepMeta[s.stepKey]?.summary || undefined,
  }));
}

async function resolveDefaultProjectCode(db: AppDatabase, enterpriseId: string): Promise<string | null> {
  const [activeProj] = await db
    .select({ code: projects.code })
    .from(projects)
    .where(and(eq(projects.enterpriseId, enterpriseId), eq(projects.active, true)))
    .orderBy(asc(projects.createdAt))
    .limit(1);
  if (activeProj?.code) return activeProj.code;

  // Newly created companies seed default projects with active=false; fall back to the first project
  // so /一键三步出稿 works out of the box without forcing an extra activation step.
  const [firstProj] = await db
    .select({ code: projects.code })
    .from(projects)
    .where(eq(projects.enterpriseId, enterpriseId))
    .orderBy(asc(projects.createdAt))
    .limit(1);
  return firstProj?.code ?? null;
}

async function loadEvidenceAndWorkspaceContext(
  deps: ChatOrchestratorDeps,
  input: {
    enterpriseId: string;
    roleKey: AiRoleKey;
    userId: string;
    userRole: MembershipRole;
    isGroupRoom: boolean;
    evidenceIds?: string[];
    workspaceItemIds?: string[];
  },
) {
  let evidenceCodes: string[] = [];
  let evidenceText: string | undefined;

  if (input.evidenceIds && input.evidenceIds.length > 0) {
    const evRows = await deps.db
      .select({
        code: evidenceItems.code,
        version: evidenceItems.version,
        title: evidenceItems.title,
        claimText: evidenceItems.claimText,
        status: evidenceItems.status,
      })
      .from(evidenceItems)
      .where(
        and(
          eq(evidenceItems.enterpriseId, input.enterpriseId),
          inArray(evidenceItems.id, input.evidenceIds),
        ),
      );
    const active = evRows.filter((e) => e.status === 'active');
    if (active.length > 0) {
      evidenceCodes = [...new Set(active.map((e) => e.code))];
      evidenceText = active.map((e) => `[${e.code} v${e.version}] ${e.title}: ${e.claimText}`).join('\n');
    }
  }

  const workspaceCtx = await resolveWorkspaceContextForAi(deps.db, {
    enterpriseId: input.enterpriseId,
    roleKey: input.roleKey,
    viewer: { userId: input.userId, role: input.userRole },
    isGroupRoom: input.isGroupRoom,
    explicitItemIds: input.workspaceItemIds,
  });

  return {
    evidenceCodes,
    evidenceText,
    workspaceSnippet: workspaceCtx.promptSnippet,
    workspaceSources: workspaceCtx.sources,
  };
}

function createStreamDeltaPublisher(
  chatEvents: ChatEventBus,
  enterpriseId: string,
  meta: { roomId: string; streamId: string; roleKey: AiRoleKey; roleName: string },
) {
  let pendingKind: 'thinking' | 'text' | null = null;
  let pendingText = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  const inflight: Array<Promise<void>> = [];

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (closed || !pendingKind || !pendingText) return;
    const kind = pendingKind;
    const delta = pendingText;
    pendingKind = null;
    pendingText = '';
    const p = chatEvents
      .publish(enterpriseId, 'message.stream.delta', {
        roomId: meta.roomId,
        streamId: meta.streamId,
        roleKey: meta.roleKey,
        roleName: meta.roleName,
        kind,
        delta,
      })
      .catch(() => undefined);
    inflight.push(p);
  };

  return {
    push(d: { kind: 'thinking' | 'text'; delta: string }) {
      if (closed || !d.delta) return;
      if (pendingKind && pendingKind !== d.kind) {
        flush();
      }
      pendingKind = d.kind;
      pendingText += d.delta;
      if (!timer) {
        timer = setTimeout(flush, 45);
        timer.unref?.();
      }
    },
    async finish() {
      flush();
      closed = true;
      await Promise.allSettled(inflight);
    },
  };
}

async function loadChatAttachmentsForAi(
  storage: StorageService,
  enterpriseId: string,
  roomId: string,
  attachments: readonly ChatMessageAttachment[] | undefined,
): Promise<{ images: GatewayImagePart[]; fileContextText: string }> {
  if (!attachments || attachments.length === 0) {
    return { images: [], fileContextText: '' };
  }
  const images: GatewayImagePart[] = [];
  const textBlocks: string[] = [];
  let usedChars = 0;

  for (const att of attachments) {
    try {
      const metaKey = buildChatAttachmentMetaKey(enterpriseId, roomId, att.fileId);
      const { buffer: metaBuf } = await storage.getObjectBuffer(metaKey);
      const meta = JSON.parse(metaBuf.toString('utf8')) as {
        enterpriseId: string;
        roomId: string;
        objectKey: string;
        filename: string;
        mimeType: string;
        sizeBytes: number;
        kind: string;
      };
      if (meta.enterpriseId !== enterpriseId || meta.roomId !== roomId) continue;
      assertChatAttachmentKeyInRoom(meta.objectKey, enterpriseId, roomId);

      if (meta.kind === 'image' && images.length < MAX_CHAT_AI_IMAGES && meta.sizeBytes <= MAX_CHAT_AI_IMAGE_BYTES) {
        const { buffer } = await storage.getObjectBuffer(meta.objectKey);
        images.push({
          mimeType: meta.mimeType,
          dataBase64: buffer.toString('base64'),
          name: meta.filename,
        });
        textBlocks.push(`[图片附件: ${meta.filename} · ${meta.mimeType} · ${Math.round(meta.sizeBytes / 1024)}KB]`);
      } else if (isTextExtractableMime(meta.mimeType) && usedChars < MAX_CHAT_AI_TEXT_CHARS) {
        const { buffer } = await storage.getObjectBuffer(meta.objectKey);
        const remaining = MAX_CHAT_AI_TEXT_CHARS - usedChars;
        const snippet = buffer.toString('utf8').slice(0, remaining);
        usedChars += snippet.length;
        textBlocks.push(`[文件附件: ${meta.filename}]\n${snippet}`);
      } else {
        textBlocks.push(
          `[附件: ${meta.filename} · ${meta.mimeType} · ${Math.max(1, Math.round(meta.sizeBytes / 1024))}KB]`,
        );
      }
    } catch {
      // Skip unreadable attachment gracefully without failing the whole reply.
    }
  }

  return {
    images,
    fileContextText: textBlocks.join('\n\n'),
  };
}

const GROUP_CONTEXT_MAX_MESSAGES = 20;
const GROUP_CONTEXT_MAX_SINGLE_CHARS = 1000;
const GROUP_CONTEXT_RECENT_KEEP_FULL = 4;
const GROUP_CONTEXT_RECENT_SINGLE_CHARS = 4500;
const GROUP_CONTEXT_MAX_TOTAL_CHARS = 16000;
const GROUP_CONTEXT_KEEP_LATEST = 6;

export function boundGroupMessagesForContext(
  messages: ReadonlyArray<{ sender: string; content: string }>,
): string[] {
  const sliced = messages.slice(-GROUP_CONTEXT_MAX_MESSAGES);
  const fullStartIdx = Math.max(0, sliced.length - GROUP_CONTEXT_RECENT_KEEP_FULL);
  const capped = sliced.map((m, idx) => {
    const singleLimit = idx >= fullStartIdx ? GROUP_CONTEXT_RECENT_SINGLE_CHARS : GROUP_CONTEXT_MAX_SINGLE_CHARS;
    const clipped =
      m.content.length > singleLimit ? `${m.content.slice(0, singleLimit)}…` : m.content;
    return `${m.sender}: ${clipped}`;
  });

  // Always preserve at least the latest 6 messages, trimming oldest first if over total char budget.
  let total = capped.reduce((sum, l) => sum + l.length, 0);
  while (capped.length > GROUP_CONTEXT_KEEP_LATEST && total > GROUP_CONTEXT_MAX_TOTAL_CHARS) {
    const dropped = capped.shift() ?? '';
    total -= dropped.length;
  }
  return capped;
}

interface BoundedGroupContext {
  compactSummary: string | null;
  recentLines: string[];
  coveredMessages: Array<{ sender: string; content: string }>;
  latestCampaignId: string | null;
  latestVideoProjectId: string | null;
}

/**
 * Loads group chat history strictly after the latest `/new` topic divider, applies the latest
 * `/compact` summary if present, preserves full length for the newest few turns (e.g. scripts),
 * and surfaces the latest linked campaign/video anchors within the topic.
 */
async function loadBoundedGroupContext(
  db: AppDatabase,
  enterpriseId: string,
  roomId: string,
  excludeMessageId?: string,
): Promise<BoundedGroupContext> {
  const recentRows = await db
    .select({
      id: chatMessages.id,
      senderType: chatMessages.senderType,
      senderUserId: chatMessages.senderUserId,
      senderRoleKey: chatMessages.senderRoleKey,
      content: chatMessages.content,
      cardType: chatMessages.cardType,
      cardPayloadJson: chatMessages.cardPayloadJson,
      linkedCampaignId: chatMessages.linkedCampaignId,
      createdAt: chatMessages.createdAt,
    })
    .from(chatMessages)
    .where(and(eq(chatMessages.enterpriseId, enterpriseId), eq(chatMessages.roomId, roomId)))
    .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
    .limit(120);

  // Stop at the newest `/new` topic divider; capture the newest `/compact` summary within this topic.
  const withinTopic: typeof recentRows = [];
  let compactSummary: string | null = null;
  let latestCampaignId: string | null = null;
  let latestVideoProjectId: string | null = null;
  for (const row of recentRows) {
    if (excludeMessageId && row.id === excludeMessageId) continue;
    if (row.cardType === 'topic_divider') break;
    const payload = (row.cardPayloadJson ?? {}) as Record<string, unknown>;
    if (!latestCampaignId) {
      const candidateCamp =
        row.linkedCampaignId || (typeof payload.campaignId === 'string' ? payload.campaignId : null);
      if (candidateCamp) latestCampaignId = candidateCamp;
    }
    if (!latestVideoProjectId && typeof payload.videoProjectId === 'string' && payload.videoProjectId) {
      latestVideoProjectId = payload.videoProjectId;
    }
    if (row.cardType === 'context_compact') {
      const s = payload.summary;
      if (!compactSummary && typeof s === 'string' && s.trim()) {
        compactSummary = s.trim();
      }
      break;
    }
    withinTopic.push(row);
  }
  withinTopic.reverse();

  const userIds = [
    ...new Set(withinTopic.map((r) => r.senderUserId).filter((id): id is string => Boolean(id))),
  ];
  const userNameMap = new Map<string, string>();
  if (userIds.length > 0) {
    const uRows = await db
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(inArray(users.id, userIds));
    for (const u of uRows) userNameMap.set(u.id, u.displayName);
  }

  const coveredMessages = withinTopic
    .filter((r) => r.senderType !== 'system' && r.content.trim())
    .map((r) => ({
      sender:
        r.senderType === 'ai_role' && r.senderRoleKey
          ? AI_ROLE_SPEC_MAP[r.senderRoleKey as AiRoleKey]?.name ?? r.senderRoleKey
          : r.senderUserId
            ? userNameMap.get(r.senderUserId) ?? '成员'
            : '系统',
      content: r.content.replace(/\s+/g, ' ').trim(),
    }));

  const capped = boundGroupMessagesForContext(coveredMessages);

  return { compactSummary, recentLines: capped, coveredMessages, latestCampaignId, latestVideoProjectId };
}

function buildFallbackCompactSummary(
  messages: ReadonlyArray<{ sender: string; content: string }>,
): string {
  const speakers = [...new Set(messages.map((m) => m.sender))].slice(0, 6);
  const head = `共压缩 ${messages.length} 条讨论（参与：${speakers.join('、') || '无'}）。要点摘录：`;
  const samples = messages.slice(-6).map((m) => `- ${m.sender}：${m.content.slice(0, 120)}`);
  return [head, ...samples].join('\n');
}

async function runSingleRoleReply(
  deps: ChatOrchestratorDeps,
  input: {
    enterpriseId: string;
    roomId: string;
    roomKind: string;
    roleKey: AiRoleKey;
    userId: string;
    userRole: MembershipRole;
    promptText: string;
    replyToMessageId: string;
    linkedCampaignId?: string | null;
    evidenceIds?: string[];
    workspaceItemIds?: string[];
    attachments?: ChatMessageAttachment[];
  },
): Promise<HydratedChatMessage> {
  const isGroupRoom = input.roomKind !== 'dm_ai';
  const [profile, skills, knowledgeDocs, memories, extraCtx, attachmentCtx, groupCtx, recentEpisodes] = await Promise.all([
    getProductProfile(deps.db, input.enterpriseId),
    resolveEffectiveSkillsForRole(deps.db, input.enterpriseId, input.roleKey, null),
    resolveRuntimeKnowledgeForRole(deps.db, input.enterpriseId, input.roleKey, input.promptText),
    resolveRuntimeMemoriesForRole(deps.db, input.enterpriseId, input.roleKey),
    loadEvidenceAndWorkspaceContext(deps, {
      enterpriseId: input.enterpriseId,
      roleKey: input.roleKey,
      userId: input.userId,
      userRole: input.userRole,
      isGroupRoom,
      evidenceIds: input.evidenceIds,
      workspaceItemIds: input.workspaceItemIds,
    }),
    loadChatAttachmentsForAi(deps.storage, input.enterpriseId, input.roomId, input.attachments),
    isGroupRoom
      ? loadBoundedGroupContext(deps.db, input.enterpriseId, input.roomId, input.replyToMessageId ?? undefined)
      : Promise.resolve(null),
    isGroupRoom
      ? listRecentEpisodesForContext(deps.db, {
          enterpriseId: input.enterpriseId,
          roleKey: input.roleKey,
          isGroupSession: true,
          limit: 3,
        })
      : Promise.resolve([]),
  ]);
  const selectedSkills = selectOnDemandRoleSkills(skills, {
    roleKey: input.roleKey,
    query: input.promptText,
    maxFullSkills: 3,
  });
  const effectiveCampaignId = input.linkedCampaignId ?? groupCtx?.latestCampaignId ?? null;
  let campaignAuthorityLine = '';
  if (effectiveCampaignId) {
    const [campRow] = await deps.db
      .select({
        id: campaigns.id,
        title: campaigns.title,
        status: campaigns.status,
        revisionNo: campaigns.revisionNo,
        contentFormat: campaigns.contentFormat,
        channel: campaigns.channel,
      })
      .from(campaigns)
      .where(and(eq(campaigns.id, effectiveCampaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .limit(1);
    if (campRow) {
      const vpPart = groupCtx?.latestVideoProjectId
        ? `｜关联视频项目：${groupCtx.latestVideoProjectId}`
        : '';
      campaignAuthorityLine = `当前话题最新关联活动（数据库权威状态，请以此为准切勿臆测）：campaignId=${campRow.id}｜标题：${campRow.title}｜渠道：${campRow.channel}（${campRow.contentFormat}）｜状态：${campRow.status}（第 ${campRow.revisionNo} 版）${vpPart}`;
    }
  }
  const skillAssets = await loadRuntimeSkillAssets({
    db: deps.db,
    storage: deps.storage,
    enterpriseId: input.enterpriseId,
    activeSkills: selectedSkills.fullSkills,
  });

  const productContext = formatProductProfileForPrompt(profile);
  const hardGuardrails = buildHardGuardrailsText(profile);
  const episodeSnippet =
    recentEpisodes.length > 0
      ? recentEpisodes
          .map((e) => `- ${e.topic}: ${e.summary.replace(/\s+/g, ' ')}`)
          .join('\n')
      : '';
  const historyParts = [
    campaignAuthorityLine,
    episodeSnippet ? `近期情景摘要：\n${episodeSnippet}` : '',
    groupCtx?.compactSummary ? `群聊阶段纪要（已压缩上下文）：\n${groupCtx.compactSummary}` : '',
    groupCtx && groupCtx.recentLines.length > 0
      ? `近期群聊记录（当前话题内）：\n${groupCtx.recentLines.join('\n')}`
      : '',
  ].filter(Boolean);
  const allocated = allocateRoleContextSections({
    coreProfileText: productContext,
    fullSkills: selectedSkills.fullSkills,
    indexOnlySkills: selectedSkills.indexOnlySkills,
    skillAssetsChars: skillAssets.reduce((sum, a) => sum + a.content.length + a.relativePath.length + 32, 0),
    hardGuardrailsChars: hardGuardrails?.length ?? 0,
    evidenceText: extraCtx.evidenceText,
    workspaceSnippet: extraCtx.workspaceSnippet,
    knowledgeDocs,
    memories,
    historyEpisodesText: historyParts.join('\n\n'),
    query: input.promptText,
  });
  const taskPromptParts = [
    `请以简洁、专业、可直接落地的中文协作风格回复同事消息：`,
    allocated.historyEpisodesText,
    `同事消息：\n${input.promptText}`,
    allocated.workspaceSnippet ? `引用资料：\n${allocated.workspaceSnippet}` : '',
    attachmentCtx.fileContextText ? `对话附件内容：\n${attachmentCtx.fileContextText}` : '',
    `公司产品档案摘要：\n${allocated.coreProfileText}`,
  ].filter(Boolean);

  const requestId = `chat:${input.roomId.slice(0, 8)}:${input.roleKey}:${randomUUID().slice(0, 8)}`;
  const streamId = randomUUID();
  const roleName = AI_ROLE_SPEC_MAP[input.roleKey].name;
  const routingPurpose: 'chat' | 'reasoning' | 'vision' =
    attachmentCtx.images.length > 0
      ? 'vision'
      : input.roleKey === 'role_a07' || input.roleKey === 'role_a03'
        ? 'reasoning'
        : 'chat';

  await deps.chatEvents.publish(input.enterpriseId, 'message.stream.start', {
    roomId: input.roomId,
    streamId,
    roleKey: input.roleKey,
    roleName,
    replyToMessageId: input.replyToMessageId,
  });
  const deltaPublisher = createStreamDeltaPublisher(deps.chatEvents, input.enterpriseId, {
    roomId: input.roomId,
    streamId,
    roleKey: input.roleKey,
    roleName,
  });

  let savedMessageId: string | null = null;
  try {
    const turn = await runRoleAgentTurn({
      stepKey: `chat:${input.roleKey}`,
      roleKey: input.roleKey,
      skills: selectedSkills.fullSkills,
      skillAssets,
      knowledgeDocs: allocated.knowledgeDocs,
      memories: allocated.memories,
      evidenceCodes: extraCtx.evidenceCodes,
      evidenceText: allocated.evidenceText,
      hardGuardrailsText: hardGuardrails,
      extraContextText: allocated.skillIndexText || undefined,
      fileContextText: attachmentCtx.fileContextText || undefined,
      maxSystemChars: allocated.maxSystemChars,
      images: attachmentCtx.images.length > 0 ? attachmentCtx.images : undefined,
      taskPrompt: taskPromptParts.join('\n\n'),
      maxTokens: 8192,
      gatewayInfer: (req) => deps.gateway.infer(req),
      gatewayInferStream: (req, onDelta) => deps.gateway.inferStream(req, onDelta),
      onStreamDelta: (delta) => deltaPublisher.push(delta),
      enterpriseId: input.enterpriseId,
      userId: input.userId,
      routingPurpose,
      requestKind: routingPurpose,
      campaignId: effectiveCampaignId ?? undefined,
      requestId,
      purpose: `chat.${input.roleKey}`,
    });

    await deltaPublisher.finish();

    const metaPayload = buildExecutionMetaPayload(turn);
    const reply = await postAiRoleMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.roomId,
      roleKey: input.roleKey,
      content: resolveAiReplyText({
        text: turn.text,
        reasoningText: turn.reasoningText,
        finishReason: turn.receipt.finishReason,
        roleName,
      }),
      cardPayload: {
        ...metaPayload,
        ...(extraCtx.workspaceSources.length > 0
          ? { referencedWorkspaceItems: extraCtx.workspaceSources }
          : {}),
      },
      linkedCampaignId: input.linkedCampaignId ?? null,
      replyToMessageId: input.replyToMessageId,
    });
    savedMessageId = reply.id;
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', { roomId: input.roomId, message: reply });
    await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', { roomId: input.roomId });
    return reply;
  } finally {
    await deltaPublisher.finish();
    await deps.chatEvents.publish(input.enterpriseId, 'message.stream.end', {
      roomId: input.roomId,
      streamId,
      roleKey: input.roleKey,
      messageId: savedMessageId,
    });
  }
}

export async function executeAiAssignedTask(
  deps: ChatOrchestratorDeps,
  input: {
    enterpriseId: string;
    task: HydratedMemberTask;
    assignerUserId: string;
  },
): Promise<{ task: HydratedMemberTask; replyMessage: HydratedChatMessage | null }> {
  const roleKey = input.task.assigneeRoleKey;
  if (!roleKey) {
    return { task: input.task, replyMessage: null };
  }

  const started = await updateMemberTask(deps.db, {
    enterpriseId: input.enterpriseId,
    taskId: input.task.id,
    actorUserId: input.assignerUserId,
    actorRole: 'member',
    isSystemAiUpdate: true,
    status: 'in_progress',
  });
  await deps.chatEvents.publish(input.enterpriseId, 'task.updated', { task: started.task });
  if (started.updatedMessage) {
    await deps.chatEvents.publish(input.enterpriseId, 'card.updated', {
      roomId: started.updatedMessage.roomId,
      message: started.updatedMessage,
    });
  }

  if (input.task.sourceRoomId) {
    await deps.chatEvents.publish(input.enterpriseId, 'ai.thinking', {
      roomId: input.task.sourceRoomId,
      roleKey,
      roleName: AI_ROLE_SPEC_MAP[roleKey].name,
      active: true,
    });
  }

  try {
    const [assignerMembership] = await deps.db
      .select({ role: enterpriseMemberships.role })
      .from(enterpriseMemberships)
      .where(
        and(
          eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
          eq(enterpriseMemberships.userId, input.assignerUserId),
        ),
      );
    const assignerRole = (assignerMembership?.role as MembershipRole | undefined) ?? 'member';
    const isGroupRoom = Boolean(input.task.sourceRoomId);

    const [profile, skills, knowledgeDocs, memories, workspaceCtx] = await Promise.all([
      getProductProfile(deps.db, input.enterpriseId),
      resolveEffectiveSkillsForRole(deps.db, input.enterpriseId, roleKey, null),
      resolveRuntimeKnowledgeForRole(
        deps.db,
        input.enterpriseId,
        roleKey,
        `${input.task.title} ${input.task.description}`,
      ),
      resolveRuntimeMemoriesForRole(deps.db, input.enterpriseId, roleKey),
      resolveWorkspaceContextForAi(deps.db, {
        enterpriseId: input.enterpriseId,
        roleKey,
        viewer: { userId: input.assignerUserId, role: assignerRole },
        isGroupRoom,
      }),
    ]);
    const taskQuery = `${input.task.title} ${input.task.description}`;
    const selectedTaskSkills = selectOnDemandRoleSkills(skills, {
      roleKey,
      query: taskQuery,
    });
    const skillAssets = await loadRuntimeSkillAssets({
      db: deps.db,
      storage: deps.storage,
      enterpriseId: input.enterpriseId,
      activeSkills: selectedTaskSkills.fullSkills,
    });
    const allocatedTask = allocateRoleContextSections({
      coreProfileText: formatProductProfileForPrompt(profile),
      fullSkills: selectedTaskSkills.fullSkills,
      indexOnlySkills: selectedTaskSkills.indexOnlySkills,
      skillAssetsChars: skillAssets.reduce((sum, a) => sum + a.content.length + a.relativePath.length + 32, 0),
      hardGuardrailsChars: buildHardGuardrailsText(profile)?.length ?? 0,
      workspaceSnippet: workspaceCtx.promptSnippet,
      knowledgeDocs,
      memories,
      historyEpisodesText: `任务标题：${input.task.title}\n任务说明：${input.task.description || '无补充说明'}`,
      query: taskQuery,
    });

    const requestId = `chat-task:${input.task.id.slice(0, 8)}:${randomUUID().slice(0, 8)}`;
    const taskPromptParts = [
      `请完成以下指派任务并输出清晰的结论摘要：\n${allocatedTask.historyEpisodesText}`,
      allocatedTask.workspaceSnippet ? `参考资料：\n${allocatedTask.workspaceSnippet}` : '',
      `产品背景：\n${allocatedTask.coreProfileText}`,
    ].filter(Boolean);
    const turn = await runRoleAgentTurn({
      stepKey: `task:${roleKey}`,
      roleKey,
      skills: selectedTaskSkills.fullSkills,
      skillAssets,
      knowledgeDocs: allocatedTask.knowledgeDocs,
      memories: allocatedTask.memories,
      evidenceCodes: [],
      hardGuardrailsText: buildHardGuardrailsText(profile),
      extraContextText: allocatedTask.skillIndexText || undefined,
      maxSystemChars: allocatedTask.maxSystemChars,
      taskPrompt: taskPromptParts.join('\n\n'),
      maxTokens: 8192,
      gatewayInfer: (req) => deps.gateway.infer(req),
      enterpriseId: input.enterpriseId,
      userId: input.assignerUserId,
      routingPurpose: 'chat',
      requestKind: 'chat',
      campaignId: input.task.linkedCampaignId ?? undefined,
      requestId,
      purpose: `chat.task.${roleKey}`,
    });

    const summary = resolveAiReplyText({
      text: turn.text,
      reasoningText: turn.reasoningText,
      finishReason: turn.receipt.finishReason,
      roleName: AI_ROLE_SPEC_MAP[roleKey].name,
    }).slice(0, 3500);
    const finished = await updateMemberTask(deps.db, {
      enterpriseId: input.enterpriseId,
      taskId: input.task.id,
      actorUserId: input.assignerUserId,
      actorRole: 'member',
      isSystemAiUpdate: true,
      status: 'done',
      resultSummary: summary,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'task.updated', { task: finished.task });
    if (finished.updatedMessage) {
      await deps.chatEvents.publish(input.enterpriseId, 'card.updated', {
        roomId: finished.updatedMessage.roomId,
        message: finished.updatedMessage,
      });
    }

    let replyMessage: HydratedChatMessage | null = null;
    if (input.task.sourceRoomId) {
      const taskMeta = buildExecutionMetaPayload(turn);
      replyMessage = await postAiRoleMessage(deps.db, {
        enterpriseId: input.enterpriseId,
        roomId: input.task.sourceRoomId,
        roleKey,
        content: `已完成指派任务「${input.task.title}」：\n\n${summary}`,
        cardPayload: {
          ...taskMeta,
          ...(workspaceCtx.sources.length > 0
            ? { referencedWorkspaceItems: workspaceCtx.sources }
            : {}),
        },
        linkedCampaignId: input.task.linkedCampaignId ?? null,
        replyToMessageId: input.task.sourceMessageId ?? null,
      });
      await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
        roomId: input.task.sourceRoomId,
        message: replyMessage,
      });
      await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', {
        roomId: input.task.sourceRoomId,
      });
    }

    return { task: finished.task, replyMessage };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'AI 任务执行失败';
    const reverted = await updateMemberTask(deps.db, {
      enterpriseId: input.enterpriseId,
      taskId: input.task.id,
      actorUserId: input.assignerUserId,
      actorRole: 'member',
      isSystemAiUpdate: true,
      status: 'todo',
      resultSummary: `执行失败：${errMsg}`,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'task.updated', { task: reverted.task });
    if (reverted.updatedMessage) {
      await deps.chatEvents.publish(input.enterpriseId, 'card.updated', {
        roomId: reverted.updatedMessage.roomId,
        message: reverted.updatedMessage,
      });
    }
    return { task: reverted.task, replyMessage: null };
  } finally {
    if (input.task.sourceRoomId) {
      await deps.chatEvents.publish(input.enterpriseId, 'ai.thinking', {
        roomId: input.task.sourceRoomId,
        roleKey,
        roleName: AI_ROLE_SPEC_MAP[roleKey].name,
        active: false,
      });
    }
  }
}

export function resolveTriggeredAiRoles(
  room: ChatRoomContext,
  parsed: ParsedChatInput,
): { shouldTrigger: boolean; targetRoles: AiRoleKey[] } {
  if (room.kind === 'dm_human') {
    return { shouldTrigger: false, targetRoles: [] };
  }
  if (parsed.slashCommand) {
    return { shouldTrigger: true, targetRoles: [parsed.slashCommand.defaultRoleKey] };
  }
  if (room.kind === 'dm_ai' && room.dmAiRoleKey) {
    const role = room.dmAiRoleKey as AiRoleKey;
    return { shouldTrigger: true, targetRoles: parsed.aiRoleKeys.length > 0 ? parsed.aiRoleKeys : [role] };
  }
  // Strict anti-interrupt rule for group channels & campaign rooms: ONLY explicit @AI mentions trigger AI.
  if (parsed.aiRoleKeys.length > 0) {
    return { shouldTrigger: true, targetRoles: parsed.aiRoleKeys };
  }
  return { shouldTrigger: false, targetRoles: [] };
}

export async function orchestrateAfterHumanMessage(
  deps: ChatOrchestratorDeps,
  input: {
    enterpriseId: string;
    room: ChatRoomContext;
    user: { id: string; displayName: string };
    userRole: MembershipRole;
    permissions: EnterprisePermission[];
    message: HydratedChatMessage;
    parsed: ParsedChatInput;
    evidenceIds?: string[];
    workspaceItemIds?: string[];
    attachments?: ChatMessageAttachment[];
  },
): Promise<HydratedChatMessage[]> {
  const trigger = resolveTriggeredAiRoles(input.room, input.parsed);
  if (!trigger.shouldTrigger) return [];

  const outputs: HydratedChatMessage[] = [];
  const cmd = input.parsed.slashCommand;

  if (cmd) {
    const roleKey = cmd.defaultRoleKey;
    await deps.chatEvents.publish(input.enterpriseId, 'ai.thinking', {
      roomId: input.room.id,
      roleKey,
      roleName: AI_ROLE_SPEC_MAP[roleKey].name,
      active: true,
    });
    try {
      const msg = await executeSlashCommand(deps, {
        ...input,
        commandKey: cmd.key,
        args: input.parsed.commandArgs,
        roleKey,
      });
      if (msg) outputs.push(msg);
    } catch (err) {
      const errText = err instanceof Error ? err.message : '指令执行失败';
      const fallback = await postAiRoleMessage(deps.db, {
        enterpriseId: input.enterpriseId,
        roomId: input.room.id,
        roleKey,
        content: `执行 ${cmd.command} 时遇到问题：${errText}`,
        replyToMessageId: input.message.id,
      });
      await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
        roomId: input.room.id,
        message: fallback,
      });
      outputs.push(fallback);
    } finally {
      await deps.chatEvents.publish(input.enterpriseId, 'ai.thinking', {
        roomId: input.room.id,
        roleKey,
        roleName: AI_ROLE_SPEC_MAP[roleKey].name,
        active: false,
      });
    }
    return outputs;
  }

  for (const roleKey of trigger.targetRoles) {
    await deps.chatEvents.publish(input.enterpriseId, 'ai.thinking', {
      roomId: input.room.id,
      roleKey,
      roleName: AI_ROLE_SPEC_MAP[roleKey].name,
      active: true,
    });
    try {
      const reply = await runSingleRoleReply(deps, {
        enterpriseId: input.enterpriseId,
        roomId: input.room.id,
        roomKind: input.room.kind,
        roleKey,
        userId: input.user.id,
        userRole: input.userRole,
        promptText: input.message.content,
        replyToMessageId: input.message.id,
        linkedCampaignId: input.message.linkedCampaignId ?? input.room.campaignId,
        evidenceIds: input.evidenceIds,
        workspaceItemIds: input.workspaceItemIds,
        attachments: input.attachments,
      });
      outputs.push(reply);
    } catch (err) {
      const errText = err instanceof Error ? err.message : '调用模型失败';
      const errReply = await postAiRoleMessage(deps.db, {
        enterpriseId: input.enterpriseId,
        roomId: input.room.id,
        roleKey,
        content: `暂时无法回复（${errText}）。请检查「公司模型配置」中是否已启用可用模型。`,
        replyToMessageId: input.message.id,
      });
      await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
        roomId: input.room.id,
        message: errReply,
      });
      outputs.push(errReply);
    } finally {
      await deps.chatEvents.publish(input.enterpriseId, 'ai.thinking', {
        roomId: input.room.id,
        roleKey,
        roleName: AI_ROLE_SPEC_MAP[roleKey].name,
        active: false,
      });
    }
  }

  return outputs;
}

async function executeSlashCommand(
  deps: ChatOrchestratorDeps,
  input: {
    enterpriseId: string;
    room: ChatRoomContext;
    user: { id: string; displayName: string };
    userRole: MembershipRole;
    permissions: EnterprisePermission[];
    message: HydratedChatMessage;
    parsed: ParsedChatInput;
    commandKey: string;
    args: string;
    roleKey: AiRoleKey;
  },
): Promise<HydratedChatMessage | null> {
  const hasPerm = (p: EnterprisePermission) =>
    input.userRole === 'owner' || input.permissions.includes(p);

  if (input.commandKey === 'new') {
    const topicLabel = input.args.trim().slice(0, 80);
    const divider = await postSystemRoomMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      content: topicLabel
        ? `新话题：${topicLabel}（以下 AI 协作不再携带更早的群聊上下文）`
        : '已开启新话题，以下 AI 协作不再携带更早的群聊上下文',
      cardType: 'topic_divider',
      cardPayload: {
        topicLabel: topicLabel || '新话题',
        startedByName: input.user.displayName,
        startedAt: new Date().toISOString(),
      },
      replyToMessageId: input.message.id,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
      roomId: input.room.id,
      message: divider,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', { roomId: input.room.id });
    return divider;
  }

  if (input.commandKey === 'compact') {
    const ctx = await loadBoundedGroupContext(
      deps.db,
      input.enterpriseId,
      input.room.id,
      input.message.id,
    );
    if (ctx.coveredMessages.length === 0 && !ctx.compactSummary) {
      const notice = await postSystemRoomMessage(deps.db, {
        enterpriseId: input.enterpriseId,
        roomId: input.room.id,
        content: '当前话题暂无可压缩的讨论记录',
        replyToMessageId: input.message.id,
      });
      await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
        roomId: input.room.id,
        message: notice,
      });
      return notice;
    }

    let summary = '';
    const transcriptLines = ctx.coveredMessages
      .slice(-40)
      .map((m) => `${m.sender}: ${m.content.slice(0, 320)}`)
      .join('\n');
    try {
      const res = await deps.gateway.infer({
        enterpriseId: input.enterpriseId,
        userId: input.user.id,
        requestId: `chat-compact:${input.room.id.slice(0, 8)}:${randomUUID().slice(0, 8)}`,
        purpose: 'chat.compact',
        routingPurpose: 'chat',
        systemPrompt:
          '你是团队协作纪要助手。请将群聊记录压缩为简洁、可延续协作的中文阶段纪要，保留已拍板结论、关键数据/约束、待办事项与未决问题，不超过 600 字，禁止编造未出现的信息。',
        prompt: [
          ctx.compactSummary ? `上一版纪要：\n${ctx.compactSummary}` : '',
          `待压缩群聊记录：\n${transcriptLines}`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        maxTokens: 1024,
      });
      summary = (res.request.responseText ?? '').trim();
    } catch {
      summary = '';
    }
    if (!summary) {
      summary = buildFallbackCompactSummary(ctx.coveredMessages);
    }

    const compactMsg = await postSystemRoomMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      content: '已压缩以上群聊上下文，后续 @AI 将基于阶段纪要继续协作',
      cardType: 'context_compact',
      cardPayload: {
        summary,
        coveredCount: ctx.coveredMessages.length,
        compactedByName: input.user.displayName,
        compactedAt: new Date().toISOString(),
      },
      replyToMessageId: input.message.id,
    });
    // Persist group compaction as a searchable cross-topic episode (strictly group-scoped).
    await saveMemoryEpisode(deps.db, {
      enterpriseId: input.enterpriseId,
      scope: 'group',
      userId: input.user.id,
      roomId: input.room.id,
      roleKey: null,
      topic: input.room.title ?? '群聊阶段纪要',
      summary,
      coveredCount: ctx.coveredMessages.length,
    }).catch(() => undefined);
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
      roomId: input.room.id,
      message: compactMsg,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', { roomId: input.room.id });
    return compactMsg;
  }

  if (input.commandKey === 'remember') {
    const lesson = input.args.trim();
    if (lesson.length < 4) {
      throw new Error('请输入要记住的内容（至少 4 个字），例如：/remember 小红书标题禁止出现极限词');
    }
    const memory = await createExperienceMemory(deps.db, {
      enterpriseId: input.enterpriseId,
      userId: input.user.id,
      category: 'marketing',
      roleKey: null,
      title: lesson.slice(0, 60),
      lessonText: lesson.slice(0, 3000),
      sourceRef: `chat:${input.room.id}`,
      applicableScope: input.room.title ?? '协作群聊',
      counterExample: '',
      linkedEvidenceIds: [],
    });
    const confirmMsg = await postSystemRoomMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      content: `已提交经验候选「${memory.title}」，经人工审核激活后将在后续协作中生效`,
      replyToMessageId: input.message.id,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
      roomId: input.room.id,
      message: confirmMsg,
    });
    return confirmMsg;
  }

  if (input.commandKey === 'ideas') {
    if (!hasPerm('campaign:create')) {
      throw new Error('当前账号缺少「写稿与配图」权限，无法发起 AI 策划选题');
    }
    const res = await generateMarketingIdeas({
      db: deps.db,
      gateway: deps.gateway,
      storage: deps.storage,
      enterpriseId: input.enterpriseId,
      userId: input.user.id,
      count: 4,
      focusGoal: input.args || undefined,
    });
    const reply = await postAiRoleMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      roleKey: 'role_a07',
      content: `已为你策划 ${res.ideas.length} 个推广选题方向，点击任意卡片可一键生成三步出稿：`,
      cardType: 'ideas',
      cardPayload: { ideas: res.ideas, focusGoal: input.args || '' },
      replyToMessageId: input.message.id,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', { roomId: input.room.id, message: reply });
    await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', { roomId: input.room.id });
    return reply;
  }

  if (input.commandKey === 'draft') {
    if (!hasPerm('campaign:create')) {
      throw new Error('当前账号缺少「写稿与配图」权限，无法发起三步出稿');
    }
    const projectCode = await resolveDefaultProjectCode(deps.db, input.enterpriseId);
    if (!projectCode) {
      throw new Error('当前公司尚未创建推广项目，请先在「团队与治理 → 项目与预算」中配置');
    }
    const title = (input.args || '协作作战室快捷推广稿').slice(0, 80);
    const created = await createCampaign(deps.db, {
      enterpriseId: input.enterpriseId,
      userId: input.user.id,
      projectCode,
      slug: `chat-${slugSuffix()}`,
      title,
      channel: 'xiaohongshu',
      adapterMode: 'manual_export',
      contentFormat: 'xiaohongshu',
      targetAudience: '产品潜在核心用户',
      brief: input.args || `围绕「${title}」产出结构化推广内容。`,
      citedEvidenceIds: [],
      budgetUnits: 1,
    });
    const { task } = await enqueueOrGetTask(deps.db, {
      enterpriseId: input.enterpriseId,
      campaignId: created.id,
      projectCode,
      taskType: 'marketing_pipeline',
      dedupKey: `campaign:${created.id}:pipeline:v1`,
      userId: input.user.id,
    });
    await runMarketingTaskPipeline({
      db: deps.db,
      gateway: deps.gateway,
      storage: deps.storage,
      enterpriseId: input.enterpriseId,
      taskId: task.id,
      leaseOwner: `chat-orch:${randomUUID().slice(0, 6)}`,
      userId: input.user.id,
    });

    const [fresh] = await deps.db
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, created.id), eq(campaigns.enterpriseId, input.enterpriseId)));
    const subagents = buildSubagentsFromCampaignTrace(fresh);
    const reply = await postAiRoleMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      roleKey: 'role_a04',
      content: `已完成「${fresh?.title ?? title}」的活动创建与三步协同出稿流程，可直接存入私有空间或发起审校：`,
      cardType: 'campaign_draft',
      cardPayload: {
        campaignId: fresh?.id ?? created.id,
        title: fresh?.title ?? title,
        headline: fresh?.copyHeadline ?? title,
        body: fresh?.copyBody ?? fresh?.brief ?? '',
        status: fresh?.status ?? 'draft',
        channel: fresh?.channel ?? 'xiaohongshu',
        savedToWorkspaceId: null,
        ...(subagents.length > 0 ? { subagents } : {}),
      },
      linkedCampaignId: fresh?.id ?? created.id,
      replyToMessageId: input.message.id,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', { roomId: input.room.id, message: reply });
    await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', { roomId: input.room.id });
    return reply;
  }

  if (input.commandKey === 'image') {
    if (!hasPerm('campaign:create')) {
      throw new Error('当前账号缺少「写稿与配图」权限，无法生成配图');
    }
    const camp = await findLatestOrLinkedCampaign(
      deps.db,
      input.enterpriseId,
      input.message.linkedCampaignId ?? input.room.campaignId,
    );
    if (!camp) {
      throw new Error('请先创建至少一条推广活动后再生成配图');
    }
    const prompt = input.args || `${camp.title}，现代极简风格封面图`;
    const gen = await deps.gateway.generateImage({
      enterpriseId: input.enterpriseId,
      userId: input.user.id,
      projectCode: camp.projectCode,
      campaignId: camp.id,
      requestId: `chat-img:${camp.id.slice(0, 8)}:${randomUUID().slice(0, 8)}`,
      purpose: 'chat.image',
      prompt,
      aspectRatio: '3:4',
    });
    const buffer = Buffer.from(gen.imageBase64, 'base64');
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const ext = gen.mimeType === 'image/jpeg' ? 'jpg' : gen.mimeType === 'image/webp' ? 'webp' : 'png';
    const objectKey = `enterprises/${input.enterpriseId}/campaigns/${camp.id}/assets/${randomUUID()}.${ext}`;
    await deps.storage.putObject({ key: objectKey, body: buffer, contentType: gen.mimeType, sha256 });
    const asset = await createCampaignAsset(deps.db, {
      enterpriseId: input.enterpriseId,
      campaignId: camp.id,
      providerId: gen.request.providerId,
      model: gen.request.model,
      prompt,
      aspectRatio: '3:4',
      objectKey,
      mimeType: gen.mimeType,
      sizeBytes: buffer.byteLength,
      sha256,
      isCover: true,
      userId: input.user.id,
    });
    const reply = await postAiRoleMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      roleKey: 'role_a04',
      content: `已为活动「${camp.title}」生成配图并设为封面：`,
      cardType: 'image_gallery',
      cardPayload: {
        campaignId: camp.id,
        campaignTitle: camp.title,
        assets: [
          {
            id: asset.id,
            url: asset.url,
            prompt,
            model: gen.request.model,
          },
        ],
      },
      linkedCampaignId: camp.id,
      replyToMessageId: input.message.id,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', { roomId: input.room.id, message: reply });
    return reply;
  }

  if (input.commandKey === 'audio') {
    if (!hasPerm('campaign:create')) {
      throw new Error('当前账号缺少「写稿与配图」权限，无法生成语音');
    }
    const prompt = input.args.trim() || '欢迎使用企业 AI 协作工作台';
    const gen = await deps.gateway.generateAudio({
      enterpriseId: input.enterpriseId,
      userId: input.user.id,
      requestId: `chat-audio:${input.room.id.slice(0, 8)}:${randomUUID().slice(0, 8)}`,
      purpose: 'chat.audio',
      prompt,
    });
    const buffer = Buffer.from(gen.mediaBase64, 'base64');
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const fileId = randomUUID();
    const ext = gen.mimeType === 'audio/mpeg' ? 'mp3' : 'wav';
    const filename = `tts-${fileId.slice(0, 8)}.${ext}`;
    const objectKey = buildChatAttachmentObjectKey(input.enterpriseId, input.room.id, fileId, filename);
    const metaKey = buildChatAttachmentMetaKey(input.enterpriseId, input.room.id, fileId);
    await deps.storage.putObject({ key: objectKey, body: buffer, contentType: gen.mimeType, sha256 });
    await deps.storage.putObject({
      key: metaKey,
      body: Buffer.from(
        JSON.stringify({
          fileId,
          enterpriseId: input.enterpriseId,
          roomId: input.room.id,
          uploaderUserId: input.user.id,
          filename,
          mimeType: gen.mimeType,
          sizeBytes: buffer.byteLength,
          kind: 'audio',
          sha256,
          objectKey,
          createdAt: new Date().toISOString(),
        }),
      ),
      contentType: 'application/json',
      sha256: '',
    });
    const mediaUrl = `/api/enterprises/${input.enterpriseId}/chat/rooms/${input.room.id}/attachments/${fileId}`;
    const reply = await postAiRoleMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      roleKey: 'role_a04',
      content: `已生成语音播报卡片（${gen.request.model}）：`,
      cardType: 'media_asset',
      cardPayload: {
        mediaKind: 'audio',
        fileId,
        filename,
        url: mediaUrl,
        prompt,
        model: gen.request.model,
        mimeType: gen.mimeType,
        sizeBytes: buffer.byteLength,
        durationSeconds: gen.durationSeconds,
        savedToWorkspaceId: null,
      },
      replyToMessageId: input.message.id,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', { roomId: input.room.id, message: reply });
    await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', { roomId: input.room.id });
    return reply;
  }

  if (input.commandKey === 'video_studio') {
    if (!hasPerm('campaign:create')) {
      throw new Error('当前账号缺少「写稿与配图」权限，无法发起推广短视频项目');
    }
    const brief =
      input.args.trim() ||
      '0–3 秒抛出核心办公痛点\n展示产品核心操作界面与效率变化\n总结适用边界并引导立即体验';
    const isLandscape = /横屏|16[:：]9|b站|bilibili|官网/i.test(brief);
    const studioClient = new VideoStudioClient();
    const project = await planAndCreateVideoProject(
      deps.db,
      studioClient,
      {
        enterpriseId: input.enterpriseId,
        userId: input.user.id,
        role: input.userRole,
        permissions: input.permissions,
      },
      {
        script: brief,
        format: isLandscape ? 'landscape' : 'portrait',
        sourceMode: 'library',
        roomId: input.room.id,
        campaignId: input.room.campaignId ?? null,
        visibility: input.room.kind === 'dm_ai' ? 'private' : 'team',
      },
    );
    await deps.chatEvents.publish(input.enterpriseId, 'video.project.updated', {
      projectId: project.id,
      roomId: input.room.id,
      revision: project.revision,
    });
    const shotLines = project.plan.shots
      .map((s) => `- **${s.slot}**（${Math.round((s.frames / (project.plan.fps || 24)) * 10) / 10}s）：${s.text}`)
      .join('\n');
    const reply = await postAiRoleMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      roleKey: 'role_a04',
      content: `已为你创建推广短视频项目「${project.title}」（${project.format === 'landscape' ? '16:9 横屏' : '9:16 竖屏'}，共 ${project.plan.shots.length} 镜）：\n\n${shotLines}\n\n右侧已为你准备好完整视频工作台，可继续替换素材、AI 生图/首帧图生视频、配音（支持本机免费 Tingting）、精剪时间线与动效字幕。`,
      cardType: 'video_project',
      cardPayload: {
        videoProjectId: project.id,
        videoProjectTitle: project.title,
        videoFormat: project.format,
        videoShotCount: project.plan.shots.length,
      },
      replyToMessageId: input.message.id,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
      roomId: input.room.id,
      message: reply,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', { roomId: input.room.id });
    return reply;
  }

  if (input.commandKey === 'video') {
    if (!hasPerm('campaign:create')) {
      throw new Error('当前账号缺少「写稿与配图」权限，无法生成视频');
    }
    const prompt = input.args.trim() || '产品宣传开场动画';
    const gen = await deps.gateway.generateVideo({
      enterpriseId: input.enterpriseId,
      userId: input.user.id,
      requestId: `chat-video:${input.room.id.slice(0, 8)}:${randomUUID().slice(0, 8)}`,
      purpose: 'chat.video',
      prompt,
    });
    const buffer = Buffer.from(gen.mediaBase64, 'base64');
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const fileId = randomUUID();
    const filename = `clip-${fileId.slice(0, 8)}.mp4`;
    const objectKey = buildChatAttachmentObjectKey(input.enterpriseId, input.room.id, fileId, filename);
    const metaKey = buildChatAttachmentMetaKey(input.enterpriseId, input.room.id, fileId);
    await deps.storage.putObject({ key: objectKey, body: buffer, contentType: gen.mimeType, sha256 });
    await deps.storage.putObject({
      key: metaKey,
      body: Buffer.from(
        JSON.stringify({
          fileId,
          enterpriseId: input.enterpriseId,
          roomId: input.room.id,
          uploaderUserId: input.user.id,
          filename,
          mimeType: gen.mimeType,
          sizeBytes: buffer.byteLength,
          kind: 'video',
          sha256,
          objectKey,
          createdAt: new Date().toISOString(),
        }),
      ),
      contentType: 'application/json',
      sha256: '',
    });
    const mediaUrl = `/api/enterprises/${input.enterpriseId}/chat/rooms/${input.room.id}/attachments/${fileId}`;
    const reply = await postAiRoleMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      roleKey: 'role_a04',
      content: `已生成短视频演示卡片（${gen.request.model}）：`,
      cardType: 'media_asset',
      cardPayload: {
        mediaKind: 'video',
        fileId,
        filename,
        url: mediaUrl,
        prompt,
        model: gen.request.model,
        mimeType: gen.mimeType,
        sizeBytes: buffer.byteLength,
        durationSeconds: gen.durationSeconds,
        savedToWorkspaceId: null,
      },
      replyToMessageId: input.message.id,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', { roomId: input.room.id, message: reply });
    await deps.chatEvents.publish(input.enterpriseId, 'unread.updated', { roomId: input.room.id });
    return reply;
  }

  if (input.commandKey === 'review') {
    const camp = await findLatestOrLinkedCampaign(
      deps.db,
      input.enterpriseId,
      input.message.linkedCampaignId ?? input.room.campaignId,
    );
    if (!camp) {
      throw new Error('当前暂无可发起审校的推广活动');
    }
    let reviewerName: string | null = null;
    if (camp.reviewerUserId) {
      const [rev] = await deps.db
        .select({ displayName: users.displayName })
        .from(users)
        .where(eq(users.id, camp.reviewerUserId));
      reviewerName = rev?.displayName ?? null;
    }
    const reply = await postAiRoleMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      roleKey: 'role_a04',
      content: `已将「${camp.title}」提交方案 A 审校卡，请${reviewerName ? `指定审校人 @${reviewerName}` : '负责人'}审核把关：`,
      cardType: 'review_request',
      cardPayload: {
        campaignId: camp.id,
        title: camp.title,
        headline: camp.copyHeadline ?? camp.title,
        bodyPreview: (camp.copyBody ?? camp.brief).slice(0, 320),
        status: camp.status,
        reviewerUserId: camp.reviewerUserId,
        reviewerName,
        verdict: null,
        rationale: null,
      },
      linkedCampaignId: camp.id,
      replyToMessageId: input.message.id,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', { roomId: input.room.id, message: reply });
    await deps.chatEvents.publish(input.enterpriseId, 'task.updated', { reason: 'review_requested' });
    return reply;
  }

  if (input.commandKey === 'analytics') {
    if (!hasPerm('analytics:view') && !hasPerm('channels:view')) {
      throw new Error('当前账号缺少「查看复盘与成本」或「查看渠道采集数据」权限');
    }
    const [marketing, channelDash] = await Promise.all([
      hasPerm('analytics:view') ? getMarketingAnalytics(deps.db, input.enterpriseId) : Promise.resolve(null),
      hasPerm('channels:view') ? getChannelDashboard(deps.db, input.enterpriseId, { days: 30 }) : Promise.resolve(null),
    ]);
    const reply = await postAiRoleMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      roleKey: 'role_a03',
      content: '已为你生成最新渠道与推广复盘快报：',
      cardType: 'channel_snapshot',
      cardPayload: {
        totalCampaigns: marketing?.summary.totalCampaigns ?? 0,
        publishedCampaigns: marketing?.summary.publishedCampaigns ?? 0,
        totalViews: marketing?.summary.totalViews ?? channelDash?.totals.views ?? 0,
        totalInteractions: marketing?.summary.totalInteractions ?? 0,
        totalClicks: marketing?.summary.totalCtaClicks ?? channelDash?.totals.clicks ?? 0,
        totalConversions: marketing?.summary.totalConversions ?? 0,
        channelFollowers: channelDash?.totals.followers ?? 0,
        platforms: (channelDash?.platforms ?? []).map((p) => ({
          platform: p.platform,
          views: p.views,
          followers: p.followers,
          clicks: p.clicks,
        })),
      },
      replyToMessageId: input.message.id,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', { roomId: input.room.id, message: reply });
    return reply;
  }

  if (input.commandKey === 'save') {
    const contentText = input.args || input.message.content;
    const item = await createWorkspaceItem(deps.db, {
      enterpriseId: input.enterpriseId,
      viewer: { userId: input.user.id, role: input.userRole },
      ownerType: 'human',
      itemType: 'note',
      title: contentText.slice(0, 40),
      summary: contentText.slice(0, 120),
      content: contentText,
      tags: ['agent-chat'],
    });
    const reply = await postAiRoleMessage(deps.db, {
      enterpriseId: input.enterpriseId,
      roomId: input.room.id,
      roleKey: 'role_a04',
      content: '已将内容存入你的默认私有成员空间（仅你本人和公司负责人可见）：',
      cardType: 'workspace_item',
      cardPayload: {
        itemId: item.id,
        title: item.title,
        visibility: item.visibility,
        summary: item.summary,
      },
      replyToMessageId: input.message.id,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'message.created', { roomId: input.room.id, message: reply });
    return reply;
  }

  if (input.commandKey === 'task') {
    const targetHuman = input.parsed.humanUserIds[0] ?? null;
    const targetAi = input.parsed.aiRoleKeys[0] ?? null;
    if (!targetHuman && !targetAi) {
      throw new Error('请使用 @同事 或 @AI员工 指定任务执行人，例如：/派发任务 @产品定位参谋 梳理卖点');
    }
    const cleanTitle = input.args.replace(/@[^\s]+/g, '').trim() || input.args;
    const created = await createMemberTask(deps.db, {
      enterpriseId: input.enterpriseId,
      assignerUserId: input.user.id,
      title: cleanTitle.slice(0, 120),
      description: input.message.content,
      priority: 'normal',
      assigneeType: targetHuman ? 'human' : 'ai_role',
      assigneeUserId: targetHuman,
      assigneeRoleKey: targetHuman ? null : targetAi,
      sourceRoomId: input.room.id,
      linkedCampaignId: input.message.linkedCampaignId ?? input.room.campaignId ?? null,
    });
    await deps.chatEvents.publish(input.enterpriseId, 'task.updated', { task: created.task });
    if (created.message) {
      await deps.chatEvents.publish(input.enterpriseId, 'message.created', {
        roomId: input.room.id,
        message: created.message,
      });
    }
    if (created.task.assigneeType === 'ai_role') {
      await executeAiAssignedTask(deps, {
        enterpriseId: input.enterpriseId,
        task: created.task,
        assignerUserId: input.user.id,
      });
    }
    return created.message;
  }

  return null;
}
