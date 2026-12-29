import {
  Image as ImageIcon,
  ImagePlus,
  Link2,
  Loader2,
  Palette,
  Pencil,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useRef, useState } from 'react';
import {
  apiRequest,
  apiUploadFormData,
  type BrandAssetMeta,
  type BrandCardTheme,
  type BrandFontStyle,
  type BrandScreenshotMeta,
  type EvidenceFileRecord,
  type EvidenceItemRecord,
  type ProductProfileRecord,
} from '../../../api/client';
import { AppSelect } from '../../../components/AppSelect';
import { useToast } from '../../../components/ToastProvider';

const CARD_THEME_OPTIONS: Array<{ value: BrandCardTheme; label: string }> = [
  { value: 'glass', label: '清爽浅色（Clean Light）' },
  { value: 'editorial', label: '杂志编辑风' },
  { value: 'swiss', label: '瑞士国际栅格' },
  { value: 'dark_tech', label: '极客深空发布' },
];

const FONT_STYLE_OPTIONS: Array<{ value: BrandFontStyle; label: string }> = [
  { value: 'modern_sans', label: '现代无衬线（清晰干练）' },
  { value: 'editorial_serif', label: '编辑人文（杂志质感）' },
  { value: 'tech_mono', label: '极客科技（理性锐利）' },
];

const SCENE_TAG_PRESETS = ['主界面全景', 'AI 群聊', '手机端', '数据分析', '工作流', '对比效果'];
const MAX_SCREENSHOTS = 8;

function isImageMime(mimeType: string): boolean {
  return mimeType === 'image/png' || mimeType === 'image/jpeg' || mimeType === 'image/webp';
}

export function resolveBrandAssetUrl(enterpriseId: string, asset: BrandAssetMeta | null | undefined): string {
  if (!asset) return '';
  if (asset.url) return asset.url;
  return `/api/enterprises/${enterpriseId}/product-profile/brand-assets/${asset.id}`;
}

