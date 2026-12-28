import { createHash, randomBytes } from 'node:crypto';
import {
  canGrantPermissions,
  DomainError,
  ENTERPRISE_PERMISSIONS,
  normalizePermissions,
  resolveEffectivePermissions,
  type DefaultHandoffSettings,
  type EnterprisePermission,
  type InvitationKind,
  type MembershipRole,
} from '@dofwd-company/contracts';
import {
  campaigns,
  enterpriseInvitations,
  enterpriseMemberships,
  enterprises,
  users,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, asc, desc, eq, gt, inArray, notInArray, or, sql } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';

function hashInviteToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function effectiveInviteStatus(row: typeof enterpriseInvitations.$inferSelect, nowMs: number): string {
  if (row.status === 'pending' && new Date(row.expiresAt).getTime() <= nowMs) {
    return 'expired';
  }
  return row.status;
}

export async function listEnterpriseMembersAndInvites(db: AppDatabase, enterpriseId: string) {
  const [entRows, memberRows, inviteRows] = await Promise.all([
    db
      .select({
        id: enterprises.id,
        dualReviewEnabled: enterprises.dualReviewEnabled,
        xhsOverseasModelGuardEnabled: enterprises.xhsOverseasModelGuardEnabled,
        defaultHandoffJson: enterprises.defaultHandoffJson,
      })
      .from(enterprises)
      .where(eq(enterprises.id, enterpriseId)),
    db
      .select({
        id: enterpriseMemberships.id,
        userId: enterpriseMemberships.userId,
        email: users.email,
        displayName: users.displayName,
        role: enterpriseMemberships.role,
        permissionsJson: enterpriseMemberships.permissionsJson,
        invitedByUserId: enterpriseMemberships.invitedByUserId,
        createdAt: enterpriseMemberships.createdAt,
      })
      .from(enterpriseMemberships)
      .innerJoin(users, eq(enterpriseMemberships.userId, users.id))
      .where(eq(enterpriseMemberships.enterpriseId, enterpriseId))
      .orderBy(enterpriseMemberships.createdAt),
    db
      .select({
        id: enterpriseInvitations.id,
        kind: enterpriseInvitations.kind,
        targetEmail: enterpriseInvitations.targetEmail,
        presetLabel: enterpriseInvitations.presetLabel,
        permissionsJson: enterpriseInvitations.permissionsJson,
        maxUses: enterpriseInvitations.maxUses,
        usedCount: enterpriseInvitations.usedCount,
        status: enterpriseInvitations.status,
        expiresAt: enterpriseInvitations.expiresAt,
        createdByUserId: enterpriseInvitations.createdByUserId,
        createdAt: enterpriseInvitations.createdAt,
        creatorName: users.displayName,
      })
      .from(enterpriseInvitations)
      .innerJoin(users, eq(enterpriseInvitations.createdByUserId, users.id))
      .where(eq(enterpriseInvitations.enterpriseId, enterpriseId))
      .orderBy(desc(enterpriseInvitations.createdAt))
      .limit(40),
  ]);

  const ent = entRows[0];
  if (!ent) {
    throw new DomainError('NOT_FOUND', 'AI 公司不存在', { operation: 'members.list' });
  }
  const nowMs = Date.now();
  return {
    dualReviewEnabled: ent.dualReviewEnabled,
    xhsOverseasModelGuardEnabled: ent.xhsOverseasModelGuardEnabled,
    defaultHandoff: ent.defaultHandoffJson ?? null,
    members: memberRows.map((m) => ({
      id: m.id,
      userId: m.userId,
      email: m.email,
      displayName: m.displayName,
      role: m.role as MembershipRole,
      permissions: resolveEffectivePermissions(m.role, m.permissionsJson),
      invitedByUserId: m.invitedByUserId,
      createdAt: m.createdAt instanceof Date ? m.createdAt.toISOString() : String(m.createdAt),
    })),
    invitations: inviteRows.map((inv) => ({
      id: inv.id,
      kind: inv.kind as InvitationKind,
      targetEmail: inv.targetEmail,
      presetLabel: inv.presetLabel,
      permissions: inv.permissionsJson,
      maxUses: inv.maxUses,
      usedCount: inv.usedCount,
      status: effectiveInviteStatus(inv as unknown as typeof enterpriseInvitations.$inferSelect, nowMs),
      expiresAt: inv.expiresAt instanceof Date ? inv.expiresAt.toISOString() : String(inv.expiresAt),
      creatorName: inv.creatorName,
      createdAt: inv.createdAt instanceof Date ? inv.createdAt.toISOString() : String(inv.createdAt),
    })),
  };
}

