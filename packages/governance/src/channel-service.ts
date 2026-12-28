import { randomBytes } from 'node:crypto';
import {
  buildPaginationMeta,
  CREATOR_PLATFORM_META,
  CREATOR_PLATFORMS,
  DomainError,
  type ChannelAccountStatus,
  type ChannelContentItemRecord,
  type ChannelDailyTrendPoint,
  type ChannelDashboardResponse,
  type ChannelIngestTrack,
  type ChannelPlatformSummary,
  type ChannelSyncRunRecord,
  type ChannelSyncSource,
  type CreatorChannelAccountRecord,
  type CreatorPlatform,
  type PaginationMeta,
} from '@dofwd-company/contracts';
import {
  campaigns,
  channelContentItems,
  channelContentSnapshots,
  channelMetricSnapshots,
  channelSyncRuns,
  creatorChannelAccounts,
  enterprises,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, count, desc, eq, gte, ilike, inArray, sql } from 'drizzle-orm';
import {
  decryptChannelSecret,
  encryptChannelSecret,
  hashWebhookToken,
  maskChannelSecretHint,
  verifyWebhookSignature,
  verifyWebhookToken,
} from './channel-crypto.js';
import { appendAuditLog } from './control-service.js';

export interface ChannelSnapshotUpsertInput {
  snapshotDate: string;
  followers: number;
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  clicks: number;
}

export interface ChannelContentUpsertInput {
  externalContentId: string;
  title: string;
  contentUrl?: string | null;
  publishedAt?: string | null;
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  clicks: number;
  linkedCampaignId?: string | null;
  snapshotDate?: string;
  snapshotAt?: string | null;
}

/**
 * Explicit projection that never leaks encryptedCredentials, webhookSecretEncrypted, or webhookTokenHash.
 */
function toPublicAccountRecord(
  row: typeof creatorChannelAccounts.$inferSelect,
): CreatorChannelAccountRecord {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    platform: row.platform as CreatorPlatform,
    displayName: row.displayName,
    accountHandle: row.accountHandle,
    externalAccountId: row.externalAccountId,
    ingestTrack: row.ingestTrack as ChannelIngestTrack,
    status: row.status as ChannelAccountStatus,
    hasCredentials: Boolean(row.encryptedCredentials),
    credentialHint: row.credentialHint,
    webhookTokenHint: row.webhookTokenHint,
    webhookPath: `/api/webhooks/channels/${row.id}`,
    lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
    lastSyncStatus: (row.lastSyncStatus as 'success' | 'failed' | null) ?? null,
    lastSyncError: row.lastSyncError,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function parsePublishedAt(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export async function listChannelAccounts(
  db: AppDatabase,
  enterpriseId: string,
  platform?: CreatorPlatform,
): Promise<CreatorChannelAccountRecord[]> {
  const conditions = [eq(creatorChannelAccounts.enterpriseId, enterpriseId)];
  if (platform) conditions.push(eq(creatorChannelAccounts.platform, platform));
  const rows = await db
    .select()
    .from(creatorChannelAccounts)
    .where(and(...conditions))
    .orderBy(desc(creatorChannelAccounts.createdAt));
  return rows.map(toPublicAccountRecord);
}

export async function createChannelAccount(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    platform: CreatorPlatform;
    displayName: string;
    accountHandle?: string | null;
    externalAccountId?: string | null;
    ingestTrack: ChannelIngestTrack;
    apiCredential?: string | null;
  },
  secretKey: string,
): Promise<{ account: CreatorChannelAccountRecord; webhookSecretOnce: string }> {
  if (input.ingestTrack === 'official_api' && !CREATOR_PLATFORM_META[input.platform].supportsOfficialApi) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `${CREATOR_PLATFORM_META[input.platform].name}暂不支持官方 API 直连，请选择 CSV / Webhook 轨道`,
      { operation: 'channel.account.create', field: 'ingestTrack' },
    );
  }

  const webhookSecretPlain = randomBytes(32).toString('hex');
  const webhookSecretEncrypted = encryptChannelSecret(webhookSecretPlain, secretKey);
  const webhookTokenHash = hashWebhookToken(webhookSecretPlain);
  const webhookTokenHint = maskChannelSecretHint(webhookSecretPlain);

  const trimmedCred = input.apiCredential?.trim() || null;
  const encryptedCredentials = trimmedCred ? encryptChannelSecret(trimmedCred, secretKey) : null;
  const credentialHint = maskChannelSecretHint(trimmedCred);

  const [created] = await db
    .insert(creatorChannelAccounts)
    .values({
      enterpriseId: input.enterpriseId,
      platform: input.platform,
      displayName: input.displayName,
      accountHandle: input.accountHandle?.trim() || null,
      externalAccountId: input.externalAccountId?.trim() || null,
      ingestTrack: input.ingestTrack,
      status: 'active',
      encryptedCredentials,
      credentialHint,
      webhookSecretEncrypted,
      webhookTokenHash,
      webhookTokenHint,
      createdByUserId: input.userId,
    })
    .returning();

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.userId,
    action: 'channel.account.create',
    targetType: 'creator_channel_account',
    targetId: created!.id,
    outcome: 'allowed',
    metadata: { platform: input.platform, ingestTrack: input.ingestTrack, hasCredentials: Boolean(encryptedCredentials) },
  });

  return {
    account: toPublicAccountRecord(created!),
    webhookSecretOnce: webhookSecretPlain,
  };
}

