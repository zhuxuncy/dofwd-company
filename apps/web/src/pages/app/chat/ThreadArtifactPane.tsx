import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Copy,
  Download,
  ExternalLink,
  Film,
  Maximize2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import type {
  TaskThreadArtifactsResponse,
  TaskThreadCampaignActionPayload,
} from '../../../api/client';
import { AppCheckbox } from '../../../components/form';
import { useToast } from '../../../components/ToastProvider';
import { SPRING_PANEL } from '../../../lib/motion';
import { VideoProjectStudio } from '../video/VideoProjectStudio';
import { ArtifactLightbox, type LightboxImageItem } from './ArtifactLightbox';
import {
  detectFilePreviewKind,
  FilePreviewBody,
  previewKindIcon,
  usePreviewLoader,
  type PreviewTarget,
} from './FilePreviewModal';
import { MarkdownMessage } from './MarkdownMessage';
import { SandboxedHtmlWidget } from './smart-ui/SandboxedHtmlWidget';

interface AssetItem {
  id?: string;
  kind?: string;
  url: string;
  mimeType?: string;
}

interface StoryboardSlotView {
  slotIndex: number;
  role: string;
  meaning: string;
  relationToPrev?: string;
  readerTakeaway: string;
  layout: string;
  visualSpec?: string;
  linkedAssetId?: string | null;
  status?: 'planned' | 'rendered' | 'needs_revision';
}

interface StoryboardView {
  archetype: string;
  purposeSummary: string;
  setNarrative: string;
  visualMood: string;
  recommendedTheme?: string;
  aspectRatio?: string;
  imageCount: number;
  countRationale: string;
  autoRunAll?: boolean;
  confirmedAt?: string | null;
  slots: StoryboardSlotView[];
}

const ARCHETYPE_LABELS: Record<string, string> = {
  promo_poster: '推广海报',
  product_news: '产品快讯',
  tutorial_guide: '种草教程',
  comparison_review: '对比评测',
  short_opinion: '观点短评',
  longform_video: '长文/短视频',
};

const MOOD_LABELS: Record<string, string> = {
  poster_impact: '海报强视觉',
  editorial_news: '快讯刊头风',
  soft_tutorial: '柔和递进教程',
  crisp_comparison: '清晰对比评测',
  minimal_post: '极简观点卡',
  story_longform: '叙事杂志风',
};

const LAYOUT_LABELS: Record<string, string> = {
  promo_poster: '推广海报',
  news_brief: '产品快讯',
  stat_highlight: '数据大字报',
  editorial_cover: '杂志封面',
  bento_grid: 'Bento 全景',
  step_flow: '步骤流程',
  feature_spotlight: '功能拆解',
  comparison: '左右对比',
  quote: '金句卡',
  cta: '结尾引导',
  cover: '主标题封面',
  bullet_list: '要点清单',
  screenshot_showcase: '截图展示',
};

const WORKFLOW_STEPS = [
  { key: 'copy', label: '文案' },
  { key: 'storyboard', label: '图组企划' },
  { key: 'visuals', label: '出图' },
  { key: 'review', label: '审校' },
  { key: 'publish', label: '发布' },
] as const;

function resolveStepIndex(stage: string, status: string): number {
  if (status === 'published' || stage === 'published') return 4;
  if (status === 'in_review' || status === 'approved' || status === 'exported' || stage === 'in_review') return 3;
  if (stage === 'visuals_ready') return 2;
  if (stage === 'storyboard_draft' || stage === 'storyboard_approved' || stage === 'copy_approved') return 1;
  return 0;
}