function parseSceneTags(raw: string): string[] {
  return raw
    .split(/[,，、/\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 6);
}

interface BrandAssetMutationResponse {
  asset?: BrandAssetMeta | BrandScreenshotMeta;
  profile: ProductProfileRecord;
}

export function BrandVisualPackSection({
  enterpriseId,
  profile,
  canEdit,
  evidenceItems = [],
  onCommitStyleChange,
  onBrandAssetsChanged,
}: {
  enterpriseId?: string;
  profile: ProductProfileRecord;
  canEdit: boolean;
  evidenceItems?: EvidenceItemRecord[];
  onCommitStyleChange: (patch: Partial<Pick<ProductProfileRecord, 'brandAccent' | 'brandDefaultTheme' | 'brandFontStyle'>>) => void;
  onBrandAssetsChanged?: (nextProfile: ProductProfileRecord) => void;
}) {
  const { notify } = useToast();
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [urlInputKind, setUrlInputKind] = useState<'logo' | 'logo_dark' | 'screenshot' | null>(null);
  const [urlValue, setUrlValue] = useState('');
  const [shotTitle, setShotTitle] = useState('');
  const [shotSceneTags, setShotSceneTags] = useState('');
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const [evidencePickerOpen, setEvidencePickerOpen] = useState(false);
  const [editingShotId, setEditingShotId] = useState<string | null>(null);
  const [editShotTitle, setEditShotTitle] = useState('');
  const [editShotCaption, setEditShotCaption] = useState('');
  const [editShotTags, setEditShotTags] = useState('');

  const logoFileRef = useRef<HTMLInputElement>(null);
  const logoDarkFileRef = useRef<HTMLInputElement>(null);
  const shotFileRef = useRef<HTMLInputElement>(null);

  const brandAccent = profile.brandAccent ?? '';
  const displayedHex = hexDraft ?? brandAccent;
  const brandDefaultTheme: BrandCardTheme = profile.brandDefaultTheme ?? 'glass';
  const brandFontStyle: BrandFontStyle = profile.brandFontStyle ?? 'modern_sans';
  const screenshots = profile.brandScreenshots ?? [];

  const imageEvidenceFiles: Array<{ item: EvidenceItemRecord; file: EvidenceFileRecord }> = [];
  for (const item of evidenceItems) {
    if (item.status !== 'active') continue;
    for (const file of item.files) {
      if (isImageMime(file.mimeType)) {
        imageEvidenceFiles.push({ item, file });
      }
    }
  }

  function commitHex(raw: string) {
    const trimmed = raw.trim();
    setHexDraft(null);
    if (!trimmed) {
      if (brandAccent !== '') onCommitStyleChange({ brandAccent: '' });
      return;
    }
    const normalized = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
    if (!/^#[0-9a-fA-F]{6}$/.test(normalized)) {
      notify('品牌主色需为 6 位十六进制格式，如 #4f46e5', 'error');
      return;
    }
    if (normalized.toLowerCase() !== brandAccent.toLowerCase()) {
      onCommitStyleChange({ brandAccent: normalized.toLowerCase() });
    }
  }

  async function applyProfileResponse(res: BrandAssetMutationResponse, successMsg: string) {
    if (res.profile && onBrandAssetsChanged) {
      onBrandAssetsChanged(res.profile);
    }
    notify(successMsg, 'success');
  }

  async function handleFileUpload(kind: 'logo' | 'logo_dark' | 'screenshot', file: File) {
    if (!enterpriseId) return;
    if (!isImageMime(file.type)) {
      notify('仅支持上传 PNG、JPG 或 WebP 图片', 'error');
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      notify('图片大小须在 12MB 以内', 'error');
      return;
    }
    setBusySlot(kind);
    try {
      const fd = new FormData();
      fd.append('kind', kind);
      fd.append('file', file);
      if (kind === 'screenshot') {
        const baseTitle = shotTitle.trim() || file.name.replace(/\.[^.]+$/, '').slice(0, 40);
        fd.append('title', baseTitle);
        const tags = parseSceneTags(shotSceneTags);
        if (tags.length > 0) fd.append('sceneTags', JSON.stringify(tags));
      }
      const res = await apiUploadFormData<BrandAssetMutationResponse>(
        `/api/enterprises/${enterpriseId}/product-profile/brand-assets`,
        fd,
      );
      if (kind === 'screenshot') {
        setShotTitle('');
        setShotSceneTags('');
      }
      const label = kind === 'logo' ? '主 Logo' : kind === 'logo_dark' ? '反白 Logo' : '产品截图';
      await applyProfileResponse(res, `${label}已上传至品牌视觉包`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '上传品牌资产失败', 'error');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleUrlImport() {
    if (!enterpriseId || !urlInputKind) return;
    const trimmed = urlValue.trim();
    if (!trimmed.startsWith('https://')) {
      notify('请填写公开的 HTTPS 图片链接（已拦截 http 与内网地址）', 'error');
      return;
    }
    setBusySlot(urlInputKind);
    try {
      const body: Record<string, unknown> = {
        kind: urlInputKind,
        imageUrl: trimmed,
      };
      if (urlInputKind === 'screenshot') {
        body.title = shotTitle.trim() || '产品截图';
        const tags = parseSceneTags(shotSceneTags);
        if (tags.length > 0) body.sceneTags = tags;
      }
      const res = await apiRequest<BrandAssetMutationResponse>(
        `/api/enterprises/${enterpriseId}/product-profile/brand-assets`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        },
      );
      setUrlValue('');
      setUrlInputKind(null);
      if (urlInputKind === 'screenshot') {
        setShotTitle('');
        setShotSceneTags('');
      }
      const label = urlInputKind === 'logo' ? '主 Logo' : urlInputKind === 'logo_dark' ? '反白 Logo' : '产品截图';
      await applyProfileResponse(res, `已从公开链接导入${label}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '拉取公开图片失败', 'error');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleCiteEvidence(item: EvidenceItemRecord, file: EvidenceFileRecord) {
    if (!enterpriseId) return;
    setBusySlot(`ev:${file.id}`);
    try {
      const tags = parseSceneTags(shotSceneTags);
      const res = await apiRequest<BrandAssetMutationResponse>(
        `/api/enterprises/${enterpriseId}/product-profile/brand-assets`,
        {
          method: 'POST',
          body: JSON.stringify({
            kind: 'screenshot',
            evidenceFileId: file.id,
            title: shotTitle.trim() || item.title.slice(0, 40) || file.filename.slice(0, 40),
            sceneTags: tags.length > 0 ? tags : undefined,
          }),
        },
      );
      setEvidencePickerOpen(false);
      setShotTitle('');
      setShotSceneTags('');
      await applyProfileResponse(res, `已引用证据「${item.code}」的图片至截图库`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '引用证据图片失败', 'error');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleDeleteAsset(assetId: string, label: string) {
    if (!enterpriseId) return;
    setBusySlot(`del:${assetId}`);
    try {
      const res = await apiRequest<BrandAssetMutationResponse>(
        `/api/enterprises/${enterpriseId}/product-profile/brand-assets/${assetId}`,
        { method: 'DELETE' },
      );
      await applyProfileResponse(res, `已移除${label}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : `移除${label}失败`, 'error');
    } finally {
      setBusySlot(null);
    }
  }

  function startEditShot(shot: BrandScreenshotMeta) {
    setEditingShotId(shot.id);
    setEditShotTitle(shot.title || '');
    setEditShotCaption(shot.caption || '');
    setEditShotTags((shot.sceneTags ?? []).join(' '));
  }

  async function handleSaveShotEdit(assetId: string) {
    if (!enterpriseId) return;
    const trimmedTitle = editShotTitle.trim();
    if (!trimmedTitle) {
      notify('截图标题不能为空', 'error');
      return;
    }
    setBusySlot(`edit:${assetId}`);
    try {
      const res = await apiRequest<BrandAssetMutationResponse>(
        `/api/enterprises/${enterpriseId}/product-profile/brand-assets/${assetId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            title: trimmedTitle,
            caption: editShotCaption.trim(),
            sceneTags: parseSceneTags(editShotTags),
          }),
        },
      );
      setEditingShotId(null);
      await applyProfileResponse(res, '截图信息已更新');
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新截图信息失败', 'error');
    } finally {
      setBusySlot(null);
    }
  }

  function renderLogoSlot(slot: 'logo' | 'logo_dark', asset: BrandAssetMeta | null | undefined, label: string, hint: string) {
    const isDark = slot === 'logo_dark';
    const previewUrl = enterpriseId ? resolveBrandAssetUrl(enterpriseId, asset) : '';
    const fileRef = isDark ? logoDarkFileRef : logoFileRef;
    const isBusy = busySlot === slot || (asset ? busySlot === `del:${asset.id}` : false);

    return (
      <div className="bvp-logo-slot">
        <div className="bvp-logo-slot-head">
          <strong style={{ fontSize: 12.5 }}>{label}</strong>
          {asset && canEdit && enterpriseId && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
              aria-label={`删除${label}`}
              disabled={isBusy}
              onClick={() => void handleDeleteAsset(asset.id, label)}
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
        <div className={`bvp-logo-preview ${isDark ? 'is-dark' : ''}`}>
          {previewUrl ? (
            <img src={previewUrl} alt={label} />
          ) : (
            <span style={{ fontSize: 11.5, color: isDark ? 'rgba(226,232,240,0.65)' : 'var(--fg-muted)' }}>
              {hint}
            </span>
          )}
        </div>
        {canEdit && enterpriseId && (
          <div className="bvp-logo-actions">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void handleFileUpload(slot, file);
              }}
            />
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="ui-btn ui-btn-sm"
                disabled={isBusy}
                onClick={() => fileRef.current?.click()}
              >
                {busySlot === slot ? <Loader2 size={12} className="spin" /> : <Upload size={12} />}
                本地上传
              </button>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                disabled={isBusy}
                onClick={() => {
                  setUrlInputKind(urlInputKind === slot ? null : slot);
                  setUrlValue('');
                }}
              >
                <Link2 size={12} /> 贴 HTTPS 链接
              </button>
            </div>
            {urlInputKind === slot && (
              <div className="row" style={{ gap: 6 }}>
                <input
                  className="ui-input mono"
                  style={{ flex: 1, minWidth: 0, height: 30, fontSize: 12 }}
                  placeholder="https://example.com/logo.png"
                  value={urlValue}
                  onChange={(e) => setUrlValue(e.target.value)}
                />
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  disabled={isBusy}
                  onClick={() => void handleUrlImport()}
                >
                  导入
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <section id="doc-sec-brand-visual" className="doc-card-section bvp-section-card">
      <div className="doc-card-head">
        <h3 className="doc-section-title" style={{ flex: 'none' }}>
          <span className="row-nowrap" style={{ gap: 6 }}>
            <Palette size={14} style={{ color: 'var(--brand-primary)' }} />
            品牌视觉包
          </span>
        </h3>
        <span className="muted" style={{ fontSize: 12 }}>
          Logo · 品牌色 · 卡片风格 · 产品截图库（自动叠加高清卡片与视频片尾）
        </span>
      </div>

      {/* Dual-slot Logo */}
      <div className="bvp-logo-grid">
        {renderLogoSlot('logo', profile.brandLogo, '主 Logo', '浅色背景卡片与默认使用')}
        {renderLogoSlot(
          'logo_dark',
          profile.brandLogoDark,
          '深色底反白 Logo（可选）',
          '未传时深色卡片自动衬浅色底托',
        )}
      </div>

      {/* Brand Accent + Default Theme + Safe Font Style */}
      <div className="bvp-style-grid">
          <div className="ui-label">
            品牌主色
            <div className="bvp-color-field">
              <input
                type="color"
                className="bvp-color-swatch"
                aria-label="选择品牌主色"
                disabled={!canEdit}
                value={/^#[0-9a-fA-F]{6}$/.test(displayedHex) ? displayedHex : '#2b6bff'}
                onChange={(e) => onCommitStyleChange({ brandAccent: e.target.value.toLowerCase() })}
              />
              <input
                type="text"
                className="ui-input mono"
                style={{ flex: 1, minWidth: 0, height: 34, fontSize: 12.5 }}
                placeholder="#2b6bff"
                disabled={!canEdit}
                value={displayedHex}
                onChange={(e) => setHexDraft(e.target.value)}
                onBlur={() => commitHex(displayedHex)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    commitHex(displayedHex);
                  }
                }}
              />
            </div>
          </div>

          <label className="ui-label">
            默认卡片主题
            <AppSelect
              disabled={!canEdit}
              value={brandDefaultTheme}
              onChange={(v) => onCommitStyleChange({ brandDefaultTheme: v as BrandCardTheme })}
              options={CARD_THEME_OPTIONS}
            />
          </label>

          <label className="ui-label">
            内置安全字体风格
            <AppSelect
              disabled={!canEdit}
              value={brandFontStyle}
              onChange={(v) => onCommitStyleChange({ brandFontStyle: v as BrandFontStyle })}
              options={FONT_STYLE_OPTIONS}
            />
          </label>
        </div>

        {/* Light Screenshot Library (max 8) */}
        <div className="bvp-divider stack" style={{ gap: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div className="row-nowrap" style={{ gap: 6 }}>
              <ImageIcon size={13} style={{ color: 'var(--fg-secondary)' }} />
              <strong style={{ fontSize: 12.5 }}>标准产品截图库</strong>
              <span className="muted" style={{ fontSize: 11.5 }}>
                {screenshots.length}/{MAX_SCREENSHOTS}
              </span>
            </div>
            {canEdit && enterpriseId && screenshots.length < MAX_SCREENSHOTS && (
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <input
                  ref={shotFileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handleFileUpload('screenshot', file);
                  }}
                />
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  disabled={busySlot === 'screenshot'}
                  onClick={() => shotFileRef.current?.click()}
                >
                  {busySlot === 'screenshot' ? <Loader2 size={12} className="spin" /> : <ImagePlus size={12} />}
                  上传截图
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  onClick={() => {
                    setUrlInputKind(urlInputKind === 'screenshot' ? null : 'screenshot');
                    setEvidencePickerOpen(false);
                    setUrlValue('');
                  }}
                >
                  <Link2 size={12} /> 贴 HTTPS 链接
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  onClick={() => {
                    setEvidencePickerOpen((v) => !v);
                    setUrlInputKind(null);
                  }}
                >
                  <ShieldCheck size={12} /> 从 L2 证据图片一键引用
                </button>
              </div>
            )}
          </div>

          {canEdit && enterpriseId && screenshots.length < MAX_SCREENSHOTS && (urlInputKind === 'screenshot' || evidencePickerOpen) && (
            <div className="ui-card-subtle stack" style={{ gap: 8, padding: 10 }}>
              <div className="grid-2" style={{ gap: 8 }}>
                <input
                  className="ui-input"
                  style={{ height: 32, fontSize: 12.5 }}
                  placeholder="截图标题（如：AI 群聊协作界面）"
                  value={shotTitle}
                  onChange={(e) => setShotTitle(e.target.value)}
                />
                <input
                  className="ui-input"
                  style={{ height: 32, fontSize: 12.5 }}
                  placeholder="适用场景标签（空格或逗号分隔）"
                  value={shotSceneTags}
                  onChange={(e) => setShotSceneTags(e.target.value)}
                />
              </div>
              <div className="bvp-tag-row">
                {SCENE_TAG_PRESETS.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className="bvp-tag"
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      const existing = parseSceneTags(shotSceneTags);
                      if (!existing.includes(tag)) {
                        setShotSceneTags([...existing, tag].join(' '));
                      }
                    }}
                  >
                    + {tag}
                  </button>
                ))}
              </div>
              {urlInputKind === 'screenshot' && (
                <div className="row" style={{ gap: 6 }}>
                  <input
                    className="ui-input mono"
                    style={{ flex: 1, minWidth: 0, height: 32, fontSize: 12 }}
                    placeholder="https://example.com/screenshot.png"
                    value={urlValue}
                    onChange={(e) => setUrlValue(e.target.value)}
                  />
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={busySlot === 'screenshot'}
                    onClick={() => void handleUrlImport()}
                  >
                    导入截图
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
                    aria-label="取消"
                    onClick={() => setUrlInputKind(null)}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
              {evidencePickerOpen && (
                <div className="stack" style={{ gap: 6 }}>
                  {imageEvidenceFiles.length === 0 ? (
                    <div className="muted" style={{ fontSize: 12 }}>
                      当前 L2 事实证据库中暂无 PNG/JPG/WebP 图片文件，可先在下方「事实证据」上传或直接上传截图。
                    </div>
                  ) : (
                    <div className="bvp-evidence-grid">
                      {imageEvidenceFiles.map(({ item, file }) => (
                        <button
                          key={file.id}
                          type="button"
                          className="studio-brand-picker-item"
                          disabled={busySlot === `ev:${file.id}`}
                          onClick={() => void handleCiteEvidence(item, file)}
                        >
                          <div className="studio-brand-picker-thumb is-cover">
                            <img
                              src={`/api/enterprises/${enterpriseId}/evidence/files/${file.id}/download`}
                              alt={file.filename}
                            />
                          </div>
                          <span style={{ fontSize: 11.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.code} · {item.title}
                          </span>
                          <span className="muted" style={{ fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {file.filename}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {screenshots.length === 0 ? (
            <div className="muted" style={{ fontSize: 12.5 }}>
              暂未配置产品截图。上传或引用 L2 证据图后，AI 生成图文卡片与短视频分镜时会自动匹配真实产品界面。
            </div>
          ) : (
            <div className="bvp-shot-grid">
              {screenshots.map((shot) => {
                const isEditingShot = editingShotId === shot.id;
                return (
                  <div key={shot.id} className="bvp-shot-card">
                    <div className="bvp-shot-thumb">
                      {enterpriseId && (
                        <img
                          src={resolveBrandAssetUrl(enterpriseId, shot)}
                          alt={shot.title || shot.filename}
                        />
                      )}
                    </div>
                    {isEditingShot ? (
                      <div className="stack" style={{ gap: 6 }}>
                        <input
                          className="ui-input"
                          style={{ height: 28, fontSize: 12 }}
                          placeholder="截图标题"
                          value={editShotTitle}
                          onChange={(e) => setEditShotTitle(e.target.value)}
                        />
                        <input
                          className="ui-input"
                          style={{ height: 28, fontSize: 12 }}
                          placeholder="说明备注（可选）"
                          value={editShotCaption}
                          onChange={(e) => setEditShotCaption(e.target.value)}
                        />
                        <input
                          className="ui-input"
                          style={{ height: 28, fontSize: 12 }}
                          placeholder="场景标签（空格或逗号分隔）"
                          value={editShotTags}
                          onChange={(e) => setEditShotTags(e.target.value)}
                        />
                        <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            disabled={busySlot === `edit:${shot.id}`}
                            onClick={() => setEditingShotId(null)}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-primary"
                            disabled={busySlot === `edit:${shot.id}`}
                            onClick={() => void handleSaveShotEdit(shot.id)}
                          >
                            {busySlot === `edit:${shot.id}` ? '保存中…' : '保存'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="row" style={{ justifyContent: 'space-between', gap: 4 }}>
                          <span
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={shot.title || shot.filename}
                          >
                            {shot.title || shot.filename}
                          </span>
                          {canEdit && enterpriseId && (
                            <div className="row" style={{ gap: 2, flex: 'none' }}>
                              <button
                                type="button"
                                className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
                                aria-label={`编辑截图 ${shot.title || shot.filename}`}
                                disabled={busySlot === `del:${shot.id}`}
                                onClick={() => startEditShot(shot)}
                              >
                                <Pencil size={12} />
                              </button>
                              <button
                                type="button"
                                className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
                                aria-label={`删除截图 ${shot.title || shot.filename}`}
                                disabled={busySlot === `del:${shot.id}`}
                                onClick={() => void handleDeleteAsset(shot.id, '产品截图')}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          )}
                        </div>
                        {shot.caption && (
                          <div className="muted" style={{ fontSize: 11, lineHeight: 1.35 }}>
                            {shot.caption}
                          </div>
                        )}
                        {shot.sceneTags?.length > 0 && (
                          <div className="bvp-tag-row">
                            {shot.sceneTags.map((tag) => (
                              <span key={tag} className="bvp-tag">
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
    </section>
  );
}
