import type {
  LegacyModelDefaultMode,
  ModelDefaultMode,
  ModelPricingCurrency,
  ModelProviderKind,
  ModelProviderScope,
  ModelPurpose,
  ModelPurposeScope,
  ModelReasoningMode,
  ModelRegion,
  ModelVendor,
} from './domains.js';
import { MODEL_PURPOSES } from './domains.js';

export function normalizeModelDefaultMode(mode?: string | null): ModelDefaultMode {
  if (mode === 'personal' || mode === 'enterprise') return 'enterprise';
  if (mode === 'custom') return 'custom';
  return 'platform';
}

export interface VendorPreset {
  id: ModelVendor;
  name: string;
  providerKind: ModelProviderKind;
  regions: readonly ModelRegion[];
  baseUrls: Partial<Record<ModelRegion, string>>;
  sampleModels: Record<ModelPurposeScope, string>;
  supportsImageScope: boolean;
  supportsVideoScope: boolean;
  supportsAudioScope: boolean;
  requiresBaseUrl: boolean;
  requiresApiKey: boolean;
}

export const VENDOR_PRESETS: readonly VendorPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    providerKind: 'openai_compatible',
    regions: ['default'],
    baseUrls: { default: 'https://api.deepseek.com/v1' },
    sampleModels: { chat: 'deepseek-flash', image: '', video: '', audio: '' },
    supportsImageScope: false,
    supportsVideoScope: false,
    supportsAudioScope: false,
    requiresBaseUrl: false,
    requiresApiKey: true,
  },
  {
    id: 'qwen',
    name: 'Qwen 通义千问',
    providerKind: 'openai_compatible',
    regions: ['cn', 'intl'],
    baseUrls: {
      cn: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      intl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    },
    sampleModels: { chat: 'qwen-plus', image: 'qwen-image-3.0-pro', video: 'wan2.6-t2v', audio: 'cosyvoice-v2' },
    supportsImageScope: true,
    supportsVideoScope: true,
    supportsAudioScope: true,
    requiresBaseUrl: false,
    requiresApiKey: true,
  },
  {
    id: 'openai',
    name: 'OpenAI',
    providerKind: 'openai_compatible',
    regions: ['default'],
    baseUrls: { default: 'https://api.openai.com/v1' },
    sampleModels: { chat: 'gpt-4o', image: 'gpt-image-2.6-flare', video: 'sora', audio: 'gpt-4o-mini-tts' },
    supportsImageScope: true,
    supportsVideoScope: true,
    supportsAudioScope: true,
    requiresBaseUrl: false,
    requiresApiKey: true,
  },
  {
    id: 'kimi',
    name: 'Kimi 月之暗面',
    providerKind: 'openai_compatible',
    regions: ['cn', 'intl'],
    baseUrls: {
      cn: 'https://api.moonshot.cn/v1',
      intl: 'https://api.moonshot.ai/v1',
    },
    sampleModels: { chat: 'kimi-k2.5', image: '', video: '', audio: '' },
    supportsImageScope: false,
    supportsVideoScope: false,
    supportsAudioScope: false,
    requiresBaseUrl: false,
    requiresApiKey: true,
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    providerKind: 'openai_compatible',
    regions: ['cn', 'intl'],
    baseUrls: {
      cn: 'https://api.minimaxi.com/v1',
      intl: 'https://api.minimax.io/v1',
    },
    sampleModels: { chat: 'MiniMax-M2.5', image: '', video: 'MiniMax-Hailuo-2.3', audio: 'speech-02-hd' },
    supportsImageScope: false,
    supportsVideoScope: true,
    supportsAudioScope: true,
    requiresBaseUrl: false,
    requiresApiKey: true,
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    providerKind: 'anthropic',
    regions: ['default'],
    baseUrls: { default: 'https://api.anthropic.com' },
    sampleModels: { chat: 'claude-sonnet-4-5', image: '', video: '', audio: '' },
    supportsImageScope: false,
    supportsVideoScope: false,
    supportsAudioScope: false,
    requiresBaseUrl: false,
    requiresApiKey: true,
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    providerKind: 'gemini',
    regions: ['default'],
    baseUrls: { default: 'https://generativelanguage.googleapis.com' },
    sampleModels: { chat: 'gemini-2.5-flash', image: 'imagen-3.0-generate-002', video: 'veo-2.0-generate-001', audio: '' },
    supportsImageScope: true,
    supportsVideoScope: true,
    supportsAudioScope: false,
    requiresBaseUrl: false,
    requiresApiKey: true,
  },
  {
    id: 'custom',
    name: '自定义兼容端点',
    providerKind: 'openai_compatible',
    regions: ['default'],
    baseUrls: {},
    sampleModels: { chat: 'custom-model', image: '', video: '', audio: 'custom-audio' },
    supportsImageScope: false,
    supportsVideoScope: false,
    supportsAudioScope: true,
    requiresBaseUrl: true,
    requiresApiKey: false,
  },
  {
    id: 'synthetic_mock',
    name: '合成模拟 (零费用)',
    providerKind: 'synthetic_mock',
    regions: ['default'],
    baseUrls: { default: '' },
    sampleModels: { chat: 'mock-robot-v1', image: 'mock-image-v1', video: 'mock-video-v1', audio: 'mock-audio-v1' },
    supportsImageScope: true,
    supportsVideoScope: true,
    supportsAudioScope: true,
    requiresBaseUrl: false,
    requiresApiKey: false,
  },
];

