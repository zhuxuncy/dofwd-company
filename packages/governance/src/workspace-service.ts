import {
  AI_ROLE_SPECS,
  AI_ROLE_SPEC_MAP,
  resolveAiRoleDisplayName,
  DomainError,
  type AiRoleKey,
  type ChatReferencedWorkspaceSource,
  type MembershipRole,
  type WorkspaceDirectoryEntry,
  type WorkspaceFileRecord,
  type WorkspaceItemRecord,
  type WorkspaceItemType,
  type WorkspaceOwnerType,
  type WorkspaceShareRecord,
  type WorkspaceVisibility,
} from '@dofwd-company/contracts';
import {
  enterpriseMemberships,
  memberWorkspaceFiles,
  memberWorkspaceItems,
  memberWorkspaceShares,
  users,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';
import { sanitizeFilename } from './evidence-rules.js';

export interface WorkspaceViewer {
  userId: string;
  role: MembershipRole;
}

export interface WorkspaceAccessItemShape {
  ownerType: WorkspaceOwnerType;
  ownerUserId: string | null;
  ownerRoleKey: AiRoleKey | null;
  visibility: WorkspaceVisibility;
  createdByUserId: string;
}

export interface WorkspaceShareShape {
  targetType: WorkspaceOwnerType;
  targetUserId: string | null;
  targetRoleKey: AiRoleKey | null;
}

/**
 * Pure access rule for reading a workspace item or downloading its files.
 * Default is strictly `private`: only item owner (or AI creator) and company `owner`
 * can read unless explicitly shared to `viewer.userId` or set to `enterprise`.
 */
export function canViewWorkspaceItem(
  item: WorkspaceAccessItemShape,
  shares: readonly WorkspaceShareShape[],
  viewer: WorkspaceViewer,
): boolean {
  if (viewer.role === 'owner') return true;
  if (item.ownerType === 'human' && item.ownerUserId === viewer.userId) return true;
  if (item.ownerType === 'ai_role' && item.createdByUserId === viewer.userId) return true;
  if (item.visibility === 'enterprise') return true;
  if (item.visibility === 'shared') {
    return shares.some((s) => s.targetType === 'human' && s.targetUserId === viewer.userId);
  }
  return false;
}

/**
 * Pure access rule for mutating, sharing, uploading files to, or deleting a workspace item.
 */
export function canManageWorkspaceItem(
  item: WorkspaceAccessItemShape,
  viewer: WorkspaceViewer,
): boolean {
  if (viewer.role === 'owner') return true;
  if (item.ownerType === 'human' && item.ownerUserId === viewer.userId) return true;
  if (item.ownerType === 'ai_role' && item.createdByUserId === viewer.userId) return true;
  return false;
}

/**
 * Pure access rule deciding whether an AI role may automatically inject a workspace item
 * into its prompt context without explicit manual citation.
 *
 * - Item MUST belong to `roleKey`'s AI space OR be explicitly shared to `roleKey`.
 * - In group rooms, ONLY `enterprise` (company-public) items may be auto-injected so
 *   private or targeted drafts never leak into shared channels.
 * - In 1v1 AI DMs, the asking human viewer must ALSO have read access (`canViewWorkspaceItem`)
 *   so colleague B can never extract colleague A's private draft via the shared AI role.
 */
export function isWorkspaceItemAutoReadableByAi(
  item: WorkspaceAccessItemShape,
  shares: readonly WorkspaceShareShape[],
  params: {
    roleKey: AiRoleKey;
    viewer: WorkspaceViewer;
    isGroupRoom: boolean;
  },
): boolean {
  const targetedToRole =
    (item.ownerType === 'ai_role' && item.ownerRoleKey === params.roleKey) ||
    shares.some((s) => s.targetType === 'ai_role' && s.targetRoleKey === params.roleKey);
  if (!targetedToRole) return false;

  if (params.isGroupRoom) {
    return item.visibility === 'enterprise';
  }
  return canViewWorkspaceItem(item, shares, params.viewer);
}

export function buildWorkspaceFileObjectKey(
  enterpriseId: string,
  itemId: string,
  fileId: string,
  filename: string,
): string {
  const safeName = sanitizeFilename(filename);
  return `enterprises/${enterpriseId}/workspaces/${itemId}/${fileId}-${safeName}`;
}

export function assertWorkspaceObjectKeyBelongsToEnterprise(objectKey: string, enterpriseId: string): void {
  const expectedPrefix = `enterprises/${enterpriseId}/workspaces/`;
  if (!objectKey.startsWith(expectedPrefix) || objectKey.includes('..')) {
    throw new DomainError('FORBIDDEN', '工作空间附件存储路径越权或不合法', {
      operation: 'workspace.file.access',
      field: 'objectKey',
    });
  }
}

function toAccessShape(row: typeof memberWorkspaceItems.$inferSelect): WorkspaceAccessItemShape {
  return {
    ownerType: row.ownerType as WorkspaceOwnerType,
    ownerUserId: row.ownerUserId,
    ownerRoleKey: row.ownerRoleKey as AiRoleKey | null,
    visibility: row.visibility as WorkspaceVisibility,
    createdByUserId: row.createdByUserId,
  };
}

function toFileRecord(row: typeof memberWorkspaceFiles.$inferSelect): WorkspaceFileRecord {
  return {
    id: row.id,
    itemId: row.itemId,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    uploadedByUserId: row.uploadedByUserId,
    createdAt: row.createdAt.toISOString(),
  };
}

function resolveRoleLabel(roleKey: string | null): string {
  return resolveAiRoleDisplayName(roleKey);
}

async function loadEnterpriseUserMap(
  db: AppDatabase,
  enterpriseId: string,
): Promise<Map<string, { displayName: string; email: string; role: MembershipRole }>> {
  const rows = await db
    .select({
      userId: enterpriseMemberships.userId,
      role: enterpriseMemberships.role,
      displayName: users.displayName,
      email: users.email,
    })
    .from(enterpriseMemberships)
    .innerJoin(users, eq(enterpriseMemberships.userId, users.id))
    .where(eq(enterpriseMemberships.enterpriseId, enterpriseId));

  return new Map(
    rows.map((r) => [
      r.userId,
      { displayName: r.displayName, email: r.email, role: r.role as MembershipRole },
    ]),
  );
}

function hydrateItem(
  row: typeof memberWorkspaceItems.$inferSelect,
  shareRows: Array<typeof memberWorkspaceShares.$inferSelect>,
  fileRows: Array<typeof memberWorkspaceFiles.$inferSelect>,
  userMap: Map<string, { displayName: string; email: string; role: MembershipRole }>,
  viewer: WorkspaceViewer,
): WorkspaceItemRecord {
  const ownerLabel =
    row.ownerType === 'ai_role'
      ? resolveRoleLabel(row.ownerRoleKey)
      : (row.ownerUserId ? userMap.get(row.ownerUserId)?.displayName : undefined) ?? '已离任成员';
  const createdByLabel = userMap.get(row.createdByUserId)?.displayName ?? '系统成员';

  const shares: WorkspaceShareRecord[] = shareRows.map((s) => ({
    id: s.id,
    itemId: s.itemId,
    targetType: s.targetType as WorkspaceOwnerType,
    targetUserId: s.targetUserId,
    targetRoleKey: s.targetRoleKey as AiRoleKey | null,
    targetLabel:
      s.targetType === 'ai_role'
        ? resolveRoleLabel(s.targetRoleKey)
        : (s.targetUserId ? userMap.get(s.targetUserId)?.displayName : undefined) ?? '已离任成员',
    sharedByUserId: s.sharedByUserId,
    note: s.note,
    createdAt: s.createdAt.toISOString(),
  }));

  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    ownerType: row.ownerType as WorkspaceOwnerType,
    ownerUserId: row.ownerUserId,
    ownerRoleKey: row.ownerRoleKey as AiRoleKey | null,
    ownerLabel,
    itemType: row.itemType as WorkspaceItemType,
    title: row.title,
    summary: row.summary,
    content: row.content,
    tags: Array.isArray(row.tagsJson) ? row.tagsJson : [],
    visibility: row.visibility as WorkspaceVisibility,
    sourceCampaignId: row.sourceCampaignId,
    createdByUserId: row.createdByUserId,
    createdByLabel,
    shares,
    files: fileRows.map(toFileRecord),
    canManage: canManageWorkspaceItem(toAccessShape(row), viewer),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function fetchItemsWithRelations(
  db: AppDatabase,
  enterpriseId: string,
): Promise<{
  itemRows: Array<typeof memberWorkspaceItems.$inferSelect>;
  sharesByItem: Map<string, Array<typeof memberWorkspaceShares.$inferSelect>>;
  filesByItem: Map<string, Array<typeof memberWorkspaceFiles.$inferSelect>>;
}> {
  const itemRows = await db
    .select()
    .from(memberWorkspaceItems)
    .where(eq(memberWorkspaceItems.enterpriseId, enterpriseId))
    .orderBy(desc(memberWorkspaceItems.updatedAt));

  const sharesByItem = new Map<string, Array<typeof memberWorkspaceShares.$inferSelect>>();
  const filesByItem = new Map<string, Array<typeof memberWorkspaceFiles.$inferSelect>>();
  if (itemRows.length === 0) {
    return { itemRows, sharesByItem, filesByItem };
  }

  const itemIds = itemRows.map((i) => i.id);
  const [shareRows, fileRows] = await Promise.all([
    db
      .select()
      .from(memberWorkspaceShares)
      .where(and(eq(memberWorkspaceShares.enterpriseId, enterpriseId), inArray(memberWorkspaceShares.itemId, itemIds))),
    db
      .select()
      .from(memberWorkspaceFiles)
      .where(and(eq(memberWorkspaceFiles.enterpriseId, enterpriseId), inArray(memberWorkspaceFiles.itemId, itemIds))),
  ]);

  for (const s of shareRows) {
    const bucket = sharesByItem.get(s.itemId) ?? [];
    bucket.push(s);
    sharesByItem.set(s.itemId, bucket);
  }
  for (const f of fileRows) {
    const bucket = filesByItem.get(f.itemId) ?? [];
    bucket.push(f);
    filesByItem.set(f.itemId, bucket);
  }

  return { itemRows, sharesByItem, filesByItem };
}

/**
 * Returns directory of all 5 AI role spaces + all formal human members.
 * Item counts strictly reflect items the current viewer is permitted to view (zero leakage).
 */
export async function getWorkspaceDirectory(
  db: AppDatabase,
  enterpriseId: string,
  viewer: WorkspaceViewer,
): Promise<WorkspaceDirectoryEntry[]> {
  const [userMap, { itemRows, sharesByItem }] = await Promise.all([
    loadEnterpriseUserMap(db, enterpriseId),
    fetchItemsWithRelations(db, enterpriseId),
  ]);

  const countByAiRole = new Map<string, number>();
  const countByUserId = new Map<string, number>();

  for (const row of itemRows) {
    const itemShares = sharesByItem.get(row.id) ?? [];
    if (!canViewWorkspaceItem(toAccessShape(row), itemShares.map((s) => ({
      targetType: s.targetType as WorkspaceOwnerType,
      targetUserId: s.targetUserId,
      targetRoleKey: s.targetRoleKey as AiRoleKey | null,
    })), viewer)) {
      continue;
    }
    if (row.ownerType === 'ai_role' && row.ownerRoleKey) {
      countByAiRole.set(row.ownerRoleKey, (countByAiRole.get(row.ownerRoleKey) ?? 0) + 1);
    } else if (row.ownerType === 'human' && row.ownerUserId) {
      countByUserId.set(row.ownerUserId, (countByUserId.get(row.ownerUserId) ?? 0) + 1);
    }
  }

  const aiEntries: WorkspaceDirectoryEntry[] = AI_ROLE_SPECS.map((spec) => ({
    ownerType: 'ai_role',
    ownerId: spec.roleKey,
    displayName: spec.name,
    subtitle: spec.summary,
    roleOrStage: spec.stage,
    visibleItemCount: countByAiRole.get(spec.roleKey) ?? 0,
    isCurrentUser: false,
  }));

  const roleLabels: Record<MembershipRole, string> = {
    owner: '公司负责人',
    admin: '管理员',
    member: '正式成员',
  };

  const humanEntries: WorkspaceDirectoryEntry[] = [...userMap.entries()]
    .map(([userId, meta]) => ({
      ownerType: 'human' as const,
      ownerId: userId,
      displayName: meta.displayName,
      subtitle: meta.email,
      roleOrStage: roleLabels[meta.role] ?? '正式成员',
      visibleItemCount: countByUserId.get(userId) ?? 0,
      isCurrentUser: userId === viewer.userId,
    }))
    .sort((a, b) => Number(b.isCurrentUser) - Number(a.isCurrentUser) || a.displayName.localeCompare(b.displayName, 'zh-CN'));

  return [...aiEntries, ...humanEntries];
}

export async function listVisibleWorkspaceItems(
  db: AppDatabase,
  enterpriseId: string,
  viewer: WorkspaceViewer,
  query: {
    scope: 'mine' | 'shared_with_me' | 'enterprise' | 'space';
    ownerType?: WorkspaceOwnerType;
    ownerId?: string;
    itemType?: WorkspaceItemType;
  },
): Promise<WorkspaceItemRecord[]> {
  const [userMap, { itemRows, sharesByItem, filesByItem }] = await Promise.all([
    loadEnterpriseUserMap(db, enterpriseId),
    fetchItemsWithRelations(db, enterpriseId),
  ]);

  const result: WorkspaceItemRecord[] = [];
  for (const row of itemRows) {
    if (query.itemType && row.itemType !== query.itemType) continue;

    const shareRows = sharesByItem.get(row.id) ?? [];
    const accessShares: WorkspaceShareShape[] = shareRows.map((s) => ({
      targetType: s.targetType as WorkspaceOwnerType,
      targetUserId: s.targetUserId,
      targetRoleKey: s.targetRoleKey as AiRoleKey | null,
    }));
    if (!canViewWorkspaceItem(toAccessShape(row), accessShares, viewer)) continue;

    const isOwnedByViewer =
      (row.ownerType === 'human' && row.ownerUserId === viewer.userId) ||
      (row.ownerType === 'ai_role' && row.createdByUserId === viewer.userId);
    const explicitlySharedToViewer =
      row.visibility === 'shared' &&
      accessShares.some((s) => s.targetType === 'human' && s.targetUserId === viewer.userId);

    if (query.scope === 'mine') {
      if (!(row.ownerType === 'human' && row.ownerUserId === viewer.userId)) continue;
    } else if (query.scope === 'shared_with_me') {
      if (isOwnedByViewer || !explicitlySharedToViewer) continue;
    } else if (query.scope === 'enterprise') {
      if (row.visibility !== 'enterprise') continue;
    } else if (query.scope === 'space') {
      if (query.ownerType && row.ownerType !== query.ownerType) continue;
      if (query.ownerId) {
        const matchesOwner =
          (row.ownerType === 'human' && row.ownerUserId === query.ownerId) ||
          (row.ownerType === 'ai_role' && row.ownerRoleKey === query.ownerId);
        if (!matchesOwner) continue;
      }
    }

    result.push(hydrateItem(row, shareRows, filesByItem.get(row.id) ?? [], userMap, viewer));
  }

  return result;
}

export async function getVisibleWorkspaceItemById(
  db: AppDatabase,
  enterpriseId: string,
  itemId: string,
  viewer: WorkspaceViewer,
): Promise<WorkspaceItemRecord> {
  const [row] = await db
    .select()
    .from(memberWorkspaceItems)
    .where(and(eq(memberWorkspaceItems.id, itemId), eq(memberWorkspaceItems.enterpriseId, enterpriseId)));

  if (!row) {
    throw new DomainError('NOT_FOUND', '工作空间条目不存在', {
      operation: 'workspace.item.get',
      field: 'itemId',
    });
  }

  const [shareRows, fileRows, userMap] = await Promise.all([
    db
      .select()
      .from(memberWorkspaceShares)
      .where(and(eq(memberWorkspaceShares.enterpriseId, enterpriseId), eq(memberWorkspaceShares.itemId, itemId))),
    db
      .select()
      .from(memberWorkspaceFiles)
      .where(and(eq(memberWorkspaceFiles.enterpriseId, enterpriseId), eq(memberWorkspaceFiles.itemId, itemId))),
    loadEnterpriseUserMap(db, enterpriseId),
  ]);

  const accessShares: WorkspaceShareShape[] = shareRows.map((s) => ({
    targetType: s.targetType as WorkspaceOwnerType,
    targetUserId: s.targetUserId,
    targetRoleKey: s.targetRoleKey as AiRoleKey | null,
  }));
  if (!canViewWorkspaceItem(toAccessShape(row), accessShares, viewer)) {
    throw new DomainError('FORBIDDEN', '该条目为私有或尚未共享给你，无权查看', {
      operation: 'workspace.item.get',
      field: 'itemId',
    });
  }

  return hydrateItem(row, shareRows, fileRows, userMap, viewer);
}

/**
 * Creates a workspace item. Visibility is strictly forced to `private` on creation
 * regardless of caller payloads; sharing requires a separate explicit call.
 */
export async function createWorkspaceItem(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    viewer: WorkspaceViewer;
    ownerType: WorkspaceOwnerType;
    ownerRoleKey?: AiRoleKey;
    itemType: WorkspaceItemType;
    title: string;
    summary: string;
    content: string;
    tags: string[];
    sourceCampaignId?: string | null;
  },
): Promise<WorkspaceItemRecord> {
  if (input.ownerType === 'ai_role' && !input.ownerRoleKey) {
    throw new DomainError('VALIDATION_ERROR', '归属 AI 角色空间时必须提供 ownerRoleKey', {
      operation: 'workspace.item.create',
      field: 'ownerRoleKey',
    });
  }

  const [created] = await db
    .insert(memberWorkspaceItems)
    .values({
      enterpriseId: input.enterpriseId,
      ownerType: input.ownerType,
      ownerUserId: input.ownerType === 'human' ? input.viewer.userId : null,
      ownerRoleKey: input.ownerType === 'ai_role' ? input.ownerRoleKey! : null,
      itemType: input.itemType,
      title: input.title,
      summary: input.summary,
      content: input.content,
      tagsJson: input.tags,
      visibility: 'private',
      sourceCampaignId: input.sourceCampaignId ?? null,
      createdByUserId: input.viewer.userId,
    })
    .returning();

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.viewer.userId,
    action: 'workspace.item.create',
    targetType: 'workspace_item',
    targetId: created!.id,
    outcome: 'allowed',
    metadata: { ownerType: input.ownerType, ownerRoleKey: input.ownerRoleKey ?? null, visibility: 'private' },
  });

  const userMap = await loadEnterpriseUserMap(db, input.enterpriseId);
  return hydrateItem(created!, [], [], userMap, input.viewer);
}

