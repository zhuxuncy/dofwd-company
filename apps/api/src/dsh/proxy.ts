import { request as httpRequest, STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import {
  DomainError,
  resolveEffectivePermissions,
  type MembershipRole,
} from '@dofwd-company/contracts';
import {
  dshChatSessionBindings,
  enterpriseMemberships,
  enterprises,
  users,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, eq } from 'drizzle-orm';
import { USER_COOKIE } from '../plugins/auth.js';
import type { RedisService } from '../services/redis.js';
import type { CompanyDshManager } from './manager.js';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const SESSION_SCOPED_RPCS = new Set([
  '/api/session/prompt',
  '/api/session/events',
  '/api/session/state',
  '/api/session/projections',
  '/api/session/cancel',
  '/api/session/fork',
  '/api/session/selectModel',
  '/api/session/updateQueue',
  '/api/session/attachment',
  '/api/session/uploadFileBinary',
  '/api/session/rename',
  '/api/workspaceFiles/readBytes',
  '/api/commands/execute',
]);

const PROMPT_ACTOR_RPCS = new Set(['/api/session/prompt', '/api/session/updateQueue']);

export interface SessionBindingSummary {
  dshSessionId: string;
  roomKind: string;
  ownerUserId: string | null;
  visibility?: string | null;
}

export interface ViewerIdentity {
  userId: string;
  role: MembershipRole;
}

function isPrivateSessionBinding(binding: Pick<SessionBindingSummary, 'roomKind' | 'visibility'>): boolean {
  if (binding.roomKind === 'thread') {
    return binding.visibility !== 'team';
  }
  return binding.roomKind === 'dm_ai';
}

/**
 * Filters a DSH `session/list` response so members only see their own private sessions
 * (`dm_ai` or `thread` with `visibility='private'`) and shared company sessions.
 * Owners can audit all sessions within their company.
 */
export function filterVisibleSessions<T extends { id?: string; sessionId?: string }>(
  sessions: readonly T[],
  bindings: readonly SessionBindingSummary[],
  viewer: ViewerIdentity,
): T[] {
  const byId = new Map(bindings.map((b) => [b.dshSessionId, b]));
  return sessions.filter((item) => {
    const sid = item.id ?? item.sessionId;
    if (!sid) return false;
    const binding = byId.get(sid);
    // Internal operating-hub execution sessions must never pollute the user chat list (even for owner).
    if (binding?.roomKind === 'operating_hub') return false;
    if (viewer.role === 'owner') return true;
    if (!binding) return true;
    if (isPrivateSessionBinding(binding)) {
      return binding.ownerUserId === viewer.userId;
    }
    return true;
  });
}

export async function assertSessionAccessAndRecordActor(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    dshSessionId: string;
    viewer: ViewerIdentity;
    isPromptMutation: boolean;
  },
): Promise<void> {
  const [binding] = await db
    .select()
    .from(dshChatSessionBindings)
    .where(
      and(
        eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
        eq(dshChatSessionBindings.dshSessionId, input.dshSessionId),
      ),
    )
    .limit(1);

  if (!binding) {
    return;
  }

  if (
    isPrivateSessionBinding(binding) &&
    binding.ownerUserId &&
    binding.ownerUserId !== input.viewer.userId &&
    input.viewer.role !== 'owner'
  ) {
    throw new DomainError('FORBIDDEN', '无权访问其他成员的私有会话或任务线程', {
      operation: 'dsh.session.access',
      field: 'sessionId',
    });
  }

  if (input.isPromptMutation) {
    await db
      .update(dshChatSessionBindings)
      .set({ lastActorUserId: input.viewer.userId, updatedAt: new Date() })
      .where(eq(dshChatSessionBindings.id, binding.id));
  }
}

function buildUpstreamHeaders(
  reqHeaders: IncomingMessage['headers'],
  port: number,
  dshCookie: string,
  isUpgrade = false,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(reqHeaders)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (!isUpgrade && HOP_BY_HOP.has(lower)) continue;
    if (
      lower === 'cookie' ||
      lower === 'host' ||
      lower === 'origin' ||
      lower === 'referer' ||
      lower === 'content-length'
    ) {
      continue;
    }
    out[lower] = value;
  }
  out.host = `127.0.0.1:${port}`;
  out.cookie = dshCookie;
  if (reqHeaders.origin) out.origin = `http://127.0.0.1:${port}`;
  if (typeof reqHeaders.referer === 'string') out.referer = `http://127.0.0.1:${port}/`;
  return out;
}

