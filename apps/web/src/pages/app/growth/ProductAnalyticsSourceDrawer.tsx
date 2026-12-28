import { ClipboardCopy, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  apiRequest,
  type EnterpriseSummary,
  type ProductAnalyticsProvider,
  type ProductAnalyticsSourceCreatedResponse,
  type ProductAnalyticsSourceRecord,
} from '../../../api/client';
import { AppSelect } from '../../../components/AppSelect';
import { ConfirmModal } from '../../../components/ConfirmModal';
import { DetailDrawer } from '../../../components/DetailDrawer';
import { useToast } from '../../../components/ToastProvider';

const PROVIDER_LABELS: Record<ProductAnalyticsProvider, string> = {
  custom_webhook: '自研后台 Webhook（通用）',
  posthog: 'PostHog',
  umami: 'Umami',
  plausible: 'Plausible',
  ga4: 'Google Analytics 4',
};

function buildDeveloperHandoffMarkdown(params: {
  source: ProductAnalyticsSourceRecord;
  origin: string;
  webhookToken?: string;
  webhookSecret?: string;
}): string {
  const endpoint = `${params.origin}/api/webhooks/product-analytics/${params.source.id}`;
  const pingUrl = `${endpoint}/ping`;
  const tokenText = params.webhookToken || '<创建或轮换后显示的 webhookToken>';
  const secretText = params.webhookSecret || '<创建或轮换后显示的 webhookSecret>';

  return `# 产品运营数据 Webhook 对接说明（${params.source.name}）

## 1. 接口地址
- **推送地址（POST）**：\`${endpoint}\`
- **连通测试（GET）**：\`${pingUrl}\`

## 2. 认证方式（二选一）
- **推荐：HMAC-SHA256 签名**
  \`x-product-webhook-signature: sha256=<hex(HMAC_SHA256(webhookSecret, rawBody))>\`
  - HMAC Secret：\`${secretText}\`
- **或简单 Token 请求头**
  \`x-product-webhook-token: ${tokenText}\`

## 3. 重要特性
- **所有指标字段均为可选**：未上线的指标（如日活 DAU、留存）可留空，后续发版后直接补传即可自动生效。
- **同日多任务自动合并**：同一个 \`snapshotDate\`（\`YYYY-MM-DD\`）可分批推送（例如官网流量任务 + 产品增长任务），未传字段不会被覆盖清零；\`customMetrics\` 按键合并。
- **幂等去重**：可选传 \`submissionId\`（如 \`airumo-2026-12-25-daily\`），24 小时内重复请求不会重复入库。

## 4. 最小验证命令（curl）
\`\`\`bash
curl -X POST "${endpoint}" \\
  -H "Content-Type: application/json" \\
  -H "x-product-webhook-token: ${tokenText}" \\
  -d '{
    "submissionId": "smoke-2026-12-25",
    "snapshots": [
      {
        "snapshotDate": "2026-12-25",
        "visitors": 1662,
        "pageviews": 5893,
        "sessions": 4166,
        "downloadViews": 2985,
        "downloadClicks": 323,
        "contactSubmits": 0,
        "totalUsers": 557,
        "newRegistrations": 42,
        "firstActivated": 26,
        "activationRate7d": 64.2,
        "dau": 111,
        "wau": 218,
        "customMetrics": {
          "ai_connected_users": 276,
          "collab_tasks_completed": 45
        }
      }
    ]
  }'
\`\`\`

## 5. 可选字段一览
- 官网漏斗：\`visitors\`, \`pageviews\`, \`sessions\`, \`downloadViews\`, \`downloadClicks\`, \`contactSubmits\`, \`bounceRate\` (0–100)
- 产品增长：\`totalUsers\`, \`newRegistrations\`, \`firstActivated\`, \`activationRate7d\` (0–100), \`dau\`, \`wau\`, \`mau\`, \`retentionD1\` / \`retentionD7\` / \`retentionD30\` (0–100)
- 明细数组：\`trafficSources[]\`, \`utmCampaigns[]\`, \`topPages[]\`
- 自由扩展：\`customMetrics\`（最多 40 个 \`key: number\`）
`;
}

function parseOptionalInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.round(num);
}

function parseOptionalFloat(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 100) return undefined;
  return num;
}

