import {
  Activity,
  CheckCircle2,
  Edit3,
  Globe,
  Lock,
  Plus,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  apiRequest,
  type WebSearchCatalogResponse,
  type WebSearchDefaultSetting,
  type WebSearchNativeFallbackInfo,
  type WebSearchProviderRecord,
  type WebSearchTestResult,
  type WebSearchVendor,
  type WebSearchVendorPreset,
} from '../../api/client';
import { CardGridSkeleton } from '../AppLoading';
import { useToast } from '../ToastProvider';
import { ToolEmptyState } from '../ToolPageShell';
import { ModelSelect, type ModelSelectOption } from './ModelSelect';

export type WebSearchPanelProps =
  | {
      mode: 'enterprise';
      enterpriseId: string;
      enterpriseName: string;
      canManage: boolean;
      createSignal?: number;
      onChanged?: () => void;
    }
  | {
      mode: 'admin';
      createSignal?: number;
      onChanged?: () => void;
    };

const REGION_LABELS: Record<WebSearchVendorPreset['region'], string> = {
  cn: '国内直连',
  global: '全球',
  local: '本地测试',
};

interface FormState {
  vendor: WebSearchVendor;
  name: string;
  baseUrl: string;
  apiKey: string;
  defaultMaxResults: string;
  monthlyQuota: string;
  isDefault: boolean;
}