function extractSessionIdFromBody(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.sessionId === 'string' && obj.sessionId.trim()) return obj.sessionId.trim();
  const payload = obj.payload as Record<string, unknown> | undefined;
  const args = payload?.args as Record<string, unknown> | undefined;
  const request = args?.request as Record<string, unknown> | undefined;
  const address = request?.address as Record<string, unknown> | undefined;
  if (typeof request?.sessionId === 'string' && request.sessionId.trim()) {
    return request.sessionId.trim();
  }
  if (typeof address?.sessionId === 'string' && address.sessionId.trim()) {
    return address.sessionId.trim();
  }
  if (typeof args?.sessionId === 'string' && args.sessionId.trim()) {
    return args.sessionId.trim();
  }
  if (typeof args?.workspaceFileScopeId === 'string' && args.workspaceFileScopeId.trim()) {
    return args.workspaceFileScopeId.trim();
  }
  if (typeof args?.agentId === 'string' && args.agentId.trim()) {
    return args.agentId.trim();
  }
  return null;
}

function applySessionListFilter(
  rawJson: string,
  bindings: readonly SessionBindingSummary[],
  viewer: ViewerIdentity,
): string {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (Array.isArray(parsed)) {
      return JSON.stringify(filterVisibleSessions(parsed, bindings, viewer));
    }
    if (Array.isArray(parsed.sessions)) {
      return JSON.stringify({
        ...parsed,
        sessions: filterVisibleSessions(parsed.sessions, bindings, viewer),
      });
    }
    const payload = parsed.payload as Record<string, unknown> | undefined;
    if (payload && Array.isArray(payload.sessions)) {
      return JSON.stringify({
        ...parsed,
        payload: {
          ...payload,
          sessions: filterVisibleSessions(payload.sessions, bindings, viewer),
        },
      });
    }
    if (Array.isArray(payload)) {
      return JSON.stringify({
        ...parsed,
        payload: filterVisibleSessions(payload, bindings, viewer),
      });
    }
    const result = parsed.result as Record<string, unknown> | undefined;
    if (Array.isArray(result)) {
      return JSON.stringify({
        ...parsed,
        result: filterVisibleSessions(result, bindings, viewer),
      });
    }
    if (result && Array.isArray(result.sessions)) {
      return JSON.stringify({
        ...parsed,
        result: {
          ...result,
          sessions: filterVisibleSessions(result.sessions, bindings, viewer),
        },
      });
    }
    const resultValue = result?.value as Record<string, unknown> | undefined;
    if (result && resultValue && Array.isArray(resultValue.items)) {
      return JSON.stringify({
        ...parsed,
        result: {
          ...result,
          value: {
            ...resultValue,
            items: filterVisibleSessions(
              resultValue.items as Array<{ id?: string; sessionId?: string }>,
              bindings,
              viewer,
            ),
          },
        },
      });
    }
    return rawJson;
  } catch {
    return rawJson;
  }
}

