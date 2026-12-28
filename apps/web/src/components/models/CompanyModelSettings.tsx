import {
  AudioLines,
  Brain,
  Check,
  CheckCircle2,
  Clapperboard,
  Cpu,
  Globe,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  Plus,
  ScanEye,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  apiRequest,
  type EnterpriseModelCatalogResponse,
  type EnterpriseModelDefaultsResponse,
  type EnterpriseSummary,
  type ModelConnectionRecord,
  type ModelDefaultMode,
  type ModelPricing,
  type ModelProviderRecord,
  type ModelPurpose,
  type ModelReasoningMode,
  type ModelVendor,
  type VendorPresetRecord,
  type WebSearchCatalogResponse,
  type WebSearchDefaultSetting,
} from '../../api/client';
import { CardGridSkeleton } from '../AppLoading';
import { useToast } from '../ToastProvider';
import { ToolEmptyState, ToolPageShell, type ToolPageTabItem } from '../ToolPageShell';
import { ConnectionForm } from './ConnectionForm';
import { ConnectionList } from './ConnectionList';
import { ModelSelect, type ModelSelectOption } from './ModelSelect';
import {
  buildDefaultsSubmitPayload,
  decodeDraftValue,
  draftEquals,
  draftFromChoiceId,
  encodeDraftValue,
  isNativeWebSearchVendorClient,
  listClientCandidateModels,
  listClientWebSearchModels,
  type PurposeDraftValue,
} from './model-selection';
import { ProviderLogo } from './ProviderLogo';
import { WebSearchSettingsPanel } from './WebSearchSettingsPanel';

type SettingsTab = 'defaults' | 'connections' | 'web-search';

const PURPOSE_META: Array<{
  key: ModelPurpose;
  label: string;
  hint: string;
  Icon: typeof MessageSquare;
}> = [
  { key: 'chat', label: '日常对话', hint: '用于 AI 员工文案、选题与协作对话', Icon: MessageSquare },
  { key: 'reasoning', label: '深度推理', hint: '用于经营复盘、研究分析与复杂决策', Icon: Brain },
  { key: 'vision', label: '图片理解', hint: '用于素材识别与视觉内容核对', Icon: ScanEye },
  { key: 'image', label: '图片生成', hint: '用于为推广内容与落地页生成封面配图', Icon: ImageIcon },
  { key: 'video', label: '视频生成', hint: '用于短视频素材生成', Icon: Clapperboard },
  { key: 'audio', label: '音频 / 语音', hint: '用于语音合成 TTS 与语音转写 ASR', Icon: AudioLines },
];

const EMPTY_DRAFTS: Record<ModelPurpose, PurposeDraftValue> = {
  chat: { kind: 'inherit' },
  reasoning: { kind: 'inherit' },
  vision: { kind: 'inherit' },
  image: { kind: 'inherit' },
  video: { kind: 'inherit' },
  audio: { kind: 'inherit' },
};

const MODE_OPTIONS: Array<{ value: ModelDefaultMode; label: string }> = [
  { value: 'enterprise', label: '优先本公司供应商' },
  { value: 'platform', label: '全部跟随平台默认' },
  { value: 'custom', label: '自定义配置' },
];

function encodeWebSearchSetting(setting?: WebSearchDefaultSetting | null): string {
  if (!setting || setting.mode === 'auto') return 'auto';
  if (setting.mode === 'disabled') return 'disabled';
  if (setting.mode === 'provider' && setting.providerId) return `provider:${setting.providerId}`;
  if (setting.mode === 'native_model' && setting.modelProviderId) {
    return `native_model:${setting.modelProviderId}`;
  }
  return 'auto';
}

function decodeWebSearchSetting(value: string): {
  mode: 'auto' | 'provider' | 'native_model' | 'disabled';
  providerId: string | null;
  modelProviderId: string | null;
  connectionId: string | null;
  model: string | null;
} {
  if (value === 'disabled') {
    return { mode: 'disabled', providerId: null, modelProviderId: null, connectionId: null, model: null };
  }
  if (value.startsWith('provider:')) {
    return {
      mode: 'provider',
      providerId: value.slice('provider:'.length),
      modelProviderId: null,
      connectionId: null,
      model: null,
    };
  }
  if (value.startsWith('native_model:')) {
    return {
      mode: 'native_model',
      providerId: null,
      modelProviderId: value.slice('native_model:'.length),
      connectionId: null,
      model: null,
    };
  }
  if (value.startsWith('native_sel:')) {
    const rest = value.slice('native_sel:'.length);
    const sep = rest.indexOf('::');
    if (sep > 0) {
      return {
        mode: 'native_model',
        providerId: null,
        modelProviderId: null,
        connectionId: rest.slice(0, sep),
        model: rest.slice(sep + 2),
      };
    }
  }
  if (value.startsWith('native_conn:')) {
    return {
      mode: 'native_model',
      providerId: null,
      modelProviderId: null,
      connectionId: value.slice('native_conn:'.length),
      model: null,
    };
  }
  return { mode: 'auto', providerId: null, modelProviderId: null, connectionId: null, model: null };
}