export function ProductAnalyticsSourceDrawer({
  open,
  enterprise,
  sources,
  initialMode = 'create',
  initialSourceId = null,
  onClose,
  onChanged,
}: {
  open: boolean;
  enterprise: EnterpriseSummary;
  sources: ProductAnalyticsSourceRecord[];
  initialMode?: 'create' | 'manage' | 'import';
  initialSourceId?: string | null;
  onClose: () => void;
  onChanged: (preferredSourceId?: string) => Promise<void>;
}) {
  const { notify } = useToast();
  const [tab, setTab] = useState<'create' | 'manage' | 'import'>(initialMode);
  const [activeSourceId, setActiveSourceId] = useState<string>('');
  const [revealedCreds, setRevealedCreds] = useState<{
    sourceId: string;
    webhookToken: string;
    webhookSecret: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProductAnalyticsSourceRecord | null>(null);

  // Create form
  const [name, setName] = useState('');
  const [providerType, setProviderType] = useState<ProductAnalyticsProvider>('custom_webhook');
  const [siteUrl, setSiteUrl] = useState('');
  const [timezone, setTimezone] = useState('Asia/Shanghai');

  // Quick manual import form
  const [importMode, setImportMode] = useState<'form' | 'json'>('form');
  const [snapDate, setSnapDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [fVisitors, setFVisitors] = useState('');
  const [fPageviews, setFPageviews] = useState('');
  const [fSessions, setFSessions] = useState('');
  const [fDownloadClicks, setFDownloadClicks] = useState('');
  const [fTotalUsers, setFTotalUsers] = useState('');
  const [fNewRegs, setFNewRegs] = useState('');
  const [fFirstActivated, setFFirstActivated] = useState('');
  const [fActRate, setFActRate] = useState('');
  const [fDau, setFDau] = useState('');
  const [fWau, setFWau] = useState('');
  const [jsonText, setJsonText] = useState('');

  useEffect(() => {
    if (!open) return;
    setTab(initialMode === 'manage' && sources.length === 0 ? 'create' : initialMode);
    setActiveSourceId(initialSourceId || sources[0]?.id || '');
  }, [open, initialMode, initialSourceId, sources.length]);

  const activeSource = sources.find((s) => s.id === activeSourceId) ?? sources[0] ?? null;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const activeEndpoint = activeSource
    ? `${origin}/api/webhooks/product-analytics/${activeSource.id}`
    : '';
  const activeCreds =
    activeSource && revealedCreds?.sourceId === activeSource.id ? revealedCreds : null;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<ProductAnalyticsSourceCreatedResponse>(
        `/api/enterprises/${enterprise.id}/product-analytics/sources`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            providerType,
            siteUrl: siteUrl.trim() || undefined,
            timezone: timezone.trim() || 'Asia/Shanghai',
          }),
        },
      );
      setRevealedCreds({
        sourceId: res.source.id,
        webhookToken: res.webhookToken,
        webhookSecret: res.webhookSecret,
      });
      setActiveSourceId(res.source.id);
      setName('');
      setSiteUrl('');
      setTab('manage');
      notify('已创建数据源，可一键复制对接文档发送给开发团队', 'success');
      await onChanged(res.source.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : '创建数据源失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleRotate() {
    if (!activeSource) return;
    setBusy(true);
    try {
      const res = await apiRequest<ProductAnalyticsSourceCreatedResponse>(
        `/api/enterprises/${enterprise.id}/product-analytics/sources/${activeSource.id}/rotate-webhook`,
        { method: 'POST', body: '{}' },
      );
      setRevealedCreds({
        sourceId: res.source.id,
        webhookToken: res.webhookToken,
        webhookSecret: res.webhookSecret,
      });
      notify('Webhook 密钥已轮换，请同步更新开发团队环境变量', 'success');
      await onChanged(res.source.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : '轮换密钥失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleStatus() {
    if (!activeSource) return;
    setBusy(true);
    try {
      const nextStatus = activeSource.status === 'active' ? 'paused' : 'active';
      await apiRequest(
        `/api/enterprises/${enterprise.id}/product-analytics/sources/${activeSource.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      notify(nextStatus === 'active' ? '已恢复接收数据' : '已暂停接收数据', 'success');
      await onChanged(activeSource.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新状态失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    await apiRequest(
      `/api/enterprises/${enterprise.id}/product-analytics/sources/${deleteTarget.id}`,
      { method: 'DELETE' },
    );
    notify(`已删除数据源「${deleteTarget.name}」`, 'success');
    setDeleteTarget(null);
    await onChanged();
  }

  async function handleImport(e: React.FormEvent) {
    e.preventDefault();
    if (!activeSource) return;
    setBusy(true);
    try {
      let payload: { source: 'manual' | 'json_import'; snapshots: Array<Record<string, unknown>> };
      if (importMode === 'json') {
        const parsed = JSON.parse(jsonText) as unknown;
        const snapshots = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object' && Array.isArray((parsed as { snapshots?: unknown }).snapshots)
            ? (parsed as { snapshots: Array<Record<string, unknown>> }).snapshots
            : [parsed as Record<string, unknown>];
        payload = { source: 'json_import', snapshots };
      } else {
        const snap: Record<string, unknown> = { snapshotDate: snapDate };
        const pairs: Array<[string, number | undefined]> = [
          ['visitors', parseOptionalInt(fVisitors)],
          ['pageviews', parseOptionalInt(fPageviews)],
          ['sessions', parseOptionalInt(fSessions)],
          ['downloadClicks', parseOptionalInt(fDownloadClicks)],
          ['totalUsers', parseOptionalInt(fTotalUsers)],
          ['newRegistrations', parseOptionalInt(fNewRegs)],
          ['firstActivated', parseOptionalInt(fFirstActivated)],
          ['activationRate7d', parseOptionalFloat(fActRate)],
          ['dau', parseOptionalInt(fDau)],
          ['wau', parseOptionalInt(fWau)],
        ];
        for (const [key, val] of pairs) {
          if (val !== undefined) snap[key] = val;
        }
        payload = { source: 'manual', snapshots: [snap] };
      }
      const res = await apiRequest<{ snapshotsUpserted: number }>(
        `/api/enterprises/${enterprise.id}/product-analytics/sources/${activeSource.id}/import`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      notify(`已成功导入并合并 ${res.snapshotsUpserted} 天数据`, 'success');
      await onChanged(activeSource.id);
      setJsonText('');
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入失败，请检查 JSON 或数值格式', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DetailDrawer
        open={open}
        title="产品数据源与 Webhook 对接"
        subtitle="支持任意产品后台每日推送官网漏斗、注册/激活/DAU 与自定义指标，未上线字段可留空。"
        width="lg"
        onClose={onClose}
      >
        <div className="stack-lg">
          <div className="ch-filter-row" role="tablist" aria-label="数据源抽屉标签">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'manage'}
              className={`ch-filter-chip ${tab === 'manage' ? 'active' : ''}`}
              disabled={sources.length === 0}
              onClick={() => setTab('manage')}
            >
              对接凭证与文档 ({sources.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'import'}
              className={`ch-filter-chip ${tab === 'import' ? 'active' : ''}`}
              disabled={sources.length === 0}
              onClick={() => setTab('import')}
            >
              快捷录入 / JSON 导入
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'create'}
              className={`ch-filter-chip ${tab === 'create' ? 'active' : ''}`}
              onClick={() => setTab('create')}
            >
              + 新建数据源
            </button>
          </div>

          {tab === 'create' ? (
            <form className="stack" style={{ gap: 14 }} onSubmit={handleCreate}>
              <label className="ui-label">
                数据源名称
                <input
                  className="ui-input"
                  required
                  placeholder="例如：Airumo 运营后台"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>

              <div className="grid-2" style={{ gap: 10 }}>
                <label className="ui-label">
                  接入类型
                  <AppSelect
                    value={providerType}
                    onChange={(v) => setProviderType(v as ProductAnalyticsProvider)}
                    options={Object.entries(PROVIDER_LABELS).map(([k, label]) => ({
                      value: k,
                      label,
                    }))}
                  />
                </label>
                <label className="ui-label">
                  统计时区
                  <input
                    className="ui-input mono"
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    placeholder="Asia/Shanghai"
                  />
                </label>
              </div>

              <label className="ui-label">
                产品官网 / 后台地址（选填）
                <input
                  className="ui-input mono"
                  placeholder="https://op.airumo.cn"
                  value={siteUrl}
                  onChange={(e) => setSiteUrl(e.target.value)}
                />
              </label>

              <button type="submit" className="ui-btn ui-btn-primary" disabled={busy}>
                {busy ? '创建中…' : '创建并生成 Webhook 凭证'}
              </button>
            </form>
          ) : tab === 'manage' && activeSource ? (
            <div className="stack-lg">
              {sources.length > 1 && (
                <label className="ui-label">
                  选择数据源
                  <AppSelect
                    value={activeSource.id}
                    onChange={setActiveSourceId}
                    options={sources.map((s) => ({
                      value: s.id,
                      label: `${s.name}（${s.status === 'active' ? '接收中' : '已暂停'}）`,
                    }))}
                  />
                </label>
              )}

              <div className="ui-card-subtle stack" style={{ gap: 10 }}>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <strong>{activeSource.name}</strong>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {PROVIDER_LABELS[activeSource.providerType]} · {activeSource.timezone}
                      {activeSource.siteUrl ? ` · ${activeSource.siteUrl}` : ''}
                    </div>
                  </div>
                  <span
                    className={`ui-badge ${
                      activeSource.status === 'active' ? 'badge-active' : 'badge-muted'
                    }`}
                  >
                    {activeSource.status === 'active' ? '接收中' : '已暂停'}
                  </span>
                </div>

                <div className="stack" style={{ gap: 6 }}>
                  <span className="muted" style={{ fontSize: 12 }}>推送地址（POST）</span>
                  <div className="row" style={{ gap: 6 }}>
                    <input className="ui-input mono" readOnly value={activeEndpoint} style={{ flex: 1 }} />
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm"
                      onClick={() => {
                        void navigator.clipboard.writeText(activeEndpoint);
                        notify('推送地址已复制', 'success');
                      }}
                    >
                      <ClipboardCopy size={13} /> 复制
                    </button>
                  </div>
                </div>

                <div className="stack" style={{ gap: 4, fontSize: 12 }}>
                  <span className="muted">
                    当前 Token 尾号：<code className="mono">{activeSource.webhookTokenHint ?? '未生成'}</code>
                  </span>
                  {activeSource.lastSyncAt && (
                    <span className="muted">
                      最近同步：{new Date(activeSource.lastSyncAt).toLocaleString('zh-CN')}
                    </span>
                  )}
                </div>

                {activeCreds && (
                  <div className="alert-box stack" style={{ gap: 6 }}>
                    <strong style={{ fontSize: 12.5 }}>请立即保存以下新密钥（关闭抽屉后不再明文展示）</strong>
                    <div className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
                      Token: {activeCreds.webhookToken}
                    </div>
                    <div className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
                      HMAC Secret: {activeCreds.webhookSecret}
                    </div>
                  </div>
                )}

                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    onClick={() => {
                      const md = buildDeveloperHandoffMarkdown({
                        source: activeSource,
                        origin,
                        webhookToken: activeCreds?.webhookToken,
                        webhookSecret: activeCreds?.webhookSecret,
                      });
                      void navigator.clipboard.writeText(md);
                      notify('已复制完整开发对接文档（Markdown），可直接发送给开发同事', 'success');
                    }}
                  >
                    <ClipboardCopy size={13} /> 复制完整对接文档（Markdown）
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm"
                    disabled={busy}
                    onClick={() => void handleRotate()}
                  >
                    <RefreshCw size={13} /> 轮换密钥
                  </button>
                </div>
              </div>

              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  disabled={busy}
                  onClick={() => void handleToggleStatus()}
                >
                  {activeSource.status === 'active' ? (
                    <>
                      <Pause size={13} /> 暂停接收
                    </>
                  ) : (
                    <>
                      <Play size={13} /> 恢复接收
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-danger"
                  disabled={busy}
                  onClick={() => setDeleteTarget(activeSource)}
                >
                  <Trash2 size={13} /> 删除数据源
                </button>
              </div>
            </div>
          ) : tab === 'import' && activeSource ? (
            <form className="stack" style={{ gap: 12 }} onSubmit={handleImport}>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div className="seg-tabs">
                  <button
                    type="button"
                    className={`seg-tab ${importMode === 'form' ? 'active' : ''}`}
                    onClick={() => setImportMode('form')}
                  >
                    单日表单录入
                  </button>
                  <button
                    type="button"
                    className={`seg-tab ${importMode === 'json' ? 'active' : ''}`}
                    onClick={() => setImportMode('json')}
                  >
                    JSON 批量导入
                  </button>
                </div>
                {sources.length > 1 && (
                  <AppSelect
                    value={activeSource.id}
                    onChange={setActiveSourceId}
                    style={{ width: 180 }}
                    options={sources.map((s) => ({ value: s.id, label: s.name }))}
                  />
                )}
              </div>

              {importMode === 'form' ? (
                <>
                  <label className="ui-label">
                    统计日期
                    <input
                      className="ui-input mono"
                      type="date"
                      required
                      value={snapDate}
                      onChange={(e) => setSnapDate(e.target.value)}
                    />
                  </label>
                  <div className="grid-2" style={{ gap: 8 }}>
                    <label className="ui-label">官网访客 UV
                      <input className="ui-input" type="number" min={0} placeholder="留空不覆盖" value={fVisitors} onChange={(e) => setFVisitors(e.target.value)} />
                    </label>
                    <label className="ui-label">浏览量 PV
                      <input className="ui-input" type="number" min={0} placeholder="留空不覆盖" value={fPageviews} onChange={(e) => setFPageviews(e.target.value)} />
                    </label>
                    <label className="ui-label">会话数
                      <input className="ui-input" type="number" min={0} placeholder="留空不覆盖" value={fSessions} onChange={(e) => setFSessions(e.target.value)} />
                    </label>
                    <label className="ui-label">下载点击
                      <input className="ui-input" type="number" min={0} placeholder="留空不覆盖" value={fDownloadClicks} onChange={(e) => setFDownloadClicks(e.target.value)} />
                    </label>
                    <label className="ui-label">累计用户
                      <input className="ui-input" type="number" min={0} placeholder="留空不覆盖" value={fTotalUsers} onChange={(e) => setFTotalUsers(e.target.value)} />
                    </label>
                    <label className="ui-label">新增注册
                      <input className="ui-input" type="number" min={0} placeholder="留空不覆盖" value={fNewRegs} onChange={(e) => setFNewRegs(e.target.value)} />
                    </label>
                    <label className="ui-label">首次激活
                      <input className="ui-input" type="number" min={0} placeholder="留空不覆盖" value={fFirstActivated} onChange={(e) => setFFirstActivated(e.target.value)} />
                    </label>
                    <label className="ui-label">7 日激活率 (%)
                      <input className="ui-input" type="number" step="0.1" min={0} max={100} placeholder="例如 64.2" value={fActRate} onChange={(e) => setFActRate(e.target.value)} />
                    </label>
                    <label className="ui-label">日活 DAU
                      <input className="ui-input" type="number" min={0} placeholder="留空不覆盖" value={fDau} onChange={(e) => setFDau(e.target.value)} />
                    </label>
                    <label className="ui-label">周活 WAU
                      <input className="ui-input" type="number" min={0} placeholder="留空不覆盖" value={fWau} onChange={(e) => setFWau(e.target.value)} />
                    </label>
                  </div>
                </>
              ) : (
                <label className="ui-label">
                  粘贴单条或 snapshots 数组 JSON
                  <textarea
                    className="ui-textarea mono"
                    rows={10}
                    required
                    placeholder={'{\n  "snapshotDate": "2026-12-25",\n  "visitors": 1662,\n  "newRegistrations": 42,\n  "dau": 111\n}'}
                    value={jsonText}
                    onChange={(e) => setJsonText(e.target.value)}
                  />
                </label>
              )}

              <button type="submit" className="ui-btn ui-btn-primary" disabled={busy}>
                {busy ? '导入中…' : '保存并合并到看板'}
              </button>
            </form>
          ) : null}
        </div>
      </DetailDrawer>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="删除产品数据源"
        description={`确认删除「${deleteTarget?.name ?? ''}」及其全部历史快照？此操作不可撤销。`}
        confirmText="确认删除"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
      />
    </>
  );
}
