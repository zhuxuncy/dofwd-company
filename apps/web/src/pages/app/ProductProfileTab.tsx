import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  FileUp,
  Globe,
  Loader2,
  RotateCcw,
  Save,
  Sparkles,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import {
  apiRequest,
  type ControlSnapshot,
  type EnterpriseSummary,
  type EvidenceItemRecord,
  type KnowledgeDocRecord,
  type ProductProfileRecord,
} from '../../api/client';
import { CardGridSkeleton } from '../../components/AppLoading';
import { DetailDrawer } from '../../components/DetailDrawer';
import { ToolPageShell, type ToolPageTabItem } from '../../components/ToolPageShell';
import { useToast } from '../../components/ToastProvider';
import { SPRING_SNAPPY } from '../../lib/motion';
import { hasPermission } from '../../lib/permissions';
import { EvidenceTab } from './EvidenceTab';
import { KnowledgeBasePanel } from './knowledge/KnowledgeBasePanel';
import { MemoryReviewPanel } from './knowledge/MemoryReviewPanel';
import {
  ProductArticleView,
  type ArticleSaveStatus,
  type EditableProductProfile,
} from './knowledge/ProductArticleView';

type ChapterKey = 'l1' | 'l2' | 'l4' | 'l3';
type ExtractSourceMode = 'text' | 'file' | 'url';

const CHAPTER_DOM_IDS: Record<ChapterKey, string> = {
  l1: 'doc-chapter-profile',
  l2: 'doc-chapter-evidence',
  l4: 'doc-chapter-memory',
  l3: 'doc-chapter-knowledge',
};

const PROFILE_SUB_SECTIONS = [
  { id: 'doc-sec-hero', label: '产品名片' },
  { id: 'doc-sec-brand-visual', label: '品牌视觉包' },
  { id: 'doc-sec-demo-accounts', label: '产品体验账号' },
  { id: 'doc-sec-summary', label: '产品简介' },
  { id: 'doc-sec-value-props', label: '核心卖点' },
  { id: 'doc-sec-audience', label: '受众与场景' },
  { id: 'doc-sec-guardrails', label: '经营红线' },
] as const;

const OBSERVED_SECTION_IDS = PROFILE_SUB_SECTIONS.map((s) => s.id);

function resolveInitialTab(tabParam: string | null, hash: string): ChapterKey {
  if (tabParam === 'l2' || tabParam === 'l3' || tabParam === 'l4' || tabParam === 'l1') {
    return tabParam;
  }
  if (hash === `#${CHAPTER_DOM_IDS.l2}`) return 'l2';
  if (hash === `#${CHAPTER_DOM_IDS.l4}`) return 'l4';
  if (hash === `#${CHAPTER_DOM_IDS.l3}`) return 'l3';
  return 'l1';
}

interface ExtractDraftResponse {
  draft: ProductProfileRecord;
  extractedFields: string[];
  warnings: string[];
  sourceKind: 'text' | 'url';
  modelId: string;
  usedHeuristic: boolean;
}

const EMPTY_PROFILE: EditableProductProfile = {
  productName: '',
  tagline: '',
  websiteUrl: '',
  downloadUrl: '',
  summary: '',
  targetAudiences: [],
  valueProps: [],
  useCases: [],
  differentiators: [],
  ctaText: '',
  brandTone: '',
  forbiddenClaims: [],
  operatingPrinciples: [],
  brandAccent: '',
  brandDefaultTheme: 'glass',
  brandFontStyle: 'modern_sans',
  brandLogo: null,
  brandLogoDark: null,
  brandScreenshots: [],
};