function choicesToDrafts(choices?: Record<ModelPurpose, string | null> | null): Record<ModelPurpose, PurposeDraftValue> {
  return {
    chat: draftFromChoiceId(choices?.chat),
    reasoning: draftFromChoiceId(choices?.reasoning),
    vision: draftFromChoiceId(choices?.vision),
    image: draftFromChoiceId(choices?.image),
    video: draftFromChoiceId(choices?.video),
    audio: draftFromChoiceId(choices?.audio),
  };
}

export function CompanyModelSettings({
  enterprise,
  onChanged,
}: {
  enterprise: EnterpriseSummary;
  onChanged?: () => void;
}) {
  const { notify } = useToast();
  const [tab, setTab] = useState<SettingsTab>('defaults');
  const [loading, setLoading] = useState(true);
  const [canManageModels, setCanManageModels] = useState(false);
  const [vendors, setVendors] = useState<VendorPresetRecord[]>([]);
  const [curatedModels, setCuratedModels] = useState<Partial<Record<ModelVendor, string[]>>>({});
  const [enterpriseConnections, setEnterpriseConnections] = useState<ModelConnectionRecord[]>([]);
  const [platformConnections, setPlatformConnections] = useState<ModelConnectionRecord[]>([]);
  const [enterpriseItems, setEnterpriseItems] = useState<ModelProviderRecord[]>([]);
  const [platformItems, setPlatformItems] = useState<ModelProviderRecord[]>([]);
  const [defaults, setDefaults] = useState<Omit<EnterpriseModelDefaultsResponse, 'canManageModels'> | null>(null);
  const [webSearchCatalog, setWebSearchCatalog] = useState<WebSearchCatalogResponse | null>(null);

  const [draftMode, setDraftMode] = useState<ModelDefaultMode>('platform');
  const [draftChoices, setDraftChoices] = useState<Record<ModelPurpose, PurposeDraftValue>>({ ...EMPTY_DRAFTS });
  const [draftWebSearch, setDraftWebSearch] = useState<string>('auto');
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [defaultsNotice, setDefaultsNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingConn, setEditingConn] = useState<ModelConnectionRecord | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  async function loadAll(silent = false) {
    if (!silent) setLoading(true);
    try {
      const [res, wsRes] = await Promise.all([
        apiRequest<EnterpriseModelCatalogResponse>(
          `/api/enterprises/${enterprise.id}/models/catalog`,
        ),
        apiRequest<WebSearchCatalogResponse>(
          `/api/enterprises/${enterprise.id}/web-search/catalog`,
        ).catch(() => null),
      ]);
      setVendors(res.vendors);
      setCuratedModels(res.curatedModels ?? {});
      setCanManageModels(res.canManageModels);
      setEnterpriseConnections(res.enterpriseConnections ?? []);
      setPlatformConnections(res.platformConnections ?? []);
      setEnterpriseItems(res.enterprise);
      setPlatformItems(res.platform);
      setDefaults(res.defaults);
      setDraftMode(res.defaults.mode);
      setDraftChoices(choicesToDrafts(res.defaults.choices));
      setWebSearchCatalog(wsRes);
      setDraftWebSearch(encodeWebSearchSetting(wsRes?.defaultSetting));
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载公司模型池失败', 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, [enterprise.id]);

  const savedDrafts = choicesToDrafts(defaults?.choices);
  const savedWebSearchEncoded = encodeWebSearchSetting(webSearchCatalog?.defaultSetting);
  const modelDefaultsDirty = Boolean(
    defaults &&
      (draftMode !== defaults.mode ||
        PURPOSE_META.some((p) => !draftEquals(draftChoices[p.key], savedDrafts[p.key]))),
  );
  const webSearchDirty = Boolean(webSearchCatalog && draftWebSearch !== savedWebSearchEncoded);
  const isDirty = modelDefaultsDirty || webSearchDirty;

  function applySmartRecommend() {
    const enabledConns = enterpriseConnections.filter((c) => c.enabled);
    const next: Record<ModelPurpose, PurposeDraftValue> = { ...EMPTY_DRAFTS };
    for (const { key } of PURPOSE_META) {
      const existingEntId = defaults?.enterprise[key];
      if (existingEntId) {
        next[key] = { kind: 'provider', providerId: existingEntId };
        continue;
      }
      for (const conn of enabledConns) {
        const candidates = listClientCandidateModels(conn, enterpriseItems, curatedModels, key);
        if (candidates[0]) {
          const matched = enterpriseItems.find(
            (m) => m.connectionId === conn.id && m.defaultModel === candidates[0],
          );
          next[key] = matched
            ? { kind: 'provider', providerId: matched.id }
            : { kind: 'selection', connectionId: conn.id, model: candidates[0] };
          break;
        }
      }
    }
    setDefaultsNotice(null);
    setDraftMode('custom');
    setDraftChoices(next);
  }

  function selectMode(nextMode: ModelDefaultMode) {
    if (!defaults) return;
    setDefaultsNotice(null);
    if (nextMode === 'platform') {
      setDraftMode('platform');
      setDraftChoices({ ...EMPTY_DRAFTS });
    } else if (nextMode === 'enterprise') {
      applySmartRecommend();
    } else {
      setDraftMode('custom');
    }
  }

  async function handleSaveDefaults() {
    if (!defaults) return;
    setSavingDefaults(true);
    setDefaultsNotice(null);
    try {
      if (modelDefaultsDirty) {
        const { choices, selections } = buildDefaultsSubmitPayload(draftChoices);
        const hasSelections = Object.keys(selections).length > 0;
        const submitMode: ModelDefaultMode = hasSelections ? 'custom' : draftMode;
        const updated = await apiRequest<EnterpriseModelDefaultsResponse>(
          `/api/enterprises/${enterprise.id}/models/defaults`,
          {
            method: 'PUT',
            body: JSON.stringify({
              version: defaults.version,
              mode: submitMode,
              choices,
              selections: hasSelections ? selections : undefined,
            }),
          },
        );
        setDefaults(updated);
        setDraftMode(updated.mode);
        setDraftChoices(choicesToDrafts(updated.choices));
      }
      if (webSearchDirty) {
        const payload = decodeWebSearchSetting(draftWebSearch);
        const wsUpdated = await apiRequest<WebSearchCatalogResponse>(
          `/api/enterprises/${enterprise.id}/web-search/default`,
          {
            method: 'PUT',
            body: JSON.stringify(payload),
          },
        );
        setWebSearchCatalog(wsUpdated);
        setDraftWebSearch(encodeWebSearchSetting(wsUpdated.defaultSetting));
      }
      if (modelDefaultsDirty) {
        await loadAll(true);
      }
      setDefaultsNotice({ kind: 'success', text: '公司默认模型与联网搜索路由已保存，所有成员立即生效' });
      notify('公司默认配置已保存', 'success');
      onChanged?.();
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存公司默认模型失败';
      setDefaultsNotice({ kind: 'error', text: message });
      notify(message, 'error');
    } finally {
      setSavingDefaults(false);
    }
  }

  async function handleTestConnection(conn: ModelConnectionRecord) {
    setTestingId(conn.id);
    try {
      const res = await apiRequest<{
        ok: boolean;
        latencyMs: number;
        message: string;
        connection: ModelConnectionRecord;
      }>(`/api/enterprises/${enterprise.id}/models/connections/${conn.id}/test`, {
        method: 'POST',
      });
      notify(`${conn.name}：${res.message}（${res.latencyMs}ms）`, res.ok ? 'success' : 'error');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '连通性测试失败', 'error');
    } finally {
      setTestingId(null);
    }
  }

  async function handleSyncModels(conn: ModelConnectionRecord) {
    setSyncingId(conn.id);
    try {
      const res = await apiRequest<{ models: string[]; connection: ModelConnectionRecord }>(
        `/api/enterprises/${enterprise.id}/models/connections/${conn.id}/sync-models`,
        { method: 'POST' },
      );
      notify(`已同步「${conn.name}」的 ${res.models.length} 个模型`, 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '刷新模型列表失败', 'error');
    } finally {
      setSyncingId(null);
    }
  }

  async function handleToggleConnection(conn: ModelConnectionRecord) {
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/models/connections/${conn.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !conn.enabled }),
      });
      notify(conn.enabled ? `已停用供应商「${conn.name}」` : `已启用供应商「${conn.name}」`, 'success');
      await loadAll();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新供应商状态失败', 'error');
    }
  }

  async function handleDeleteConnection(conn: ModelConnectionRecord) {
    try {
      const res = await apiRequest<{ ok: boolean; mode?: 'hard_deleted' | 'soft_deleted' }>(
        `/api/enterprises/${enterprise.id}/models/connections/${conn.id}`,
        { method: 'DELETE' },
      );
      notify(
        res.mode === 'soft_deleted'
          ? `已删除供应商「${conn.name}」并清除 API Key（历史消费账单已保留）`
          : `已删除供应商「${conn.name}」`,
        'success',
      );
      await loadAll();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除供应商失败', 'error');
    }
  }

  async function handleUpdateChildPricing(item: ModelProviderRecord, pricing: ModelPricing | null) {
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/models/providers/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ pricingJson: pricing }),
      });
      notify(pricing ? `已更新「${item.defaultModel}」单价` : `已恢复「${item.defaultModel}」默认参考价`, 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存单价失败', 'error');
    }
  }

  async function handleUpdateChildReasoning(item: ModelProviderRecord, mode: ModelReasoningMode) {
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/models/providers/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ reasoningMode: mode }),
      });
      notify(`已更新「${item.defaultModel}」推理模式`, 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新推理模式失败', 'error');
    }
  }

  const allItems = defaults?.items ?? [...enterpriseItems, ...platformItems];
  const enabledEnterpriseConns = enterpriseConnections.filter((c) => c.enabled);

  function buildOptionsForPurpose(purpose: ModelPurpose): ModelSelectOption[] {
    const inheritedId = defaults?.inherited[purpose] ?? null;
    const inheritedItem = inheritedId ? allItems.find((m) => m.id === inheritedId) : undefined;
    const options: ModelSelectOption[] = [
      {
        value: '',
        label: inheritedItem
          ? `跟随平台 · ${inheritedItem.defaultModel}（${inheritedItem.connectionName || inheritedItem.name}）`
          : '跟随平台 · 暂无可用默认',
        keywords: `inherit platform 默认 ${inheritedItem?.defaultModel ?? ''}`,
        leading: inheritedItem ? <ProviderLogo vendor={inheritedItem.vendor} compact /> : undefined,
      },
    ];

    for (const conn of enabledEnterpriseConns) {
      const models = listClientCandidateModels(conn, enterpriseItems, curatedModels, purpose);
      const groupLabel = `${conn.name}（本公司 · ${models.length} 个可选）`;
      for (const modelId of models) {
        const existing = enterpriseItems.find(
          (m) => m.connectionId === conn.id && m.defaultModel === modelId,
        );
        const value = existing
          ? encodeDraftValue({ kind: 'provider', providerId: existing.id })
          : encodeDraftValue({ kind: 'selection', connectionId: conn.id, model: modelId });
        options.push({
          value,
          label: `${modelId}`,
          group: groupLabel,
          keywords: `${conn.name} ${conn.vendor} ${modelId}`,
          leading: <ProviderLogo vendor={conn.vendor} compact />,
        });
      }
    }

    const candidateIds = defaults?.candidates[purpose] ?? [];
    for (const item of platformItems) {
      if (!candidateIds.includes(item.id)) continue;
      options.push({
        value: encodeDraftValue({ kind: 'provider', providerId: item.id }),
        label: `${item.defaultModel}（${item.connectionName || item.name}）`,
        group: '平台共享模型',
        keywords: `platform 平台 ${item.name} ${item.vendor} ${item.defaultModel}`,
        leading: <ProviderLogo vendor={item.vendor} compact />,
      });
    }

    return options;
  }

  function buildCustomOptionsForPurpose(query: string): ModelSelectOption[] {
    const clean = query.trim();
    if (!clean || enabledEnterpriseConns.length === 0) return [];
    return enabledEnterpriseConns.map((conn) => ({
      value: encodeDraftValue({ kind: 'selection', connectionId: conn.id, model: clean }),
      label: `直接使用「${clean}」（经由 ${conn.name}）`,
      group: '手动输入自定义模型 ID',
      keywords: `${conn.name} ${clean}`,
      leading: <ProviderLogo vendor={conn.vendor} compact />,
    }));
  }

  function describeDraftLabel(val: PurposeDraftValue): string | undefined {
    if (val.kind === 'selection') {
      const conn = enterpriseConnections.find((c) => c.id === val.connectionId);
      return `${val.model}（${conn?.name ?? '本公司供应商'}）`;
    }
    if (val.kind === 'provider') {
      const item = allItems.find((i) => i.id === val.providerId);
      if (item) return `${item.defaultModel}（${item.connectionName || item.name}）`;
    }
    return undefined;
  }

  if (loading) {
    return (
      <ToolPageShell title="公司模型" subtitle={`正在加载 ${enterprise.name} 的供应商与能力路由…`}>
        <CardGridSkeleton count={3} columns={2} label="正在加载公司级模型池…" />
      </ToolPageShell>
    );
  }

  // Read-only view for members without models:manage permission (never exposes keyHint or write controls).
  if (!canManageModels) {
    const wsSetting = webSearchCatalog?.defaultSetting;
    const wsResolved = wsSetting?.resolved ?? null;
    const wsInvalid = Boolean(wsSetting?.invalid);
    const wsDisabled = wsResolved?.kind === 'disabled';
    const wsReady = Boolean(wsResolved && wsResolved.kind !== 'disabled' && !wsInvalid);
    const readyCount =
      PURPOSE_META.filter(({ key }) => {
        const resolvedId = defaults?.effective[key] ?? null;
        const resolvedItem = resolvedId ? allItems.find((i) => i.id === resolvedId) : undefined;
        return Boolean(resolvedItem) && !defaults?.invalidPurposes.includes(key);
      }).length + (wsReady ? 1 : 0);
    const invalidCount = (defaults?.invalidPurposes.length ?? 0) + (wsInvalid ? 1 : 0);

    return (
      <ToolPageShell
        title="公司模型"
        subtitle={`以下为 ${enterprise.name} 当前已就绪的 7 类能力（6 类模型 + 联网搜索）。进入公司即可直接使用，无需自行配置 API Key。`}
        actions={
          <span className="ui-badge badge-muted">
            <Lock size={12} /> 只读视图
          </span>
        }
      >
        <div className="stack-lg">
          <div className="tp-stat-bar">
            <div className="tp-stat-group">
              <span className="tp-stat-item">
                已就绪能力 <strong>{readyCount} / {PURPOSE_META.length + 1}</strong>
              </span>
              <span className="tp-stat-item">
                待处理异常 <strong>{invalidCount}</strong>
              </span>
            </div>
            <span className="muted" style={{ fontSize: 12 }}>
              如需修改供应商密钥或路由，请联系公司负责人或模型管理员
            </span>
          </div>

          {invalidCount > 0 && (
            <div className="model-default-warning" role="alert">
              提示：本公司部分默认能力已停用（
              {[
                ...(defaults?.invalidPurposes.map((p) => PURPOSE_META.find((m) => m.key === p)?.label ?? p) ?? []),
                ...(wsInvalid ? ['联网搜索'] : []),
              ].join('、')}
              ），请联系管理员重新配置。
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(300px, 100%), 1fr))',
              gap: 12,
            }}
          >
            {PURPOSE_META.map(({ key, label, hint, Icon }) => {
              const resolvedId = defaults?.effective[key] ?? null;
              const resolvedItem = resolvedId ? allItems.find((i) => i.id === resolvedId) : undefined;
              const isInvalid = Boolean(defaults?.invalidPurposes.includes(key));
              return (
                <div key={key} className="ui-card stack" style={{ gap: 10 }}>
                  <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                    <span className="row-nowrap" style={{ gap: 8, fontWeight: 600 }}>
                      <Icon size={17} style={{ color: 'var(--brand-primary)' }} />
                      {label}
                    </span>
                    {isInvalid ? (
                      <span className="ui-badge badge-danger">已停用</span>
                    ) : resolvedItem ? (
                      <span className="ui-badge badge-active">
                        <CheckCircle2 size={11} /> 已就绪
                      </span>
                    ) : (
                      <span className="ui-badge badge-muted">未配置</span>
                    )}
                  </div>

                  {resolvedItem ? (
                    <div className="row-nowrap" style={{ gap: 8, minWidth: 0 }}>
                      <ProviderLogo vendor={resolvedItem.vendor} compact />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: 'var(--text-support)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {resolvedItem.defaultModel}
                        </div>
                        <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                          {resolvedItem.scope === 'enterprise' ? '公司供应商' : '平台共享兜底'} · {resolvedItem.connectionName || resolvedItem.name}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                      {isInvalid ? '原默认模型或其供应商已停用，请联系管理员更新。' : '暂未分配该用途的默认模型。'}
                    </div>
                  )}

                  <span className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>{hint}</span>
                </div>
              );
            })}

            <div className="ui-card stack" style={{ gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                <span className="row-nowrap" style={{ gap: 8, fontWeight: 600 }}>
                  <Globe size={17} style={{ color: 'var(--brand-primary)' }} />
                  联网搜索
                </span>
                {wsInvalid ? (
                  <span className="ui-badge badge-danger">已停用</span>
                ) : wsDisabled ? (
                  <span className="ui-badge badge-muted">已关闭</span>
                ) : wsReady ? (
                  <span className="ui-badge badge-active">
                    <CheckCircle2 size={11} /> 已就绪
                  </span>
                ) : (
                  <span className="ui-badge badge-muted">未配置</span>
                )}
              </div>

              {wsResolved && wsResolved.kind === 'provider' ? (
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 'var(--text-support)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {wsResolved.name}
                  </div>
                  <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                    {wsResolved.scope === 'enterprise' ? '公司独立搜索源' : '平台共享搜索源'}
                  </div>
                </div>
              ) : wsResolved && wsResolved.kind === 'native_model' ? (
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 'var(--text-support)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {wsResolved.name} · {wsResolved.model}
                  </div>
                  <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                    {wsResolved.scope === 'enterprise' ? '本公司供应商自带联网' : '平台供应商自带联网'}
                  </div>
                </div>
              ) : (
                <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                  {wsInvalid
                    ? '原指定的默认搜索源已停用，请联系管理员更新。'
                    : wsDisabled
                      ? '公司管理员已关闭联网搜索。'
                      : '暂未配置独立搜索源或可用自带联网供应商。'}
                </div>
              )}

              <span className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
                用于 AI 员工全网检索竞品动态、行业资讯与公开网页线索
              </span>
            </div>
          </div>
        </div>
      </ToolPageShell>
    );
  }

  const wsSetting = webSearchCatalog?.defaultSetting;
  const wsInvalid = Boolean(wsSetting?.invalid);
  const wsProviderCount =
    (webSearchCatalog?.enterprise.length ?? 0) + (webSearchCatalog?.platform.length ?? 0);

  const webSearchOptions: ModelSelectOption[] = (() => {
    const autoTarget = (() => {
      const entEnabled =
        (webSearchCatalog?.enterprise ?? []).find((p) => p.enabled && p.isDefault) ??
        (webSearchCatalog?.enterprise ?? []).find((p) => p.enabled);
      if (entEnabled) return `${entEnabled.name}（公司源）`;
      const platEnabled =
        (webSearchCatalog?.platform ?? []).find((p) => p.enabled && p.isDefault) ??
        (webSearchCatalog?.platform ?? []).find((p) => p.enabled);
      if (platEnabled) return `${platEnabled.name}（平台源）`;
      const firstNative = webSearchCatalog?.nativeCandidates?.[0] ?? webSearchCatalog?.nativeFallback;
      if (firstNative) return `${firstNative.providerName} · ${firstNative.model}（自动复用）`;
      return '暂无可用源';
    })();

    const opts: ModelSelectOption[] = [
      { value: 'auto', label: `自动路由 · ${autoTarget}`, keywords: 'auto 自动 路由' },
    ];
    for (const item of webSearchCatalog?.enterprise ?? []) {
      if (!item.enabled) continue;
      opts.push({
        value: `provider:${item.id}`,
        label: `${item.name}${item.keyHint ? ` · ${item.keyHint}` : ''}`,
        group: '公司独立搜索源',
        keywords: `${item.name} ${item.vendor} 搜索`,
      });
    }
    for (const item of webSearchCatalog?.platform ?? []) {
      if (!item.enabled) continue;
      opts.push({
        value: `provider:${item.id}`,
        label: item.name,
        group: '平台独立搜索源',
        keywords: `${item.name} ${item.vendor} 平台`,
      });
    }

    // Per-connection searchable native web search models for enterprise connections.
    for (const conn of enabledEnterpriseConns) {
      if (!conn.hasApiKey || !isNativeWebSearchVendorClient(conn.vendor)) continue;
      const wsModels = listClientWebSearchModels(conn, enterpriseItems, curatedModels);
      const groupLabel = `${conn.name} · 自带联网（本公司 · ${wsModels.length} 个可选）`;
      for (const modelId of wsModels) {
        const existingChat = enterpriseItems.find(
          (m) => m.connectionId === conn.id && m.purposeScope === 'chat' && m.defaultModel === modelId,
        );
        const value = existingChat
          ? `native_model:${existingChat.id}`
          : `native_sel:${conn.id}::${modelId}`;
        opts.push({
          value,
          label: modelId,
          group: groupLabel,
          keywords: `${conn.name} ${conn.vendor} ${modelId} 联网 搜索`,
          leading: <ProviderLogo vendor={conn.vendor} compact />,
        });
      }
    }

    // Platform open native-search-capable models (only already materialized rows).
    for (const cand of webSearchCatalog?.nativeCandidates ?? []) {
      if (cand.scope !== 'platform' || !cand.providerId) continue;
      opts.push({
        value: `native_model:${cand.providerId}`,
        label: `${cand.providerName} · ${cand.model}（平台）`,
        group: '平台供应商自带联网',
        keywords: `${cand.providerName} ${cand.vendor} ${cand.model} 平台`,
        leading: <ProviderLogo vendor={cand.vendor} compact />,
      });
    }

    opts.push({ value: 'disabled', label: '关闭联网搜索', group: '策略', keywords: 'disabled 关闭 禁用' });
    return opts;
  })();

  const nativeSearchConns = enabledEnterpriseConns.filter(
    (c) => c.hasApiKey && isNativeWebSearchVendorClient(c.vendor),
  );

  function buildCustomWebSearchOptions(query: string): ModelSelectOption[] {
    const clean = query.trim();
    if (!clean || nativeSearchConns.length === 0) return [];
    return nativeSearchConns.map((conn) => ({
      value: `native_sel:${conn.id}::${clean}`,
      label: `直接使用「${clean}」（经由 ${conn.name}）`,
      group: '手动输入自定义联网模型 ID',
      keywords: `${conn.name} ${clean}`,
      leading: <ProviderLogo vendor={conn.vendor} compact />,
    }));
  }

  function describeWebSearchSelectedLabel(value: string): string | undefined {
    if (value.startsWith('native_sel:')) {
      const rest = value.slice('native_sel:'.length);
      const sep = rest.indexOf('::');
      if (sep > 0) {
        const connId = rest.slice(0, sep);
        const model = rest.slice(sep + 2);
        const conn = enterpriseConnections.find((c) => c.id === connId);
        return `${model}（${conn?.name ?? '本公司供应商'}）`;
      }
    }
    if (value.startsWith('native_model:')) {
      const id = value.slice('native_model:'.length);
      const item = allItems.find((i) => i.id === id);
      if (item) {
        return `${item.defaultModel}（${item.connectionName || item.name}）`;
      }
    }
    return undefined;
  }

  const isDraftWebSearchInvalid = Boolean(draftWebSearch === savedWebSearchEncoded && wsInvalid);
  const webSearchSourceHint = isDraftWebSearchInvalid
    ? wsSetting?.invalidReason || '原指定的联网搜索源已停用或被删除，请重选'
    : draftWebSearch === 'disabled'
      ? '已关闭联网搜索 · 任何对话与 AI 员工均不会发起全网检索'
      : draftWebSearch === 'auto'
        ? wsSetting?.resolved?.kind === 'provider'
          ? `自动路由 → ${wsSetting.resolved.name}（${wsSetting.resolved.scope === 'enterprise' ? '公司独立源' : '平台独立源'}）`
          : wsSetting?.resolved?.kind === 'native_model'
            ? `自动路由 → ${wsSetting.resolved.name} · ${wsSetting.resolved.model}（免额外 Key）`
            : '自动路由 · 尚未配置独立搜索源或可用自带联网供应商'
        : draftWebSearch.startsWith('provider:')
          ? '已显式锁定独立搜索源 · 失效时拒绝静默切换计费来源'
          : '已显式锁定供应商自带联网 · 失效时拒绝静默切换计费来源';

  const tabs: ToolPageTabItem[] = [
    {
      id: 'defaults',
      label: '默认模型',
      alertCount: (defaults?.invalidPurposes.length ?? 0) + (wsInvalid ? 1 : 0),
    },
    {
      id: 'connections',
      label: '模型供应商',
      count: enterpriseConnections.length + platformConnections.length,
    },
    {
      id: 'web-search',
      label: '联网搜索源',
      count: wsProviderCount,
    },
  ];

  const headerActions =
    tab === 'defaults' ? (
      <>
        {isDirty && (
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-ghost"
            onClick={() => {
              if (!defaults) return;
              setDraftMode(defaults.mode);
              setDraftChoices(choicesToDrafts(defaults.choices));
              setDraftWebSearch(savedWebSearchEncoded);
              setDefaultsNotice(null);
            }}
          >
            取消更改
          </button>
        )}
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          disabled={savingDefaults || !isDirty}
          onClick={() => void handleSaveDefaults()}
        >
          {savingDefaults ? '保存中…' : '保存默认模型'}
        </button>
      </>
    ) : tab === 'connections' ? (
      <button
        type="button"
        className="ui-btn ui-btn-primary"
        onClick={() => {
          setEditingConn(null);
          setFormOpen(true);
        }}
      >
        <Plus size={14} /> 添加供应商
      </button>
    ) : null;

  return (
    <ToolPageShell
      title="公司模型"
      subtitle={`先在「模型供应商」配置一次 API Key，再回到「默认模型」按能力搜索选型（覆盖 6 类模型 + 联网搜索）。`}
      tabs={tabs}
      activeTab={tab}
      onTabChange={(id) => setTab(id as SettingsTab)}
      tabsLabel="公司模型池管理分组"
      actions={headerActions}
    >
      <div className="model-settings">
        {tab === 'defaults' ? (
          <div className="stack-lg">
            <div className="model-mode-bar" role="group" aria-label="公司默认模型策略">
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={draftMode === opt.value}
                  disabled={opt.value === 'enterprise' && enabledEnterpriseConns.length === 0}
                  onClick={() => selectMode(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <p className="model-settings-hint">
              每项能力都可以直接搜索已添加供应商下的模型，也支持直接输入新发布的模型 ID（仅本公司供应商）。
              {enabledEnterpriseConns.length === 0 && (
                <>
                  {' '}
                  还没有添加本公司供应商？
                  <button
                    type="button"
                    className="ui-btn ui-btn-ghost ui-btn-sm"
                    style={{ marginLeft: 4, verticalAlign: 'middle' }}
                    onClick={() => {
                      setTab('connections');
                      setEditingConn(null);
                      setFormOpen(true);
                    }}
                  >
                    立即添加供应商
                  </button>
                </>
              )}
            </p>

            {((defaults && defaults.invalidPurposes.length > 0) || wsInvalid) && (
              <div className="model-default-warning" role="alert">
                检测到已绑定的默认配置或其所属供应商已停用（
                {[
                  ...(defaults?.invalidPurposes.map((p) => PURPOSE_META.find((m) => m.key === p)?.label ?? p) ?? []),
                  ...(wsInvalid ? ['联网搜索'] : []),
                ].join('、')}
                ）。为避免静默切换计费来源，请重新选择并保存。
              </div>
            )}

            <ul className="model-settings-card">
              {PURPOSE_META.map(({ key, label, hint, Icon }) => {
                const draftVal = draftChoices[key];
                const isInvalid =
                  draftVal.kind === 'provider' &&
                  !(defaults?.candidates[key] ?? []).includes(draftVal.providerId);
                const resolvedId =
                  draftVal.kind === 'provider'
                    ? draftVal.providerId
                    : draftVal.kind === 'inherit'
                      ? (defaults?.inherited[key] ?? null)
                      : null;
                const resolvedItem = resolvedId ? allItems.find((i) => i.id === resolvedId) : undefined;
                const sourceHint = isInvalid
                  ? '原绑定模型或其所属供应商已停用，请重选'
                  : draftVal.kind === 'selection'
                    ? `保存后将自动从本公司供应商启用此模型 · ${hint}`
                    : resolvedItem
                      ? `${resolvedItem.scope === 'enterprise' ? '本公司供应商' : '平台共享兜底'} · ${hint}`
                      : `未设置可用默认 · ${hint}`;

                return (
                  <li key={key} className="model-choice-row" data-invalid={isInvalid ? 'true' : undefined}>
                    <div className="model-choice-label">
                      <Icon size={18} />
                      <strong>{label}</strong>
                      <span>{sourceHint}</span>
                    </div>
                    <div className="model-choice-field">
                      <ModelSelect
                        searchable
                        searchPlaceholder={`搜索${label}模型 ID 或供应商…`}
                        value={encodeDraftValue(draftVal)}
                        selectedLabel={describeDraftLabel(draftVal)}
                        options={buildOptionsForPurpose(key)}
                        getCustomOptions={buildCustomOptionsForPurpose}
                        ariaLabel={`选择${label}默认模型`}
                        ariaInvalid={isInvalid}
                        onChange={(nextRaw) => {
                          setDefaultsNotice(null);
                          setDraftMode('custom');
                          setDraftChoices((prev) => ({
                            ...prev,
                            [key]: decodeDraftValue(nextRaw),
                          }));
                        }}
                      />
                    </div>
                  </li>
                );
              })}

              <li className="model-choice-row" data-invalid={isDraftWebSearchInvalid ? 'true' : undefined}>
                <div className="model-choice-label">
                  <Globe size={18} />
                  <strong>联网搜索</strong>
                  <span>{webSearchSourceHint}</span>
                </div>
                <div className="model-choice-field">
                  <ModelSelect
                    searchable
                    searchPlaceholder="搜索独立搜索源或支持联网的模型 ID…"
                    value={draftWebSearch}
                    selectedLabel={describeWebSearchSelectedLabel(draftWebSearch)}
                    options={webSearchOptions}
                    getCustomOptions={buildCustomWebSearchOptions}
                    ariaLabel="选择联网搜索默认路由"
                    ariaInvalid={isDraftWebSearchInvalid}
                    onChange={(nextValue) => {
                      setDefaultsNotice(null);
                      setDraftWebSearch(nextValue);
                    }}
                  />
                </div>
              </li>
            </ul>

            {defaultsNotice && (
              <div className="model-save-line">
                <span
                  role="status"
                  style={{
                    color: defaultsNotice.kind === 'error' ? 'var(--status-danger)' : 'var(--status-success, #0f7b6b)',
                  }}
                >
                  {defaultsNotice.kind === 'success' && <Check size={14} />}
                  {defaultsNotice.text}
                </span>
              </div>
            )}
          </div>
        ) : tab === 'connections' ? (
          <div className="stack-lg">
            <p className="model-settings-hint">
              每个供应商只需填写一次 API Key（加密托管在独立 <code className="mono">model-gateway</code> 进程）。更换 Key 或停用供应商会同步生效到其下所有模型。
            </p>

            {formOpen && (
              <ConnectionForm
                scope="enterprise"
                enterpriseId={enterprise.id}
                vendors={vendors}
                editing={editingConn}
                onCancel={() => {
                  setFormOpen(false);
                  setEditingConn(null);
                }}
                onSaved={async (msg) => {
                  setFormOpen(false);
                  setEditingConn(null);
                  notify(msg, 'success');
                  await loadAll();
                  onChanged?.();
                }}
              />
            )}

            <div className="stack" style={{ gap: 10 }}>
              <div className="model-section-header">
                <h2 className="model-section-title">本公司供应商（{enterpriseConnections.length}）</h2>
              </div>
              {enterpriseConnections.length === 0 ? (
                <ToolEmptyState
                  icon={<Cpu size={28} />}
                  title="还没有添加本公司供应商"
                  description="只需添加一次供应商 API Key（如通义千问、DeepSeek、OpenAI），即可回到「默认模型」按 7 项能力搜索选型。"
                  action={
                    <button
                      type="button"
                      className="ui-btn ui-btn-primary ui-btn-sm"
                      onClick={() => {
                        setEditingConn(null);
                        setFormOpen(true);
                      }}
                    >
                      <Plus size={14} /> 添加第一个供应商
                    </button>
                  }
                />
              ) : (
                <ConnectionList
                  connections={enterpriseConnections}
                  models={enterpriseItems}
                  vendors={vendors}
                  testingId={testingId}
                  syncingId={syncingId}
                  onTest={(conn) => void handleTestConnection(conn)}
                  onSyncModels={(conn) => void handleSyncModels(conn)}
                  onEdit={(conn) => {
                    setEditingConn(conn);
                    setFormOpen(true);
                  }}
                  onToggle={(conn) => void handleToggleConnection(conn)}
                  onDelete={(conn) => void handleDeleteConnection(conn)}
                  onUpdateModelPricing={handleUpdateChildPricing}
                  onUpdateModelReasoning={handleUpdateChildReasoning}
                />
              )}
            </div>

            <div className="stack" style={{ gap: 10 }}>
              <div className="model-section-header">
                <h2 className="model-section-title">平台共享供应商（只读 · {platformConnections.length}）</h2>
                <span className="muted" style={{ fontSize: 12 }}>平台密钥受严格隔离保护，成员不可见</span>
              </div>
              {platformConnections.length === 0 ? (
                <div className="ui-card muted" style={{ fontSize: 13 }}>
                  平台管理员暂未开放共享供应商。
                </div>
              ) : (
                <ConnectionList
                  connections={platformConnections}
                  models={platformItems}
                  vendors={vendors}
                  readOnly
                />
              )}
            </div>
          </div>
        ) : (
          <WebSearchSettingsPanel
            mode="enterprise"
            enterpriseId={enterprise.id}
            enterpriseName={enterprise.name}
            canManage={canManageModels}
            onChanged={() => void loadAll(true)}
          />
        )}
      </div>
    </ToolPageShell>
  );
}
