import {
  DomainError,
  type EvidenceSourceType,
  type EvidenceStatus,
  type EvidenceWritableStatus,
} from '@dofwd-company/contracts';
import { campaigns, evidenceFiles, evidenceItems, projects, type AppDatabase } from '@dofwd-company/db';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { quarantineMemoriesByRevokedEvidence } from './assembly-memory-service.js';
import { appendAuditLog } from './control-service.js';
import { assertObjectKeyBelongsToEnterprise } from './evidence-rules.js';
import { suspendCampaignsByRevokedEvidence } from './marketing-service.js';

export interface EvidenceFileSummary {
  id: string;
  evidenceItemId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: Date;
}

export interface EvidenceItemSummary {
  id: string;
  enterpriseId: string;
  projectCode: string | null;
  code: string;
  version: number;
  title: string;
  claimText: string;
  sourceType: EvidenceSourceType;
  status: EvidenceStatus;
  revokedAt: Date | null;
  revokedReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  files: EvidenceFileSummary[];
}

export async function listEvidenceWithFiles(
  db: AppDatabase,
  enterpriseId: string,
  filter: { status?: EvidenceStatus; projectCode?: string } = {},
): Promise<EvidenceItemSummary[]> {
  const conditions = [eq(evidenceItems.enterpriseId, enterpriseId)];
  if (filter.status) {
    conditions.push(eq(evidenceItems.status, filter.status));
  }
  if (filter.projectCode) {
    conditions.push(eq(evidenceItems.projectCode, filter.projectCode));
  }

  const items = await db
    .select()
    .from(evidenceItems)
    .where(and(...conditions))
    .orderBy(desc(evidenceItems.createdAt), desc(evidenceItems.version));

  if (items.length === 0) return [];

  const fileRows = await db
    .select({
      id: evidenceFiles.id,
      evidenceItemId: evidenceFiles.evidenceItemId,
      filename: evidenceFiles.filename,
      mimeType: evidenceFiles.mimeType,
      sizeBytes: evidenceFiles.sizeBytes,
      sha256: evidenceFiles.sha256,
      createdAt: evidenceFiles.createdAt,
    })
    .from(evidenceFiles)
    .where(
      and(
        eq(evidenceFiles.enterpriseId, enterpriseId),
        inArray(
          evidenceFiles.evidenceItemId,
          items.map((i) => i.id),
        ),
      ),
    )
    .orderBy(desc(evidenceFiles.createdAt));

  const filesByItem = new Map<string, EvidenceFileSummary[]>();
  for (const row of fileRows) {
    const bucket = filesByItem.get(row.evidenceItemId) ?? [];
    bucket.push(row);
    filesByItem.set(row.evidenceItemId, bucket);
  }

  return items.map((item) => ({
    id: item.id,
    enterpriseId: item.enterpriseId,
    projectCode: item.projectCode,
    code: item.code,
    version: item.version,
    title: item.title,
    claimText: item.claimText,
    sourceType: item.sourceType as EvidenceSourceType,
    status: item.status as EvidenceStatus,
    revokedAt: item.revokedAt,
    revokedReason: item.revokedReason,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    files: filesByItem.get(item.id) ?? [],
  }));
}