export async function updateChannelAccount(
  db: AppDatabase,
  enterpriseId: string,
  accountId: string,
  userId: string,
  patch: {
    displayName?: string;
    accountHandle?: string | null;
    externalAccountId?: string | null;
    status?: ChannelAccountStatus;
    ingestTrack?: ChannelIngestTrack;
    apiCredential?: string | null;
  },
  secretKey: string,
): Promise<CreatorChannelAccountRecord> {
  const [existing] = await db
    .select()
    .from(creatorChannelAccounts)
    .where(
      and(
        eq(creatorChannelAccounts.id, accountId),
        eq(creatorChannelAccounts.enterpriseId, enterpriseId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '创作者渠道账号不存在', {
      operation: 'channel.account.update',
      field: 'accountId',
    });
  }

  const nextTrack = patch.ingestTrack ?? (existing.ingestTrack as ChannelIngestTrack);
  if (
    nextTrack === 'official_api' &&
    !CREATOR_PLATFORM_META[existing.platform as CreatorPlatform].supportsOfficialApi
  ) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `${CREATOR_PLATFORM_META[existing.platform as CreatorPlatform].name}暂不支持官方 API 直连`,
      { operation: 'channel.account.update', field: 'ingestTrack' },
    );
  }

  const updateValues: Partial<typeof creatorChannelAccounts.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (patch.displayName !== undefined) updateValues.displayName = patch.displayName;
  if (patch.accountHandle !== undefined) updateValues.accountHandle = patch.accountHandle?.trim() || null;
  if (patch.externalAccountId !== undefined) updateValues.externalAccountId = patch.externalAccountId?.trim() || null;
  if (patch.status !== undefined) updateValues.status = patch.status;
  if (patch.ingestTrack !== undefined) updateValues.ingestTrack = patch.ingestTrack;

  if (patch.apiCredential !== undefined) {
    const trimmed = patch.apiCredential?.trim() || null;
    updateValues.encryptedCredentials = trimmed ? encryptChannelSecret(trimmed, secretKey) : null;
    updateValues.credentialHint = maskChannelSecretHint(trimmed);
  }

  const [updated] = await db
    .update(creatorChannelAccounts)
    .set(updateValues)
    .where(eq(creatorChannelAccounts.id, accountId))
    .returning();

  await appendAuditLog(db, {
    enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: userId,
    action: 'channel.account.update',
    targetType: 'creator_channel_account',
    targetId: accountId,
    outcome: 'allowed',
    metadata: { rotatedCredential: patch.apiCredential !== undefined, status: updated!.status },
  });

  return toPublicAccountRecord(updated!);
}

