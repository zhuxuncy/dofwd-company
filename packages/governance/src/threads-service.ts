import { DomainError, type MembershipRole } from '@dofwd-company/contracts';
import {
  campaigns,
  dshChatSessionBindings,
  users,
  videoProjects,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';

export type TaskThreadVisibility = 'private' | 'team';

export interface TaskThreadLinkedCampaign {
  id: string;
  title: string;
  status: string;
  revisionNo: number;
  contentFormat: string | null;
  channel: string;
}

export interface TaskThreadLinkedVideoProject {
  id: string;
  title: string;
  format: string;
}

export interface TaskThreadView {
  id: string;
  enterpriseId: string;
  dshSessionId: string;
  roleKey: string;
  title: string;
  visibility: TaskThreadVisibility;
  ownerUserId: string | null;
  ownerDisplayName: string | null;
  lastActorUserId: string | null;
  linkedCampaignId: string | null;
  linkedCampaign: TaskThreadLinkedCampaign | null;
  linkedVideoProjectId: string | null;
  linkedVideoProject: TaskThreadLinkedVideoProject | null;
  pinnedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function normalizeVisibility(raw: string | null | undefined): TaskThreadVisibility {
  return raw === 'team' ? 'team' : 'private';
}

function normalizeTitle(raw: string | null | undefined): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '新对话';
  return [...cleaned].slice(0, 80).join('');
}

async function hydrateThreads(
  db: AppDatabase,
  enterpriseId: string,
  rows: Array<typeof dshChatSessionBindings.$inferSelect>,
): Promise<TaskThreadView[]> {
  if (rows.length === 0) return [];

  const ownerIds = [...new Set(rows.map((r) => r.ownerUserId).filter((v): v is string => Boolean(v)))];
  const campaignIds = [...new Set(rows.map((r) => r.linkedCampaignId).filter((v): v is string => Boolean(v)))];
  const videoIds = [...new Set(rows.map((r) => r.linkedVideoProjectId).filter((v): v is string => Boolean(v)))];

  const [ownerRows, campRows, vpRows] = await Promise.all([
    ownerIds.length > 0
      ? db
          .select({ id: users.id, displayName: users.displayName })
          .from(users)
          .where(inArray(users.id, ownerIds))
      : Promise.resolve([]),
    campaignIds.length > 0
      ? db
          .select({
            id: campaigns.id,
            title: campaigns.title,
            status: campaigns.status,
            revisionNo: campaigns.revisionNo,
            contentFormat: campaigns.contentFormat,
            channel: campaigns.channel,
          })
          .from(campaigns)
          .where(and(eq(campaigns.enterpriseId, enterpriseId), inArray(campaigns.id, campaignIds)))
      : Promise.resolve([]),
    videoIds.length > 0
      ? db
          .select({
            id: videoProjects.id,
            title: videoProjects.title,
            format: videoProjects.format,
          })
          .from(videoProjects)
          .where(and(eq(videoProjects.enterpriseId, enterpriseId), inArray(videoProjects.id, videoIds)))
      : Promise.resolve([]),
  ]);

  const ownerMap = new Map(ownerRows.map((u) => [u.id, u.displayName]));
  const campMap = new Map(campRows.map((c) => [c.id, c]));
  const vpMap = new Map(vpRows.map((v) => [v.id, v]));

  return rows.map((row) => ({
    id: row.id,
    enterpriseId: row.enterpriseId,
    dshSessionId: row.dshSessionId,
    roleKey: row.roleKey,
    title: row.title?.trim() || row.topicLabel?.trim() || '新对话',
    visibility: normalizeVisibility(row.visibility),
    ownerUserId: row.ownerUserId,
    ownerDisplayName: row.ownerUserId ? (ownerMap.get(row.ownerUserId) ?? null) : null,
    lastActorUserId: row.lastActorUserId,
    linkedCampaignId: row.linkedCampaignId,
    linkedCampaign: row.linkedCampaignId ? (campMap.get(row.linkedCampaignId) ?? null) : null,
    linkedVideoProjectId: row.linkedVideoProjectId,
    linkedVideoProject: row.linkedVideoProjectId ? (vpMap.get(row.linkedVideoProjectId) ?? null) : null,
    pinnedAt: row.pinnedAt ? row.pinnedAt.toISOString() : null,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

function canViewThread(
  row: { visibility: string; ownerUserId: string | null },
  viewerUserId: string,
  viewerRole: MembershipRole,
): boolean {
  if (viewerRole === 'owner') return true;
  if (normalizeVisibility(row.visibility) === 'team') return true;
  return Boolean(row.ownerUserId && row.ownerUserId === viewerUserId);
}

export async function listTaskThreads(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    viewerUserId: string;
    viewerRole: MembershipRole;
    visibility?: TaskThreadVisibility;
    includeArchived?: boolean;
    q?: string;
    linkedCampaignId?: string;
  },
): Promise<TaskThreadView[]> {
  const conditions = [
    eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
    eq(dshChatSessionBindings.roomKind, 'thread'),
  ];
  if (!input.includeArchived) {
    conditions.push(isNull(dshChatSessionBindings.archivedAt));
  }
  if (input.visibility) {
    conditions.push(eq(dshChatSessionBindings.visibility, input.visibility));
  }
  if (input.linkedCampaignId) {
    conditions.push(eq(dshChatSessionBindings.linkedCampaignId, input.linkedCampaignId));
  }
  if (input.viewerRole !== 'owner') {
    conditions.push(
      or(
        eq(dshChatSessionBindings.visibility, 'team'),
        eq(dshChatSessionBindings.ownerUserId, input.viewerUserId),
      )!,
    );
  }

  const rows = await db
    .select()
    .from(dshChatSessionBindings)
    .where(and(...conditions))
    .orderBy(desc(dshChatSessionBindings.pinnedAt), desc(dshChatSessionBindings.updatedAt))
    .limit(200);

  const hydrated = await hydrateThreads(db, input.enterpriseId, rows);
  const query = input.q?.trim().toLowerCase();
  if (!query) return hydrated;
  return hydrated.filter(
    (item) =>
      item.title.toLowerCase().includes(query) ||
      (item.linkedCampaign?.title.toLowerCase().includes(query) ?? false) ||
      (item.linkedVideoProject?.title.toLowerCase().includes(query) ?? false),
  );
}

export async function createTaskThread(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    dshSessionId: string;
    title?: string;
    visibility?: TaskThreadVisibility;
    linkedCampaignId?: string | null;
    linkedVideoProjectId?: string | null;
  },
): Promise<TaskThreadView> {
  const cleanSid = input.dshSessionId.trim();
  if (!cleanSid) {
    throw new DomainError('VALIDATION_ERROR', '缺少有效的 DSH 会话标识', {
      operation: 'threads.create',
      field: 'dshSessionId',
    });
  }
  const title = normalizeTitle(input.title);
  const visibility: TaskThreadVisibility = input.visibility === 'team' ? 'team' : 'private';

  if (input.linkedCampaignId) {
    const [camp] = await db
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(and(eq(campaigns.id, input.linkedCampaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .limit(1);
    if (!camp) {
      throw new DomainError('NOT_FOUND', '关联的推广活动不存在', {
        operation: 'threads.create',
        field: 'linkedCampaignId',
      });
    }
  }

  if (input.linkedVideoProjectId) {
    const [vp] = await db
      .select({ id: videoProjects.id })
      .from(videoProjects)
      .where(and(eq(videoProjects.id, input.linkedVideoProjectId), eq(videoProjects.enterpriseId, input.enterpriseId)))
      .limit(1);
    if (!vp) {
      throw new DomainError('NOT_FOUND', '关联的视频项目不存在', {
        operation: 'threads.create',
        field: 'linkedVideoProjectId',
      });
    }
  }

  const now = new Date();
  const [inserted] = await db
    .insert(dshChatSessionBindings)
    .values({
      enterpriseId: input.enterpriseId,
      roomId: null,
      roomKind: 'thread',
      roleKey: 'coordinator',
      ownerUserId: input.userId,
      lastActorUserId: input.userId,
      dshSessionId: cleanSid,
      status: 'active',
      sequenceNo: 1,
      topicLabel: title,
      title,
      visibility,
      linkedCampaignId: input.linkedCampaignId ?? null,
      linkedVideoProjectId: input.linkedVideoProjectId ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const [hydrated] = await hydrateThreads(db, input.enterpriseId, [inserted!]);
  return hydrated!;
}

export async function getTaskThreadById(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    threadId: string;
    viewerUserId: string;
    viewerRole: MembershipRole;
  },
): Promise<TaskThreadView> {
  const [row] = await db
    .select()
    .from(dshChatSessionBindings)
    .where(
      and(
        eq(dshChatSessionBindings.id, input.threadId),
        eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
      ),
    )
    .limit(1);

  if (!row) {
    throw new DomainError('NOT_FOUND', '任务线程不存在', { operation: 'threads.get' });
  }
  if (!canViewThread(row, input.viewerUserId, input.viewerRole)) {
    throw new DomainError('FORBIDDEN', '无权访问其他成员的私有任务线程', {
      operation: 'threads.get',
    });
  }
  const [hydrated] = await hydrateThreads(db, input.enterpriseId, [row]);
  return hydrated!;
}

export async function updateTaskThread(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    threadId: string;
    actorUserId: string;
    actorRole: MembershipRole;
    patch: {
      title?: string;
      visibility?: TaskThreadVisibility;
      pinned?: boolean;
      archived?: boolean;
      linkedCampaignId?: string | null;
      linkedVideoProjectId?: string | null;
    };
  },
): Promise<TaskThreadView> {
  const [existing] = await db
    .select()
    .from(dshChatSessionBindings)
    .where(
      and(
        eq(dshChatSessionBindings.id, input.threadId),
        eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new DomainError('NOT_FOUND', '任务线程不存在', { operation: 'threads.update' });
  }

  const isOwnerOrAdmin = input.actorRole === 'owner' || input.actorRole === 'admin';
  const isCreator = existing.ownerUserId === input.actorUserId;
  if (!isCreator && !isOwnerOrAdmin) {
    throw new DomainError('FORBIDDEN', '仅线程创建人、负责人或管理员可修改线程设置', {
      operation: 'threads.update',
    });
  }

  if (input.patch.linkedCampaignId) {
    const [camp] = await db
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(
        and(eq(campaigns.id, input.patch.linkedCampaignId), eq(campaigns.enterpriseId, input.enterpriseId)),
      )
      .limit(1);
    if (!camp) {
      throw new DomainError('NOT_FOUND', '关联的推广活动不存在', {
        operation: 'threads.update',
        field: 'linkedCampaignId',
      });
    }
  }
  if (input.patch.linkedVideoProjectId) {
    const [vp] = await db
      .select({ id: videoProjects.id })
      .from(videoProjects)
      .where(
        and(
          eq(videoProjects.id, input.patch.linkedVideoProjectId),
          eq(videoProjects.enterpriseId, input.enterpriseId),
        ),
      )
      .limit(1);
    if (!vp) {
      throw new DomainError('NOT_FOUND', '关联的视频项目不存在', {
        operation: 'threads.update',
        field: 'linkedVideoProjectId',
      });
    }
  }

  const now = new Date();
  const updates: Partial<typeof dshChatSessionBindings.$inferInsert> = {
    updatedAt: now,
  };
  if (input.patch.title !== undefined) {
    const cleanTitle = normalizeTitle(input.patch.title);
    updates.title = cleanTitle;
    updates.topicLabel = cleanTitle;
  }
  if (input.patch.visibility !== undefined) {
    updates.visibility = input.patch.visibility;
  }
  if (input.patch.pinned !== undefined) {
    updates.pinnedAt = input.patch.pinned ? now : null;
  }
  if (input.patch.archived !== undefined) {
    updates.archivedAt = input.patch.archived ? now : null;
  }
  if (input.patch.linkedCampaignId !== undefined) {
    updates.linkedCampaignId = input.patch.linkedCampaignId;
  }
  if (input.patch.linkedVideoProjectId !== undefined) {
    updates.linkedVideoProjectId = input.patch.linkedVideoProjectId;
  }

  const [updated] = await db
    .update(dshChatSessionBindings)
    .set(updates)
    .where(
      and(
        eq(dshChatSessionBindings.id, input.threadId),
        eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
      ),
    )
    .returning();

  const [hydrated] = await hydrateThreads(db, input.enterpriseId, [updated!]);
  return hydrated!;
}

/**
 * Automatically attaches newly created campaigns or video projects onto the active DSH thread
 * so the right-hand artifact workbench stays synchronized without manual user wiring.
 */
export async function linkEntityToSessionThread(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    dshSessionId: string;
    linkedCampaignId?: string | null;
    linkedVideoProjectId?: string | null;
  },
): Promise<void> {
  const updates: Partial<typeof dshChatSessionBindings.$inferInsert> = {
    updatedAt: new Date(),
  };
  let hasUpdate = false;
  if (input.linkedCampaignId) {
    updates.linkedCampaignId = input.linkedCampaignId;
    hasUpdate = true;
  }
  if (input.linkedVideoProjectId) {
    updates.linkedVideoProjectId = input.linkedVideoProjectId;
    hasUpdate = true;
  }
  if (!hasUpdate) return;

  await db
    .update(dshChatSessionBindings)
    .set(updates)
    .where(
      and(
        eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
        eq(dshChatSessionBindings.dshSessionId, input.dshSessionId),
      ),
    );
}

async function cleanupLinkedUnpublishedDrafts(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignIds: string[];
    videoProjectIds: string[];
  },
): Promise<{ archivedCampaignCount: number; deletedVideoDraftCount: number }> {
  const uniqueCampaignIds = [...new Set(input.campaignIds)];
  const uniqueVideoIds = [...new Set(input.videoProjectIds)];

  let archivedCampaignCount = 0;
  if (uniqueCampaignIds.length > 0) {
    // Only archive unpublished drafts so published campaigns and review history stay intact.
    const archived = await db
      .update(campaigns)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(campaigns.enterpriseId, input.enterpriseId),
          inArray(campaigns.id, uniqueCampaignIds),
          isNull(campaigns.archivedAt),
          ne(campaigns.status, 'published'),
        ),
      )
      .returning({ id: campaigns.id });
    archivedCampaignCount = archived.length;
  }

  let deletedVideoDraftCount = 0;
  if (uniqueVideoIds.length > 0) {
    // Only delete video projects that have never produced an active render job.
    const deleted = await db
      .delete(videoProjects)
      .where(
        and(
          eq(videoProjects.enterpriseId, input.enterpriseId),
          inArray(videoProjects.id, uniqueVideoIds),
          isNull(videoProjects.activeRenderJobId),
        ),
      )
      .returning({ id: videoProjects.id });
    deletedVideoDraftCount = deleted.length;
  }

  return { archivedCampaignCount, deletedVideoDraftCount };
}

export async function deleteTaskThread(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    threadId: string;
    actorUserId: string;
    actorRole: MembershipRole;
    archiveLinkedDrafts?: boolean;
  },
): Promise<{
  deletedId: string;
  dshSessionId: string;
  archivedCampaignCount: number;
  deletedVideoDraftCount: number;
}> {
  const [existing] = await db
    .select()
    .from(dshChatSessionBindings)
    .where(
      and(
        eq(dshChatSessionBindings.id, input.threadId),
        eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
        eq(dshChatSessionBindings.roomKind, 'thread'),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new DomainError('NOT_FOUND', '任务线程不存在', { operation: 'threads.delete' });
  }

  const isOwnerOrAdmin = input.actorRole === 'owner' || input.actorRole === 'admin';
  const isCreator = existing.ownerUserId === input.actorUserId;
  if (!isCreator && !isOwnerOrAdmin) {
    throw new DomainError('FORBIDDEN', '仅对话创建人、负责人或管理员可删除对话', {
      operation: 'threads.delete',
    });
  }

  await db
    .delete(dshChatSessionBindings)
    .where(
      and(
        eq(dshChatSessionBindings.id, existing.id),
        eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
      ),
    );

  const cleanup = input.archiveLinkedDrafts
    ? await cleanupLinkedUnpublishedDrafts(db, {
        enterpriseId: input.enterpriseId,
        campaignIds: existing.linkedCampaignId ? [existing.linkedCampaignId] : [],
        videoProjectIds: existing.linkedVideoProjectId ? [existing.linkedVideoProjectId] : [],
      })
    : { archivedCampaignCount: 0, deletedVideoDraftCount: 0 };

  return {
    deletedId: existing.id,
    dshSessionId: existing.dshSessionId,
    archivedCampaignCount: cleanup.archivedCampaignCount,
    deletedVideoDraftCount: cleanup.deletedVideoDraftCount,
  };
}

export async function bulkDeleteTaskThreads(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    actorUserId: string;
    actorRole: MembershipRole;
    scope: 'archived' | 'active' | 'all';
    archiveLinkedDrafts?: boolean;
  },
): Promise<{
  deletedIds: string[];
  deletedCount: number;
  archivedCampaignCount: number;
  deletedVideoDraftCount: number;
}> {
  const conditions = [
    eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
    eq(dshChatSessionBindings.roomKind, 'thread'),
  ];
  if (input.scope === 'archived') {
    conditions.push(isNotNull(dshChatSessionBindings.archivedAt));
  } else if (input.scope === 'active') {
    conditions.push(isNull(dshChatSessionBindings.archivedAt));
  }
  const isOwnerOrAdmin = input.actorRole === 'owner' || input.actorRole === 'admin';
  if (!isOwnerOrAdmin) {
    conditions.push(eq(dshChatSessionBindings.ownerUserId, input.actorUserId));
  }

  const matched = await db
    .select({
      id: dshChatSessionBindings.id,
      linkedCampaignId: dshChatSessionBindings.linkedCampaignId,
      linkedVideoProjectId: dshChatSessionBindings.linkedVideoProjectId,
    })
    .from(dshChatSessionBindings)
    .where(and(...conditions));

  const deletedIds = matched.map((row) => row.id);
  if (deletedIds.length === 0) {
    return {
      deletedIds: [],
      deletedCount: 0,
      archivedCampaignCount: 0,
      deletedVideoDraftCount: 0,
    };
  }

  await db
    .delete(dshChatSessionBindings)
    .where(
      and(
        eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
        inArray(dshChatSessionBindings.id, deletedIds),
      ),
    );

  const cleanup = input.archiveLinkedDrafts
    ? await cleanupLinkedUnpublishedDrafts(db, {
        enterpriseId: input.enterpriseId,
        campaignIds: matched.map((r) => r.linkedCampaignId).filter((v): v is string => Boolean(v)),
        videoProjectIds: matched.map((r) => r.linkedVideoProjectId).filter((v): v is string => Boolean(v)),
      })
    : { archivedCampaignCount: 0, deletedVideoDraftCount: 0 };

  return {
    deletedIds,
    deletedCount: deletedIds.length,
    archivedCampaignCount: cleanup.archivedCampaignCount,
    deletedVideoDraftCount: cleanup.deletedVideoDraftCount,
  };
}
