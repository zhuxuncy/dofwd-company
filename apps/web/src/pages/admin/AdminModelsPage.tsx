import {
  AudioLines,
  Brain,
  Check,
  Clapperboard,
  Cpu,
  Image as ImageIcon,
  MessageSquare,
  Plus,
  ScanEye,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  apiRequest,
  type AdminModelCatalogResponse,
  type ModelConnectionRecord,
  type ModelPricing,
  type ModelProviderRecord,
  type ModelPurpose,
  type ModelReasoningMode,
  type ModelVendor,
  type VendorPresetRecord,
} from '../../api/client';
import { CardGridSkeleton } from '../../components/AppLoading';
import { ConnectionForm } from '../../components/models/ConnectionForm';
import { ConnectionList } from '../../components/models/ConnectionList';
import { ModelSelect, type ModelSelectOption } from '../../components/models/ModelSelect';
import {
  buildDefaultsSubmitPayload,
  decodeDraftValue,
  draftEquals,
  draftFromChoiceId,
  encodeDraftValue,
  listClientCandidateModels,
  type PurposeDraftValue,
} from '../../components/models/model-selection';
import { ProviderLogo } from '../../components/models/ProviderLogo';
import { WebSearchSettingsPanel } from '../../components/models/WebSearchSettingsPanel';
import { useToast } from '../../components/ToastProvider';

type AdminTab = 'defaults' | 'connections' | 'web-search';

const PURPOSE_META: Array<{
  key: ModelPurpose;
  label: string;
  hint: string;
  Icon: typeof MessageSquare;
}> = [
  { key: 'chat', label: '平台默认对话', hint: '企业未指定时默认使用的日常对话模型', Icon: MessageSquare },
  { key: 'reasoning', label: '平台默认推理', hint: '企业未指定时默认使用的深度推理模型', Icon: Brain },
  { key: 'vision', label: '平台默认图片理解', hint: '企业未指定时默认使用的视觉理解模型', Icon: ScanEye },
  { key: 'image', label: '平台默认图片生成', hint: '企业未指定时默认使用的生图模型', Icon: ImageIcon },
  { key: 'video', label: '平台默认视频生成', hint: '企业未指定时默认使用的短视频生成模型', Icon: Clapperboard },
  { key: 'audio', label: '平台默认音频 / 语音', hint: '企业未指定时默认使用的 TTS / ASR 模型', Icon: AudioLines },
];

const EMPTY_DRAFTS: Record<ModelPurpose, PurposeDraftValue> = {
  chat: { kind: 'inherit' },
  reasoning: { kind: 'inherit' },
  vision: { kind: 'inherit' },
  image: { kind: 'inherit' },
  video: { kind: 'inherit' },
  audio: { kind: 'inherit' },
};

function defaultsToDrafts(
  defaults: AdminModelCatalogResponse['defaults'] | null,
): Record<ModelPurpose, PurposeDraftValue> {
  return {
    chat: draftFromChoiceId(defaults?.inherited.chat),
    reasoning: draftFromChoiceId(defaults?.inherited.reasoning),
    vision: draftFromChoiceId(defaults?.inherited.vision),
    image: draftFromChoiceId(defaults?.inherited.image),
    video: draftFromChoiceId(defaults?.inherited.video),
    audio: draftFromChoiceId(defaults?.inherited.audio),
  };
}