export function ThreadArtifactPane({
  open,
  enterpriseId,
  artifacts,
  canReview,
  previewTarget,
  previewItems,
  videoRefreshSignal,
  width,
  dragging,
  isCompact,
  activeTab,
  onChangeTab,
  onSelectPreviewItem,
  onOpenFullscreen,
  onLoadBlob,
  onCampaignAction,
  onRequestSlotRedo,
  onRefreshArtifacts,
  onClose,
}: {
  open: boolean;
  enterpriseId: string;
  artifacts: TaskThreadArtifactsResponse | null;
  canReview: boolean;
  previewTarget: PreviewTarget | null;
  previewItems: PreviewTarget[];
  videoRefreshSignal: number;
  width: number;
  dragging: boolean;
  isCompact: boolean;
  resizeHandleProps?: React.HTMLAttributes<HTMLDivElement>;
  activeTab: 'deliverable' | 'video' | 'file';
  onChangeTab: (tab: 'deliverable' | 'video' | 'file') => void;
  onSelectPreviewItem: (item: PreviewTarget) => void;
  onOpenFullscreen?: (target: PreviewTarget) => void;
  onLoadBlob?: (
    path: string,
  ) => Promise<{ status: 'too-large'; bytes: number } | { status: 'ok'; blob: Blob; version: string }>;
  onCampaignAction: (payload: TaskThreadCampaignActionPayload) => Promise<void>;
  onRequestSlotRedo?: (slot: { slotIndex: number; assetId?: string | null; role: string }) => void;
  onRefreshArtifacts: () => Promise<void>;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [busy, setBusy] = useState(false);
  const [rationale, setRationale] = useState('');
  const [publishUrl, setPublishUrl] = useState('');
  const [overrideGuardrails, setOverrideGuardrails] = useState(false);
  const [guardrailsExpanded, setGuardrailsExpanded] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [copiedBody, setCopiedBody] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const previewState = usePreviewLoader(
    open && activeTab === 'file' ? previewTarget : null,
    onLoadBlob,
  );

  const camp = artifacts?.campaign ?? null;
  const videoProject = artifacts?.videoProject ?? null;
  const campId = typeof camp?.campaignId === 'string' ? camp.campaignId : '';

  useEffect(() => {
    setGuardrailsExpanded(false);
    setOverrideGuardrails(false);
    setLightboxIndex(null);
    setError(null);
  }, [campId]);

  const headline =
    typeof camp?.headline === 'string'
      ? camp.headline
      : typeof camp?.title === 'string'
        ? camp.title
        : '';
  const body = typeof camp?.body === 'string' ? camp.body : '';
  const status = typeof camp?.status === 'string' ? camp.status : '';
  const revisionNo = Number(camp?.revisionNo ?? 1);
  const publishedUrl = typeof camp?.publishedUrl === 'string' && camp.publishedUrl.trim() ? camp.publishedUrl.trim() : '';
  const creativeArchetype = typeof camp?.creativeArchetype === 'string' ? camp.creativeArchetype : '';
  const creationStage = typeof camp?.creationStage === 'string' ? camp.creationStage : '';
  const storyboard = (camp?.visualStoryboard ?? null) as StoryboardView | null;
  const showStepper = Boolean(creativeArchetype || storyboard || (creationStage && creationStage !== 'brief'));
  const activeStepIdx = resolveStepIndex(creationStage, status);
  const mediaMode = String(camp?.mediaMode ?? '');
  const isVideoMode = mediaMode === 'video' || camp?.contentFormat === 'short_video';
  const assets = Array.isArray(camp?.assets) ? (camp.assets as AssetItem[]) : [];
  const videoAssets = assets.filter((a) => a.kind === 'video_final' || /\.mp4(\?|$)/i.test(a.url));
  const imageAssets = assets.filter(
    (a) => a.kind !== 'video_final' && a.kind !== 'video_subtitle' && !/\.mp4(\?|$)/i.test(a.url),
  );
  const imageAssetById = useMemo(() => {
    const map = new Map<string, { asset: AssetItem; lightboxIdx: number }>();
    imageAssets.forEach((asset, idx) => {
      if (asset.id) map.set(asset.id, { asset, lightboxIdx: idx });
    });
    return map;
  }, [imageAssets]);
  const linkedSlotAssetIds = useMemo(() => {
    const ids = new Set<string>();
    if (storyboard?.slots) {
      storyboard.slots.forEach((s) => {
        if (s.linkedAssetId && imageAssetById.has(s.linkedAssetId)) ids.add(s.linkedAssetId);
      });
    }
    return ids;
  }, [storyboard, imageAssetById]);
  const unlinkedImageAssets = useMemo(
    () =>
      imageAssets
        .map((asset, lightboxIdx) => ({ asset, lightboxIdx }))
        .filter(({ asset }) => !asset.id || !linkedSlotAssetIds.has(asset.id)),
    [imageAssets, linkedSlotAssetIds],
  );
  const lightboxImages = useMemo<LightboxImageItem[]>(
    () =>
      imageAssets.map((asset, idx) => ({
        url: asset.url,
        label: isVideoMode && videoAssets.length === 0 ? `分镜图 ${idx + 1}` : `配图 ${idx + 1}`,
        downloadUrl: `${asset.url}?download=1`,
      })),
    [imageAssets, isVideoMode, videoAssets.length],
  );

  const guardrails = (camp?.guardrails ?? null) as {
    blockingCount?: number;
    warningCount?: number;
    issues?: Array<{ id?: string; severity?: string; title?: string; detail?: string }>;
  } | null;
  const blockingCount = Number(guardrails?.blockingCount ?? 0);
  const warningCount = Number(guardrails?.warningCount ?? 0);
  const guardrailIssues = guardrails?.issues ?? [];
  const guardrailTone =
    blockingCount > 0 ? 'is-block' : warningCount > 0 ? 'is-warn' : 'is-ok';

  const publishPack = (camp?.publishPack ?? null) as {
    ready?: boolean;
    zipUrl?: string;
    copyText?: string;
    utmUrl?: string;
  } | null;
  const isReady = status === 'approved' || status === 'exported' || status === 'published';

  async function runAction(payload: TaskThreadCampaignActionPayload) {
    setBusy(true);
    setError(null);
    try {
      await onCampaignAction(payload);
      if (payload.action === 'review_reject' || payload.action === 'request_ai_revision') {
        setRationale('');
      }
      if (payload.action === 'backfill_publish_url') {
        setPublishUrl('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  function handleCopyBody() {
    if (!body) return;
    void navigator.clipboard.writeText(body);
    setCopiedBody(true);
    notify('正文已复制', 'success');
    window.setTimeout(() => setCopiedBody(false), 1600);
  }

  const isEmbeddedVideo = activeTab === 'video' && Boolean(videoProject?.id);

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.aside
            key="thread-artifact-pane"
            className={`wc-preview-pane ${isCompact ? 'is-compact' : ''} ${dragging ? 'is-dragging' : ''}`}
            aria-label="实时产物工作台"
            initial={isCompact ? { x: '100%', opacity: 0.9, width: '100%' } : { width: 0, opacity: 0 }}
            animate={isCompact ? { x: 0, opacity: 1, width: '100%' } : { width, opacity: 1 }}
            exit={isCompact ? { x: '100%', opacity: 0.9, width: '100%' } : { width: 0, opacity: 0 }}
            transition={dragging ? { duration: 0 } : SPRING_PANEL}
            style={isCompact ? { width: '100%', maxWidth: '100%' } : { width, flexBasis: width }}
          >
            {/* Minimal single-row underline header */}
            <header className="tap-header">
              <div className="tap-tabs" role="tablist" aria-label="产物切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'deliverable'}
                  className={`tap-tab ${activeTab === 'deliverable' ? 'is-active' : ''} ${!camp ? 'is-empty' : ''}`}
                  onClick={() => onChangeTab('deliverable')}
                >
                  <span>成品</span>
                  {camp && <span className={`tap-tab-dot ${isReady ? 'is-ready' : ''}`} aria-hidden="true" />}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'video'}
                  className={`tap-tab ${activeTab === 'video' ? 'is-active' : ''} ${!videoProject ? 'is-empty' : ''}`}
                  onClick={() => onChangeTab('video')}
                >
                  <span>视频</span>
                  {videoProject && <span className="tap-tab-count">1</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'file'}
                  className={`tap-tab ${activeTab === 'file' ? 'is-active' : ''} ${previewItems.length === 0 ? 'is-empty' : ''}`}
                  onClick={() => onChangeTab('file')}
                >
                  <span>文件</span>
                  {previewItems.length > 0 && <span className="tap-tab-count">{previewItems.length}</span>}
                </button>
              </div>
              <div className="tap-head-actions">
                <button
                  type="button"
                  className="wc-icon-toggle"
                  title="刷新产物"
                  aria-label="刷新产物"
                  onClick={() => void onRefreshArtifacts()}
                >
                  <RefreshCw size={14} />
                </button>
                <button
                  type="button"
                  className="wc-icon-toggle"
                  title="收起右栏"
                  aria-label="收起右栏"
                  onClick={onClose}
                >
                  <X size={15} />
                </button>
              </div>
            </header>

            {/* Full-bleed middle scrollable canvas */}
            <div className={`tap-canvas ${isEmbeddedVideo ? 'is-embedded-video' : ''}`}>
              {activeTab === 'deliverable' && (
                !camp ? (
                  <div className="tap-empty">
                    当前线程尚未关联推广活动或成品。直接在左侧对话中告诉总控助手你想做什么（例如「写一篇小红书图文」「策划 30 秒短视频」），创建后最新版本会实时出现在这里。
                  </div>
                ) : (
                  <div className="tap-deliverable-stack">
                    <div className="tap-meta-head">
                      <div className="tap-meta-main">
                        <h3 className="tap-meta-title">{headline}</h3>
                        <div className="tap-meta-sub">
                          <span className="mono">v{revisionNo}</span>
                          {Boolean(camp.channel) && <span>· {String(camp.channel)}</span>}
                          {creativeArchetype && (
                            <span className="tap-archetype-chip">
                              {ARCHETYPE_LABELS[creativeArchetype] ?? creativeArchetype}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className={`ui-badge ${isReady ? 'badge-active' : 'badge-brand'}`}>
                        {status === 'published' ? '已发布追踪中' : isReady ? '发布包就绪' : '待审成品'}
                      </span>
                    </div>

                    {showStepper && (
                      <div className="tap-stepper-card">
                        <div className="tap-stepper-row" role="list" aria-label="创作阶段进度">
                          {WORKFLOW_STEPS.map((st, idx) => {
                            const done = idx < activeStepIdx || (status === 'published' && idx === 4);
                            const current = idx === activeStepIdx && !done;
                            return (
                              <div
                                key={st.key}
                                role="listitem"
                                className={`tap-step ${done ? 'is-done' : ''} ${current ? 'is-current' : ''}`}
                              >
                                <span className="tap-step-dot">{done ? '✓' : idx + 1}</span>
                                <span className="tap-step-label">{st.label}</span>
                              </div>
                            );
                          })}
                        </div>
                        {creationStage === 'copy_draft' && status === 'draft' && (
                          <div className="tap-step-action-row">
                            <span className="tap-step-hint">确认文案后，助手将进入图片组企划。</span>
                            <button
                              type="button"
                              className="ui-btn ui-btn-sm ui-btn-primary"
                              disabled={busy}
                              onClick={() => void runAction({ action: 'confirm_copy' })}
                            >
                              确认文案，规划配图
                            </button>
                          </div>
                        )}
                        {creationStage === 'storyboard_draft' && status === 'draft' && storyboard && (
                          <div className="tap-step-action-row">
                            <span className="tap-step-hint">核对下方整组叙事与每张企划后确认出图。</span>
                            <button
                              type="button"
                              className="ui-btn ui-btn-sm ui-btn-primary"
                              disabled={busy}
                              onClick={() => void runAction({ action: 'confirm_storyboard' })}
                            >
                              确认企划，开始出图
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {publishedUrl && (
                      <a
                        href={publishedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="tap-published-link-bar"
                      >
                        <ExternalLink size={13} />
                        <span className="tap-published-link-text">{publishedUrl}</span>
                      </a>
                    )}

                    {isVideoMode && videoAssets.length === 0 && (
                      <div className="tap-inline-note">
                        <Film size={14} style={{ flex: 'none' }} />
                        <span style={{ flex: 1, minWidth: 0 }}>
                          当前为分镜预览图，尚未合成 MP4 成片。
                        </span>
                        <button
                          type="button"
                          className="tap-inline-link"
                          onClick={() => onChangeTab('video')}
                        >
                          前往视频工作台
                        </button>
                      </div>
                    )}

                    {videoAssets.map((va, idx) => (
                      <video
                        key={va.id ?? `${va.url}-${idx}`}
                        controls
                        playsInline
                        preload="metadata"
                        src={va.url}
                        className="tap-video-player"
                      />
                    ))}

                    {storyboard && storyboard.slots.length > 0 && (
                      <section className="tap-storyboard-section" aria-label="图片组企划与成品联动">
                        <div className="tap-sb-summary">
                          <div className="tap-sb-head">
                            <span className="tap-sb-title">图片组企划（{storyboard.slots.length} 张）</span>
                            <span className="tap-sb-mood">
                              {MOOD_LABELS[storyboard.visualMood] ?? storyboard.visualMood}
                            </span>
                          </div>
                          <p className="tap-sb-narrative">{storyboard.setNarrative}</p>
                          <p className="tap-sb-rationale">张数依据：{storyboard.countRationale}</p>
                        </div>

                        <div className="tap-sb-slots">
                          {storyboard.slots.map((slot) => {
                            const matched = slot.linkedAssetId ? imageAssetById.get(slot.linkedAssetId) : undefined;
                            return (
                              <div key={slot.slotIndex} className={`tap-sb-card ${matched ? 'is-rendered' : ''}`}>
                                <div className="tap-sb-card-meta">
                                  <div className="tap-sb-card-head">
                                    <span className="tap-sb-index">图 {slot.slotIndex}</span>
                                    <span className="tap-sb-role">{slot.role}</span>
                                    <span className="tap-sb-layout">
                                      {LAYOUT_LABELS[slot.layout] ?? slot.layout}
                                    </span>
                                  </div>
                                  <div className="tap-sb-meaning">{slot.meaning}</div>
                                  {slot.relationToPrev && (
                                    <div className="tap-sb-rel">承接：{slot.relationToPrev}</div>
                                  )}
                                  <div className="tap-sb-takeaway">收获：{slot.readerTakeaway}</div>
                                  {onRequestSlotRedo && (
                                    <div className="tap-sb-actions">
                                      <button
                                        type="button"
                                        className="tap-sb-redo-btn"
                                        onClick={() =>
                                          onRequestSlotRedo({
                                            slotIndex: slot.slotIndex,
                                            assetId: matched?.asset.id ?? slot.linkedAssetId ?? null,
                                            role: slot.role,
                                          })
                                        }
                                      >
                                        <RotateCcw size={11} />
                                        <span>{matched ? '重做这张' : '生成这张'}</span>
                                      </button>
                                    </div>
                                  )}
                                </div>
                                <div className="tap-sb-card-media">
                                  {matched ? (
                                    <button
                                      type="button"
                                      className="tap-sb-thumb-btn"
                                      title="点击查看大图"
                                      onClick={() => setLightboxIndex(matched.lightboxIdx)}
                                    >
                                      <img src={matched.asset.url} alt={`图 ${slot.slotIndex}`} loading="lazy" />
                                    </button>
                                  ) : (
                                    <div className="tap-sb-placeholder">待出图</div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    {unlinkedImageAssets.length > 0 && (
                      <div className="tap-asset-grid">
                        {unlinkedImageAssets.map(({ asset, lightboxIdx }) => (
                          <div key={asset.id ?? `${asset.url}-${lightboxIdx}`} className="tap-asset-tile">
                            <button
                              type="button"
                              className="tap-asset-thumb-btn"
                              title="点击查看大图"
                              aria-label={`放大查看配图 ${lightboxIdx + 1}`}
                              onClick={() => setLightboxIndex(lightboxIdx)}
                            >
                              <img src={asset.url} alt={`成品 ${lightboxIdx + 1}`} loading="lazy" />
                            </button>
                            <div className="tap-asset-foot">
                              <span className="tap-asset-label">
                                {isVideoMode && videoAssets.length === 0 ? `镜 ${lightboxIdx + 1}` : `图 ${lightboxIdx + 1}`}
                              </span>
                              <a
                                href={`${asset.url}?download=1`}
                                className="tap-asset-dl"
                                title="下载原图"
                                aria-label={`下载配图 ${lightboxIdx + 1}`}
                              >
                                <Download size={12} />
                              </a>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {body && (
                      <div className="tap-copy-sheet">
                        <button
                          type="button"
                          className="tap-copy-float-btn"
                          title={copiedBody ? '已复制' : '复制正文'}
                          aria-label="复制正文"
                          onClick={handleCopyBody}
                        >
                          {copiedBody ? <Check size={12} /> : <Copy size={12} />}
                          <span>{copiedBody ? '已复制' : '复制'}</span>
                        </button>
                        <MarkdownMessage text={body} />
                      </div>
                    )}
                  </div>
                )
              )}

              {activeTab === 'video' && (
                videoProject?.id ? (
                  <VideoProjectStudio
                    enterpriseId={enterpriseId}
                    projectId={videoProject.id}
                    refreshSignal={videoRefreshSignal}
                    embedded
                  />
                ) : (
                  <div className="tap-empty">
                    当前线程尚未创建视频项目。在左侧直接说「帮我按这段文案拆镜做一条 30 秒竖屏短视频」，总控助手会自动在这里展开分镜与剪辑工作台。
                  </div>
                )
              )}

              {activeTab === 'file' && (
                <div className="tap-file-view">
                  {previewItems.length > 0 && (
                    <div className="tap-file-toolbar">
                      <div className="tap-file-strip" role="tablist" aria-label="已生成文件">
                        {previewItems.map((it) => {
                          const Icon = previewKindIcon(it.kind ?? detectFilePreviewKind(it.name));
                          const activeKey = previewTarget?.path ?? previewTarget?.url ?? previewTarget?.name;
                          const itemKey = it.path ?? it.url ?? it.name;
                          const isSelected = activeKey === itemKey;
                          return (
                            <button
                              key={it.id ?? itemKey}
                              type="button"
                              role="tab"
                              aria-selected={isSelected}
                              className={`tap-file-pill ${isSelected ? 'is-active' : ''}`}
                              title={it.name}
                              onClick={() => onSelectPreviewItem(it)}
                            >
                              <Icon size={12} style={{ flex: 'none' }} />
                              <span>{it.name}</span>
                            </button>
                          );
                        })}
                      </div>
                      {previewTarget && (
                        <div className="tap-file-tools">
                          {previewTarget.url && (
                            <a
                              href={previewTarget.url}
                              download={previewTarget.name}
                              className="wc-icon-toggle"
                              title="下载文件"
                              aria-label="下载文件"
                            >
                              <Download size={14} />
                            </a>
                          )}
                          {onOpenFullscreen && (
                            <button
                              type="button"
                              className="wc-icon-toggle"
                              title="全屏预览"
                              aria-label="全屏预览"
                              onClick={() => onOpenFullscreen(previewTarget)}
                            >
                              <Maximize2 size={13} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {previewTarget ? (
                    <div className="tap-file-body">
                      {previewTarget.source === 'smart_widget' && previewTarget.inlineText ? (
                        <SandboxedHtmlWidget
                          title={previewTarget.name}
                          html={previewTarget.inlineText}
                          expanded
                        />
                      ) : (
                        <FilePreviewBody
                          target={previewTarget}
                          kind={previewState.kind}
                          loading={previewState.loading}
                          error={previewState.error}
                          tooLargeBytes={previewState.tooLargeBytes}
                          blobUrl={previewState.blobUrl}
                          textContent={previewState.textContent}
                          viewMode="rendered"
                        />
                      )}
                    </div>
                  ) : (
                    <div className="tap-empty">暂无已交付文件预览。</div>
                  )}
                </div>
              )}
            </div>

            {/* Sticky bottom review / publish dock for deliverable tab */}
            {activeTab === 'deliverable' && camp && (
              <footer className="tap-dock">
                {guardrails && (
                  <div className={`tap-guardrail-bar ${guardrailTone}`}>
                    <button
                      type="button"
                      className="tap-guardrail-toggle"
                      aria-expanded={guardrailsExpanded}
                      onClick={() => {
                        if (guardrailIssues.length > 0) {
                          setGuardrailsExpanded((v) => !v);
                        }
                      }}
                      style={{ cursor: guardrailIssues.length > 0 ? 'pointer' : 'default' }}
                    >
                      <span className="tap-guardrail-label">
                        {blockingCount > 0 || warningCount > 0 ? (
                          <ShieldAlert size={13} style={{ flex: 'none' }} />
                        ) : (
                          <CheckCircle2 size={13} style={{ flex: 'none' }} />
                        )}
                        <span>红线体检</span>
                      </span>
                      <span className="tap-guardrail-summary">
                        <strong>
                          {blockingCount > 0
                            ? `${blockingCount} 阻断 · ${warningCount} 提醒`
                            : warningCount > 0
                              ? `${warningCount} 提醒`
                              : '全部通过'}
                        </strong>
                        {guardrailIssues.length > 0 &&
                          (guardrailsExpanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />)}
                      </span>
                    </button>
                    {guardrailsExpanded && guardrailIssues.length > 0 && (
                      <div className="tap-guardrail-list">
                        {guardrailIssues.slice(0, 6).map((iss, idx) => (
                          <div key={iss.id ?? idx} className="tap-guardrail-item">
                            <strong>
                              {iss.severity === 'blocking' ? '[阻断] ' : '[提醒] '}
                              {iss.title}
                            </strong>
                            {iss.detail ? ` — ${iss.detail}` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {error && <div className="alert-box alert-error">{error}</div>}

                {!isReady && canReview && (
                  <div className="tap-dock-controls">
                    <input
                      className="ui-input"
                      placeholder="填写审校意见或 AI 修订要求…"
                      value={rationale}
                      onChange={(e) => setRationale(e.target.value)}
                    />
                    {blockingCount > 0 && (
                      <label className="tap-override-check">
                        <AppCheckbox
                          size="sm"
                          checked={overrideGuardrails}
                          onChange={setOverrideGuardrails}
                        />
                        <span>已知红线风险仍确认通过（写入审计）</span>
                      </label>
                    )}
                    <div className="tap-dock-actions">
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-primary"
                        disabled={busy || (blockingCount > 0 && !overrideGuardrails)}
                        onClick={() =>
                          void runAction({
                            action: 'review_approve',
                            rationale: rationale.trim() || '确认成品通过并解锁发布包',
                            overrideGuardrails: overrideGuardrails || undefined,
                            overrideReason: overrideGuardrails ? '审校确认忽略阻断提醒' : undefined,
                          })
                        }
                      >
                        <CheckCircle2 size={13} /> 批准并解锁发布包
                      </button>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm"
                        disabled={busy || !rationale.trim()}
                        onClick={() =>
                          void runAction({
                            action: 'request_ai_revision',
                            rationale: rationale.trim(),
                            regenerateCards: !isVideoMode,
                          })
                        }
                      >
                        让 AI 按意见修订
                      </button>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-ghost"
                        disabled={busy}
                        onClick={() =>
                          void runAction({
                            action: 'review_reject',
                            rationale: rationale.trim() || '需要修改后再审校',
                          })
                        }
                      >
                        驳回
                      </button>
                    </div>
                  </div>
                )}

                {isReady && (
                  <div className="tap-dock-controls">
                    <div className="tap-dock-actions">
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-primary"
                        onClick={() => {
                          const copy = publishPack?.copyText || `${headline}\n\n${body}`;
                          void navigator.clipboard.writeText(copy);
                          notify('文案已复制', 'success');
                        }}
                      >
                        <ClipboardCopy size={13} /> 一键复制文案
                      </button>
                      {publishPack?.zipUrl && (
                        <a href={publishPack.zipUrl} className="ui-btn ui-btn-sm">
                          <Download size={13} /> 下载发布包 ZIP
                        </a>
                      )}
                      {camp.adapterMode === 'public_landing' && status !== 'published' && canReview && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm"
                          disabled={busy}
                          onClick={() => void runAction({ action: 'publish_landing_inline' })}
                        >
                          <ExternalLink size={13} /> 上线落地页
                        </button>
                      )}
                    </div>
                    {publishPack?.utmUrl && (
                      <div className="mono muted tap-utm-line" title={publishPack.utmUrl}>
                        UTM：{publishPack.utmUrl}
                      </div>
                    )}
                    {canReview && (status !== 'published' || !publishedUrl) && (
                      <div className="tap-backfill-row">
                        <input
                          className="ui-input"
                          style={{ flex: 1, minWidth: 140 }}
                          placeholder="贴入已发布作品链接…"
                          value={publishUrl}
                          onChange={(e) => setPublishUrl(e.target.value)}
                        />
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm"
                          disabled={busy || !publishUrl.trim()}
                          onClick={() =>
                            void runAction({
                              action: 'backfill_publish_url',
                              publishedUrl: publishUrl.trim(),
                            })
                          }
                        >
                          回填链接
                        </button>
                        {status !== 'published' && (
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            disabled={busy}
                            onClick={() =>
                              void runAction({ action: 'backfill_publish_url', markWithoutUrl: true })
                            }
                          >
                            仅标记已发布
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </footer>
            )}
          </motion.aside>
        )}
      </AnimatePresence>

      <ArtifactLightbox
        open={lightboxIndex !== null}
        images={lightboxImages}
        index={lightboxIndex ?? 0}
        onChangeIndex={setLightboxIndex}
        onClose={() => setLightboxIndex(null)}
      />
    </>
  );
}
