import { z } from 'zod';
import { DEFAULT_PET_EVENT_PREFERENCES, petEventPreferencesSchema } from './company-events.js';

export const PET_ANIMATION_BUCKETS = [
  'idle',
  'walk',
  'play',
  'work',
  'thinking',
  'waiting',
  'alert',
  'chat',
  'celebrate',
  'sleep',
  'drag',
  'eat',
] as const;

export const petAnimationBucketSchema = z.enum(PET_ANIMATION_BUCKETS);
export type PetAnimationBucket = z.infer<typeof petAnimationBucketSchema>;

export const PET_RENDERER_KINDS = ['procedural_walle', 'video_pack'] as const;
export const petRendererKindSchema = z.enum(PET_RENDERER_KINDS);
export type PetRendererKind = z.infer<typeof petRendererKindSchema>;

export const PET_HOST_MODES = ['web_overlay', 'desktop_transparent', 'standalone'] as const;
export type PetHostMode = (typeof PET_HOST_MODES)[number];

export const PET_SLEEP_POSES = ['cube_tuck', 'crouch', 'prone'] as const;
export type PetSleepPose = (typeof PET_SLEEP_POSES)[number];

export const PET_BALANCE_TIERS = ['abundant', 'healthy', 'low', 'critical', 'unknown'] as const;
export type PetBalanceTier = (typeof PET_BALANCE_TIERS)[number];

export const PET_BALANCE_VENDORS = ['deepseek', 'openai_compatible', 'custom_json'] as const;
export const petBalanceVendorSchema = z.enum(PET_BALANCE_VENDORS);
export type PetBalanceVendor = z.infer<typeof petBalanceVendorSchema>;

export const petClipEntrySchema = z.object({
  id: z.string().min(1).max(120),
  label: z.string().min(1).max(120),
  weight: z.number().finite().positive().max(100).default(1),
  url: z.string().max(2048).optional(),
  storageKey: z.string().max(1024).optional(),
  mimeType: z.string().max(120).optional(),
  durationMs: z.number().int().positive().max(600_000).optional(),
  loop: z.boolean().optional(),
  poseKey: z.string().max(64).optional(),
});
export type PetClipEntry = z.infer<typeof petClipEntrySchema>;

export const petAnimationsMapSchema = z.object({
  idle: z.array(petClipEntrySchema).default([]),
  walk: z.array(petClipEntrySchema).default([]),
  play: z.array(petClipEntrySchema).default([]),
  work: z.array(petClipEntrySchema).default([]),
  thinking: z.array(petClipEntrySchema).default([]),
  waiting: z.array(petClipEntrySchema).default([]),
  alert: z.array(petClipEntrySchema).default([]),
  chat: z.array(petClipEntrySchema).default([]),
  celebrate: z.array(petClipEntrySchema).default([]),
  sleep: z.array(petClipEntrySchema).default([]),
  drag: z.array(petClipEntrySchema).default([]),
  eat: z.array(petClipEntrySchema).default([]),
});
export type PetAnimationsMap = z.infer<typeof petAnimationsMapSchema>;

export const petPackManifestSchema = z.object({
  version: z.literal(1).default(1),
  defaultScale: z.number().finite().min(0.5).max(2.2).default(1),
  defaultPersona: z.string().max(2000).default(''),
  accentColor: z.string().max(32).default('#eab308'),
  sleepPoses: z.array(z.string().min(1).max(64)).default(['cube_tuck', 'crouch', 'prone']),
  animations: petAnimationsMapSchema.default({
    idle: [],
    walk: [],
    play: [],
    work: [],
    thinking: [],
    waiting: [],
    alert: [],
    chat: [],
    celebrate: [],
    sleep: [],
    drag: [],
    eat: [],
  }),
});
export type PetPackManifest = z.infer<typeof petPackManifestSchema>;

export const petPhysicsPreferencesSchema = z.object({
  gravity: z.number().finite().min(0).max(2400).default(980),
  bounce: z.number().finite().min(0).max(0.95).default(0.58),
  friction: z.number().finite().min(0.7).max(0.995).default(0.96),
  squashIntensity: z.number().finite().min(0).max(1.5).default(1),
  collisionEnabled: z.boolean().default(true),
  slingshotEnabled: z.boolean().default(true),
});
export type PetPhysicsPreferences = z.infer<typeof petPhysicsPreferencesSchema>;