export async function proxyDshHttpRequest(
  req: IncomingMessage,
  res: import('node:http').ServerResponse,
  deps: {
    db: AppDatabase;
    dsh: CompanyDshManager;
    enterpriseId: string;
    targetPath: string;
    viewer: ViewerIdentity;
    rawBody?: Buffer;
  },
): Promise<void> {
  const targetUrl = new URL(deps.targetPath, 'http://localhost');
  const rpcPathname = targetUrl.pathname;

  if (SESSION_SCOPED_RPCS.has(rpcPathname)) {
    let sid: string | null = targetUrl.searchParams.get('sessionId')?.trim() || null;
    if (!sid && deps.rawBody) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(deps.rawBody.toString('utf8'));
      } catch {
        parsed = null;
      }
      sid = extractSessionIdFromBody(parsed);
    }
    if (sid) {
      await assertSessionAccessAndRecordActor(deps.db, {
        enterpriseId: deps.enterpriseId,
        dshSessionId: sid,
        viewer: deps.viewer,
        isPromptMutation: PROMPT_ACTOR_RPCS.has(rpcPathname),
      });
    }
  }

  const instance = await deps.dsh.ensureRunning(deps.enterpriseId);
  deps.dsh.touch(deps.enterpriseId);

  const isSessionList = req.method === 'POST' && rpcPathname === '/api/session/list';
  const headers = buildUpstreamHeaders(req.headers, instance.port, instance.cookie);
  if (deps.rawBody) {
    headers['content-length'] = String(deps.rawBody.byteLength);
  }

  await new Promise<void>((resolve, reject) => {
    const upstream = httpRequest(
      {
        hostname: '127.0.0.1',
        port: instance.port,
        method: req.method,
        path: deps.targetPath,
        headers,
      },
      async (upstreamRes) => {
        const respHeaders: Record<string, string | string[]> = {};
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          if (value === undefined) continue;
          const lower = key.toLowerCase();
          // Never expose internal DSH cookies or launch tokens to the browser.
          if (HOP_BY_HOP.has(lower) || lower === 'set-cookie' || lower === 'content-length') {
            continue;
          }
          respHeaders[lower] = value;
        }
        respHeaders['cache-control'] = respHeaders['cache-control'] ?? 'no-store';

        if (isSessionList) {
          const chunks: Buffer[] = [];
          for await (const chunk of upstreamRes) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          const rawText = Buffer.concat(chunks).toString('utf8');
          const bindings = await deps.db
            .select({
              dshSessionId: dshChatSessionBindings.dshSessionId,
              roomKind: dshChatSessionBindings.roomKind,
              ownerUserId: dshChatSessionBindings.ownerUserId,
            })
            .from(dshChatSessionBindings)
            .where(eq(dshChatSessionBindings.enterpriseId, deps.enterpriseId));
          const filtered = applySessionListFilter(rawText, bindings, deps.viewer);
          const outBuf = Buffer.from(filtered, 'utf8');
          respHeaders['content-length'] = String(outBuf.byteLength);
          res.writeHead(upstreamRes.statusCode ?? 200, respHeaders);
          res.end(outBuf);
          resolve();
          return;
        }

        res.writeHead(upstreamRes.statusCode ?? 502, respHeaders);
        upstreamRes.pipe(res);
        upstreamRes.once('end', resolve);
        upstreamRes.once('error', reject);
      },
    );

    upstream.once('error', () => {
      deps.dsh.invalidate(deps.enterpriseId);
      reject(
        new DomainError('RETRYABLE_INFRA_ERROR', '无法连接到公司 DSH 实例，请稍后重试', {
          operation: 'dsh.proxy',
        }),
      );
    });
    res.once('close', () => {
      if (!res.writableEnded) upstream.destroy();
    });

    if (deps.rawBody) {
      upstream.end(deps.rawBody);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      upstream.end();
    } else {
      req.pipe(upstream);
    }
  });
}

function parseCookieHeader(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const rawPair of cookieHeader.split(';')) {
    const idx = rawPair.indexOf('=');
    if (idx <= 0) continue;
    const key = rawPair.slice(0, idx).trim();
    if (key !== name) continue;
    const val = rawPair.slice(idx + 1).trim();
    try {
      return decodeURIComponent(val);
    } catch {
      return val;
    }
  }
  return null;
}

