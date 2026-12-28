import {
  DomainError,
  PLATFORM_KNOWLEDGE_DOCS,
  type AiRoleKey,
  type KnowledgeDocCategory,
  type KnowledgeDocRecord,
  type KnowledgeDocStatus,
  type RuntimeKnowledgeDoc,
} from '@dofwd-company/contracts';
import { knowledgeDocs, type AppDatabase } from '@dofwd-company/db';
import { and, desc, eq } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';

function toRecord(row: typeof knowledgeDocs.$inferSelect): KnowledgeDocRecord {
  return {
    id: row.id,
    source: 'enterprise',
    enterpriseId: row.enterpriseId,
    title: row.title,
    category: row.category as KnowledgeDocCategory,
    summary: row.summary,
    content: row.content,
    roleKeys: (row.roleKeysJson ?? []) as AiRoleKey[],
    tags: row.tagsJson ?? [],
    status: row.status as KnowledgeDocStatus,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function scoreDocRelevance(doc: KnowledgeDocRecord, queryText: string): number {
  let score = doc.source === 'enterprise' ? 10 : 0;
  const q = queryText.trim().toLowerCase();
  if (!q) return score;

  const haystack = `${doc.title} ${doc.summary} ${doc.tags.join(' ')} ${doc.content}`.toLowerCase();
  // Reverse tag matching handles natural Chinese prompts without spaces.
  for (const tag of doc.tags) {
    const t = tag.trim().toLowerCase();
    if (t.length >= 2 && q.includes(t)) {
      score += 5;
    }
  }
  const titleKeywords = doc.title
    .toLowerCase()
    .split(/[\s,，、。；;/与和及的在中（）()]+|指南|框架|方法|规范|规则|通用|准则/)
    .filter((kw) => kw.length >= 2);
  for (const kw of titleKeywords) {
    if (q.includes(kw)) {
      score += 4;
    }
  }

  const tokens = q.split(/[\s,，、。；;|/]+/).filter((t) => t.length >= 2);
  for (const token of tokens.slice(0, 12)) {
    if (doc.title.toLowerCase().includes(token)) score += 6;
    else if (doc.tags.some((tag) => tag.toLowerCase().includes(token))) score += 4;
    else if (haystack.includes(token)) score += 2;
  }
  return score;
}

/**
 * Pure filter + ranker for L3 knowledge docs mounted to an AI role.
 * Strictly requires `status === 'active'` and role compatibility before ranking.
 */
export function selectKnowledgeDocsForRole(
  docs: readonly KnowledgeDocRecord[],
  roleKey: AiRoleKey,
  queryText = '',
  limit = 5,
): RuntimeKnowledgeDoc[] {
  const eligible = docs.filter(
    (doc) =>
      doc.status === 'active' &&
      (doc.roleKeys.length === 0 || doc.roleKeys.includes(roleKey)),
  );

  eligible.sort((a, b) => scoreDocRelevance(b, queryText) - scoreDocRelevance(a, queryText));

  return eligible.slice(0, limit).map((doc) => ({
    id: doc.id,
    source: doc.source,
    title: doc.title,
    category: doc.category,
    summary: doc.summary,
    content: doc.content,
  }));
}

export async function listKnowledgeDocs(
  db: AppDatabase,
  enterpriseId: string,
  filter: {
    category?: KnowledgeDocCategory;
    roleKey?: AiRoleKey;
    status?: KnowledgeDocStatus;
  } = {},
): Promise<{ docs: KnowledgeDocRecord[]; platformCount: number; enterpriseCount: number }> {
  const conditions = [eq(knowledgeDocs.enterpriseId, enterpriseId)];
  if (filter.category) conditions.push(eq(knowledgeDocs.category, filter.category));
  if (filter.status) conditions.push(eq(knowledgeDocs.status, filter.status));

  const rows = await db
    .select()
    .from(knowledgeDocs)
    .where(and(...conditions))
    .orderBy(desc(knowledgeDocs.updatedAt));

  let enterpriseDocs = rows.map(toRecord);
  let platformDocs = PLATFORM_KNOWLEDGE_DOCS.filter((d) => {
    if (filter.category && d.category !== filter.category) return false;
    if (filter.status && d.status !== filter.status) return false;
    return true;
  });

  if (filter.roleKey) {
    const rk = filter.roleKey;
    enterpriseDocs = enterpriseDocs.filter((d) => d.roleKeys.length === 0 || d.roleKeys.includes(rk));
    platformDocs = platformDocs.filter((d) => d.roleKeys.length === 0 || d.roleKeys.includes(rk));
  }

  return {
    docs: [...enterpriseDocs, ...platformDocs],
    platformCount: platformDocs.length,
    enterpriseCount: enterpriseDocs.length,
  };
}

export async function resolveRuntimeKnowledgeForRole(
  db: AppDatabase,
  enterpriseId: string,
  roleKey: AiRoleKey,
  queryText = '',
  limit = 5,
): Promise<RuntimeKnowledgeDoc[]> {
  // Enterprise boundary and active status are enforced strictly at the SQL layer first.
  const rows = await db
    .select()
    .from(knowledgeDocs)
    .where(and(eq(knowledgeDocs.enterpriseId, enterpriseId), eq(knowledgeDocs.status, 'active')))
    .orderBy(desc(knowledgeDocs.updatedAt));

  const combined: KnowledgeDocRecord[] = [
    ...rows.map(toRecord),
    ...PLATFORM_KNOWLEDGE_DOCS,
  ];
  return selectKnowledgeDocsForRole(combined, roleKey, queryText, limit);
}

export async function createKnowledgeDoc(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    title: string;
    category: KnowledgeDocCategory;
    summary: string;
    content: string;
    roleKeys: AiRoleKey[];
    tags: string[];
  },
): Promise<KnowledgeDocRecord> {
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(knowledgeDocs)
      .values({
        enterpriseId: input.enterpriseId,
        title: input.title,
        category: input.category,
        summary: input.summary,
        content: input.content,
        roleKeysJson: input.roleKeys,
        tagsJson: input.tags,
        status: 'active',
        version: 1,
        createdByUserId: input.userId,
        updatedByUserId: input.userId,
      })
      .returning();

    if (!created) {
      throw new DomainError('PERMANENT_FAILURE', '创建行业知识失败', { operation: 'knowledge.create' });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'knowledge.created',
      targetType: 'knowledge_doc',
      targetId: created.id,
      outcome: 'allowed',
      metadata: { title: created.title, category: created.category, roleKeys: input.roleKeys },
    });

    return toRecord(created);
  });
}

