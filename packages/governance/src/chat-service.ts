import {
  AI_ROLE_KEYS,
  AI_ROLE_SPEC_MAP,
  AI_ROLE_SPECS,
  DomainError,
  resolveAiRoleDisplayName,
  resolveEffectivePermissions,
  type AiRoleKey,
  type ChatCardType,
  type ChatMentionEntry,
  type ChatRoomKind,
  type ChatSenderType,
  type EnterprisePermission,
  type MemberTaskAssigneeType,
  type MemberTaskPriority,
  type MemberTaskStatus,
  type MembershipRole,
  type UnifiedInboxItem,
  type UnifiedInboxResponse,
} from '@dofwd-company/contracts';
import {
  campaigns,
  chatMessages,
  chatRoomMembers,
  chatRooms,
  dshChatSessionBindings,
  dshConfirmationGates,
  enterpriseMemberships,
  enterprises,
  memberTasks,
  users,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, asc, count, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { evaluateHumanReviewAuthority } from './assignment-rules.js';
import { appendAuditLog } from './control-service.js';

export const DEFAULT_COMPANY_CHANNELS = [
  {
    slug: 'marketing-hq',
    title: '营销总控台',
    description: '公司默认作战室：产品摘要、角色化一键开工与全局协同',
    icon: 'sparkles',
  },
  {
    slug: 'content-studio',
    title: '选题与内容工坊',
    description: 'AI 选题、小红书/知乎/公众号/落地页成稿、配图与审校讨论',
    icon: 'pen',
  },
  {
    slug: 'analytics-review',
    title: '渠道数据与复盘',
    description: '5 平台创作者数据采集、活动复盘与 CNY/USD 成本分析',
    icon: 'bar-chart',
  },
] as const;

export interface HydratedChatMessage {
  id: string;
  enterpriseId: string;
  roomId: string;
  senderType: ChatSenderType;
  senderUserId: string | null;
  senderRoleKey: AiRoleKey | null;
  senderName: string;
  content: string;
  mentions: ChatMentionEntry[];
  cardType: ChatCardType | null;
  cardPayload: Record<string, unknown> | null;
  linkedCampaignId: string | null;
  replyToMessageId: string | null;
  createdAt: string;
}

export interface HydratedMemberTask {
  id: string;
  enterpriseId: string;
  title: string;
  description: string;
  status: MemberTaskStatus;
  priority: MemberTaskPriority;
  assigneeType: MemberTaskAssigneeType;
  assigneeUserId: string | null;
  assigneeRoleKey: AiRoleKey | null;
  assigneeName: string;
  assignerUserId: string;
  assignerName: string;
  sourceRoomId: string | null;
  sourceMessageId: string | null;
  linkedCampaignId: string | null;
  resultSummary: string | null;
  dueAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Idempotently provisions the 3 starter company channels and a concise welcome message
 * so newly created and legacy companies land immediately on `# 营销总控台`.
 */
export async function ensureDefaultCompanyRooms(
  db: AppDatabase,
  enterpriseId: string,
  creatorUserId?: string,
): Promise<void> {
  await db
    .insert(chatRooms)
    .values(
      DEFAULT_COMPANY_CHANNELS.map((ch) => ({
        enterpriseId,
        kind: 'channel' as const,
        slug: ch.slug,
        title: ch.title,
        description: ch.description,
        icon: ch.icon,
        isDefault: true,
        createdByUserId: creatorUserId ?? null,
      })),
    )
    .onConflictDoNothing();

  const [hq] = await db
    .select({ id: chatRooms.id })
    .from(chatRooms)
    .where(and(eq(chatRooms.enterpriseId, enterpriseId), eq(chatRooms.slug, 'marketing-hq')));

  if (!hq) return;

  const existingMsg = await db
    .select({ id: chatMessages.id })
    .from(chatMessages)
    .where(eq(chatMessages.roomId, hq.id))
    .limit(1);

  if (existingMsg.length === 0) {
    await db.insert(chatMessages).values({
      enterpriseId,
      roomId: hq.id,
      senderType: 'system',
      senderUserId: null,
      senderRoleKey: null,
      content:
        '欢迎来到「# 营销总控台」。群聊内普通讨论不会自动触发 AI（省 Token、不插嘴）；输入 @AI员工 或 /指令 即可随时召唤协作，也可以点击左侧「我的任务」查看双向指派队列。',
      mentionsJson: [],
    });
  }
}

export interface ChatRoomSummary {
  id: string;
  enterpriseId: string;
  kind: ChatRoomKind;
  slug: string | null;
  title: string;
  description: string;
  icon: string;
  campaignId: string | null;
  dmAiRoleKey: AiRoleKey | null;
  dmPairKey: string | null;
  partnerUserId: string | null;
  isDefault: boolean;
  lastMessageAt: string;
  unreadCount: number;
  mentionUnreadCount: number;
}

function parseDmPartnerId(pairKey: string | null, viewerUserId: string): string | null {
  if (!pairKey || !pairKey.startsWith('dm_human:')) return null;
  const ids = pairKey.slice('dm_human:'.length).split(':');
  return ids.find((id) => id !== viewerUserId) ?? ids[0] ?? null;
}

export async function listCompanyRoomsForUser(
  db: AppDatabase,
  enterpriseId: string,
  userId: string,
) {
  await ensureDefaultCompanyRooms(db, enterpriseId, userId);

  const [allRooms, memberStates, memberRows] = await Promise.all([
    db
      .select()
      .from(chatRooms)
      .where(and(eq(chatRooms.enterpriseId, enterpriseId), isNull(chatRooms.archivedAt)))
      .orderBy(asc(chatRooms.createdAt)),
    db
      .select()
      .from(chatRoomMembers)
      .where(eq(chatRoomMembers.userId, userId)),
    db
      .select({
        userId: enterpriseMemberships.userId,
        role: enterpriseMemberships.role,
        permissionsJson: enterpriseMemberships.permissionsJson,
        displayName: users.displayName,
        email: users.email,
      })
      .from(enterpriseMemberships)
      .innerJoin(users, eq(enterpriseMemberships.userId, users.id))
      .where(eq(enterpriseMemberships.enterpriseId, enterpriseId)),
  ]);

  const memberNameMap = new Map(memberRows.map((m) => [m.userId, m.displayName]));
  const stateByRoom = new Map(memberStates.map((s) => [s.roomId, s]));

  // Filter rooms visible strictly to this user: public channels + campaign rooms + own DMs.
  const visibleRooms = allRooms.filter((r) => {
    if (r.kind === 'channel' || r.kind === 'campaign_room') return true;
    if (r.kind === 'dm_ai') {
      return Boolean(r.dmPairKey && r.dmPairKey.startsWith(`dm_ai:${userId}:`));
    }
    if (r.kind === 'dm_human') {
      return Boolean(r.dmPairKey && r.dmPairKey.slice('dm_human:'.length).split(':').includes(userId));
    }
    return false;
  });

  // Bulk compute unread counts per visible room with a single grouped query (zero N+1).
  const visibleRoomIds = visibleRooms.map((r) => r.id);
  const unreadRows =
    visibleRoomIds.length > 0
      ? await db
          .select({
            roomId: chatMessages.roomId,
            unread: sql<number>`count(*) filter (where ${chatMessages.senderUserId} is distinct from ${userId} and ${chatMessages.createdAt} > coalesce(${chatRoomMembers.lastReadAt}, '1970-01-01'::timestamptz))::int`,
          })
          .from(chatMessages)
          .leftJoin(
            chatRoomMembers,
            and(eq(chatRoomMembers.roomId, chatMessages.roomId), eq(chatRoomMembers.userId, userId)),
          )
          .where(and(inArray(chatMessages.roomId, visibleRoomIds), isNull(chatMessages.deletedAt)))
          .groupBy(chatMessages.roomId)
      : [];
  const unreadMap = new Map(unreadRows.map((row) => [row.roomId, Number(row.unread)]));

  const toSummary = (r: typeof chatRooms.$inferSelect): ChatRoomSummary => {
    const partnerUserId = r.kind === 'dm_human' ? parseDmPartnerId(r.dmPairKey, userId) : null;
    const displayTitle =
      r.kind === 'dm_human' && partnerUserId
        ? (memberNameMap.get(partnerUserId) ?? r.title)
        : r.title;
    return {
      id: r.id,
      enterpriseId: r.enterpriseId,
      kind: r.kind as ChatRoomKind,
      slug: r.slug,
      title: displayTitle,
      description: r.description,
      icon: r.icon,
      campaignId: r.campaignId,
      dmAiRoleKey: r.dmAiRoleKey as AiRoleKey | null,
      dmPairKey: r.dmPairKey,
      partnerUserId,
      isDefault: r.isDefault,
      lastMessageAt: r.lastMessageAt.toISOString(),
      unreadCount: unreadMap.get(r.id) ?? 0,
      mentionUnreadCount: stateByRoom.get(r.id)?.mentionUnreadCount ?? 0,
    };
  };

  const summaries = visibleRooms.map(toSummary);
  const channelOrder = new Map<string, number>(
    DEFAULT_COMPANY_CHANNELS.map((c, idx) => [c.slug, idx]),
  );
  const channels = summaries
    .filter((r) => r.kind === 'channel')
    .sort((a, b) => (channelOrder.get(a.slug ?? '') ?? 99) - (channelOrder.get(b.slug ?? '') ?? 99));
  const campaignRooms = summaries.filter((r) => r.kind === 'campaign_room');
  const aiDirectRooms = summaries.filter(
    (r) =>
      r.kind === 'dm_ai' &&
      r.dmAiRoleKey != null &&
      (AI_ROLE_KEYS as readonly string[]).includes(r.dmAiRoleKey),
  );
  const humanDirectRooms = summaries.filter((r) => r.kind === 'dm_human');

  const members = memberRows.map((m) => ({
    userId: m.userId,
    displayName: m.displayName,
    email: m.email,
    role: m.role as MembershipRole,
    permissions: resolveEffectivePermissions(m.role, m.permissionsJson) as EnterprisePermission[],
  }));

  const aiRoles = AI_ROLE_SPECS.map((spec) => ({
    roleKey: spec.roleKey,
    name: spec.name,
    stage: spec.stage,
    summary: spec.summary,
  }));

  return {
    channels,
    campaignRooms,
    aiDirectRooms,
    humanDirectRooms,
    members,
    aiRoles,
    totalUnread: summaries.reduce((acc, r) => acc + r.unreadCount, 0),
    totalMentionUnread: summaries.reduce((acc, r) => acc + r.mentionUnreadCount, 0),
  };
}

export async function assertRoomAccess(
  db: AppDatabase,
  enterpriseId: string,
  roomId: string,
  userId: string,
): Promise<typeof chatRooms.$inferSelect> {
  const [room] = await db.select().from(chatRooms).where(eq(chatRooms.id, roomId));
  if (!room) {
    throw new DomainError('NOT_FOUND', '协作频道或会话不存在', { operation: 'chat.room.access' });
  }
  if (room.enterpriseId !== enterpriseId) {
    throw new DomainError('FORBIDDEN', '无权访问其他公司的协作频道', {
      operation: 'chat.room.access',
      field: 'enterpriseId',
    });
  }
  if (room.kind === 'dm_ai' && !room.dmPairKey?.startsWith(`dm_ai:${userId}:`)) {
    throw new DomainError('FORBIDDEN', '无权访问其他成员的 AI 私聊会话', {
      operation: 'chat.room.access',
    });
  }
  if (room.kind === 'dm_human') {
    const participants = room.dmPairKey?.slice('dm_human:'.length).split(':') ?? [];
    if (!participants.includes(userId)) {
      throw new DomainError('FORBIDDEN', '无权访问其他成员的私聊会话', {
        operation: 'chat.room.access',
      });
    }
  }
  return room;
}

export async function openOrCreateDmRoom(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    kind: 'dm_ai' | 'dm_human';
    roleKey?: AiRoleKey;
    targetUserId?: string;
  },
): Promise<typeof chatRooms.$inferSelect> {
  if (input.kind === 'dm_ai') {
    if (!input.roleKey || !(AI_ROLE_KEYS as readonly string[]).includes(input.roleKey)) {
      throw new DomainError('VALIDATION_ERROR', '无效的 AI 员工标识', { operation: 'chat.dm.open' });
    }
    const spec = AI_ROLE_SPEC_MAP[input.roleKey];
    const dmPairKey = `dm_ai:${input.userId}:${input.roleKey}`;
    await db
      .insert(chatRooms)
      .values({
        enterpriseId: input.enterpriseId,
        kind: 'dm_ai',
        title: spec.name,
        description: spec.summary,
        icon: 'bot',
        dmAiRoleKey: input.roleKey,
        dmPairKey,
        isDefault: false,
        createdByUserId: input.userId,
      })
      .onConflictDoNothing();

    const [room] = await db
      .select()
      .from(chatRooms)
      .where(and(eq(chatRooms.enterpriseId, input.enterpriseId), eq(chatRooms.dmPairKey, dmPairKey)));
    if (!room) throw new DomainError('PERMANENT_FAILURE', '创建 AI 私聊失败', { operation: 'chat.dm.open' });

    await db
      .insert(chatRoomMembers)
      .values({ roomId: room.id, userId: input.userId })
      .onConflictDoNothing();

    const existing = await db
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(eq(chatMessages.roomId, room.id))
      .limit(1);
    if (existing.length === 0) {
      await db.insert(chatMessages).values({
        enterpriseId: input.enterpriseId,
        roomId: room.id,
        senderType: 'ai_role',
        senderRoleKey: input.roleKey,
        content: `你好！我是${spec.name}（${spec.stage}）。在这里发的每条消息我都会直接基于公司知识库、已启用技能和公司模型池为你处理。`,
        mentionsJson: [],
      });
    }
    return room;
  }

  // dm_human
  if (!input.targetUserId) {
    throw new DomainError('VALIDATION_ERROR', '请选择要私聊的同事', { operation: 'chat.dm.open' });
  }
  const [targetMembership] = await db
    .select({
      userId: enterpriseMemberships.userId,
      displayName: users.displayName,
    })
    .from(enterpriseMemberships)
    .innerJoin(users, eq(enterpriseMemberships.userId, users.id))
    .where(
      and(
        eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
        eq(enterpriseMemberships.userId, input.targetUserId),
      ),
    );
  if (!targetMembership) {
    throw new DomainError('FORBIDDEN', '目标用户不属于当前公司，无法发起私聊', {
      operation: 'chat.dm.open',
    });
  }

  const pair = [input.userId, input.targetUserId].sort();
  const dmPairKey = `dm_human:${pair[0]}:${pair[1]}`;
  await db
    .insert(chatRooms)
    .values({
      enterpriseId: input.enterpriseId,
      kind: 'dm_human',
      title: targetMembership.displayName,
      description: '同事 1 对 1 私聊（不会触发 AI）',
      icon: 'user',
      dmPairKey,
      isDefault: false,
      createdByUserId: input.userId,
    })
    .onConflictDoNothing();

  const [room] = await db
    .select()
    .from(chatRooms)
    .where(and(eq(chatRooms.enterpriseId, input.enterpriseId), eq(chatRooms.dmPairKey, dmPairKey)));
  if (!room) throw new DomainError('PERMANENT_FAILURE', '创建同事私聊失败', { operation: 'chat.dm.open' });

  await db
    .insert(chatRoomMembers)
    .values(
      [...new Set([input.userId, input.targetUserId])].map((uid) => ({
        roomId: room.id,
        userId: uid,
      })),
    )
    .onConflictDoNothing();

  return room;
}

export async function createCampaignRoom(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    title: string;
    description?: string;
    campaignId?: string;
  },
): Promise<typeof chatRooms.$inferSelect> {
  if (input.campaignId) {
    const [camp] = await db
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!camp) {
      throw new DomainError('NOT_FOUND', '关联的推广活动不存在或不属于本公司', {
        operation: 'chat.campaign_room.create',
      });
    }
  }

  const [room] = await db
    .insert(chatRooms)
    .values({
      enterpriseId: input.enterpriseId,
      kind: 'campaign_room',
      title: input.title.trim(),
      description: input.description?.trim() ?? '',
      icon: 'megaphone',
      campaignId: input.campaignId ?? null,
      isDefault: false,
      createdByUserId: input.userId,
    })
    .returning();
  if (!room) {
    throw new DomainError('PERMANENT_FAILURE', '创建战役群失败', {
      operation: 'chat.campaign_room.create',
    });
  }

  await db
    .insert(chatRoomMembers)
    .values({ roomId: room.id, userId: input.userId })
    .onConflictDoNothing();

  await db.insert(chatMessages).values({
    enterpriseId: input.enterpriseId,
    roomId: room.id,
    senderType: 'system',
    content: `已创建战役群「# ${room.title}」。输入 @AI员工 或 /指令 随时协作推进。`,
    mentionsJson: [],
  });

  return room;
}

