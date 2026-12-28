import { DomainError } from '@dofwd-company/contracts';
import {
  enterpriseMemberships,
  enterprises,
  modelRequests,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, eq, sql } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';

export async function updateEnterpriseInfo(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    name: string;
    description?: string;
  },
) {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new DomainError('VALIDATION_ERROR', '企业名称不能为空', {
      operation: 'enterprise.update',
      field: 'name',
    });
  }

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(enterprises)
      .where(eq(enterprises.id, input.enterpriseId));
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'AI 公司不存在', { operation: 'enterprise.update' });
    }

    const [updated] = await tx
      .update(enterprises)
      .set({ name: trimmedName })
      .where(eq(enterprises.id, input.enterpriseId))
      .returning();
    if (!updated) {
      throw new DomainError('PERMANENT_FAILURE', '更新企业信息失败', { operation: 'enterprise.update' });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'enterprise.updated',
      targetType: 'enterprise',
      targetId: input.enterpriseId,
      outcome: 'allowed',
      metadata: {
        previousName: existing.name,
        nextName: updated.name,
        ...(input.description !== undefined ? { descriptionNote: input.description.trim() } : {}),
      },
    });

    return updated;
  });
}

export async function deleteEnterpriseByOwner(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    confirmName: string;
  },
): Promise<{ deletedId: string; slug: string }> {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, slug, name FROM enterprises WHERE id = ${input.enterpriseId} FOR UPDATE`,
    );
    const ent = locked.rows[0] as { id: string; slug: string; name: string } | undefined;
    if (!ent) {
      throw new DomainError('NOT_FOUND', 'AI 公司不存在', { operation: 'enterprise.delete' });
    }

    const [membership] = await tx
      .select({ role: enterpriseMemberships.role })
      .from(enterpriseMemberships)
      .where(
        and(
          eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
          eq(enterpriseMemberships.userId, input.userId),
        ),
      );
    if (!membership || membership.role !== 'owner') {
      throw new DomainError('FORBIDDEN', '仅公司负责人（Owner）可以删除公司', {
        operation: 'enterprise.delete',
      });
    }

    if (input.confirmName.trim() !== ent.name.trim()) {
      throw new DomainError('VALIDATION_ERROR', '输入的公司名称与当前公司不一致，请精确核对后重试', {
        operation: 'enterprise.delete',
        field: 'confirmName',
      });
    }

    // Remove model_requests first because provider_id references model_providers with ON DELETE RESTRICT.
    await tx.delete(modelRequests).where(eq(modelRequests.enterpriseId, input.enterpriseId));

    const [deleted] = await tx
      .delete(enterprises)
      .where(eq(enterprises.id, input.enterpriseId))
      .returning({ id: enterprises.id, slug: enterprises.slug, name: enterprises.name });
    if (!deleted) {
      throw new DomainError('PERMANENT_FAILURE', '删除公司失败', { operation: 'enterprise.delete' });
    }

    // Write platform-scoped audit entry with enterpriseId=null so it survives the cascade delete.
    await appendAuditLog(tx, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'user',
      actorId: input.userId,
      action: 'enterprise.deleted',
      targetType: 'enterprise',
      targetId: deleted.id,
      outcome: 'allowed',
      metadata: {
        deletedSlug: deleted.slug,
        deletedName: deleted.name,
      },
    });

    return { deletedId: deleted.id, slug: deleted.slug };
  });
}