export async function createEvidenceItem(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    code: string;
    title: string;
    claimText: string;
    sourceType: EvidenceSourceType;
    status?: EvidenceWritableStatus;
    projectCode?: string | null;
    createNewVersion?: boolean;
  },
): Promise<EvidenceItemSummary> {
  const projectCode = input.projectCode?.trim() || null;
  const initialStatus: EvidenceWritableStatus = input.status ?? 'active';

  return db.transaction(async (tx) => {
    if (projectCode) {
      const [project] = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.enterpriseId, input.enterpriseId), eq(projects.code, projectCode)));
      if (!project) {
        throw new DomainError('NOT_FOUND', `项目 ${projectCode} 不存在`, {
          operation: 'evidence.create',
          field: 'projectCode',
        });
      }
    }

    const [maxRow] = await tx
      .select({ maxVersion: sql<number>`coalesce(max(${evidenceItems.version}), 0)` })
      .from(evidenceItems)
      .where(and(eq(evidenceItems.enterpriseId, input.enterpriseId), eq(evidenceItems.code, input.code)));

    const currentMax = Number(maxRow?.maxVersion ?? 0);
    if (currentMax > 0 && !input.createNewVersion) {
      throw new DomainError('CONFLICT', `证据编号 ${input.code} 已存在，请勾选发布新版本或更换编号`, {
        operation: 'evidence.create',
        field: 'code',
      });
    }

    const nextVersion = currentMax + 1;
    const [created] = await tx
      .insert(evidenceItems)
      .values({
        enterpriseId: input.enterpriseId,
        projectCode,
        code: input.code,
        version: nextVersion,
        title: input.title,
        claimText: input.claimText,
        sourceType: input.sourceType,
        status: initialStatus,
        createdByUserId: input.userId,
      })
      .returning();
    if (!created) throw new DomainError('PERMANENT_FAILURE', '创建证据条目失败', { operation: 'evidence.create' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: nextVersion > 1 ? 'evidence.version_created' : 'evidence.created',
      targetType: 'evidence_item',
      targetId: created.id,
      outcome: 'allowed',
      metadata: { code: created.code, version: created.version, projectCode: created.projectCode },
    });

    return {
      id: created.id,
      enterpriseId: created.enterpriseId,
      projectCode: created.projectCode,
      code: created.code,
      version: created.version,
      title: created.title,
      claimText: created.claimText,
      sourceType: created.sourceType as EvidenceSourceType,
      status: created.status as EvidenceStatus,
      revokedAt: created.revokedAt,
      revokedReason: created.revokedReason,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
      files: [],
    };
  });
}

export async function assertEvidenceItemActive(
  db: AppDatabase,
  enterpriseId: string,
  itemId: string,
): Promise<{ id: string; code: string; status: EvidenceStatus }> {
  const [item] = await db
    .select({ id: evidenceItems.id, code: evidenceItems.code, status: evidenceItems.status })
    .from(evidenceItems)
    .where(and(eq(evidenceItems.enterpriseId, enterpriseId), eq(evidenceItems.id, itemId)));
  if (!item) {
    throw new DomainError('NOT_FOUND', '证据条目不存在', { operation: 'evidence.file.upload' });
  }
  if (item.status !== 'active') {
    throw new DomainError('CONFLICT', '已撤回的证据条目不能继续上传附件', {
      operation: 'evidence.file.upload',
      field: 'status',
    });
  }
  return { id: item.id, code: item.code, status: item.status as EvidenceStatus };
}

export async function attachEvidenceFileRecord(
  db: AppDatabase,
  input: {
    id: string;
    enterpriseId: string;
    evidenceItemId: string;
    userId: string;
    objectKey: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
  },
): Promise<EvidenceFileSummary> {
  assertObjectKeyBelongsToEnterprise(input.objectKey, input.enterpriseId);

  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, status FROM evidence_items WHERE id = ${input.evidenceItemId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const row = locked.rows[0] as { id: string; status: string } | undefined;
    if (!row) {
      throw new DomainError('NOT_FOUND', '证据条目不存在', { operation: 'evidence.file.upload' });
    }
    if (row.status !== 'active') {
      throw new DomainError('CONFLICT', '该证据已撤回，不能挂接新附件', {
        operation: 'evidence.file.upload',
        field: 'status',
      });
    }

    const [created] = await tx
      .insert(evidenceFiles)
      .values({
        id: input.id,
        enterpriseId: input.enterpriseId,
        evidenceItemId: input.evidenceItemId,
        objectKey: input.objectKey,
        filename: input.filename,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        sha256: input.sha256,
        uploadedByUserId: input.userId,
      })
      .returning({
        id: evidenceFiles.id,
        evidenceItemId: evidenceFiles.evidenceItemId,
        filename: evidenceFiles.filename,
        mimeType: evidenceFiles.mimeType,
        sizeBytes: evidenceFiles.sizeBytes,
        sha256: evidenceFiles.sha256,
        createdAt: evidenceFiles.createdAt,
      });
    if (!created) throw new DomainError('PERMANENT_FAILURE', '保存附件记录失败', { operation: 'evidence.file.upload' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'evidence.file_uploaded',
      targetType: 'evidence_file',
      targetId: created.id,
      outcome: 'allowed',
      metadata: {
        evidenceItemId: input.evidenceItemId,
        filename: created.filename,
        sizeBytes: created.sizeBytes,
        sha256: created.sha256,
      },
    });

    return created;
  });
}