export function AdminModelsPage() {
  const { notify } = useToast();
  const [section, setSection] = useState<AdminTab>('defaults');
  const [vendors, setVendors] = useState<VendorPresetRecord[]>([]);
  const [curatedModels, setCuratedModels] = useState<Partial<Record<ModelVendor, string[]>>>({});
  const [connections, setConnections] = useState<ModelConnectionRecord[]>([]);
  const [providers, setProviders] = useState<ModelProviderRecord[]>([]);
  const [defaults, setDefaults] = useState<AdminModelCatalogResponse['defaults'] | null>(null);
  const [draftChoices, setDraftChoices] = useState<Record<ModelPurpose, PurposeDraftValue>>({ ...EMPTY_DRAFTS });
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [defaultsNotice, setDefaultsNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [loading, setLoading] = useState(true);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingConn, setEditingConn] = useState<ModelConnectionRecord | null>(null);

  async function loadCatalog() {
    setLoading(true);
    try {
      const res = await apiRequest<AdminModelCatalogResponse>('/api/admin/models/catalog');
      setVendors(res.vendors);
      setCuratedModels(res.curatedModels ?? {});
      setConnections(res.connections);
      setProviders(res.providers);
      setDefaults(res.defaults);
      setDraftChoices(defaultsToDrafts(res.defaults));
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载平台模型配置失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadCatalog();
  }, []);

  const savedDrafts = defaultsToDrafts(defaults);
  const isDirty = PURPOSE_META.some((p) => !draftEquals(draftChoices[p.key], savedDrafts[p.key]));
  const enabledConns = connections.filter((c) => c.enabled);

  async function handleSaveDefaults() {
    setSavingDefaults(true);
    setDefaultsNotice(null);
    try {
      const { choices, selections } = buildDefaultsSubmitPayload(draftChoices);
      await apiRequest('/api/admin/models/defaults', {
        method: 'PUT',
        body: JSON.stringify({ choices, selections }),
      });
      setDefaultsNotice({ kind: 'success', text: '平台默认模型已更新，所有跟随平台的企业立即生效' });
      notify('平台默认模型已保存', 'success');
      await loadCatalog();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存平台默认模型失败';
      setDefaultsNotice({ kind: 'error', text: msg });
      notify(msg, 'error');
    } finally {
      setSavingDefaults(false);
    }
  }

  async function handleTestConnection(conn: ModelConnectionRecord) {
    setTestingId(conn.id);
    try {
      const res = await apiRequest<{ ok: boolean; latencyMs: number; message: string }>(
        `/api/admin/models/connections/${conn.id}/test`,
        { method: 'POST' },
      );
      notify(`${conn.name}：${res.message}（${res.latencyMs}ms）`, res.ok ? 'success' : 'error');
      await loadCatalog();
    } catch (err) {
      notify(err instanceof Error ? err.message : '连通测试失败', 'error');
    } finally {
      setTestingId(null);
    }
  }

  async function handleSyncModels(conn: ModelConnectionRecord) {
    setSyncingId(conn.id);
    try {
      const res = await apiRequest<{ models: string[] }>(
        `/api/admin/models/connections/${conn.id}/sync-models`,
        { method: 'POST' },
      );
      notify(`已同步「${conn.name}」的 ${res.models.length} 个模型`, 'success');
      await loadCatalog();
    } catch (err) {
      notify(err instanceof Error ? err.message : '刷新模型列表失败', 'error');
    } finally {
      setSyncingId(null);
    }
  }

  async function handleToggleConnection(conn: ModelConnectionRecord) {
    try {
      await apiRequest(`/api/admin/models/connections/${conn.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !conn.enabled }),
      });
      notify(conn.enabled ? `已停用「${conn.name}」` : `已启用「${conn.name}」`, 'success');
      await loadCatalog();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新状态失败', 'error');
    }
  }

  async function handleDeleteConnection(conn: ModelConnectionRecord) {
    try {
      const res = await apiRequest<{ ok: boolean; mode?: 'hard_deleted' | 'soft_deleted' }>(
        `/api/admin/models/connections/${conn.id}`,
        { method: 'DELETE' },
      );
      notify(
        res.mode === 'soft_deleted'
          ? `已删除供应商「${conn.name}」并清除 API Key（历史消费账单已保留）`
          : `已删除供应商「${conn.name}」`,
        'success',
      );
      await loadCatalog();
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除失败', 'error');
    }
  }

  async function handleUpdateChildPricing(item: ModelProviderRecord, pricing: ModelPricing | null) {
    try {
      await apiRequest(`/api/admin/models/providers/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ pricingJson: pricing }),
      });
      notify(pricing ? `已更新「${item.defaultModel}」单价` : `已恢复「${item.defaultModel}」默认参考价`, 'success');
      await loadCatalog();
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存单价失败', 'error');
    }
  }

  async function handleUpdateChildReasoning(item: ModelProviderRecord, mode: ModelReasoningMode) {
    try {
      await apiRequest(`/api/admin/models/providers/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ reasoningMode: mode }),
      });
      notify(`已更新「${item.defaultModel}」推理模式`, 'success');
      await loadCatalog();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新推理模式失败', 'error');
    }
  }

  function buildOptionsForPurpose(purpose: ModelPurpose): ModelSelectOption[] {
    const options: ModelSelectOption[] = [
      { value: '', label: '未设置平台默认' },
    ];
    for (const conn of enabledConns) {
      const models = listClientCandidateModels(conn, providers, curatedModels, purpose);
      const groupLabel = `${conn.name}（${models.length} 个可选）`;
      for (const modelId of models) {
        const existing = providers.find(
          (p) => p.connectionId === conn.id && p.defaultModel === modelId,
        );
        const value = existing
          ? encodeDraftValue({ kind: 'provider', providerId: existing.id })
          : encodeDraftValue({ kind: 'selection', connectionId: conn.id, model: modelId });
        options.push({
          value,
          label: modelId,
          group: groupLabel,
          keywords: `${conn.name} ${conn.vendor} ${modelId}`,
          leading: <ProviderLogo vendor={conn.vendor} compact />,
        });
      }
    }
    return options;
  }

  function buildCustomOptions(query: string): ModelSelectOption[] {
    const clean = query.trim();
    if (!clean || enabledConns.length === 0) return [];
    return enabledConns.map((conn) => ({
      value: encodeDraftValue({ kind: 'selection', connectionId: conn.id, model: clean }),
      label: `直接使用「${clean}」（经由 ${conn.name}）`,
      group: '手动输入自定义模型 ID',
      keywords: `${conn.name} ${clean}`,
      leading: <ProviderLogo vendor={conn.vendor} compact />,
    }));
  }

  function describeDraftLabel(val: PurposeDraftValue): string | undefined {
    if (val.kind === 'selection') {
      const conn = connections.find((c) => c.id === val.connectionId);
      return `${val.model}（${conn?.name ?? '平台供应商'}）`;
    }
    if (val.kind === 'provider') {
      const item = providers.find((p) => p.id === val.providerId);
      if (item) return `${item.defaultModel}（${item.connectionName || item.name}）`;
    }
    return undefined;
  }

  return (
    <div className="stack-lg">
      <div className="models-toolbar">
        <div>
          <h1 style={{ margin: 0, fontSize: 'var(--text-display)', letterSpacing: '-0.02em' }}>模型网关</h1>
          <p className="secondary" style={{ margin: '4px 0 0' }}>
            先在「平台供应商」配置一次共享 API Key，再在「平台默认模型」按 6 类能力搜索选型。密钥由独立 <code className="mono">model-gateway</code> 加密托管，普通用户不可见密钥末位。
          </p>
        </div>
        <div className="models-toolbar-actions">
          {section === 'defaults' && (
            <>
              {isDirty && (
                <button
                  type="button"
                  className="ui-btn ui-btn-ghost ui-btn-sm"
                  onClick={() => {
                    setDraftChoices(defaultsToDrafts(defaults));
                    setDefaultsNotice(null);
                  }}
                >
                  取消更改
                </button>
              )}
              <button
                type="button"
                className="ui-btn ui-btn-primary ui-btn-sm"
                disabled={savingDefaults || !isDirty}
                onClick={() => void handleSaveDefaults()}
              >
                {savingDefaults ? '保存中…' : '保存平台默认'}
              </button>
            </>
          )}
          {section === 'connections' && (
            <button
              type="button"
              className="ui-btn ui-btn-primary ui-btn-sm"
              onClick={() => {
                setEditingConn(null);
                setFormOpen(true);
              }}
            >
              <Plus size={14} /> 添加平台供应商
            </button>
          )}
        </div>
      </div>

      <div className="model-settings-tabs" role="tablist" aria-label="平台模型管理分组">
        <button
          type="button"
          role="tab"
          aria-selected={section === 'defaults'}
          onClick={() => setSection('defaults')}
        >
          平台默认模型
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'connections'}
          onClick={() => setSection('connections')}
        >
          平台供应商（{connections.length}）
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'web-search'}
          onClick={() => setSection('web-search')}
        >
          联网搜索源
        </button>
      </div>

      {section === 'web-search' ? (
        <WebSearchSettingsPanel mode="admin" />
      ) : loading ? (
        <CardGridSkeleton count={3} columns={2} label="正在加载平台供应商与默认模型…" />
      ) : section === 'defaults' ? (
        <div className="stack-lg">
          <p className="model-settings-hint">
            以下 6 项为全平台共享默认能力；所有选择「跟随平台默认」的企业将自动继承这些配置。
            {enabledConns.length === 0 && (
              <>
                {' '}
                请先在
                <button
                  type="button"
                  className="ui-btn ui-btn-ghost ui-btn-sm"
                  style={{ marginInline: 4 }}
                  onClick={() => {
                    setSection('connections');
                    setEditingConn(null);
                    setFormOpen(true);
                  }}
                >
                  平台供应商
                </button>
                中添加至少一个供应商。
              </>
            )}
          </p>

          <ul className="model-settings-card">
            {PURPOSE_META.map(({ key, label, hint, Icon }) => {
              const draftVal = draftChoices[key];
              return (
                <li key={key} className="model-choice-row">
                  <div className="model-choice-label">
                    <Icon size={18} />
                    <strong>{label}</strong>
                    <span>{hint}</span>
                  </div>
                  <div className="model-choice-field">
                    <ModelSelect
                      searchable
                      searchPlaceholder={`搜索${label}模型 ID 或供应商…`}
                      value={encodeDraftValue(draftVal)}
                      selectedLabel={describeDraftLabel(draftVal)}
                      options={buildOptionsForPurpose(key)}
                      getCustomOptions={buildCustomOptions}
                      ariaLabel={`选择${label}`}
                      onChange={(raw) => {
                        setDefaultsNotice(null);
                        setDraftChoices((prev) => ({
                          ...prev,
                          [key]: decodeDraftValue(raw),
                        }));
                      }}
                    />
                  </div>
                </li>
              );
            })}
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
      ) : (
        <div className="stack-lg">
          {formOpen && (
            <ConnectionForm
              scope="platform"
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
                await loadCatalog();
              }}
            />
          )}

          {connections.length === 0 ? (
            <div className="ui-card stack" style={{ alignItems: 'center', padding: 36, textAlign: 'center', gap: 10 }}>
              <Cpu size={28} style={{ color: 'var(--fg-muted)' }} />
              <strong>尚未添加平台共享供应商</strong>
              <p className="muted" style={{ margin: 0, maxWidth: 420 }}>
                添加一次平台供应商 API Key 后，即可在「平台默认模型」中按 6 类能力统一分配默认模型，并支持展开调整单价。
              </p>
              <button
                type="button"
                className="ui-btn ui-btn-primary ui-btn-sm"
                onClick={() => {
                  setEditingConn(null);
                  setFormOpen(true);
                }}
              >
                <Plus size={14} /> 添加第一个平台供应商
              </button>
            </div>
          ) : (
            <ConnectionList
              connections={connections}
              models={providers}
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
      )}
    </div>
  );
}