export async function createEnterpriseInvitation(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    kind: InvitationKind;
    targetEmail?: string;
    presetLabel?: string;
    permissions: EnterprisePermission[];
    expiresInDays: number;
    maxUses: number;
    actorId: string;
    actorRole: MembershipRole;
    actorPermissions: EnterprisePermission[];
  },
) {
  const normalizedPerms = normalizePermissions(input.permissions);
  if (!canGrantPermissions(input.actorRole, input.actorPermissions, normalizedPerms)) {
    throw new DomainError('FORBIDDEN', '不能授予自己未拥有的权限项', {
      operation: 'members.invite.create',
      field: 'permissions',
    });
  }

  const expiresAt = new Date(Date.now() + input.expiresInDays * 86_400_000);

  if (input.kind === 'direct_email') {
    const email = input.targetEmail?.trim().toLowerCase() ?? '';
    if (!email) {
      throw new DomainError('VALIDATION_ERROR', '请填写受邀同事邮箱', {
        operation: 'members.invite.create',
        field: 'targetEmail',
      });
    }
    const [targetUser] = await db
      .select({ id: users.id, email: users.email, status: users.status })
      .from(users)
      .where(eq(users.email, email));
    if (!targetUser || targetUser.status !== 'active') {
      throw new DomainError(
        'NOT_FOUND',
        '该邮箱尚未注册平台账号，请切换为「生成邀请链接」发给对方注册后加入',
        { operation: 'members.invite.create', field: 'targetEmail' },
      );
    }

    const [already] = await db
      .select({ id: enterpriseMemberships.id })
      .from(enterpriseMemberships)
      .where(
        and(
          eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
          eq(enterpriseMemberships.userId, targetUser.id),
        ),
      );
    if (already) {
      throw new DomainError('CONFLICT', '该用户已是本公司成员', { operation: 'members.invite.create' });
    }

    const [dup] = await db
      .select({ id: enterpriseInvitations.id })
      .from(enterpriseInvitations)
      .where(
        and(
          eq(enterpriseInvitations.enterpriseId, input.enterpriseId),
          eq(enterpriseInvitations.kind, 'direct_email'),
          eq(enterpriseInvitations.targetEmail, email),
          eq(enterpriseInvitations.status, 'pending'),
          gt(enterpriseInvitations.expiresAt, new Date()),
        ),
      );
    if (dup) {
      throw new DomainError('CONFLICT', '已向该邮箱发出待处理邀请，无需重复发送', {
        operation: 'members.invite.create',
      });
    }

    const [created] = await db
      .insert(enterpriseInvitations)
      .values({
        enterpriseId: input.enterpriseId,
        kind: 'direct_email',
        targetEmail: email,
        tokenHash: null,
        presetLabel: input.presetLabel?.trim() || '自定义权限',
        permissionsJson: normalizedPerms,
        maxUses: 1,
        usedCount: 0,
        status: 'pending',
        expiresAt,
        createdByUserId: input.actorId,
      })
      .returning();

    await appendAuditLog(db, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.actorId,
      action: 'members.direct_invited',
      targetType: 'enterprise_invitation',
      targetId: created?.id ?? email,
      outcome: 'allowed',
      metadata: { targetEmail: email, permissions: normalizedPerms },
    });

    return {
      invitation: {
        id: created!.id,
        kind: created!.kind,
        targetEmail: created!.targetEmail,
        presetLabel: created!.presetLabel,
        permissions: created!.permissionsJson,
        maxUses: created!.maxUses,
        usedCount: created!.usedCount,
        status: created!.status,
        expiresAt: created!.expiresAt.toISOString(),
      },
      invitePath: null,
    };
  }

  // Share link mode: persist ONLY the sha256 hash; return the raw token once on creation.
  const rawToken = randomBytes(24).toString('base64url');
  const tokenHash = hashInviteToken(rawToken);
  const [created] = await db
    .insert(enterpriseInvitations)
    .values({
      enterpriseId: input.enterpriseId,
      kind: 'share_link',
      targetEmail: null,
      tokenHash,
      presetLabel: input.presetLabel?.trim() || '自定义权限',
      permissionsJson: normalizedPerms,
      maxUses: input.maxUses,
      usedCount: 0,
      status: 'pending',
      expiresAt,
      createdByUserId: input.actorId,
    })
    .returning();

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.actorId,
    action: 'members.link_created',
    targetType: 'enterprise_invitation',
    targetId: created!.id,
    outcome: 'allowed',
    metadata: { maxUses: input.maxUses, expiresInDays: input.expiresInDays, permissions: normalizedPerms },
  });

  return {
    invitation: {
      id: created!.id,
      kind: created!.kind,
      targetEmail: null,
      presetLabel: created!.presetLabel,
      permissions: created!.permissionsJson,
      maxUses: created!.maxUses,
      usedCount: created!.usedCount,
      status: created!.status,
      expiresAt: created!.expiresAt.toISOString(),
    },
    invitePath: `/invite/${rawToken}`,
  };
}

