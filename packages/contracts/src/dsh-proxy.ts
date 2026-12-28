import type { ModelProviderKind, ModelReasoningMode, ModelVendor } from './domains.js';

export type DshWireProtocol =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai';

export type DshProviderRoute = 'dofwd' | 'dofwd-openai' | 'dofwd-anthropic' | 'dofwd-gemini';

export type DshReasoningEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const DSH_EFFORT_LEVELS: readonly DshReasoningEffort[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

const STANDARD_EFFORTS: readonly DshReasoningEffort[] = ['low', 'medium', 'high'];

// Google adapter encodes UUID models via explicit thinking budgets to distinguish levels.
export const DSH_THINKING_BUDGETS = Object.freeze({
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 24576,
});

const EXTENDED_BUDGETS: Record<string, number> = {
  ...DSH_THINKING_BUDGETS,
  xhigh: 32768,
  max: 32768,
};

export interface ModelReasoningProfile {
  supported: boolean;
  control: 'none' | 'toggle' | 'levels' | 'always-fixed' | 'always-levels';
  efforts: false | Record<string, string | null>;
  defaultEffort?: DshReasoningEffort;
  contextWindow: number;
  maxTokens: number;
  modalities: Array<'text' | 'image'>;
}

export function dshProviderRouteFor(
  providerKind: ModelProviderKind,
  vendor: ModelVendor,
): DshProviderRoute {
  if (providerKind === 'anthropic') return 'dofwd-anthropic';
  if (providerKind === 'gemini') return 'dofwd-gemini';
  if (vendor === 'openai') return 'dofwd-openai';
  return 'dofwd';
}

export function wireProtocolForProvider(
  providerKind: ModelProviderKind,
  _vendor?: ModelVendor,
): DshWireProtocol {
  if (providerKind === 'anthropic') return 'anthropic-messages';
  if (providerKind === 'gemini') return 'google-generative-ai';
  return 'openai-completions';
}

export function isProtocolAllowedForProvider(
  providerKind: ModelProviderKind,
  vendor: ModelVendor,
  protocol: DshWireProtocol,
): boolean {
  if (providerKind === 'anthropic') return protocol === 'anthropic-messages';
  if (providerKind === 'gemini') return protocol === 'google-generative-ai';
  if (vendor === 'openai') {
    return protocol === 'openai-completions' || protocol === 'openai-responses';
  }
  return protocol === 'openai-completions';
}

function autoControlFor(
  vendor: ModelVendor,
  id: string,
): ModelReasoningProfile['control'] {
  switch (vendor) {
    case 'deepseek':
      return /reasoner|(?:^|-)r1/.test(id) ? 'always-fixed' : 'toggle';
    case 'kimi':
      if (/thinking/.test(id)) return 'always-fixed';
      return /^kimi-(?:k2\.[5-9]|k[3-9])/.test(id) ? 'toggle' : 'none';
    case 'minimax':
      if (/^minimax-m[3-9]/.test(id)) return 'levels';
      return /^minimax-m[12]/.test(id) ? 'toggle' : 'none';
    case 'openai':
      if (/^o[134](?:-|$)|^gpt-[5-9].*-astra/.test(id)) return 'always-levels';
      return /^gpt-[5-9](?:\.|-|$)/.test(id) ? 'levels' : 'none';
    case 'qwen':
      if (/^qwq/.test(id)) return 'always-levels';
      return /^(?:qwen[3-9]|qwen-(?:plus|max|turbo|flash))/.test(id) ? 'levels' : 'none';
    case 'anthropic':
      return /^claude-(?:(?:opus|sonnet|haiku)-[4-9]|[4-9]|3[-.]7)/.test(id) ? 'levels' : 'none';
    case 'gemini':
      if (/^gemini-[3-9]/.test(id)) return 'always-levels';
      return /^gemini-2\.5/.test(id) ? 'levels' : 'none';
    case 'synthetic_mock':
      return 'toggle';
    default:
      return 'none';
  }
}

function capacityFor(vendor: ModelVendor, id: string): [number, number] {
  switch (vendor) {
    case 'deepseek':
      if (/flash|v4/.test(id)) return [1_000_000, 384_000];
      return [128_000, /reasoner|r1/.test(id) ? 64_000 : 8192];
    case 'openai':
      if (/^gpt-4\.1/.test(id)) return [1_047_576, 32_768];
      if (/^gpt-3\.5/.test(id)) return [16_385, 4096];
      if (/^gpt-4(?:-0[36]|$)/.test(id)) return [8192, 8192];
      if (/^o1-mini/.test(id)) return [128_000, 65_536];
      if (/^gpt-(?:5\.[4-9]-pro|6.*-healthcare)/.test(id)) return [1_050_000, 128_000];
      if (/^gpt-5\.4-(?:mini|nano)/.test(id)) return [400_000, 128_000];
      if (/^o[134]/.test(id)) return [200_000, 100_000];
      if (/^gpt-[6-9]|^gpt-5\.[4-9]/.test(id)) return [272_000, 128_000];
      if (/^gpt-5/.test(id)) return [400_000, 128_000];
      return [128_000, /^gpt-4o/.test(id) ? 16_384 : 4096];
    case 'qwen':
      if (/^qwen3\.[5-9]/.test(id)) return [1_000_000, /3\.[78]-max/.test(id) ? 131_072 : 65_536];
      return /^qwen3-max/.test(id) ? [262_144, 65_536] : [131_072, 8192];
    case 'kimi': {
      const legacy = /^moonshot-v1-(8|32|128)k/.exec(id);
      if (legacy) return [Number(legacy[1]) * 1024, 4096];
      if (/^kimi-k3/.test(id)) return [1_048_576, 1_048_576];
      if (/^kimi-k2\.[67]/.test(id)) return [262_144, 262_144];
      return [262_144, /^kimi-k2\.5/.test(id) ? 98_304 : 8192];
    }
    case 'minimax':
      if (/^minimax-m[3-9]/.test(id)) return [1_000_000, 524_288];
      return /^minimax-m2\.7/.test(id) ? [204_800, 131_072] : [196_608, 32_768];
    case 'anthropic':
      if (/^claude-(?:opus|sonnet)-(?:4[-.][6-9]|[5-9])/.test(id)) return [1_000_000, 128_000];
      return [
        200_000,
        /3[-.]7|(?:sonnet|haiku)-4|opus-4-5/.test(id) ? 64_000 : /opus-4/.test(id) ? 32_000 : 8192,
      ];
    case 'gemini':
      return [1_048_576, /2\.0/.test(id) ? 8192 : /4-(argon|carbon)/.test(id) ? 32_768 : 65_536];
    case 'synthetic_mock':
      return [128_000, 8192];
    default:
      return [128_000, 8192];
  }
}

function activeEffortLevelsFor(vendor: ModelVendor, id: string): readonly DshReasoningEffort[] {
  if (vendor === 'openai') {
    if (/^gpt-[6-9]|^gpt-5\.[6-9]/.test(id)) return [...STANDARD_EFFORTS, 'xhigh', 'max'];
    if (/^gpt-5\.[2-5]/.test(id)) return [...STANDARD_EFFORTS, 'xhigh'];
    if (/^gpt-5(?:-|$)/.test(id)) return ['minimal', ...STANDARD_EFFORTS];
  }
  if (vendor === 'anthropic' && /^claude-opus-4[-.][78]/.test(id)) {
    return [...STANDARD_EFFORTS, 'xhigh', 'max'];
  }
  if (vendor === 'anthropic' && /^claude-(?:opus|sonnet)-4[-.][6-9]/.test(id)) {
    return [...STANDARD_EFFORTS, 'max'];
  }
  if (vendor === 'gemini' && /^gemini-3(?:-[^-]*flash|\.[0-6]-flash)/.test(id)) {
    return ['minimal', ...STANDARD_EFFORTS];
  }
  if (vendor === 'gemini' && /^gemini-4-(neon|hydrogen)/.test(id)) {
    return [...STANDARD_EFFORTS, 'xhigh'];
  }
  return STANDARD_EFFORTS;
}

export function getModelReasoningProfile(
  vendor: ModelVendor,
  modelId: string,
  reasoningMode: ModelReasoningMode | string = 'auto',
): ModelReasoningProfile {
  const id = String(modelId ?? '').trim().toLowerCase();
  let control: ModelReasoningProfile['control'];
  if (!reasoningMode || reasoningMode === 'auto') {
    control = autoControlFor(vendor, id);
  } else if (reasoningMode === 'always') {
    control = 'always-fixed';
  } else if (reasoningMode === 'toggle' || reasoningMode === 'levels' || reasoningMode === 'none') {
    control = reasoningMode;
  } else {
    control = autoControlFor(vendor, id);
  }

  const fixed = control === 'always-fixed' || control === 'toggle';
  const levels: readonly DshReasoningEffort[] = fixed ? ['high'] : activeEffortLevelsFor(vendor, id);
  const efforts: false | Record<string, string | null> =
    control === 'none'
      ? false
      : {
          ...(control === 'levels' || control === 'toggle' ? { off: null } : {}),
          ...Object.fromEntries(levels.map((level) => [level, level])),
        };
  const [contextWindow, maxTokens] = capacityFor(vendor, id);
  const textOnly =
    (vendor === 'deepseek' && !/^deepseek-flash/.test(id)) ||
    (vendor === 'minimax' && /^minimax-m[12]/.test(id)) ||
    (vendor === 'openai' && /^(?:o[13]-mini|gpt-3\.5|gpt-4$)/.test(id)) ||
    (vendor === 'kimi' && /moonshot-v1(?!.*vision)|k2-thinking|k2-instruct/.test(id)) ||
    (vendor === 'qwen' && (!/vl|omni|qwen3\.[5-9]/.test(id) || /^qwen3\.7-max/.test(id)));

  return {
    supported: Boolean(efforts),
    control,
    efforts,
    ...(efforts ? { defaultEffort: fixed ? 'high' : 'medium' } : {}),
    contextWindow,
    maxTokens,
    modalities: textOnly ? ['text'] : ['text', 'image'],
  };
}

export function normalizeReasoningEffort(value: unknown): DshReasoningEffort {
  const level = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (DSH_EFFORT_LEVELS as readonly string[]).includes(level)
    ? (level as DshReasoningEffort)
    : 'off';
}

function clampEffort(
  profile: ModelReasoningProfile,
  requested: unknown,
): DshReasoningEffort {
  if (!profile.efforts) return 'off';
  const level = normalizeReasoningEffort(requested);
  if (Object.hasOwn(profile.efforts, level)) return level;
  const enabled = Object.keys(profile.efforts).filter((key) => key !== 'off') as DshReasoningEffort[];
  if (level === 'off') return profile.defaultEffort ?? enabled[0] ?? 'off';
  const targetIdx = DSH_EFFORT_LEVELS.indexOf(level);
  for (let i = enabled.length - 1; i >= 0; i -= 1) {
    if (DSH_EFFORT_LEVELS.indexOf(enabled[i]!) <= targetIdx) {
      return enabled[i]!;
    }
  }
  return enabled[0] ?? 'off';
}

function sanitizeChatMessages(
  messages: unknown,
  keepReasoning: boolean,
  convertDeveloperToSystem: boolean,
): unknown {
  if (!Array.isArray(messages)) return messages;
  return messages.map((rawMsg) => {
    if (!rawMsg || typeof rawMsg !== 'object' || Array.isArray(rawMsg)) return rawMsg;
    const msg = { ...(rawMsg as Record<string, unknown>) };
    delete msg.reasoning;
    delete msg.thinking;
    delete msg.thoughtSignature;
    delete msg.reasoning_details;
    if (convertDeveloperToSystem && msg.role === 'developer') {
      msg.role = 'system';
    }
    if (!keepReasoning || msg.role !== 'assistant') {
      delete msg.reasoning_content;
    } else if (msg.reasoning_content === undefined) {
      msg.reasoning_content = '';
    }
    return msg;
  });
}

function translateOpenAiCompletions(
  vendor: ModelVendor,
  payload: Record<string, unknown>,
  profile: ModelReasoningProfile,
): Record<string, unknown> {
  const thinkingObj =
    payload.thinking && typeof payload.thinking === 'object'
      ? (payload.thinking as Record<string, unknown>)
      : null;
  const requested =
    payload.reasoning_effort ?? (thinkingObj?.type === 'enabled' ? 'high' : 'off');
  const effort = clampEffort(profile, requested);
  const enabled = effort !== 'off';

  delete payload.reasoning_effort;
  delete payload.thinking;
  delete payload.enable_thinking;
  delete payload.thinking_budget;
  delete payload.reasoning_split;
  delete payload.store;

  if (vendor !== 'openai' && payload.max_completion_tokens !== undefined) {
    if (payload.max_tokens === undefined) {
      payload.max_tokens = payload.max_completion_tokens;
    }
    delete payload.max_completion_tokens;
  }

  const keepReasoning = enabled && ['deepseek', 'kimi', 'minimax'].includes(vendor);
  payload.messages = sanitizeChatMessages(payload.messages, keepReasoning, vendor !== 'openai');

  if (!profile.supported) {
    return payload;
  }

  if (vendor === 'deepseek' || vendor === 'kimi') {
    payload.thinking = { type: enabled ? 'enabled' : 'disabled' };
    if (vendor === 'kimi' && enabled && payload.temperature !== undefined) {
      payload.temperature = 1;
    }
  } else if (vendor === 'qwen') {
    payload.enable_thinking = enabled;
    if (enabled) {
      payload.thinking_budget = EXTENDED_BUDGETS[effort] ?? DSH_THINKING_BUDGETS.medium;
    }
  } else if (vendor === 'minimax') {
    const modelStr = typeof payload.model === 'string' ? payload.model : '';
    if (/^minimax-m[12]/i.test(modelStr)) {
      payload.reasoning_split = true;
    }
    payload.reasoning_effort = enabled ? effort : 'none';
  } else if (vendor === 'openai') {
    if (enabled) {
      payload.reasoning_effort = effort;
      delete payload.temperature;
      delete payload.top_p;
    }
  }

  return payload;
}

function translateOpenAiResponses(
  payload: Record<string, unknown>,
  profile: ModelReasoningProfile,
): Record<string, unknown> {
  const reasoningObj =
    payload.reasoning && typeof payload.reasoning === 'object'
      ? (payload.reasoning as Record<string, unknown>)
      : null;
  const effort = clampEffort(profile, reasoningObj?.effort);
  if (profile.supported) {
    const modelStr = typeof payload.model === 'string' ? payload.model : '';
    if (effort === 'off' && /^gpt-6\.[12]-sol/i.test(modelStr)) {
      delete payload.reasoning;
      delete payload.temperature;
      delete payload.top_p;
      return payload;
    }
    const wire = effort === 'off' ? (/^gpt-5(?:-|$)/i.test(modelStr) ? 'minimal' : 'none') : effort;
    payload.reasoning = { ...(reasoningObj ?? {}), effort: wire };
    if (wire !== 'none') {
      delete payload.temperature;
      delete payload.top_p;
    }
  } else {
    delete payload.reasoning;
    if (Array.isArray(payload.input)) {
      payload.input = payload.input.filter(
        (item) => !(item && typeof item === 'object' && (item as { type?: string }).type === 'reasoning'),
      );
    }
  }
  return payload;
}

function translateAnthropicMessages(
  payload: Record<string, unknown>,
  profile: ModelReasoningProfile,
): Record<string, unknown> {
  const thinkingObj =
    payload.thinking && typeof payload.thinking === 'object'
      ? (payload.thinking as Record<string, unknown>)
      : null;
  const active =
    profile.supported &&
    (thinkingObj?.type === 'enabled' ||
      thinkingObj?.type === 'adaptive' ||
      profile.control.startsWith('always'));

  const outputConfig =
    payload.output_config && typeof payload.output_config === 'object'
      ? { ...(payload.output_config as Record<string, unknown>) }
      : undefined;
  if (outputConfig) payload.output_config = outputConfig;

  if (active) {
    delete payload.temperature;
    const selected = clampEffort(profile, outputConfig?.effort ?? profile.defaultEffort);
    const effort = selected === 'off' ? (profile.defaultEffort ?? 'medium') : selected;
    const modelStr = typeof payload.model === 'string' ? payload.model : '';
    const manual = /^claude-(?:3[-.]7|(?:opus|sonnet|haiku)-4(?:$|-0?[1-5](?:-|$)))/i.test(modelStr);
    if (manual) {
      const requestedBudget = thinkingObj?.budget_tokens;
      const budget = Math.min(
        profile.maxTokens - 1,
        Math.max(
          1024,
          typeof requestedBudget === 'number' && Number.isSafeInteger(requestedBudget)
            ? requestedBudget
            : (EXTENDED_BUDGETS[effort] ?? DSH_THINKING_BUDGETS.medium),
        ),
      );
      payload.thinking = { type: 'enabled', budget_tokens: budget };
      const currentMax = typeof payload.max_tokens === 'number' ? payload.max_tokens : profile.maxTokens;
      payload.max_tokens = Math.max(Math.min(currentMax, profile.maxTokens), budget + 1);
      if (outputConfig) delete outputConfig.effort;
    } else {
      payload.thinking = { type: 'adaptive' };
      payload.output_config = { ...(outputConfig ?? {}), effort };
    }
  } else {
    delete payload.thinking;
    if (outputConfig) delete outputConfig.effort;
  }

  if (
    payload.output_config &&
    typeof payload.output_config === 'object' &&
    Object.keys(payload.output_config as Record<string, unknown>).length === 0
  ) {
    delete payload.output_config;
  }

  // Only native signed thinking blocks can be replayed to Anthropic.
  if (Array.isArray(payload.messages)) {
    payload.messages = payload.messages.flatMap((rawMsg) => {
      if (!rawMsg || typeof rawMsg !== 'object') return [rawMsg];
      const msg = rawMsg as Record<string, unknown>;
      if (msg.role !== 'assistant' || !Array.isArray(msg.content)) return [rawMsg];
      const content = msg.content.filter((rawPart) => {
        if (!rawPart || typeof rawPart !== 'object') return true;
        const part = rawPart as { type?: string; signature?: unknown };
        if (part.type === 'thinking') return active && Boolean(part.signature);
        if (part.type === 'redacted_thinking') return active;
        return true;
      });
      return content.length > 0 ? [{ ...msg, content }] : [];
    });
  }
  return payload;
}

function translateGeminiGenerate(
  payload: Record<string, unknown>,
  profile: ModelReasoningProfile,
): Record<string, unknown> {
  // Gemini takes the model from the URL path rather than JSON body.
  delete payload.model;
  const genConfig =
    payload.generationConfig && typeof payload.generationConfig === 'object'
      ? { ...(payload.generationConfig as Record<string, unknown>) }
      : {};
  const thinking =
    genConfig.thinkingConfig && typeof genConfig.thinkingConfig === 'object'
      ? { ...(genConfig.thinkingConfig as Record<string, unknown>) }
      : null;

  if (!profile.supported) {
    delete genConfig.thinkingConfig;
  } else if (thinking || profile.control.startsWith('always')) {
    const budgetEntries = Object.entries(DSH_THINKING_BUDGETS);
    const matchedBudget = budgetEntries.find(([, b]) => b === thinking?.thinkingBudget)?.[0];
    let requested: unknown =
      thinking?.thinkingLevel ??
      (thinking?.thinkingBudget === 0 ? 'off' : (matchedBudget ?? profile.defaultEffort));
    if (
      requested === 'minimal' &&
      profile.efforts &&
      profile.efforts.xhigh &&
      !profile.efforts.minimal
    ) {
      requested = 'xhigh';
    }
    const level = clampEffort(profile, requested);
    if (level === 'off') {
      genConfig.thinkingConfig = { thinkingBudget: 0 };
    } else if (thinking?.thinkingLevel !== undefined) {
      genConfig.thinkingConfig = { ...thinking, thinkingLevel: level };
    } else {
      genConfig.thinkingConfig = {
        ...(thinking ?? {}),
        thinkingBudget: EXTENDED_BUDGETS[level] ?? DSH_THINKING_BUDGETS.medium,
      };
    }
  }

  if (Object.keys(genConfig).length > 0) {
    payload.generationConfig = genConfig;
  }
  return payload;
}

/**
 * Translates a DSH proxy request payload for the target vendor & wire protocol.
 * Never mutates the caller's object and always preserves `tools`, `tool_choice`,
 * `parallel_tool_calls`, assistant `tool_calls`, and `tool` messages intact.
 */
export function translateProxyPayload(input: {
  vendor: ModelVendor;
  providerKind: ModelProviderKind;
  model: string;
  protocol: DshWireProtocol;
  payload: Record<string, unknown>;
  reasoningMode?: ModelReasoningMode | string;
}): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...input.payload, model: input.model };
  const profile = getModelReasoningProfile(input.vendor, input.model, input.reasoningMode);

  if (input.protocol === 'openai-completions') {
    return translateOpenAiCompletions(input.vendor, copy, profile);
  }
  if (input.protocol === 'openai-responses') {
    return translateOpenAiResponses(copy, profile);
  }
  if (input.protocol === 'anthropic-messages') {
    return translateAnthropicMessages(copy, profile);
  }
  return translateGeminiGenerate(copy, profile);
}
