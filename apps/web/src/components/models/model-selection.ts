import type {
  ModelConnectionRecord,
  ModelProviderRecord,
  ModelPurpose,
  ModelSelectionRef,
  ModelVendor,
} from '../../api/client';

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

export function detectClientMediaKind(vendor: ModelVendor, modelId: string): 'image' | 'video' | 'audio' | null {
  const lower = modelId.trim().toLowerCase();
  if (!lower) return null;
  if (vendor === 'synthetic_mock') {
    if (lower.startsWith('mock-audio-')) return 'audio';
    if (lower.startsWith('mock-video-')) return 'video';
    if (lower.startsWith('mock-image-')) return 'image';
    return null;
  }
  if (vendor === 'qwen' && QWEN_IMAGE_MODEL_PATTERN.test(lower)) return 'image';
  if (IMAGE_MODEL_PREFIXES.some((prefix) => lower.startsWith(prefix))) return 'image';
  const vPrefixes = VIDEO_MODEL_PREFIXES[vendor];
  if (vPrefixes && vPrefixes.some((prefix) => lower.startsWith(prefix))) return 'video';
  if (vendor === 'qwen' && /(?:^|[-_])(?:t2v|i2v|r2v)(?:[-_]|$)|video-?edit/i.test(lower)) return 'video';
  const aPattern = AUDIO_MODEL_PATTERNS[vendor];
  if (aPattern && aPattern.test(lower)) return 'audio';
  return null;
}

export function isModelEligibleForPurpose(vendor: ModelVendor, modelId: string, purpose: ModelPurpose): boolean {
  const id = modelId.trim().toLowerCase();
  if (!id) return false;
  const media = detectClientMediaKind(vendor, id);
  if (purpose === 'image') return media === 'image';
  if (purpose === 'video') return media === 'video';
  if (purpose === 'audio') return media === 'audio';
  if (media !== null) return false;
  if (vendor === 'custom') return true;
  if (purpose === 'chat') return true;
  if (purpose === 'reasoning') {
    return (
      vendor === 'deepseek' ||
      vendor === 'synthetic_mock' ||
      (vendor === 'kimi' && (/thinking/.test(id) || /^kimi-(?:k2\.[5-9]|k[3-9])/.test(id))) ||
      (vendor === 'minimax' && /^minimax-m[1-9]/.test(id)) ||
      (vendor === 'openai' && /^o[134](?:-|$)|^gpt-[5-9]/.test(id)) ||
      (vendor === 'qwen' && (/^qwq/.test(id) || /^(?:qwen[3-9]|qwen-(?:plus|max|turbo|flash))/.test(id) || /^deepseek-/.test(id) || /^kimi-k[23]/.test(id))) ||
      (vendor === 'anthropic' && /^claude-(?:(?:opus|sonnet|haiku)-[4-9]|[4-9]|3[-.]7)/.test(id)) ||
      (vendor === 'gemini' && /^gemini-[2-9]\.5|^gemini-[3-9]/.test(id))
    );
  }
  return (
    vendor === 'synthetic_mock' ||
    vendor === 'anthropic' ||
    vendor === 'gemini' ||
    (vendor === 'deepseek' && /^deepseek-flash/.test(id)) ||
    (vendor === 'minimax' && !/^minimax-m[12]/.test(id)) ||
    (vendor === 'openai' && !/^(?:o[13]-mini|gpt-3\.5|gpt-4$)/.test(id)) ||
    (vendor === 'kimi' && !/moonshot-v1(?!.*vision)|k2-thinking|k2-instruct/.test(id)) ||
    (vendor === 'qwen' && /vl|omni|qwen[4-9]|qwen3\.[5-9]/.test(id) && !/^qwen3\.7-max/.test(id))
  );
}

export function listClientCandidateModels(
  conn: ModelConnectionRecord,
  existingItems: readonly ModelProviderRecord[],
  curatedModels: Partial<Record<ModelVendor, string[]>>,
  purpose: ModelPurpose,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const childModels = existingItems
    .filter((m) => m.connectionId === conn.id)
    .map((m) => m.defaultModel);
  const authCapsMap = conn.discoveredModelCapsJson ?? {};
  const sources = [childModels, conn.discoveredModelsJson ?? [], curatedModels[conn.vendor] ?? []];
  for (const list of sources) {
    for (const raw of list) {
      const id = raw.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const authCaps = authCapsMap[id];
      const eligible =
        Array.isArray(authCaps) && authCaps.length > 0
          ? authCaps.includes(purpose)
          : isModelEligibleForPurpose(conn.vendor, id, purpose);
      if (eligible) {
        out.push(id);
      }
    }
  }
  return out;
}