export const VENDOR_PRESET_MAP: Record<ModelVendor, VendorPreset> = Object.fromEntries(
  VENDOR_PRESETS.map((p) => [p.id, p]),
) as Record<ModelVendor, VendorPreset>;

export function getVendorPreset(vendor: ModelVendor): VendorPreset {
  return VENDOR_PRESET_MAP[vendor] ?? VENDOR_PRESET_MAP.custom;
}

export function normalizeRegionForVendor(vendor: ModelVendor, region?: ModelRegion): ModelRegion {
  const preset = getVendorPreset(vendor);
  if (region && preset.regions.includes(region)) return region;
  return preset.regions[0] ?? 'default';
}

export function resolveVendorBaseUrl(
  vendor: ModelVendor,
  region?: ModelRegion,
  customBaseUrl?: string,
): string {
  if (vendor === 'synthetic_mock') return '';
  const trimmed = customBaseUrl?.trim() ?? '';
  if (trimmed) return trimmed;
  const preset = getVendorPreset(vendor);
  const normalizedRegion = normalizeRegionForVendor(vendor, region);
  return preset.baseUrls[normalizedRegion] ?? preset.baseUrls.default ?? '';
}

export interface ModelPricing {
  currency: ModelPricingCurrency;
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion?: number | null;
  cacheWritePerMillion?: number | null;
  perImage?: number | null;
  perSecond?: number | null;
  perThousandChars?: number | null;
  source?: 'custom' | 'official';
}

export interface ModelCapabilities {
  chat: boolean;
  reasoning: boolean;
  vision: boolean;
  image: boolean;
  video: boolean;
  audio: boolean;
  imageOnly: boolean;
  audioOnly: boolean;
  mediaOnly: boolean;
}

const IMAGE_MODEL_PREFIXES = ['gpt-image-', 'dall-e-', 'chatgpt-image-', 'imagen-', 'mock-image-'] as const;

const QWEN_IMAGE_MODEL_PATTERN =
  /^qwen-image|^qwen-mt-image|^wanx?(?:\d+(?:\.\d+)?)?-(?:t2i|i2i|image|v1|sketch|style|background|poster)|^wanx.*imageedit|^flux-|^stable-diffusion|^z-image|reference2image|^virtualmodel|^shoemodel|^image-(?:erase|instance)/;

const VIDEO_MODEL_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  minimax: ['minimax-hailuo-', 'minimax-h3', 't2v-', 'i2v-', 's2v-'],
  openai: ['sora'],
  gemini: ['veo-', 'gemini-omni-', 'genie-'],
  qwen: ['wan2.', 'wan3.', 'wanx2.', 'wan-', 'happywan', 'happyhorse', 'kling', 'pixverse', 'vidu/'],
  synthetic_mock: ['mock-video-'],
};

const AUDIO_MODEL_PATTERNS: Readonly<Record<string, RegExp>> = {
  qwen: /^(?:cosyvoice|paraformer|sensevoice|sambert|qwen-audio-|qwen\d*-?(?:tts|asr)|fun-asr|gummy|minimax\/speech-)|(?:^|[-_])(?:tts|asr)(?:[-_]|$)/,
  openai: /^(?:gpt-4o-(?:mini-)?tts|gpt-4o-(?:mini-)?transcribe|tts-1|whisper-)/,
  minimax: /^speech-/,
  custom: /^(?:tts-|whisper-|cosyvoice|paraformer|speech-|audio-)/,
  synthetic_mock: /^mock-audio-/,
};

export const MINIMAX_VIDEO_MODELS = ['MiniMax-Hailuo-2.3', 'MiniMax-Hailuo-02'] as const;