export async function rotateChannelWebhookSecret(
  db: AppDatabase,
  enterpriseId: string,
  accountId: string,
  userId: string,
  secretKey: string,
): Promise<{ account: CreatorChannelAccountRecord; webhookSecretOnce: string }> {
  const [existing] = await db
    .select()
    .from(creatorChannelAccounts)
    .where(
      and(
        eq(creatorChannelAccounts.id, accountId),
        eq(creatorChannelAccounts.enterpriseId, enterpriseId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '创作者渠道账号不存在', {
      operation: 'channel.webhook.rotate',
      field: 'accountId',
    });
  }

  const nextSecret = randomBytes(32).toString('hex');
  const [updated] = await db
    .update(creatorChannelAccounts)
    .set({
      webhookSecretEncrypted: encryptChannelSecret(nextSecret, secretKey),
      webhookTokenHash: hashWebhookToken(nextSecret),
      webhookTokenHint: maskChannelSecretHint(nextSecret),
      updatedAt: new Date(),
    })
    .where(eq(creatorChannelAccounts.id, accountId))
    .returning();

  await appendAuditLog(db, {
    enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: userId,
    action: 'channel.webhook.rotate',
    targetType: 'creator_channel_account',
    targetId: accountId,
    outcome: 'allowed',
  });

  return {
    account: toPublicAccountRecord(updated!),
    webhookSecretOnce: nextSecret,
  };
}

export async function deleteChannelAccount(
  db: AppDatabase,
  enterpriseId: string,
  accountId: string,
  userId: string,
): Promise<{ deletedId: string }> {
  const [existing] = await db
    .select({ id: creatorChannelAccounts.id, platform: creatorChannelAccounts.platform, displayName: creatorChannelAccounts.displayName })
    .from(creatorChannelAccounts)
    .where(
      and(
        eq(creatorChannelAccounts.id, accountId),
        eq(creatorChannelAccounts.enterpriseId, enterpriseId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '创作者渠道账号不存在', {
      operation: 'channel.account.delete',
      field: 'accountId',
    });
  }

  await db.delete(creatorChannelAccounts).where(eq(creatorChannelAccounts.id, accountId));
  await appendAuditLog(db, {
    enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: userId,
    action: 'channel.account.delete',
    targetType: 'creator_channel_account',
    targetId: accountId,
    outcome: 'allowed',
    metadata: { platform: existing.platform, displayName: existing.displayName },
  });

  return { deletedId: accountId };
}

export async function getChannelAccountForSync(
  db: AppDatabase,
  enterpriseId: string,
  accountId: string,
  secretKey: string,
): Promise<{
  account: CreatorChannelAccountRecord;
  apiCredential: string | null;
}> {
  const [row] = await db
    .select()
    .from(creatorChannelAccounts)
    .where(
      and(
        eq(creatorChannelAccounts.id, accountId),
        eq(creatorChannelAccounts.enterpriseId, enterpriseId),
      ),
    );
  if (!row) {
    throw new DomainError('NOT_FOUND', '创作者渠道账号不存在', {
      operation: 'channel.sync',
      field: 'accountId',
    });
  }
  const apiCredential = row.encryptedCredentials
    ? decryptChannelSecret(row.encryptedCredentials, secretKey)
    : null;
  return {
    account: toPublicAccountRecord(row),
    apiCredential,
  };
}

export async function verifyAndLoadWebhookAccount(
  db: AppDatabase,
  accountId: string,
  rawBody: Buffer,
  headers: {
    signature?: string | string[];
    token?: string | string[];
  },
  secretKey: string,
): Promise<{
  accountId: string;
  enterpriseId: string;
  enterpriseName: string;
  platform: CreatorPlatform;
  displayName: string;
  accountHandle: string | null;
  status: ChannelAccountStatus;
  lastSyncAt: string | null;
}> {
  const uuidOk = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(accountId);
  if (!uuidOk) {
    throw new DomainError('NOT_FOUND', '渠道 Webhook 目标不存在', { operation: 'channel.webhook' });
  }

  const [row] = await db
    .select({
      id: creatorChannelAccounts.id,
      enterpriseId: creatorChannelAccounts.enterpriseId,
      platform: creatorChannelAccounts.platform,
      displayName: creatorChannelAccounts.displayName,
      accountHandle: creatorChannelAccounts.accountHandle,
      status: creatorChannelAccounts.status,
      lastSyncAt: creatorChannelAccounts.lastSyncAt,
      webhookSecretEncrypted: creatorChannelAccounts.webhookSecretEncrypted,
      webhookTokenHash: creatorChannelAccounts.webhookTokenHash,
      enterpriseStatus: enterprises.status,
      enterpriseName: enterprises.name,
    })
    .from(creatorChannelAccounts)
    .innerJoin(enterprises, eq(creatorChannelAccounts.enterpriseId, enterprises.id))
    .where(eq(creatorChannelAccounts.id, accountId));

  if (!row) {
    throw new DomainError('NOT_FOUND', '渠道 Webhook 目标不存在', { operation: 'channel.webhook' });
  }
  if (row.enterpriseStatus !== 'active') {
    throw new DomainError('FORBIDDEN', '所属企业已暂停，拒绝接收 Webhook 数据', { operation: 'channel.webhook' });
  }
  if (row.status === 'paused') {
    throw new DomainError('FORBIDDEN', '该渠道账号已暂停接收同步数据', { operation: 'channel.webhook' });
  }

  const sigRaw = Array.isArray(headers.signature) ? headers.signature[0] : headers.signature;
  const tokRaw = Array.isArray(headers.token) ? headers.token[0] : headers.token;

  let authenticated = false;
  if (sigRaw) {
    const webhookSecret = decryptChannelSecret(row.webhookSecretEncrypted, secretKey);
    authenticated = verifyWebhookSignature(rawBody, webhookSecret, sigRaw);
  } else if (tokRaw) {
    authenticated = verifyWebhookToken(tokRaw, row.webhookTokenHash);
  }

  if (!authenticated) {
    throw new DomainError('UNAUTHORIZED', 'Webhook 签名或令牌校验失败', {
      operation: 'channel.webhook',
    });
  }

  return {
    accountId: row.id,
    enterpriseId: row.enterpriseId,
    enterpriseName: row.enterpriseName,
    platform: row.platform as CreatorPlatform,
    displayName: row.displayName,
    accountHandle: row.accountHandle,
    status: row.status as ChannelAccountStatus,
    lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
  };
}

function normalizeContentUrlForMatch(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    if (!host) return null;
    return `${host}${pathname}`;
  } catch {
    return null;
  }
}

function normalizeTitleForMatch(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[\s#！!？?。.,，、：:；;“”"'（）()[\]【】]/g, '');
  return cleaned.length >= 4 ? cleaned : null;
}

export async function ingestChannelData(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    accountId: string;
    platform: CreatorPlatform;
    source: ChannelSyncSource;
    triggeredByUserId: string | null;
    snapshots: ChannelSnapshotUpsertInput[];
    contents: ChannelContentUpsertInput[];
  },
): Promise<{
  run: ChannelSyncRunRecord;
  snapshotsUpserted: number;
  contentsUpserted: number;
  autoLinkedCampaigns: number;
}> {
  const [account] = await db
    .select({ id: creatorChannelAccounts.id, displayName: creatorChannelAccounts.displayName })
    .from(creatorChannelAccounts)
    .where(
      and(
        eq(creatorChannelAccounts.id, input.accountId),
        eq(creatorChannelAccounts.enterpriseId, input.enterpriseId),
      ),
    );
  if (!account) {
    throw new DomainError('NOT_FOUND', '创作者渠道账号不存在', { operation: 'channel.ingest' });
  }

  // Preload eligible enterprise campaigns once for automatic URL-first, title-second matching (REQ-043).
  const needsAutoLink = input.contents.some((c) => !c.linkedCampaignId);
  const candidateCampaigns = needsAutoLink
    ? await db
        .select({
          id: campaigns.id,
          publishedUrl: campaigns.publishedUrl,
          title: campaigns.title,
          copyHeadline: campaigns.copyHeadline,
        })
        .from(campaigns)
        .where(
          and(
            eq(campaigns.enterpriseId, input.enterpriseId),
            inArray(campaigns.status, ['approved', 'exported', 'published']),
          ),
        )
        .orderBy(desc(campaigns.updatedAt))
    : [];

  const campaignIdByNormalizedUrl = new Map<string, string>();
  const campaignIdByNormalizedTitle = new Map<string, string>();
  for (const camp of candidateCampaigns) {
    const normUrl = normalizeContentUrlForMatch(camp.publishedUrl);
    if (normUrl && !campaignIdByNormalizedUrl.has(normUrl)) {
      campaignIdByNormalizedUrl.set(normUrl, camp.id);
    }
    const normHeadline = normalizeTitleForMatch(camp.copyHeadline);
    if (normHeadline && !campaignIdByNormalizedTitle.has(normHeadline)) {
      campaignIdByNormalizedTitle.set(normHeadline, camp.id);
    }
    const normTitle = normalizeTitleForMatch(camp.title);
    if (normTitle && !campaignIdByNormalizedTitle.has(normTitle)) {
      campaignIdByNormalizedTitle.set(normTitle, camp.id);
    }
  }

  let autoLinkedCampaigns = 0;
  const now = new Date();
  const runRow = await db.transaction(async (tx) => {
    for (const snap of input.snapshots) {
      await tx
        .insert(channelMetricSnapshots)
        .values({
          enterpriseId: input.enterpriseId,
          accountId: input.accountId,
          platform: input.platform,
          snapshotDate: snap.snapshotDate,
          followers: snap.followers,
          views: snap.views,
          likes: snap.likes,
          bookmarks: snap.bookmarks,
          comments: snap.comments,
          shares: snap.shares,
          clicks: snap.clicks,
          source: input.source,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            channelMetricSnapshots.enterpriseId,
            channelMetricSnapshots.accountId,
            channelMetricSnapshots.snapshotDate,
          ],
          set: {
            followers: sql`excluded.followers`,
            views: sql`excluded.views`,
            likes: sql`excluded.likes`,
            bookmarks: sql`excluded.bookmarks`,
            comments: sql`excluded.comments`,
            shares: sql`excluded.shares`,
            clicks: sql`excluded.clicks`,
            source: sql`excluded.source`,
            updatedAt: now,
          },
        });
    }

    for (const item of input.contents) {
      let resolvedLinkedCampaignId: string | null = item.linkedCampaignId ?? null;
      if (!resolvedLinkedCampaignId) {
        const normUrl = normalizeContentUrlForMatch(item.contentUrl);
        const byUrl = normUrl ? campaignIdByNormalizedUrl.get(normUrl) : undefined;
        const normTitle = normalizeTitleForMatch(item.title);
        const byTitle = normTitle ? campaignIdByNormalizedTitle.get(normTitle) : undefined;
        if (byUrl || byTitle) {
          resolvedLinkedCampaignId = byUrl ?? byTitle ?? null;
          autoLinkedCampaigns += 1;
        }
      }

      const [upsertedItem] = await tx
        .insert(channelContentItems)
        .values({
          enterpriseId: input.enterpriseId,
          accountId: input.accountId,
          platform: input.platform,
          externalContentId: item.externalContentId,
          title: item.title,
          contentUrl: item.contentUrl ?? null,
          publishedAt: parsePublishedAt(item.publishedAt),
          views: item.views,
          likes: item.likes,
          bookmarks: item.bookmarks,
          comments: item.comments,
          shares: item.shares,
          clicks: item.clicks,
          linkedCampaignId: resolvedLinkedCampaignId,
          source: input.source,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            channelContentItems.enterpriseId,
            channelContentItems.accountId,
            channelContentItems.externalContentId,
          ],
          set: {
            title: sql`excluded.title`,
            contentUrl: sql`coalesce(excluded.content_url, ${channelContentItems.contentUrl})`,
            publishedAt: sql`coalesce(excluded.published_at, ${channelContentItems.publishedAt})`,
            views: sql`excluded.views`,
            likes: sql`excluded.likes`,
            bookmarks: sql`excluded.bookmarks`,
            comments: sql`excluded.comments`,
            shares: sql`excluded.shares`,
            clicks: sql`excluded.clicks`,
            linkedCampaignId: sql`coalesce(${channelContentItems.linkedCampaignId}, excluded.linked_campaign_id)`,
            source: sql`excluded.source`,
            updatedAt: now,
          },
        })
        .returning({ id: channelContentItems.id });

      if (upsertedItem) {
        const snapAt = parsePublishedAt(item.snapshotAt) ?? now;
        const snapDate = item.snapshotDate ?? snapAt.toISOString().slice(0, 10);
        await tx
          .insert(channelContentSnapshots)
          .values({
            enterpriseId: input.enterpriseId,
            accountId: input.accountId,
            contentItemId: upsertedItem.id,
            platform: input.platform,
            snapshotDate: snapDate,
            snapshotAt: snapAt,
            views: item.views,
            likes: item.likes,
            bookmarks: item.bookmarks,
            comments: item.comments,
            shares: item.shares,
            clicks: item.clicks,
            source: input.source,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              channelContentSnapshots.enterpriseId,
              channelContentSnapshots.contentItemId,
              channelContentSnapshots.snapshotDate,
            ],
            set: {
              snapshotAt: snapAt,
              views: sql`excluded.views`,
              likes: sql`excluded.likes`,
              bookmarks: sql`excluded.bookmarks`,
              comments: sql`excluded.comments`,
              shares: sql`excluded.shares`,
              clicks: sql`excluded.clicks`,
              source: sql`excluded.source`,
              updatedAt: now,
            },
          });
      }
    }

    await tx
      .update(creatorChannelAccounts)
      .set({
        lastSyncAt: now,
        lastSyncStatus: 'success',
        lastSyncError: null,
        updatedAt: now,
      })
      .where(eq(creatorChannelAccounts.id, input.accountId));

    const [createdRun] = await tx
      .insert(channelSyncRuns)
      .values({
        enterpriseId: input.enterpriseId,
        accountId: input.accountId,
        platform: input.platform,
        triggerSource: input.source,
        status: 'success',
        snapshotsUpserted: input.snapshots.length,
        contentsUpserted: input.contents.length,
        triggeredByUserId: input.triggeredByUserId,
      })
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: input.triggeredByUserId ? 'user' : 'system',
      actorId: input.triggeredByUserId ?? `webhook:${input.accountId}`,
      action: 'channel.data.ingest',
      targetType: 'creator_channel_account',
      targetId: input.accountId,
      outcome: 'allowed',
      metadata: {
        source: input.source,
        snapshotsUpserted: input.snapshots.length,
        contentsUpserted: input.contents.length,
        autoLinkedCampaigns,
      },
    });

    return createdRun!;
  });

  return {
    run: {
      id: runRow.id,
      accountId: runRow.accountId,
      accountName: account.displayName,
      platform: runRow.platform as CreatorPlatform,
      triggerSource: runRow.triggerSource as ChannelSyncSource,
      status: runRow.status as 'success' | 'failed',
      snapshotsUpserted: runRow.snapshotsUpserted,
      contentsUpserted: runRow.contentsUpserted,
      errorMessage: runRow.errorMessage,
      triggeredByUserId: runRow.triggeredByUserId,
      createdAt: runRow.createdAt.toISOString(),
    },
    snapshotsUpserted: input.snapshots.length,
    contentsUpserted: input.contents.length,
    autoLinkedCampaigns,
  };
}