export function isNativeWebSearchVendorClient(vendor: ModelVendor): boolean {
  return vendor === 'qwen' || vendor === 'gemini' || vendor === 'openai' || vendor === 'kimi';
}

export function listClientWebSearchModels(
  conn: ModelConnectionRecord,
  existingItems: readonly ModelProviderRecord[],
  curatedModels: Partial<Record<ModelVendor, string[]>>,
): string[] {
  if (!isNativeWebSearchVendorClient(conn.vendor)) return [];
  const authCapsMap = conn.discoveredModelCapsJson ?? {};
  const hasExplicitWebSearchTags = Object.values(authCapsMap).some((caps) =>
    Array.isArray(caps) && caps.includes('web_search'),
  );
  const seen = new Set<string>();
  const out: string[] = [];
  const childChatModels = existingItems
    .filter((m) => m.connectionId === conn.id && m.purposeScope === 'chat')
    .map((m) => m.defaultModel);
  const sources = [childChatModels, conn.discoveredModelsJson ?? [], curatedModels[conn.vendor] ?? []];
  for (const list of sources) {
    for (const raw of list) {
      const id = raw.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const authCaps = authCapsMap[id];
      const lower = id.toLowerCase();
      if (lower.includes('realtime')) continue;
      if (hasExplicitWebSearchTags) {
        if (Array.isArray(authCaps) && authCaps.includes('web_search')) {
          out.push(id);
        }
      } else if (Array.isArray(authCaps) && authCaps.length > 0) {
        if (authCaps.includes('chat')) out.push(id);
      } else if (isModelEligibleForPurpose(conn.vendor, id, 'chat')) {
        out.push(id);
      }
    }
  }
  return out;
}

export type PurposeDraftValue =
  | { kind: 'inherit' }
  | { kind: 'provider'; providerId: string }
  | { kind: 'selection'; connectionId: string; model: string };

export function encodeDraftValue(val: PurposeDraftValue): string {
  if (val.kind === 'provider') return `prov:${val.providerId}`;
  if (val.kind === 'selection') return `sel:${val.connectionId}::${val.model}`;
  return '';
}

export function decodeDraftValue(raw: string): PurposeDraftValue {
  if (raw.startsWith('prov:')) return { kind: 'provider', providerId: raw.slice('prov:'.length) };
  if (raw.startsWith('sel:')) {
    const rest = raw.slice('sel:'.length);
    const sep = rest.indexOf('::');
    if (sep > 0) {
      return { kind: 'selection', connectionId: rest.slice(0, sep), model: rest.slice(sep + 2) };
    }
  }
  return { kind: 'inherit' };
}

export function buildDefaultsSubmitPayload(
  drafts: Record<ModelPurpose, PurposeDraftValue>,
): {
  choices: Record<ModelPurpose, string | null>;
  selections: Partial<Record<ModelPurpose, ModelSelectionRef | null>>;
} {
  const choices: Record<ModelPurpose, string | null> = {
    chat: null,
    reasoning: null,
    vision: null,
    image: null,
    video: null,
    audio: null,
  };
  const selections: Partial<Record<ModelPurpose, ModelSelectionRef | null>> = {};
  (Object.keys(drafts) as ModelPurpose[]).forEach((purpose) => {
    const v = drafts[purpose];
    if (v.kind === 'provider') {
      choices[purpose] = v.providerId;
    } else if (v.kind === 'selection') {
      selections[purpose] = { connectionId: v.connectionId, model: v.model };
    }
  });
  return { choices, selections };
}

export function draftEquals(a: PurposeDraftValue, b: PurposeDraftValue): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'provider' && b.kind === 'provider') return a.providerId === b.providerId;
  if (a.kind === 'selection' && b.kind === 'selection') {
    return a.connectionId === b.connectionId && a.model === b.model;
  }
  return true;
}

export function draftFromChoiceId(id: string | null | undefined): PurposeDraftValue {
  return id ? { kind: 'provider', providerId: id } : { kind: 'inherit' };
}
