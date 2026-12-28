import { RefreshCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  apiRequest,
  type ModelProviderRecord,
  type ModelPurposeScope,
  type ModelReasoningMode,
  type ModelRegion,
  type ModelVendor,
  type VendorPresetRecord,
} from '../../api/client';
import { ModelSelect, type ModelSelectOption } from './ModelSelect';
import { ProviderLogo, regionLabel } from './ProviderLogo';

const REASONING_OPTIONS: Array<{ value: ModelReasoningMode; label: string }> = [
  { value: 'auto', label: '自动识别（推荐）' },
  { value: 'none', label: '不支持推理' },
  { value: 'toggle', label: '开关控制（开/关）' },
  { value: 'levels', label: '多档位推理（低/中/高）' },
  { value: 'always', label: '始终开启推理' },
];

const IMAGE_MODEL_PREFIXES = ['gpt-image-', 'dall-e-', 'chatgpt-image-', 'imagen-', 'mock-image-'] as const;
const QWEN_IMAGE_MODEL_PATTERN =
  /^qwen-image|^wanx?(?:\d+(?:\.\d+)?)?-(?:t2i|i2i|image|v1|sketch|style|background|poster)|^wanx.*imageedit|^flux-|^stable-diffusion|^z-image/;
const VIDEO_MODEL_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  minimax: ['minimax-hailuo-', 'minimax-h3', 't2v-', 'i2v-', 's2v-'],
  openai: ['sora'],
  gemini: ['veo-', 'gemini-omni-', 'genie-'],
  qwen: ['wan2.', 'wan3.', 'wanx2.', 'wan-', 'happywan'],
  synthetic_mock: ['mock-video-'],
};
const AUDIO_MODEL_PATTERNS: Readonly<Record<string, RegExp>> = {
  qwen: /^(?:cosyvoice|paraformer|sensevoice|sambert|qwen\d*-?(?:tts|asr)|fun-asr|gummy)/,
  openai: /^(?:gpt-4o-(?:mini-)?tts|gpt-4o-(?:mini-)?transcribe|tts-1|whisper-)/,
  minimax: /^speech-/,
  custom: /^(?:tts-|whisper-|cosyvoice|paraformer|speech-|audio-)/,
  synthetic_mock: /^mock-audio-/,
};
const MINIMAX_VIDEO_MODELS = ['MiniMax-Hailuo-2.3', 'MiniMax-Hailuo-02'] as const;
const MINIMAX_AUDIO_MODELS = ['speech-02-hd'] as const;
const QWEN_IMAGE_MODELS = ['qwen-image-3.0-pro', 'wan2.6-t2i'] as const;
const QWEN_VIDEO_MODELS = ['wan2.6-t2v', 'happywan'] as const;
const QWEN_AUDIO_MODELS = ['cosyvoice-v2', 'paraformer-v2'] as const;
const OPENAI_AUDIO_MODELS = ['gpt-4o-mini-tts', 'whisper-1'] as const;

function detectMediaKind(vendor: ModelVendor, modelId: string): 'image' | 'video' | 'audio' | null {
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
  const aPattern = AUDIO_MODEL_PATTERNS[vendor];
  if (aPattern && aPattern.test(lower)) return 'audio';
  return null;
}