export async function revokeEnterpriseInvitation(
  db: AppDatabase,
  input: { enterpriseId: string; inviteId: string; actorId: string },
) {
  const [updated] = await db
    .update(enterpriseInvitations)
    .set({ status: 'revoked', revokedAt: new Date() })
    .where(
      and(
        eq(enterpriseInvitations.id, input.inviteId),
        eq(enterpriseInvitations.enterpriseId, input.enterpriseId),
        eq(enterpriseInvitations.status, 'pending'),
      ),
    )
    .returning();
  if (!updated) {
    throw new DomainError('NOT_FOUND', '待处理邀请不存在或已失效', { operation: 'members.invite.revoke' });
  }
  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.actorId,
    action: 'members.invite_revoked',
    targetType: 'enterprise_invitation',
    targetId: updated.id,
    outcome: 'allowed',
  });
  return { revokedId: updated.id };
}

export async function listUserPendingInvitations(db: AppDatabase, userEmail: string) {
  const email = userEmail.trim().toLowerCase();
  const rows = await db
    .select({
      id: enterpriseInvitations.id,
      enterpriseId: enterpriseInvitations.enterpriseId,
      enterpriseName: enterprises.name,
      enterpriseSlug: enterprises.slug,
      presetLabel: enterpriseInvitations.presetLabel,
      permissions: enterpriseInvitations.permissionsJson,
      expiresAt: enterpriseInvitations.expiresAt,
      inviterName: users.displayName,
      createdAt: enterpriseInvitations.createdAt,
    })
    .from(enterpriseInvitations)
    .innerJoin(enterprises, eq(enterpriseInvitations.enterpriseId, enterprises.id))
    .innerJoin(users, eq(enterpriseInvitations.createdByUserId, users.id))
    .where(
      and(
        eq(enterpriseInvitations.kind, 'direct_email'),
        eq(enterpriseInvitations.targetEmail, email),
        eq(enterpriseInvitations.status, 'pending'),
        gt(enterpriseInvitations.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(enterpriseInvitations.createdAt));

  return rows.map((r) => ({
    ...r,
    expiresAt: r.expiresAt instanceof Date ? r.expiresAt.toISOString() : String(r.expiresAt),
    createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
  }));
}

export async function respondDirectInvitation(
  db: AppDatabase,
  input: { inviteId: string; userId: string; userEmail: string; action: 'accept' | 'decline' },
) {
  const email = input.userEmail.trim().toLowerCase();
  return db.transaction(async (tx) => {
    const [inv] = await tx
      .select()
      .from(enterpriseInvitations)
      .where(
        and(
          eq(enterpriseInvitations.id, input.inviteId),
          eq(enterpriseInvitations.kind, 'direct_email'),
          eq(enterpriseInvitations.targetEmail, email),
        ),
      );
    if (!inv) {
      throw new DomainError('NOT_FOUND', '未找到属于当前账号的邀请', { operation: 'members.invite.respond' });
    }
    if (inv.status !== 'pending' || new Date(inv.expiresAt).getTime() <= Date.now()) {
      throw new DomainError('CONFLICT', '该邀请已失效、已处理或已撤销', { operation: 'members.invite.respond' });
    }

    if (input.action === 'decline') {
      await tx
        .update(enterpriseInvitations)
        .set({ status: 'declined', acceptedAt: new Date(), acceptedByUserId: input.userId })
        .where(eq(enterpriseInvitations.id, inv.id));
      await appendAuditLog(tx, {
        enterpriseId: inv.enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: input.userId,
        action: 'members.invite_declined',
        targetType: 'enterprise_invitation',
        targetId: inv.id,
        outcome: 'allowed',
      });
      return { status: 'declined' as const, enterpriseId: inv.enterpriseId };
    }

    await tx
      .insert(enterpriseMemberships)
      .values({
        enterpriseId: inv.enterpriseId,
        userId: input.userId,
        role: 'member',
        permissionsJson: normalizePermissions(inv.permissionsJson),
        invitedByUserId: inv.createdByUserId,
      })
      .onConflictDoNothing({
        target: [enterpriseMemberships.enterpriseId, enterpriseMemberships.userId],
      });

    await tx
      .update(enterpriseInvitations)
      .set({
        status: 'accepted',
        usedCount: inv.usedCount + 1,
        acceptedAt: new Date(),
        acceptedByUserId: input.userId,
      })
      .where(eq(enterpriseInvitations.id, inv.id));

    await appendAuditLog(tx, {
      enterpriseId: inv.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'members.invite_accepted',
      targetType: 'enterprise_invitation',
      targetId: inv.id,
      outcome: 'allowed',
      metadata: { permissions: inv.permissionsJson },
    });

    return { status: 'accepted' as const, enterpriseId: inv.enterpriseId };
  });
}

export async function getPublicInvitationPreview(db: AppDatabase, rawToken: string) {
  const tokenHash = hashInviteToken(rawToken);
  const [row] = await db
    .select({
      enterpriseId: enterprises.id,
      enterpriseName: enterprises.name,
      enterpriseSlug: enterprises.slug,
      logoObjectKey: enterprises.logoObjectKey,
      presetLabel: enterpriseInvitations.presetLabel,
      permissions: enterpriseInvitations.permissionsJson,
      status: enterpriseInvitations.status,
      expiresAt: enterpriseInvitations.expiresAt,
      maxUses: enterpriseInvitations.maxUses,
      usedCount: enterpriseInvitations.usedCount,
    })
    .from(enterpriseInvitations)
    .innerJoin(enterprises, eq(enterpriseInvitations.enterpriseId, enterprises.id))
    .where(and(eq(enterpriseInvitations.kind, 'share_link'), eq(enterpriseInvitations.tokenHash, tokenHash)));

  if (!row) {
    throw new DomainError('NOT_FOUND', '邀请链接无效或不存在', { operation: 'members.link.preview' });
  }
  const expired = new Date(row.expiresAt).getTime() <= Date.now();
  const exhausted = row.usedCount >= row.maxUses;
  const available = row.status === 'pending' && !expired && !exhausted;
  const displayStatus =
    row.status === 'revoked'
      ? 'revoked'
      : expired
        ? 'expired'
        : exhausted
          ? 'exhausted'
          : row.status;

  return {
    enterpriseId: row.enterpriseId,
    enterpriseName: row.enterpriseName,
    enterpriseSlug: row.enterpriseSlug,
    hasLogo: Boolean(row.logoObjectKey),
    presetLabel: row.presetLabel,
    permissions: row.permissions,
    status: displayStatus,
    available,
    expiresAt: row.expiresAt.toISOString(),
  };
}

export async function acceptShareLinkInvitation(
  db: AppDatabase,
  input: { rawToken: string; userId: string },
) {
  const tokenHash = hashInviteToken(input.rawToken);
  return db.transaction(async (tx) => {
    const [inv] = await tx
      .select()
      .from(enterpriseInvitations)
      .where(and(eq(enterpriseInvitations.kind, 'share_link'), eq(enterpriseInvitations.tokenHash, tokenHash)));
    if (!inv) {
      throw new DomainError('NOT_FOUND', '邀请链接无效', { operation: 'members.link.accept' });
    }
    if (inv.status === 'revoked') {
      throw new DomainError('CONFLICT', '该邀请链接已被管理员撤销', { operation: 'members.link.accept' });
    }
    if (new Date(inv.expiresAt).getTime() <= Date.now()) {
      throw new DomainError('CONFLICT', '该邀请链接已过期，请联系负责人重新生成', { operation: 'members.link.accept' });
    }

    const [existing] = await tx
      .select({ id: enterpriseMemberships.id })
      .from(enterpriseMemberships)
      .where(
        and(
          eq(enterpriseMemberships.enterpriseId, inv.enterpriseId),
          eq(enterpriseMemberships.userId, input.userId),
        ),
      );
    if (existing) {
      return { enterpriseId: inv.enterpriseId, alreadyMember: true };
    }

    // Atomic conditional increment protects single-use and capped links against concurrent accepts.
    const [consumed] = await tx
      .update(enterpriseInvitations)
      .set({
        usedCount: sql`${enterpriseInvitations.usedCount} + 1`,
        status: sql`CASE WHEN ${enterpriseInvitations.usedCount} + 1 >= ${enterpriseInvitations.maxUses} THEN 'accepted' ELSE 'pending' END`,
        acceptedByUserId: input.userId,
        acceptedAt: new Date(),
      })
      .where(
        and(
          eq(enterpriseInvitations.id, inv.id),
          eq(enterpriseInvitations.status, 'pending'),
          gt(enterpriseInvitations.expiresAt, new Date()),
          sql`${enterpriseInvitations.usedCount} < ${enterpriseInvitations.maxUses}`,
        ),
      )
      .returning();

    if (!consumed) {
      throw new DomainError('CONFLICT', '该邀请链接使用次数已达上限或已失效', { operation: 'members.link.accept' });
    }

    await tx.insert(enterpriseMemberships).values({
      enterpriseId: inv.enterpriseId,
      userId: input.userId,
      role: 'member',
      permissionsJson: normalizePermissions(inv.permissionsJson),
      invitedByUserId: inv.createdByUserId,
    });

    await appendAuditLog(tx, {
      enterpriseId: inv.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'members.link_joined',
      targetType: 'enterprise_invitation',
      targetId: inv.id,
      outcome: 'allowed',
      metadata: { permissions: inv.permissionsJson },
    });

    return { enterpriseId: inv.enterpriseId, alreadyMember: false };
  });
}

export async function updateEnterpriseMemberPermissions(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    targetUserId: string;
    permissions: EnterprisePermission[];
    actorId: string;
    actorRole: MembershipRole;
    actorPermissions: EnterprisePermission[];
  },
) {
  const [target] = await db
    .select()
    .from(enterpriseMemberships)
    .where(
      and(
        eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
        eq(enterpriseMemberships.userId, input.targetUserId),
      ),
    );
  if (!target) {
    throw new DomainError('NOT_FOUND', '未找到该成员', { operation: 'members.permissions.update' });
  }
  if (target.role === 'owner') {
    throw new DomainError('FORBIDDEN', '无法修改负责人权限，负责人始终拥有全部权限', {
      operation: 'members.permissions.update',
    });
  }
  const normalized = normalizePermissions(input.permissions);
  if (!canGrantPermissions(input.actorRole, input.actorPermissions, normalized)) {
    throw new DomainError('FORBIDDEN', '不能授予自己未拥有的权限项', {
      operation: 'members.permissions.update',
      field: 'permissions',
    });
  }

  const nextRole: MembershipRole =
    normalized.length === ENTERPRISE_PERMISSIONS.length ? 'admin' : 'member';
  const [updated] = await db
    .update(enterpriseMemberships)
    .set({ permissionsJson: normalized, role: nextRole, updatedAt: new Date() })
    .where(eq(enterpriseMemberships.id, target.id))
    .returning();

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.actorId,
    action: 'members.permissions_updated',
    targetType: 'enterprise_membership',
    targetId: target.id,
    outcome: 'allowed',
    metadata: { targetUserId: input.targetUserId, permissions: normalized },
  });

  // Trigger reassignment alerts for open campaigns when assignee/reviewer loses required authority.
  if (!normalized.includes('campaign:create')) {
    const affected = await db
      .update(campaigns)
      .set({
        assigneeUserId: null,
        assignmentAlert: '原跟进人已失去「写稿与配图」权限，请重新指派',
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(campaigns.enterpriseId, input.enterpriseId),
          eq(campaigns.assigneeUserId, input.targetUserId),
          notInArray(campaigns.status, ['published', 'failed']),
        ),
      )
      .returning({ id: campaigns.id });
    if (affected.length > 0) {
      await appendAuditLog(db, {
        enterpriseId: input.enterpriseId,
        scope: 'enterprise',
        actorType: 'system',
        actorId: 'member_permission_cascade',
        action: 'campaign.assignment_alert_triggered',
        targetType: 'enterprise',
        targetId: input.enterpriseId,
        outcome: 'allowed',
        metadata: { targetUserId: input.targetUserId, roleSlot: 'assignee', count: affected.length },
      });
    }
  }
  if (!normalized.includes('campaign:review')) {
    const affected = await db
      .update(campaigns)
      .set({
        reviewerUserId: null,
        assignmentAlert: '原独立审校人已失去「审稿与发布」权限，请重新指派',
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(campaigns.enterpriseId, input.enterpriseId),
          eq(campaigns.reviewerUserId, input.targetUserId),
          notInArray(campaigns.status, ['published', 'failed']),
        ),
      )
      .returning({ id: campaigns.id });
    if (affected.length > 0) {
      await appendAuditLog(db, {
        enterpriseId: input.enterpriseId,
        scope: 'enterprise',
        actorType: 'system',
        actorId: 'member_permission_cascade',
        action: 'campaign.assignment_alert_triggered',
        targetType: 'enterprise',
        targetId: input.enterpriseId,
        outcome: 'allowed',
        metadata: { targetUserId: input.targetUserId, roleSlot: 'reviewer', count: affected.length },
      });
    }
  }

  return { userId: updated!.userId, role: updated!.role, permissions: normalized };
}