export async function updateChatRoom(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roomId: string;
    userId: string;
    title?: string;
    description?: string;
  },
): Promise<typeof chatRooms.$inferSelect> {
  const [existing] = await db
    .select()
    .from(chatRooms)
    .where(and(eq(chatRooms.id, input.roomId), eq(chatRooms.enterpriseId, input.enterpriseId)));
  if (!existing || existing.archivedAt) {
    throw new DomainError('NOT_FOUND', '频道不存在', { operation: 'chat.room.update' });
  }
  if (existing.isDefault || existing.kind !== 'campaign_room') {
    throw new DomainError('CONFLICT', '仅支持重命名或编辑自定义战役群，默认频道不可修改', {
      operation: 'chat.room.update',
    });
  }

  const patch: Partial<typeof chatRooms.$inferInsert> = {};
  if (input.title !== undefined) patch.title = input.title.trim();
  if (input.description !== undefined) patch.description = input.description.trim();

  const [updated] = await db
    .update(chatRooms)
    .set(patch)
    .where(and(eq(chatRooms.id, input.roomId), eq(chatRooms.enterpriseId, input.enterpriseId)))
    .returning();
  if (!updated) {
    throw new DomainError('PERMANENT_FAILURE', '更新频道失败', { operation: 'chat.room.update' });
  }

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.userId,
    action: 'chat.room_updated',
    targetType: 'chat_room',
    targetId: updated.id,
    outcome: 'allowed',
    metadata: { title: updated.title, description: updated.description },
  });

  return updated;
}

