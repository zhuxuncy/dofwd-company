import type { ChatSseEventType } from '@dofwd-company/contracts';
import type { Redis } from 'ioredis';
import type { RedisService } from './redis.js';

export interface ChatSseEvent {
  type: ChatSseEventType;
  enterpriseId: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

type Listener = (event: ChatSseEvent) => void;

/**
 * Redis Pub/Sub backed SSE fan-out bus scoped strictly per `enterpriseId`.
 * Uses a single dedicated subscriber connection per Fastify app instance and
 * shuts it down cleanly on `app.close()` so tests never leak sockets.
 */
export class ChatEventBus {
  private readonly redis: RedisService;
  private subscriber: Redis | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();
  private subscribePromise: Promise<void> | null = null;
  private closed = false;

  constructor(redis: RedisService) {
    this.redis = redis;
  }

  private channelFor(enterpriseId: string): string {
    return `${this.redis.prefix}:chat:ent:${enterpriseId}`;
  }

  private async ensureSubscribed(): Promise<void> {
    if (this.closed) return;
    if (this.subscribePromise) return this.subscribePromise;

    this.subscribePromise = (async () => {
      const sub = this.redis.client.duplicate();
      this.subscriber = sub;
      sub.on('pmessage', (_pattern, channel, rawMessage) => {
        const prefix = `${this.redis.prefix}:chat:ent:`;
        if (!channel.startsWith(prefix)) return;
        const enterpriseId = channel.slice(prefix.length);
        const set = this.listeners.get(enterpriseId);
        if (!set || set.size === 0) return;
        try {
          const event = JSON.parse(rawMessage) as ChatSseEvent;
          for (const listener of set) {
            listener(event);
          }
        } catch {
          // Ignore malformed payloads from external pub/sub noise.
        }
      });
      await sub.psubscribe(`${this.redis.prefix}:chat:ent:*`);
    })();

    return this.subscribePromise;
  }

  async publish(
    enterpriseId: string,
    type: ChatSseEventType,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (this.closed) return;
    const event: ChatSseEvent = {
      type,
      enterpriseId,
      timestamp: new Date().toISOString(),
      payload,
    };
    await this.redis.client.publish(this.channelFor(enterpriseId), JSON.stringify(event));
  }

  async subscribe(enterpriseId: string, listener: Listener): Promise<() => void> {
    await this.ensureSubscribed();
    let set = this.listeners.get(enterpriseId);
    if (!set) {
      set = new Set();
      this.listeners.set(enterpriseId, set);
    }
    set.add(listener);

    return () => {
      const current = this.listeners.get(enterpriseId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(enterpriseId);
      }
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.listeners.clear();
    const sub = this.subscriber;
    this.subscriber = null;
    if (sub) {
      try {
        await sub.punsubscribe();
      } catch {
        // Ignore errors if already disconnected.
      }
      try {
        await sub.quit();
      } catch {
        sub.disconnect();
      }
    }
  }
}
