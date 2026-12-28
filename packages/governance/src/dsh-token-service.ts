import { createHash, randomBytes } from 'node:crypto';
import { dshGatewayTokens, enterprises, type AppDatabase } from '@dofwd-company/db';
import { and, eq, gt, isNull } from 'drizzle-orm';

export const DSH_GATEWAY_TOKEN_PREFIX = 'dofwd_dsh_';
export const DEFAULT_DSH_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

export function hashDshGatewayToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function isValidDshTokenFormat(token: unknown): token is string {
  return (
    typeof token === 'string' &&
    token.startsWith(DSH_GATEWAY_TOKEN_PREFIX) &&
    token.length >= 40 &&
    token.length <= 128
  );
}

/**
 * Issues a short-lived company-scoped DSH gateway token.
 * Revokes prior active tokens for the same `(enterpriseId, instanceId)` inside one transaction
 * and stores only the SHA-256 digest in PostgreSQL.
 */
export async function issueDshGatewayToken(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    instanceId: string;
    ttlMs?: number;
  },
): Promise<{ token: string; expiresAt: Date }> {
  const token = `${DSH_GATEWAY_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const digest = hashDshGatewayToken(token);
  const now = new Date();
  const ttlMs =
    input.ttlMs && Number.isFinite(input.ttlMs) && input.ttlMs > 0
      ? input.ttlMs
      : DEFAULT_DSH_TOKEN_TTL_MS;
  const expiresAt = new Date(now.getTime() + ttlMs);

  await db.transaction(async (tx) => {
    await tx
      .update(dshGatewayTokens)
      .set({ revokedAt: now })
      .where(
        and(
          eq(dshGatewayTokens.enterpriseId, input.enterpriseId),
          eq(dshGatewayTokens.instanceId, input.instanceId),
          isNull(dshGatewayTokens.revokedAt),
        ),
      );
    await tx.insert(dshGatewayTokens).values({
      digest,
      enterpriseId: input.enterpriseId,
      instanceId: input.instanceId,
      expiresAt,
      revokedAt: null,
    });
  });

  return { token, expiresAt };
}

export async function revokeDshGatewayTokens(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    instanceId?: string;
  },
): Promise<void> {
  const conditions = [
    eq(dshGatewayTokens.enterpriseId, input.enterpriseId),
    isNull(dshGatewayTokens.revokedAt),
  ];
  if (input.instanceId) {
    conditions.push(eq(dshGatewayTokens.instanceId, input.instanceId));
  }
  await db
    .update(dshGatewayTokens)
    .set({ revokedAt: new Date() })
    .where(and(...conditions));
}

export async function verifyDshGatewayToken(
  db: AppDatabase,
  token: unknown,
): Promise<{ enterpriseId: string; instanceId: string } | null> {
  if (!isValidDshTokenFormat(token)) {
    return null;
  }
  const digest = hashDshGatewayToken(token);
  const now = new Date();
  const [row] = await db
    .select({
      enterpriseId: dshGatewayTokens.enterpriseId,
      instanceId: dshGatewayTokens.instanceId,
    })
    .from(dshGatewayTokens)
    .innerJoin(enterprises, eq(enterprises.id, dshGatewayTokens.enterpriseId))
    .where(
      and(
        eq(dshGatewayTokens.digest, digest),
        isNull(dshGatewayTokens.revokedAt),
        gt(dshGatewayTokens.expiresAt, now),
        eq(enterprises.status, 'active'),
      ),
    )
    .limit(1);

  return row ?? null;
}
