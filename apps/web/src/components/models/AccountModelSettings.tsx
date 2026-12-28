import {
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
  type AccountModelDefaultsResponse,
  type ModelDefaultMode,
  type ModelProviderRecord,
  type ModelPurpose,
  type ModelVendor,
  type VendorPresetRecord,
} from '../../api/client';
import { CardGridSkeleton } from '../AppLoading';
import { useToast } from '../ToastProvider';
import { ModelForm } from './ModelForm';
import { ModelProviderGroups } from './ModelProviderGroups';
import { ModelSelect, type ModelSelectOption } from './ModelSelect';
import { ProviderLogo, regionLabel, vendorName } from './ProviderLogo';

type SettingsTab = 'defaults' | 'personal' | 'platform';

const PURPOSE_META: Array<{
  key: ModelPurpose;
  label: string;
  hint: string;
  Icon: typeof MessageSquare;
}> = [
  { key: 'chat', label: '日常对话', hint: '用于 AI 公司通用文案与指令执行', Icon: MessageSquare },
  { key: 'reasoning', label: '深度推理', hint: '用于经营复盘、研究分析与复杂决策', Icon: Brain },
  { key: 'vision', label: '图片理解', hint: '用于素材识别与视觉内容核对', Icon: ScanEye },
  { key: 'image', label: '图片生成', hint: '用于为推广内容与落地页生成封面配图', Icon: ImageIcon },
  { key: 'video', label: '视频生成', hint: '仅登记视频型号，当前版本不触发生成', Icon: Clapperboard },
];

const EMPTY_CHOICES: Record<ModelPurpose, string | null> = {
  chat: null,
  reasoning: null,
  vision: null,
  image: null,
  video: null,
  audio: null,
};

const MODE_OPTIONS: Array<{ value: ModelDefaultMode | 'personal'; label: string }> = [
  { value: 'platform', label: '全部跟随平台默认' },
  { value: 'personal', label: '优先使用我的模型' },
  { value: 'custom', label: '自定义配置' },
];

function formatOptionLabel(item: ModelProviderRecord, vendors: VendorPresetRecord[]): string {
  const parts = [item.name, vendorName(vendors, item.vendor)];
  const site = regionLabel(item.vendor, item.region);
  if (site) parts.push(site);
  if (item.scope === 'personal' && item.keyHint) parts.push(item.keyHint);
  return parts.join(' · ');
}

