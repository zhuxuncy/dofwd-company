import { z } from 'zod';
import { AI_ROLE_KEYS, AI_ROLE_SPECS, type AiRoleKey } from './agent-skills.js';
import { CONTENT_FORMATS, type EnterprisePermission } from './domains.js';

export const CHAT_ROOM_KINDS = ['channel', 'campaign_room', 'dm_ai', 'dm_human'] as const;
export type ChatRoomKind = (typeof CHAT_ROOM_KINDS)[number];

export const CHAT_SENDER_TYPES = ['human', 'ai_role', 'system'] as const;
export type ChatSenderType = (typeof CHAT_SENDER_TYPES)[number];

export const CHAT_CARD_TYPES = [
  'ideas',
  'campaign_draft',
  'image_gallery',
  'review_request',
  'channel_snapshot',
  'workspace_item',
  'task_assignment',
  'media_asset',
  'video_project',
  'topic_divider',
  'context_compact',
  'cohort_weekly_report',
  'positioning_confirm',
  'relay_progress',
  'video_storyboard_confirm',
] as const;
export type ChatCardType = (typeof CHAT_CARD_TYPES)[number];

export const MEMBER_TASK_STATUSES = ['todo', 'in_progress', 'done', 'cancelled'] as const;
export type MemberTaskStatus = (typeof MEMBER_TASK_STATUSES)[number];

export const MEMBER_TASK_PRIORITIES = ['normal', 'high', 'urgent'] as const;
export type MemberTaskPriority = (typeof MEMBER_TASK_PRIORITIES)[number];

export const MEMBER_TASK_ASSIGNEE_TYPES = ['human', 'ai_role'] as const;
export type MemberTaskAssigneeType = (typeof MEMBER_TASK_ASSIGNEE_TYPES)[number];

export const CHAT_SSE_EVENT_TYPES = [
  'ready',
  'message.created',
  'message.deleted',
  'message.stream.start',
  'message.stream.delta',
  'message.stream.end',
  'ai.thinking',
  'card.updated',
  'unread.updated',
  'task.updated',
  'company.event',
  'video.project.updated',
  'video.action.prepared',
  'video.render.updated',
  'operating_hub.updated',
] as const;
export type ChatSseEventType = (typeof CHAT_SSE_EVENT_TYPES)[number];

export interface ChatMentionEntry {
  kind: 'ai_role' | 'human';
  id: string;
  label: string;
}

export type ChatSlashCommandKey =
  | 'new'
  | 'compact'
  | 'remember'
  | 'ideas'
  | 'draft'
  | 'image'
  | 'audio'
  | 'video'
  | 'video_studio'
  | 'video'
  | 'review'
  | 'analytics'
  | 'save'
  | 'task';

export interface ChatSlashCommandSpec {
  key: ChatSlashCommandKey;
  command: string;
  aliases: readonly string[];
  label: string;
  description: string;
  example: string;
  defaultRoleKey: AiRoleKey;
  requiredAnyPermissions: readonly EnterprisePermission[];
}