export async function listAssignableEnterpriseMembers(db: AppDatabase, enterpriseId: string) {
  const rows = await db
    .select({
      userId: enterpriseMemberships.userId,
      role: enterpriseMemberships.role,
      permissionsJson: enterpriseMemberships.permissionsJson,
      displayName: users.displayName,
      email: users.email,
    })
    .from(enterpriseMemberships)
    .innerJoin(users, eq(enterpriseMemberships.userId, users.id))
    .where(eq(enterpriseMemberships.enterpriseId, enterpriseId))
    .orderBy(asc(enterpriseMemberships.createdAt));

  return rows.map((row) => ({
    userId: row.userId,
    displayName: row.displayName,
    email: row.email,
    role: row.role,
    permissions: resolveEffectivePermissions(row.role, row.permissionsJson),
  }));
}

export async function removeEnterpriseMember(
  db: AppDatabase,
  input: { enterpriseId: string; targetUserId: string; actorId: string; isSelfLeave: boolean },
) {
  const [target] = await db
    .select()
    .from(enterpriseMemberships)
    .where(
      and(
        eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
        eq(enterpriseMemberships.userId, input.targetUserId),
      ),
    );
  if (!target) {
    throw new DomainError('NOT_FOUND', '未找到该成员', { operation: 'members.remove' });
  }
  if (target.role === 'owner') {
    throw new DomainError('FORBIDDEN', '负责人不能被移出或直接退出，请先将负责人转让给其他成员', {
      operation: 'members.remove',
    });
  }
  await db.delete(enterpriseMemberships).where(eq(enterpriseMemberships.id, target.id));

  // Clear removed member from open campaign assignments and flag reassignment alert.
  const affectedOpen = await db
    .select({ id: campaigns.id, assigneeUserId: campaigns.assigneeUserId, reviewerUserId: campaigns.reviewerUserId })
    .from(campaigns)
    .where(
      and(
        eq(campaigns.enterpriseId, input.enterpriseId),
        notInArray(campaigns.status, ['published', 'failed']),
        or(
          eq(campaigns.assigneeUserId, input.targetUserId),
          eq(campaigns.reviewerUserId, input.targetUserId),
        ),
      ),
    );
  for (const row of affectedOpen) {
    await db
      .update(campaigns)
      .set({
        assigneeUserId: row.assigneeUserId === input.targetUserId ? null : row.assigneeUserId,
        reviewerUserId: row.reviewerUserId === input.targetUserId ? null : row.reviewerUserId,
        assignmentAlert: '原指派成员已移出公司，请负责人重新指派',
        updatedAt: new Date(),
      })
      .where(eq(campaigns.id, row.id));
  }

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.actorId,
    action: input.isSelfLeave ? 'members.left' : 'members.removed',
    targetType: 'enterprise_membership',
    targetId: target.id,
    outcome: 'allowed',
    metadata: { targetUserId: input.targetUserId, affectedOpenCampaigns: affectedOpen.length },
  });
  return { removedUserId: input.targetUserId };
}