/**
 * Idempotently saves an AI pipeline deliverable into the corresponding AI role space.
 * Inserts always default to `private`; re-running updates content without widening visibility.
 */
export async function saveAiDeliverableToWorkspace(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    sourceCampaignId: string;
    ownerRoleKey: AiRoleKey;
    itemType: WorkspaceItemType;
    title: string;
    summary: string;
    content: string;
    tags?: string[];
    createdByUserId: string;
  },
): Promise<void> {
  const [existing] = await db
    .select({ id: memberWorkspaceItems.id })
    .from(memberWorkspaceItems)
    .where(
      and(
        eq(memberWorkspaceItems.enterpriseId, input.enterpriseId),
        eq(memberWorkspaceItems.sourceCampaignId, input.sourceCampaignId),
        eq(memberWorkspaceItems.ownerType, 'ai_role'),
        eq(memberWorkspaceItems.ownerRoleKey, input.ownerRoleKey),
      ),
    );

  if (existing) {
    await db
      .update(memberWorkspaceItems)
      .set({
        itemType: input.itemType,
        title: input.title.slice(0, 160),
        summary: input.summary.slice(0, 500),
        content: input.content.slice(0, 40000),
        tagsJson: input.tags ?? ['AI自动归档'],
        updatedAt: new Date(),
      })
      .where(eq(memberWorkspaceItems.id, existing.id));
    return;
  }

  await db.insert(memberWorkspaceItems).values({
    enterpriseId: input.enterpriseId,
    ownerType: 'ai_role',
    ownerUserId: null,
    ownerRoleKey: input.ownerRoleKey,
    itemType: input.itemType,
    title: input.title.slice(0, 160),
    summary: input.summary.slice(0, 500),
    content: input.content.slice(0, 40000),
    tagsJson: input.tags ?? ['AI自动归档'],
    visibility: 'private',
    sourceCampaignId: input.sourceCampaignId,
    createdByUserId: input.createdByUserId,
  });
}