export const CHAT_SLASH_COMMANDS: readonly ChatSlashCommandSpec[] = [
  {
    key: 'new',
    command: '/new',
    aliases: ['/new', '/新话题', '/clear'],
    label: '开启新话题',
    description: '保留历史记录，在当前位置开启新的 AI 上下文话题边界',
    example: '/new Q1 新品发布会方案',
    defaultRoleKey: 'role_a07',
    requiredAnyPermissions: [],
  },
  {
    key: 'compact',
    command: '/compact',
    aliases: ['/compact', '/压缩', '/压缩上下文'],
    label: '压缩上下文',
    description: '生成当前话题阶段纪要并压缩后续 AI 上下文窗口，历史记录仍保留',
    example: '/compact',
    defaultRoleKey: 'role_a07',
    requiredAnyPermissions: [],
  },
  {
    key: 'remember',
    command: '/remember',
    aliases: ['/remember', '/记住'],
    label: '记住一条',
    description: '提交一条偏好或经验候选，经人工审核激活后长期生效',
    example: '/remember 小红书标题禁止出现极限词',
    defaultRoleKey: 'role_a07',
    requiredAnyPermissions: [],
  },
  {
    key: 'ideas',
    command: '/策划选题',
    aliases: ['/ideas', '/选题', '/策划选题'],
    label: '策划选题',
    description: '召唤产品定位参谋，生成多渠道营销灵感选题卡片',
    example: '/策划选题 小红书种草方向',
    defaultRoleKey: 'role_a07',
    requiredAnyPermissions: ['campaign:create'],
  },
  {
    key: 'draft',
    command: '/一键三步出稿',
    aliases: ['/draft', '/pipeline', '/出稿', '/一键三步出稿'],
    label: '一键三步出稿',
    description: '定位 → 写稿 → 增长建议三步流水线，产出活动稿件卡',
    example: '/一键三步出稿 AI 办公提效指南',
    defaultRoleKey: 'role_a04',
    requiredAnyPermissions: ['campaign:create'],
  },
  {
    key: 'image',
    command: '/生成配图',
    aliases: ['/image', '/配图', '/生成配图'],
    label: '生成配图',
    description: '召唤内容创作专家，调用公司生图模型生成活动封面与配图',
    example: '/生成配图 极简科技风工作台封面',
    defaultRoleKey: 'role_a04',
    requiredAnyPermissions: ['campaign:create'],
  },
  {
    key: 'audio',
    command: '/生成语音',
    aliases: ['/audio', '/语音', '/配音', '/生成语音'],
    label: '生成语音',
    description: '调用公司音频/TTS 模型生成可播放语音播报卡片',
    example: '/生成语音 欢迎使用企业 AI 协作工作台',
    defaultRoleKey: 'role_a04',
    requiredAnyPermissions: ['campaign:create'],
  },
  {
    key: 'video',
    command: '/生成视频',
    aliases: ['/视频', '/生成视频'],
    label: '单镜头快速生成',
    description: '单镜头快速生成视频演示卡片（完整拆镜剪辑请用 /制作视频）',
    example: '/生成视频 产品宣传开场动画',
    defaultRoleKey: 'role_a04',
    requiredAnyPermissions: ['campaign:create'],
  },
  {
    key: 'video_studio',
    command: '/制作视频',
    aliases: ['/video', '/制作视频', '/开拍'],
    label: '制作推广短视频',
    description: '召唤内容创作专家拆镜创建视频项目并在右侧分栏展开专业工作台',
    example: '/video 30秒介绍 AIRumo 群聊 AI 协作核心卖点',
    defaultRoleKey: 'role_a04',
    requiredAnyPermissions: ['campaign:create'],
  },
  {
    key: 'review',
    command: '/发起审校',
    aliases: ['/review', '/审校', '/发起审校'],
    label: '发起审校',
    description: '发送方案 A 审校卡到当前频道，由指定审校人或负责人把关',
    example: '/发起审校',
    defaultRoleKey: 'role_a04',
    requiredAnyPermissions: ['campaign:create', 'campaign:review'],
  },
  {
    key: 'analytics',
    command: '/查看复盘',
    aliases: ['/analytics', '/复盘', '/查看复盘'],
    label: '查看复盘',
    description: '召唤数据复盘参谋，汇总 5 平台渠道数据与分币种成本快报',
    example: '/查看复盘',
    defaultRoleKey: 'role_a03',
    requiredAnyPermissions: ['analytics:view', 'channels:view'],
  },
  {
    key: 'save',
    command: '/存空间',
    aliases: ['/save', '/存空间'],
    label: '存入私有空间',
    description: '将内容沉淀到你的默认私有成员工作空间',
    example: '/存空间 本周爆款标题合集',
    defaultRoleKey: 'role_a04',
    requiredAnyPermissions: [],
  },
  {
    key: 'task',
    command: '/派发任务',
    aliases: ['/task', '/派单', '/派发任务'],
    label: '派发协作任务',
    description: '派发任务给真人同事或 AI 员工，同步进入双方任务队列',
    example: '/派发任务 @产品定位参谋 梳理下周新品核心卖点',
    defaultRoleKey: 'role_a07',
    requiredAnyPermissions: [],
  },
] as const;