export async function recordFailedChannelSync(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    accountId: string;
    platform: CreatorPlatform;
    source: ChannelSyncSource;
    triggeredByUserId: string | null;
    errorMessage: string;
  },
): Promise<void> {
  const now = new Date();
  const safeError = input.errorMessage.slice(0, 500);
  await db
    .update(creatorChannelAccounts)
    .set({
      lastSyncAt: now,
      lastSyncStatus: 'failed',
      lastSyncError: safeError,
      updatedAt: now,
    })
    .where(
      and(
        eq(creatorChannelAccounts.id, input.accountId),
        eq(creatorChannelAccounts.enterpriseId, input.enterpriseId),
      ),
    );
  await db.insert(channelSyncRuns).values({
    enterpriseId: input.enterpriseId,
    accountId: input.accountId,
    platform: input.platform,
    triggerSource: input.source,
    status: 'failed',
    snapshotsUpserted: 0,
    contentsUpserted: 0,
    errorMessage: safeError,
    triggeredByUserId: input.triggeredByUserId,
  });
}

export async function getChannelDashboard(
  db: AppDatabase,
  enterpriseId: string,
  filter: {
    platform?: CreatorPlatform;
    accountId?: string;
    days: number;
  },
): Promise<ChannelDashboardResponse> {
  const accountConds = [eq(creatorChannelAccounts.enterpriseId, enterpriseId)];
  if (filter.platform) accountConds.push(eq(creatorChannelAccounts.platform, filter.platform));
  if (filter.accountId) accountConds.push(eq(creatorChannelAccounts.id, filter.accountId));

  const accountRows = await db
    .select({
      id: creatorChannelAccounts.id,
      displayName: creatorChannelAccounts.displayName,
      platform: creatorChannelAccounts.platform,
    })
    .from(creatorChannelAccounts)
    .where(and(...accountConds));

  const emptyPlatforms: ChannelPlatformSummary[] = CREATOR_PLATFORMS.map((platform) => ({
    platform,
    accountCount: 0,
    followers: 0,
    views: 0,
    interactions: 0,
    clicks: 0,
  }));

  if (accountRows.length === 0) {
    return {
      days: filter.days,
      totals: {
        accountCount: 0,
        followers: 0,
        views: 0,
        likes: 0,
        bookmarks: 0,
        comments: 0,
        shares: 0,
        clicks: 0,
        interactions: 0,
      },
      platforms: emptyPlatforms,
      trends: [],
      contents: [],
      syncRuns: [],
    };
  }

  const accountIds = accountRows.map((a) => a.id);
  const accountMap = new Map(accountRows.map((a) => [a.id, a]));
  const cutoff = new Date();
  cutoff.setUTCHours(0, 0, 0, 0);
  cutoff.setUTCDate(cutoff.getUTCDate() - (filter.days - 1));
  const cutoffDateStr = cutoff.toISOString().slice(0, 10);

  const [snapshotRows, contentRows, runRows] = await Promise.all([
    db
      .select()
      .from(channelMetricSnapshots)
      .where(
        and(
          eq(channelMetricSnapshots.enterpriseId, enterpriseId),
          inArray(channelMetricSnapshots.accountId, accountIds),
          gte(channelMetricSnapshots.snapshotDate, cutoffDateStr),
        ),
      )
      .orderBy(desc(channelMetricSnapshots.snapshotDate)),
    db
      .select()
      .from(channelContentItems)
      .where(
        and(
          eq(channelContentItems.enterpriseId, enterpriseId),
          inArray(channelContentItems.accountId, accountIds),
        ),
      )
      .orderBy(desc(channelContentItems.views), desc(channelContentItems.updatedAt))
      .limit(50),
    db
      .select()
      .from(channelSyncRuns)
      .where(
        and(
          eq(channelSyncRuns.enterpriseId, enterpriseId),
          inArray(channelSyncRuns.accountId, accountIds),
        ),
      )
      .orderBy(desc(channelSyncRuns.createdAt))
      .limit(20),
  ]);

  const latestFollowersByAccount = new Map<string, number>();
  const totals = {
    accountCount: accountRows.length,
    followers: 0,
    views: 0,
    likes: 0,
    bookmarks: 0,
    comments: 0,
    shares: 0,
    clicks: 0,
    interactions: 0,
  };

  const platformMap = new Map<CreatorPlatform, ChannelPlatformSummary>(
    emptyPlatforms.map((p) => [p.platform, { ...p }]),
  );
  for (const acc of accountRows) {
    const p = platformMap.get(acc.platform as CreatorPlatform);
    if (p) p.accountCount += 1;
  }

  const trendByDate = new Map<string, ChannelDailyTrendPoint>();

  for (const snap of snapshotRows) {
    if (!latestFollowersByAccount.has(snap.accountId)) {
      latestFollowersByAccount.set(snap.accountId, snap.followers);
      totals.followers += snap.followers;
      const pEntry = platformMap.get(snap.platform as CreatorPlatform);
      if (pEntry) pEntry.followers += snap.followers;
    }

    const inter = snap.likes + snap.bookmarks + snap.comments + snap.shares;
    totals.views += snap.views;
    totals.likes += snap.likes;
    totals.bookmarks += snap.bookmarks;
    totals.comments += snap.comments;
    totals.shares += snap.shares;
    totals.clicks += snap.clicks;
    totals.interactions += inter;

    const pEntry = platformMap.get(snap.platform as CreatorPlatform);
    if (pEntry) {
      pEntry.views += snap.views;
      pEntry.interactions += inter;
      pEntry.clicks += snap.clicks;
    }

    const trend = trendByDate.get(snap.snapshotDate) ?? {
      date: snap.snapshotDate,
      views: 0,
      interactions: 0,
      clicks: 0,
      followers: 0,
    };
    trend.views += snap.views;
    trend.interactions += inter;
    trend.clicks += snap.clicks;
    trend.followers += snap.followers;
    trendByDate.set(snap.snapshotDate, trend);
  }

  // If accounts only imported content rows without daily snapshots, aggregate views/interactions honestly.
  if (snapshotRows.length === 0 && contentRows.length > 0) {
    for (const item of contentRows) {
      const inter = item.likes + item.bookmarks + item.comments + item.shares;
      totals.views += item.views;
      totals.likes += item.likes;
      totals.bookmarks += item.bookmarks;
      totals.comments += item.comments;
      totals.shares += item.shares;
      totals.clicks += item.clicks;
      totals.interactions += inter;
      const pEntry = platformMap.get(item.platform as CreatorPlatform);
      if (pEntry) {
        pEntry.views += item.views;
        pEntry.interactions += inter;
        pEntry.clicks += item.clicks;
      }
    }
  }

  const contents: ChannelContentItemRecord[] = contentRows.map((c) => ({
    id: c.id,
    enterpriseId: c.enterpriseId,
    accountId: c.accountId,
    accountName: accountMap.get(c.accountId)?.displayName ?? '未知账号',
    platform: c.platform as CreatorPlatform,
    externalContentId: c.externalContentId,
    title: c.title,
    contentUrl: c.contentUrl,
    publishedAt: c.publishedAt ? c.publishedAt.toISOString() : null,
    views: c.views,
    likes: c.likes,
    bookmarks: c.bookmarks,
    comments: c.comments,
    shares: c.shares,
    clicks: c.clicks,
    linkedCampaignId: c.linkedCampaignId,
    source: c.source as ChannelSyncSource,
    updatedAt: c.updatedAt.toISOString(),
  }));

  const syncRuns: ChannelSyncRunRecord[] = runRows.map((r) => ({
    id: r.id,
    accountId: r.accountId,
    accountName: accountMap.get(r.accountId)?.displayName ?? '未知账号',
    platform: r.platform as CreatorPlatform,
    triggerSource: r.triggerSource as ChannelSyncSource,
    status: r.status as 'success' | 'failed',
    snapshotsUpserted: r.snapshotsUpserted,
    contentsUpserted: r.contentsUpserted,
    errorMessage: r.errorMessage,
    triggeredByUserId: r.triggeredByUserId,
    createdAt: r.createdAt.toISOString(),
  }));

  return {
    days: filter.days,
    totals,
    platforms: CREATOR_PLATFORMS.map((p) => platformMap.get(p)!),
    trends: [...trendByDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    contents,
    syncRuns,
  };
}

/**
 * True SQL-paginated query for channel content items (REQ-052).
 * Removes the 50-row cap used in the summary dashboard snapshot.
 */
export async function listChannelContentsPage(
  db: AppDatabase,
  enterpriseId: string,
  filter: {
    page: number;
    pageSize: number;
    platform?: CreatorPlatform;
    accountId?: string;
    q?: string;
  },
): Promise<{ contents: ChannelContentItemRecord[]; pagination: PaginationMeta }> {
  const conditions = [eq(channelContentItems.enterpriseId, enterpriseId)];
  if (filter.platform) {
    conditions.push(eq(channelContentItems.platform, filter.platform));
  }
  if (filter.accountId) {
    conditions.push(eq(channelContentItems.accountId, filter.accountId));
  }
  if (filter.q && filter.q.trim()) {
    conditions.push(ilike(channelContentItems.title, `%${filter.q.trim()}%`));
  }

  const pageSize = Math.min(100, Math.max(1, Math.floor(filter.pageSize)));
  const requestedPage = Math.max(1, Math.floor(filter.page));
  const whereClause = and(...conditions);

  const [[totalRow], accountRows] = await Promise.all([
    db.select({ total: count() }).from(channelContentItems).where(whereClause),
    db
      .select({ id: creatorChannelAccounts.id, displayName: creatorChannelAccounts.displayName })
      .from(creatorChannelAccounts)
      .where(eq(creatorChannelAccounts.enterpriseId, enterpriseId)),
  ]);

  const total = Number(totalRow?.total ?? 0);
  const pagination = buildPaginationMeta(requestedPage, pageSize, total);
  const offset = (pagination.page - 1) * pagination.pageSize;

  const contentRows =
    total === 0
      ? []
      : await db
          .select()
          .from(channelContentItems)
          .where(whereClause)
          .orderBy(desc(channelContentItems.views), desc(channelContentItems.updatedAt))
          .limit(pagination.pageSize)
          .offset(offset);

  const accountMap = new Map(accountRows.map((a) => [a.id, a.displayName]));

  return {
    contents: contentRows.map((c) => ({
      id: c.id,
      enterpriseId: c.enterpriseId,
      accountId: c.accountId,
      accountName: accountMap.get(c.accountId) ?? '未知账号',
      platform: c.platform as CreatorPlatform,
      externalContentId: c.externalContentId,
      title: c.title,
      contentUrl: c.contentUrl,
      publishedAt: c.publishedAt ? c.publishedAt.toISOString() : null,
      views: c.views,
      likes: c.likes,
      bookmarks: c.bookmarks,
      comments: c.comments,
      shares: c.shares,
      clicks: c.clicks,
      linkedCampaignId: c.linkedCampaignId,
      source: c.source as ChannelSyncSource,
      updatedAt: c.updatedAt.toISOString(),
    })),
    pagination,
  };
}