export function isImageOnlyModelId(vendor: ModelVendor | string, model: string): boolean {
  const lower = model.trim().toLowerCase();
  if (!lower) return false;
  if (vendor === 'synthetic_mock') return lower.startsWith('mock-image-');
  if (vendor === 'qwen' && QWEN_IMAGE_MODEL_PATTERN.test(lower)) return true;
  return IMAGE_MODEL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function isVideoOnlyModelId(vendor: ModelVendor | string, model: string): boolean {
  const lower = model.trim().toLowerCase();
  if (!lower) return false;
  // Check image-only patterns first so Qwen image models (e.g. wan2.6-t2i / wan2.7-image / vidu/*_reference2image) are not misclassified as video.
  if (isImageOnlyModelId(vendor, lower)) return false;
  const prefixes = VIDEO_MODEL_PREFIXES[vendor];
  if (prefixes && prefixes.some((prefix) => lower.startsWith(prefix))) return true;
  if (vendor === 'qwen' && /(?:^|[-_])(?:t2v|i2v|r2v)(?:[-_]|$)|video-?edit/i.test(lower)) return true;
  return false;
}

export function isAudioOnlyModelId(vendor: ModelVendor | string, model: string): boolean {
  const lower = model.trim().toLowerCase();
  if (!lower) return false;
  if (isImageOnlyModelId(vendor, lower) || isVideoOnlyModelId(vendor, lower)) return false;
  const pattern = AUDIO_MODEL_PATTERNS[vendor];
  if (!pattern) return false;
  return pattern.test(lower);
}

export function detectMediaKind(vendor: ModelVendor | string, model: string): 'image' | 'video' | 'audio' | null {
  if (isImageOnlyModelId(vendor, model)) return 'image';
  if (isVideoOnlyModelId(vendor, model)) return 'video';
  if (isAudioOnlyModelId(vendor, model)) return 'audio';
  return null;
}

export function videoReferencePriceLabel(region: ModelRegion | string): string {
  return region === 'intl' ? '$0.28 / 6s · 768P' : '¥2.00 / 6s · 768P';
}

function autoSupportsReasoning(vendor: ModelVendor, modelId: string): boolean {
  switch (vendor) {
    case 'deepseek':
      return true;
    case 'kimi':
      return /thinking/.test(modelId) || /^kimi-(?:k2\.[5-9]|k[3-9])/.test(modelId);
    case 'minimax':
      return /^minimax-m[1-9]/.test(modelId);
    case 'openai':
      return /^o[134](?:-|$)|^gpt-[5-9]/.test(modelId);
    case 'qwen':
      return (
        /^qwq/.test(modelId) ||
        /^(?:qwen[3-9]|qwen-(?:plus|max|turbo|flash))/.test(modelId) ||
        /^deepseek-/.test(modelId) ||
        /^kimi-k[23]/.test(modelId)
      );
    case 'anthropic':
      return /^claude-(?:(?:opus|sonnet|haiku)-[4-9]|[4-9]|3[-.]7)/.test(modelId);
    case 'gemini':
      return /^gemini-[2-9]\.5|^gemini-[3-9]/.test(modelId);
    case 'synthetic_mock':
      return true;
    default:
      return false;
  }
}

export function supportsVision(vendor: ModelVendor, modelId: string): boolean {
  const id = String(modelId ?? '').trim().toLowerCase();
  if (vendor === 'synthetic_mock') return true;
  if (vendor === 'deepseek') return /^deepseek-flash/.test(id);
  if (vendor === 'minimax') return !/^minimax-m[12]/.test(id);
  if (vendor === 'openai') return !/^(?:o[13]-mini|gpt-3\.5|gpt-4$)/.test(id);
  if (vendor === 'kimi') return !/moonshot-v1(?!.*vision)|k2-thinking|k2-instruct/.test(id);
  if (vendor === 'qwen') return /vl|omni|qwen[4-9]|qwen3\.[5-9]/.test(id) && !/^qwen3\.7-max/.test(id);
  if (vendor === 'anthropic') return true;
  if (vendor === 'gemini') return true;
  return /vision|vl|4o|gemini|claude|omni/i.test(id);
}

/**
 * Computes which workflow purposes a registered provider entry may serve.
 * Pure image, video, and audio entries are strictly excluded from chat/reasoning/vision dispatch.
 */
export function deriveModelCapabilities(input: {
  vendor: ModelVendor;
  model: string;
  purposeScope?: ModelPurposeScope;
  reasoningMode?: ModelReasoningMode;
}): ModelCapabilities {
  const id = input.model.trim().toLowerCase();
  const isAudio = input.purposeScope === 'audio' || isAudioOnlyModelId(input.vendor, id);
  if (isAudio) {
    return {
      chat: false,
      reasoning: false,
      vision: false,
      image: false,
      video: false,
      audio: true,
      imageOnly: false,
      audioOnly: true,
      mediaOnly: true,
    };
  }
  const isVideo = input.purposeScope === 'video' || isVideoOnlyModelId(input.vendor, id);
  if (isVideo) {
    return {
      chat: false,
      reasoning: false,
      vision: false,
      image: false,
      video: true,
      audio: false,
      imageOnly: false,
      audioOnly: false,
      mediaOnly: true,
    };
  }
  const isImageOnly = input.purposeScope === 'image' || isImageOnlyModelId(input.vendor, id);
  if (isImageOnly) {
    return {
      chat: false,
      reasoning: false,
      vision: false,
      image: true,
      video: false,
      audio: false,
      imageOnly: true,
      audioOnly: false,
      mediaOnly: true,
    };
  }

  const mode = input.reasoningMode ?? 'auto';
  const reasoning =
    mode === 'none'
      ? false
      : mode === 'auto'
        ? autoSupportsReasoning(input.vendor, id)
        : true;

  return {
    chat: true,
    reasoning,
    vision: supportsVision(input.vendor, id),
    image: false,
    video: false,
    audio: false,
    imageOnly: false,
    audioOnly: false,
    mediaOnly: false,
  };
}

export const CURATED_VENDOR_MODELS: Readonly<Record<ModelVendor, readonly string[]>> = {
  deepseek: ['deepseek-chat', 'deepseek-reasoner', 'deepseek-flash'],
  qwen: [
    'qwen-plus',
    'qwen-max',
    'qwen-turbo',
    'qwen3-max',
    'qwen-vl-max',
    'qwen-vl-plus',
    'qwen-image-3.0-pro',
    'qwen-image-2.0-pro',
    'wan2.6-t2v',
    'wan2.6-i2v',
    'cosyvoice-v2',
    'paraformer-v2',
  ],
  openai: [
    'gpt-4o',
    'gpt-4o-mini',
    'gpt-4.1',
    'o3-mini',
    'gpt-image-1',
    'sora',
    'gpt-4o-mini-tts',
    'whisper-1',
  ],
  gemini: [
    'gemini-2.5-pro',
    'gemini-2.5-flash',
    'imagen-3.0-generate-002',
    'veo-2.0-generate-001',
  ],
  kimi: ['kimi-k2.5', 'kimi-k2-thinking', 'moonshot-v1-8k', 'moonshot-v1-32k'],
  minimax: ['MiniMax-M2.5', 'MiniMax-Hailuo-2.3', 'speech-02-hd'],
  anthropic: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-3-7-sonnet-latest'],
  custom: [],
  synthetic_mock: [
    'mock-robot-v1',
    'mock-reasoner-v1',
    'mock-vision-v1',
    'mock-image-v1',
    'mock-video-v1',
    'mock-audio-v1',
  ],
};

/**
 * Merges discovered, curated, and already-materialized models for a vendor connection,
 * deduplicates case-sensitively (preserving order: existing -> discovered -> curated),
 * and filters to models eligible for the requested capability purpose.
 */
export function listConnectionCandidateModels(
  vendor: ModelVendor,
  discoveredModels: readonly string[],
  existingModels: readonly string[],
  purpose: ModelPurpose,
  discoveredModelCaps?: Readonly<Record<string, readonly string[]>>,
): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const list of [existingModels, discoveredModels, CURATED_VENDOR_MODELS[vendor] ?? []]) {
    for (const raw of list) {
      const id = raw.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      merged.push(id);
    }
  }
  return merged.filter((model) => {
    const authCaps = discoveredModelCaps?.[model];
    if (Array.isArray(authCaps) && authCaps.length > 0) {
      return authCaps.includes(purpose);
    }
    const caps = deriveModelCapabilities({ vendor, model, reasoningMode: 'auto' });
    if (purpose === 'image') return caps.image;
    if (purpose === 'video') return caps.video;
    if (purpose === 'audio') return caps.audio;
    if (caps.mediaOnly) return false;
    // Custom OpenAI-compatible endpoints expose arbitrary model IDs whose naming
    // conventions may not match vendor regexes, so allow any non-media model.
    if (vendor === 'custom') return true;
    return caps[purpose];
  });
}