export const createChatRoomSchema = z
  .object({
    kind: z.enum(['campaign_room', 'dm_ai', 'dm_human']),
    title: z.string().trim().min(1, '请填写频道名称').max(80).optional(),
    description: z.string().trim().max(240).default(''),
    campaignId: z.string().uuid().optional(),
    dmAiRoleKey: z.enum(AI_ROLE_KEYS).optional(),
    targetUserId: z.string().uuid().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.kind === 'campaign_room' && !data.title) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请填写战役群名称', path: ['title'] });
    }
    if (data.kind === 'dm_ai' && !data.dmAiRoleKey) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请选择要私聊的 AI 员工', path: ['dmAiRoleKey'] });
    }
    if (data.kind === 'dm_human' && !data.targetUserId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请选择要私聊的同事', path: ['targetUserId'] });
    }
  });

export interface ChatMessageAttachment {
  fileId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'image' | 'audio' | 'video' | 'file';
  url: string;
  savedToWorkspaceId?: string | null;
}

export const postChatMessageSchema = z
  .object({
    content: z.string().trim().max(8000).default(''),
    attachmentFileIds: z.array(z.string().uuid()).max(8).optional(),
    mentions: z
      .array(
        z.object({
          kind: z.enum(['ai_role', 'human']),
          id: z.string().trim().min(1).max(80),
          label: z.string().trim().min(1).max(80),
        }),
      )
      .max(20)
      .optional(),
    replyToMessageId: z.string().uuid().optional(),
    linkedCampaignId: z.string().uuid().optional(),
    evidenceIds: z.array(z.string().uuid()).max(20).optional(),
    workspaceItemIds: z.array(z.string().uuid()).max(20).optional(),
    syncAi: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.content.length === 0 && (data.attachmentFileIds?.length ?? 0) === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '消息内容或附件不能同时为空',
        path: ['content'],
      });
    }
  });

export const createMemberTaskSchema = z
  .object({
    title: z.string().trim().min(1, '请填写任务标题').max(140),
    description: z.string().trim().max(2000).default(''),
    priority: z.enum(MEMBER_TASK_PRIORITIES).default('normal'),
    assigneeType: z.enum(MEMBER_TASK_ASSIGNEE_TYPES),
    assigneeUserId: z.string().uuid().nullable().optional(),
    assigneeRoleKey: z.enum(AI_ROLE_KEYS).nullable().optional(),
    roomId: z.string().uuid().nullable().optional(),
    linkedCampaignId: z.string().uuid().nullable().optional(),
    dueAt: z.string().datetime({ offset: true }).nullable().optional(),
    syncAi: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.assigneeType === 'human' && !data.assigneeUserId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请选择要指派的真人同事', path: ['assigneeUserId'] });
    }
    if (data.assigneeType === 'ai_role' && !data.assigneeRoleKey) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请选择要指派的 AI 员工', path: ['assigneeRoleKey'] });
    }
  });

export const updateChatRoomSchema = z
  .object({
    title: z.string().trim().min(1, '请填写频道名称').max(80).optional(),
    description: z.string().trim().max(240).optional(),
  })
  .refine((data) => data.title !== undefined || data.description !== undefined, {
    message: '请至少提供要修改的名称或描述',
  });
export type UpdateChatRoomInput = z.infer<typeof updateChatRoomSchema>;

export const updateMemberTaskSchema = z.object({
  status: z.enum(MEMBER_TASK_STATUSES).optional(),
  title: z.string().trim().min(1, '请填写任务标题').max(140).optional(),
  description: z.string().trim().max(2000).optional(),
  priority: z.enum(MEMBER_TASK_PRIORITIES).optional(),
  assigneeType: z.enum(MEMBER_TASK_ASSIGNEE_TYPES).optional(),
  assigneeUserId: z.string().uuid().nullable().optional(),
  assigneeRoleKey: z.enum(AI_ROLE_KEYS).nullable().optional(),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  resultSummary: z.string().trim().max(4000).nullable().optional(),
});
export type UpdateMemberTaskInput = z.infer<typeof updateMemberTaskSchema>;