export async function updateWorkspaceItem(
  db: AppDatabase,
  enterpriseId: string,
  itemId: string,
  viewer: WorkspaceViewer,
  patch: {
    itemType?: WorkspaceItemType;
    title?: string;
    summary?: string;
    content?: string;
    tags?: string[];
  },
): Promise<WorkspaceItemRecord> {
  const [existing] = await db
    .select()
    .from(memberWorkspaceItems)
    .where(and(eq(memberWorkspaceItems.id, itemId), eq(memberWorkspaceItems.enterpriseId, enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '工作空间条目不存在', { operation: 'workspace.item.update', field: 'itemId' });
  }
  if (!canManageWorkspaceItem(toAccessShape(existing), viewer)) {
    throw new DomainError('FORBIDDEN', '仅条目所有者或公司负责人可编辑此条目', { operation: 'workspace.item.update' });
  }

  await db
    .update(memberWorkspaceItems)
    .set({
      ...(patch.itemType !== undefined ? { itemType: patch.itemType } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.content !== undefined ? { content: patch.content } : {}),
      ...(patch.tags !== undefined ? { tagsJson: patch.tags } : {}),
      updatedAt: new Date(),
    })
    .where(eq(memberWorkspaceItems.id, itemId));

  return getVisibleWorkspaceItemById(db, enterpriseId, itemId, viewer);
}

export async function updateWorkspaceItemSharing(
  db: AppDatabase,
  enterpriseId: string,
  itemId: string,
  viewer: WorkspaceViewer,
  input: {
    visibility: WorkspaceVisibility;
    targetUserIds?: string[];
    targetRoleKeys?: AiRoleKey[];
    note?: string;
  },
): Promise<WorkspaceItemRecord> {
  const [existing] = await db
    .select()
    .from(memberWorkspaceItems)
    .where(and(eq(memberWorkspaceItems.id, itemId), eq(memberWorkspaceItems.enterpriseId, enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '工作空间条目不存在', { operation: 'workspace.item.share', field: 'itemId' });
  }
  if (!canManageWorkspaceItem(toAccessShape(existing), viewer)) {
    throw new DomainError('FORBIDDEN', '仅条目所有者或公司负责人可调整共享设置', { operation: 'workspace.item.share' });
  }

  const uniqueUserIds = [...new Set(input.targetUserIds ?? [])];
  const uniqueRoleKeys = [...new Set(input.targetRoleKeys ?? [])];

  if (input.visibility === 'shared') {
    if (uniqueUserIds.length === 0 && uniqueRoleKeys.length === 0) {
      throw new DomainError('VALIDATION_ERROR', '定向共享至少需要选择 1 位真人成员或 1 位 AI 员工', {
        operation: 'workspace.item.share',
        field: 'targetUserIds',
      });
    }
    if (uniqueUserIds.length > 0) {
      const validMembers = await db
        .select({ userId: enterpriseMemberships.userId })
        .from(enterpriseMemberships)
        .where(
          and(
            eq(enterpriseMemberships.enterpriseId, enterpriseId),
            inArray(enterpriseMemberships.userId, uniqueUserIds),
          ),
        );
      const validSet = new Set(validMembers.map((m) => m.userId));
      if (uniqueUserIds.some((uid) => !validSet.has(uid))) {
        throw new DomainError('VALIDATION_ERROR', '共享目标包含非本公司正式成员', {
          operation: 'workspace.item.share',
          field: 'targetUserIds',
        });
      }
    }
  }

  await db.transaction(async (tx) => {
    await tx.delete(memberWorkspaceShares).where(eq(memberWorkspaceShares.itemId, itemId));

    if (input.visibility === 'shared') {
      const values: Array<typeof memberWorkspaceShares.$inferInsert> = [
        ...uniqueUserIds.map((uid) => ({
          enterpriseId,
          itemId,
          targetType: 'human' as const,
          targetUserId: uid,
          targetRoleKey: null,
          sharedByUserId: viewer.userId,
          note: input.note?.trim() || null,
        })),
        ...uniqueRoleKeys.map((rk) => ({
          enterpriseId,
          itemId,
          targetType: 'ai_role' as const,
          targetUserId: null,
          targetRoleKey: rk,
          sharedByUserId: viewer.userId,
          note: input.note?.trim() || null,
        })),
      ];
      if (values.length > 0) {
        await tx.insert(memberWorkspaceShares).values(values);
      }
    }

    if (input.visibility === 'enterprise' && uniqueRoleKeys.length > 0) {
      // Allow company-public items to explicitly opt-in AI roles for auto-reference in group & 1v1 chats.
      await tx.insert(memberWorkspaceShares).values(
        uniqueRoleKeys.map((rk) => ({
          enterpriseId,
          itemId,
          targetType: 'ai_role' as const,
          targetUserId: null,
          targetRoleKey: rk,
          sharedByUserId: viewer.userId,
          note: input.note?.trim() || null,
        })),
      );
    }

    await tx
      .update(memberWorkspaceItems)
      .set({ visibility: input.visibility, updatedAt: new Date() })
      .where(eq(memberWorkspaceItems.id, itemId));

    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: viewer.userId,
      action: 'workspace.item.sharing_update',
      targetType: 'workspace_item',
      targetId: itemId,
      outcome: 'allowed',
      metadata: {
        visibility: input.visibility,
        targetUserCount: input.visibility === 'shared' ? uniqueUserIds.length : 0,
        targetRoleCount: input.visibility === 'private' ? 0 : uniqueRoleKeys.length,
      },
    });
  });

  return getVisibleWorkspaceItemById(db, enterpriseId, itemId, viewer);
}