function normalizeProfile(next: ProductProfileRecord | null | undefined): EditableProductProfile {
  if (!next) return { ...EMPTY_PROFILE };
  return {
    productName: next.productName ?? '',
    tagline: next.tagline ?? '',
    websiteUrl: next.websiteUrl ?? '',
    downloadUrl: next.downloadUrl ?? '',
    summary: next.summary ?? '',
    targetAudiences: Array.isArray(next.targetAudiences) ? next.targetAudiences : [],
    valueProps: Array.isArray(next.valueProps) ? next.valueProps : [],
    useCases: Array.isArray(next.useCases) ? next.useCases : [],
    differentiators: Array.isArray(next.differentiators) ? next.differentiators : [],
    ctaText: next.ctaText ?? '',
    brandTone: next.brandTone ?? '',
    forbiddenClaims: Array.isArray(next.forbiddenClaims) ? next.forbiddenClaims : [],
    operatingPrinciples: Array.isArray(next.operatingPrinciples) ? next.operatingPrinciples : [],
    brandAccent: next.brandAccent ?? '',
    brandDefaultTheme: next.brandDefaultTheme ?? 'glass',
    brandFontStyle: next.brandFontStyle ?? 'modern_sans',
    brandLogo: next.brandLogo ?? null,
    brandLogoDark: next.brandLogoDark ?? null,
    brandScreenshots: Array.isArray(next.brandScreenshots) ? next.brandScreenshots : [],
  };
}

function serializeProfile(p: EditableProductProfile): string {
  return JSON.stringify({
    productName: p.productName.trim(),
    tagline: p.tagline.trim(),
    websiteUrl: p.websiteUrl.trim(),
    downloadUrl: p.downloadUrl.trim(),
    summary: p.summary.trim(),
    targetAudiences: p.targetAudiences.map((s) => s.trim()).filter(Boolean),
    valueProps: p.valueProps
      .map((v) => ({
        title: v.title.trim(),
        detail: v.detail.trim(),
        proofHint: v.proofHint?.trim() || undefined,
      }))
      .filter((v) => v.title || v.detail),
    useCases: p.useCases.map((s) => s.trim()).filter(Boolean),
    differentiators: p.differentiators.map((s) => s.trim()).filter(Boolean),
    ctaText: p.ctaText.trim(),
    brandTone: p.brandTone.trim(),
    forbiddenClaims: p.forbiddenClaims.map((s) => s.trim()).filter(Boolean),
    operatingPrinciples: p.operatingPrinciples.map((s) => s.trim()).filter(Boolean),
    brandAccent: (p.brandAccent ?? '').trim(),
    brandDefaultTheme: p.brandDefaultTheme ?? 'glass',
    brandFontStyle: p.brandFontStyle ?? 'modern_sans',
  });
}