function detectCapabilities(vendor: ModelVendor, modelId: string, reasoningMode: ModelReasoningMode) {
  const id = modelId.trim().toLowerCase();
  const kind = detectMediaKind(vendor, id);
  if (kind === 'audio') return { chat: false, reasoning: false, vision: false, image: false, video: false, audio: true };
  if (kind === 'video') return { chat: false, reasoning: false, vision: false, image: false, video: true, audio: false };
  if (kind === 'image') return { chat: false, reasoning: false, vision: false, image: true, video: false, audio: false };
  const autoReasoning =
    vendor === 'deepseek' ||
    vendor === 'synthetic_mock' ||
    (vendor === 'kimi' && (/thinking/.test(id) || /^kimi-(?:k2\.[5-9]|k[3-9])/.test(id))) ||
    (vendor === 'minimax' && /^minimax-m[1-9]/.test(id)) ||
    (vendor === 'openai' && /^o[134](?:-|$)|^gpt-[5-9]/.test(id)) ||
    (vendor === 'qwen' && (/^qwq/.test(id) || /^(?:qwen[3-9]|qwen-(?:plus|max|turbo|flash))/.test(id))) ||
    (vendor === 'anthropic' && /^claude-(?:(?:opus|sonnet|haiku)-[4-9]|[4-9]|3[-.]7)/.test(id)) ||
    (vendor === 'gemini' && /^gemini-[2-9]\.5|^gemini-[3-9]/.test(id));
  const reasoning = reasoningMode === 'none' ? false : reasoningMode === 'auto' ? autoReasoning : true;
  const vision =
    vendor === 'synthetic_mock' ||
    vendor === 'anthropic' ||
    vendor === 'gemini' ||
    (vendor === 'deepseek' && /^deepseek-flash/.test(id)) ||
    (vendor === 'minimax' && !/^minimax-m[12]/.test(id)) ||
    (vendor === 'openai' && !/^(?:o[13]-mini|gpt-3\.5|gpt-4$)/.test(id)) ||
    (vendor === 'kimi' && !/moonshot-v1(?!.*vision)|k2-thinking|k2-instruct/.test(id)) ||
    (vendor === 'qwen' && /vl|omni|qwen3\.[5-9]/.test(id) && !/^qwen3\.7-max/.test(id)) ||
    (vendor === 'custom' && /vision|vl|4o|gemini|claude|omni/i.test(id));
  return { chat: true, reasoning, vision, image: false, video: false, audio: false };
}

function buildCatalogSelectOptions(vendor: ModelVendor, models: string[]): ModelSelectOption[] {
  const chat: string[] = [];
  const images: string[] = [];
  const videos: string[] = [];
  const audios: string[] = [];
  for (const id of models) {
    const k = detectMediaKind(vendor, id);
    if (k === 'audio') audios.push(id);
    else if (k === 'image') images.push(id);
    else if (k === 'video') videos.push(id);
    else chat.push(id);
  }
  const hasMedia = images.length > 0 || videos.length > 0 || audios.length > 0;
  return [
    ...chat.map((id) => ({ value: id, label: id, group: hasMedia ? '对话模型' : undefined })),
    ...images.map((id) => ({ value: id, label: id, group: '图片生成' })),
    ...videos.map((id) => ({ value: id, label: id, group: '视频生成' })),
    ...audios.map((id) => ({ value: id, label: id, group: '音频/语音' })),
  ];
}