export async function transferEnterpriseOwner(
  db: AppDatabase,
  input: { enterpriseId: string; currentOwnerId: string; targetUserId: string },
) {
  if (input.currentOwnerId === input.targetUserId) {
    throw new DomainError('VALIDATION_ERROR', '目标成员已是当前负责人', { operation: 'members.transfer_owner' });
  }
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(enterpriseMemberships)
      .where(
        and(
          eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
          eq(enterpriseMemberships.userId, input.currentOwnerId),
        ),
      );
    const [target] = await tx
      .select()
      .from(enterpriseMemberships)
      .where(
        and(
          eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
          eq(enterpriseMemberships.userId, input.targetUserId),
        ),
      );
    if (!current || current.role !== 'owner') {
      throw new DomainError('FORBIDDEN', '仅当前负责人可执行转让操作', { operation: 'members.transfer_owner' });
    }
    if (!target) {
      throw new DomainError('NOT_FOUND', '目标成员不在本公司内', { operation: 'members.transfer_owner' });
    }

    const allPerms = [...ENTERPRISE_PERMISSIONS];
    await tx
      .update(enterpriseMemberships)
      .set({ role: 'admin', permissionsJson: allPerms, updatedAt: new Date() })
      .where(eq(enterpriseMemberships.id, current.id));
    await tx
      .update(enterpriseMemberships)
      .set({ role: 'owner', permissionsJson: allPerms, updatedAt: new Date() })
      .where(eq(enterpriseMemberships.id, target.id));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.currentOwnerId,
      action: 'members.owner_transferred',
      targetType: 'enterprise',
      targetId: input.enterpriseId,
      outcome: 'allowed',
      metadata: { fromUserId: input.currentOwnerId, toUserId: input.targetUserId },
    });

    return { newOwnerUserId: input.targetUserId };
  });
}