export const petMobilePreferencesSchema = z.object({
  tiltGravityEnabled: z.boolean().default(false),
  shakeThrowEnabled: z.boolean().default(true),
  hapticsEnabled: z.boolean().default(true),
});
export type PetMobilePreferences = z.infer<typeof petMobilePreferencesSchema>;

export const petVoicePreferencesSchema = z.object({
  enabled: z.boolean().default(true),
  ttsEngine: z.enum(['gateway', 'browser']).default('browser'),
  modelId: z.string().max(160).optional(),
  voiceId: z.string().max(160).optional(),
  volume: z.number().finite().min(0).max(1).default(0.85),
  rate: z.number().finite().min(0.5).max(2).default(1),
  speakChatter: z.boolean().default(false),
  speakReply: z.boolean().default(true),
});
export type PetVoicePreferences = z.infer<typeof petVoicePreferencesSchema>;

export const petChatterPreferencesSchema = z.object({
  enabled: z.boolean().default(true),
  intervalMinutes: z.number().int().min(1).max(240).default(12),
  dreamTalkEnabled: z.boolean().default(true),
  dreamIntervalMinutes: z.number().int().min(2).max(240).default(18),
  useAiForChatter: z.boolean().default(false),
});
export type PetChatterPreferences = z.infer<typeof petChatterPreferencesSchema>;

export const petDesktopPreferencesSchema = z.object({
  alwaysOnTop: z.boolean().default(true),
  clickThrough: z.boolean().default(true),
  startWithSystem: z.boolean().default(false),
  displayId: z.string().max(120).optional(),
});
export type PetDesktopPreferences = z.infer<typeof petDesktopPreferencesSchema>;

export const petPreferencesSchema = z.object({
  physics: petPhysicsPreferencesSchema.default({
    gravity: 980,
    bounce: 0.58,
    friction: 0.96,
    squashIntensity: 1,
    collisionEnabled: true,
    slingshotEnabled: true,
  }),
  mobile: petMobilePreferencesSchema.default({
    tiltGravityEnabled: false,
    shakeThrowEnabled: true,
    hapticsEnabled: true,
  }),
  voice: petVoicePreferencesSchema.default({
    enabled: true,
    ttsEngine: 'browser',
    volume: 0.85,
    rate: 1,
    speakChatter: false,
    speakReply: true,
  }),
  chatter: petChatterPreferencesSchema.default({
    enabled: true,
    intervalMinutes: 12,
    dreamTalkEnabled: true,
    dreamIntervalMinutes: 18,
    useAiForChatter: false,
  }),
  desktop: petDesktopPreferencesSchema.default({
    alwaysOnTop: true,
    clickThrough: true,
    startWithSystem: false,
  }),
  soundEffectsEnabled: z.boolean().default(true),
  notificationsEnabled: z.boolean().default(true),
  autoHideInFullscreen: z.boolean().default(true),
  overlayVisible: z.boolean().default(true),
  balanceCheckIntervalMinutes: z.number().int().min(5).max(1440).default(30),
  events: petEventPreferencesSchema.default(DEFAULT_PET_EVENT_PREFERENCES),
});
export type PetPreferences = z.infer<typeof petPreferencesSchema>;

export const DEFAULT_PET_PREFERENCES: PetPreferences = petPreferencesSchema.parse({});

export const createPetPackSchema = z.object({
  slug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, '物种标识只能包含小写字母、数字、连字符和下划线'),
  name: z.string().trim().min(1).max(80),
  description: z.string().max(400).default(''),
  rendererKind: petRendererKindSchema.default('video_pack'),
  manifest: petPackManifestSchema.default({}),
});
export type CreatePetPackInput = z.infer<typeof createPetPackSchema>;

export const updatePetPackSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(400).optional(),
  manifest: petPackManifestSchema.optional(),
});
export type UpdatePetPackInput = z.infer<typeof updatePetPackSchema>;

