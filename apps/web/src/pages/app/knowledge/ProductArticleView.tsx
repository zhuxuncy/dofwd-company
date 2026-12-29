import {
  Check,
  ExternalLink,
  Globe,
  Link2,
  Loader2,
  Megaphone,
  MessageSquareQuote,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type {
  EvidenceItemRecord,
  ProductProfileRecord,
  ProductValueProp,
} from '../../../api/client';
import { BrandVisualPackSection, resolveBrandAssetUrl } from './BrandVisualPackSection';
import { ProductDemoAccountsSection } from './ProductDemoAccountsSection';

export interface EditableProductProfile
  extends Omit<ProductProfileRecord, 'operatingPrinciples'> {
  operatingPrinciples: string[];
}

export type ArticleSaveStatus = 'idle' | 'saving' | 'saved' | 'draft' | 'error';

/**
 * Notion / Feishu-doc style living article for L1 Product Profile.
 * Zero visible form inputs in reading mode; clicking any single heading, property, prose block,
 * value prop, bullet row, or chip area switches ONLY that element into an inline editor.
 */
export function ProductArticleView({
  enterpriseId,
  profile,
  canEdit,
  saveStatus,
  errorText,
  evidenceItems,
  hideStatusRow = false,
  onCommitChange,
  onBrandAssetsChanged,
}: {
  enterpriseId?: string;
  profile: EditableProductProfile;
  canEdit: boolean;
  saveStatus: ArticleSaveStatus;
  errorText?: string;
  evidenceItems?: EvidenceItemRecord[];
  hideStatusRow?: boolean;
  onCommitChange: (next: EditableProductProfile) => void;
  onBrandAssetsChanged?: (next: ProductProfileRecord) => void;
}) {
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [draftVp, setDraftVp] = useState<ProductValueProp>({ title: '', detail: '' });
  const [chipDraft, setChipDraft] = useState('');

  function startTextEdit(key: string, initial: string) {
    if (!canEdit) return;
    setEditingKey(key);
    setDraftText(initial);
  }

  function cancelEdit() {
    setEditingKey(null);
    setDraftText('');
    setChipDraft('');
  }

  function commitScalar(
    field: 'productName' | 'tagline' | 'websiteUrl' | 'downloadUrl' | 'ctaText' | 'brandTone' | 'summary',
    raw: string,
  ) {
    const trimmed = raw.trim();
    setEditingKey(null);
    if (field === 'productName' && !trimmed) {
      // Never commit an empty product name; restore previous non-empty display value.
      return;
    }
    if (trimmed === (profile[field] ?? '').trim()) return;
    onCommitChange({ ...profile, [field]: trimmed });
  }

  function startVpEdit(idx: number) {
    if (!canEdit) return;
    const item = profile.valueProps[idx] ?? { title: '', detail: '' };
    setEditingKey(`vp:${idx}`);
    setDraftVp({ title: item.title, detail: item.detail, proofHint: item.proofHint });
  }

  function commitVp(idx: number) {
    const title = draftVp.title.trim();
    const detail = draftVp.detail.trim();
    setEditingKey(null);
    const next = [...profile.valueProps];
    if (!title && !detail) {
      next.splice(idx, 1);
    } else {
      next[idx] = { title: title || '未命名卖点', detail, proofHint: draftVp.proofHint };
    }
    onCommitChange({ ...profile, valueProps: next });
  }

  function addVp() {
    if (!canEdit) return;
    const idx = profile.valueProps.length;
    setDraftVp({ title: '', detail: '' });
    setEditingKey(`vp:${idx}`);
  }

  function removeVp(idx: number) {
    setEditingKey(null);
    onCommitChange({
      ...profile,
      valueProps: profile.valueProps.filter((_, i) => i !== idx),
    });
  }

  function commitListRow(
    field: 'useCases' | 'differentiators' | 'operatingPrinciples',
    idx: number,
    raw: string,
    isNew = false,
  ) {
    const trimmed = raw.trim();
    setEditingKey(null);
    setDraftText('');
    const current = profile[field];
    if (isNew) {
      if (!trimmed) return;
      onCommitChange({ ...profile, [field]: [...current, trimmed] });
      return;
    }
    if (!trimmed) {
      onCommitChange({ ...profile, [field]: current.filter((_, i) => i !== idx) });
      return;
    }
    if (trimmed === current[idx]) return;
    const next = [...current];
    next[idx] = trimmed;
    onCommitChange({ ...profile, [field]: next });
  }

  function removeListRow(
    field: 'useCases' | 'differentiators' | 'operatingPrinciples',
    idx: number,
  ) {
    setEditingKey(null);
    onCommitChange({
      ...profile,
      [field]: profile[field].filter((_, i) => i !== idx),
    });
  }

  function commitChipAdd(field: 'targetAudiences' | 'forbiddenClaims', raw: string) {
    const parts = raw
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setEditingKey(null);
    setChipDraft('');
    if (parts.length === 0) return;
    const current = profile[field];
    const maxItems = field === 'forbiddenClaims' ? 30 : 20;
    const seen = new Set(current);
    const next = [...current];
    for (const part of parts) {
      if (seen.has(part) || next.length >= maxItems) continue;
      seen.add(part);
      next.push(part);
    }
    if (next.length !== current.length) {
      onCommitChange({ ...profile, [field]: next });
    }
  }

  function removeChip(field: 'targetAudiences' | 'forbiddenClaims', idx: number) {
    onCommitChange({
      ...profile,
      [field]: profile[field].filter((_, i) => i !== idx),
    });
  }

  function renderPropertyRow(opts: {
    key: 'websiteUrl' | 'downloadUrl' | 'ctaText' | 'brandTone';
    label: string;
    icon: React.ReactNode;
    placeholder: string;
    isUrl?: boolean;
  }) {
    const value = profile[opts.key] ?? '';
    const isEditing = editingKey === opts.key;
    return (
      <div key={opts.key} className="doc-prop-row">
        <span className="doc-prop-key">
          {opts.icon}
          {opts.label}
        </span>
        <div className="doc-prop-val-wrap">
          {isEditing ? (
            <input
              type="text"
              autoFocus
              className={`doc-inline-input doc-prop-input ${opts.isUrl ? 'mono' : ''}`}
              placeholder={opts.placeholder}
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              onBlur={() => commitScalar(opts.key, draftText)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  commitScalar(opts.key, draftText);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelEdit();
                }
              }}
            />
          ) : (
            <div
              role={canEdit ? 'button' : undefined}
              tabIndex={canEdit ? 0 : undefined}
              title={canEdit ? '点击修改' : undefined}
              className={`doc-prop-val doc-editable ${canEdit ? 'is-interactive' : ''} ${!value ? 'is-placeholder' : ''} ${opts.isUrl && value ? 'mono' : ''}`}
              onClick={() => startTextEdit(opts.key, value)}
              onKeyDown={(e) => {
                if (canEdit && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  startTextEdit(opts.key, value);
                }
              }}
            >
              {value || (canEdit ? opts.placeholder : '未填写')}
            </div>
          )}
          {opts.isUrl && value && !isEditing && (
            <a
              href={value}
              target="_blank"
              rel="noreferrer"
              className="doc-prop-link"
              title="在新标签页打开"
              onClick={(e) => e.stopPropagation()}
            >
              <ExternalLink size={13} />
            </a>
          )}
        </div>
      </div>
    );
  }

  function renderBulletSection(opts: {
    field: 'useCases' | 'differentiators' | 'operatingPrinciples';
    title: string;
    placeholder: string;
    addLabel: string;
    danger?: boolean;
  }) {
    const items = profile[opts.field];
    const addingNew = editingKey === `${opts.field}:new`;
    return (
      <section className={opts.danger ? 'stack' : 'doc-section'} style={opts.danger ? { gap: 8 } : undefined}>
        <h3 className="doc-section-title">
          <span>{opts.title}</span>
        </h3>
        <div className="doc-bullet-list">
          {items.map((item, idx) => {
            const rowKey = `${opts.field}:${idx}`;
            if (editingKey === rowKey) {
              return (
                <div key={rowKey} className="doc-bullet-editor">
                  <input
                    type="text"
                    autoFocus
                    className="doc-inline-input"
                    placeholder={opts.placeholder}
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    onBlur={() => commitListRow(opts.field, idx, draftText)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        commitListRow(opts.field, idx, draftText);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEdit();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
                    aria-label="删除此条"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => removeListRow(opts.field, idx)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            }
            return (
              <div
                key={rowKey}
                role={canEdit ? 'button' : undefined}
                tabIndex={canEdit ? 0 : undefined}
                title={canEdit ? '点击修改' : undefined}
                className={`doc-bullet-row doc-editable ${canEdit ? 'is-interactive' : ''}`}
                onClick={() => startTextEdit(rowKey, item)}
                onKeyDown={(e) => {
                  if (canEdit && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    startTextEdit(rowKey, item);
                  }
                }}
              >
                <span className={`doc-bullet-dot ${opts.danger ? 'is-danger' : ''}`} aria-hidden="true" />
                <span style={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }}>{item}</span>
              </div>
            );
          })}

          {items.length === 0 && !addingNew && (
            <div className="muted" style={{ fontSize: 13.5, padding: '2px 0' }}>
              {canEdit ? '暂未填写' : '暂无内容'}
            </div>
          )}

          {addingNew && (
            <div className="doc-bullet-editor">
              <input
                type="text"
                autoFocus
                className="doc-inline-input"
                placeholder={opts.placeholder}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                onBlur={() => commitListRow(opts.field, items.length, draftText, true)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    commitListRow(opts.field, items.length, draftText, true);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelEdit();
                  }
                }}
              />
            </div>
          )}

          {canEdit && !addingNew && (
            <button
              type="button"
              className="doc-add-btn"
              onClick={() => {
                setDraftText('');
                setEditingKey(`${opts.field}:new`);
              }}
            >
              <Plus size={13} /> {opts.addLabel}
            </button>
          )}
        </div>
      </section>
    );
  }

  function renderChipSection(opts: {
    id?: string;
    field: 'targetAudiences' | 'forbiddenClaims';
    title: string;
    hint?: string;
    placeholder: string;
    danger?: boolean;
  }) {
    const items = profile[opts.field];
    const adding = editingKey === `${opts.field}:add`;
    return (
      <section id={opts.id} className="doc-section">
        <h3 className="doc-section-title">
          <span>{opts.title}</span>
          {opts.hint && <span className="muted" style={{ fontSize: 11.5, fontWeight: 400 }}>{opts.hint}</span>}
        </h3>
        <div className="doc-chip-list">
          {items.map((chip, idx) => (
            <span
              key={`${chip}-${idx}`}
              className={`tp-chip ${opts.danger ? 'is-danger' : ''}`}
            >
              <span>{chip}</span>
              {canEdit && (
                <button
                  type="button"
                  className="tp-chip-x"
                  aria-label={`移除 ${chip}`}
                  onClick={() => removeChip(opts.field, idx)}
                >
                  <X size={11} />
                </button>
              )}
            </span>
          ))}
          {items.length === 0 && !adding && !canEdit && (
            <span className="muted" style={{ fontSize: 13 }}>未填写</span>
          )}
          {canEdit && (
            adding ? (
              <input
                type="text"
                autoFocus
                className="doc-chip-inline-input"
                placeholder={opts.placeholder}
                value={chipDraft}
                onChange={(e) => setChipDraft(e.target.value)}
                onBlur={() => commitChipAdd(opts.field, chipDraft)}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ',') && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    commitChipAdd(opts.field, chipDraft);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelEdit();
                  }
                }}
              />
            ) : (
              <button
                type="button"
                className="doc-chip-add-btn"
                onClick={() => {
                  setChipDraft('');
                  setEditingKey(`${opts.field}:add`);
                }}
              >
                <Plus size={11} /> 添加
              </button>
            )
          )}
        </div>
      </section>
    );
  }

  const heroLogoUrl =
    enterpriseId && profile.brandLogo
      ? resolveBrandAssetUrl(enterpriseId, profile.brandLogo)
      : '';

  return (
    <article className="doc-article" aria-label="产品档案文档">
      {!hideStatusRow && (
        <div className="doc-status-row">
          {saveStatus === 'saving' && (
            <span className="doc-status-pill">
              <Loader2 size={12} className="spin" /> 正在保存…
            </span>
          )}
          {saveStatus === 'saved' && (
            <span className="doc-status-pill is-saved">
              <Check size={12} /> 已保存
            </span>
          )}
          {saveStatus === 'draft' && (
            <span className="doc-status-pill is-draft">
              <Sparkles size={12} /> AI 草稿待确认
            </span>
          )}
          {saveStatus === 'error' && (
            <span className="doc-status-pill is-error">
              保存失败{errorText ? `：${errorText}` : ''}
            </span>
          )}
          {saveStatus === 'idle' && canEdit && (
            <span className="doc-status-pill">点击任意内容即可就地修改</span>
          )}
        </div>
      )}

      {/* Document Hero Card: Product Name, Tagline & Key Properties */}
      <section id="doc-sec-hero" className="doc-card-section doc-hero-card">
        <header className="doc-hero">
          <div className="doc-hero-top">
            {heroLogoUrl && (
              <div className="doc-hero-logo" aria-hidden="true">
                <img src={heroLogoUrl} alt="" />
              </div>
            )}
            <div className="doc-hero-meta">
              {editingKey === 'productName' ? (
                <input
                  type="text"
                  autoFocus
                  className="doc-inline-input doc-title-input"
                  placeholder="填写产品名称…"
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                  onBlur={() => commitScalar('productName', draftText)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      commitScalar('productName', draftText);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelEdit();
                    }
                  }}
                />
              ) : (
                <h2
                  role={canEdit ? 'button' : undefined}
                  tabIndex={canEdit ? 0 : undefined}
                  title={canEdit ? '点击修改产品名称' : undefined}
                  className={`doc-title doc-editable ${canEdit ? 'is-interactive' : ''} ${!profile.productName ? 'is-placeholder' : ''}`}
                  onClick={() => startTextEdit('productName', profile.productName)}
                  onKeyDown={(e) => {
                    if (canEdit && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      startTextEdit('productName', profile.productName);
                    }
                  }}
                >
                  {profile.productName || '点击填写产品名称…'}
                </h2>
              )}

              {editingKey === 'tagline' ? (
                <input
                  type="text"
                  autoFocus
                  className="doc-inline-input doc-tagline-input"
                  placeholder="用一句话概括产品定位…"
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                  onBlur={() => commitScalar('tagline', draftText)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      commitScalar('tagline', draftText);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelEdit();
                    }
                  }}
                />
              ) : (
                <p
                  role={canEdit ? 'button' : undefined}
                  tabIndex={canEdit ? 0 : undefined}
                  title={canEdit ? '点击修改一句话定位' : undefined}
                  className={`doc-tagline doc-editable ${canEdit ? 'is-interactive' : ''} ${!profile.tagline ? 'is-placeholder' : ''}`}
                  onClick={() => startTextEdit('tagline', profile.tagline)}
                  onKeyDown={(e) => {
                    if (canEdit && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      startTextEdit('tagline', profile.tagline);
                    }
                  }}
                >
                  {profile.tagline || (canEdit ? '点击补充一句话定位（Slogan）…' : '未填写一句话定位')}
                </p>
              )}
            </div>
          </div>
        </header>

        {/* Clean 2-column Property Grid */}
        <div className="doc-props-grid">
          {renderPropertyRow({
            key: 'websiteUrl',
            label: '官网链接',
            icon: <Globe size={13} />,
            placeholder: 'https://example.com/',
            isUrl: true,
          })}
          {renderPropertyRow({
            key: 'downloadUrl',
            label: '导流链接',
            icon: <Link2 size={13} />,
            placeholder: '落地页默认导流地址',
            isUrl: true,
          })}
          {renderPropertyRow({
            key: 'ctaText',
            label: '行动文案',
            icon: <Megaphone size={13} />,
            placeholder: '例如：免费体验 Web 端',
          })}
          {renderPropertyRow({
            key: 'brandTone',
            label: '品牌口吻',
            icon: <MessageSquareQuote size={13} />,
            placeholder: '例如：克制专业、场景导向、不夸大',
          })}
        </div>
      </section>

      {/* REQ-043 Phase 1: L1 Brand Visual Pack */}
      <BrandVisualPackSection
        enterpriseId={enterpriseId}
        profile={profile}
        canEdit={canEdit}
        evidenceItems={evidenceItems}
        onCommitStyleChange={(patch) => onCommitChange({ ...profile, ...patch })}
        onBrandAssetsChanged={onBrandAssetsChanged}
      />

      <ProductDemoAccountsSection
        enterpriseId={enterpriseId}
        canEdit={canEdit}
      />

      {/* Product Summary Prose */}
      <section id="doc-sec-summary" className="doc-card-section">
        <h3 className="doc-section-title">产品简介</h3>
        {editingKey === 'summary' ? (
          <div className="doc-inline-block-editor">
            <textarea
              autoFocus
              rows={4}
              className="doc-inline-textarea"
              placeholder="用 2-3 句话讲清楚产品是什么、解决谁的什么痛点…"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              onBlur={() => commitScalar('summary', draftText)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  commitScalar('summary', draftText);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelEdit();
                }
              }}
            />
            <div className="doc-inline-actions">
              <span className="muted" style={{ fontSize: 11.5 }}>失焦或 ⌘↵ 保存 · Esc 取消</span>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={cancelEdit}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => commitScalar('summary', draftText)}
                >
                  完成
                </button>
              </div>
            </div>
          </div>
        ) : (
          <p
            role={canEdit ? 'button' : undefined}
            tabIndex={canEdit ? 0 : undefined}
            title={canEdit ? '点击修改产品简介' : undefined}
            className={`doc-prose doc-editable ${canEdit ? 'is-interactive' : ''} ${!profile.summary ? 'is-placeholder' : ''}`}
            onClick={() => startTextEdit('summary', profile.summary)}
            onKeyDown={(e) => {
              if (canEdit && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                startTextEdit('summary', profile.summary);
              }
            }}
          >
            {profile.summary || (canEdit ? '点击补充产品简介，说明产品解决谁的什么痛点…' : '暂无产品简介')}
          </p>
        )}
      </section>

      {/* Core Value Propositions */}
      <section id="doc-sec-value-props" className="doc-card-section">
        <h3 className="doc-section-title">核心卖点</h3>
        <div className="doc-vp-list">
          {profile.valueProps.map((prop, idx) => {
            const key = `vp:${idx}`;
            if (editingKey === key) {
              return (
                <div key={key} className="doc-vp-editor">
                  <input
                    type="text"
                    autoFocus
                    className="ui-input"
                    placeholder="卖点标题（如：群聊 AI 协作）"
                    value={draftVp.title}
                    onChange={(e) => setDraftVp({ ...draftVp, title: e.target.value })}
                  />
                  <input
                    type="text"
                    className="ui-input"
                    placeholder="一句话说清具体价值与使用效果"
                    value={draftVp.detail}
                    onChange={(e) => setDraftVp({ ...draftVp, detail: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        commitVp(idx);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEdit();
                      }
                    }}
                  />
                  <div className="doc-inline-actions">
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-danger"
                      onClick={() => removeVp(idx)}
                    >
                      <Trash2 size={12} /> 删除
                    </button>
                    <div className="row" style={{ gap: 6 }}>
                      <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={cancelEdit}>
                        取消
                      </button>
                      <button type="button" className="ui-btn ui-btn-sm ui-btn-primary" onClick={() => commitVp(idx)}>
                        完成
                      </button>
                    </div>
                  </div>
                </div>
              );
            }
            return (
              <div
                key={key}
                role={canEdit ? 'button' : undefined}
                tabIndex={canEdit ? 0 : undefined}
                title={canEdit ? '点击修改这条卖点' : undefined}
                className={`doc-vp-item doc-editable ${canEdit ? 'is-interactive' : ''}`}
                onClick={() => startVpEdit(idx)}
                onKeyDown={(e) => {
                  if (canEdit && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    startVpEdit(idx);
                  }
                }}
              >
                <span className="doc-vp-index">{idx + 1}</span>
                <div className="doc-vp-body">
                  <div className="doc-vp-title">{prop.title || '未命名卖点'}</div>
                  <div className="doc-vp-detail">{prop.detail || '点击补充具体价值说明'}</div>
                </div>
              </div>
            );
          })}

          {editingKey === `vp:${profile.valueProps.length}` && (
            <div className="doc-vp-editor">
              <input
                type="text"
                autoFocus
                className="ui-input"
                placeholder="卖点标题（如：群聊 AI 协作）"
                value={draftVp.title}
                onChange={(e) => setDraftVp({ ...draftVp, title: e.target.value })}
              />
              <input
                type="text"
                className="ui-input"
                placeholder="一句话说清具体价值与使用效果"
                value={draftVp.detail}
                onChange={(e) => setDraftVp({ ...draftVp, detail: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    commitVp(profile.valueProps.length);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelEdit();
                  }
                }}
              />
              <div className="doc-inline-actions" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={cancelEdit}>
                  取消
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  onClick={() => commitVp(profile.valueProps.length)}
                >
                  添加
                </button>
              </div>
            </div>
          )}

          {profile.valueProps.length === 0 && editingKey !== 'vp:0' && (
            <div className="muted" style={{ fontSize: 13.5 }}>暂无核心卖点</div>
          )}

          {canEdit && editingKey !== `vp:${profile.valueProps.length}` && (
            <button type="button" className="doc-add-btn" onClick={addVp}>
              <Plus size={13} /> 添加核心卖点
            </button>
          )}
        </div>
      </section>

      {/* Audience, Scenarios & Differentiators grouped into one clean card */}
      <section id="doc-sec-audience" className="doc-card-section doc-audience-card">
        {renderChipSection({
          field: 'targetAudiences',
          title: '目标受众',
          hint: canEdit ? '回车或逗号添加' : undefined,
          placeholder: '输入受众后回车…',
        })}

        <div className="doc-subsection-divider" />

        {renderBulletSection({
          field: 'useCases',
          title: '典型使用场景',
          placeholder: '描述用户真实触发时刻…',
          addLabel: '添加场景',
        })}

        <div className="doc-subsection-divider" />

        {renderBulletSection({
          field: 'differentiators',
          title: '差异化优势',
          placeholder: '与常见替代方案的核心区分点…',
          addLabel: '添加差异化优势',
        })}
      </section>

      {/* Non-negotiable Guardrails */}
      <div id="doc-sec-guardrails" className="doc-guardrails">
        <div className="row" style={{ gap: 7, fontSize: 12.5, color: 'var(--fg-secondary)' }}>
          <ShieldAlert size={14} style={{ color: 'var(--status-danger)', flex: 'none' }} />
          <strong>经营红线与禁用表述</strong>
          <span className="muted">（常驻 AI 上下文 · 永不裁切）</span>
        </div>

        {renderBulletSection({
          field: 'operatingPrinciples',
          title: '经营取舍原则',
          placeholder: '如：真实体验优先于噱头宣传',
          addLabel: '添加原则',
          danger: true,
        })}

        {renderChipSection({
          field: 'forbiddenClaims',
          title: '禁用夸大话术',
          hint: 'AI 会严格避开',
          placeholder: '输入禁用词后回车…',
          danger: true,
        })}
      </div>
    </article>
  );
}