export function ModelForm({
  scope,
  enterpriseId,
  vendors,
  editing,
  initialVendor,
  onCancel,
  onSaved,
}: {
  scope: 'enterprise' | 'personal' | 'admin';
  enterpriseId?: string;
  vendors: VendorPresetRecord[];
  editing: ModelProviderRecord | null;
  initialVendor?: ModelVendor;
  onCancel: () => void;
  onSaved: (message: string) => Promise<void>;
}) {
  const apiBase =
    scope === 'admin'
      ? '/api/admin/models'
      : scope === 'enterprise'
        ? `/api/enterprises/${enterpriseId}/models`
        : '/api/personal/models';
  const catalogPath = scope === 'enterprise' ? `${apiBase}/providers/catalog` : `${apiBase}/catalog`;
  const probePath = scope === 'enterprise' ? `${apiBase}/providers/probe` : `${apiBase}/probe`;
  const defaultVendor: ModelVendor = editing?.vendor ?? initialVendor ?? 'deepseek';
  const defaultPreset = vendors.find((v) => v.id === defaultVendor) ?? vendors[0];

  const [vendor, setVendor] = useState<ModelVendor>(defaultVendor);
  const [region, setRegion] = useState<ModelRegion>(editing?.region ?? defaultPreset?.regions[0] ?? 'default');
  const [name, setName] = useState(editing?.name ?? '');
  const [nameTouched, setNameTouched] = useState(Boolean(editing));
  const [baseUrl, setBaseUrl] = useState(editing?.baseUrl ?? '');
  const [modelId, setModelId] = useState(editing?.defaultModel ?? defaultPreset?.sampleModels.chat ?? '');
  const [reasoningMode, setReasoningMode] = useState<ModelReasoningMode>(editing?.reasoningMode ?? 'auto');
  const [apiKey, setApiKey] = useState('');
  const [isDefault, setIsDefault] = useState(editing?.isDefault ?? false);
  const [isImageDefault, setIsImageDefault] = useState(editing?.isImageDefault ?? false);
  const [isVideoDefault, setIsVideoDefault] = useState(editing?.isVideoDefault ?? false);
  const [isAudioDefault, setIsAudioDefault] = useState(editing?.isAudioDefault ?? false);

  const [pricingOpen, setPricingOpen] = useState(Boolean(editing?.pricingJson));
  const [priceCurrency, setPriceCurrency] = useState<'CNY' | 'USD'>(editing?.pricingJson?.currency ?? 'CNY');
  const [priceInput, setPriceInput] = useState(
    editing?.pricingJson ? String(editing.pricingJson.inputPerMillion ?? 0) : '',
  );
  const [priceOutput, setPriceOutput] = useState(
    editing?.pricingJson ? String(editing.pricingJson.outputPerMillion ?? 0) : '',
  );
  const [priceCacheRead, setPriceCacheRead] = useState(
    editing?.pricingJson?.cacheReadPerMillion != null ? String(editing.pricingJson.cacheReadPerMillion) : '',
  );
  const [pricePerImage, setPricePerImage] = useState(
    editing?.pricingJson?.perImage != null ? String(editing.pricingJson.perImage) : '',
  );
  const [pricePerThousandChars, setPricePerThousandChars] = useState(
    editing?.pricingJson?.perThousandChars != null ? String(editing.pricingJson.perThousandChars) : '',
  );

  const [catalogModels, setCatalogModels] = useState<string[]>([]);
  const [manualInput, setManualInput] = useState(true);
  const [fetchingCatalog, setFetchingCatalog] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const activePreset = vendors.find((v) => v.id === vendor) ?? vendors[0];
  const detectedKind = detectMediaKind(vendor, modelId);
  const detectedPurpose: ModelPurposeScope = detectedKind ?? (editing?.purposeScope ?? 'chat');
  const storedPurpose = editing?.purposeScope;
  const effectivePurpose: ModelPurposeScope = detectedKind ?? 'chat';
  const categoryConflict = Boolean(
    editing && modelId.trim() && storedPurpose && effectivePurpose !== storedPurpose,
  );
  const isMediaModel = detectedKind === 'image' || detectedKind === 'video' || detectedKind === 'audio';
  const caps = detectCapabilities(vendor, modelId, reasoningMode);

  useEffect(() => {
    if (!editing && activePreset) {
      const nextRegion = activePreset.regions.includes(region) ? region : (activePreset.regions[0] ?? 'default');
      if (nextRegion !== region) setRegion(nextRegion);
    }
  }, [vendor]);

  function handleVendorChange(nextVendor: ModelVendor) {
    setVendor(nextVendor);
    const preset = vendors.find((v) => v.id === nextVendor);
    setRegion(preset?.regions[0] ?? 'default');
    setBaseUrl('');
    setCatalogModels([]);
    setManualInput(true);
    setFeedback(null);
    const suggested = preset?.sampleModels.chat || '';
    setModelId(suggested);
    if (!nameTouched) setName(suggested);
  }

  async function handleFetchCatalog() {
    setFetchingCatalog(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ models: string[] }>(catalogPath, {
        method: 'POST',
        body: JSON.stringify({
          providerId: editing?.id,
          vendor,
          region,
          purposeScope: 'all',
          baseUrl: baseUrl.trim() || undefined,
          apiKey: apiKey.trim() || undefined,
        }),
      });
      setCatalogModels(res.models);
      if (res.models.length > 0) {
        setManualInput(false);
        const first = res.models[0]!;
        if (!res.models.includes(modelId)) {
          setModelId(first);
          if (!nameTouched) setName(first);
        }
        setFeedback({ kind: 'success', text: `已获取 ${res.models.length} 个可用模型` });
      } else {
        setManualInput(true);
        setFeedback({ kind: 'error', text: '官方目录为空，可手动填写模型 ID' });
      }
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : '获取官方目录失败' });
    } finally {
      setFetchingCatalog(false);
    }
  }

  async function handleProbe() {
    if (!modelId.trim() || categoryConflict) {
      setFeedback({ kind: 'error', text: categoryConflict ? '无法跨类别修改已有模型，请另行添加新模型' : '请先填写或选择模型 ID' });
      return;
    }
    setTesting(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; latencyMs: number; message: string }>(probePath, {
        method: 'POST',
        body: JSON.stringify({
          providerId: editing?.id,
          vendor,
          region,
          purposeScope: detectedPurpose,
          baseUrl: baseUrl.trim() || undefined,
          model: modelId.trim(),
          apiKey: apiKey.trim() || undefined,
        }),
      });
      setFeedback({
        kind: res.ok ? 'success' : 'error',
        text: `${res.message}（${res.latencyMs}ms）`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : '连通性测试失败' });
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!modelId.trim() || categoryConflict) {
      setFeedback({ kind: 'error', text: categoryConflict ? '无法跨类别修改已有模型，请另行添加新模型' : '请填写模型 ID' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const displayName = name.trim() || modelId.trim();
      const targetPurpose: ModelPurposeScope = detectedKind ?? 'chat';
      const hasCustomPrice =
        targetPurpose === 'image'
          ? pricePerImage.trim() !== ''
          : targetPurpose === 'audio'
            ? pricePerThousandChars.trim() !== ''
            : priceInput.trim() !== '' || priceOutput.trim() !== '';
      const pricingPayload =
        pricingOpen && hasCustomPrice && targetPurpose !== 'video' && vendor !== 'synthetic_mock'
          ? {
              currency: priceCurrency,
              inputPerMillion: targetPurpose === 'image' || targetPurpose === 'audio' ? 0 : Number(priceInput || 0),
              outputPerMillion: targetPurpose === 'image' || targetPurpose === 'audio' ? 0 : Number(priceOutput || 0),
              cacheReadPerMillion:
                targetPurpose === 'image' || targetPurpose === 'audio' || !priceCacheRead.trim()
                  ? null
                  : Number(priceCacheRead),
              perImage: targetPurpose === 'image' ? Number(pricePerImage || 0) : null,
              perThousandChars: targetPurpose === 'audio' ? Number(pricePerThousandChars || 0) : null,
              source: 'custom' as const,
            }
          : null;
      if (editing) {
        await apiRequest(`${apiBase}/providers/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            vendor,
            region,
            purposeScope: editing.purposeScope,
            reasoningMode,
            name: displayName,
            baseUrl: vendor === 'synthetic_mock' ? '' : baseUrl.trim() || undefined,
            defaultModel: modelId.trim(),
            apiKey: apiKey.trim() || undefined,
            pricingJson: pricingPayload,
            isDefault: targetPurpose === 'chat' ? isDefault : false,
            isImageDefault: targetPurpose === 'image' ? isImageDefault : false,
            isVideoDefault: targetPurpose === 'video' ? isVideoDefault : false,
            isAudioDefault: targetPurpose === 'audio' ? isAudioDefault : false,
          }),
        });
        await onSaved('模型配置已更新');
      } else {
        await apiRequest(`${apiBase}/providers`, {
          method: 'POST',
          body: JSON.stringify({
            vendor,
            region,
            purposeScope: targetPurpose,
            reasoningMode,
            name: displayName,
            baseUrl: vendor === 'synthetic_mock' ? '' : baseUrl.trim(),
            defaultModel: modelId.trim(),
            apiKey: apiKey.trim() || undefined,
            pricingJson: pricingPayload,
            enabled: true,
            isDefault: targetPurpose === 'chat' ? isDefault : false,
            isImageDefault: targetPurpose === 'image' ? isImageDefault : false,
            isVideoDefault: targetPurpose === 'video' ? isVideoDefault : false,
            isAudioDefault: targetPurpose === 'audio' ? isAudioDefault : false,
          }),
        });
        await onSaved(
          scope === 'admin'
            ? '平台共享模型已加密保存'
            : scope === 'enterprise'
              ? '公司模型已加密保存，全员立即可用'
              : '个人模型已加密保存',
        );
      }
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setSaving(false);
    }
  }

  const presetBaseUrl = activePreset?.baseUrls[region] ?? activePreset?.baseUrls.default ?? '';

  return (
    <form className="models-form-card" onSubmit={handleSubmit}>
      <div className="models-form-head">
        <div className="row" style={{ gap: 10 }}>
          <ProviderLogo vendor={vendor} />
          <div>
            <strong style={{ fontSize: 'var(--text-reading)' }}>
              {editing ? `编辑模型 · ${editing.name}` : scope === 'admin' ? '添加平台模型' : '添加模型'}
            </strong>
            <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>
              {scope === 'admin'
                ? '保存后由独立 model-gateway 进程加密托管，普通用户仅见能力与单价。'
                : scope === 'enterprise'
                  ? '归属当前 AI 公司，全员免配置直接调用；密钥由独立网关 AES-256-GCM 托管。'
                  : '仅本人账号可见，可用于名下所有 AI 公司；密钥由独立网关 AES-256-GCM 托管。'}
            </div>
          </div>
        </div>
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="关闭表单" onClick={onCancel}>
          <X size={16} />
        </button>
      </div>

      {feedback && (
        <div className={`alert-box ${feedback.kind === 'error' ? 'alert-error' : 'alert-success'}`}>
          {feedback.text}
        </div>
      )}

      <div className="models-form-grid">
        <div className="ui-label">
          <span>模型厂商</span>
          <ModelSelect
            ariaLabel="选择模型厂商"
            value={vendor}
            disabled={Boolean(editing)}
            options={vendors.map((v) => ({
              value: v.id,
              label: v.name,
              leading: <ProviderLogo vendor={v.id} compact />,
            }))}
            onChange={(val) => handleVendorChange(val as ModelVendor)}
          />
        </div>

        {activePreset && activePreset.regions.length > 1 && (
          <div className="ui-label">
            <span>接入站点</span>
            <ModelSelect
              ariaLabel="选择接入站点"
              value={region}
              options={activePreset.regions.map((r) => ({
                value: r,
                label: regionLabel(vendor, r) || r,
              }))}
              onChange={(val) => setRegion(val as ModelRegion)}
            />
          </div>
        )}
      </div>

      {vendor !== 'synthetic_mock' && (
        <div className="models-form-grid">
          <label className="ui-label">
            API Key {editing?.keyHint ? `（留空复用原密钥 ${editing.keyHint}）` : '（加密存储，永不回显）'}
            <input
              className="ui-input mono"
              type="password"
              autoComplete="new-password"
              placeholder={editing?.keyHint ? '留空保持原有密钥不变' : 'sk-...'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </label>

          <label className="ui-label">
            Base URL {activePreset?.requiresBaseUrl ? '（必填）' : '（可选，留空用官方站点）'}
            <input
              className="ui-input mono"
              required={Boolean(activePreset?.requiresBaseUrl)}
              placeholder={presetBaseUrl || 'https://api.example.com/v1'}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          </label>
        </div>
      )}

      <div className="models-form-grid">
        <div className="ui-label">
          <span>模型 ID</span>
          <div className="models-inline-control">
            {!manualInput && catalogModels.length > 0 ? (
              <ModelSelect
                ariaLabel="选择官方目录模型"
                value={modelId}
                options={buildCatalogSelectOptions(vendor, catalogModels)}
                onChange={(val) => {
                  setModelId(val);
                  if (!nameTouched) setName(val);
                }}
              />
            ) : (
              <input
                className="ui-input mono"
                required
                placeholder="例如：deepseek-flash / qwen-image-3.0-pro / wan2.6-t2v / MiniMax-Hailuo-2.3"
                value={modelId}
                onChange={(e) => {
                  const val = e.target.value;
                  setModelId(val);
                  if (!nameTouched) setName(val);
                }}
              />
            )}
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              disabled={fetchingCatalog}
              onClick={() => void handleFetchCatalog()}
            >
              <RefreshCw size={13} /> {fetchingCatalog ? '获取中…' : '获取官方目录'}
            </button>
            {catalogModels.length > 0 && (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                onClick={() => setManualInput((v) => !v)}
              >
                {manualInput ? '选目录' : '手动填'}
              </button>
            )}
          </div>
          {vendor === 'minimax' && !editing && !isMediaModel && (
            <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
              视频模型可填 {MINIMAX_VIDEO_MODELS.join(' / ')}；语音可填 {MINIMAX_AUDIO_MODELS.join(' / ')}
            </span>
          )}
          {vendor === 'qwen' && !editing && !isMediaModel && (
            <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
              生图可填 {QWEN_IMAGE_MODELS.join(' / ')}；视频可填 {QWEN_VIDEO_MODELS.join(' / ')}；语音可填 {QWEN_AUDIO_MODELS.join(' / ')}
            </span>
          )}
          {vendor === 'openai' && !editing && !isMediaModel && (
            <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
              语音模型可填 {OPENAI_AUDIO_MODELS.join(' / ')}
            </span>
          )}
        </div>

        <label className="ui-label">
          显示名称
          <input
            className="ui-input"
            required
            placeholder="例如：DeepSeek 生产主通道"
            value={name}
            onChange={(e) => {
              setNameTouched(true);
              setName(e.target.value);
            }}
          />
        </label>
      </div>

      {modelId.trim() && (
        <div className="row" style={{ gap: 8, fontSize: 'var(--text-caption)', color: 'var(--fg-secondary)' }}>
          <span>模型能力：</span>
          {caps.audio ? (
            <span className="ui-badge badge-brand">音频/语音（仅目录验证，不参与文本推理）</span>
          ) : caps.video ? (
            <span className="ui-badge badge-brand">视频生成（仅目录验证，不参与文本推理）</span>
          ) : caps.image ? (
            <span className="ui-badge badge-brand">图片生成（仅目录验证，不参与文本推理）</span>
          ) : (
            <>
              <span className="ui-badge badge-active">日常对话</span>
              {caps.reasoning && <span className="ui-badge badge-muted">深度推理</span>}
              {caps.vision && <span className="ui-badge badge-muted">图片理解</span>}
            </>
          )}
        </div>
      )}

      {categoryConflict && (
        <div className="alert-box alert-error">
          无法跨类别修改已有模型（对话 / 图片生成 / 视频生成 / 音频语音），请另行添加新模型。
        </div>
      )}

      {!isMediaModel && !categoryConflict && (
        <div className="models-form-grid">
          <div className="ui-label">
            <span>推理能力声明</span>
            <ModelSelect
              ariaLabel="选择推理能力声明"
              value={reasoningMode}
              options={REASONING_OPTIONS}
              onChange={(val) => setReasoningMode(val as ModelReasoningMode)}
            />
          </div>
        </div>
      )}

      {vendor !== 'synthetic_mock' && detectedKind !== 'video' && !categoryConflict && (
        <div className="ui-card-subtle stack" style={{ gap: 10 }}>
          <label className="row" style={{ gap: 8, fontSize: 'var(--text-caption)', color: 'var(--fg-secondary)' }}>
            <input
              type="checkbox"
              checked={pricingOpen}
              onChange={(e) => setPricingOpen(e.target.checked)}
            />
            自定义单价（可选 · 留空自动套用平台官方参考价表）
          </label>
          {pricingOpen && (
            <div className="models-form-grid">
              <div className="ui-label">
                <span>结算币种</span>
                <ModelSelect
                  ariaLabel="选择结算币种"
                  value={priceCurrency}
                  options={[
                    { value: 'CNY', label: '人民币 CNY（¥）' },
                    { value: 'USD', label: '美元 USD（$）' },
                  ]}
                  onChange={(val) => setPriceCurrency(val as 'CNY' | 'USD')}
                />
              </div>
              {detectedKind === 'audio' ? (
                <label className="ui-label">
                  每千字符单价（{priceCurrency === 'CNY' ? '元' : 'USD'}）
                  <input
                    className="ui-input mono"
                    type="number"
                    step="0.0001"
                    min="0"
                    placeholder="例如 0.05"
                    value={pricePerThousandChars}
                    onChange={(e) => setPricePerThousandChars(e.target.value)}
                  />
                </label>
              ) : detectedKind === 'image' ? (
                <label className="ui-label">
                  每张图片单价（{priceCurrency === 'CNY' ? '元' : 'USD'}）
                  <input
                    className="ui-input mono"
                    type="number"
                    step="0.0001"
                    min="0"
                    placeholder="例如 0.2"
                    value={pricePerImage}
                    onChange={(e) => setPricePerImage(e.target.value)}
                  />
                </label>
              ) : (
                <>
                  <label className="ui-label">
                    输入单价（/百万 Token）
                    <input
                      className="ui-input mono"
                      type="number"
                      step="0.0001"
                      min="0"
                      placeholder="例如 2"
                      value={priceInput}
                      onChange={(e) => setPriceInput(e.target.value)}
                    />
                  </label>
                  <label className="ui-label">
                    输出单价（/百万 Token）
                    <input
                      className="ui-input mono"
                      type="number"
                      step="0.0001"
                      min="0"
                      placeholder="例如 3"
                      value={priceOutput}
                      onChange={(e) => setPriceOutput(e.target.value)}
                    />
                  </label>
                  <label className="ui-label">
                    缓存命中单价（可选）
                    <input
                      className="ui-input mono"
                      type="number"
                      step="0.0001"
                      min="0"
                      placeholder="留空同输入价"
                      value={priceCacheRead}
                      onChange={(e) => setPriceCacheRead(e.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {scope === 'admin' && !categoryConflict && (
        <label className="row" style={{ gap: 8, fontSize: 'var(--text-caption)', color: 'var(--fg-secondary)' }}>
          <input
            type="checkbox"
            checked={
              detectedKind === 'audio'
                ? isAudioDefault
                : detectedKind === 'video'
                  ? isVideoDefault
                  : detectedKind === 'image'
                    ? isImageDefault
                    : isDefault
            }
            onChange={(e) => {
              if (detectedKind === 'audio') setIsAudioDefault(e.target.checked);
              else if (detectedKind === 'video') setIsVideoDefault(e.target.checked);
              else if (detectedKind === 'image') setIsImageDefault(e.target.checked);
              else setIsDefault(e.target.checked);
            }}
          />
          {detectedKind === 'audio'
            ? '设为平台默认音频/语音模型'
            : detectedKind === 'video'
              ? '设为平台默认视频模型'
              : detectedKind === 'image'
                ? '设为平台默认生图模型'
                : '设为平台默认对话模型'}
        </label>
      )}

      <div className="models-form-foot">
        <button
          type="button"
          className="ui-btn ui-btn-sm"
          disabled={testing || categoryConflict}
          onClick={() => void handleProbe()}
        >
          {testing ? '测试中…' : isMediaModel ? '验证目录' : '测试连通'}
        </button>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={saving || categoryConflict}>
            {saving ? '保存中…' : editing ? '保存修改' : '保存模型'}
          </button>
        </div>
      </div>
    </form>
  );
}