export async function resolveDownloadableEvidenceFile(
  db: AppDatabase,
  enterpriseId: string,
  fileId: string,
): Promise<{
  id: string;
  objectKey: string;
  filename: string;
  mimeType: string;
  sha256: string;
}> {
  const [row] = await db
    .select({
      id: evidenceFiles.id,
      enterpriseId: evidenceFiles.enterpriseId,
      objectKey: evidenceFiles.objectKey,
      filename: evidenceFiles.filename,
      mimeType: evidenceFiles.mimeType,
      sha256: evidenceFiles.sha256,
      itemStatus: evidenceItems.status,
    })
    .from(evidenceFiles)
    .innerJoin(evidenceItems, eq(evidenceFiles.evidenceItemId, evidenceItems.id))
    .where(and(eq(evidenceFiles.id, fileId), eq(evidenceFiles.enterpriseId, enterpriseId)));

  if (!row) {
    throw new DomainError('NOT_FOUND', '附件不存在或无权访问', { operation: 'evidence.file.download' });
  }
  assertObjectKeyBelongsToEnterprise(row.objectKey, enterpriseId);
  if (row.itemStatus === 'revoked') {
    throw new DomainError('CONFLICT', '该证据已撤回，禁止继续下载或引用', {
      operation: 'evidence.file.download',
      field: 'status',
    });
  }

  return {
    id: row.id,
    objectKey: row.objectKey,
    filename: row.filename,
    mimeType: row.mimeType,
    sha256: row.sha256,
  };
}