export interface ChatReferencedWorkspaceSource {
  id: string;
  title: string;
  itemType: string;
  source: 'auto' | 'cited';
}

export interface ChatThinkingMeta {
  text: string;
  durationMs?: number;
  tokens?: number;
}

export interface ChatExecutionTraceMeta {
  roleName: string;
  model: string;
  runtimeEngine: string;
  runtimeVersion: string;
  durationMs: number;
  skills: Array<{ skillKey: string; name: string; loadedFiles?: string[] }>;
  knowledgeDocs?: Array<{ title: string; category: string }>;
  memories?: Array<{ title: string }>;
  evidenceCodes?: string[];
}

export interface ChatSubagentStep {
  roleKey: AiRoleKey;
  roleName: string;
  stage: string;
  status: 'done' | 'failed' | 'running';
  durationMs?: number;
  skills?: string[];
  summary?: string;
}

export const chatCardActionSchema = z.object({
  action: z.enum([
    'review_approve',
    'review_reject',
    'save_to_workspace',
    'save_attachment_to_workspace',
    'task_status',
    'confirm_positioning',
    'relay_stop',
    'relay_retry_step',
    'relay_fallback_cards',
    'confirm_video_storyboard',
    'publish_landing_inline',
    'backfill_publish_url',
    'mark_published_without_url',
    'request_ai_revision',
  ]),
  rationale: z.string().trim().max(1000).optional(),
  status: z.enum(MEMBER_TASK_STATUSES).optional(),
  targetOwnerType: z.enum(['human', 'ai_role']).optional(),
  targetRoleKey: z.enum(AI_ROLE_KEYS).optional(),
  attachmentFileId: z.string().uuid().optional(),
  overrideGuardrails: z.boolean().optional(),
  overrideReason: z.string().trim().max(300).optional(),
  publishedUrl: z.string().trim().max(1000).optional(),
  publishedPlatform: z.string().trim().max(48).optional(),
  note: z.string().trim().max(500).optional(),
  stepKey: z.string().trim().max(48).optional(),
});

export const launchCampaignRelaySchema = z.object({
  goal: z.string().trim().min(2, '请填写推广目标').max(1000),
  channel: z.string().trim().min(1, '请选择推广渠道').max(48).default('xiaohongshu'),
  contentFormat: z.enum(CONTENT_FORMATS).optional(),
  mediaMode: z.enum(['graphic', 'video']).optional().default('graphic'),
  skipPositioning: z.boolean().optional().default(false),
  skipStoryboardConfirm: z.boolean().optional().default(false),
  attachmentFileIds: z.array(z.string().uuid()).max(8).optional(),
  sourceWeeklyReportRef: z.string().trim().max(240).optional(),
});
export type LaunchCampaignRelayInput = z.infer<typeof launchCampaignRelaySchema>;

export const handoffToHqSchema = z
  .object({
    campaignId: z.string().uuid().optional(),
    title: z.string().trim().max(120).optional(),
    headline: z.string().trim().max(160).optional(),
    body: z.string().trim().max(8000).optional(),
    channel: z.string().trim().max(48).optional(),
    contentFormat: z.enum(CONTENT_FORMATS).optional(),
    assetUrls: z.array(z.string().trim().max(1000)).max(12).optional(),
    tags: z.array(z.string().trim().max(48)).max(12).optional(),
    sourceMessageId: z.string().uuid().optional(),
  })
  .refine(
    (data) => Boolean(data.campaignId) || Boolean(data.body?.trim()) || Boolean(data.headline?.trim()),
    { message: '请提供 campaignId 或可投递的标题/正文内容' },
  );
export type HandoffToHqInput = z.infer<typeof handoffToHqSchema>;