export function AccountModelSettings({ onChanged }: { onChanged?: () => void } = {}) {
  const { notify } = useToast();
  const [tab, setTab] = useState<SettingsTab>('defaults');
  const [loading, setLoading] = useState(true);
  const [vendors, setVendors] = useState<VendorPresetRecord[]>([]);
  const [personalItems, setPersonalItems] = useState<ModelProviderRecord[]>([]);
  const [platformItems, setPlatformItems] = useState<ModelProviderRecord[]>([]);
  const [defaults, setDefaults] = useState<AccountModelDefaultsResponse | null>(null);

  const [draftMode, setDraftMode] = useState<ModelDefaultMode | 'personal'>('platform');
  const [draftChoices, setDraftChoices] = useState<Record<ModelPurpose, string | null>>({ ...EMPTY_CHOICES });
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [defaultsNotice, setDefaultsNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ModelProviderRecord | null>(null);
  const [formVendor, setFormVendor] = useState<ModelVendor | undefined>(undefined);
  const [testingId, setTestingId] = useState<string | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const [catalogRes, defaultsRes] = await Promise.all([
        apiRequest<{
          vendors: VendorPresetRecord[];
          personal: ModelProviderRecord[];
          platform: ModelProviderRecord[];
        }>('/api/personal/models/providers'),
        apiRequest<AccountModelDefaultsResponse>('/api/personal/models/defaults'),
      ]);
      setVendors(catalogRes.vendors);
      setPersonalItems(catalogRes.personal);
      setPlatformItems(catalogRes.platform);
      setDefaults(defaultsRes);
      setDraftMode(defaultsRes.mode);
      setDraftChoices({ ...EMPTY_CHOICES, ...defaultsRes.choices });
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载模型配置失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  const isDirty = Boolean(
    defaults &&
      (draftMode !== defaults.mode ||
        PURPOSE_META.some((p) => draftChoices[p.key] !== (defaults.choices[p.key] ?? null))),
  );

  function selectMode(nextMode: ModelDefaultMode | 'personal') {
    if (!defaults) return;
    setDefaultsNotice(null);
    setDraftMode(nextMode);
    if (nextMode === 'platform') {
      setDraftChoices({ ...EMPTY_CHOICES });
    } else if (nextMode === 'personal') {
      setDraftChoices({ ...EMPTY_CHOICES, ...defaults.personal });
    }
  }

  function handleQuickSetDefault(item: ModelProviderRecord) {
    const purpose: ModelPurpose =
      item.purposeScope === 'video' ? 'video' : item.purposeScope === 'image' ? 'image' : 'chat';
    setDefaultsNotice(null);
    setDraftMode('custom');
    setDraftChoices((prev) => ({ ...prev, [purpose]: item.id }));
    setTab('defaults');
  }

  async function handleSaveDefaults() {
    if (!defaults) return;
    setSavingDefaults(true);
    setDefaultsNotice(null);
    try {
      const updated = await apiRequest<AccountModelDefaultsResponse>('/api/personal/models/defaults', {
        method: 'POST',
        body: JSON.stringify({
          version: defaults.version,
          mode: draftMode,
          choices: draftChoices,
        }),
      });
      setDefaults(updated);
      setDraftMode(updated.mode);
      setDraftChoices({ ...EMPTY_CHOICES, ...updated.choices });
      setDefaultsNotice({ kind: 'success', text: '默认模型已保存，将在名下所有 AI 公司生效' });
      notify('默认模型已保存', 'success');
      onChanged?.();
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存默认模型失败';
      setDefaultsNotice({ kind: 'error', text: message });
      notify(message, 'error');
    } finally {
      setSavingDefaults(false);
    }
  }

  async function handleTest(item: ModelProviderRecord) {
    setTestingId(item.id);
    try {
      const res = await apiRequest<{ ok: boolean; latencyMs: number; message: string }>(
        `/api/personal/models/providers/${item.id}/test`,
        { method: 'POST' },
      );
      notify(`${item.name}：${res.message}（${res.latencyMs}ms）`, res.ok ? 'success' : 'error');
    } catch (err) {
      notify(err instanceof Error ? err.message : '连通性测试失败', 'error');
    } finally {
      setTestingId(null);
    }
  }

  async function handleToggle(item: ModelProviderRecord) {
    try {
      await apiRequest(`/api/personal/models/providers/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !item.enabled }),
      });
      notify(item.enabled ? '已停用该模型' : '已启用该模型', 'success');
      await loadAll();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新状态失败', 'error');
    }
  }

  async function handleDelete(item: ModelProviderRecord) {
    try {
      await apiRequest(`/api/personal/models/providers/${item.id}`, { method: 'DELETE' });
      notify(`已删除 ${item.name}`, 'success');
      await loadAll();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除失败', 'error');
    }
  }

  const allItems = defaults?.items ?? [...personalItems, ...platformItems];
  const hasAnyPersonalEnabled = Boolean(
    defaults?.personal.chat || defaults?.personal.image || defaults?.personal.video,
  );

  function buildOptionsForPurpose(purpose: ModelPurpose): ModelSelectOption[] {
    const candidateIds = defaults?.candidates[purpose] ?? [];
    const inheritedId = defaults?.inherited[purpose] ?? null;
    const inheritedItem = inheritedId ? allItems.find((m) => m.id === inheritedId) : undefined;
    const options: ModelSelectOption[] = [
      {
        value: '',
        label: inheritedItem ? `跟随平台 · ${inheritedItem.name}` : '跟随平台 · 暂无可用默认',
        leading: inheritedItem ? <ProviderLogo vendor={inheritedItem.vendor} compact /> : undefined,
      },
    ];
    for (const item of allItems) {
      if (item.scope !== 'personal' || !candidateIds.includes(item.id)) continue;
      options.push({
        value: item.id,
        label: formatOptionLabel(item, vendors),
        group: '我的模型',
        leading: <ProviderLogo vendor={item.vendor} compact />,
      });
    }
    for (const item of allItems) {
      if (item.scope !== 'platform' || !candidateIds.includes(item.id)) continue;
      options.push({
        value: item.id,
        label: formatOptionLabel(item, vendors),
        group: '平台模型',
        leading: <ProviderLogo vendor={item.vendor} compact />,
      });
    }
    return options;
  }

  return (
    <div className="model-settings">
      <div className="model-settings-tabs" role="tablist" aria-label="模型管理标签">
        <button type="button" role="tab" aria-selected={tab === 'defaults'} onClick={() => setTab('defaults')}>
          默认模型
        </button>
        <button type="button" role="tab" aria-selected={tab === 'personal'} onClick={() => setTab('personal')}>
          我的模型（{personalItems.length}）
        </button>
        <button type="button" role="tab" aria-selected={tab === 'platform'} onClick={() => setTab('platform')}>
          平台模型（{platformItems.length}）
        </button>
      </div>

      {loading ? (
        <CardGridSkeleton count={2} columns={2} label="正在加载账号级模型配置…" />
      ) : tab === 'defaults' ? (
        <div className="stack-lg">
          <div className="model-mode-bar" role="group" aria-label="默认模型策略">
            {MODE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={draftMode === opt.value}
                disabled={opt.value === 'personal' && !hasAnyPersonalEnabled}
                onClick={() => selectMode(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <p className="model-settings-hint">
            以下配置按<strong>当前登录账号全局保存</strong>，自动适用于你名下所有 AI 公司。个人密钥由供应商计费，平台模型使用平台额度。
          </p>

          {defaults && defaults.invalidPurposes.length > 0 && (
            <div className="model-default-warning" role="alert">
              检测到已绑定的模型已停用或不可用（
              {defaults.invalidPurposes.map((p) => PURPOSE_META.find((m) => m.key === p)?.label ?? p).join('、')}
              ）。为避免意外切换计费来源，请重新选择并保存。
            </div>
          )}

          <ul className="model-settings-card">
            {PURPOSE_META.map(({ key, label, hint, Icon }) => {
              const selectedId = draftChoices[key];
              const isInvalid = Boolean(
                selectedId && !(defaults?.candidates[key] ?? []).includes(selectedId),
              );
              const resolvedId = selectedId ?? defaults?.inherited[key] ?? null;
              const resolvedItem = resolvedId ? allItems.find((i) => i.id === resolvedId) : undefined;
              const sourceHint = isInvalid
                ? '原绑定模型已停用或不可用，请重选'
                : resolvedItem
                  ? `${resolvedItem.scope === 'personal' ? '个人密钥' : '平台用量'} · ${hint}`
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
                      value={selectedId ?? ''}
                      options={buildOptionsForPurpose(key)}
                      ariaLabel={`选择${label}默认模型`}
                      ariaInvalid={isInvalid}
                      onChange={(nextValue) => {
                        setDefaultsNotice(null);
                        setDraftMode('custom');
                        setDraftChoices((prev) => ({
                          ...prev,
                          [key]: nextValue === '' ? null : nextValue,
                        }));
                      }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="model-save-line">
            {defaultsNotice && (
              <span
                role="status"
                style={{
                  color: defaultsNotice.kind === 'error' ? 'var(--status-danger)' : 'var(--status-success, #0f7b6b)',
                }}
              >
                {defaultsNotice.kind === 'success' && <Check size={14} />}
                {defaultsNotice.text}
              </span>
            )}
            {isDirty && (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                onClick={() => {
                  if (!defaults) return;
                  setDraftMode(defaults.mode);
                  setDraftChoices({ ...EMPTY_CHOICES, ...defaults.choices });
                  setDefaultsNotice(null);
                }}
              >
                取消更改
              </button>
            )}
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={savingDefaults || !isDirty}
              onClick={() => void handleSaveDefaults()}
            >
              {savingDefaults ? '保存中…' : '保存默认模型'}
            </button>
          </div>
        </div>
      ) : tab === 'personal' ? (
        <div className="stack-lg">
          <div className="models-toolbar">
            <span className="muted" style={{ fontSize: 'var(--text-support)' }}>
              个人模型仅归属当前账号，密钥加密托管在独立 <code className="mono">model-gateway</code> 进程。
            </span>
            <div className="models-toolbar-actions">
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                onClick={() => {
                  setEditing(null);
                  setFormVendor('deepseek');
                  setFormOpen(true);
                }}
              >
                <Plus size={14} /> 添加模型
              </button>
            </div>
          </div>

          {formOpen && (
            <ModelForm
              scope="personal"
              vendors={vendors}
              editing={editing}
              initialVendor={formVendor}
              onCancel={() => {
                setFormOpen(false);
                setEditing(null);
              }}
              onSaved={async (msg) => {
                setFormOpen(false);
                setEditing(null);
                notify(msg, 'success');
                await loadAll();
                onChanged?.();
              }}
            />
          )}

          {personalItems.length === 0 && !formOpen ? (
            <div className="ui-card stack" style={{ alignItems: 'center', padding: '36px 20px', textAlign: 'center' }}>
              <Cpu size={28} className="muted" />
              <strong>尚未添加个人模型</strong>
              <span className="muted">
                可直接使用平台模型，或添加你自己的 DeepSeek / Qwen / OpenAI / Kimi / MiniMax / Gemini / synthetic_mock 密钥。
              </span>
            </div>
          ) : (
            <ModelProviderGroups
              mode="personal"
              vendors={vendors}
              items={personalItems}
              testingId={testingId}
              onAddForVendor={(v) => {
                setEditing(null);
                setFormVendor(v);
                setFormOpen(true);
              }}
              onEdit={(item) => {
                setEditing(item);
                setFormVendor(item.vendor);
                setFormOpen(true);
              }}
              onTest={(item) => void handleTest(item)}
              onSetDefault={handleQuickSetDefault}
              onToggleEnabled={(item) => void handleToggle(item)}
              onDelete={handleDelete}
            />
          )}
        </div>
      ) : (
        <div className="stack-lg">
          <p className="model-settings-hint">
            以下为管理后台统一开放的平台共享模型，仅供只读查看能力与单价依据；平台密钥不向普通账号暴露。未定价不代表免费。
          </p>
          {platformItems.length === 0 ? (
            <div className="ui-card stack" style={{ alignItems: 'center', padding: '36px 20px', textAlign: 'center' }}>
              <Cpu size={28} className="muted" />
              <strong>当前暂无开放的平台模型</strong>
              <span className="muted">可在「我的模型」添加个人密钥，或联系平台管理员在后台启用共享模型。</span>
            </div>
          ) : (
            <ModelProviderGroups
              mode="platform-readonly"
              vendors={vendors}
              items={platformItems}
              testingId={testingId}
              onSetDefault={handleQuickSetDefault}
            />
          )}
        </div>
      )}
    </div>
  );
}