export interface ModelDefaultCandidate {
  id: string;
  scope: ModelProviderScope;
  enabled: boolean;
  isDefault: boolean;
  isReasoningDefault?: boolean;
  isVisionDefault?: boolean;
  isImageDefault: boolean;
  isVideoDefault?: boolean;
  isAudioDefault?: boolean;
  capabilities: ModelCapabilities;
}

export type ModelPurposeChoices = Record<ModelPurpose, string | null>;

export interface SavedModelDefaults {
  mode: LegacyModelDefaultMode;
  version: number;
  choices: Omit<ModelPurposeChoices, 'audio'> & { audio?: string | null };
}

export interface ComputedModelDefaults {
  mode: ModelDefaultMode;
  version: number;
  choices: ModelPurposeChoices;
  inherited: ModelPurposeChoices;
  enterprise: ModelPurposeChoices;
  personal: ModelPurposeChoices;
  effective: ModelPurposeChoices;
  candidates: Record<ModelPurpose, string[]>;
  invalidPurposes: ModelPurpose[];
}

function perPurpose<T>(select: (purpose: ModelPurpose) => T): Record<ModelPurpose, T> {
  return {
    chat: select('chat'),
    reasoning: select('reasoning'),
    vision: select('vision'),
    image: select('image'),
    video: select('video'),
    audio: select('audio'),
  };
}

