import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileSpreadsheet,
  KeyRound,
  RefreshCw,
  Trash2,
  UploadCloud,
  Webhook,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  apiRequest,
  type CreatorChannelAccountRecord,
} from '../../../api/client';
import { ConfirmModal } from '../../../components/ConfirmModal';
import { DetailDrawer } from '../../../components/DetailDrawer';
import { useToast } from '../../../components/ToastProvider';
import {
  buildPlatformCsvTemplate,
  PLATFORM_CONFIG_MAP,
  PlatformLogo,
  triggerCsvTemplateDownload,
} from './PlatformLogos';

export type AccountDrawerTab = 'csv' | 'quick' | 'advanced';

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function countCsvDataRows(csvText: string): number {
  return csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0).length;
}

function deriveExternalContentId(url: string, title: string): string {
  const trimmedUrl = url.trim();
  if (trimmedUrl) {
    try {
      const parsed = new URL(trimmedUrl);
      const segments = parsed.pathname.split('/').filter(Boolean);
      const tail = segments[segments.length - 1];
      if (tail && tail.length >= 3) {
        return `url-${tail.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80) || Date.now()}`;
      }
    } catch {
      // Fallback below when URL cannot be parsed.
    }
  }
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  return `manual-${slug || 'post'}-${Date.now()}`;
}