export async function deleteOrArchiveChatRoom(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roomId: string;
    userId: string;
  },
): Promise<{ mode: 'archived'; roomId: string }> {
  const [existing] = await db
    .select()
    .from(chatRooms)
    .where(and(eq(chatRooms.id, input.roomId), eq(chatRooms.enterpriseId, input.enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '频道不存在', { operation: 'chat.room.archive' });
  }
  if (existing.isDefault || existing.kind !== 'campaign_room') {
    throw new DomainError('CONFLICT', '默认频道与私聊会话不可删除，仅支持归档自定义战役群', {
      operation: 'chat.room.archive',
    });
  }

  await db
    .update(chatRooms)
    .set({ archivedAt: new Date() })
    .where(and(eq(chatRooms.id, input.roomId), eq(chatRooms.enterpriseId, input.enterpriseId)));

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.userId,
    action: 'chat.room_archived',
    targetType: 'chat_room',
    targetId: existing.id,
    outcome: 'allowed',
    metadata: { title: existing.title },
  });

  return { mode: 'archived', roomId: existing.id };
}

export async function deleteChatMessage(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    messageId: string;
    userId: string;
    role: MembershipRole | string;
  },
): Promise<{ id: string; roomId: string }> {
  const [existing] = await db
    .select()
    .from(chatMessages)
    .where(and(eq(chatMessages.id, input.messageId), eq(chatMessages.enterpriseId, input.enterpriseId)));
  if (!existing || existing.deletedAt) {
    throw new DomainError('NOT_FOUND', '消息不存在或已删除', { operation: 'chat.message.delete' });
  }

  const isPrivileged = input.role === 'owner' || input.role === 'admin';
  const isSender = existing.senderType === 'human' && existing.senderUserId === input.userId;
  if (!isSender && !isPrivileged) {
    throw new DomainError('FORBIDDEN', '仅消息发送人或公司负责人/管理员可以撤回该消息', {
      operation: 'chat.message.delete',
    });
  }

  // Protect finalized review_request cards so formal approval/rejection audit records stay visible.
  if (existing.cardType === 'review_request') {
    const payload = (existing.cardPayloadJson ?? {}) as Record<string, unknown>;
    const verdict =
      typeof payload.verdict === 'string'
        ? payload.verdict
        : typeof payload.decision === 'string'
          ? payload.decision
          : typeof payload.status === 'string'
            ? payload.status
            : null;
    if (verdict === 'approved' || verdict === 'rejected') {
      throw new DomainError(
        'CONFLICT',
        '已定稿（已批准/已打回）的审校卡片属于正式审计记录，不能删除',
        { operation: 'chat.message.delete', field: 'cardType' },
      );
    }
  }

  await db
    .update(chatMessages)
    .set({ deletedAt: new Date(), deletedByUserId: input.userId })
    .where(and(eq(chatMessages.id, input.messageId), eq(chatMessages.enterpriseId, input.enterpriseId)));

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.userId,
    action: 'chat.message_deleted',
    targetType: 'chat_message',
    targetId: existing.id,
    outcome: 'allowed',
    metadata: { roomId: existing.roomId, cardType: existing.cardType },
  });

  return { id: existing.id, roomId: existing.roomId };
}

async function hydrateMessages(
  db: AppDatabase,
  rows: Array<typeof chatMessages.$inferSelect>,
): Promise<HydratedChatMessage[]> {
  if (rows.length === 0) return [];
  const userIds = [
    ...new Set(rows.map((r) => r.senderUserId).filter((id): id is string => Boolean(id))),
  ];
  const userRows =
    userIds.length > 0
      ? await db
          .select({ id: users.id, displayName: users.displayName })
          .from(users)
          .where(inArray(users.id, userIds))
      : [];
  const userNameMap = new Map(userRows.map((u) => [u.id, u.displayName]));

  return rows.map((row) => {
    const roleKey = row.senderRoleKey as AiRoleKey | null;
    const senderName =
      row.senderType === 'ai_role' && roleKey
        ? resolveAiRoleDisplayName(roleKey)
        : row.senderType === 'human' && row.senderUserId
          ? (userNameMap.get(row.senderUserId) ?? '成员')
          : '系统通知';
    return {
      id: row.id,
      enterpriseId: row.enterpriseId,
      roomId: row.roomId,
      senderType: row.senderType as ChatSenderType,
      senderUserId: row.senderUserId,
      senderRoleKey: roleKey,
      senderName,
      content: row.content,
      mentions: row.mentionsJson ?? [],
      cardType: (row.cardType as ChatCardType | null) ?? null,
      cardPayload: row.cardPayloadJson ?? null,
      linkedCampaignId: row.linkedCampaignId,
      replyToMessageId: row.replyToMessageId,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

export interface RoomMessagesCursor {
  beforeCreatedAt: string;
  beforeId: string;
}

export interface RoomMessagesPage {
  messages: HydratedChatMessage[];
  hasMore: boolean;
  nextCursor: RoomMessagesCursor | null;
}

export async function listRoomMessagesPage(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roomId: string;
    userId: string;
    limit?: number;
    beforeCreatedAt?: Date;
    beforeId?: string;
    afterCreatedAt?: Date;
    afterId?: string;
  },
): Promise<RoomMessagesPage> {
  await assertRoomAccess(db, input.enterpriseId, input.roomId, input.userId);
  const limit = Math.min(Math.max(input.limit ?? 40, 1), 200);
  const conditions = [
    eq(chatMessages.enterpriseId, input.enterpriseId),
    eq(chatMessages.roomId, input.roomId),
    isNull(chatMessages.deletedAt),
  ];

  // Forward incremental sync (after reconnect or returning to a cached room).
  if (input.afterCreatedAt) {
    if (input.afterId) {
      conditions.push(
        or(
          gt(chatMessages.createdAt, input.afterCreatedAt),
          and(eq(chatMessages.createdAt, input.afterCreatedAt), gt(chatMessages.id, input.afterId)),
        )!,
      );
    } else {
      conditions.push(gt(chatMessages.createdAt, input.afterCreatedAt));
    }
    const forwardRows = await db
      .select()
      .from(chatMessages)
      .where(and(...conditions))
      .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id))
      .limit(limit);
    return {
      messages: await hydrateMessages(db, forwardRows),
      hasMore: false,
      nextCursor: null,
    };
  }

  // Backward composite cursor pagination so same-millisecond messages are never skipped or duplicated.
  if (input.beforeCreatedAt) {
    if (input.beforeId) {
      conditions.push(
        or(
          lt(chatMessages.createdAt, input.beforeCreatedAt),
          and(eq(chatMessages.createdAt, input.beforeCreatedAt), lt(chatMessages.id, input.beforeId)),
        )!,
      );
    } else {
      conditions.push(lt(chatMessages.createdAt, input.beforeCreatedAt));
    }
  }

  const rows = await db
    .select()
    .from(chatMessages)
    .where(and(...conditions))
    .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  pageRows.reverse();

  const oldest = pageRows[0];
  const nextCursor: RoomMessagesCursor | null =
    hasMore && oldest
      ? { beforeCreatedAt: oldest.createdAt.toISOString(), beforeId: oldest.id }
      : null;

  return {
    messages: await hydrateMessages(db, pageRows),
    hasMore,
    nextCursor,
  };
}

export async function listRoomMessages(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roomId: string;
    userId: string;
    limit?: number;
    beforeCreatedAt?: Date;
  },
): Promise<HydratedChatMessage[]> {
  const page = await listRoomMessagesPage(db, { ...input, limit: input.limit ?? 80 });
  return page.messages;
}