export function ProductProfileTab({
  enterprise,
  snapshot,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
}) {
  const { notify } = useToast();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const canEdit = hasPermission(enterprise, 'product:edit');

  const [activeTab, setActiveTab] = useState<ChapterKey>(() =>
    resolveInitialTab(searchParams.get('tab'), location.hash),
  );
  const [activeAnchor, setActiveAnchor] = useState<string>('doc-sec-hero');
  const layoutRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<EditableProductProfile>(EMPTY_PROFILE);
  const [savedSnapshot, setSavedSnapshot] = useState<EditableProductProfile>(EMPTY_PROFILE);
  const [saveStatus, setSaveStatus] = useState<ArticleSaveStatus>('idle');
  const [saveError, setSaveError] = useState('');
  const [draftReviewMode, setDraftReviewMode] = useState(false);
  const saveSeqRef = useRef(0);

  // Live TOC badge counts & L2 evidence items reused for brand visual pack picker
  const [evidenceItems, setEvidenceItems] = useState<EvidenceItemRecord[]>([]);
  const [evidenceCount, setEvidenceCount] = useState<number | undefined>(undefined);
  const [knowledgeCount, setKnowledgeCount] = useState<number | undefined>(undefined);
  const [memoryActiveCount, setMemoryActiveCount] = useState<number | undefined>(undefined);
  const [memoryPendingCount, setMemoryPendingCount] = useState(0);

  // AI Extract Draft Drawer state
  const [extractOpen, setExtractOpen] = useState(false);
  const [extractMode, setExtractMode] = useState<ExtractSourceMode>('text');
  const [extractText, setExtractText] = useState('');
  const [extractUrl, setExtractUrl] = useState('');
  const [uploadedName, setUploadedName] = useState('');
  const [extractBusy, setExtractBusy] = useState(false);
  const [extractError, setExtractError] = useState('');
  const [extractResult, setExtractResult] = useState<ExtractDraftResponse | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function scrollToElement(domId: string) {
    setActiveAnchor(domId);
    const el = document.getElementById(domId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function handleTabChange(nextTab: ChapterKey) {
    setActiveTab(nextTab);
    const nextParams = new URLSearchParams(searchParams);
    if (nextTab === 'l1') {
      nextParams.delete('tab');
      setActiveAnchor('doc-sec-hero');
    } else {
      nextParams.set('tab', nextTab);
    }
    setSearchParams(nextParams, { replace: true });
    const scrollContainer = layoutRef.current?.closest('.wc-tool-body');
    if (scrollContainer) {
      scrollContainer.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  const refreshCounts = useCallback(async () => {
    try {
      const [evRes, knowRes, memRes, candRes] = await Promise.all([
        apiRequest<{ items: EvidenceItemRecord[] }>(`/api/enterprises/${enterprise.id}/evidence`),
        apiRequest<{ docs: KnowledgeDocRecord[] }>(`/api/enterprises/${enterprise.id}/knowledge`),
        apiRequest<{ memories: Array<{ id: string }>; counts?: { totalCount: number } }>(
          `/api/enterprises/${enterprise.id}/memories?status=active`,
        ),
        apiRequest<{ memories: Array<{ id: string }> }>(
          `/api/enterprises/${enterprise.id}/memories?status=candidate`,
        ),
      ]);
      setEvidenceItems(evRes.items);
      setEvidenceCount(evRes.items.filter((i) => i.status === 'active').length);
      setKnowledgeCount(knowRes.docs.filter((d) => d.status === 'active').length);
      setMemoryActiveCount(memRes.counts?.totalCount ?? memRes.memories.length);
      setMemoryPendingCount(candRes.memories.length);
    } catch {
      // Badge counts are non-blocking enhancements.
    }
  }, [enterprise.id]);

  async function loadProfile() {
    setLoading(true);
    setDraftReviewMode(false);
    setSaveStatus('idle');
    setSaveError('');
    try {
      const res = await apiRequest<{ profile: ProductProfileRecord | null }>(
        `/api/enterprises/${enterprise.id}/product-profile`,
      );
      const normalized = normalizeProfile(res.profile);
      setProfile(normalized);
      setSavedSnapshot(normalized);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载产品档案失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadProfile();
    void refreshCounts();
  }, [enterprise.id, refreshCounts]);

  // Preserve deep-link compatibility for ?tab=l2|l3|l4 and #doc-chapter-* hashes.
  useEffect(() => {
    const raw = searchParams.get('tab');
    if (raw === 'l2' || raw === 'l3' || raw === 'l4' || raw === 'l1') {
      setActiveTab(raw);
      return;
    }
    if (location.hash === `#${CHAPTER_DOM_IDS.l2}`) setActiveTab('l2');
    else if (location.hash === `#${CHAPTER_DOM_IDS.l4}`) setActiveTab('l4');
    else if (location.hash === `#${CHAPTER_DOM_IDS.l3}`) setActiveTab('l3');
  }, [searchParams, location.hash]);

  // Lightweight scroll-spy to keep the sticky anchor pills synchronized with the profile sections.
  useEffect(() => {
    if (loading || activeTab !== 'l1') return;
    const rootEl = layoutRef.current?.closest('.wc-tool-body') ?? null;
    const visibleSet = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visibleSet.add(entry.target.id);
          else visibleSet.delete(entry.target.id);
        }
        const firstVisible = OBSERVED_SECTION_IDS.find((id) => visibleSet.has(id));
        if (firstVisible) setActiveAnchor(firstVisible);
      },
      {
        root: rootEl,
        rootMargin: '-12% 0px -65% 0px',
        threshold: 0,
      },
    );
    for (const id of OBSERVED_SECTION_IDS) {
      const target = document.getElementById(id);
      if (target) observer.observe(target);
    }
    return () => observer.disconnect();
  }, [loading, activeTab]);

  async function persistProfile(next: EditableProductProfile, fromDraftConfirm = false) {
    const productName = next.productName.trim();
    if (!productName) {
      setSaveStatus('error');
      setSaveError('请先填写产品名称');
      return;
    }
    const seq = ++saveSeqRef.current;
    setSaveStatus('saving');
    setSaveError('');
    try {
      const cleanedProps = next.valueProps
        .map((v) => ({
          title: v.title.trim(),
          detail: v.detail.trim(),
          proofHint: v.proofHint?.trim() || undefined,
        }))
        .filter((v) => v.title && v.detail);

      const res = await apiRequest<{ profile: ProductProfileRecord }>(
        `/api/enterprises/${enterprise.id}/product-profile`,
        {
          method: 'PUT',
          body: JSON.stringify({
            productName,
            tagline: next.tagline.trim(),
            websiteUrl: next.websiteUrl.trim(),
            downloadUrl: next.downloadUrl.trim(),
            summary: next.summary.trim(),
            targetAudiences: next.targetAudiences.map((s) => s.trim()).filter(Boolean),
            valueProps: cleanedProps,
            useCases: next.useCases.map((s) => s.trim()).filter(Boolean),
            differentiators: next.differentiators.map((s) => s.trim()).filter(Boolean),
            ctaText: next.ctaText.trim(),
            brandTone: next.brandTone.trim(),
            forbiddenClaims: next.forbiddenClaims.map((s) => s.trim()).filter(Boolean),
            operatingPrinciples: next.operatingPrinciples.map((s) => s.trim()).filter(Boolean),
            brandAccent: (next.brandAccent ?? '').trim(),
            brandDefaultTheme: next.brandDefaultTheme ?? 'glass',
            brandFontStyle: next.brandFontStyle ?? 'modern_sans',
          }),
        },
      );
      if (seq !== saveSeqRef.current) return;
      const normalized = normalizeProfile(res.profile);
      setProfile(normalized);
      setSavedSnapshot(normalized);
      setSaveStatus('saved');
      if (fromDraftConfirm) {
        setDraftReviewMode(false);
        notify('AI 草稿已确认保存，AI 团队将引用最新产品档案', 'success');
      }
    } catch (err) {
      if (seq !== saveSeqRef.current) return;
      const msg = err instanceof Error ? err.message : '保存失败';
      setSaveStatus('error');
      setSaveError(msg);
      notify(msg, 'error');
    }
  }

  function handleInlineCommit(next: EditableProductProfile) {
    setProfile(next);
    if (draftReviewMode) {
      setSaveStatus('draft');
      return;
    }
    if (serializeProfile(next) === serializeProfile(savedSnapshot)) return;
    void persistProfile(next, false);
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 100 * 1024) {
      setExtractError('文档超过 100KB 上限，请精简后再导入或改为粘贴关键段落。');
      return;
    }
    try {
      const content = await file.text();
      setExtractText(content.slice(0, 16_000));
      setUploadedName(file.name);
      setExtractError('');
      setExtractResult(null);
    } catch {
      setExtractError('读取文件失败，请确认文件为 UTF-8 文本格式（.md / .txt / .json / .csv）。');
    }
  }

  async function handleRunExtract() {
    setExtractError('');
    setExtractResult(null);
    const payload =
      extractMode === 'url'
        ? { sourceMode: 'url' as const, sourceUrl: extractUrl.trim() }
        : { sourceMode: 'text' as const, sourceText: extractText.trim() };

    if (payload.sourceMode === 'url' && !payload.sourceUrl) {
      setExtractError('请输入公开的 HTTPS 官网链接');
      return;
    }
    if (payload.sourceMode === 'text' && (!payload.sourceText || payload.sourceText.length < 10)) {
      setExtractError('请提供至少 10 字的产品资料文本，或先上传本地文档');
      return;
    }

    setExtractBusy(true);
    try {
      const res = await apiRequest<ExtractDraftResponse>(
        `/api/enterprises/${enterprise.id}/product-profile/extract-draft`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      setExtractResult(res);
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : '提取草稿失败，请稍后重试');
    } finally {
      setExtractBusy(false);
    }
  }

  function applyExtractedDraft() {
    if (!extractResult) return;
    const d = extractResult.draft;
    setProfile((prev) => ({
      ...prev,
      productName: d.productName || prev.productName,
      tagline: d.tagline || prev.tagline,
      websiteUrl: d.websiteUrl || prev.websiteUrl,
      downloadUrl: d.downloadUrl || prev.downloadUrl,
      summary: d.summary || prev.summary,
      targetAudiences: d.targetAudiences.length > 0 ? d.targetAudiences : prev.targetAudiences,
      valueProps: d.valueProps.length > 0 ? d.valueProps : prev.valueProps,
      useCases: d.useCases.length > 0 ? d.useCases : prev.useCases,
      differentiators: d.differentiators.length > 0 ? d.differentiators : prev.differentiators,
      ctaText: d.ctaText || prev.ctaText,
      brandTone: d.brandTone || prev.brandTone,
      forbiddenClaims: d.forbiddenClaims.length > 0 ? d.forbiddenClaims : prev.forbiddenClaims,
      operatingPrinciples:
        d.operatingPrinciples && d.operatingPrinciples.length > 0
          ? d.operatingPrinciples
          : prev.operatingPrinciples,
    }));
    setDraftReviewMode(true);
    setSaveStatus('draft');
    setExtractOpen(false);
    handleTabChange('l1');
    notify('已将 AI 草稿填入文档，请逐处点击核对后点底部「确认保存」生效', 'info');
  }

  const shellTabs = useMemo<ToolPageTabItem[]>(
    () => [
      { id: 'l1', label: '产品档案', hint: '产品名片、品牌视觉、卖点与红线' },
      { id: 'l2', label: '事实证据', count: evidenceCount, hint: '可供 AI 引用的权威事实依据' },
      {
        id: 'l4',
        label: '经验记忆',
        count: memoryActiveCount,
        alertCount: memoryPendingCount,
        hint: '团队沉淀的偏好与待审核记忆',
      },
      { id: 'l3', label: '行业知识', count: knowledgeCount, hint: '方法论、竞品与渠道规则' },
    ],
    [evidenceCount, memoryActiveCount, memoryPendingCount, knowledgeCount],
  );

  return (
    <>
      <ToolPageShell
        title="知识与产品"
        subtitle="集中维护 AI 团队的权威依据：产品档案、事实证据、经验记忆与行业知识。"
        tabs={shellTabs}
        activeTab={activeTab}
        onTabChange={(id) => handleTabChange(id as ChapterKey)}
        tabsLabel="知识与产品模块"
        actions={
          <>
            {profile.websiteUrl && (
              <a
                href={profile.websiteUrl}
                target="_blank"
                rel="noreferrer"
                className="ui-btn ui-btn-sm"
              >
                访问官网 <ExternalLink size={13} />
              </a>
            )}
            {canEdit && (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                onClick={() => {
                  setExtractError('');
                  setExtractOpen(true);
                }}
              >
                <Sparkles size={13} /> AI 辅助整理
              </button>
            )}
          </>
        }
      >
        <div ref={layoutRef} className="doc-workspace">
          {activeTab === 'l1' && (
            <>
              <nav className="doc-anchor-bar" aria-label="产品档案章节导航">
                <div className="doc-anchor-pills">
                  {PROFILE_SUB_SECTIONS.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      className={`doc-anchor-pill ${activeAnchor === sub.id ? 'active' : ''}`}
                      onClick={() => scrollToElement(sub.id)}
                    >
                      {sub.label}
                    </button>
                  ))}
                </div>

                <div className="doc-anchor-status">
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
                      保存失败{saveError ? `：${saveError}` : ''}
                    </span>
                  )}
                  {saveStatus === 'idle' && canEdit && (
                    <span className="doc-status-pill">点击任意内容即可就地修改</span>
                  )}
                </div>
              </nav>

              <div id={CHAPTER_DOM_IDS.l1} className="doc-profile-wrap">
                {loading ? (
                  <div className="doc-card-section"><CardGridSkeleton count={2} columns={1} label="正在读取产品档案…" /></div>
                ) : (
                  <ProductArticleView
                    enterpriseId={enterprise.id}
                    profile={profile}
                    canEdit={canEdit}
                    saveStatus={saveStatus}
                    errorText={saveError}
                    evidenceItems={evidenceItems}
                    hideStatusRow
                    onCommitChange={handleInlineCommit}
                    onBrandAssetsChanged={(updated) => {
                      const normalized = normalizeProfile(updated);
                      setProfile(normalized);
                      setSavedSnapshot(normalized);
                    }}
                  />
                )}
              </div>

              <AnimatePresence>
                {canEdit && draftReviewMode && (
                  <motion.div
                    key="ai-draft-review-bar"
                    className="tp-sticky-save-bar"
                    role="region"
                    aria-label="AI 草稿待确认"
                    initial={{ opacity: 0, y: 18, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 16, scale: 0.96 }}
                    transition={SPRING_SNAPPY}
                  >
                    <span className="tp-sticky-save-text">AI 草稿待确认</span>
                    <div className="row" style={{ gap: 8 }}>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-ghost"
                        disabled={saveStatus === 'saving'}
                        onClick={() => {
                          setProfile(savedSnapshot);
                          setDraftReviewMode(false);
                          setSaveStatus('idle');
                          setSaveError('');
                        }}
                      >
                        <RotateCcw size={13} /> 放弃草稿
                      </button>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-primary"
                        disabled={saveStatus === 'saving'}
                        onClick={() => void persistProfile(profile, true)}
                      >
                        {saveStatus === 'saving' ? (
                          <Loader2 size={13} className="spin" />
                        ) : (
                          <Save size={13} />
                        )}
                        {saveStatus === 'saving' ? '保存中…' : '确认保存'}
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </>
          )}

          {activeTab === 'l2' && (
            <div className="doc-tab-surface">
              <EvidenceTab enterprise={enterprise} snapshot={snapshot} onChanged={refreshCounts} />
            </div>
          )}

          {activeTab === 'l4' && (
            <div className="doc-tab-surface">
              <MemoryReviewPanel enterprise={enterprise} onChanged={refreshCounts} />
            </div>
          )}

          {activeTab === 'l3' && (
            <div className="doc-tab-surface">
              <KnowledgeBasePanel enterprise={enterprise} onChanged={refreshCounts} />
            </div>
          )}
        </div>
      </ToolPageShell>

      <DetailDrawer
        open={extractOpen}
        width="lg"
        title="AI 辅助整理产品档案"
        subtitle="基于你提供的资料提取结构化草稿，仅填入文档供你核对，绝不自动覆盖已保存数据。"
        onClose={() => setExtractOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              onClick={() => setExtractOpen(false)}
            >
              取消
            </button>
            {extractResult ? (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                onClick={applyExtractedDraft}
              >
                <CheckCircle2 size={13} /> 填入编辑区核对
              </button>
            ) : (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                disabled={extractBusy}
                onClick={() => void handleRunExtract()}
              >
                {extractBusy ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                {extractBusy ? '正在提取…' : '开始提取草稿'}
              </button>
            )}
          </>
        }
      >
        <div className="seg-tabs" role="tablist" aria-label="资料来源方式">
          <button
            type="button"
            role="tab"
            aria-selected={extractMode === 'text'}
            className={`seg-tab ${extractMode === 'text' ? 'active' : ''}`}
            onClick={() => {
              setExtractMode('text');
              setExtractResult(null);
              setExtractError('');
            }}
          >
            粘贴产品文本
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={extractMode === 'file'}
            className={`seg-tab ${extractMode === 'file' ? 'active' : ''}`}
            onClick={() => {
              setExtractMode('file');
              setExtractResult(null);
              setExtractError('');
            }}
          >
            <FileUp size={12} style={{ marginRight: 4 }} />
            上传本地文档
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={extractMode === 'url'}
            className={`seg-tab ${extractMode === 'url' ? 'active' : ''}`}
            onClick={() => {
              setExtractMode('url');
              setExtractResult(null);
              setExtractError('');
            }}
          >
            <Globe size={12} style={{ marginRight: 4 }} />
            公开官网链接
          </button>
        </div>

        {extractMode === 'text' && (
          <label className="ui-label">
            产品资料原文
            <textarea
              className="ui-textarea"
              rows={9}
              placeholder="粘贴产品介绍、FAQ、 pitch deck 大纲或官网文案，AI 会按事实抽取结构化字段…"
              value={extractText}
              onChange={(e) => {
                setExtractText(e.target.value);
                setExtractResult(null);
              }}
            />
          </label>
        )}

        {extractMode === 'file' && (
          <div className="stack" style={{ gap: 10 }}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".md,.txt,.json,.csv"
              style={{ display: 'none' }}
              onChange={(e) => void handleFileUpload(e)}
            />
            <button
              type="button"
              className="tp-empty"
              style={{ width: '100%', cursor: 'pointer', padding: '24px 16px' }}
              onClick={() => fileInputRef.current?.click()}
            >
              <span className="tp-empty-icon"><FileUp size={22} /></span>
              <span className="tp-empty-title">
                {uploadedName ? `已载入：${uploadedName}` : '点击选择本地文本文件'}
              </span>
              <span className="tp-empty-desc">
                支持 .md、.txt、.json、.csv（≤ 100KB），内容仅在本次提取中使用。
              </span>
            </button>
            {extractText && (
              <textarea
                className="ui-textarea"
                rows={6}
                value={extractText}
                onChange={(e) => {
                  setExtractText(e.target.value);
                  setExtractResult(null);
                }}
              />
            )}
          </div>
        )}

        {extractMode === 'url' && (
          <div className="stack" style={{ gap: 8 }}>
            <label className="ui-label">
              公开官网 HTTPS 链接
              <input
                className="ui-input mono"
                placeholder="https://example.com/"
                value={extractUrl}
                onChange={(e) => {
                  setExtractUrl(e.target.value);
                  setExtractResult(null);
                }}
              />
            </label>
            <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.5 }}>
              仅抓取公开 HTTPS 静态正文（已拦截本地/内网地址，12 秒超时）。如目标站为纯前端动态渲染，请改用「粘贴产品文本」或「上传本地文档」。
            </p>
          </div>
        )}

        {extractError && (
          <div className="alert-box alert-error row" style={{ gap: 8, alignItems: 'flex-start' }}>
            <AlertCircle size={15} style={{ flex: 'none', marginTop: 2 }} />
            <span>{extractError}</span>
          </div>
        )}

        {extractResult && (
          <div className="tp-extract-preview">
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <strong style={{ fontSize: 13 }}>
                已提取 {extractResult.extractedFields.length} 项字段
              </strong>
              <span className="muted" style={{ fontSize: 11.5 }}>
                模型：{extractResult.modelId}
              </span>
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {extractResult.extractedFields.map((label) => (
                <span key={label} className="ui-badge badge-active">
                  {label}
                </span>
              ))}
            </div>
            {extractResult.draft.productName && (
              <div style={{ fontSize: 12.5 }}>
                <strong>产品名：</strong>{extractResult.draft.productName}
              </div>
            )}
            {extractResult.draft.summary && (
              <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                <strong>简介：</strong>{extractResult.draft.summary}
              </div>
            )}
            {extractResult.draft.valueProps.length > 0 && (
              <div style={{ fontSize: 12.5 }}>
                <strong>卖点：</strong>
                {extractResult.draft.valueProps.map((v) => v.title).join('、')}
              </div>
            )}
            {extractResult.warnings.map((w, i) => (
              <div key={i} className="muted" style={{ fontSize: 12, lineHeight: 1.45 }}>
                提醒：{w}
              </div>
            ))}
          </div>
        )}
      </DetailDrawer>
    </>
  );
}
