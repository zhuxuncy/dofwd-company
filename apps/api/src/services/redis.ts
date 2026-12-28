import { randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';

export interface SessionPayload {
  id: string;
  scope: 'user' | 'admin';
  principalId: string;
  createdAt: string;
}

export class RedisService {
  readonly client: Redis;
  readonly prefix: string;

  constructor(options: { host: string; port: number; password: string; prefix: string }) {
    this.prefix = options.prefix;
    this.client = new Redis({
      host: options.host,
      port: options.port,
      password: options.password,
      maxRetriesPerRequest: 2,
      connectTimeout: 4_000,
    });
  }

  private sessionKey(scope: 'user' | 'admin', token: string): string {
    return `${this.prefix}:${scope}_session:${token}`;
  }

  async createSession(scope: 'user' | 'admin', principalId: string, ttlSeconds = 7 * 24 * 3600): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const payload: SessionPayload = {
      id: token,
      scope,
      principalId,
      createdAt: new Date().toISOString(),
    };
    await this.client.set(this.sessionKey(scope, token), JSON.stringify(payload), 'EX', ttlSeconds);
    return token;
  }

  async getSession(scope: 'user' | 'admin', token: string): Promise<SessionPayload | null> {
    const raw = await this.client.get(this.sessionKey(scope, token));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as SessionPayload;
      return parsed.scope === scope && typeof parsed.principalId === 'string' ? parsed : null;
    } catch {
      return null;
    }
  }

  async deleteSession(scope: 'user' | 'admin', token: string): Promise<void> {
    await this.client.del(this.sessionKey(scope, token));
  }

  /**
   * Mirrors control revisions & stop flags into Redis for fast read/invalidation.
   * PostgreSQL remains the sole source of truth if Redis is flushed or restarted.
   */
  async publishControlChange(payload: { enterpriseId: string; revision: number; actionType: string }): Promise<void> {
    await this.client.set(`${this.prefix}:control_rev:${payload.enterpriseId}`, String(payload.revision));
    await this.client.publish(`${this.prefix}:control:changed`, JSON.stringify(payload));
  }

  async publishEvidenceRevoked(payload: {
    enterpriseId: string;
    evidenceItemId: string;
    code: string;
    affectedProjectCodes: string[];
  }): Promise<void> {
    await this.client.publish(`${this.prefix}:evidence:revoked`, JSON.stringify(payload));
  }

  /**
   * Publishes async marketing pipeline jobs over Redis pub/sub so the Worker
   * enqueues them into BullMQ without coupling apps/api directly to bullmq internals.
   */
  async enqueueMarketingTask(payload: {
    enterpriseId: string;
    taskId: string;
    providerId?: string;
  }): Promise<void> {
    await this.client.publish(`${this.prefix}:marketing:enqueue`, JSON.stringify(payload));
  }

  async schedulePortfolioRevisit(payload: {
    enterpriseId: string;
    reviewId: string;
    roundNo: number;
    delayMs: number;
  }): Promise<void> {
    await this.client.publish(`${this.prefix}:portfolio:revisit`, JSON.stringify(payload));
  }

  // Stores only non-secret ingest receipts for extension/script submissionId idempotency.
  async getChannelWebhookReceipt<T>(accountId: string, submissionId: string): Promise<T | null> {
    const raw = await this.client.get(`${this.prefix}:ch_wh_dedup:${accountId}:${submissionId}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setChannelWebhookReceipt(
    accountId: string,
    submissionId: string,
    receipt: unknown,
    ttlSeconds = 24 * 3600,
  ): Promise<void> {
    await this.client.set(
      `${this.prefix}:ch_wh_dedup:${accountId}:${submissionId}`,
      JSON.stringify(receipt),
      'EX',
      ttlSeconds,
    );
  }

  async getProductAnalyticsWebhookReceipt<T>(sourceId: string, submissionId: string): Promise<T | null> {
    const raw = await this.client.get(`${this.prefix}:pa_wh_dedup:${sourceId}:${submissionId}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setProductAnalyticsWebhookReceipt(
    sourceId: string,
    submissionId: string,
    receipt: unknown,
    ttlSeconds = 24 * 3600,
  ): Promise<void> {
    await this.client.set(
      `${this.prefix}:pa_wh_dedup:${sourceId}:${submissionId}`,
      JSON.stringify(receipt),
      'EX',
      ttlSeconds,
    );
  }

  async ping(): Promise<number> {
    const started = Date.now();
    const res = await this.client.ping();
    if (res !== 'PONG') throw new Error(`unexpected redis ping: ${res}`);
    return Date.now() - started;
  }

  async close(): Promise<void> {
    await this.client.quit();
  }
}
