import {
  DomainError,
  MEMORY_TIER_LIMITS,
  type AiRoleKey,
  type MemoryEpisodeScope,
  type MembershipRole,
} from '@dofwd-company/contracts';
import { memoryEpisodes, type AppDatabase } from '@dofwd-company/db';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { rankMemoriesWithDecay } from './memory-ranking.js';

export async function saveMemoryEpisode(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    scope: MemoryEpisodeScope;
    userId: string;
    roomId?: string | null;
    roleKey?: AiRoleKey | null;
    sessionId?: string | null;
    topic: string;
    summary: string;
    coveredCount?: number;
  },
) {
  const topic = input.topic.trim().slice(0, MEMORY_TIER_LIMITS.maxEpisodeTopicChars);
  const summary = input.summary.trim().slice(0, MEMORY_TIER_LIMITS.maxEpisodeSummaryChars);
  if (topic.length < 2 || summary.length < 4) {
    throw new DomainError('VALIDATION_ERROR', '情景摘要标题至少 2 字、内容至少 4 字', {
      operation: 'episode.save',
    });
  }
  const ownerUserId = input.scope === 'dm_ai' ? input.userId : null;
  const now = new Date();

  const matchConds = [
    eq(memoryEpisodes.enterpriseId, input.enterpriseId),
    eq(memoryEpisodes.scope, input.scope),
    eq(memoryEpisodes.topic, topic),
    isNull(memoryEpisodes.archivedAt),
    input.roomId ? eq(memoryEpisodes.roomId, input.roomId) : isNull(memoryEpisodes.roomId),
    input.roleKey ? eq(memoryEpisodes.roleKey, input.roleKey) : isNull(memoryEpisodes.roleKey),
    ownerUserId ? eq(memoryEpisodes.ownerUserId, ownerUserId) : isNull(memoryEpisodes.ownerUserId),
    input.sessionId ? eq(memoryEpisodes.sessionId, input.sessionId) : isNull(memoryEpisodes.sessionId),
  ];

  const [existing] = await db
    .select()
    .from(memoryEpisodes)
    .where(and(...matchConds))
    .limit(1);

  if (existing) {
    const [updated] = await db
      .update(memoryEpisodes)
      .set({
        summary,
        coveredCount: input.coveredCount ?? existing.coveredCount,
        updatedAt: now,
      })
      .where(eq(memoryEpisodes.id, existing.id))
      .returning();
    return updated!;
  }

  const [created] = await db
    .insert(memoryEpisodes)
    .values({
      enterpriseId: input.enterpriseId,
      scope: input.scope,
      roomId: input.roomId ?? null,
      roleKey: input.roleKey ?? null,
      ownerUserId,
      sessionId: input.sessionId ?? null,
      topic,
      summary,
      coveredCount: input.coveredCount ?? 0,
      createdByUserId: input.userId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return created!;
}

/**
 * Returns only active episodes visible to `viewerUserId`:
 * all `group` episodes plus the viewer's own `dm_ai` episodes (strict privacy isolation).
 */
export async function listVisibleEpisodes(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    viewerUserId: string;
    scope?: MemoryEpisodeScope;
    roleKey?: AiRoleKey;
    query?: string;
    limit?: number;
  },
) {
  const limit = Math.min(50, Math.max(1, input.limit ?? 20));
  const visibilityClause =
    input.scope === 'group'
      ? eq(memoryEpisodes.scope, 'group')
      : input.scope === 'dm_ai'
        ? and(eq(memoryEpisodes.scope, 'dm_ai'), eq(memoryEpisodes.ownerUserId, input.viewerUserId))
        : or(
            eq(memoryEpisodes.scope, 'group'),
            and(eq(memoryEpisodes.scope, 'dm_ai'), eq(memoryEpisodes.ownerUserId, input.viewerUserId)),
          );

  const conds = [
    eq(memoryEpisodes.enterpriseId, input.enterpriseId),
    isNull(memoryEpisodes.archivedAt),
    visibilityClause!,
  ];
  if (input.roleKey) {
    conds.push(or(isNull(memoryEpisodes.roleKey), eq(memoryEpisodes.roleKey, input.roleKey))!);
  }

  const rows = await db
    .select()
    .from(memoryEpisodes)
    .where(and(...conds))
    .orderBy(desc(memoryEpisodes.updatedAt))
    .limit(100);

  if (!input.query?.trim()) {
    return { episodes: rows.slice(0, limit), truncated: rows.length > limit };
  }

  const ranked = rankMemoriesWithDecay(
    rows.map((r) => ({
      ...r,
      tier: 'archive' as const,
      title: r.topic,
      text: r.summary,
      updatedAtMs: r.updatedAt.getTime(),
      lastAccessedAtMs: null,
    })),
    input.query,
    Date.now(),
    { maxChars: MEMORY_TIER_LIMITS.maxSearchChars, limit },
  );

  return {
    episodes: ranked.items.map(({ tier: _t, title: _ti, text: _tx, updatedAtMs: _u, lastAccessedAtMs: _l, ...row }) => row),
    truncated: ranked.truncated,
  };
}

/**
 * Resolves up to `limit` compact recent episodes for runtime injection.
 * Group sessions strictly receive ONLY `scope = 'group'` episodes.
 */
export async function listRecentEpisodesForContext(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roleKey?: AiRoleKey | null;
    viewerUserId?: string | null;
    isGroupSession: boolean;
    limit?: number;
  },
) {
  const limit = Math.min(10, Math.max(1, input.limit ?? 3));
  const visibility =
    input.isGroupSession || !input.viewerUserId
      ? eq(memoryEpisodes.scope, 'group')
      : or(
          eq(memoryEpisodes.scope, 'group'),
          and(eq(memoryEpisodes.scope, 'dm_ai'), eq(memoryEpisodes.ownerUserId, input.viewerUserId)),
        );

  const conds = [
    eq(memoryEpisodes.enterpriseId, input.enterpriseId),
    isNull(memoryEpisodes.archivedAt),
    visibility!,
  ];
  if (input.roleKey) {
    conds.push(or(isNull(memoryEpisodes.roleKey), eq(memoryEpisodes.roleKey, input.roleKey))!);
  }

  return db
    .select({
      id: memoryEpisodes.id,
      scope: memoryEpisodes.scope,
      topic: memoryEpisodes.topic,
      summary: memoryEpisodes.summary,
      updatedAt: memoryEpisodes.updatedAt,
    })
    .from(memoryEpisodes)
    .where(and(...conds))
    .orderBy(desc(memoryEpisodes.updatedAt))
    .limit(limit);
}

export async function archiveMemoryEpisode(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    episodeId: string;
    actorUserId: string;
    actorRole: MembershipRole;
  },
) {
  const [existing] = await db
    .select()
    .from(memoryEpisodes)
    .where(and(eq(memoryEpisodes.id, input.episodeId), eq(memoryEpisodes.enterpriseId, input.enterpriseId)))
    .limit(1);

  if (!existing) {
    throw new DomainError('NOT_FOUND', '情景摘要不存在', { operation: 'episode.archive' });
  }
  if (
    existing.scope === 'dm_ai' &&
    existing.ownerUserId &&
    existing.ownerUserId !== input.actorUserId &&
    input.actorRole !== 'owner'
  ) {
    throw new DomainError('FORBIDDEN', '无权遗忘其他成员的私聊情景摘要', {
      operation: 'episode.archive',
    });
  }

  const [updated] = await db
    .update(memoryEpisodes)
    .set({ archivedAt: new Date(), updatedAt: new Date() })
    .where(eq(memoryEpisodes.id, existing.id))
    .returning();
  return updated!;
}