export async function postSystemRoomMessage(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roomId: string;
    content: string;
    cardType?: ChatCardType | null;
    cardPayload?: Record<string, unknown> | null;
    replyToMessageId?: string | null;
  },
): Promise<HydratedChatMessage> {
  const now = new Date();
  const [inserted] = await db
    .insert(chatMessages)
    .values({
      enterpriseId: input.enterpriseId,
      roomId: input.roomId,
      senderType: 'system',
      content: input.content,
      mentionsJson: [],
      cardType: input.cardType ?? null,
      cardPayloadJson: input.cardPayload ?? null,
      replyToMessageId: input.replyToMessageId ?? null,
      createdAt: now,
    })
    .returning();
  if (!inserted) {
    throw new DomainError('PERMANENT_FAILURE', '写入系统消息失败', { operation: 'chat.system.post' });
  }
  await db
    .update(chatRooms)
    .set({ lastMessageAt: now })
    .where(eq(chatRooms.id, input.roomId));

  const [hydrated] = await hydrateMessages(db, [inserted]);
  return hydrated!;
}

export async function markRoomRead(
  db: AppDatabase,
  input: { enterpriseId: string; roomId: string; userId: string },
): Promise<void> {
  await assertRoomAccess(db, input.enterpriseId, input.roomId, input.userId);
  await db
    .insert(chatRoomMembers)
    .values({
      roomId: input.roomId,
      userId: input.userId,
      lastReadAt: new Date(),
      mentionUnreadCount: 0,
    })
    .onConflictDoUpdate({
      target: [chatRoomMembers.roomId, chatRoomMembers.userId],
      set: { lastReadAt: new Date(), mentionUnreadCount: 0 },
    });
}

export async function postHumanMessage(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roomId: string;
    userId: string;
    content: string;
    mentions: ChatMentionEntry[];
    mentionedHumanUserIds: string[];
    cardType?: ChatCardType | null;
    cardPayload?: Record<string, unknown> | null;
    replyToMessageId?: string;
    linkedCampaignId?: string;
  },
): Promise<{ room: typeof chatRooms.$inferSelect; message: HydratedChatMessage }> {
  const room = await assertRoomAccess(db, input.enterpriseId, input.roomId, input.userId);
  const now = new Date();

  const [inserted] = await db
    .insert(chatMessages)
    .values({
      enterpriseId: input.enterpriseId,
      roomId: input.roomId,
      senderType: 'human',
      senderUserId: input.userId,
      content: input.content,
      mentionsJson: input.mentions,
      cardType: input.cardType ?? null,
      cardPayloadJson: input.cardPayload ?? null,
      replyToMessageId: input.replyToMessageId ?? null,
      linkedCampaignId: input.linkedCampaignId ?? room.campaignId ?? null,
      createdAt: now,
    })
    .returning();
  if (!inserted) {
    throw new DomainError('PERMANENT_FAILURE', '发送消息失败', { operation: 'chat.message.post' });
  }

  await db
    .update(chatRooms)
    .set({ lastMessageAt: now })
    .where(eq(chatRooms.id, input.roomId));

  // Reset sender's read cursor so their own message never shows as unread.
  await db
    .insert(chatRoomMembers)
    .values({
      roomId: input.roomId,
      userId: input.userId,
      lastReadAt: now,
      mentionUnreadCount: 0,
    })
    .onConflictDoUpdate({
      target: [chatRoomMembers.roomId, chatRoomMembers.userId],
      set: { lastReadAt: now, mentionUnreadCount: 0 },
    });

  // Increment mention unread badges for explicitly mentioned human colleagues in this company.
  const mentionTargets = input.mentionedHumanUserIds.filter((id) => id !== input.userId);
  if (mentionTargets.length > 0) {
    const validTargets = await db
      .select({ userId: enterpriseMemberships.userId })
      .from(enterpriseMemberships)
      .where(
        and(
          eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
          inArray(enterpriseMemberships.userId, mentionTargets),
        ),
      );
    for (const target of validTargets) {
      await db
        .insert(chatRoomMembers)
        .values({
          roomId: input.roomId,
          userId: target.userId,
          lastReadAt: new Date(0),
          mentionUnreadCount: 1,
        })
        .onConflictDoUpdate({
          target: [chatRoomMembers.roomId, chatRoomMembers.userId],
          set: { mentionUnreadCount: sql`${chatRoomMembers.mentionUnreadCount} + 1` },
        });
    }
  }

  // Ensure human DM recipient has a membership row.
  if (room.kind === 'dm_human') {
    const partnerId = parseDmPartnerId(room.dmPairKey, input.userId);
    if (partnerId && partnerId !== input.userId) {
      await db
        .insert(chatRoomMembers)
        .values({ roomId: room.id, userId: partnerId, lastReadAt: new Date(0), mentionUnreadCount: 0 })
        .onConflictDoNothing();
    }
  }

  const [hydrated] = await hydrateMessages(db, [inserted]);
  return { room, message: hydrated! };
}

export async function postAiRoleMessage(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roomId: string;
    roleKey: AiRoleKey;
    content: string;
    cardType?: ChatCardType | null;
    cardPayload?: Record<string, unknown> | null;
    linkedCampaignId?: string | null;
    replyToMessageId?: string | null;
  },
): Promise<HydratedChatMessage> {
  const now = new Date();
  const [inserted] = await db
    .insert(chatMessages)
    .values({
      enterpriseId: input.enterpriseId,
      roomId: input.roomId,
      senderType: 'ai_role',
      senderRoleKey: input.roleKey,
      content: input.content,
      mentionsJson: [],
      cardType: input.cardType ?? null,
      cardPayloadJson: input.cardPayload ?? null,
      linkedCampaignId: input.linkedCampaignId ?? null,
      replyToMessageId: input.replyToMessageId ?? null,
      createdAt: now,
    })
    .returning();
  if (!inserted) {
    throw new DomainError('PERMANENT_FAILURE', '写入 AI 回复失败', { operation: 'chat.ai.reply' });
  }
  await db.update(chatRooms).set({ lastMessageAt: now }).where(eq(chatRooms.id, input.roomId));
  const [hydrated] = await hydrateMessages(db, [inserted]);
  return hydrated!;
}

export async function getChatMessageById(
  db: AppDatabase,
  enterpriseId: string,
  messageId: string,
): Promise<HydratedChatMessage> {
  const [row] = await db.select().from(chatMessages).where(eq(chatMessages.id, messageId));
  if (!row) {
    throw new DomainError('NOT_FOUND', '消息不存在', { operation: 'chat.message.get' });
  }
  if (row.enterpriseId !== enterpriseId) {
    throw new DomainError('FORBIDDEN', '无权访问其他公司的消息', { operation: 'chat.message.get' });
  }
  if (row.deletedAt) {
    throw new DomainError('NOT_FOUND', '消息已删除', { operation: 'chat.message.get' });
  }
  const [hydrated] = await hydrateMessages(db, [row]);
  return hydrated!;
}

export async function updateMessageCardPayload(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    messageId: string;
    cardPayload: Record<string, unknown>;
  },
): Promise<HydratedChatMessage> {
  const [updated] = await db
    .update(chatMessages)
    .set({ cardPayloadJson: input.cardPayload })
    .where(and(eq(chatMessages.id, input.messageId), eq(chatMessages.enterpriseId, input.enterpriseId)))
    .returning();
  if (!updated) {
    throw new DomainError('NOT_FOUND', '消息不存在', { operation: 'chat.card.update' });
  }
  const [hydrated] = await hydrateMessages(db, [updated]);
  return hydrated!;
}

/**
 * Atomically shallow-merges `patch` into an existing chat card payload in Postgres so
 * dynamic relay progress updates never clobber concurrent fields.
 */