export const createPetInstanceSchema = z.object({
  packId: z.string().uuid(),
  name: z.string().trim().min(1).max(60),
  personaPrompt: z.string().max(2000).default(''),
  scale: z.number().finite().min(0.5).max(2.2).default(1),
  posX: z.number().finite().min(-100).max(10000).optional(),
  posY: z.number().finite().min(-100).max(10000).optional(),
  displayId: z.string().max(120).optional(),
  sleepPose: z.string().max(64).default('cube_tuck'),
});
export type CreatePetInstanceInput = z.infer<typeof createPetInstanceSchema>;

export const updatePetInstanceSchema = z.object({
  packId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(60).optional(),
  personaPrompt: z.string().max(2000).optional(),
  scale: z.number().finite().min(0.5).max(2.2).optional(),
  posX: z.number().finite().min(-100).max(10000).nullable().optional(),
  posY: z.number().finite().min(-100).max(10000).nullable().optional(),
  displayId: z.string().max(120).nullable().optional(),
  sleepState: z.enum(['awake', 'sleeping']).optional(),
  sleepPose: z.string().max(64).optional(),
  visible: z.boolean().optional(),
});
export type UpdatePetInstanceInput = z.infer<typeof updatePetInstanceSchema>;

export const createPetTodoSchema = z.object({
  petId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export type CreatePetTodoInput = z.infer<typeof createPetTodoSchema>;

export const updatePetTodoSchema = z.object({
  petId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  completed: z.boolean().optional(),
  lastRemindedAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export type UpdatePetTodoInput = z.infer<typeof updatePetTodoSchema>;

export const createPetNoteSchema = z.object({
  todoId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(160).default('无标题笔记'),
  contentMarkdown: z.string().max(200_000).default(''),
  category: z.string().trim().min(1).max(48).default('日常'),
  pinned: z.boolean().default(false),
});
export type CreatePetNoteInput = z.infer<typeof createPetNoteSchema>;

export const updatePetNoteSchema = z.object({
  todoId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(160).optional(),
  contentMarkdown: z.string().max(200_000).optional(),
  category: z.string().trim().min(1).max(48).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
});
export type UpdatePetNoteInput = z.infer<typeof updatePetNoteSchema>;

export const createPetMemorySchema = z.object({
  summary: z.string().trim().min(1).max(500),
  importance: z.number().int().min(1).max(5).default(3),
});
export type CreatePetMemoryInput = z.infer<typeof createPetMemorySchema>;

export const petBalanceThresholdsSchema = z.object({
  lowRatio: z.number().finite().min(0.01).max(0.8).default(0.25),
  criticalRatio: z.number().finite().min(0.005).max(0.5).default(0.1),
  lowAmount: z.number().finite().min(0).max(1_000_000).default(20),
  criticalAmount: z.number().finite().min(0).max(1_000_000).default(5),
});
export type PetBalanceThresholds = z.infer<typeof petBalanceThresholdsSchema>;

export const createPetBalanceProviderSchema = z.object({
  name: z.string().trim().min(1).max(80),
  vendorKind: petBalanceVendorSchema.default('deepseek'),
  endpointUrl: z.string().url().max(1024).optional(),
  apiKey: z.string().min(4).max(512),
  currency: z.string().trim().min(1).max(12).default('CNY'),
  thresholds: petBalanceThresholdsSchema.default({
    lowRatio: 0.25,
    criticalRatio: 0.1,
    lowAmount: 20,
    criticalAmount: 5,
  }),
  enabled: z.boolean().default(true),
});
export type CreatePetBalanceProviderInput = z.infer<typeof createPetBalanceProviderSchema>;

export const updatePetBalanceProviderSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  vendorKind: petBalanceVendorSchema.optional(),
  endpointUrl: z.string().url().max(1024).nullable().optional(),
  apiKey: z.string().min(4).max(512).optional(),
  currency: z.string().trim().min(1).max(12).optional(),
  thresholds: petBalanceThresholdsSchema.optional(),
  enabled: z.boolean().optional(),
});
export type UpdatePetBalanceProviderInput = z.infer<typeof updatePetBalanceProviderSchema>;

export const petChatInputSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  imageBase64: z.string().max(12 * 1024 * 1024).optional(),
  imageMimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']).optional(),
  weather: z
    .object({
      city: z.string().max(120),
      condition: z.string().max(120),
      temperatureC: z.number().finite(),
      feelsLikeC: z.number().finite().nullable().optional(),
      humidityPct: z.number().finite().nullable().optional(),
      windSpeedKmh: z.number().finite().nullable().optional(),
      icon: z.string().max(32),
      source: z.string().max(64),
      fetchedAt: z.string().max(64),
    })
    .nullable()
    .optional(),
  includeSpeechHint: z.boolean().optional(),
});
export type PetChatInput = z.infer<typeof petChatInputSchema>;