export async function deleteWorkspaceItem(
  db: AppDatabase,
  enterpriseId: string,
  itemId: string,
  viewer: WorkspaceViewer,
): Promise<{ deletedId: string; objectKeys: string[] }> {
  const [existing] = await db
    .select()
    .from(memberWorkspaceItems)
    .where(and(eq(memberWorkspaceItems.id, itemId), eq(memberWorkspaceItems.enterpriseId, enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '工作空间条目不存在', { operation: 'workspace.item.delete', field: 'itemId' });
  }
  if (!canManageWorkspaceItem(toAccessShape(existing), viewer)) {
    throw new DomainError('FORBIDDEN', '仅条目所有者或公司负责人可删除此条目', { operation: 'workspace.item.delete' });
  }

  const fileRows = await db
    .select({ objectKey: memberWorkspaceFiles.objectKey })
    .from(memberWorkspaceFiles)
    .where(and(eq(memberWorkspaceFiles.enterpriseId, enterpriseId), eq(memberWorkspaceFiles.itemId, itemId)));

  await db.delete(memberWorkspaceItems).where(eq(memberWorkspaceItems.id, itemId));

  await appendAuditLog(db, {
    enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: viewer.userId,
    action: 'workspace.item.delete',
    targetType: 'workspace_item',
    targetId: itemId,
    outcome: 'allowed',
    metadata: { title: existing.title, fileCount: fileRows.length },
  });

  return { deletedId: itemId, objectKeys: fileRows.map((f) => f.objectKey) };
}

export async function bulkDeleteWorkspaceItems(
  db: AppDatabase,
  enterpriseId: string,
  itemIds: string[],
  viewer: WorkspaceViewer,
): Promise<{ deletedIds: string[]; deletedCount: number; objectKeys: string[] }> {
  const uniqueIds = [...new Set(itemIds)].slice(0, 100);
  if (uniqueIds.length === 0) {
    return { deletedIds: [], deletedCount: 0, objectKeys: [] };
  }

  const matched = await db
    .select()
    .from(memberWorkspaceItems)
    .where(
      and(
        eq(memberWorkspaceItems.enterpriseId, enterpriseId),
        inArray(memberWorkspaceItems.id, uniqueIds),
      ),
    );

  if (matched.length === 0) {
    return { deletedIds: [], deletedCount: 0, objectKeys: [] };
  }

  // Verify manage permission across every matched item before deleting any row.
  for (const row of matched) {
    if (!canManageWorkspaceItem(toAccessShape(row), viewer)) {
      throw new DomainError('FORBIDDEN', '仅条目所有者或公司负责人可批量删除这些条目', {
        operation: 'workspace.item.bulk_delete',
      });
    }
  }

  const deletedIds = matched.map((row) => row.id);
  const fileRows = await db
    .select({ objectKey: memberWorkspaceFiles.objectKey })
    .from(memberWorkspaceFiles)
    .where(
      and(
        eq(memberWorkspaceFiles.enterpriseId, enterpriseId),
        inArray(memberWorkspaceFiles.itemId, deletedIds),
      ),
    );

  await db.transaction(async (tx) => {
    await tx
      .delete(memberWorkspaceItems)
      .where(
        and(
          eq(memberWorkspaceItems.enterpriseId, enterpriseId),
          inArray(memberWorkspaceItems.id, deletedIds),
        ),
      );

    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: viewer.userId,
      action: 'workspace.item.bulk_delete',
      targetType: 'workspace_item',
      targetId: deletedIds[0]!,
      outcome: 'allowed',
      metadata: {
        deletedCount: deletedIds.length,
        fileCount: fileRows.length,
      },
    });
  });

  return {
    deletedIds,
    deletedCount: deletedIds.length,
    objectKeys: fileRows.map((f) => f.objectKey),
  };
}

