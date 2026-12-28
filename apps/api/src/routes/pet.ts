import { randomUUID } from 'node:crypto';
import {
  createPetBalanceProviderSchema,
  createPetInstanceSchema,
  createPetMemorySchema,
  createPetNoteSchema,
  createPetPackSchema,
  createPetTodoSchema,
  companyEventsQuerySchema,
  DomainError,
  petAnimationBucketSchema,
  petChatterInputSchema,
  petChatInputSchema,
  petPreferencesSchema,
  updatePetBalanceProviderSchema,
  updatePetInstanceSchema,
  updatePetNoteSchema,
  updatePetPackSchema,
  updatePetTodoSchema,
  type PetBalanceItem,
  type PetWeatherSnapshot,
  type PetWorkStateSignal,
} from '@dofwd-company/contracts';
import { dshConfirmationGates, type AppDatabase } from '@dofwd-company/db';
import {
  appendClipToPetPack,
  appendPetChatMessage,
  assertOwnedPetInstance,
  assertSafeExternalHttpUrl,
  buildEnterpriseBudgetBalanceItem,
  classifyBalanceTier,
  clearPetChatHistory,
  createPetBalanceProvider,
  createPetInstance,
  createPetMemory,
  createPetNote,
  createPetPack,
  createPetTodo,
  deletePetBalanceProvider,
  deletePetInstance,
  deletePetMemory,
  deletePetNote,
  deletePetPack,
  deletePetTodo,
  DREAM_TALK_LINES,
  ensureDefaultPetSeeded,
  getControlSnapshot,
  getEnterpriseBudget,
  getPetPreferences,
  listCompanyFeedbackEvents,
  listPetBalanceProviderItems,
  listPetBalanceProvidersForProbe,
  listPetChatMessages,
  listPetInstances,
  listPetMemories,
  listPetNotes,
  listPetPacks,
  listPetTodos,
  NORMAL_CHATTER_LINES,
  savePetBalanceProviderSnapshot,
  savePetPreferences,
  updatePetBalanceProvider,
  updatePetInstance,
  updatePetNote,
  updatePetPack,
  updatePetTodo,
} from '@dofwd-company/governance';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireEnterpriseMember, requireUser } from '../plugins/auth.js';
import type { CompanyEventEmitter } from '../services/company-event-emitter.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';
import { parseOrThrow } from '../utils/validate.js';