export async function revokeEvidenceItem(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    itemId: string;
    userId: string;
    reason: string;
  },
): Promise<{ item: Omit<EvidenceItemSummary, 'files'>; affectedProjectCodes: string[] }> {
  return db.transaction(async (tx) => {
    // Row lock guarantees atomic active -> revoked transition and rejects concurrent double revocation.
    const locked = await tx.execute(
      sql`SELECT id, code, project_code, status FROM evidence_items WHERE id = ${input.itemId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as
      | { id: string; code: string; project_code: string | null; status: string }
      | undefined;

    if (!existing) {
      throw new DomainError('NOT_FOUND', '证据条目不存在', { operation: 'evidence.revoke' });
    }
    if (existing.status === 'revoked') {
      throw new DomainError('CONFLICT', '该证据已撤回，请勿重复操作', {
        operation: 'evidence.revoke',
        field: 'status',
      });
    }

    const now = new Date();
    const [updated] = await tx
      .update(evidenceItems)
      .set({
        status: 'revoked',
        revokedAt: now,
        revokedReason: input.reason,
        revokedByUserId: input.userId,
        updatedAt: now,
      })
      .where(and(eq(evidenceItems.id, input.itemId), eq(evidenceItems.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) throw new DomainError('PERMANENT_FAILURE', '更新撤回状态失败', { operation: 'evidence.revoke' });

    let affectedProjectCodes: string[];
    if (existing.project_code === null) {
      const projectRows = await tx
        .select({ code: projects.code })
        .from(projects)
        .where(eq(projects.enterpriseId, input.enterpriseId));
      affectedProjectCodes = projectRows.map((p) => p.code);
    } else {
      affectedProjectCodes = [existing.project_code];
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'evidence.revoked',
      targetType: 'evidence_item',
      targetId: updated.id,
      outcome: 'allowed',
      reason: input.reason,
      metadata: {
        code: updated.code,
        version: updated.version,
        crossProject: existing.project_code === null,
        affectedProjectCodes,
      },
    });

    return {
      item: {
        id: updated.id,
        enterpriseId: updated.enterpriseId,
        projectCode: updated.projectCode,
        code: updated.code,
        version: updated.version,
        title: updated.title,
        claimText: updated.claimText,
        sourceType: updated.sourceType as EvidenceSourceType,
        status: updated.status as EvidenceStatus,
        revokedAt: updated.revokedAt,
        revokedReason: updated.revokedReason,
        createdAt: updated.createdAt,
        updatedAt: updated.updatedAt,
      },
      affectedProjectCodes,
    };
  });
}

/**
 * Single unified entry point for revoking evidence (P1-28).
 * Guarantees every caller (Evidence API route, Thread L3 confirmation gate, etc.)
 * produces identical cascade results across direct & indirect campaign refs and L4 memories.
 */
export async function revokeEvidenceItemWithCascade(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    itemId: string;
    userId: string;
    reason: string;
  },
): Promise<{
  item: Omit<EvidenceItemSummary, 'files'>;
  affectedProjectCodes: string[];
  suspendedCampaignIds: string[];
  quarantinedMemoryIds: string[];
}> {
  const result = await revokeEvidenceItem(db, input);
  const [suspendedCampaignIds, quarantinedMemoryIds] = await Promise.all([
    suspendCampaignsByRevokedEvidence(
      db,
      input.enterpriseId,
      result.item.id,
      result.item.code,
    ),
    quarantineMemoriesByRevokedEvidence(
      db,
      input.enterpriseId,
      result.item.id,
      result.item.code,
      input.reason,
    ),
  ]);
  return {
    ...result,
    suspendedCampaignIds,
    quarantinedMemoryIds,
  };
}

export async function updateEvidenceItem(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    itemId: string;
    userId: string;
    patch: {
      title?: string;
      summary?: string;
      claimText?: string;
      sourceType?: EvidenceSourceType;
      status?: EvidenceWritableStatus;
      tags?: string[];
    };
  },
): Promise<EvidenceItemSummary> {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, status FROM evidence_items WHERE id = ${input.itemId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as { id: string; status: string } | undefined;
    if (!existing) {
      throw new DomainError('NOT_FOUND', '证据条目不存在', { operation: 'evidence.update' });
    }
    if (existing.status === 'revoked') {
      throw new DomainError('CONFLICT', '已撤回的证据条目不能再编辑', {
        operation: 'evidence.update',
        field: 'status',
      });
    }

    const updateSet: Partial<typeof evidenceItems.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.patch.title !== undefined) updateSet.title = input.patch.title.trim();
    const nextClaimText = input.patch.claimText ?? input.patch.summary;
    if (nextClaimText !== undefined) updateSet.claimText = nextClaimText.trim();
    if (input.patch.sourceType !== undefined) updateSet.sourceType = input.patch.sourceType;
    if (input.patch.status !== undefined) updateSet.status = input.patch.status;

    const [updated] = await tx
      .update(evidenceItems)
      .set(updateSet)
      .where(and(eq(evidenceItems.id, input.itemId), eq(evidenceItems.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) {
      throw new DomainError('PERMANENT_FAILURE', '更新证据条目失败', { operation: 'evidence.update' });
    }

    const files = await tx
      .select({
        id: evidenceFiles.id,
        evidenceItemId: evidenceFiles.evidenceItemId,
        filename: evidenceFiles.filename,
        mimeType: evidenceFiles.mimeType,
        sizeBytes: evidenceFiles.sizeBytes,
        sha256: evidenceFiles.sha256,
        createdAt: evidenceFiles.createdAt,
      })
      .from(evidenceFiles)
      .where(and(eq(evidenceFiles.enterpriseId, input.enterpriseId), eq(evidenceFiles.evidenceItemId, input.itemId)))
      .orderBy(desc(evidenceFiles.createdAt));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'evidence.updated',
      targetType: 'evidence_item',
      targetId: updated.id,
      outcome: 'allowed',
      metadata: {
        code: updated.code,
        version: updated.version,
        ...(input.patch.status !== undefined && input.patch.status !== existing.status
          ? { statusChanged: { from: existing.status, to: input.patch.status } }
          : {}),
        ...(input.patch.tags !== undefined ? { tagsNote: input.patch.tags } : {}),
      },
    });

    return {
      id: updated.id,
      enterpriseId: updated.enterpriseId,
      projectCode: updated.projectCode,
      code: updated.code,
      version: updated.version,
      title: updated.title,
      claimText: updated.claimText,
      sourceType: updated.sourceType as EvidenceSourceType,
      status: updated.status as EvidenceStatus,
      revokedAt: updated.revokedAt,
      revokedReason: updated.revokedReason,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
      files,
    };
  });
}

export async function deleteEvidenceFile(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    itemId: string;
    fileId: string;
    userId: string;
  },
): Promise<{ deletedObjectKey: string; fileId: string; evidenceItemId: string }> {
  return db.transaction(async (tx) => {
    const [file] = await tx
      .select()
      .from(evidenceFiles)
      .where(
        and(
          eq(evidenceFiles.id, input.fileId),
          eq(evidenceFiles.evidenceItemId, input.itemId),
          eq(evidenceFiles.enterpriseId, input.enterpriseId),
        ),
      );
    if (!file) {
      throw new DomainError('NOT_FOUND', '证据附件不存在', { operation: 'evidence.file.delete' });
    }
    assertObjectKeyBelongsToEnterprise(file.objectKey, input.enterpriseId);

    await tx
      .delete(evidenceFiles)
      .where(and(eq(evidenceFiles.id, input.fileId), eq(evidenceFiles.enterpriseId, input.enterpriseId)));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'evidence.file_deleted',
      targetType: 'evidence_file',
      targetId: file.id,
      outcome: 'allowed',
      metadata: { evidenceItemId: input.itemId, filename: file.filename },
    });

    return {
      deletedObjectKey: file.objectKey,
      fileId: file.id,
      evidenceItemId: input.itemId,
    };
  });
}

export async function deleteUnreferencedEvidence(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    itemId: string;
    userId: string;
  },
): Promise<{ deletedId: string; deletedObjectKeys: string[] }> {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, code, version FROM evidence_items WHERE id = ${input.itemId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as { id: string; code: string; version: number } | undefined;
    if (!existing) {
      throw new DomainError('NOT_FOUND', '证据条目不存在', { operation: 'evidence.delete' });
    }

    const referencingCampaigns = await tx
      .select({ id: campaigns.id, title: campaigns.title })
      .from(campaigns)
      .where(
        and(
          eq(campaigns.enterpriseId, input.enterpriseId),
          sql`${campaigns.citedEvidenceIds} @> ${JSON.stringify([input.itemId])}::jsonb`,
        ),
      )
      .limit(5);

    if (referencingCampaigns.length > 0) {
      throw new DomainError(
        'CONFLICT',
        `该证据已被 ${referencingCampaigns.length} 个推广活动引用（如「${referencingCampaigns[0]!.title}」），不能直接删除；请改用「撤回」以保留合规审计链`,
        {
          operation: 'evidence.delete',
          details: { referencedCampaignIds: referencingCampaigns.map((c) => c.id) },
        },
      );
    }

    const files = await tx
      .select({ objectKey: evidenceFiles.objectKey })
      .from(evidenceFiles)
      .where(and(eq(evidenceFiles.enterpriseId, input.enterpriseId), eq(evidenceFiles.evidenceItemId, input.itemId)));
    const deletedObjectKeys = files.map((f) => f.objectKey);

    await tx
      .delete(evidenceItems)
      .where(and(eq(evidenceItems.id, input.itemId), eq(evidenceItems.enterpriseId, input.enterpriseId)));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'evidence.deleted',
      targetType: 'evidence_item',
      targetId: input.itemId,
      outcome: 'allowed',
      metadata: {
        code: existing.code,
        version: existing.version,
        deletedFileCount: deletedObjectKeys.length,
      },
    });

    return { deletedId: input.itemId, deletedObjectKeys };
  });
}