export function ChannelAccountDrawer({
  account,
  enterpriseId,
  initialTab = 'csv',
  onClose,
  onChanged,
  onDeleted,
}: {
  account: CreatorChannelAccountRecord | null;
  enterpriseId: string;
  initialTab?: AccountDrawerTab;
  onClose: () => void;
  onChanged: (updated?: CreatorChannelAccountRecord) => Promise<void> | void;
  onDeleted: () => Promise<void> | void;
}) {
  const { notify } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<AccountDrawerTab>(initialTab);

  // Tab 1: CSV upload
  const [csvText, setCsvText] = useState('');
  const [csvFileMeta, setCsvFileMeta] = useState<{ name: string; size: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);

  // Tab 2: Quick manual entry
  const [quickMode, setQuickMode] = useState<'snapshot' | 'content'>('snapshot');
  const [snapForm, setSnapForm] = useState({
    snapshotDate: todayIsoDate(),
    followers: '0',
    views: '0',
    likes: '0',
    bookmarks: '0',
    comments: '0',
    shares: '0',
    clicks: '0',
  });
  const [contentForm, setContentForm] = useState({
    title: '',
    contentUrl: '',
    publishedDate: todayIsoDate(),
    views: '0',
    likes: '0',
    bookmarks: '0',
    comments: '0',
    shares: '0',
    clicks: '0',
  });
  const [savingQuick, setSavingQuick] = useState(false);

  // Tab 3: Advanced sync & account settings
  const [extAccountId, setExtAccountId] = useState('');
  const [apiCredential, setApiCredential] = useState('');
  const [savingApi, setSavingApi] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [webhookOpen, setWebhookOpen] = useState(false);
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);
  const [rotatingWebhook, setRotatingWebhook] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'path' | 'secret' | 'config' | null>(null);

  const [editName, setEditName] = useState('');
  const [editHandle, setEditHandle] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  useEffect(() => {
    if (!account) return;
    setActiveTab(initialTab);
    setCsvText('');
    setCsvFileMeta(null);
    setShowPasteBox(false);
    setDragging(false);
    setQuickMode('snapshot');
    setSnapForm({
      snapshotDate: todayIsoDate(),
      followers: '0',
      views: '0',
      likes: '0',
      bookmarks: '0',
      comments: '0',
      shares: '0',
      clicks: '0',
    });
    setContentForm({
      title: '',
      contentUrl: '',
      publishedDate: todayIsoDate(),
      views: '0',
      likes: '0',
      bookmarks: '0',
      comments: '0',
      shares: '0',
      clicks: '0',
    });
    setExtAccountId(account.externalAccountId ?? '');
    setApiCredential('');
    setWebhookOpen(account.platform === 'xiaohongshu');
    setRotatedSecret(null);
    setCopiedKey(null);
    setEditName(account.displayName);
    setEditHandle(account.accountHandle ?? '');
    setDeleteOpen(false);
  }, [account?.id, initialTab]);

  if (!account) {
    return (
      <DetailDrawer open={false} title="" onClose={onClose}>
        {null}
      </DetailDrawer>
    );
  }

  const meta = PLATFORM_CONFIG_MAP[account.platform];
  const csvRowCount = csvText.trim() ? countCsvDataRows(csvText) : 0;

  async function handleFileSelected(file: File | undefined) {
    if (!file) return;
    if (file.size > 500_000) {
      notify('CSV 文件不能超过 500KB', 'error');
      return;
    }
    const text = await file.text();
    setCsvText(text);
    setCsvFileMeta({ name: file.name, size: file.size });
    notify(`已读取「${file.name}」（共 ${countCsvDataRows(text)} 行）`, 'info');
  }

  async function handleImportCsv() {
    if (!account) return;
    if (!csvText.trim()) {
      notify('请先上传 CSV 文件或粘贴表格内容', 'error');
      return;
    }
    setImportingCsv(true);
    try {
      const res = await apiRequest<{ snapshotsUpserted: number; contentsUpserted: number }>(
        `/api/enterprises/${enterpriseId}/channels/accounts/${account.id}/import`,
        {
          method: 'POST',
          body: JSON.stringify({ format: 'csv', csvText }),
        },
      );
      notify(
        `导入成功：快照 ${res.snapshotsUpserted} 条，作品 ${res.contentsUpserted} 条`,
        'success',
      );
      setCsvText('');
      setCsvFileMeta(null);
      await onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入 CSV 失败', 'error');
    } finally {
      setImportingCsv(false);
    }
  }

  async function handleQuickSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!account) return;
    setSavingQuick(true);
    try {
      if (quickMode === 'snapshot') {
        const res = await apiRequest<{ snapshotsUpserted: number; contentsUpserted: number }>(
          `/api/enterprises/${enterpriseId}/channels/accounts/${account.id}/import`,
          {
            method: 'POST',
            body: JSON.stringify({
              format: 'json',
              snapshots: [
                {
                  snapshotDate: snapForm.snapshotDate,
                  followers: Number(snapForm.followers) || 0,
                  views: Number(snapForm.views) || 0,
                  likes: Number(snapForm.likes) || 0,
                  bookmarks: Number(snapForm.bookmarks) || 0,
                  comments: Number(snapForm.comments) || 0,
                  shares: Number(snapForm.shares) || 0,
                  clicks: Number(snapForm.clicks) || 0,
                },
              ],
            }),
          },
        );
        notify(`已录入 ${snapForm.snapshotDate} 账号快照（${res.snapshotsUpserted} 条）`, 'success');
      } else {
        const title = contentForm.title.trim();
        if (!title) {
          notify('请填写作品标题', 'error');
          setSavingQuick(false);
          return;
        }
        await apiRequest<{ snapshotsUpserted: number; contentsUpserted: number }>(
          `/api/enterprises/${enterpriseId}/channels/accounts/${account.id}/import`,
          {
            method: 'POST',
            body: JSON.stringify({
              format: 'json',
              contents: [
                {
                  externalContentId: deriveExternalContentId(contentForm.contentUrl, title),
                  title,
                  contentUrl: contentForm.contentUrl.trim() || null,
                  publishedAt: contentForm.publishedDate
                    ? `${contentForm.publishedDate}T00:00:00.000Z`
                    : null,
                  views: Number(contentForm.views) || 0,
                  likes: Number(contentForm.likes) || 0,
                  bookmarks: Number(contentForm.bookmarks) || 0,
                  comments: Number(contentForm.comments) || 0,
                  shares: Number(contentForm.shares) || 0,
                  clicks: Number(contentForm.clicks) || 0,
                },
              ],
            }),
          },
        );
        notify(`已录入作品「${title}」`, 'success');
        setContentForm((prev) => ({
          ...prev,
          title: '',
          contentUrl: '',
          views: '0',
          likes: '0',
          bookmarks: '0',
          comments: '0',
          shares: '0',
          clicks: '0',
        }));
      }
      await onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : '快捷录入失败', 'error');
    } finally {
      setSavingQuick(false);
    }
  }

  async function handleSaveOfficialApi(e: React.FormEvent) {
    e.preventDefault();
    if (!account) return;
    if (!account.hasCredentials && !apiCredential.trim()) {
      notify('请先填入官方 API 凭证', 'error');
      return;
    }
    setSavingApi(true);
    try {
      const payload: Record<string, unknown> = {
        ingestTrack: 'official_api',
        externalAccountId: extAccountId.trim() || null,
      };
      if (apiCredential.trim()) {
        payload.apiCredential = apiCredential.trim();
      }
      const res = await apiRequest<{ account: CreatorChannelAccountRecord }>(
        `/api/enterprises/${enterpriseId}/channels/accounts/${account.id}`,
        { method: 'PATCH', body: JSON.stringify(payload) },
      );
      setApiCredential('');
      notify('已保存官方同步配置', 'success');
      await onChanged(res.account);
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存官方同步配置失败', 'error');
    } finally {
      setSavingApi(false);
    }
  }

  async function handleSwitchBackToManual() {
    if (!account) return;
    setSavingApi(true);
    try {
      const res = await apiRequest<{ account: CreatorChannelAccountRecord }>(
        `/api/enterprises/${enterpriseId}/channels/accounts/${account.id}`,
        { method: 'PATCH', body: JSON.stringify({ ingestTrack: 'csv_webhook' }) },
      );
      notify('已切回表格 / 快捷录入模式', 'success');
      await onChanged(res.account);
    } catch (err) {
      notify(err instanceof Error ? err.message : '切换模式失败', 'error');
    } finally {
      setSavingApi(false);
    }
  }

  async function handleSyncNow() {
    if (!account) return;
    setSyncing(true);
    try {
      const res = await apiRequest<{ snapshotsUpserted: number; contentsUpserted: number }>(
        `/api/enterprises/${enterpriseId}/channels/accounts/${account.id}/sync`,
        { method: 'POST', body: '{}' },
      );
      notify(
        `同步完成：快照 ${res.snapshotsUpserted} 条，作品 ${res.contentsUpserted} 条`,
        'success',
      );
      await onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : '官方 API 同步失败', 'error');
      await onChanged();
    } finally {
      setSyncing(false);
    }
  }

  async function handleRotateWebhook() {
    if (!account) return;
    setRotatingWebhook(true);
    try {
      const res = await apiRequest<{
        account: CreatorChannelAccountRecord;
        webhookSecretOnce: string;
      }>(
        `/api/enterprises/${enterpriseId}/channels/accounts/${account.id}/rotate-webhook`,
        { method: 'POST', body: '{}' },
      );
      setRotatedSecret(res.webhookSecretOnce);
      notify('已生成新的 Webhook 密钥，请及时复制保存', 'success');
      await onChanged(res.account);
    } catch (err) {
      notify(err instanceof Error ? err.message : '生成 Webhook 密钥失败', 'error');
    } finally {
      setRotatingWebhook(false);
    }
  }

  async function handleCopy(text: string, which: 'path' | 'secret' | 'config') {
    let copied = false;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied && typeof document !== 'undefined') {
      // Plain HTTP LAN origins (e.g. http://192.168.x.x:5190) are non-secure contexts
      // where navigator.clipboard is unavailable; fall back to execCommand('copy').
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '-9999px';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      try {
        textarea.focus();
        textarea.select();
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      } finally {
        document.body.removeChild(textarea);
      }
    }
    if (!copied) {
      notify('当前浏览器禁止自动复制，请手动选中复制', 'error');
      return;
    }
    setCopiedKey(which);
    setTimeout(() => setCopiedKey(null), 1800);
    notify(which === 'config' ? '已复制插件配对配置 JSON' : '已复制到剪贴板', 'success');
  }

  function buildExtensionPairingJson(secret: string): string {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const endpoint = `${origin}${account!.webhookPath}`;
    return JSON.stringify(
      {
        protocolVersion: 1,
        platform: account!.platform,
        accountName: account!.displayName,
        endpoint,
        pingEndpoint: `${endpoint}/ping`,
        token: secret,
      },
      null,
      2,
    );
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!account) return;
    const trimmed = editName.trim();
    if (!trimmed) {
      notify('账号名称不能为空', 'error');
      return;
    }
    setSavingProfile(true);
    try {
      const res = await apiRequest<{ account: CreatorChannelAccountRecord }>(
        `/api/enterprises/${enterpriseId}/channels/accounts/${account.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            displayName: trimmed,
            accountHandle: editHandle.trim() || null,
          }),
        },
      );
      notify('已更新账号信息', 'success');
      await onChanged(res.account);
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新账号信息失败', 'error');
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleDeleteConfirm() {
    if (!account) return;
    await apiRequest(`/api/enterprises/${enterpriseId}/channels/accounts/${account.id}`, {
      method: 'DELETE',
    });
    notify(`已移除渠道账号「${account.displayName}」`, 'success');
    await onDeleted();
  }

  const subtitleParts = [
    meta.label,
    account.accountHandle,
    account.lastSyncAt
      ? `最近更新 ${new Date(account.lastSyncAt).toLocaleString('zh-CN', { hour12: false })}`
      : '尚未录入数据',
  ].filter(Boolean);

  return (
    <>
      <DetailDrawer
        open={Boolean(account)}
        width="lg"
        title={account.displayName}
        subtitle={subtitleParts.join(' · ')}
        onClose={onClose}
        footer={
          activeTab === 'csv' ? (
            <div className="row" style={{ justifyContent: 'space-between', width: '100%', gap: 8 }}>
              <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                {csvRowCount > 0 ? `待导入 ${csvRowCount} 行文本` : '支持 UTF-8 CSV 表格'}
              </span>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="ui-btn ui-btn-ghost" onClick={onClose}>
                  关闭
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-primary"
                  disabled={importingCsv || !csvText.trim()}
                  onClick={() => void handleImportCsv()}
                >
                  {importingCsv ? '导入中…' : '开始导入'}
                </button>
              </div>
            </div>
          ) : activeTab === 'quick' ? (
            <div className="row" style={{ justifyContent: 'flex-end', width: '100%', gap: 8 }}>
              <button type="button" className="ui-btn ui-btn-ghost" onClick={onClose}>
                关闭
              </button>
              <button
                type="submit"
                form="ch-quick-entry-form"
                className="ui-btn ui-btn-primary"
                disabled={savingQuick}
              >
                {savingQuick
                  ? '保存中…'
                  : quickMode === 'snapshot'
                    ? '保存今日快照'
                    : '保存作品数据'}
              </button>
            </div>
          ) : (
            <div className="row" style={{ justifyContent: 'flex-end', width: '100%' }}>
              <button type="button" className="ui-btn ui-btn-ghost" onClick={onClose}>
                完成
              </button>
            </div>
          )
        }
      >
        <div className="stack-lg">
          <div className="ch-drawer-head-meta">
            <PlatformLogo platform={account.platform} size={30} />
            <span className="ui-badge badge-muted">{meta.apiStatusBadge}</span>
            {account.ingestTrack === 'official_api' && (
              <span className="ui-badge badge-active">已启用官方同步</span>
            )}
            {account.lastSyncStatus === 'failed' && (
              <span className="ui-badge badge-danger">上次同步失败</span>
            )}
          </div>

          <div className="ch-drawer-tabs" role="tablist" aria-label="账号数据录入与配置">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'csv'}
              className={`ch-drawer-tab ${activeTab === 'csv' ? 'active' : ''}`}
              onClick={() => setActiveTab('csv')}
            >
              上传表格 (CSV)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'quick'}
              className={`ch-drawer-tab ${activeTab === 'quick' ? 'active' : ''}`}
              onClick={() => setActiveTab('quick')}
            >
              快捷录入
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'advanced'}
              className={`ch-drawer-tab ${activeTab === 'advanced' ? 'active' : ''}`}
              onClick={() => setActiveTab('advanced')}
            >
              自动同步（高级）
            </button>
          </div>

          {activeTab === 'csv' && (
            <div className="stack-lg">
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <span className="secondary" style={{ fontSize: 'var(--text-caption)' }}>
                  从{meta.label}创作者后台导出的 CSV 可直接拖入，也可先下载标准模板填入数字。
                </span>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  onClick={() => {
                    triggerCsvTemplateDownload(account.platform);
                    notify(`已下载${meta.label}标准 CSV 模板`, 'success');
                  }}
                >
                  <Download size={14} /> 下载标准 CSV 模板
                </button>
              </div>

              <div
                className={`ch-dropzone ${dragging ? 'is-dragging' : ''} ${csvFileMeta ? 'has-file' : ''}`}
                role="button"
                tabIndex={0}
                aria-label="拖拽或点击上传 CSV 文件"
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  void handleFileSelected(e.dataTransfer.files?.[0]);
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    void handleFileSelected(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                {csvFileMeta ? (
                  <div className="ch-dropzone-file" onClick={(e) => e.stopPropagation()}>
                    <FileSpreadsheet size={24} style={{ color: 'var(--brand-primary)' }} />
                    <div className="stack" style={{ gap: 2, minWidth: 0, flex: 1 }}>
                      <strong className="ch-file-name">{csvFileMeta.name}</strong>
                      <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                        {(csvFileMeta.size / 1024).toFixed(1)} KB · 识别 {csvRowCount} 行
                      </span>
                    </div>
                    <button
                      type="button"
                      className="ui-btn ui-btn-ghost ui-btn-icon"
                      aria-label="清除已选文件"
                      onClick={() => {
                        setCsvFileMeta(null);
                        setCsvText('');
                      }}
                    >
                      <X size={15} />
                    </button>
                  </div>
                ) : (
                  <>
                    <UploadCloud size={26} style={{ color: 'var(--fg-muted)' }} />
                    <strong style={{ fontSize: 'var(--text-support)' }}>
                      拖拽 CSV 文件到此处，或点击选择文件
                    </strong>
                    <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                      支持同时包含「账号每日快照」和「单篇作品明细」，最大 500KB
                    </span>
                  </>
                )}
              </div>

              <div className="stack" style={{ gap: 8 }}>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <button
                    type="button"
                    className="doc-disclosure"
                    style={{ width: 'auto', margin: 0, padding: '4px 8px' }}
                    onClick={() => setShowPasteBox((v) => !v)}
                  >
                    <span className="doc-disclosure-left">
                      {showPasteBox ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      直接粘贴 CSV 文本
                    </span>
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={() => {
                      const tpl = buildPlatformCsvTemplate(account.platform);
                      setCsvText(tpl.content.replace(/^\uFEFF/, ''));
                      setCsvFileMeta(null);
                      setShowPasteBox(true);
                    }}
                  >
                    填入示例数据体验
                  </button>
                </div>

                {showPasteBox && (
                  <textarea
                    className="ui-textarea mono"
                    rows={8}
                    placeholder={'日期,粉丝数,阅读量,点赞,收藏,评论,转发,导流点击\n2026-12-25,1345,10450,530,285,48,31,152'}
                    value={csvText}
                    onChange={(e) => {
                      setCsvText(e.target.value);
                      if (csvFileMeta) setCsvFileMeta(null);
                    }}
                  />
                )}
              </div>
            </div>
          )}

          {activeTab === 'quick' && (
            <form id="ch-quick-entry-form" className="stack-lg" onSubmit={handleQuickSubmit}>
              <div className="seg-tabs" role="tablist" aria-label="快捷录入类型" style={{ alignSelf: 'flex-start' }}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={quickMode === 'snapshot'}
                  className={`seg-tab ${quickMode === 'snapshot' ? 'active' : ''}`}
                  onClick={() => setQuickMode('snapshot')}
                >
                  今日账号数据
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={quickMode === 'content'}
                  className={`seg-tab ${quickMode === 'content' ? 'active' : ''}`}
                  onClick={() => setQuickMode('content')}
                >
                  单篇作品表现
                </button>
              </div>

              {quickMode === 'snapshot' ? (
                <div className="ch-form-grid">
                  <label className="ui-label">
                    统计日期
                    <input
                      className="ui-input"
                      type="date"
                      required
                      value={snapForm.snapshotDate}
                      onChange={(e) => setSnapForm({ ...snapForm, snapshotDate: e.target.value })}
                    />
                  </label>
                  <label className="ui-label">
                    最新粉丝数
                    <input
                      className="ui-input mono"
                      type="number"
                      min="0"
                      value={snapForm.followers}
                      onChange={(e) => setSnapForm({ ...snapForm, followers: e.target.value })}
                    />
                  </label>
                  <label className="ui-label">
                    曝光 / 阅读量
                    <input
                      className="ui-input mono"
                      type="number"
                      min="0"
                      value={snapForm.views}
                      onChange={(e) => setSnapForm({ ...snapForm, views: e.target.value })}
                    />
                  </label>
                  <label className="ui-label">
                    点赞数
                    <input
                      className="ui-input mono"
                      type="number"
                      min="0"
                      value={snapForm.likes}
                      onChange={(e) => setSnapForm({ ...snapForm, likes: e.target.value })}
                    />
                  </label>
                  <label className="ui-label">
                    收藏数
                    <input
                      className="ui-input mono"
                      type="number"
                      min="0"
                      value={snapForm.bookmarks}
                      onChange={(e) => setSnapForm({ ...snapForm, bookmarks: e.target.value })}
                    />
                  </label>
                  <label className="ui-label">
                    评论数
                    <input
                      className="ui-input mono"
                      type="number"
                      min="0"
                      value={snapForm.comments}
                      onChange={(e) => setSnapForm({ ...snapForm, comments: e.target.value })}
                    />
                  </label>
                  <label className="ui-label">
                    转发 / 分享
                    <input
                      className="ui-input mono"
                      type="number"
                      min="0"
                      value={snapForm.shares}
                      onChange={(e) => setSnapForm({ ...snapForm, shares: e.target.value })}
                    />
                  </label>
                  <label className="ui-label">
                    导流点击
                    <input
                      className="ui-input mono"
                      type="number"
                      min="0"
                      value={snapForm.clicks}
                      onChange={(e) => setSnapForm({ ...snapForm, clicks: e.target.value })}
                    />
                  </label>
                </div>
              ) : (
                <div className="stack" style={{ gap: 12 }}>
                  <label className="ui-label">
                    作品标题
                    <input
                      className="ui-input"
                      required
                      maxLength={240}
                      placeholder="例如：把多平台灵感整理到一起的 3 个习惯"
                      value={contentForm.title}
                      onChange={(e) => setContentForm({ ...contentForm, title: e.target.value })}
                    />
                  </label>
                  <div className="ch-form-grid">
                    <label className="ui-label">
                      <span>
                        作品链接 <span className="muted" style={{ fontWeight: 400 }}>（选填）</span>
                      </span>
                      <input
                        className="ui-input"
                        type="url"
                        placeholder={meta.csvExampleUrl}
                        value={contentForm.contentUrl}
                        onChange={(e) => setContentForm({ ...contentForm, contentUrl: e.target.value })}
                      />
                    </label>
                    <label className="ui-label">
                      发布日期
                      <input
                        className="ui-input"
                        type="date"
                        value={contentForm.publishedDate}
                        onChange={(e) => setContentForm({ ...contentForm, publishedDate: e.target.value })}
                      />
                    </label>
                    <label className="ui-label">
                      曝光 / 阅读量
                      <input
                        className="ui-input mono"
                        type="number"
                        min="0"
                        value={contentForm.views}
                        onChange={(e) => setContentForm({ ...contentForm, views: e.target.value })}
                      />
                    </label>
                    <label className="ui-label">
                      点赞数
                      <input
                        className="ui-input mono"
                        type="number"
                        min="0"
                        value={contentForm.likes}
                        onChange={(e) => setContentForm({ ...contentForm, likes: e.target.value })}
                      />
                    </label>
                    <label className="ui-label">
                      收藏数
                      <input
                        className="ui-input mono"
                        type="number"
                        min="0"
                        value={contentForm.bookmarks}
                        onChange={(e) => setContentForm({ ...contentForm, bookmarks: e.target.value })}
                      />
                    </label>
                    <label className="ui-label">
                      评论数
                      <input
                        className="ui-input mono"
                        type="number"
                        min="0"
                        value={contentForm.comments}
                        onChange={(e) => setContentForm({ ...contentForm, comments: e.target.value })}
                      />
                    </label>
                    <label className="ui-label">
                      分享 / 转发
                      <input
                        className="ui-input mono"
                        type="number"
                        min="0"
                        value={contentForm.shares}
                        onChange={(e) => setContentForm({ ...contentForm, shares: e.target.value })}
                      />
                    </label>
                    <label className="ui-label">
                      导流点击
                      <input
                        className="ui-input mono"
                        type="number"
                        min="0"
                        value={contentForm.clicks}
                        onChange={(e) => setContentForm({ ...contentForm, clicks: e.target.value })}
                      />
                    </label>
                  </div>
                </div>
              )}
            </form>
          )}

          {activeTab === 'advanced' && (
            <div className="stack-lg">
              <div className="ch-reality-card">
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <PlatformLogo platform={account.platform} size={22} />
                  <strong style={{ fontSize: 'var(--text-support)' }}>{meta.label}接入现状说明</strong>
                  <span className="ui-badge badge-muted">{meta.apiStatusBadge}</span>
                </div>
                <p className="secondary" style={{ margin: 0, fontSize: 'var(--text-caption)', lineHeight: 1.6 }}>
                  {meta.apiRealityGuide}
                </p>
              </div>

              {meta.supportsOfficialApi && (
                <form className="ui-card-subtle stack" style={{ gap: 12, padding: 16 }} onSubmit={handleSaveOfficialApi}>
                  <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <strong style={{ fontSize: 'var(--text-support)' }}>官方 API 直连同步</strong>
                    <span className={`ui-badge ${account.hasCredentials ? 'badge-active' : 'badge-muted'}`}>
                      {account.hasCredentials ? `已存凭证 ${account.credentialHint ?? ''}` : '未配置凭证'}
                    </span>
                  </div>

                  {meta.externalIdLabel && (
                    <label className="ui-label">
                      {meta.externalIdLabel}
                      <input
                        className="ui-input mono"
                        placeholder={meta.externalIdPlaceholder}
                        value={extAccountId}
                        onChange={(e) => setExtAccountId(e.target.value)}
                      />
                    </label>
                  )}

                  <label className="ui-label">
                    {meta.credentialLabel}
                    <input
                      className="ui-input mono"
                      type="password"
                      autoComplete="off"
                      placeholder={
                        account.hasCredentials
                          ? '已加密保存，留空保持不变；输入新值将覆盖'
                          : meta.credentialPlaceholder
                      }
                      value={apiCredential}
                      onChange={(e) => setApiCredential(e.target.value)}
                    />
                  </label>

                  {account.lastSyncError && (
                    <p style={{ margin: 0, fontSize: 'var(--text-mini)', color: 'var(--status-danger)' }}>
                      最近同步错误：{account.lastSyncError}
                    </p>
                  )}

                  <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={savingApi}>
                        {savingApi ? '保存中…' : '保存并启用官方同步'}
                      </button>
                      {account.ingestTrack === 'official_api' && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm"
                          disabled={syncing}
                          onClick={() => void handleSyncNow()}
                        >
                          <RefreshCw size={13} /> {syncing ? '同步中…' : '立即测试同步'}
                        </button>
                      )}
                    </div>
                    {account.ingestTrack === 'official_api' && (
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-ghost"
                        disabled={savingApi}
                        onClick={() => void handleSwitchBackToManual()}
                      >
                        切回表格模式
                      </button>
                    )}
                  </div>
                </form>
              )}

              <div className="ui-card-subtle stack" style={{ gap: 10, padding: 16 }}>
                <button
                  type="button"
                  className="doc-disclosure"
                  style={{ width: 'calc(100% + 16px)', margin: '0 -8px', padding: '4px 8px' }}
                  onClick={() => setWebhookOpen((v) => !v)}
                >
                  <span className="doc-disclosure-left">
                    {webhookOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                    <Webhook size={15} />
                    <strong>Webhook / 浏览器插件同步</strong>
                  </span>
                  <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                    {account.webhookTokenHint ? `密钥 ${account.webhookTokenHint}` : '未查看'}
                  </span>
                </button>

                {webhookOpen && (
                  <div className="stack" style={{ gap: 10, paddingTop: 4 }}>
                    <div className="stack" style={{ gap: 4 }}>
                      <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>推送端点（POST JSON）</span>
                      <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                        <code className="ch-code-box mono">{account.webhookPath}</code>
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm"
                          onClick={() => void handleCopy(account.webhookPath, 'path')}
                        >
                          {copiedKey === 'path' ? <Check size={13} /> : <Copy size={13} />}
                          {copiedKey === 'path' ? '已复制' : '复制'}
                        </button>
                      </div>
                    </div>

                    <p className="muted" style={{ margin: 0, fontSize: 'var(--text-mini)', lineHeight: 1.55 }}>
                      连通测试端点：<code className="mono">{account.webhookPath}/ping</code>（GET）。支持后续{' '}
                      <strong>dofwd Chrome 同步助手插件</strong>或自定义脚本，请求头携带{' '}
                      <code className="mono">x-channel-webhook-signature</code>（HMAC-SHA256）或{' '}
                      <code className="mono">x-channel-webhook-token</code> 鉴权，并支持可选{' '}
                      <code className="mono">submissionId</code> 去重。
                    </p>

                    {rotatedSecret && (
                      <div className="doc-callout-warn">
                        <span className="doc-callout-head">
                          <KeyRound size={14} /> 新生成的 Webhook 密钥（仅展示这一次）
                        </span>
                        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <code className="ch-code-box mono" style={{ flex: 1, minWidth: 0 }}>
                            {rotatedSecret}
                          </code>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm"
                            onClick={() => void handleCopy(rotatedSecret, 'secret')}
                          >
                            {copiedKey === 'secret' ? <Check size={13} /> : <Copy size={13} />}
                            {copiedKey === 'secret' ? '已复制' : '复制密钥'}
                          </button>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-primary"
                            onClick={() => void handleCopy(buildExtensionPairingJson(rotatedSecret), 'config')}
                          >
                            {copiedKey === 'config' ? <Check size={13} /> : <Copy size={13} />}
                            {copiedKey === 'config' ? '已复制配置' : '复制插件配置'}
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="row" style={{ justifyContent: 'flex-start' }}>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm"
                        disabled={rotatingWebhook}
                        onClick={() => void handleRotateWebhook()}
                      >
                        <KeyRound size={13} /> {rotatingWebhook ? '生成中…' : '生成 / 重置 Webhook 密钥'}
                      </button>
                    </div>
                    <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                      本地 Chrome 插件目录：<code className="mono">dofwd-company/extensions/channel-sync</code>（开发者模式加载后直接粘贴配置 JSON 即可绑定）
                    </span>
                  </div>
                )}
              </div>

              <form className="ui-card-subtle stack" style={{ gap: 12, padding: 16 }} onSubmit={handleSaveProfile}>
                <strong style={{ fontSize: 'var(--text-support)' }}>账号基础信息</strong>
                <div className="ch-form-grid">
                  <label className="ui-label">
                    账号名称
                    <input
                      className="ui-input"
                      required
                      maxLength={100}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                    />
                  </label>
                  <label className="ui-label">
                    账号主页 / @Handle
                    <input
                      className="ui-input"
                      maxLength={120}
                      placeholder={meta.handlePlaceholder}
                      value={editHandle}
                      onChange={(e) => setEditHandle(e.target.value)}
                    />
                  </label>
                </div>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <button type="submit" className="ui-btn ui-btn-sm" disabled={savingProfile}>
                    {savingProfile ? '保存中…' : '保存基础信息'}
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    style={{ color: 'var(--status-danger)' }}
                    onClick={() => setDeleteOpen(true)}
                  >
                    <Trash2 size={13} /> 移除该账号
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </DetailDrawer>

      <ConfirmModal
        open={deleteOpen}
        title={`移除「${account.displayName}」？`}
        description="移除后该账号及其历史快照、作品明细和同步记录将一并清理，无法恢复。"
        confirmText="确认移除"
        danger
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDeleteConfirm}
      />
    </>
  );
}