export async function updateKnowledgeDoc(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    docId: string;
    userId: string;
    title?: string;
    category?: KnowledgeDocCategory;
    summary?: string;
    content?: string;
    roleKeys?: AiRoleKey[];
    tags?: string[];
    status?: KnowledgeDocStatus;
  },
): Promise<KnowledgeDocRecord> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(knowledgeDocs)
      .where(and(eq(knowledgeDocs.id, input.docId), eq(knowledgeDocs.enterpriseId, input.enterpriseId)));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '知识文档不存在', { operation: 'knowledge.update' });
    }

    const contentChanged =
      (input.title !== undefined && input.title !== existing.title) ||
      (input.summary !== undefined && input.summary !== existing.summary) ||
      (input.content !== undefined && input.content !== existing.content);

    const [updated] = await tx
      .update(knowledgeDocs)
      .set({
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.roleKeys !== undefined ? { roleKeysJson: input.roleKeys } : {}),
        ...(input.tags !== undefined ? { tagsJson: input.tags } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        version: contentChanged ? existing.version + 1 : existing.version,
        updatedByUserId: input.userId,
        updatedAt: new Date(),
      })
      .where(and(eq(knowledgeDocs.id, input.docId), eq(knowledgeDocs.enterpriseId, input.enterpriseId)))
      .returning();

    if (!updated) {
      throw new DomainError('PERMANENT_FAILURE', '更新行业知识失败', { operation: 'knowledge.update' });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: input.status === 'archived' ? 'knowledge.archived' : 'knowledge.updated',
      targetType: 'knowledge_doc',
      targetId: updated.id,
      outcome: 'allowed',
      metadata: { title: updated.title, status: updated.status, version: updated.version },
    });

    return toRecord(updated);
  });
}

export async function deleteKnowledgeDoc(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    docId: string;
    userId: string;
  },
) {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(knowledgeDocs)
      .where(and(eq(knowledgeDocs.id, input.docId), eq(knowledgeDocs.enterpriseId, input.enterpriseId)))
      .returning();
    if (!deleted) {
      throw new DomainError('NOT_FOUND', '知识文档不存在', { operation: 'knowledge.delete' });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'knowledge.deleted',
      targetType: 'knowledge_doc',
      targetId: deleted.id,
      outcome: 'allowed',
      metadata: { title: deleted.title },
    });

    return { ok: true, id: deleted.id };
  });
}