export async function updateChatMessageCardPayload(
  db: AppDatabase,
  enterpriseId: string,
  messageId: string,
  patch: Record<string, unknown>,
): Promise<HydratedChatMessage> {
  const [updated] = await db
    .update(chatMessages)
    .set({
      cardPayloadJson: sql`coalesce(${chatMessages.cardPayloadJson}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
    })
    .where(and(eq(chatMessages.id, messageId), eq(chatMessages.enterpriseId, enterpriseId)))
    .returning();
  if (!updated) {
    throw new DomainError('NOT_FOUND', '消息不存在', { operation: 'chat.card.patch' });
  }
  const [hydrated] = await hydrateMessages(db, [updated]);
  return hydrated!;
}

/* --- Bi-directional Member Task Queue --- */

async function hydrateTasks(
  db: AppDatabase,
  rows: Array<typeof memberTasks.$inferSelect>,
): Promise<HydratedMemberTask[]> {
  if (rows.length === 0) return [];
  const userIds = [
    ...new Set(
      rows
        .flatMap((t) => [t.assignerUserId, t.assigneeUserId])
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const userRows =
    userIds.length > 0
      ? await db
          .select({ id: users.id, displayName: users.displayName })
          .from(users)
          .where(inArray(users.id, userIds))
      : [];
  const userNameMap = new Map(userRows.map((u) => [u.id, u.displayName]));

  return rows.map((row) => {
    const roleKey = row.assigneeRoleKey as AiRoleKey | null;
    const assigneeName =
      row.assigneeType === 'ai_role' && roleKey
        ? resolveAiRoleDisplayName(roleKey)
        : row.assigneeUserId
          ? (userNameMap.get(row.assigneeUserId) ?? '成员')
          : '未指派';
    return {
      id: row.id,
      enterpriseId: row.enterpriseId,
      title: row.title,
      description: row.description,
      status: row.status as MemberTaskStatus,
      priority: row.priority as MemberTaskPriority,
      assigneeType: row.assigneeType as MemberTaskAssigneeType,
      assigneeUserId: row.assigneeUserId,
      assigneeRoleKey: roleKey,
      assigneeName,
      assignerUserId: row.assignerUserId,
      assignerName: userNameMap.get(row.assignerUserId) ?? '成员',
      sourceRoomId: row.sourceRoomId,
      sourceMessageId: row.sourceMessageId,
      linkedCampaignId: row.linkedCampaignId,
      resultSummary: row.resultSummary,
      dueAt: row.dueAt ? row.dueAt.toISOString() : null,
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

function buildTaskCardPayload(task: HydratedMemberTask): Record<string, unknown> {
  return {
    taskId: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    assigneeType: task.assigneeType,
    assigneeUserId: task.assigneeUserId,
    assigneeRoleKey: task.assigneeRoleKey,
    assigneeName: task.assigneeName,
    assignerUserId: task.assignerUserId,
    assignerName: task.assignerName,
    linkedCampaignId: task.linkedCampaignId,
    resultSummary: task.resultSummary,
    dueAt: task.dueAt,
  };
}

export async function createMemberTask(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    assignerUserId: string;
    title: string;
    description?: string;
    priority?: MemberTaskPriority;
    assigneeType: MemberTaskAssigneeType;
    assigneeUserId?: string | null;
    assigneeRoleKey?: AiRoleKey | null;
    sourceRoomId?: string | null;
    linkedCampaignId?: string | null;
    dueAt?: string | null;
  },
): Promise<{ task: HydratedMemberTask; message: HydratedChatMessage | null }> {
  if (input.assigneeType === 'human') {
    if (!input.assigneeUserId) {
      throw new DomainError('VALIDATION_ERROR', '请选择指派的同事', { operation: 'chat.task.create' });
    }
    const [m] = await db
      .select({ id: enterpriseMemberships.id })
      .from(enterpriseMemberships)
      .where(
        and(
          eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
          eq(enterpriseMemberships.userId, input.assigneeUserId),
        ),
      );
    if (!m) {
      throw new DomainError('FORBIDDEN', '目标成员不属于当前公司', { operation: 'chat.task.create' });
    }
  } else if (!input.assigneeRoleKey || !(AI_ROLE_KEYS as readonly string[]).includes(input.assigneeRoleKey)) {
    throw new DomainError('VALIDATION_ERROR', '请选择有效的 AI 员工', { operation: 'chat.task.create' });
  }

  if (input.sourceRoomId) {
    await assertRoomAccess(db, input.enterpriseId, input.sourceRoomId, input.assignerUserId);
  }

  const [created] = await db
    .insert(memberTasks)
    .values({
      enterpriseId: input.enterpriseId,
      title: input.title.trim(),
      description: input.description?.trim() ?? '',
      status: 'todo',
      priority: input.priority ?? 'normal',
      assigneeType: input.assigneeType,
      assigneeUserId: input.assigneeType === 'human' ? input.assigneeUserId! : null,
      assigneeRoleKey: input.assigneeType === 'ai_role' ? input.assigneeRoleKey! : null,
      assignerUserId: input.assignerUserId,
      sourceRoomId: input.sourceRoomId ?? null,
      linkedCampaignId: input.linkedCampaignId ?? null,
      dueAt: input.dueAt ? new Date(input.dueAt) : null,
    })
    .returning();
  if (!created) {
    throw new DomainError('PERMANENT_FAILURE', '创建任务失败', { operation: 'chat.task.create' });
  }

  let [hydratedTask] = await hydrateTasks(db, [created]);
  let postedMessage: HydratedChatMessage | null = null;

  if (input.sourceRoomId) {
    const now = new Date();
    const mentions: ChatMentionEntry[] =
      hydratedTask!.assigneeType === 'human' && hydratedTask!.assigneeUserId
        ? [{ kind: 'human', id: hydratedTask!.assigneeUserId, label: hydratedTask!.assigneeName }]
        : hydratedTask!.assigneeRoleKey
          ? [{ kind: 'ai_role', id: hydratedTask!.assigneeRoleKey, label: hydratedTask!.assigneeName }]
          : [];
    const [msgRow] = await db
      .insert(chatMessages)
      .values({
        enterpriseId: input.enterpriseId,
        roomId: input.sourceRoomId,
        senderType: 'human',
        senderUserId: input.assignerUserId,
        content: `指派任务给 @${hydratedTask!.assigneeName}：${hydratedTask!.title}`,
        mentionsJson: mentions,
        cardType: 'task_assignment',
        cardPayloadJson: buildTaskCardPayload(hydratedTask!),
        linkedCampaignId: hydratedTask!.linkedCampaignId,
        createdAt: now,
      })
      .returning();

    if (msgRow) {
      await db
        .update(memberTasks)
        .set({ sourceMessageId: msgRow.id })
        .where(eq(memberTasks.id, created.id));
      await db
        .update(chatRooms)
        .set({ lastMessageAt: now })
        .where(eq(chatRooms.id, input.sourceRoomId));

      hydratedTask = { ...hydratedTask!, sourceMessageId: msgRow.id };
      const [hydratedMsg] = await hydrateMessages(db, [msgRow]);
      postedMessage = hydratedMsg ?? null;

      if (
        hydratedTask.assigneeType === 'human' &&
        hydratedTask.assigneeUserId &&
        hydratedTask.assigneeUserId !== input.assignerUserId
      ) {
        await db
          .insert(chatRoomMembers)
          .values({
            roomId: input.sourceRoomId,
            userId: hydratedTask.assigneeUserId,
            lastReadAt: new Date(0),
            mentionUnreadCount: 1,
          })
          .onConflictDoUpdate({
            target: [chatRoomMembers.roomId, chatRoomMembers.userId],
            set: { mentionUnreadCount: sql`${chatRoomMembers.mentionUnreadCount} + 1` },
          });
      }
    }
  }

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.assignerUserId,
    action: 'chat.task_created',
    targetType: 'member_task',
    targetId: created.id,
    outcome: 'allowed',
    metadata: {
      assigneeType: input.assigneeType,
      assigneeUserId: input.assigneeUserId ?? null,
      assigneeRoleKey: input.assigneeRoleKey ?? null,
      priority: input.priority ?? 'normal',
    },
  });

  return { task: hydratedTask!, message: postedMessage };
}

export async function updateMemberTask(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    taskId: string;
    actorUserId: string;
    actorRole: MembershipRole | string;
    isSystemAiUpdate?: boolean;
    status?: MemberTaskStatus;
    title?: string;
    description?: string;
    priority?: MemberTaskPriority;
    assigneeType?: MemberTaskAssigneeType;
    assigneeUserId?: string | null;
    assigneeRoleKey?: AiRoleKey | null;
    dueAt?: string | null;
    resultSummary?: string | null;
  },
): Promise<{ task: HydratedMemberTask; updatedMessage: HydratedChatMessage | null }> {
  const [existing] = await db.select().from(memberTasks).where(eq(memberTasks.id, input.taskId));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '任务不存在', { operation: 'chat.task.update' });
  }
  if (existing.enterpriseId !== input.enterpriseId) {
    throw new DomainError('FORBIDDEN', '无权操作其他公司的任务', { operation: 'chat.task.update' });
  }

  const isParticipant =
    existing.assignerUserId === input.actorUserId ||
    existing.assigneeUserId === input.actorUserId ||
    input.actorRole === 'owner' ||
    input.actorRole === 'admin' ||
    Boolean(input.isSystemAiUpdate);
  if (!isParticipant) {
    throw new DomainError('FORBIDDEN', '只有派发人、执行人或公司负责人可以更新该任务', {
      operation: 'chat.task.update',
    });
  }

  const nextStatus = input.status ?? (existing.status as MemberTaskStatus);
  const patch: Partial<typeof memberTasks.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (input.status !== undefined) {
    patch.status = nextStatus;
    patch.completedAt = nextStatus === 'done' ? new Date() : nextStatus === 'todo' || nextStatus === 'in_progress' ? null : existing.completedAt;
  }
  if (input.title !== undefined) patch.title = input.title.trim();
  if (input.description !== undefined) patch.description = input.description.trim();
  if (input.priority !== undefined) patch.priority = input.priority;
  if (input.resultSummary !== undefined) patch.resultSummary = input.resultSummary;
  if (input.dueAt !== undefined) patch.dueAt = input.dueAt ? new Date(input.dueAt) : null;

  const isReassigning =
    input.assigneeType !== undefined ||
    input.assigneeUserId !== undefined ||
    input.assigneeRoleKey !== undefined;
  if (isReassigning) {
    const nextAssigneeType = input.assigneeType ?? (existing.assigneeType as MemberTaskAssigneeType);
    if (nextAssigneeType === 'human') {
      const targetUserId =
        input.assigneeUserId !== undefined ? input.assigneeUserId : existing.assigneeUserId;
      if (!targetUserId) {
        throw new DomainError('VALIDATION_ERROR', '请选择指派的同事', {
          operation: 'chat.task.update',
          field: 'assigneeUserId',
        });
      }
      const [m] = await db
        .select({ id: enterpriseMemberships.id })
        .from(enterpriseMemberships)
        .where(
          and(
            eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
            eq(enterpriseMemberships.userId, targetUserId),
          ),
        );
      if (!m) {
        throw new DomainError('FORBIDDEN', '目标成员不属于当前公司', {
          operation: 'chat.task.update',
        });
      }
      patch.assigneeType = 'human';
      patch.assigneeUserId = targetUserId;
      patch.assigneeRoleKey = null;
    } else {
      const targetRoleKey =
        input.assigneeRoleKey !== undefined
          ? input.assigneeRoleKey
          : (existing.assigneeRoleKey as AiRoleKey | null);
      if (!targetRoleKey || !(AI_ROLE_KEYS as readonly string[]).includes(targetRoleKey)) {
        throw new DomainError('VALIDATION_ERROR', '请选择有效的 AI 员工', {
          operation: 'chat.task.update',
          field: 'assigneeRoleKey',
        });
      }
      patch.assigneeType = 'ai_role';
      patch.assigneeUserId = null;
      patch.assigneeRoleKey = targetRoleKey;
    }
  }

  const [updated] = await db
    .update(memberTasks)
    .set(patch)
    .where(and(eq(memberTasks.id, input.taskId), eq(memberTasks.enterpriseId, input.enterpriseId)))
    .returning();
  if (!updated) {
    throw new DomainError('PERMANENT_FAILURE', '更新任务失败', { operation: 'chat.task.update' });
  }

  const [hydratedTask] = await hydrateTasks(db, [updated]);
  let updatedMessage: HydratedChatMessage | null = null;
  if (updated.sourceMessageId) {
    updatedMessage = await updateMessageCardPayload(db, {
      enterpriseId: input.enterpriseId,
      messageId: updated.sourceMessageId,
      cardPayload: buildTaskCardPayload(hydratedTask!),
    });
  }

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: input.isSystemAiUpdate ? 'system' : 'user',
    actorId: input.isSystemAiUpdate ? (existing.assigneeRoleKey ?? 'ai_role') : input.actorUserId,
    action: 'chat.task_updated',
    targetType: 'member_task',
    targetId: updated.id,
    outcome: 'allowed',
    metadata: { status: nextStatus, reassigned: isReassigning },
  });

  return { task: hydratedTask!, updatedMessage };
}

export async function deleteMemberTask(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    taskId: string;
    userId: string;
    role: MembershipRole | string;
  },
): Promise<{ id: string; sourceRoomId: string | null; sourceMessageId: string | null }> {
  const [existing] = await db
    .select()
    .from(memberTasks)
    .where(and(eq(memberTasks.id, input.taskId), eq(memberTasks.enterpriseId, input.enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '任务不存在', { operation: 'chat.task.delete' });
  }

  const canDelete =
    existing.assignerUserId === input.userId ||
    existing.assigneeUserId === input.userId ||
    input.role === 'owner' ||
    input.role === 'admin';
  if (!canDelete) {
    throw new DomainError('FORBIDDEN', '只有派发人、执行人或公司负责人/管理员可以删除该任务', {
      operation: 'chat.task.delete',
    });
  }

  await db
    .delete(memberTasks)
    .where(and(eq(memberTasks.id, input.taskId), eq(memberTasks.enterpriseId, input.enterpriseId)));

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.userId,
    action: 'chat.task_deleted',
    targetType: 'member_task',
    targetId: existing.id,
    outcome: 'allowed',
    metadata: { title: existing.title },
  });

  return {
    id: existing.id,
    sourceRoomId: existing.sourceRoomId,
    sourceMessageId: existing.sourceMessageId,
  };
}

export async function listMemberTaskQueue(
  db: AppDatabase,
  enterpriseId: string,
  userId: string,
) {
  const [taskRows, campRows] = await Promise.all([
    db
      .select()
      .from(memberTasks)
      .where(
        and(
          eq(memberTasks.enterpriseId, enterpriseId),
          or(
            eq(memberTasks.assigneeUserId, userId),
            eq(memberTasks.assignerUserId, userId),
          ),
        ),
      )
      .orderBy(desc(memberTasks.createdAt)),
    db
      .select({
        id: campaigns.id,
        slug: campaigns.slug,
        title: campaigns.title,
        status: campaigns.status,
        channel: campaigns.channel,
        assigneeUserId: campaigns.assigneeUserId,
        reviewerUserId: campaigns.reviewerUserId,
        createdByUserId: campaigns.createdByUserId,
        assignmentAlert: campaigns.assignmentAlert,
        updatedAt: campaigns.updatedAt,
      })
      .from(campaigns)
      .where(
        and(
          eq(campaigns.enterpriseId, enterpriseId),
          isNull(campaigns.archivedAt),
          or(
            eq(campaigns.assigneeUserId, userId),
            eq(campaigns.reviewerUserId, userId),
            eq(campaigns.createdByUserId, userId),
            sql`${campaigns.assignmentAlert} is not null`,
          ),
        ),
      )
      .orderBy(desc(campaigns.updatedAt)),
  ]);

  const campUserIds = [
    ...new Set(
      campRows
        .flatMap((c) => [c.assigneeUserId, c.reviewerUserId, c.createdByUserId])
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const [hydratedTasks, campUserRows] = await Promise.all([
    hydrateTasks(db, taskRows),
    campUserIds.length > 0
      ? db
          .select({ id: users.id, displayName: users.displayName })
          .from(users)
          .where(inArray(users.id, campUserIds))
      : Promise.resolve([]),
  ]);

  const userNameMap = new Map(campUserRows.map((u) => [u.id, u.displayName]));
  const mapCamp = (c: (typeof campRows)[number]) => ({
    id: c.id,
    slug: c.slug,
    title: c.title,
    status: c.status,
    channel: c.channel,
    assigneeUserId: c.assigneeUserId,
    assigneeName: c.assigneeUserId ? (userNameMap.get(c.assigneeUserId) ?? null) : null,
    reviewerUserId: c.reviewerUserId,
    reviewerName: c.reviewerUserId ? (userNameMap.get(c.reviewerUserId) ?? null) : null,
    createdByUserId: c.createdByUserId,
    createdByName: userNameMap.get(c.createdByUserId) ?? null,
    assignmentAlert: c.assignmentAlert,
    updatedAt: c.updatedAt.toISOString(),
  });

  const assignedToMeTasks = hydratedTasks.filter(
    (t) => t.assigneeType === 'human' && t.assigneeUserId === userId,
  );
  const assignedByMeTasks = hydratedTasks.filter(
    (t) =>
      t.assignerUserId === userId &&
      (t.assigneeType === 'ai_role' || t.assigneeUserId !== userId),
  );

  const assignedToMeCampaigns = campRows
    .filter((c) => c.assigneeUserId === userId)
    .map(mapCamp);
  const reviewByMeCampaigns = campRows
    .filter((c) => c.reviewerUserId === userId)
    .map(mapCamp);
  const assignedByMeCampaigns = campRows
    .filter(
      (c) =>
        c.createdByUserId === userId &&
        ((c.assigneeUserId !== null && c.assigneeUserId !== userId) ||
          c.reviewerUserId !== null),
    )
    .map(mapCamp);
  const needsReassignCampaigns = campRows
    .filter((c) => Boolean(c.assignmentAlert))
    .map(mapCamp);

  const pendingAssignedToMe =
    assignedToMeTasks.filter((t) => t.status === 'todo' || t.status === 'in_progress').length +
    assignedToMeCampaigns.filter((c) => c.status !== 'published' && c.status !== 'failed').length;
  const pendingReviewByMe = reviewByMeCampaigns.filter(
    (c) => c.status === 'in_review' || c.status === 'revision_required',
  ).length;
  const pendingAssignedByMe =
    assignedByMeTasks.filter((t) => t.status === 'todo' || t.status === 'in_progress').length +
    assignedByMeCampaigns.filter((c) => c.status !== 'published' && c.status !== 'failed').length;

  return {
    assignedToMe: { tasks: assignedToMeTasks, campaigns: assignedToMeCampaigns },
    reviewByMe: { campaigns: reviewByMeCampaigns },
    assignedByMe: { tasks: assignedByMeTasks, campaigns: assignedByMeCampaigns },
    needsReassign: { campaigns: needsReassignCampaigns },
    counts: {
      assignedToMe: pendingAssignedToMe,
      reviewByMe: pendingReviewByMe,
      assignedByMe: pendingAssignedByMe,
      needsReassign: needsReassignCampaigns.length,
      totalPending: pendingAssignedToMe + pendingReviewByMe + needsReassignCampaigns.length,
    },
  };
}

export async function getMemberTaskByMessageId(
  db: AppDatabase,
  enterpriseId: string,
  messageId: string,
) {
  const [task] = await db
    .select()
    .from(memberTasks)
    .where(and(eq(memberTasks.enterpriseId, enterpriseId), eq(memberTasks.sourceMessageId, messageId)));
  return task ?? null;
}

export async function findLatestOrLinkedCampaign(
  db: AppDatabase,
  enterpriseId: string,
  campaignId?: string | null,
) {
  if (campaignId) {
    const [camp] = await db
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.enterpriseId, enterpriseId), eq(campaigns.id, campaignId)));
    if (camp) return camp;
  }
  const [latest] = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.enterpriseId, enterpriseId), isNull(campaigns.assignmentAlert)))
    .orderBy(desc(campaigns.updatedAt))
    .limit(1);
  return latest ?? null;
}

const RESOLVED_CONFIRM_STATUSES = new Set(['confirmed', 'cancelled', 'superseded', 'completed', 'skipped']);

function isRoomVisibleToUser(room: { kind: string; dmPairKey: string | null }, userId: string): boolean {
  if (room.kind === 'channel' || room.kind === 'campaign_room') return true;
  if (room.kind === 'dm_ai') {
    return Boolean(room.dmPairKey && room.dmPairKey.startsWith(`dm_ai:${userId}:`));
  }
  if (room.kind === 'dm_human') {
    return Boolean(room.dmPairKey && room.dmPairKey.slice('dm_human:'.length).split(':').includes(userId));
  }
  return false;
}

/**
 * REQ-043 unified 4-bucket「待我处理」inbox powering the left sidebar badge.
 * Pure DB aggregation (zero LLM calls), strictly scoped to `enterpriseId` and caller access.
 */
export async function getUnifiedActionInbox(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    role: MembershipRole | string;
    permissions: readonly EnterprisePermission[];
    dualReviewEnabled: boolean;
  },
): Promise<UnifiedInboxResponse> {
  const canReview = input.role === 'owner' || input.permissions.includes('campaign:review');
  const canManageChannels = input.role === 'owner' || input.permissions.includes('channels:manage');

  const [
    [memberCountRow],
    [entRow],
    roomRows,
    confirmMsgRows,
    pendingGateRows,
    openCampaignRows,
    openTaskRows,
  ] = await Promise.all([
    db
      .select({ total: count() })
      .from(enterpriseMemberships)
      .where(eq(enterpriseMemberships.enterpriseId, input.enterpriseId)),
    db
      .select({ defaultHandoffJson: enterprises.defaultHandoffJson })
      .from(enterprises)
      .where(eq(enterprises.id, input.enterpriseId)),
    db
      .select({
        id: chatRooms.id,
        kind: chatRooms.kind,
        slug: chatRooms.slug,
        dmPairKey: chatRooms.dmPairKey,
      })
      .from(chatRooms)
      .where(and(eq(chatRooms.enterpriseId, input.enterpriseId), isNull(chatRooms.archivedAt))),
    db
      .select({
        id: chatMessages.id,
        roomId: chatMessages.roomId,
        cardType: chatMessages.cardType,
        cardPayloadJson: chatMessages.cardPayloadJson,
        linkedCampaignId: chatMessages.linkedCampaignId,
        content: chatMessages.content,
        createdAt: chatMessages.createdAt,
      })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.enterpriseId, input.enterpriseId),
          isNull(chatMessages.deletedAt),
          inArray(chatMessages.cardType, ['positioning_confirm', 'video_storyboard_confirm']),
        ),
      )
      .orderBy(desc(chatMessages.createdAt))
      .limit(80),
    db
      .select({
        id: dshConfirmationGates.id,
        threadId: dshConfirmationGates.threadId,
        requestedByUserId: dshConfirmationGates.requestedByUserId,
        actionType: dshConfirmationGates.actionType,
        title: dshConfirmationGates.title,
        summary: dshConfirmationGates.summary,
        payloadJson: dshConfirmationGates.payloadJson,
        status: dshConfirmationGates.status,
        createdAt: dshConfirmationGates.createdAt,
      })
      .from(dshConfirmationGates)
      .where(
        and(
          eq(dshConfirmationGates.enterpriseId, input.enterpriseId),
          eq(dshConfirmationGates.status, 'pending'),
        ),
      )
      .orderBy(desc(dshConfirmationGates.createdAt))
      .limit(50),
    db
      .select({
        id: campaigns.id,
        title: campaigns.title,
        status: campaigns.status,
        channel: campaigns.channel,
        contentFormat: campaigns.contentFormat,
        assigneeUserId: campaigns.assigneeUserId,
        reviewerUserId: campaigns.reviewerUserId,
        createdByUserId: campaigns.createdByUserId,
        updatedAt: campaigns.updatedAt,
      })
      .from(campaigns)
      .where(
        and(
          eq(campaigns.enterpriseId, input.enterpriseId),
          isNull(campaigns.archivedAt),
          inArray(campaigns.status, ['in_review', 'revision_required', 'approved', 'exported']),
        ),
      )
      .orderBy(desc(campaigns.updatedAt)),
    db
      .select()
      .from(memberTasks)
      .where(
        and(
          eq(memberTasks.enterpriseId, input.enterpriseId),
          eq(memberTasks.assigneeType, 'human'),
          eq(memberTasks.assigneeUserId, input.userId),
          inArray(memberTasks.status, ['todo', 'in_progress']),
        ),
      )
      .orderBy(desc(memberTasks.createdAt)),
  ]);

  const formalMemberCount = Number(memberCountRow?.total ?? 1);
  const defaultHandoff = entRow?.defaultHandoffJson ?? null;
  const roomById = new Map(roomRows.map((r) => [r.id, r]));
  const hqRoom = roomRows.find((r) => r.slug === 'marketing-hq') ?? null;

  const openCampaignIds = openCampaignRows.map((c) => c.id);
  const reviewCardRows =
    openCampaignIds.length > 0
      ? await db
          .select({
            id: chatMessages.id,
            roomId: chatMessages.roomId,
            linkedCampaignId: chatMessages.linkedCampaignId,
          })
          .from(chatMessages)
          .where(
            and(
              eq(chatMessages.enterpriseId, input.enterpriseId),
              isNull(chatMessages.deletedAt),
              eq(chatMessages.cardType, 'review_request'),
              inArray(chatMessages.linkedCampaignId, openCampaignIds),
            ),
          )
          .orderBy(desc(chatMessages.createdAt))
      : [];

  const latestReviewCardByCampaign = new Map<string, { id: string; roomId: string }>();
  for (const card of reviewCardRows) {
    if (!card.linkedCampaignId || latestReviewCardByCampaign.has(card.linkedCampaignId)) continue;
    latestReviewCardByCampaign.set(card.linkedCampaignId, { id: card.id, roomId: card.roomId });
  }

  // 1) pending_confirm: unresolved positioning_confirm / video_storyboard_confirm cards + pending L3 gates
  const pendingConfirm: UnifiedInboxItem[] = [];
  const gateThreadIds = [
    ...new Set(
      pendingGateRows
        .map((g) => g.threadId)
        .filter((v): v is string => typeof v === 'string' && v.length > 0),
    ),
  ];
  const gateThreadMap = new Map<string, { visibility: string; ownerUserId: string | null }>();
  if (gateThreadIds.length > 0) {
    const tRows = await db
      .select({
        id: dshChatSessionBindings.id,
        visibility: dshChatSessionBindings.visibility,
        ownerUserId: dshChatSessionBindings.ownerUserId,
      })
      .from(dshChatSessionBindings)
      .where(
        and(
          eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
          inArray(dshChatSessionBindings.id, gateThreadIds),
        ),
      );
    for (const t of tRows) {
      gateThreadMap.set(t.id, { visibility: t.visibility, ownerUserId: t.ownerUserId });
    }
  }
  for (const gate of pendingGateRows) {
    const thread = gate.threadId ? gateThreadMap.get(gate.threadId) : undefined;
    const isVisible =
      input.role === 'owner' ||
      thread?.visibility === 'team' ||
      thread?.ownerUserId === input.userId ||
      gate.requestedByUserId === input.userId;
    if (!isVisible) continue;
    const payload = (gate.payloadJson ?? {}) as Record<string, unknown>;
    pendingConfirm.push({
      id: `gate:${gate.id}`,
      category: 'pending_confirm',
      title: gate.title,
      subtitle: gate.summary || '待人工确认执行',
      roomId: null,
      messageId: null,
      campaignId: typeof payload.campaignId === 'string' ? payload.campaignId : null,
      linkedThreadId: gate.threadId,
      status: gate.status,
      channel: typeof payload.channel === 'string' ? payload.channel : null,
      createdAt: gate.createdAt.toISOString(),
    });
  }
  for (const msg of confirmMsgRows) {
    const room = roomById.get(msg.roomId);
    if (!room || !isRoomVisibleToUser(room, input.userId)) continue;
    const payload = (msg.cardPayloadJson ?? {}) as Record<string, unknown>;
    const status = typeof payload.status === 'string' ? payload.status : 'pending';
    if (RESOLVED_CONFIRM_STATUSES.has(status)) continue;

    const ownerUserId =
      typeof payload.ownerUserId === 'string'
        ? payload.ownerUserId
        : typeof payload.initiatorUserId === 'string'
          ? payload.initiatorUserId
          : null;
    if (
      ownerUserId &&
      ownerUserId !== input.userId &&
      input.role !== 'owner' &&
      input.role !== 'admin'
    ) {
      continue;
    }

    const isStoryboard = msg.cardType === 'video_storyboard_confirm';
    const rawTitle =
      typeof payload.title === 'string' && payload.title.trim()
        ? payload.title.trim()
        : typeof payload.recommendedTitle === 'string' && payload.recommendedTitle.trim()
          ? payload.recommendedTitle.trim()
          : typeof payload.goal === 'string' && payload.goal.trim()
            ? payload.goal.trim()
            : isStoryboard
              ? '待确认短视频分镜'
              : '待确认定位与选题';

    pendingConfirm.push({
      id: `confirm:${msg.id}`,
      category: 'pending_confirm',
      title: rawTitle,
      subtitle: isStoryboard ? '确认分镜脚本与配音来源后自动合成 MP4' : '确认受众与切入角后进入创作接力',
      roomId: msg.roomId,
      messageId: msg.id,
      campaignId: msg.linkedCampaignId,
      status,
      channel: typeof payload.channel === 'string' ? payload.channel : null,
      createdAt: msg.createdAt.toISOString(),
    });
  }

  // 2) pending_review & 3) pending_publish
  const pendingReview: UnifiedInboxItem[] = [];
  const pendingPublish: UnifiedInboxItem[] = [];

  for (const camp of openCampaignRows) {
    const targetCard = latestReviewCardByCampaign.get(camp.id);
    const jumpRoomId = targetCard?.roomId ?? hqRoom?.id ?? null;
    const jumpMessageId = targetCard?.id ?? null;

    if (camp.status === 'in_review' || camp.status === 'revision_required') {
      if (!canReview) continue;
      const effectiveReviewer =
        camp.reviewerUserId ?? (formalMemberCount >= 2 ? (defaultHandoff?.defaultReviewerUserId ?? null) : null);
      const auth = evaluateHumanReviewAuthority({
        callerUserId: input.userId,
        callerRole: input.role,
        reviewerUserId: effectiveReviewer,
        createdByUserId: camp.createdByUserId,
        assigneeUserId: camp.assigneeUserId,
        decision: 'approved',
        dualReviewEnabled: input.dualReviewEnabled,
        formalMemberCount,
      });
      if (!auth.ok) continue;
      pendingReview.push({
        id: `review:${camp.id}`,
        category: 'pending_review',
        title: camp.title,
        subtitle: formalMemberCount <= 1 ? '红线体检完成后可一步确认解锁发布包' : '待独立人工审校把关',
        roomId: jumpRoomId,
        messageId: jumpMessageId,
        campaignId: camp.id,
        status: camp.status,
        channel: camp.channel,
        createdAt: camp.updatedAt.toISOString(),
      });
      continue;
    }

    if (camp.status === 'approved' || camp.status === 'exported') {
      const channelKey = (camp.contentFormat || camp.channel || '').trim().toLowerCase();
      const mappedPublisher =
        defaultHandoff?.defaultPublisherByPlatform?.[channelKey] ??
        defaultHandoff?.defaultPublisherByPlatform?.[camp.channel.trim().toLowerCase()] ??
        null;
      const isResponsible = mappedPublisher
        ? mappedPublisher === input.userId || input.role === 'owner'
        : camp.assigneeUserId === input.userId ||
          camp.createdByUserId === input.userId ||
          canManageChannels ||
          canReview;
      if (!isResponsible) continue;

      pendingPublish.push({
        id: `publish:${camp.id}`,
        category: 'pending_publish',
        title: camp.title,
        subtitle: '发布包已就绪 · 待外发并回填作品链接',
        roomId: jumpRoomId,
        messageId: jumpMessageId,
        campaignId: camp.id,
        status: camp.status,
        channel: camp.channel,
        createdAt: camp.updatedAt.toISOString(),
      });
    }
  }

  // 4) assigned_task: open member_tasks assigned to current user
  const assignedTask: UnifiedInboxItem[] = openTaskRows.map((task) => ({
    id: `task:${task.id}`,
    category: 'assigned_task',
    title: task.title,
    subtitle: task.description ? task.description.slice(0, 64) : '协作派单待处理',
    roomId: task.sourceRoomId ?? hqRoom?.id ?? null,
    messageId: task.sourceMessageId,
    campaignId: task.linkedCampaignId,
    taskId: task.id,
    status: task.status,
    createdAt: task.createdAt.toISOString(),
  }));

  const items = [...pendingConfirm, ...pendingReview, ...pendingPublish, ...assignedTask];
  const counts = {
    pendingConfirm: pendingConfirm.length,
    pendingReview: pendingReview.length,
    pendingPublish: pendingPublish.length,
    assignedTask: assignedTask.length,
    totalPending: items.length,
  };

  return {
    items,
    buckets: { pendingConfirm, pendingReview, pendingPublish, assignedTask },
    counts,
    formalMemberCount,
  };
}