export function WebSearchSettingsPanel(props: WebSearchPanelProps) {
  const { notify } = useToast();
  const isAdmin = props.mode === 'admin';
  const canManage = isAdmin ? true : props.canManage;
  const enterpriseId = props.mode === 'enterprise' ? props.enterpriseId : null;

  const [loading, setLoading] = useState(true);
  const [vendors, setVendors] = useState<WebSearchVendorPreset[]>([]);
  const [enterpriseItems, setEnterpriseItems] = useState<WebSearchProviderRecord[]>([]);
  const [platformItems, setPlatformItems] = useState<WebSearchProviderRecord[]>([]);
  const [effectiveProviderId, setEffectiveProviderId] = useState<string | null>(null);
  const [nativeFallback, setNativeFallback] = useState<WebSearchNativeFallbackInfo | null>(null);
  const [defaultSetting, setDefaultSetting] = useState<WebSearchDefaultSetting | null>(null);
  const [monthlyUsed, setMonthlyUsed] = useState(0);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<WebSearchProviderRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, WebSearchTestResult>>({});
  const [form, setForm] = useState<FormState>({
    vendor: 'bocha',
    name: '博查 Bocha',
    baseUrl: 'https://api.bochaai.com/v1/web-search',
    apiKey: '',
    defaultMaxResults: '5',
    monthlyQuota: '',
    isDefault: true,
  });

  const basePath = isAdmin
    ? '/api/admin/web-search/providers'
    : `/api/enterprises/${enterpriseId}/web-search/providers`;

  async function loadAll() {
    setLoading(true);
    try {
      if (isAdmin) {
        const res = await apiRequest<{
          vendors: WebSearchVendorPreset[];
          providers: WebSearchProviderRecord[];
        }>('/api/admin/web-search/providers');
        setVendors(res.vendors);
        setPlatformItems(res.providers);
        setEnterpriseItems([]);
        const active = res.providers.find((p) => p.enabled && p.isDefault) ?? res.providers.find((p) => p.enabled);
        setEffectiveProviderId(active?.id ?? null);
        setNativeFallback(null);
        setDefaultSetting(null);
        setMonthlyUsed(res.providers.reduce((sum, p) => sum + p.monthlyUsed, 0));
      } else {
        const res = await apiRequest<WebSearchCatalogResponse>(
          `/api/enterprises/${enterpriseId}/web-search/catalog`,
        );
        setVendors(res.vendors);
        setEnterpriseItems(res.enterprise);
        setPlatformItems(res.platform);
        setEffectiveProviderId(res.effectiveProviderId);
        setNativeFallback(res.nativeFallback ?? null);
        setDefaultSetting(res.defaultSetting ?? null);
        setMonthlyUsed(res.monthlyUsed);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载联网搜索配置失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, [isAdmin, enterpriseId]);

  useEffect(() => {
    if (props.createSignal && canManage) {
      openCreateForm();
    }
  }, [props.createSignal]);

  function findPreset(vendor: WebSearchVendor): WebSearchVendorPreset | undefined {
    return vendors.find((v) => v.vendor === vendor);
  }

  function openCreateForm(presetVendor?: WebSearchVendor) {
    const targetVendor = presetVendor ?? vendors[0]?.vendor ?? 'bocha';
    const preset = findPreset(targetVendor);
    setEditing(null);
    setForm({
      vendor: targetVendor,
      name: preset?.label ?? targetVendor,
      baseUrl: preset?.defaultBaseUrl ?? '',
      apiKey: '',
      defaultMaxResults: '5',
      monthlyQuota: '',
      isDefault: isAdmin ? platformItems.length === 0 : enterpriseItems.length === 0,
    });
    setFormOpen(true);
  }

  function openEditForm(item: WebSearchProviderRecord) {
    setEditing(item);
    setForm({
      vendor: item.vendor,
      name: item.name,
      baseUrl: item.baseUrl,
      apiKey: '',
      defaultMaxResults: String(item.defaultMaxResults),
      monthlyQuota: item.monthlyQuota === null ? '' : String(item.monthlyQuota),
      isDefault: item.isDefault,
    });
    setFormOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const maxResultsNum = Math.min(10, Math.max(1, Number.parseInt(form.defaultMaxResults, 10) || 5));
    const trimmedQuota = form.monthlyQuota.trim();
    const monthlyQuota =
      trimmedQuota === '' ? null : Math.max(0, Number.parseInt(trimmedQuota, 10) || 0);

    setSaving(true);
    try {
      if (editing) {
        await apiRequest(`${basePath}/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: form.name.trim(),
            baseUrl: form.baseUrl.trim() || undefined,
            apiKey: form.apiKey.trim() || undefined,
            defaultMaxResults: maxResultsNum,
            monthlyQuota,
            isDefault: form.isDefault,
          }),
        });
        notify(`已更新搜索源「${form.name.trim()}」`, 'success');
      } else {
        await apiRequest(basePath, {
          method: 'POST',
          body: JSON.stringify({
            vendor: form.vendor,
            name: form.name.trim(),
            baseUrl: form.baseUrl.trim() || undefined,
            apiKey: form.apiKey.trim() || undefined,
            defaultMaxResults: maxResultsNum,
            monthlyQuota,
            isDefault: form.isDefault,
          }),
        });
        notify(`已添加搜索源「${form.name.trim()}」`, 'success');
      }
      setFormOpen(false);
      setEditing(null);
      await loadAll();
      props.onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存搜索源失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(item: WebSearchProviderRecord) {
    setTestingId(item.id);
    try {
      const res = await apiRequest<WebSearchTestResult>(`${basePath}/${item.id}/test`, {
        method: 'POST',
        body: JSON.stringify({ query: 'AI agent 协作工具' }),
      });
      setTestResults((prev) => ({ ...prev, [item.id]: res }));
      notify(
        res.ok
          ? `${item.name}：${res.message}（${res.latencyMs}ms）`
          : `${item.name}：${res.message}`,
        res.ok ? 'success' : 'error',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '测试搜索源失败', 'error');
    } finally {
      setTestingId(null);
    }
  }

  async function handleToggleEnabled(item: WebSearchProviderRecord) {
    try {
      await apiRequest(`${basePath}/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !item.enabled }),
      });
      notify(item.enabled ? `已停用「${item.name}」` : `已启用「${item.name}」`, 'success');
      await loadAll();
      props.onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '切换状态失败', 'error');
    }
  }

  async function handleSetDefault(item: WebSearchProviderRecord) {
    try {
      await apiRequest(`${basePath}/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isDefault: true, enabled: true }),
      });
      notify(`已将「${item.name}」设为默认搜索源`, 'success');
      await loadAll();
      props.onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '设置默认失败', 'error');
    }
  }

  async function handleDelete(item: WebSearchProviderRecord) {
    try {
      await apiRequest(`${basePath}/${item.id}`, { method: 'DELETE' });
      notify(`已删除搜索源「${item.name}」`, 'success');
      await loadAll();
      props.onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除搜索源失败', 'error');
    }
  }

  if (loading) {
    return <CardGridSkeleton count={2} columns={2} label="正在加载联网搜索配置…" />;
  }

  const allItems = isAdmin ? platformItems : [...enterpriseItems, ...platformItems];
  const effectiveItem = effectiveProviderId
    ? allItems.find((item) => item.id === effectiveProviderId) ?? null
    : null;
  const activePreset = findPreset(form.vendor);
  const vendorOptions: ModelSelectOption[] = vendors.map((v) => ({
    value: v.vendor,
    label: `${v.label} · ${REGION_LABELS[v.region]}`,
  }));
  const maxResultOptions: ModelSelectOption[] = [3, 5, 8, 10].map((n) => ({
    value: String(n),
    label: `默认返回 ${n} 条`,
  }));

  function renderCard(item: WebSearchProviderRecord, readonly: boolean) {
    const preset = findPreset(item.vendor);
    const isEffective = item.id === effectiveProviderId;
    const testRes = testResults[item.id];

    return (
      <div
        key={item.id}
        className="ui-card stack"
        style={{
          gap: 10,
          minWidth: 0,
          borderColor: isEffective ? 'color-mix(in srgb, var(--brand-primary) 45%, transparent)' : undefined,
        }}
      >
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ minWidth: 0, flex: '1 1 180px' }}>
            <div className="row-nowrap" style={{ gap: 6, flexWrap: 'wrap' }}>
              <Globe size={15} style={{ color: 'var(--brand-primary)', flexShrink: 0 }} />
              <strong style={{ fontSize: 'var(--text-body)', wordBreak: 'break-word' }}>{item.name}</strong>
              {isEffective && (
                <span className="ui-badge badge-active">
                  <CheckCircle2 size={11} /> 当前生效
                </span>
              )}
              {item.isDefault && !isEffective && (
                <span className="ui-badge badge-muted">作用域默认</span>
              )}
              {!item.enabled && <span className="ui-badge badge-danger">已停用</span>}
              {item.vendor === 'mock' && <span className="ui-badge badge-warn">仅测试</span>}
            </div>
            <div className="muted" style={{ fontSize: 'var(--text-caption)', marginTop: 4, wordBreak: 'break-all' }}>
              {preset?.label ?? item.vendor}
              {preset ? ` · ${REGION_LABELS[preset.region]}` : ''}
              {item.keyHint ? ` · Key ${item.keyHint}` : item.hasApiKey ? ' · 已托管加密密钥' : ' · 免密钥'}
            </div>
          </div>

          {!readonly && (
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="ui-btn ui-btn-xs ui-btn-ghost"
                disabled={testingId === item.id}
                onClick={() => void handleTest(item)}
              >
                <Activity size={13} /> {testingId === item.id ? '测试中…' : '测试'}
              </button>
              {!item.isDefault && (
                <button
                  type="button"
                  className="ui-btn ui-btn-xs ui-btn-ghost"
                  onClick={() => void handleSetDefault(item)}
                >
                  <Star size={13} /> 设为默认
                </button>
              )}
              <button
                type="button"
                className="ui-btn ui-btn-xs ui-btn-ghost"
                onClick={() => void handleToggleEnabled(item)}
              >
                {item.enabled ? '停用' : '启用'}
              </button>
              <button
                type="button"
                className="ui-btn ui-btn-xs ui-btn-ghost"
                onClick={() => openEditForm(item)}
              >
                <Edit3 size={13} /> 编辑
              </button>
              <button
                type="button"
                className="ui-btn ui-btn-xs ui-btn-ghost"
                style={{ color: 'var(--status-danger)' }}
                onClick={() => void handleDelete(item)}
              >
                <Trash2 size={13} /> 删除
              </button>
            </div>
          )}
        </div>

        <div className="row" style={{ gap: 16, flexWrap: 'wrap', fontSize: 'var(--text-caption)', color: 'var(--fg-secondary)' }}>
          <span className="mono" style={{ wordBreak: 'break-all' }}>{item.baseUrl}</span>
          <span>默认条数：{item.defaultMaxResults}</span>
          <span>
            本月调用：{item.monthlyUsed}
            {item.monthlyQuota !== null ? ` / ${item.monthlyQuota}` : '（不限）'}
          </span>
        </div>

        {testRes && (
          <div
            role="status"
            style={{
              fontSize: 'var(--text-caption)',
              padding: '8px 10px',
              borderRadius: 'var(--r-sm)',
              background: testRes.ok
                ? 'color-mix(in srgb, var(--status-success, #0f7b6b) 10%, transparent)'
                : 'var(--status-danger-soft)',
              color: testRes.ok ? 'var(--status-success, #0f7b6b)' : 'var(--status-danger)',
            }}
          >
            {testRes.message}
            {testRes.sampleTitle ? ` · 首条：${testRes.sampleTitle}` : ''}
          </div>
        )}
      </div>
    );
  }

  const resolvedTarget = defaultSetting?.resolved ?? null;
  const activeStatusText = isAdmin
    ? effectiveItem
      ? `${effectiveItem.name}（平台共享）`
      : '尚未配置'
    : defaultSetting?.invalid
      ? '绑定已失效（已阻止静默切换）'
      : resolvedTarget?.kind === 'disabled'
        ? '已在「默认模型」中关闭'
        : resolvedTarget?.kind === 'provider'
          ? `${resolvedTarget.name}（${resolvedTarget.scope === 'enterprise' ? '本公司' : '平台共享'}${defaultSetting?.mode === 'provider' ? ' · 已锁定' : ' · 自动'}）`
          : resolvedTarget?.kind === 'native_model'
            ? `${resolvedTarget.name} · ${resolvedTarget.model}（${defaultSetting?.mode === 'native_model' ? '已锁定自带联网' : '自动复用已配模型联网'}）`
            : effectiveItem
              ? `${effectiveItem.name}（${effectiveItem.scope === 'enterprise' ? '本公司' : '平台共享'}）`
              : nativeFallback
                ? `${nativeFallback.providerName} · ${nativeFallback.model}（自动复用已配模型联网）`
                : '尚未配置';

  return (
    <div className="stack-lg" style={{ minWidth: 0 }}>
      <div className="tp-stat-bar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="tp-stat-group" style={{ flexWrap: 'wrap' }}>
          <span className="tp-stat-item">
            当前生效 <strong>{activeStatusText}</strong>
          </span>
          {!isAdmin && !defaultSetting?.invalid && resolvedTarget?.kind === 'native_model' && (
            <span className="ui-badge badge-active">
              <CheckCircle2 size={11} /> 免额外 Key 已就绪
            </span>
          )}
          <span className="tp-stat-item">
            本月已检索 <strong>{monthlyUsed}</strong> 次
          </span>
        </div>
        {canManage ? (
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            onClick={() => openCreateForm()}
          >
            <Plus size={14} /> {isAdmin ? '添加平台搜索源' : '添加公司搜索源'}
          </button>
        ) : (
          <span className="ui-badge badge-muted">
            <Lock size={12} /> 只读视图
          </span>
        )}
      </div>

      {!isAdmin && defaultSetting?.invalid && (
        <div className="model-default-warning" role="alert">
          {defaultSetting.invalidReason || '原指定的默认联网搜索源已停用或被删除'}，系统已阻止静默切换计费来源；请前往「默认模型」重新选择。
        </div>
      )}

      <p className="model-settings-hint">
        在此管理独立搜索源 API Key；切换默认路由或关闭联网搜索请前往 <strong>「默认模型」</strong> 第 7 行「联网搜索」。
        密钥使用独立 AES-256-GCM 密文托管，绝不写入 DSH 容器；全网检索与网页抓取统一经过 SSRF 安全校验。
      </p>

      {!isAdmin && !defaultSetting?.invalid && resolvedTarget?.kind === 'native_model' && nativeFallback && (
        <div
          className="ui-card stack"
          style={{
            gap: 6,
            borderColor: 'color-mix(in srgb, var(--status-success, #0f7b6b) 35%, transparent)',
            background: 'color-mix(in srgb, var(--status-success, #0f7b6b) 6%, var(--bg-surface))',
          }}
        >
          <div className="row-nowrap" style={{ gap: 8, fontWeight: 600, fontSize: 'var(--text-support)' }}>
            <CheckCircle2 size={15} style={{ color: 'var(--status-success, #0f7b6b)', flexShrink: 0 }} />
            <span>已使用「免额外 Key 模型自带联网」</span>
          </div>
          <span className="muted" style={{ fontSize: 'var(--text-caption)', lineHeight: 1.6 }}>
            当前通过「{resolvedTarget.name}」的 <strong>{resolvedTarget.model}</strong> 执行联网检索——即使对话选择 DeepSeek 也能直接联网查竞品。
            如需更低成本或更可控的独立搜索配额，可随时在下方添加博查 Bocha / Tavily / Brave / Serper 并在「默认模型」切换。
          </span>
        </div>
      )}

      {formOpen && canManage && (
        <form
          className="ui-card stack"
          style={{ gap: 14, borderColor: 'color-mix(in srgb, var(--brand-primary) 38%, transparent)' }}
          onSubmit={(e) => void handleSubmit(e)}
        >
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 'var(--text-body)' }}>
              {editing ? `编辑搜索源 · ${editing.name}` : isAdmin ? '新增平台共享搜索源' : '新增公司联网搜索源'}
            </strong>
            <button
              type="button"
              className="ui-btn ui-btn-xs ui-btn-ghost"
              onClick={() => {
                setFormOpen(false);
                setEditing(null);
              }}
            >
              取消
            </button>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
              gap: 12,
            }}
          >
            <label className="stack" style={{ gap: 6, fontSize: 'var(--text-support)' }}>
              <span>搜索引擎厂商</span>
              <ModelSelect
                value={form.vendor}
                disabled={Boolean(editing)}
                options={vendorOptions}
                ariaLabel="选择搜索引擎厂商"
                onChange={(next) => {
                  const vendor = next as WebSearchVendor;
                  const preset = findPreset(vendor);
                  setForm((prev) => ({
                    ...prev,
                    vendor,
                    name: editing ? prev.name : preset?.label ?? vendor,
                    baseUrl: preset?.defaultBaseUrl ?? prev.baseUrl,
                  }));
                }}
              />
            </label>

            <label className="stack" style={{ gap: 6, fontSize: 'var(--text-support)' }}>
              <span>显示名称</span>
              <input
                type="text"
                className="ui-input"
                required
                maxLength={80}
                value={form.name}
                placeholder="如：博查主力搜索"
                onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
              />
            </label>

            <label className="stack" style={{ gap: 6, fontSize: 'var(--text-support)' }}>
              <span>默认返回条数</span>
              <ModelSelect
                value={form.defaultMaxResults}
                options={maxResultOptions}
                ariaLabel="选择默认返回条数"
                onChange={(next) => setForm((prev) => ({ ...prev, defaultMaxResults: next }))}
              />
            </label>

            <label className="stack" style={{ gap: 6, fontSize: 'var(--text-support)' }}>
              <span>月度调用配额（留空不限）</span>
              <input
                type="number"
                className="ui-input"
                min={0}
                max={1000000}
                value={form.monthlyQuota}
                placeholder="例如：1000"
                onChange={(e) => setForm((prev) => ({ ...prev, monthlyQuota: e.target.value }))}
              />
            </label>
          </div>

          <label className="stack" style={{ gap: 6, fontSize: 'var(--text-support)' }}>
            <span>接口端点（HTTPS）</span>
            <input
              type="text"
              className="ui-input mono"
              value={form.baseUrl}
              placeholder={activePreset?.defaultBaseUrl ?? 'https://...'}
              onChange={(e) => setForm((prev) => ({ ...prev, baseUrl: e.target.value }))}
            />
          </label>

          {activePreset?.requiresApiKey !== false && (
            <label className="stack" style={{ gap: 6, fontSize: 'var(--text-support)' }}>
              <span>API Key{editing ? '（留空则保留原密钥）' : ''}</span>
              <input
                type="password"
                className="ui-input mono"
                autoComplete="new-password"
                required={!editing}
                value={form.apiKey}
                placeholder={editing ? '输入新密钥以轮换，留空不变' : '粘贴厂商 API Key（仅加密落库）'}
                onChange={(e) => setForm((prev) => ({ ...prev, apiKey: e.target.value }))}
              />
            </label>
          )}

          {activePreset && (
            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
              {activePreset.description}
            </span>
          )}

          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <label className="row-nowrap" style={{ gap: 8, fontSize: 'var(--text-support)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={form.isDefault}
                onChange={(e) => setForm((prev) => ({ ...prev, isDefault: e.target.checked }))}
              />
              <span>设为当前作用域默认搜索源</span>
            </label>

            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                onClick={() => {
                  setFormOpen(false);
                  setEditing(null);
                }}
              >
                取消
              </button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={saving}>
                {saving ? '保存中…' : editing ? '保存修改' : '确认添加'}
              </button>
            </div>
          </div>
        </form>
      )}

      {!isAdmin && (
        <div className="stack" style={{ gap: 10 }}>
          <strong style={{ fontSize: 'var(--text-support)' }}>公司专属搜索源（{enterpriseItems.length}）</strong>
          {enterpriseItems.length === 0 ? (
            <ToolEmptyState
              icon={<Search size={24} />}
              title="尚未配置公司专属搜索源"
              description="推荐添加博查 Bocha（中文直连）、Tavily、Brave 或 Serper；未配置时自动继承平台共享默认搜索源。"
              action={
                canManage ? (
                  <button type="button" className="ui-btn ui-btn-sm ui-btn-primary" onClick={() => openCreateForm()}>
                    <Plus size={14} /> 添加公司搜索源
                  </button>
                ) : undefined
              }
            />
          ) : (
            <div className="stack" style={{ gap: 10 }}>
              {enterpriseItems.map((item) => renderCard(item, !canManage))}
            </div>
          )}
        </div>
      )}

      <div className="stack" style={{ gap: 10 }}>
        <strong style={{ fontSize: 'var(--text-support)' }}>
          {isAdmin ? `平台共享搜索源（${platformItems.length}）` : `平台共享兜底搜索源（${platformItems.length} · 只读）`}
        </strong>
        {platformItems.length === 0 ? (
          <ToolEmptyState
            icon={<Globe size={24} />}
            title={isAdmin ? '暂未配置平台共享搜索源' : '当前暂无开放的平台共享搜索源'}
            description={
              isAdmin
                ? '添加后全平台未单独配置搜索源的公司均可直接使用（支持配额与加密托管）。'
                : '可联系平台管理员在后台添加，或由本公司管理员在上方配置专属搜索源。'
            }
          />
        ) : (
          <div className="stack" style={{ gap: 10 }}>
            {platformItems.map((item) => renderCard(item, !isAdmin))}
          </div>
        )}
      </div>
    </div>
  );
}
