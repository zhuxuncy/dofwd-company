import {
  DEFAULT_PET_PREFERENCES,
  type CreatePetInstanceInput,
  type CreatePetMemoryInput,
  type CreatePetNoteInput,
  type CreatePetPackInput,
  type CreatePetTodoInput,
  type PetAnimationBucket,
  type PetBalanceItem,
  type PetBootstrapResponse,
  type PetChatInput,
  type PetChatMessageRecord,
  type PetClipEntry,
  type PetHostMode,
  type PetInstanceRecord,
  type PetMemoryRecord,
  type PetNoteRecord,
  type PetPackRecord,
  type PetPreferences,
  type PetTodoRecord,
  type PetWeatherSnapshot,
  type UpdatePetInstanceInput,
  type UpdatePetNoteInput,
  type UpdatePetPackInput,
  type UpdatePetTodoInput,
} from '@dofwd-company/contracts';
import {
  BUILTIN_LOCAL_WALLE_PACK_ID,
  DEFAULT_LOCAL_WALLE_PACK,
  type PetChatTurnResponse,
  type PetHostAdapter,
} from '../types.js';
import { deletePetAssetBlob, getPetAssetBlob, putPetAssetBlob } from './idb-assets.js';

export interface StandaloneAiConfig {
  endpoint: string;
  model: string;
  apiKey: string;
}

const STORAGE_KEY = 'dofwd-pet-standalone-state-v1';

interface StandaloneState {
  pets: PetInstanceRecord[];
  packs: PetPackRecord[];
  preferences: PetPreferences;
  todos: PetTodoRecord[];
  notes: PetNoteRecord[];
  chats: Record<string, PetChatMessageRecord[]>;
  memories: Record<string, PetMemoryRecord[]>;
  aiEndpoint?: string;
  aiApiKey?: string;
  aiModel?: string;
}

const STANDALONE_CHATTER = [
  '滴～独立模式下我也稳稳陪着你。',
  '悬停我按 N 就能打开 Markdown 笔记哦。',
  '按 G 键指个位置，我踩着履带马上过去。',
  '双击我拉开弹弓，看看能飞多远！',
];

const STANDALONE_DREAMS = [
  '呼……zzZ……在独立宇宙里充电中……',
  'zzZ……把烦恼压成整齐的小方块……',
  '嘀嘀……明天也要开心开工……',
];

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function defaultState(): StandaloneState {
  const ts = nowIso();
  return {
    packs: [DEFAULT_LOCAL_WALLE_PACK],
    pets: [
      {
        id: 'local-wally-1',
        enterpriseId: null,
        userId: 'local-user',
        packId: BUILTIN_LOCAL_WALLE_PACK_ID,
        name: '瓦宝',
        personaPrompt: DEFAULT_LOCAL_WALLE_PACK.manifest.defaultPersona,
        scale: 1,
        posX: null,
        posY: null,
        displayId: null,
        sleepState: 'awake',
        sleepPose: 'cube_tuck',
        visible: true,
        createdAt: ts,
        updatedAt: ts,
      },
    ],
    preferences: DEFAULT_PET_PREFERENCES,
    todos: [],
    notes: [],
    chats: {},
    memories: {},
  };
}

function loadState(): StandaloneState {
  if (typeof window === 'undefined') return defaultState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw) as Partial<StandaloneState>;
    const base = defaultState();
    const packs = Array.isArray(parsed.packs) && parsed.packs.length > 0 ? parsed.packs : base.packs;
    if (!packs.some((p) => p.id === BUILTIN_LOCAL_WALLE_PACK_ID)) {
      packs.unshift(DEFAULT_LOCAL_WALLE_PACK);
    }
    return {
      packs,
      pets: Array.isArray(parsed.pets) && parsed.pets.length > 0 ? parsed.pets : base.pets,
      preferences: { ...DEFAULT_PET_PREFERENCES, ...(parsed.preferences ?? {}) },
      todos: Array.isArray(parsed.todos) ? parsed.todos : [],
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      chats: parsed.chats ?? {},
      memories: parsed.memories ?? {},
      aiEndpoint: parsed.aiEndpoint,
      aiApiKey: parsed.aiApiKey,
      aiModel: parsed.aiModel,
    };
  } catch {
    return defaultState();
  }
}

function saveState(state: StandaloneState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage quota exceeded
  }
}

