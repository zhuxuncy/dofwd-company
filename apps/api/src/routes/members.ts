import {
  createEnterpriseInvitationSchema,
  DomainError,
  defaultHandoffSettingsSchema,
  transferEnterpriseOwnerSchema,
  updateDualReviewSchema,
  updateEnterpriseGuardrailsSchema,
  updateMemberPermissionsSchema,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  acceptShareLinkInvitation,
  createEnterpriseInvitation,
  getPublicInvitationPreview,
  listAssignableEnterpriseMembers,
  listEnterpriseMembersAndInvites,
  listUserPendingInvitations,
  removeEnterpriseMember,
  respondDirectInvitation,
  revokeEnterpriseInvitation,
  transferEnterpriseOwner,
  updateEnterpriseDefaultHandoffSettings,
  updateEnterpriseDualReview,
  updateEnterpriseGuardrailSettings,
  updateEnterpriseMemberPermissions,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import {
  requireEnterpriseMember,
  requireEnterprisePermission,
  requireUser,
} from '../plugins/auth.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

export function registerMemberRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService },
): void {
  const { db } = deps;

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/members',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const data = await listEnterpriseMembersAndInvites(db, enterpriseId);
      return reply.send(data);
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/members/assignable',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const members = await listAssignableEnterpriseMembers(db, enterpriseId);
      return reply.send({ members });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/invitations',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user, role, permissions } = await requireEnterprisePermission(
        request,
        deps,
        enterpriseId,
        'members:manage',
      );
      const input = parseOrThrow(createEnterpriseInvitationSchema, request.body, 'members.invite.create');
      const result = await createEnterpriseInvitation(db, {
        enterpriseId,
        ...input,
        actorId: user.id,
        actorRole: role,
        actorPermissions: permissions,
      });
      return reply.code(201).send(result);
    },
  );

  app.delete<{ Params: { enterpriseId: string; inviteId: string } }>(
    '/api/enterprises/:enterpriseId/invitations/:inviteId',
    async (request, reply) => {
      const { enterpriseId, inviteId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const result = await revokeEnterpriseInvitation(db, { enterpriseId, inviteId, actorId: user.id });
      return reply.send(result);
    },
  );

  app.patch<{ Params: { enterpriseId: string; userId: string } }>(
    '/api/enterprises/:enterpriseId/members/:userId/permissions',
    async (request, reply) => {
      const { enterpriseId, userId: targetUserId } = request.params;
      const { user, role, permissions } = await requireEnterprisePermission(
        request,
        deps,
        enterpriseId,
        'members:manage',
      );
      const input = parseOrThrow(updateMemberPermissionsSchema, request.body, 'members.permissions.update');
      const result = await updateEnterpriseMemberPermissions(db, {
        enterpriseId,
        targetUserId,
        permissions: input.permissions,
        actorId: user.id,
        actorRole: role,
        actorPermissions: permissions,
      });
      return reply.send(result);
    },
  );

  app.delete<{ Params: { enterpriseId: string; userId: string } }>(
    '/api/enterprises/:enterpriseId/members/:userId',
    async (request, reply) => {
      const { enterpriseId, userId: targetUserId } = request.params;
      const ctx = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const isSelfLeave = ctx.user.id === targetUserId;
      if (!isSelfLeave && !ctx.permissions.includes('members:manage')) {
        throw new DomainError('FORBIDDEN', '当前账号缺少「成员与权限管理」权限，无法移出其他成员', {
          operation: 'members.remove',
        });
      }
      const result = await removeEnterpriseMember(db, {
        enterpriseId,
        targetUserId,
        actorId: ctx.user.id,
        isSelfLeave,
      });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/members/transfer-owner',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'owner');
      const input = parseOrThrow(transferEnterpriseOwnerSchema, request.body, 'members.transfer_owner');
      const result = await transferEnterpriseOwner(db, {
        enterpriseId,
        currentOwnerId: user.id,
        targetUserId: input.targetUserId,
      });
      return reply.send(result);
    },
  );

  app.patch<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/settings/dual-review',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const input = parseOrThrow(updateDualReviewSchema, request.body, 'enterprise.dual_review');
      const result = await updateEnterpriseDualReview(db, {
        enterpriseId,
        enabled: input.enabled,
        actorId: user.id,
      });
      return reply.send(result);
    },
  );

  app.patch<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/settings/guardrails',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const input = parseOrThrow(updateEnterpriseGuardrailsSchema, request.body, 'enterprise.guardrails');
      const result = await updateEnterpriseGuardrailSettings(db, {
        enterpriseId,
        xhsOverseasModelGuardEnabled: input.xhsOverseasModelGuardEnabled,
        actorId: user.id,
      });
      return reply.send(result);
    },
  );

  app.patch<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/settings/handoff',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const input = parseOrThrow(defaultHandoffSettingsSchema, request.body ?? {}, 'enterprise.handoff');
      const result = await updateEnterpriseDefaultHandoffSettings(db, {
        enterpriseId,
        settings: input,
        actorId: user.id,
      });
      return reply.send(result);
    },
  );

  /* --- Personal direct inbox invitations --- */

  app.get('/api/personal/invitations', async (request, reply) => {
    const user = await requireUser(request, deps);
    const invitations = await listUserPendingInvitations(db, user.email);
    return reply.send({ invitations });
  });

  app.post<{ Params: { inviteId: string } }>(
    '/api/personal/invitations/:inviteId/accept',
    async (request, reply) => {
      const user = await requireUser(request, deps);
      const result = await respondDirectInvitation(db, {
        inviteId: request.params.inviteId,
        userId: user.id,
        userEmail: user.email,
        action: 'accept',
      });
      return reply.send(result);
    },
  );

  app.post<{ Params: { inviteId: string } }>(
    '/api/personal/invitations/:inviteId/decline',
    async (request, reply) => {
      const user = await requireUser(request, deps);
      const result = await respondDirectInvitation(db, {
        inviteId: request.params.inviteId,
        userId: user.id,
        userEmail: user.email,
        action: 'decline',
      });
      return reply.send(result);
    },
  );

  /* --- Public share-link preview & authenticated join --- */

  app.get<{ Params: { token: string } }>(
    '/api/public/invitations/:token',
    async (request, reply) => {
      const preview = await getPublicInvitationPreview(db, request.params.token);
      return reply.send(preview);
    },
  );

  app.post<{ Params: { token: string } }>(
    '/api/invitations/:token/accept',
    async (request, reply) => {
      const user = await requireUser(request, deps);
      const result = await acceptShareLinkInvitation(db, {
        rawToken: request.params.token,
        userId: user.id,
      });
      return reply.send(result);
    },
  );
}