export async function updateEnterpriseDualReview(
  db: AppDatabase,
  input: { enterpriseId: string; enabled: boolean; actorId: string },
) {
  const [updated] = await db
    .update(enterprises)
    .set({ dualReviewEnabled: input.enabled })
    .where(eq(enterprises.id, input.enterpriseId))
    .returning({ id: enterprises.id, dualReviewEnabled: enterprises.dualReviewEnabled });
  if (!updated) {
    throw new DomainError('NOT_FOUND', 'AI 公司不存在', { operation: 'enterprise.dual_review' });
  }
  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.actorId,
    action: input.enabled ? 'enterprise.dual_review_enabled' : 'enterprise.dual_review_disabled',
    targetType: 'enterprise',
    targetId: input.enterpriseId,
    outcome: 'allowed',
  });
  return updated;
}

export async function updateEnterpriseGuardrailSettings(
  db: AppDatabase,
  input: { enterpriseId: string; xhsOverseasModelGuardEnabled: boolean; actorId: string },
) {
  const [updated] = await db
    .update(enterprises)
    .set({ xhsOverseasModelGuardEnabled: input.xhsOverseasModelGuardEnabled })
    .where(eq(enterprises.id, input.enterpriseId))
    .returning({
      id: enterprises.id,
      xhsOverseasModelGuardEnabled: enterprises.xhsOverseasModelGuardEnabled,
    });
  if (!updated) {
    throw new DomainError('NOT_FOUND', 'AI 公司不存在', { operation: 'enterprise.guardrails' });
  }
  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.actorId,
    action: 'enterprise.guardrails_updated',
    targetType: 'enterprise',
    targetId: input.enterpriseId,
    outcome: 'allowed',
    metadata: { xhsOverseasModelGuardEnabled: input.xhsOverseasModelGuardEnabled },
  });
  return updated;
}