function hydrateTodos(state: StandaloneState): PetTodoRecord[] {
  return state.todos.map((todo) => {
    const linked = state.notes.filter((n) => n.todoId === todo.id && !n.archivedAt);
    return {
      ...todo,
      noteCount: linked.length,
      linkedNoteId: linked[0]?.id ?? null,
    };
  });
}

async function fetchStandaloneWeather(): Promise<PetWeatherSnapshot> {
  // Primary: UApiPro
  try {
    const res = await fetch('https://uapis.cn/api/v1/misc/weather', { signal: AbortSignal.timeout(4500) });
    if (res.ok) {
      const data = (await res.json()) as Record<string, unknown>;
      const city = typeof data.city === 'string' ? data.city : '';
      const temp = Number(data.temperature);
      const cond = typeof data.weather === 'string' ? data.weather : '';
      if (city && Number.isFinite(temp) && cond) {
        return {
          city,
          condition: cond,
          temperatureC: temp,
          feelsLikeC: Number.isFinite(Number(data.feels_like)) ? Number(data.feels_like) : temp,
          humidityPct: Number.isFinite(Number(data.humidity)) ? Number(data.humidity) : null,
          windSpeedKmh: Number.isFinite(Number(data.wind_speed)) ? Number(data.wind_speed) : null,
          icon: /雨/.test(cond) ? 'rain' : /雪/.test(cond) ? 'snow' : /晴/.test(cond) ? 'sun' : 'cloud',
          source: 'uapipro',
          fetchedAt: nowIso(),
        };
      }
    }
  } catch {
    // Fallback below
  }

  // Fallback: ipwho.is + Open-Meteo
  const locRes = await fetch('https://ipwho.is/', { signal: AbortSignal.timeout(4500) });
  const loc = (await locRes.json()) as Record<string, unknown>;
  const lat = Number(loc.latitude);
  const lon = Number(loc.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error('暂时无法获取当前城市与天气信息');
  }
  const metRes = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m`,
    { signal: AbortSignal.timeout(4500) },
  );
  const met = (await metRes.json()) as { current?: Record<string, number> };
  const c = met.current ?? {};
  const code = Number(c.weather_code ?? 1);
  return {
    city: typeof loc.city === 'string' && loc.city ? loc.city : '当前位置',
    condition: code === 0 ? '晴' : code >= 51 && code <= 82 ? '雨' : code >= 71 ? '雪' : '多云',
    temperatureC: Number(c.temperature_2m ?? 20),
    feelsLikeC: Number(c.apparent_temperature ?? c.temperature_2m ?? 20),
    humidityPct: Number.isFinite(Number(c.relative_humidity_2m)) ? Number(c.relative_humidity_2m) : null,
    windSpeedKmh: Number.isFinite(Number(c.wind_speed_10m)) ? Number(c.wind_speed_10m) : null,
    icon: code === 0 ? 'sun' : code >= 51 && code <= 82 ? 'rain' : code >= 71 ? 'snow' : 'partly_cloudy',
    source: 'open_meteo_ipwho',
    fetchedAt: nowIso(),
  };
}

/**
 * Fully independent LocalStorage-backed adapter for standalone mode (/pet)
 * and desktop standalone mode — zero dependency on DSH or company auth.
 */
export class LocalStoragePetAdapter implements PetHostAdapter {
  readonly mode: PetHostMode;
  readonly supportsRemoteBalanceProviders = false;
  readonly supportsAssetUpload = true;
  private state: StandaloneState;
  private objectUrls = new Map<string, string>();

  constructor(mode: PetHostMode = 'standalone') {
    this.mode = mode;
    this.state = loadState();
  }

  private persist(): void {
    saveState(this.state);
  }

  getStandaloneAiConfig(): StandaloneAiConfig {
    this.state = loadState();
    return {
      endpoint: this.state.aiEndpoint ?? '',
      model: this.state.aiModel ?? '',
      apiKey: this.state.aiApiKey ?? '',
    };
  }

  saveStandaloneAiConfig(config: StandaloneAiConfig): void {
    this.state.aiEndpoint = config.endpoint.trim();
    this.state.aiModel = config.model.trim();
    this.state.aiApiKey = config.apiKey.trim();
    this.persist();
  }

  private async hydratePackUrls(packs: PetPackRecord[]): Promise<void> {
    for (const pack of packs) {
      for (const clips of Object.values(pack.manifest.animations ?? {})) {
        for (const clip of clips) {
          if (!clip.storageKey || !clip.storageKey.startsWith('idb:')) continue;
          const cached = this.objectUrls.get(clip.storageKey);
          if (cached) {
            clip.url = cached;
            continue;
          }
          try {
            const blob = await getPetAssetBlob(clip.storageKey);
            if (blob) {
              const url = URL.createObjectURL(blob);
              this.objectUrls.set(clip.storageKey, url);
              clip.url = url;
            }
          } catch {
            // Skip unreadable blob gracefully
          }
        }
      }
    }
  }

  async bootstrap(): Promise<PetBootstrapResponse> {
    this.state = loadState();
    await this.hydratePackUrls(this.state.packs);
    return {
      pets: this.state.pets.map((p) => ({ ...p })),
      packs: this.state.packs.map((p) => ({ ...p })),
      preferences: { ...this.state.preferences },
      todos: hydrateTodos(this.state),
      notes: this.state.notes.map((n) => ({ ...n })),
      balances: [],
    };
  }

  async createPet(input: CreatePetInstanceInput): Promise<PetInstanceRecord> {
    const ts = nowIso();
    const pet: PetInstanceRecord = {
      id: uid('pet'),
      enterpriseId: null,
      userId: 'local-user',
      packId: input.packId,
      name: input.name,
      personaPrompt: input.personaPrompt,
      scale: input.scale,
      posX: input.posX ?? null,
      posY: input.posY ?? null,
      displayId: input.displayId ?? null,
      sleepState: 'awake',
      sleepPose: input.sleepPose,
      visible: true,
      createdAt: ts,
      updatedAt: ts,
    };
    this.state.pets = [...this.state.pets, pet];
    this.persist();
    return { ...pet };
  }

  async updatePet(petId: string, input: UpdatePetInstanceInput): Promise<PetInstanceRecord> {
    const target = this.state.pets.find((p) => p.id === petId);
    if (!target) throw new Error('未找到宠物');
    Object.assign(target, {
      ...input,
      posX: input.posX === undefined ? target.posX : input.posX,
      posY: input.posY === undefined ? target.posY : input.posY,
      displayId: input.displayId === undefined ? target.displayId : input.displayId,
      updatedAt: nowIso(),
    });
    this.persist();
    return { ...target };
  }

  async deletePet(petId: string): Promise<void> {
    this.state.pets = this.state.pets.filter((p) => p.id !== petId);
    this.persist();
  }

  async createPack(input: CreatePetPackInput): Promise<PetPackRecord> {
    const ts = nowIso();
    const pack: PetPackRecord = {
      id: uid('pack'),
      enterpriseId: null,
      ownerUserId: 'local-user',
      slug: input.slug,
      name: input.name,
      description: input.description,
      rendererKind: input.rendererKind,
      manifest: input.manifest,
      isBuiltin: false,
      createdAt: ts,
      updatedAt: ts,
    };
    this.state.packs = [...this.state.packs, pack];
    this.persist();
    return { ...pack };
  }

  async updatePack(packId: string, input: UpdatePetPackInput): Promise<PetPackRecord> {
    const target = this.state.packs.find((p) => p.id === packId);
    if (!target) throw new Error('未找到物种包');
    Object.assign(target, input, { updatedAt: nowIso() });
    this.persist();
    return { ...target };
  }

  async deletePack(packId: string): Promise<void> {
    const target = this.state.packs.find((p) => p.id === packId && !p.isBuiltin);
    if (target) {
      for (const clips of Object.values(target.manifest.animations ?? {})) {
        for (const clip of clips) {
          if (clip.storageKey?.startsWith('idb:')) {
            const url = this.objectUrls.get(clip.storageKey);
            if (url) {
              URL.revokeObjectURL(url);
              this.objectUrls.delete(clip.storageKey);
            }
            void deletePetAssetBlob(clip.storageKey).catch(() => undefined);
          }
        }
      }
    }
    this.state.packs = this.state.packs.filter((p) => p.id !== packId || p.isBuiltin);
    this.persist();
  }

  async uploadPackAsset(
    packId: string,
    file: File,
    options: { bucket: PetAnimationBucket; label?: string; weight?: number },
  ): Promise<{ pack: PetPackRecord; clip: PetClipEntry }> {
    const pack = this.state.packs.find((p) => p.id === packId);
    if (!pack) throw new Error('未找到物种包');
    const clipId = uid('clip');
    const storageKey = `idb:${packId}:${clipId}`;
    await putPetAssetBlob(storageKey, file);
    const url = URL.createObjectURL(file);
    this.objectUrls.set(storageKey, url);
    const clip: PetClipEntry = {
      id: clipId,
      label: options.label || file.name,
      weight: options.weight ?? 1,
      url,
      storageKey,
      mimeType: file.type,
      loop: false,
    };
    pack.manifest.animations[options.bucket] = [...(pack.manifest.animations[options.bucket] ?? []), clip];
    pack.rendererKind = pack.isBuiltin ? pack.rendererKind : 'video_pack';
    pack.updatedAt = nowIso();
    this.persist();
    return { pack: { ...pack }, clip };
  }

  async savePreferences(next: PetPreferences): Promise<PetPreferences> {
    this.state.preferences = next;
    this.persist();
    return next;
  }

  async createTodo(input: CreatePetTodoInput): Promise<PetTodoRecord> {
    const ts = nowIso();
    const todo: PetTodoRecord = {
      id: uid('todo'),
      enterpriseId: null,
      userId: 'local-user',
      petId: input.petId ?? null,
      title: input.title,
      dueAt: input.dueAt ?? null,
      completedAt: null,
      lastRemindedAt: null,
      noteCount: 0,
      linkedNoteId: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.state.todos = [...this.state.todos, todo];
    this.persist();
    return { ...todo };
  }

  async updateTodo(todoId: string, input: UpdatePetTodoInput): Promise<PetTodoRecord> {
    const target = this.state.todos.find((t) => t.id === todoId);
    if (!target) throw new Error('未找到待办');
    if (input.title !== undefined) target.title = input.title;
    if (input.dueAt !== undefined) target.dueAt = input.dueAt;
    if (input.completed !== undefined) target.completedAt = input.completed ? nowIso() : null;
    if (input.lastRemindedAt !== undefined) target.lastRemindedAt = input.lastRemindedAt;
    target.updatedAt = nowIso();
    this.persist();
    return hydrateTodos(this.state).find((t) => t.id === todoId)!;
  }

  async deleteTodo(todoId: string): Promise<void> {
    this.state.todos = this.state.todos.filter((t) => t.id !== todoId);
    this.persist();
  }

  async createNote(input: CreatePetNoteInput): Promise<PetNoteRecord> {
    const ts = nowIso();
    const note: PetNoteRecord = {
      id: uid('note'),
      enterpriseId: null,
      userId: 'local-user',
      todoId: input.todoId ?? null,
      title: input.title,
      contentMarkdown: input.contentMarkdown,
      category: input.category,
      pinned: input.pinned,
      archivedAt: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.state.notes = [note, ...this.state.notes];
    this.persist();
    return { ...note };
  }

  async updateNote(noteId: string, input: UpdatePetNoteInput): Promise<PetNoteRecord> {
    const target = this.state.notes.find((n) => n.id === noteId);
    if (!target) throw new Error('未找到笔记');
    if (input.title !== undefined) target.title = input.title;
    if (input.contentMarkdown !== undefined) target.contentMarkdown = input.contentMarkdown;
    if (input.category !== undefined) target.category = input.category;
    if (input.pinned !== undefined) target.pinned = input.pinned;
    if (input.todoId !== undefined) target.todoId = input.todoId;
    if (input.archived !== undefined) target.archivedAt = input.archived ? nowIso() : null;
    target.updatedAt = nowIso();
    this.persist();
    return { ...target };
  }

  async deleteNote(noteId: string): Promise<void> {
    this.state.notes = this.state.notes.filter((n) => n.id !== noteId);
    this.persist();
  }

  async listChat(petId: string): Promise<{ messages: PetChatMessageRecord[]; memories: PetMemoryRecord[] }> {
    return {
      messages: this.state.chats[petId] ?? [],
      memories: this.state.memories[petId] ?? [],
    };
  }

  private async callOptionalOpenAi(messages: Array<{ role: string; content: string }>, maxTokens = 260): Promise<string | null> {
    const endpoint = this.state.aiEndpoint?.trim();
    const model = this.state.aiModel?.trim();
    if (!endpoint || !model) return null;
    const url = endpoint.endsWith('/chat/completions') ? endpoint : `${endpoint.replace(/\/$/, '')}/chat/completions`;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.state.aiApiKey?.trim()) {
      headers.authorization = `Bearer ${this.state.aiApiKey.trim()}`;
    }
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature: 0.85 }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const text = data.choices?.[0]?.message?.content?.trim();
      return text || null;
    } catch {
      return null;
    }
  }

  async sendChat(petId: string, input: PetChatInput): Promise<PetChatTurnResponse> {
    const pet = this.state.pets.find((p) => p.id === petId);
    const weather = (input.weather as PetWeatherSnapshot | null | undefined) ?? null;
    const userMessage: PetChatMessageRecord = {
      id: uid('msg'),
      petId,
      role: 'user',
      content: input.message,
      imageUrl: input.imageBase64 && input.imageMimeType ? `data:${input.imageMimeType};base64,${input.imageBase64}` : null,
      weather,
      createdAt: nowIso(),
    };
    const recent = (this.state.chats[petId] ?? []).slice(-10);
    const memories = (this.state.memories[petId] ?? []).slice(0, 8);
    const systemParts = [
      pet?.personaPrompt || `你是陪伴主人的桌面小宠「${pet?.name ?? '瓦宝'}」。说话简短自然，只说人话。`,
      weather ? `当前天气：${weather.city} ${weather.condition} ${weather.temperatureC}°C。` : '',
      memories.length > 0 ? `长期记忆：\n${memories.map((m) => `- ${m.summary}`).join('\n')}` : '',
    ].filter(Boolean);
    const aiReply = await this.callOptionalOpenAi([
      { role: 'system', content: systemParts.join('\n\n') },
      ...recent.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: input.message },
    ]);
    const reply = aiReply ?? `滴～${pet?.name ?? '瓦宝'}在独立模式收到啦：“${input.message.slice(0, 60)}”。（在设置里填上 OpenAI 兼容模型地址即可解锁真实 AI 对话）`;
    const assistantMessage: PetChatMessageRecord = {
      id: uid('msg'),
      petId,
      role: 'assistant',
      content: reply,
      imageUrl: null,
      weather,
      createdAt: nowIso(),
    };
    this.state.chats[petId] = [...(this.state.chats[petId] ?? []), userMessage, assistantMessage];
    let newMemory: PetMemoryRecord | null = null;
    if (/(记住|喜欢|习惯|叫我)/.test(input.message)) {
      newMemory = await this.createMemory(petId, { summary: input.message.slice(0, 160), importance: 4 });
    }
    this.persist();
    return { userMessage, assistantMessage, newMemory };
  }

  async clearChat(petId: string): Promise<void> {
    this.state.chats[petId] = [];
    this.persist();
  }

  async createMemory(petId: string, input: CreatePetMemoryInput): Promise<PetMemoryRecord> {
    const ts = nowIso();
    const mem: PetMemoryRecord = {
      id: uid('mem'),
      petId,
      summary: input.summary,
      importance: input.importance,
      createdAt: ts,
      updatedAt: ts,
    };
    this.state.memories[petId] = [mem, ...(this.state.memories[petId] ?? [])];
    this.persist();
    return { ...mem };
  }

  async deleteMemory(petId: string, memoryId: string): Promise<void> {
    this.state.memories[petId] = (this.state.memories[petId] ?? []).filter((m) => m.id !== memoryId);
    this.persist();
  }

  async generateChatter(
    petId: string,
    input: { mode: 'normal' | 'dream'; useAi: boolean; weatherSummary?: string; workSummary?: string },
  ): Promise<{ text: string; source: 'ai' | 'builtin' }> {
    const pool = input.mode === 'dream' ? STANDALONE_DREAMS : STANDALONE_CHATTER;
    const fallback = pool[Math.floor(Math.random() * pool.length)]!;
    if (input.useAi) {
      const pet = this.state.pets.find((p) => p.id === petId);
      const aiText = await this.callOptionalOpenAi(
        [
          { role: 'system', content: pet?.personaPrompt || `你是陪伴主人的「${pet?.name ?? '瓦宝'}」。` },
          {
            role: 'user',
            content:
              input.mode === 'dream'
                ? '你正睡着，说一句不超过 20 字的温柔梦话。'
                : `结合状态随口碎碎念一句（不超过 28 字）：${input.weatherSummary ?? ''} ${input.workSummary ?? ''}`.trim(),
          },
        ],
        80,
      );
      if (aiText) return { text: aiText, source: 'ai' };
    }
    return { text: fallback, source: 'builtin' };
  }

  async queryWeather(): Promise<PetWeatherSnapshot> {
    return fetchStandaloneWeather();
  }

  async listBalances(): Promise<PetBalanceItem[]> {
    return [];
  }

  async refreshBalances(): Promise<PetBalanceItem[]> {
    return [];
  }
}