function rejectUpgrade(socket: Duplex, status: number): void {
  if (socket.destroyed) return;
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? 'Error'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

function tuneTunnelSocket(stream: Duplex): void {
  const tcp = stream as Partial<Socket & { setTimeout?: (ms: number) => void; setNoDelay?: (b: boolean) => void; setKeepAlive?: (b: boolean, d: number) => void }>;
  tcp.setTimeout?.(0);
  tcp.setNoDelay?.(true);
  tcp.setKeepAlive?.(true, 25_000);
}

const WS_UPGRADE_PATTERN = /^\/api\/enterprises\/([^/]+)\/dsh\/proxy\/api\/remote\.mux$/;

export function attachDshUpgradeHandler(
  server: Server,
  deps: { db: AppDatabase; redis: RedisService; dsh: CompanyDshManager },
): void {
  server.on('upgrade', (req, socket, head) => {
    const rawUrl = req.url ?? '/';
    const path = rawUrl.split('?', 1)[0] ?? '';
    const match = WS_UPGRADE_PATTERN.exec(path);
    if (!match || !match[1]) {
      return;
    }
    const enterpriseId = decodeURIComponent(match[1]);

    void (async () => {
      const token = parseCookieHeader(req.headers.cookie, USER_COOKIE);
      if (!token) {
        rejectUpgrade(socket, 401);
        return;
      }
      const session = await deps.redis.getSession('user', token);
      if (!session) {
        rejectUpgrade(socket, 401);
        return;
      }
      const [user] = await deps.db
        .select({ id: users.id, status: users.status })
        .from(users)
        .where(eq(users.id, session.principalId))
        .limit(1);
      if (!user || user.status !== 'active') {
        rejectUpgrade(socket, 401);
        return;
      }
      const [membership] = await deps.db
        .select({
          role: enterpriseMemberships.role,
          permissionsJson: enterpriseMemberships.permissionsJson,
          enterpriseStatus: enterprises.status,
        })
        .from(enterpriseMemberships)
        .innerJoin(enterprises, eq(enterpriseMemberships.enterpriseId, enterprises.id))
        .where(
          and(
            eq(enterpriseMemberships.enterpriseId, enterpriseId),
            eq(enterpriseMemberships.userId, user.id),
          ),
        )
        .limit(1);
      if (!membership || membership.enterpriseStatus !== 'active') {
        rejectUpgrade(socket, 403);
        return;
      }
      // Validate resolved permissions cleanly for future WS-scoped gates.
      resolveEffectivePermissions(membership.role as MembershipRole, membership.permissionsJson);

      let instance;
      try {
        instance = await deps.dsh.ensureRunning(enterpriseId);
        deps.dsh.touch(enterpriseId);
      } catch {
        rejectUpgrade(socket, 503);
        return;
      }
      if (socket.destroyed) return;

      tuneTunnelSocket(socket);
      const query = rawUrl.includes('?') ? rawUrl.slice(rawUrl.indexOf('?')) : '';
      const upstream = httpRequest({
        hostname: '127.0.0.1',
        port: instance.port,
        path: `/api/remote.mux${query}`,
        headers: buildUpstreamHeaders(req.headers, instance.port, instance.cookie, true),
      });
      upstream.on('response', (response) => {
        response.resume();
        rejectUpgrade(socket, response.statusCode ?? 502);
      });
      upstream.on('error', () => {
        deps.dsh.invalidate(enterpriseId);
        rejectUpgrade(socket, 503);
      });
      socket.once('error', () => socket.destroy());
      socket.once('close', () => upstream.destroy());
      upstream.once('upgrade', (response, tunnel, initialBytes) => {
        if (socket.destroyed) {
          tunnel.destroy();
          return;
        }
        tuneTunnelSocket(tunnel);
        const lines = ['HTTP/1.1 101 Switching Protocols'];
        for (const [k, v] of Object.entries(response.headers)) {
          if (v === undefined) continue;
          const lower = k.toLowerCase();
          if (lower === 'set-cookie') continue;
          if (Array.isArray(v)) {
            for (const item of v) lines.push(`${k}: ${item}`);
          } else {
            lines.push(`${k}: ${v}`);
          }
        }
        socket.write(`${lines.join('\r\n')}\r\n\r\n`);
        if (head.length > 0) tunnel.write(head);
        if (initialBytes.length > 0) socket.write(initialBytes);
        tunnel.on('error', () => socket.destroy());
        socket.on('error', () => tunnel.destroy());
        tunnel.once('close', () => socket.destroy());
        socket.once('close', () => tunnel.destroy());
        tunnel.pipe(socket);
        socket.pipe(tunnel);
      });
      upstream.end();
    })().catch(() => {
      rejectUpgrade(socket, 500);
    });
  });
}