function isPurposeDefault(item: ModelDefaultCandidate, purpose: ModelPurpose): boolean {
  if (purpose === 'image') return item.isImageDefault;
  if (purpose === 'video') return Boolean(item.isVideoDefault);
  if (purpose === 'audio') return Boolean(item.isAudioDefault);
  if (purpose === 'reasoning') return Boolean(item.isReasoningDefault);
  if (purpose === 'vision') return Boolean(item.isVisionDefault);
  return item.isDefault;
}

/**
 * Pure routing resolver shared by API reads/writes, gateway inference, and unit tests.
 * An explicit choice that is disabled or lacks capability is reported in `invalidPurposes`
 * rather than silently falling back to a different billing source.
 */
export function computeModelDefaults(
  items: readonly ModelDefaultCandidate[],
  saved?: SavedModelDefaults,
): ComputedModelDefaults {
  const enabledItems = items.filter((item) => item.enabled);
  const eligible = perPurpose((purpose) => enabledItems.filter((item) => item.capabilities[purpose]));
  const inherited = perPurpose((purpose) => {
    const dedicated = eligible[purpose].find((item) => item.scope === 'platform' && isPurposeDefault(item, purpose));
    if (dedicated) return dedicated.id;
    // For reasoning & vision, fall back to the platform's general chat default when no dedicated flag is set.
    if (purpose === 'reasoning' || purpose === 'vision') {
      return eligible[purpose].find((item) => item.scope === 'platform' && item.isDefault)?.id ?? null;
    }
    return null;
  });
  const enterprise = perPurpose((purpose) => {
    const flagged = eligible[purpose].find((item) => item.scope === 'enterprise' && isPurposeDefault(item, purpose));
    if (flagged) return flagged.id;
    return eligible[purpose].find((item) => item.scope === 'enterprise')?.id ?? null;
  });
  const personal = perPurpose(
    (purpose) => eligible[purpose].find((item) => item.scope === 'personal')?.id ?? null,
  );

  const normalizedMode = normalizeModelDefaultMode(saved?.mode);
  const normalizedChoices: ModelPurposeChoices = saved
    ? {
        chat: saved.choices.chat,
        reasoning: saved.choices.reasoning,
        vision: saved.choices.vision,
        image: saved.choices.image,
        video: saved.choices.video ?? null,
        audio: saved.choices.audio ?? null,
      }
    : { chat: null, reasoning: null, vision: null, image: null, video: null, audio: null };

  const invalidPurposes: ModelPurpose[] = [];
  const effective = perPurpose((purpose) => {
    if (!saved) {
      return enterprise[purpose] ?? inherited[purpose];
    }
    const explicitId = normalizedChoices[purpose];
    if (explicitId !== null) {
      const matched = eligible[purpose].find((item) => item.id === explicitId);
      if (!matched) {
        invalidPurposes.push(purpose);
        return null;
      }
      return matched.id;
    }
    return inherited[purpose];
  });

  const sortedInvalid = MODEL_PURPOSES.filter((p) => invalidPurposes.includes(p));

  return {
    mode: normalizedMode,
    version: saved?.version ?? 0,
    choices: normalizedChoices,
    inherited,
    enterprise,
    personal,
    effective,
    candidates: perPurpose((purpose) => eligible[purpose].map((item) => item.id)),
    invalidPurposes: sortedInvalid,
  };
}