export async function updateEnterpriseDefaultHandoffSettings(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    settings: DefaultHandoffSettings;
    actorId: string;
  },
): Promise<{ id: string; defaultHandoff: DefaultHandoffSettings | null }> {
  const normalizedReviewer = input.settings.defaultReviewerUserId || null;
  const normalizedPublishers: Record<string, string> = {};
  if (input.settings.defaultPublisherByPlatform) {
    for (const [rawPlatform, userId] of Object.entries(input.settings.defaultPublisherByPlatform)) {
      const platform = rawPlatform.trim().toLowerCase();
      if (!platform || !userId) continue;
      normalizedPublishers[platform] = userId;
    }
  }

  const candidateIds = [
    ...(normalizedReviewer ? [normalizedReviewer] : []),
    ...Object.values(normalizedPublishers),
  ];
  const uniqueIds = [...new Set(candidateIds)];

  if (uniqueIds.length > 0) {
    const memberRows = await db
      .select({
        userId: enterpriseMemberships.userId,
        role: enterpriseMemberships.role,
        permissionsJson: enterpriseMemberships.permissionsJson,
      })
      .from(enterpriseMemberships)
      .where(
        and(
          eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
          inArray(enterpriseMemberships.userId, uniqueIds),
        ),
      );

    const permsByUser = new Map(
      memberRows.map((row) => [row.userId, resolveEffectivePermissions(row.role, row.permissionsJson)]),
    );

    if (normalizedReviewer) {
      const reviewerPerms = permsByUser.get(normalizedReviewer);
      if (!reviewerPerms) {
        throw new DomainError('VALIDATION_ERROR', '默认审校人必须是本公司成员', {
          operation: 'enterprise.default_handoff.update',
          field: 'defaultReviewerUserId',
        });
      }
      if (!reviewerPerms.includes('campaign:review')) {
        throw new DomainError('VALIDATION_ERROR', '默认审校人需要拥有「审稿与发布」权限', {
          operation: 'enterprise.default_handoff.update',
          field: 'defaultReviewerUserId',
        });
      }
    }

    for (const [platform, publisherId] of Object.entries(normalizedPublishers)) {
      const publisherPerms = permsByUser.get(publisherId);
      if (!publisherPerms) {
        throw new DomainError('VALIDATION_ERROR', `平台 ${platform} 的默认外发人必须是本公司成员`, {
          operation: 'enterprise.default_handoff.update',
          field: 'defaultPublisherByPlatform',
        });
      }
      if (!publisherPerms.includes('channels:manage') && !publisherPerms.includes('campaign:review')) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `平台 ${platform} 的默认外发人需要拥有「渠道账号与采集管理」或「审稿与发布」权限`,
          { operation: 'enterprise.default_handoff.update', field: 'defaultPublisherByPlatform' },
        );
      }
    }
  }

  const nextSettings: DefaultHandoffSettings = {
    ...(normalizedReviewer !== null ? { defaultReviewerUserId: normalizedReviewer } : { defaultReviewerUserId: null }),
    ...(Object.keys(normalizedPublishers).length > 0
      ? { defaultPublisherByPlatform: normalizedPublishers }
      : {}),
  };

  const hasContent =
    nextSettings.defaultReviewerUserId !== null || Boolean(nextSettings.defaultPublisherByPlatform);
  const storedValue = hasContent ? nextSettings : null;

  const [updated] = await db
    .update(enterprises)
    .set({ defaultHandoffJson: storedValue })
    .where(eq(enterprises.id, input.enterpriseId))
    .returning({
      id: enterprises.id,
      defaultHandoffJson: enterprises.defaultHandoffJson,
    });
  if (!updated) {
    throw new DomainError('NOT_FOUND', 'AI 公司不存在', {
      operation: 'enterprise.default_handoff.update',
    });
  }

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.actorId,
    action: 'enterprise.default_handoff_updated',
    targetType: 'enterprise',
    targetId: input.enterpriseId,
    outcome: 'allowed',
    metadata: {
      defaultReviewerUserId: storedValue?.defaultReviewerUserId ?? null,
      platformCount: Object.keys(storedValue?.defaultPublisherByPlatform ?? {}).length,
    },
  });

  return {
    id: updated.id,
    defaultHandoff: updated.defaultHandoffJson ?? null,
  };
}