export async function assertCanManageWorkspaceItem(
  db: AppDatabase,
  enterpriseId: string,
  itemId: string,
  viewer: WorkspaceViewer,
): Promise<void> {
  const [existing] = await db
    .select()
    .from(memberWorkspaceItems)
    .where(and(eq(memberWorkspaceItems.id, itemId), eq(memberWorkspaceItems.enterpriseId, enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '工作空间条目不存在', { operation: 'workspace.file.upload', field: 'itemId' });
  }
  if (!canManageWorkspaceItem(toAccessShape(existing), viewer)) {
    throw new DomainError('FORBIDDEN', '仅条目所有者或公司负责人可上传附件', { operation: 'workspace.file.upload' });
  }
}

export async function attachWorkspaceFileRecord(
  db: AppDatabase,
  input: {
    id: string;
    enterpriseId: string;
    itemId: string;
    viewer: WorkspaceViewer;
    filename: string;
    objectKey: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
  },
): Promise<WorkspaceFileRecord> {
  await assertCanManageWorkspaceItem(db, input.enterpriseId, input.itemId, input.viewer);
  assertWorkspaceObjectKeyBelongsToEnterprise(input.objectKey, input.enterpriseId);

  const [created] = await db
    .insert(memberWorkspaceFiles)
    .values({
      id: input.id,
      enterpriseId: input.enterpriseId,
      itemId: input.itemId,
      filename: input.filename,
      objectKey: input.objectKey,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      sha256: input.sha256,
      uploadedByUserId: input.viewer.userId,
    })
    .returning();

  await db
    .update(memberWorkspaceItems)
    .set({ updatedAt: new Date() })
    .where(eq(memberWorkspaceItems.id, input.itemId));

  return toFileRecord(created!);
}

export async function resolveWorkspaceFileForDownload(
  db: AppDatabase,
  enterpriseId: string,
  itemId: string,
  fileId: string,
  viewer: WorkspaceViewer,
): Promise<{ objectKey: string; filename: string; mimeType: string; sha256: string }> {
  const [item] = await db
    .select()
    .from(memberWorkspaceItems)
    .where(and(eq(memberWorkspaceItems.id, itemId), eq(memberWorkspaceItems.enterpriseId, enterpriseId)));
  if (!item) {
    throw new DomainError('NOT_FOUND', '工作空间条目不存在', { operation: 'workspace.file.download', field: 'itemId' });
  }

  const shareRows = await db
    .select()
    .from(memberWorkspaceShares)
    .where(and(eq(memberWorkspaceShares.enterpriseId, enterpriseId), eq(memberWorkspaceShares.itemId, itemId)));
  const accessShares: WorkspaceShareShape[] = shareRows.map((s) => ({
    targetType: s.targetType as WorkspaceOwnerType,
    targetUserId: s.targetUserId,
    targetRoleKey: s.targetRoleKey as AiRoleKey | null,
  }));
  if (!canViewWorkspaceItem(toAccessShape(item), accessShares, viewer)) {
    throw new DomainError('FORBIDDEN', '无权下载该私有条目附件', { operation: 'workspace.file.download' });
  }

  const [file] = await db
    .select()
    .from(memberWorkspaceFiles)
    .where(
      and(
        eq(memberWorkspaceFiles.id, fileId),
        eq(memberWorkspaceFiles.itemId, itemId),
        eq(memberWorkspaceFiles.enterpriseId, enterpriseId),
      ),
    );
  if (!file) {
    throw new DomainError('NOT_FOUND', '附件不存在', { operation: 'workspace.file.download', field: 'fileId' });
  }

  assertWorkspaceObjectKeyBelongsToEnterprise(file.objectKey, enterpriseId);
  return {
    objectKey: file.objectKey,
    filename: file.filename,
    mimeType: file.mimeType,
    sha256: file.sha256,
  };
}

export async function deleteWorkspaceFileRecord(
  db: AppDatabase,
  enterpriseId: string,
  itemId: string,
  fileId: string,
  viewer: WorkspaceViewer,
): Promise<{ deletedId: string; objectKey: string }> {
  await assertCanManageWorkspaceItem(db, enterpriseId, itemId, viewer);

  const [file] = await db
    .select()
    .from(memberWorkspaceFiles)
    .where(
      and(
        eq(memberWorkspaceFiles.id, fileId),
        eq(memberWorkspaceFiles.itemId, itemId),
        eq(memberWorkspaceFiles.enterpriseId, enterpriseId),
      ),
    );
  if (!file) {
    throw new DomainError('NOT_FOUND', '附件不存在', { operation: 'workspace.file.delete', field: 'fileId' });
  }

  assertWorkspaceObjectKeyBelongsToEnterprise(file.objectKey, enterpriseId);
  await db.delete(memberWorkspaceFiles).where(eq(memberWorkspaceFiles.id, fileId));
  return { deletedId: fileId, objectKey: file.objectKey };
}

/**
 * Loads workspace context for an AI role turn in a single bulk query (no N+1).
 * Combines explicitly cited items (verified via `canViewWorkspaceItem` across all scopes)
 * with auto-readable items (verified via `isWorkspaceItemAutoReadableByAi`).
 */
export async function resolveWorkspaceContextForAi(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roleKey: AiRoleKey;
    viewer: WorkspaceViewer;
    isGroupRoom: boolean;
    explicitItemIds?: string[];
    maxAutoItems?: number;
    maxTotalItems?: number;
  },
): Promise<{ promptSnippet: string; sources: ChatReferencedWorkspaceSource[] }> {
  const maxAutoItems = input.maxAutoItems ?? 4;
  const maxTotalItems = input.maxTotalItems ?? 6;
  const { itemRows, sharesByItem } = await fetchItemsWithRelations(db, input.enterpriseId);
  if (itemRows.length === 0) {
    return { promptSnippet: '', sources: [] };
  }

  const rowById = new Map(itemRows.map((row) => [row.id, row]));
  const picked: Array<{ row: typeof memberWorkspaceItems.$inferSelect; source: 'auto' | 'cited' }> = [];
  const usedIds = new Set<string>();

  for (const rawId of new Set(input.explicitItemIds ?? [])) {
    if (picked.length >= maxTotalItems) break;
    const row = rowById.get(rawId);
    if (!row) continue;
    const shareRows = sharesByItem.get(row.id) ?? [];
    const accessShares: WorkspaceShareShape[] = shareRows.map((s) => ({
      targetType: s.targetType as WorkspaceOwnerType,
      targetUserId: s.targetUserId,
      targetRoleKey: s.targetRoleKey as AiRoleKey | null,
    }));
    if (!canViewWorkspaceItem(toAccessShape(row), accessShares, input.viewer)) continue;
    picked.push({ row, source: 'cited' });
    usedIds.add(row.id);
  }

  let autoCount = 0;
  for (const row of itemRows) {
    if (autoCount >= maxAutoItems || picked.length >= maxTotalItems) break;
    if (usedIds.has(row.id)) continue;
    const shareRows = sharesByItem.get(row.id) ?? [];
    const accessShares: WorkspaceShareShape[] = shareRows.map((s) => ({
      targetType: s.targetType as WorkspaceOwnerType,
      targetUserId: s.targetUserId,
      targetRoleKey: s.targetRoleKey as AiRoleKey | null,
    }));
    if (
      !isWorkspaceItemAutoReadableByAi(toAccessShape(row), accessShares, {
        roleKey: input.roleKey,
        viewer: input.viewer,
        isGroupRoom: input.isGroupRoom,
      })
    ) {
      continue;
    }
    picked.push({ row, source: 'auto' });
    usedIds.add(row.id);
    autoCount += 1;
  }

  if (picked.length === 0) {
    return { promptSnippet: '', sources: [] };
  }

  const snippetParts = picked.map(({ row, source }) => {
    const label = source === 'cited' ? '手动引用空间资料' : '授权自动参考空间资料';
    const body = (row.content || row.summary || '').slice(0, 700);
    return `【${label}：${row.title}】\n${body}`;
  });
  const sources: ChatReferencedWorkspaceSource[] = picked.map(({ row, source }) => ({
    id: row.id,
    title: row.title,
    itemType: row.itemType,
    source,
  }));

  return {
    promptSnippet: snippetParts.join('\n\n'),
    sources,
  };
}