export const petChatterInputSchema = z.object({
  mode: z.enum(['normal', 'dream']).default('normal'),
  useAi: z.boolean().default(false),
  weatherSummary: z.string().max(240).optional(),
  workSummary: z.string().max(240).optional(),
});
export type PetChatterInput = z.infer<typeof petChatterInputSchema>;

export interface PetWeatherSnapshot {
  city: string;
  region?: string | null;
  condition: string;
  temperatureC: number;
  feelsLikeC: number | null;
  humidityPct: number | null;
  windSpeedKmh: number | null;
  icon: 'sun' | 'cloud' | 'partly_cloudy' | 'rain' | 'snow' | 'storm' | 'fog' | 'wind';
  source: 'uapipro' | 'open_meteo_ipwho' | 'open_meteo_ipapi';
  fetchedAt: string;
}

export interface PetWorkStateSignal {
  state: 'idle' | 'working' | 'thinking' | 'waiting_approval' | 'waiting_question' | 'emergency_stop' | 'completed';
  headline: string;
  sessionId?: string | null;
  sessionTitle?: string | null;
  pendingCount?: number;
  updatedAt: string;
}

export interface PetBalanceItem {
  id: string;
  source: 'enterprise_budget' | 'external_provider';
  name: string;
  vendorKind: string;
  currency: string;
  remainingAmount: number | null;
  totalLimitAmount: number | null;
  spentAmount: number | null;
  remainingRatio: number | null;
  tier: PetBalanceTier;
  keyHint?: string | null;
  message: string;
  checkedAt: string | null;
  enabled: boolean;
}

export interface PetNotificationPayload {
  title: string;
  body: string;
  kind: 'completed' | 'approval' | 'question' | 'todo' | 'balance';
  sessionId?: string | null;
  threadId?: string | null;
}

export interface PetPackRecord {
  id: string;
  enterpriseId: string | null;
  ownerUserId: string | null;
  slug: string;
  name: string;
  description: string;
  rendererKind: PetRendererKind;
  manifest: PetPackManifest;
  isBuiltin: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PetInstanceRecord {
  id: string;
  enterpriseId: string | null;
  userId: string;
  packId: string;
  name: string;
  personaPrompt: string;
  scale: number;
  posX: number | null;
  posY: number | null;
  displayId: string | null;
  sleepState: 'awake' | 'sleeping';
  sleepPose: string;
  visible: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PetTodoRecord {
  id: string;
  enterpriseId: string | null;
  userId: string;
  petId: string | null;
  title: string;
  dueAt: string | null;
  completedAt: string | null;
  lastRemindedAt: string | null;
  noteCount: number;
  linkedNoteId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PetNoteRecord {
  id: string;
  enterpriseId: string | null;
  userId: string;
  todoId: string | null;
  title: string;
  contentMarkdown: string;
  category: string;
  pinned: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PetChatMessageRecord {
  id: string;
  petId: string;
  role: 'user' | 'assistant';
  content: string;
  imageUrl: string | null;
  weather: PetWeatherSnapshot | null;
  createdAt: string;
}

export interface PetMemoryRecord {
  id: string;
  petId: string;
  summary: string;
  importance: number;
  createdAt: string;
  updatedAt: string;
}

export interface PetBootstrapResponse {
  pets: PetInstanceRecord[];
  packs: PetPackRecord[];
  preferences: PetPreferences;
  todos: PetTodoRecord[];
  notes: PetNoteRecord[];
  balances: PetBalanceItem[];
}
