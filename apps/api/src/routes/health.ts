import type { HealthComponentStatus, SystemHealthResponse } from '@dofwd-company/contracts';
import type { DbHandle } from '@dofwd-company/db';
import type { FastifyInstance } from 'fastify';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';

async function probeComponent(fn: () => Promise<number>): Promise<HealthComponentStatus> {
  try {
    const latencyMs = await fn();
    return { status: 'ok', latencyMs };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message.slice(0, 120) : 'unreachable',
    };
  }
}

export async function runHealthCheck(deps: {
  dbHandle: DbHandle;
  redis: RedisService;
  storage: StorageService;
}): Promise<SystemHealthResponse> {
  const [postgres, redis, storage] = await Promise.all([
    probeComponent(async () => {
      const started = Date.now();
      await deps.dbHandle.pool.query('SELECT 1');
      return Date.now() - started;
    }),
    probeComponent(() => deps.redis.ping()),
    probeComponent(() => deps.storage.checkHealth()),
  ]);

  const allOk = postgres.status === 'ok' && redis.status === 'ok' && storage.status === 'ok';
  return {
    status: allOk ? 'ok' : 'degraded',
    service: 'dofwd-company-api',
    timestamp: new Date().toISOString(),
    components: { postgres, redis, storage },
  };
}

export async function probeModelGateway(gatewayPort: number): Promise<HealthComponentStatus> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`http://127.0.0.1:${gatewayPort}/health`, { signal: controller.signal });
    if (!res.ok) {
      return { status: 'error', message: `HTTP ${res.status}` };
    }
    return { status: 'ok', latencyMs: Date.now() - started };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error && error.name === 'AbortError' ? '响应超时' : '未启动或无法连接',
    };
  } finally {
    clearTimeout(timer);
  }
}

export function registerHealthRoutes(
  app: FastifyInstance,
  deps: { dbHandle: DbHandle; redis: RedisService; storage: StorageService },
): void {
  app.get('/api/health', async (_request, reply) => {
    const result = await runHealthCheck(deps);
    return reply.code(result.status === 'ok' ? 200 : 503).send(result);
  });
}