const MAX_PET_ASSET_BYTES = 15 * 1024 * 1024;
const ALLOWED_ASSET_MIME_EXT: Record<string, string> = {
  'video/webm': 'webm',
  'video/mp4': 'mp4',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const WEATHER_CACHE_TTL_MS = 10 * 60 * 1000;
let cachedWeather: { snapshot: PetWeatherSnapshot; expiresAt: number } | null = null;

function mapWmoCode(code: number): { condition: string; icon: PetWeatherSnapshot['icon'] } {
  if (code === 0) return { condition: '晴', icon: 'sun' };
  if (code === 1 || code === 2) return { condition: '多云', icon: 'partly_cloudy' };
  if (code === 3) return { condition: '阴', icon: 'cloud' };
  if (code === 45 || code === 48) return { condition: '雾', icon: 'fog' };
  if (code >= 51 && code <= 67) return { condition: '雨', icon: 'rain' };
  if (code >= 71 && code <= 77) return { condition: '雪', icon: 'snow' };
  if (code >= 80 && code <= 82) return { condition: '阵雨', icon: 'rain' };
  if (code >= 85 && code <= 86) return { condition: '阵雪', icon: 'snow' };
  if (code >= 95) return { condition: '雷暴', icon: 'storm' };
  return { condition: '多云', icon: 'cloud' };
}

function mapWeatherTextToIcon(text: string): PetWeatherSnapshot['icon'] {
  if (/雷|电/.test(text)) return 'storm';
  if (/雪|冰/.test(text)) return 'snow';
  if (/雨/.test(text)) return 'rain';
  if (/雾|霾/.test(text)) return 'fog';
  if (/风|沙/.test(text)) return 'wind';
  if (/晴/.test(text) && /云/.test(text)) return 'partly_cloudy';
  if (/晴/.test(text)) return 'sun';
  if (/阴|云/.test(text)) return 'cloud';
  return 'partly_cloudy';
}

function numOrNull(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 4500): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json', 'user-agent': 'DoFwd-Pet/1.0' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

async function queryWeatherWithFallback(force = false): Promise<PetWeatherSnapshot> {
  if (!force && cachedWeather && cachedWeather.expiresAt > Date.now()) {
    return cachedWeather.snapshot;
  }

  // 1) Primary: UApiPro single-request city + weather (no key required)
  try {
    const data = await fetchJsonWithTimeout('https://uapis.cn/api/v1/misc/weather');
    const city = typeof data.city === 'string' ? data.city.trim() : '';
    const temp = numOrNull(data.temperature);
    const cond = typeof data.weather === 'string' ? data.weather.trim() : '';
    if (city && temp !== null && cond) {
      const snapshot: PetWeatherSnapshot = {
        city,
        region: typeof data.province === 'string' ? data.province : null,
        condition: cond,
        temperatureC: temp,
        feelsLikeC: numOrNull(data.feels_like) ?? temp,
        humidityPct: numOrNull(data.humidity),
        windSpeedKmh: numOrNull(data.wind_speed ?? data.wind_power),
        icon: mapWeatherTextToIcon(cond),
        source: 'uapipro',
        fetchedAt: new Date().toISOString(),
      };
      cachedWeather = { snapshot, expiresAt: Date.now() + WEATHER_CACHE_TTL_MS };
      return snapshot;
    }
  } catch {
    // Fallback below
  }

  // 2) Fallback: IP geolocation (ipwho.is -> ip-api.com) + Open-Meteo
  let loc: { city: string; region: string | null; lat: number; lon: number; source: 'open_meteo_ipwho' | 'open_meteo_ipapi' } | null = null;
  try {
    const data = await fetchJsonWithTimeout('https://ipwho.is/');
    const lat = numOrNull(data.latitude);
    const lon = numOrNull(data.longitude);
    const city = typeof data.city === 'string' && data.city.trim() ? data.city.trim() : '当前位置';
    if (lat !== null && lon !== null && data.success !== false) {
      loc = {
        city,
        region: typeof data.region === 'string' ? data.region : null,
        lat,
        lon,
        source: 'open_meteo_ipwho',
      };
    }
  } catch {
    // Try ip-api next
  }

  if (!loc) {
    try {
      const data = await fetchJsonWithTimeout('http://ip-api.com/json/?lang=zh-CN');
      const lat = numOrNull(data.lat);
      const lon = numOrNull(data.lon);
      const city = typeof data.city === 'string' && data.city.trim() ? data.city.trim() : '当前位置';
      if (lat !== null && lon !== null && data.status === 'success') {
        loc = {
          city,
          region: typeof data.regionName === 'string' ? data.regionName : null,
          lat,
          lon,
          source: 'open_meteo_ipapi',
        };
      }
    } catch {
      // Both IP services unavailable
    }
  }

  if (!loc) {
    throw new DomainError('RETRYABLE_INFRA_ERROR', '暂时无法获取当前城市与天气信息，请稍后再试', {
      operation: 'pet.weather',
    });
  }

  const meteo = await fetchJsonWithTimeout(
    `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(loc.lat)}&longitude=${encodeURIComponent(loc.lon)}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m`,
  ).catch(() => {
    throw new DomainError('RETRYABLE_INFRA_ERROR', '天气服务暂不可用，请稍后再试', {
      operation: 'pet.weather',
    });
  });

  const current = (meteo.current ?? {}) as Record<string, unknown>;
  const temp = numOrNull(current.temperature_2m);
  if (temp === null) {
    throw new DomainError('RETRYABLE_INFRA_ERROR', '天气服务返回数据不完整', { operation: 'pet.weather' });
  }
  const wmo = mapWmoCode(numOrNull(current.weather_code) ?? 1);
  const snapshot: PetWeatherSnapshot = {
    city: loc.city,
    region: loc.region,
    condition: wmo.condition,
    temperatureC: temp,
    feelsLikeC: numOrNull(current.apparent_temperature) ?? temp,
    humidityPct: numOrNull(current.relative_humidity_2m),
    windSpeedKmh: numOrNull(current.wind_speed_10m),
    icon: wmo.icon,
    source: loc.source,
    fetchedAt: new Date().toISOString(),
  };
  cachedWeather = { snapshot, expiresAt: Date.now() + WEATHER_CACHE_TTL_MS };
  return snapshot;
}

async function probeExternalBalance(provider: {
  id: string;
  name: string;
  vendorKind: string;
  endpointUrl: string | null;
  apiKey: string;
  currency: string;
  thresholds: { lowRatio: number; criticalRatio: number; lowAmount: number; criticalAmount: number };
}): Promise<{
  remainingAmount: number | null;
  totalLimitAmount: number | null;
  spentAmount: number | null;
  remainingRatio: number | null;
  tier: string;
  message: string;
}> {
  const defaultUrl =
    provider.vendorKind === 'deepseek' ? 'https://api.deepseek.com/user/balance' : provider.endpointUrl;
  if (!defaultUrl) {
    return {
      remainingAmount: null,
      totalLimitAmount: null,
      spentAmount: null,
      remainingRatio: null,
      tier: 'unknown',
      message: '未配置余额查询端点 URL',
    };
  }
  const safeUrl = assertSafeExternalHttpUrl(provider.endpointUrl || defaultUrl);
  const response = await fetch(safeUrl.toString(), {
    method: 'GET',
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${provider.apiKey}`,
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    return {
      remainingAmount: null,
      totalLimitAmount: null,
      spentAmount: null,
      remainingRatio: null,
      tier: 'unknown',
      message: `查询返回 HTTP ${response.status}`,
    };
  }
  const payload = (await response.json()) as Record<string, unknown>;
  let remainingAmount: number | null = null;
  let totalLimitAmount: number | null = null;
  let spentAmount: number | null = null;

  if (Array.isArray(payload.balance_infos) && payload.balance_infos.length > 0) {
    const picked =
      payload.balance_infos.find(
        (item) => typeof item === 'object' && item !== null && (item as Record<string, unknown>).currency === provider.currency,
      ) ?? payload.balance_infos[0];
    if (typeof picked === 'object' && picked !== null) {
      remainingAmount = numOrNull((picked as Record<string, unknown>).total_balance);
    }
  } else {
    remainingAmount = numOrNull(payload.remaining ?? payload.balance ?? payload.total_balance);
    totalLimitAmount = numOrNull(payload.total ?? payload.limit ?? payload.quota);
    spentAmount = numOrNull(payload.used ?? payload.spent);
    if (remainingAmount === null && totalLimitAmount !== null && spentAmount !== null) {
      remainingAmount = Math.max(0, totalLimitAmount - spentAmount);
    }
  }

  const remainingRatio =
    remainingAmount !== null && totalLimitAmount !== null && totalLimitAmount > 0
      ? Math.max(0, Math.min(1, remainingAmount / totalLimitAmount))
      : null;
  const tier = classifyBalanceTier({
    remainingRatio,
    remainingAmount,
    thresholds: provider.thresholds,
  });
  const message =
    remainingAmount !== null
      ? `当前剩余 ${provider.currency} ${remainingAmount.toFixed(2)}`
      : '已连接，但未识别余额字段';
  return { remainingAmount, totalLimitAmount, spentAmount, remainingRatio, tier, message };
}

async function aggregateBalances(
  db: AppDatabase,
  scope: { enterpriseId: string; userId: string },
): Promise<PetBalanceItem[]> {
  const items: PetBalanceItem[] = [];
  const budget = await getEnterpriseBudget(db, scope.enterpriseId).catch(() => null);
  if (budget?.status) {
    const cnyItem = buildEnterpriseBudgetBalanceItem({
      name: '本公司月度预算 (CNY)',
      currency: 'CNY',
      monthlyLimitMicro: budget.status.cny.capMicro ?? budget.status.cny.warnMicro ?? 0,
      spentMicro: budget.status.cny.spentMicro,
    });
    if (cnyItem) items.push(cnyItem);
    const usdItem = buildEnterpriseBudgetBalanceItem({
      name: '本公司月度预算 (USD)',
      currency: 'USD',
      monthlyLimitMicro: budget.status.usd.capMicro ?? budget.status.usd.warnMicro ?? 0,
      spentMicro: budget.status.usd.spentMicro,
    });
    if (usdItem) items.push(usdItem);
  }
  const external = await listPetBalanceProviderItems(db, scope);
  return [...items, ...external];
}

const speechSynthesizeSchema = z.object({
  text: z.string().trim().min(1).max(600),
  modelId: z.string().max(160).optional(),
  voiceId: z.string().max(160).optional(),
  rate: z.number().finite().min(0.5).max(2).optional(),
});

const speechTranscribeSchema = z.object({
  audioBase64: z.string().min(16).max(16 * 1024 * 1024),
  modelId: z.string().max(160).optional(),
  durationMs: z.number().int().positive().max(120_000).optional(),
});

function petAssetPrefix(enterpriseId: string, userId: string): string {
  return `enterprises/${enterpriseId}/pet/${userId}/`;
}

export function registerPetRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    storage: StorageService;
    gateway: ModelGatewayClient;
    sessionSecret: string;
    companyEvents?: CompanyEventEmitter;
  },
): void {
  const { db, storage, gateway, sessionSecret, companyEvents } = deps;

  /* --- Keyless Weather Lookup (user-authenticated) --- */
  app.get<{ Querystring: { force?: string } }>('/api/pet/weather', async (request, reply) => {
    await requireUser(request, deps);
    const weather = await queryWeatherWithFallback(request.query.force === '1');
    return reply.send({ weather });
  });

  /* --- Bootstrap --- */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/bootstrap',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const scope = { enterpriseId, userId: user.id };
      const { packs, pets } = await ensureDefaultPetSeeded(db, scope);
      const [preferences, todos, notes, balances, events] = await Promise.all([
        getPetPreferences(db, scope),
        listPetTodos(db, scope),
        listPetNotes(db, scope, { includeArchived: true }),
        aggregateBalances(db, scope),
        listCompanyFeedbackEvents(db, { enterpriseId, userId: user.id, limit: 40 }),
      ]);
      void companyEvents?.emitBudgetAlertIfCrossed(enterpriseId);
      return reply.send({ pets, packs, preferences, todos, notes, balances, events });
    },
  );

  /* --- Company Feedback Events (REQ-055) --- */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/events',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const query = parseOrThrow(companyEventsQuerySchema, request.query, 'pet.events.list');
      const events = await listCompanyFeedbackEvents(db, {
        enterpriseId,
        userId: user.id,
        category: query.category,
        limit: query.limit,
      });
      return reply.send({ events });
    },
  );

  /* --- Instances --- */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/instances',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const pets = await listPetInstances(db, { enterpriseId, userId: user.id });
      return reply.send({ pets });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/instances',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createPetInstanceSchema, request.body, 'pet.instance.create');
      const pet = await createPetInstance(db, { enterpriseId, userId: user.id }, input);
      return reply.code(201).send({ pet });
    },
  );

  app.patch<{ Params: { enterpriseId: string; petId: string } }>(
    '/api/enterprises/:enterpriseId/pet/instances/:petId',
    async (request, reply) => {
      const { enterpriseId, petId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(updatePetInstanceSchema, request.body, 'pet.instance.update');
      const pet = await updatePetInstance(db, { enterpriseId, userId: user.id }, petId, input);
      return reply.send({ pet });
    },
  );

  app.delete<{ Params: { enterpriseId: string; petId: string } }>(
    '/api/enterprises/:enterpriseId/pet/instances/:petId',
    async (request, reply) => {
      const { enterpriseId, petId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      await deletePetInstance(db, { enterpriseId, userId: user.id }, petId);
      return reply.send({ ok: true });
    },
  );

  /* --- Pet Packs & Managed S3 Assets --- */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/packs',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const packs = await listPetPacks(db, { enterpriseId, userId: user.id });
      return reply.send({ packs });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/packs',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createPetPackSchema, request.body, 'pet.pack.create');
      const pack = await createPetPack(db, { enterpriseId, userId: user.id }, input);
      return reply.code(201).send({ pack });
    },
  );

  app.patch<{ Params: { enterpriseId: string; packId: string } }>(
    '/api/enterprises/:enterpriseId/pet/packs/:packId',
    async (request, reply) => {
      const { enterpriseId, packId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(updatePetPackSchema, request.body, 'pet.pack.update');
      const pack = await updatePetPack(db, { enterpriseId, userId: user.id }, packId, input);
      return reply.send({ pack });
    },
  );

  app.delete<{ Params: { enterpriseId: string; packId: string } }>(
    '/api/enterprises/:enterpriseId/pet/packs/:packId',
    async (request, reply) => {
      const { enterpriseId, packId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      await deletePetPack(db, { enterpriseId, userId: user.id }, packId);
      return reply.send({ ok: true });
    },
  );

  app.post<{
    Params: { enterpriseId: string; packId: string };
    Querystring: { bucket?: string; label?: string; weight?: string };
  }>('/api/enterprises/:enterpriseId/pet/packs/:packId/assets', async (request, reply) => {
    const { enterpriseId, packId } = request.params;
    const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const bucketParsed = petAnimationBucketSchema.safeParse(request.query.bucket ?? 'idle');
    if (!bucketParsed.success) {
      throw new DomainError('VALIDATION_ERROR', '动画分桶名称不合法', { operation: 'pet.pack.asset' });
    }
    const contentType = String(request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    const ext = ALLOWED_ASSET_MIME_EXT[contentType];
    if (!ext) {
      throw new DomainError('VALIDATION_ERROR', '仅支持上传 WebM、MP4、PNG、JPEG、WebP 或 GIF 素材', {
        operation: 'pet.pack.asset',
      });
    }
    const body = request.body;
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > MAX_PET_ASSET_BYTES) {
      throw new DomainError('VALIDATION_ERROR', '素材体积须在 1 字节至 15MB 之间', {
        operation: 'pet.pack.asset',
      });
    }
    const assetId = randomUUID();
    const relativePath = `packs/${packId}/${assetId}.${ext}`;
    const storageKey = `${petAssetPrefix(enterpriseId, user.id)}${relativePath}`;
    await storage.putObject({
      key: storageKey,
      body,
      contentType,
      sha256: assetId,
    });
    const weightNum = Number(request.query.weight ?? '1');
    const labelRaw = (request.query.label ?? '').trim();
    const clip = {
      id: assetId,
      label: labelRaw || `${bucketParsed.data}-${assetId.slice(0, 6)}`,
      weight: Number.isFinite(weightNum) && weightNum > 0 && weightNum <= 100 ? weightNum : 1,
      url: `/api/enterprises/${enterpriseId}/pet/assets/${relativePath}`,
      storageKey,
      mimeType: contentType,
      loop: false,
    };
    const pack = await appendClipToPetPack(
      db,
      { enterpriseId, userId: user.id },
      packId,
      bucketParsed.data,
      clip,
    );
    return reply.code(201).send({ pack, clip });
  });

  app.get<{ Params: { enterpriseId: string; '*': string } }>(
    '/api/enterprises/:enterpriseId/pet/assets/*',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const rel = (request.params['*'] ?? '').trim();
      if (!rel || rel.includes('..') || rel.startsWith('/')) {
        throw new DomainError('FORBIDDEN', '非法资产路径', { operation: 'pet.asset.read' });
      }
      const key = `${petAssetPrefix(enterpriseId, user.id)}${rel}`;
      try {
        const obj = await storage.getObjectBuffer(key);
        if (obj.contentType) reply.header('content-type', obj.contentType);
        reply.header('cache-control', 'private, max-age=3600');
        return reply.send(obj.buffer);
      } catch {
        throw new DomainError('NOT_FOUND', '宠物素材不存在或无权访问', { operation: 'pet.asset.read' });
      }
    },
  );

  /* --- Preferences --- */
  app.put<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/preferences',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(petPreferencesSchema, request.body, 'pet.preferences.save');
      const preferences = await savePetPreferences(db, { enterpriseId, userId: user.id }, input);
      return reply.send({ preferences });
    },
  );

  /* --- Todos & Markdown Notes --- */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/todos',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const todos = await listPetTodos(db, { enterpriseId, userId: user.id });
      return reply.send({ todos });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/todos',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createPetTodoSchema, request.body, 'pet.todo.create');
      const todo = await createPetTodo(db, { enterpriseId, userId: user.id }, input);
      return reply.code(201).send({ todo });
    },
  );

  app.patch<{ Params: { enterpriseId: string; todoId: string } }>(
    '/api/enterprises/:enterpriseId/pet/todos/:todoId',
    async (request, reply) => {
      const { enterpriseId, todoId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(updatePetTodoSchema, request.body, 'pet.todo.update');
      const todo = await updatePetTodo(db, { enterpriseId, userId: user.id }, todoId, input);
      return reply.send({ todo });
    },
  );

  app.delete<{ Params: { enterpriseId: string; todoId: string } }>(
    '/api/enterprises/:enterpriseId/pet/todos/:todoId',
    async (request, reply) => {
      const { enterpriseId, todoId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      await deletePetTodo(db, { enterpriseId, userId: user.id }, todoId);
      return reply.send({ ok: true });
    },
  );

  app.get<{ Params: { enterpriseId: string }; Querystring: { includeArchived?: string; todoId?: string } }>(
    '/api/enterprises/:enterpriseId/pet/notes',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const notes = await listPetNotes(db, { enterpriseId, userId: user.id }, {
        includeArchived: request.query.includeArchived === '1',
        todoId: request.query.todoId || undefined,
      });
      return reply.send({ notes });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/notes',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createPetNoteSchema, request.body, 'pet.note.create');
      const note = await createPetNote(db, { enterpriseId, userId: user.id }, input);
      return reply.code(201).send({ note });
    },
  );

  app.patch<{ Params: { enterpriseId: string; noteId: string } }>(
    '/api/enterprises/:enterpriseId/pet/notes/:noteId',
    async (request, reply) => {
      const { enterpriseId, noteId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(updatePetNoteSchema, request.body, 'pet.note.update');
      const note = await updatePetNote(db, { enterpriseId, userId: user.id }, noteId, input);
      return reply.send({ note });
    },
  );

  app.delete<{ Params: { enterpriseId: string; noteId: string } }>(
    '/api/enterprises/:enterpriseId/pet/notes/:noteId',
    async (request, reply) => {
      const { enterpriseId, noteId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      await deletePetNote(db, { enterpriseId, userId: user.id }, noteId);
      return reply.send({ ok: true });
    },
  );

  /* --- Persistent Chat, Memories & Chatter --- */
  app.get<{ Params: { enterpriseId: string; petId: string } }>(
    '/api/enterprises/:enterpriseId/pet/instances/:petId/chat',
    async (request, reply) => {
      const { enterpriseId, petId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const scope = { enterpriseId, userId: user.id };
      const [messages, memories] = await Promise.all([
        listPetChatMessages(db, scope, petId),
        listPetMemories(db, scope, petId),
      ]);
      return reply.send({ messages, memories });
    },
  );

  app.post<{ Params: { enterpriseId: string; petId: string } }>(
    '/api/enterprises/:enterpriseId/pet/instances/:petId/chat',
    async (request, reply) => {
      const { enterpriseId, petId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const scope = { enterpriseId, userId: user.id };
      const input = parseOrThrow(petChatInputSchema, request.body, 'pet.chat');
      const pet = await assertOwnedPetInstance(db, scope, petId);

      let imageStorageKey: string | null = null;
      let imageMimeType: string | null = null;
      let inferImages: Array<{ mimeType: string; dataBase64: string; name?: string }> | undefined;
      if (input.imageBase64 && input.imageMimeType) {
        const buf = Buffer.from(input.imageBase64, 'base64');
        if (buf.length > 0 && buf.length <= MAX_PET_ASSET_BYTES) {
          const ext = ALLOWED_ASSET_MIME_EXT[input.imageMimeType] ?? 'png';
          const imgId = randomUUID();
          imageStorageKey = `${petAssetPrefix(enterpriseId, user.id)}chat/${petId}/${imgId}.${ext}`;
          imageMimeType = input.imageMimeType;
          await storage.putObject({
            key: imageStorageKey,
            body: buf,
            contentType: input.imageMimeType,
            sha256: imgId,
          });
          inferImages = [{ mimeType: input.imageMimeType, dataBase64: input.imageBase64, name: `pet-chat.${ext}` }];
        }
      }

      const weatherSnapshot = (input.weather as PetWeatherSnapshot | null | undefined) ?? null;
      const userMessage = await appendPetChatMessage(db, scope, {
        petId,
        role: 'user',
        content: input.message,
        imageStorageKey,
        imageMimeType,
        weather: weatherSnapshot,
      });

      const [recent, memories] = await Promise.all([
        listPetChatMessages(db, scope, petId, 14),
        listPetMemories(db, scope, petId),
      ]);

      const weatherContext = weatherSnapshot
        ? `当前环境天气：${weatherSnapshot.city} ${weatherSnapshot.condition} ${weatherSnapshot.temperatureC}°C（体感 ${weatherSnapshot.feelsLikeC ?? weatherSnapshot.temperatureC}°C，湿度 ${weatherSnapshot.humidityPct ?? '未知'}%，风速 ${weatherSnapshot.windSpeedKmh ?? '未知'} km/h）。`
        : '';
      const memoryContext =
        memories.length > 0
          ? `关于主人的长期记忆：\n${memories.slice(0, 12).map((m) => `- ${m.summary}`).join('\n')}`
          : '';
      const systemPrompt = [
        pet.personaPrompt || `你是陪伴主人的桌面小宠「${pet.name}」。说话自然、简短、温暖，只说人话。`,
        weatherContext,
        memoryContext,
        '回答控制在 2~4 句内，适合宠物气泡展示和语音朗读。',
      ]
        .filter(Boolean)
        .join('\n\n');

      const transcript = recent
        .map((m) => `${m.role === 'user' ? '主人' : pet.name}：${m.content}`)
        .join('\n');

      let replyText = '';
      try {
        const result = await gateway.infer({
          enterpriseId,
          userId: user.id,
          routingPurpose: inferImages ? 'vision' : 'chat',
          requestKind: 'chat',
          requestId: `pet-chat-${randomUUID()}`,
          purpose: 'pet_chat',
          systemPrompt,
          prompt: transcript,
          images: inferImages,
          maxTokens: 320,
          temperature: 0.8,
        });
        replyText = (result.request.responseText ?? '').trim();
      } catch {
        replyText = `滴～${pet.name}暂时没连上公司模型网关，不过我记下啦：“${input.message.slice(0, 40)}”。`;
      }
      if (!replyText) {
        replyText = '滴～我听到了，我在呢！';
      }

      const assistantMessage = await appendPetChatMessage(db, scope, {
        petId,
        role: 'assistant',
        content: replyText,
        weather: weatherSnapshot,
      });

      // Keep concise durable memory when user states a preference or fact.
      let newMemory = null;
      if (/(记住|我喜欢|我不喜欢|叫我|习惯|以后|每周|每天)/.test(input.message)) {
        newMemory = await createPetMemory(db, scope, petId, {
          summary: input.message.slice(0, 180),
          importance: 4,
        }).catch(() => null);
      }

      return reply.send({ userMessage, assistantMessage, newMemory });
    },
  );

  app.delete<{ Params: { enterpriseId: string; petId: string } }>(
    '/api/enterprises/:enterpriseId/pet/instances/:petId/chat',
    async (request, reply) => {
      const { enterpriseId, petId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      await clearPetChatHistory(db, { enterpriseId, userId: user.id }, petId);
      return reply.send({ ok: true });
    },
  );

  app.get<{ Params: { enterpriseId: string; petId: string } }>(
    '/api/enterprises/:enterpriseId/pet/instances/:petId/memories',
    async (request, reply) => {
      const { enterpriseId, petId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const memories = await listPetMemories(db, { enterpriseId, userId: user.id }, petId);
      return reply.send({ memories });
    },
  );

  app.post<{ Params: { enterpriseId: string; petId: string } }>(
    '/api/enterprises/:enterpriseId/pet/instances/:petId/memories',
    async (request, reply) => {
      const { enterpriseId, petId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createPetMemorySchema, request.body, 'pet.memory.create');
      const memory = await createPetMemory(db, { enterpriseId, userId: user.id }, petId, input);
      return reply.code(201).send({ memory });
    },
  );

  app.delete<{ Params: { enterpriseId: string; petId: string; memoryId: string } }>(
    '/api/enterprises/:enterpriseId/pet/instances/:petId/memories/:memoryId',
    async (request, reply) => {
      const { enterpriseId, petId, memoryId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      await deletePetMemory(db, { enterpriseId, userId: user.id }, petId, memoryId);
      return reply.send({ ok: true });
    },
  );

  app.post<{ Params: { enterpriseId: string; petId: string } }>(
    '/api/enterprises/:enterpriseId/pet/instances/:petId/chatter',
    async (request, reply) => {
      const { enterpriseId, petId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(petChatterInputSchema, request.body ?? {}, 'pet.chatter');
      const pet = await assertOwnedPetInstance(db, { enterpriseId, userId: user.id }, petId);

      const fallbackPool = input.mode === 'dream' ? DREAM_TALK_LINES : NORMAL_CHATTER_LINES;
      const fallbackText = fallbackPool[Math.floor(Math.random() * fallbackPool.length)]!;

      if (!input.useAi) {
        return reply.send({ text: fallbackText, source: 'builtin' });
      }

      try {
        const prompt =
          input.mode === 'dream'
            ? '你正睡着，说一句不超过 20 个字的温柔梦话。'
            : `结合状态随口碎碎念一句（不超过 28 个字）：${input.weatherSummary ?? ''} ${input.workSummary ?? ''}`.trim();
        const res = await gateway.infer({
          enterpriseId,
          userId: user.id,
          routingPurpose: 'chat',
          requestKind: 'chat',
          requestId: `pet-chatter-${randomUUID()}`,
          purpose: 'pet_chatter',
          systemPrompt: pet.personaPrompt || `你是陪伴主人的「${pet.name}」。`,
          prompt,
          maxTokens: 80,
          temperature: 0.95,
        });
        const text = (res.request.responseText ?? '').trim();
        return reply.send({ text: text || fallbackText, source: text ? 'ai' : 'builtin' });
      } catch {
        return reply.send({ text: fallbackText, source: 'builtin' });
      }
    },
  );

  /* --- Speech (TTS / ASR via model-gateway) --- */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/speech/options',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const options = await gateway.getSpeechOptions(enterpriseId).catch(() => ({ models: [] }));
      return reply.send(options);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/speech/synthesize',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(speechSynthesizeSchema, request.body, 'pet.speech.synthesize');
      const result = await gateway.synthesizeSpeech({
        enterpriseId,
        userId: user.id,
        modelId: input.modelId || 'local-macos-say',
        voiceId: input.voiceId,
        text: input.text,
        delivery: input.rate ? { speed: input.rate } : undefined,
        submissionId: `pet-tts-${randomUUID()}`,
      });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/speech/transcribe',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(speechTranscribeSchema, request.body, 'pet.speech.transcribe');
      const result = await gateway.transcribeSpeech({
        enterpriseId,
        modelId: input.modelId,
        audioBase64: input.audioBase64,
        durationMs: input.durationMs,
        submissionId: `pet-asr-${randomUUID()}`,
      });
      return reply.send(result);
    },
  );

  /* --- Balances (Enterprise Budget + Encrypted External Providers) --- */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/balances',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const items = await aggregateBalances(db, { enterpriseId, userId: user.id });
      return reply.send({ items });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/balances/providers',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createPetBalanceProviderSchema, request.body, 'pet.balance.create');
      if (input.endpointUrl) {
        assertSafeExternalHttpUrl(input.endpointUrl);
      }
      const item = await createPetBalanceProvider(
        db,
        { enterpriseId, userId: user.id },
        input,
        sessionSecret,
      );
      return reply.code(201).send({ item });
    },
  );

  app.patch<{ Params: { enterpriseId: string; providerId: string } }>(
    '/api/enterprises/:enterpriseId/pet/balances/providers/:providerId',
    async (request, reply) => {
      const { enterpriseId, providerId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(updatePetBalanceProviderSchema, request.body, 'pet.balance.update');
      if (input.endpointUrl) {
        assertSafeExternalHttpUrl(input.endpointUrl);
      }
      const item = await updatePetBalanceProvider(
        db,
        { enterpriseId, userId: user.id },
        providerId,
        input,
        sessionSecret,
      );
      return reply.send({ item });
    },
  );

  app.delete<{ Params: { enterpriseId: string; providerId: string } }>(
    '/api/enterprises/:enterpriseId/pet/balances/providers/:providerId',
    async (request, reply) => {
      const { enterpriseId, providerId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      await deletePetBalanceProvider(db, { enterpriseId, userId: user.id }, providerId);
      return reply.send({ ok: true });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/balances/refresh',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const scope = { enterpriseId, userId: user.id };
      const providers = await listPetBalanceProvidersForProbe(db, scope, sessionSecret);
      await Promise.all(
        providers.map(async (provider) => {
          try {
            const snap = await probeExternalBalance(provider);
            await savePetBalanceProviderSnapshot(db, scope, provider.id, snap);
          } catch (err) {
            await savePetBalanceProviderSnapshot(db, scope, provider.id, {
              remainingAmount: null,
              totalLimitAmount: null,
              spentAmount: null,
              remainingRatio: null,
              tier: 'unknown',
              message: err instanceof Error ? err.message : '余额刷新失败',
            });
          }
        }),
      );
      const items = await aggregateBalances(db, scope);
      return reply.send({ items });
    },
  );

  /* --- Status Feed for Desktop Transparent Window --- */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/pet/status-feed',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const scope = { enterpriseId, userId: user.id };

      const [controlSnap, pendingGateRow, todos, balances] = await Promise.all([
        getControlSnapshot(db, enterpriseId).catch(() => null),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(dshConfirmationGates)
          .where(and(eq(dshConfirmationGates.enterpriseId, enterpriseId), eq(dshConfirmationGates.status, 'pending')))
          .then((rows) => rows[0])
          .catch(() => ({ count: 0 })),
        listPetTodos(db, scope),
        aggregateBalances(db, scope),
      ]);

      const stopped = Boolean(controlSnap?.stops?.some((s) => s.active && s.projectScope === '*'));
      const pendingApprovals = Number(pendingGateRow?.count ?? 0);
      let workState: PetWorkStateSignal;
      if (stopped) {
        workState = {
          state: 'emergency_stop',
          headline: '公司已进入紧急停派状态',
          pendingCount: pendingApprovals,
          updatedAt: new Date().toISOString(),
        };
      } else if (pendingApprovals > 0) {
        workState = {
          state: 'waiting_approval',
          headline: `有 ${pendingApprovals} 项确认闸门待你拍板`,
          pendingCount: pendingApprovals,
          updatedAt: new Date().toISOString(),
        };
      } else {
        workState = {
          state: 'idle',
          headline: '一切平稳运行中',
          pendingCount: 0,
          updatedAt: new Date().toISOString(),
        };
      }

      return reply.send({
        workState,
        pendingTodoCount: todos.filter((t) => !t.completedAt).length,
        balances,
      });
    },
  );
}