export type UnifiedInboxCategory =
  | 'pending_confirm'
  | 'pending_review'
  | 'pending_publish'
  | 'assigned_task';

export interface UnifiedInboxItem {
  id: string;
  category: UnifiedInboxCategory;
  title: string;
  subtitle: string;
  roomId: string | null;
  messageId: string | null;
  campaignId: string | null;
  linkedThreadId?: string | null;
  taskId?: string | null;
  status?: string | null;
  channel?: string | null;
  createdAt: string;
}

export interface UnifiedInboxCounts {
  pendingConfirm: number;
  pendingReview: number;
  pendingPublish: number;
  assignedTask: number;
  totalPending: number;
}

export interface UnifiedInboxResponse {
  items: UnifiedInboxItem[];
  buckets: {
    pendingConfirm: UnifiedInboxItem[];
    pendingReview: UnifiedInboxItem[];
    pendingPublish: UnifiedInboxItem[];
    assignedTask: UnifiedInboxItem[];
  };
  counts: UnifiedInboxCounts;
  formalMemberCount: number;
}

export interface CohortReminderStatus {
  readyCount: number;
  day3Count: number;
  day7Count: number;
  newlySyncedCount: number;
  lastWeeklyReportAt: string | null;
}

export interface ParsedChatInput {
  slashCommand: ChatSlashCommandSpec | null;
  commandArgs: string;
  mentions: ChatMentionEntry[];
  aiRoleKeys: AiRoleKey[];
  humanUserIds: string[];
}

export interface ChatHumanMentionCandidate {
  userId: string;
  displayName: string;
}

/**
 * Parses leading slash commands and explicit `@mentions` from raw chat text.
 * Plain group messages without a slash command or `@AI` mention MUST return empty `aiRoleKeys`
 * so ordinary human conversations never trigger AI calls or burn model budget.
 */
export function parseChatMentionsAndCommand(
  content: string,
  humanMembers: readonly ChatHumanMentionCandidate[],
  explicitMentions: readonly ChatMentionEntry[] = [],
): ParsedChatInput {
  const trimmed = content.trim();
  let slashCommand: ChatSlashCommandSpec | null = null;
  let commandArgs = trimmed;

  if (trimmed.startsWith('/')) {
    const firstSpace = trimmed.search(/\s/);
    const token = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
    const matched = CHAT_SLASH_COMMANDS.find((spec) =>
      spec.aliases.some((alias) => alias.toLowerCase() === token),
    );
    if (matched) {
      slashCommand = matched;
      commandArgs = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();
    }
  }

  const aiRoleSet = new Set<AiRoleKey>();
  const humanSet = new Set<string>();
  const mentions: ChatMentionEntry[] = [];
  const seenMentionKeys = new Set<string>();

  const pushMention = (entry: ChatMentionEntry) => {
    const key = `${entry.kind}:${entry.id}`;
    if (seenMentionKeys.has(key)) return;
    seenMentionKeys.add(key);
    mentions.push(entry);
    if (entry.kind === 'ai_role' && (AI_ROLE_KEYS as readonly string[]).includes(entry.id)) {
      aiRoleSet.add(entry.id as AiRoleKey);
    } else if (entry.kind === 'human') {
      humanSet.add(entry.id);
    }
  };

  for (const m of explicitMentions) {
    pushMention(m);
  }

  for (const spec of AI_ROLE_SPECS) {
    if (trimmed.includes(`@${spec.name}`) || trimmed.includes(`@${spec.roleKey}`)) {
      pushMention({ kind: 'ai_role', id: spec.roleKey, label: spec.name });
    }
  }

  for (const member of humanMembers) {
    if (member.displayName && trimmed.includes(`@${member.displayName}`)) {
      pushMention({ kind: 'human', id: member.userId, label: member.displayName });
    }
  }

  return {
    slashCommand,
    commandArgs,
    mentions,
    aiRoleKeys: AI_ROLE_KEYS.filter((k) => aiRoleSet.has(k)),
    humanUserIds: [...humanSet],
  };
}
