import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Film,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import type {
  CampaignRecord,
  OperatingAnnotationRecord,
  OperatingAnnotationStance,
  OperatingCompanyBriefingRecord,
  OperatingGoalSummary,
  OperatingHubDashboardResponse,
  OperatingHydratedArtifact,
  OperatingNodeRecord,
  OperatingNodeReviewRecord,
  OperatingSessionLiveFeed,
  OperatingStaffWorkforceProfile,
} from '../../../api/client';
import { AppImageLightbox, type LightboxImageItem } from '../../../components/AppImageLightbox';
import { AppSelect } from '../../../components/AppSelect';
import { AppInput, AppTextarea } from '../../../components/form';
import { useToast } from '../../../components/ToastProvider';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import { filterVideoProjectsByArchive } from '../video/canvas-utils';
import type { VideoProjectDetail, VideoProjectSummary } from '../video/types';
import { VideoProjectStudio } from '../video/VideoProjectStudio';
import {
  computeVideoStageProgress,
  isCampaignPendingPublish,
  type OperatingArtifactTab,
} from './hq-helpers';
import { OperatingCoordinatorInspector } from './OperatingCoordinatorInspector';
import { OperatingNodeInspector } from './OperatingNodeInspector';

const CAMPAIGN_STATUS_LABEL: Record<string, string> = {
  draft: '草稿 · 尚未发布',
  in_review: '待审校 · 尚未发布',
  approved: '已过审 · 尚未发布',
  exported: '已导出 · 待回填链接',
  published: '已发布 · 追踪中',
  revision_required: '待修订',
  running: '生成中',
};

function formatSyncTime(iso: string | null): string {
  if (!iso) return '尚未同步';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function OperatingArtifactPane({
  enterpriseId,
  activeTab,
  goals,
  activeGoalId,
  activeGoalTitle,
  dashboard,
  campaigns,
  selectedCampaignId,
  onSelectCampaign,
  videoProjects,
  selectedVideoProjectId,
  onSelectVideoProject,
  onCreateVideoProject,
  onVideoProjectsRefresh,
  inspectedNode,
  inspectedRoleKey,
  inspectedIsQaView,
  isWide,
  focusNonce,
  liveFeed,
  hydratedArtifacts,
  allGoalDocs,
  annotations,
  reviews,
  profile,
  briefings,
  canManage,
  canReviewCampaign,
  goalActive,
  busy,
  syncingChannels,
  onSwitchQaView,
  onOpenProfile,
  onRunNode,
  onResetNode,
  onRetryQa,
  onDecideGate,
  onSubmitAnnotation,
  onPromoteMemory,
  onCheckWatches,
  onLiveRefresh,
  onBackfillPublishUrl,
  onApproveCampaignReview,
  onSyncChannels,
  onOpenNewGoal,
  onOpenIntervention,
  onSelectNode,
  onBacklogChanged,
}: {
  enterpriseId: string;
  activeTab: OperatingArtifactTab;
  goals: OperatingGoalSummary[];
  activeGoalId: string | null;
  activeGoalTitle: string;
  dashboard: OperatingHubDashboardResponse | null;
  campaigns: CampaignRecord[];
  selectedCampaignId: string | null;
  onSelectCampaign: (campaignId: string) => void;
  videoProjects: VideoProjectSummary[];
  selectedVideoProjectId: string | null;
  onSelectVideoProject: (projectId: string) => void;
  onCreateVideoProject: (input: {
    title: string;
    script: string;
    format: 'portrait' | 'landscape';
    campaignId?: string | null;
  }) => Promise<void>;
  onVideoProjectsRefresh: () => void;
  inspectedNode: OperatingNodeRecord | null;
  inspectedRoleKey: string;
  inspectedIsQaView: boolean;
  isWide: boolean;
  focusNonce: number;
  liveFeed: OperatingSessionLiveFeed | null;
  hydratedArtifacts: OperatingHydratedArtifact[];
  allGoalDocs: Array<NonNullable<OperatingHydratedArtifact['document']>>;
  annotations: OperatingAnnotationRecord[];
  reviews: OperatingNodeReviewRecord[];
  profile: OperatingStaffWorkforceProfile | null;
  briefings: Array<OperatingCompanyBriefingRecord & { goalTitle?: string }>;
  canManage: boolean;
  canReviewCampaign: boolean;
  goalActive: boolean;
  busy: boolean;
  syncingChannels: boolean;
  onSwitchQaView: (nextQa: boolean) => void;
  onOpenProfile: (roleKey: string) => void;
  onRunNode: (nodeId: string) => Promise<void>;
  onResetNode: (nodeId: string) => Promise<void>;
  onRetryQa: (nodeId: string) => Promise<void>;
  onDecideGate: (nodeId: string, action: 'approve' | 'skip', note: string) => Promise<void>;
  onSubmitAnnotation: (input: {
    goalId: string;
    nodeId: string | null;
    stance: OperatingAnnotationStance;
    content: string;
    promoteAsPrinciple: boolean;
  }) => Promise<void>;
  onPromoteMemory: (annotationId: string) => Promise<void>;
  onCheckWatches: (goalId: string) => Promise<void>;
  onLiveRefresh: () => void;
  onBackfillPublishUrl: (campaignId: string, url: string) => Promise<void>;
  onApproveCampaignReview: (campaignId: string) => Promise<void>;
  onSyncChannels: () => Promise<void>;
  onOpenNewGoal: () => void;
  onOpenIntervention: (goalId: string) => void;
  onSelectNode: (goalId: string, nodeId: string) => void;
  onBacklogChanged: (goalId: string) => void;
}) {
  const { notify } = useToast();
  const [slideIndex, setSlideIndex] = useState(0);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [publishUrlInput, setPublishUrlInput] = useState('');
  const [backfillBusy, setBackfillBusy] = useState(false);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [activeVideoDetail, setActiveVideoDetail] = useState<VideoProjectDetail | null>(null);
  const [videoCreateOpen, setVideoCreateOpen] = useState(false);
  const [videoTitleDraft, setVideoTitleDraft] = useState('');
  const [videoScriptDraft, setVideoScriptDraft] = useState('');
  const [videoFormatDraft, setVideoFormatDraft] = useState<'portrait' | 'landscape'>('portrait');
  const [videoCreating, setVideoCreating] = useState(false);
  const [showArchivedVideos, setShowArchivedVideos] = useState(false);

  const nonArchivedCampaigns = useMemo(
    () => campaigns.filter((c) => !c.archivedAt),
    [campaigns],
  );
  const activeCampaign = useMemo(
    () =>
      nonArchivedCampaigns.find((c) => c.id === selectedCampaignId) ??
      nonArchivedCampaigns[0] ??
      null,
    [nonArchivedCampaigns, selectedCampaignId],
  );

  const visibleVideoProjects = useMemo(
    () => filterVideoProjectsByArchive(videoProjects, showArchivedVideos),
    [videoProjects, showArchivedVideos],
  );
  const archivedVideoCount = useMemo(
    () => videoProjects.filter((p) => Boolean(p.archived)).length,
    [videoProjects],
  );

  const activeVideoSummary = useMemo(
    () =>
      visibleVideoProjects.find((p) => p.id === selectedVideoProjectId) ??
      visibleVideoProjects[0] ??
      null,
    [visibleVideoProjects, selectedVideoProjectId],
  );

  useEffect(() => {
    setActiveVideoDetail((prev) =>
      prev && activeVideoSummary && prev.id === activeVideoSummary.id ? prev : null,
    );
  }, [activeVideoSummary?.id]);

  useEffect(() => {
    setSlideIndex(0);
    setPublishUrlInput('');
  }, [activeCampaign?.id]);

  const orderedAssets = useMemo(() => {
    const raw = activeCampaign?.assets ?? [];
    return [...raw].sort((a, b) => Number(b.isCover) - Number(a.isCover));
  }, [activeCampaign?.assets]);

  const lightboxItems = useMemo<LightboxImageItem[]>(
    () =>
      orderedAssets.map((a, idx) => ({
        url: a.url,
        title: a.isCover ? '封面图' : `第 ${idx + 1} 张配图`,
      })),
    [orderedAssets],
  );

  const activeDoc = useMemo(
    () => allGoalDocs.find((d) => d.id === selectedDocId) ?? allGoalDocs[0] ?? null,
    [allGoalDocs, selectedDocId],
  );

  async function handleCopyCampaignText() {
    if (!activeCampaign) return;
    const headline = activeCampaign.copyHeadline || activeCampaign.title;
    const body = activeCampaign.copyBody || activeCampaign.deliverablesJson?.body || '';
    const tags = activeCampaign.deliverablesJson?.hashtags?.length
      ? `\n\n${activeCampaign.deliverablesJson.hashtags.map((t) => (t.startsWith('#') ? t : `#${t}`)).join(' ')}`
      : '';
    const full = `${headline}\n\n${body}${tags}`.trim();
    try {
      await navigator.clipboard.writeText(full);
      notify('已复制完整文案（注：复制不等于已发布，发完请回填链接）', 'success');
    } catch {
      notify('复制失败，请手动选中复制', 'error');
    }
  }

  async function handleSubmitBackfill(e: React.FormEvent) {
    e.preventDefault();
    if (!activeCampaign) return;
    const url = publishUrlInput.trim();
    if (!url || !/^https?:\/\//i.test(url)) {
      notify('请粘贴以 http:// 或 https:// 开头的真实发布链接', 'error');
      return;
    }
    setBackfillBusy(true);
    try {
      await onBackfillPublishUrl(activeCampaign.id, url);
      setPublishUrlInput('');
    } finally {
      setBackfillBusy(false);
    }
  }

  /* ---------------- TAB 1: CAMPAIGN DELIVERABLE PREVIEW & PUBLISH CLOSURE ---------------- */
  if (activeTab === 'campaign') {
    if (!activeCampaign) {
      return (
        <div className="ohq-artifact-empty">
          <ImageIcon size={24} className="muted" />
          <strong>当前还没有产出推广图文成品</strong>
          <p className="muted">
            当创意内容步骤产出图文稿后，会自动出现在右侧供你直接翻图、复制文案和回填发布链接。
          </p>
          <Link to={`/app/c/${enterpriseId}/works`} className="ui-btn ui-btn-sm ui-btn-secondary">
            前往作品与资料 <ExternalLink size={12} />
          </Link>
        </div>
      );
    }

    const pendingPublish = isCampaignPendingPublish(activeCampaign);
    const currentAsset = orderedAssets[slideIndex] ?? orderedAssets[0] ?? null;
    const copyText = activeCampaign.copyBody || activeCampaign.deliverablesJson?.body || '';

    return (
      <div className="ohq-artifact-content">
        {/* Top Deliverable Meta + Optional Campaign Switcher */}
        <div className="ohq-artifact-head">
          <div className="ohq-artifact-head-main">
            <div className="ohq-artifact-badges">
              <span
                className={`ohq-coo-tag ${pendingPublish ? 'is-review' : 'is-watching'}`}
              >
                {activeCampaign.publishedUrl
                  ? '已发布 · 数据追踪中'
                  : (CAMPAIGN_STATUS_LABEL[activeCampaign.status] ?? activeCampaign.status)}
              </span>
              <span className="muted" style={{ fontSize: 12 }}>
                {activeCampaign.channel}
                {orderedAssets.length > 0 ? ` · ${orderedAssets.length} 张配图` : ''}
              </span>
            </div>
            <h2 className="ohq-artifact-title">
              {activeCampaign.copyHeadline || activeCampaign.title}
            </h2>
          </div>

          <div className="ohq-artifact-head-actions">
            {nonArchivedCampaigns.length > 1 && (
              <AppSelect
                size="sm"
                fitContent
                value={activeCampaign.id}
                onChange={onSelectCampaign}
                options={nonArchivedCampaigns.map((c) => ({
                  value: c.id,
                  label: `${isCampaignPendingPublish(c) ? '[待发] ' : ''}${c.title}`,
                }))}
                aria-label="切换预览成品"
              />
            )}
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-secondary"
              onClick={() => void handleCopyCampaignText()}
            >
              <Copy size={12} /> 复制正文
            </button>
            <Link
              to={`/app/c/${enterpriseId}/works?campaignId=${encodeURIComponent(activeCampaign.id)}`}
              className="ui-btn ui-btn-sm ui-btn-ghost"
              title="在作品与资料中精修或打包下载"
            >
              精修 <ExternalLink size={12} />
            </Link>
          </div>
        </div>

        {/* Visual Carousel (Cover + All Slides — hover overlay arrows + sleek dot indicator) */}
        {orderedAssets.length > 0 && currentAsset && (
          <div className="ohq-slide-stage">
            <div className="ohq-slide-viewport">
              <button
                type="button"
                className="ohq-slide-canvas"
                onClick={() => setLightboxIndex(slideIndex)}
                aria-label="点击放大高清查看"
              >
                <img
                  src={currentAsset.url}
                  alt={currentAsset.isCover ? '封面图' : `第 ${slideIndex + 1} 张配图`}
                  className="ohq-slide-img"
                />
              </button>

              {orderedAssets.length > 1 && (
                <>
                  <button
                    type="button"
                    className="ohq-slide-nav is-prev"
                    onClick={() =>
                      setSlideIndex((i) => (i - 1 + orderedAssets.length) % orderedAssets.length)
                    }
                    aria-label="上一张配图"
                  >
                    <ChevronLeft size={17} />
                  </button>
                  <button
                    type="button"
                    className="ohq-slide-nav is-next"
                    onClick={() => setSlideIndex((i) => (i + 1) % orderedAssets.length)}
                    aria-label="下一张配图"
                  >
                    <ChevronRight size={17} />
                  </button>
                </>
              )}

              <span className="ohq-slide-counter" aria-live="polite">
                {currentAsset.isCover ? '封面 · ' : ''}
                {slideIndex + 1} / {orderedAssets.length}
              </span>
            </div>

            {orderedAssets.length > 1 && (
              <div className="ohq-slide-dots" role="tablist" aria-label="配图序号切换">
                {orderedAssets.map((a, idx) => (
                  <button
                    key={a.id}
                    type="button"
                    role="tab"
                    aria-selected={idx === slideIndex}
                    className={`ohq-slide-dot-btn ${idx === slideIndex ? 'is-active' : ''}`}
                    onClick={() => setSlideIndex(idx)}
                    aria-label={a.isCover ? `封面（第 ${idx + 1} 张）` : `第 ${idx + 1} 张配图`}
                  >
                    <span className="ohq-slide-dot-pill" />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Publish Closure Bar (Strict approved !== published) */}
        {activeCampaign.publishedUrl ? (
          <div className="ohq-publish-closure is-done">
            <div className="ohq-publish-closure-head">
              <CheckCircle2 size={15} style={{ color: 'var(--status-success, #16a34a)' }} />
              <strong>已绑定真实发布链接</strong>
            </div>
            <a
              href={activeCampaign.publishedUrl}
              target="_blank"
              rel="noreferrer"
              className="ohq-text-link"
              style={{ wordBreak: 'break-all' }}
            >
              {activeCampaign.publishedUrl} <ExternalLink size={12} />
            </a>
          </div>
        ) : (
          <form className="ohq-publish-closure" onSubmit={(e) => void handleSubmitBackfill(e)}>
            <div className="ohq-publish-closure-head">
              <strong>发到外部渠道后，在这里回填真实链接</strong>
              <span className="muted" style={{ fontSize: 12 }}>
                审核通过 ≠ 已发布
              </span>
            </div>
            <div className="ohq-publish-closure-row">
              <div style={{ flex: 1, minWidth: 0 }}>
                <AppInput
                  value={publishUrlInput}
                  onChange={(e) => setPublishUrlInput(e.target.value)}
                  disabled={backfillBusy}
                  placeholder="粘贴真实笔记链接（https://www.xiaohongshu.com/...）"
                />
              </div>
              <button
                type="submit"
                className="ui-btn ui-btn-sm ui-btn-primary"
                disabled={backfillBusy || !publishUrlInput.trim()}
              >
                {backfillBusy ? '保存中…' : '确认已发布并追踪'}
              </button>
            </div>
            {activeCampaign.status === 'in_review' && canReviewCampaign && (
              <div className="ohq-publish-closure-sub">
                <span className="muted">还没去发帖？可先确认内容审校通过：</span>
                <button
                  type="button"
                  className="ohq-text-link"
                  disabled={busy}
                  onClick={() => void onApproveCampaignReview(activeCampaign.id)}
                >
                  标记审校通过（仍需发后回填链接）
                </button>
              </div>
            )}
          </form>
        )}

        {/* Copy Body Preview */}
        {copyText && (
          <div className="ohq-copy-box">
            <div className="ohq-copy-box-head">
              <span>正文内容</span>
              <span className="muted">{copyText.length} 字</span>
            </div>
            <div className="ohq-copy-box-body">
              <MarkdownMessage text={copyText} />
            </div>
          </div>
        )}

        <AppImageLightbox
          items={lightboxItems}
          index={lightboxIndex}
          onIndexChange={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      </div>
    );
  }

  /* ---------------- TAB 1.5: SHORT-VIDEO WORKBENCH (ALIGNED WITH DOFWD-ASSISTANT) ---------------- */
  if (activeTab === 'video') {
    const progress = activeVideoSummary
      ? computeVideoStageProgress(activeVideoDetail ?? activeVideoSummary)
      : null;

    const handleSeedFromCampaign = () => {
      if (!activeCampaign) return;
      const body = activeCampaign.copyBody || activeCampaign.deliverablesJson?.body || '';
      setVideoTitleDraft(`${activeCampaign.title.slice(0, 26)} · 短视频`);
      setVideoScriptDraft(body.slice(0, 1200));
      setVideoFormatDraft('portrait');
      setVideoCreateOpen(true);
    };

    const handleSubmitNewVideo = async (e: React.FormEvent) => {
      e.preventDefault();
      if (videoScriptDraft.trim().length < 6) {
        notify('请输入至少 6 个字的口播/分镜脚本', 'error');
        return;
      }
      setVideoCreating(true);
      try {
        await onCreateVideoProject({
          title: videoTitleDraft.trim() || `${activeGoalTitle.slice(0, 20)} 短视频`,
          script: videoScriptDraft.trim(),
          format: videoFormatDraft,
          campaignId: activeCampaign?.id ?? null,
        });
        setVideoCreateOpen(false);
        setVideoTitleDraft('');
        setVideoScriptDraft('');
      } finally {
        setVideoCreating(false);
      }
    };

    return (
      <div className="ohq-artifact-content ohq-video-pane">
        {/* Top bar: 5-step honest progress breadcrumb + project switcher + new video button */}
        <div className="ohq-video-top-bar">
          <div className="ohq-video-top-row">
            {visibleVideoProjects.length > 1 && activeVideoSummary ? (
              <div style={{ flex: '1 1 13rem', minWidth: 0 }}>
                <AppSelect
                  size="sm"
                  value={activeVideoSummary.id}
                  onChange={onSelectVideoProject}
                  options={visibleVideoProjects.map((p) => ({
                    value: p.id,
                    label: `${p.title} (${p.format === 'portrait' ? '竖屏' : '横屏'})`,
                  }))}
                  aria-label="切换短视频项目"
                />
              </div>
            ) : (
              <div className="row" style={{ gap: 6, minWidth: 0, flex: 1 }}>
                <Film size={15} style={{ color: 'var(--brand-primary)', flex: 'none' }} />
                <strong style={{ fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeVideoSummary
                    ? activeVideoSummary.title
                    : showArchivedVideos
                      ? '暂无已归档视频'
                      : '短视频工作台'}
                </strong>
              </div>
            )}

            <div className="row" style={{ gap: 6, flex: 'none' }}>
              {(archivedVideoCount > 0 || showArchivedVideos) && (
                <button
                  type="button"
                  className="ui-btn ui-btn-xs ui-btn-ghost"
                  onClick={() => setShowArchivedVideos((v) => !v)}
                >
                  {showArchivedVideos ? '返回活跃项目' : `已归档 (${archivedVideoCount})`}
                </button>
              )}
              {activeCampaign && !showArchivedVideos && (
                <button
                  type="button"
                  className="ui-btn ui-btn-xs ui-btn-ghost"
                  onClick={handleSeedFromCampaign}
                  title="把当前图文正文一键带入拆镜"
                >
                  <Sparkles size={12} /> 按当前图文拆镜
                </button>
              )}
              <button
                type="button"
                className="ui-btn ui-btn-xs ui-btn-secondary"
                onClick={() => setVideoCreateOpen((v) => !v)}
              >
                <Plus size={12} /> {videoCreateOpen ? '收起表单' : '新建短视频'}
              </button>
            </div>
          </div>

          {progress && (
            <div className="ohq-video-stage-bar" aria-label="短视频制作阶段进度">
              <div className="ohq-video-crumbs">
                {progress.steps.map((step, idx) => (
                  <span key={step.key} className="ohq-video-crumb-wrap">
                    {idx > 0 && <span className="ohq-video-crumb-sep">›</span>}
                    <span className={`ohq-video-crumb is-${step.state}`}>
                      {step.state === 'done' && <Check size={11} />}
                      {step.label}
                    </span>
                  </span>
                ))}
              </div>
              <span className={`ohq-coo-tag ${progress.mp4Ready ? 'is-watching' : 'is-review'}`}>
                {progress.honestStatusLabel}
              </span>
            </div>
          )}
        </div>

        {/* Inline New Short-Video Form (100% REQ-067 compliant form controls) */}
        {(videoCreateOpen || !activeVideoSummary) && (
          <form
            className={`ohq-video-create-card ${!activeVideoSummary ? 'is-solo' : ''}`}
            onSubmit={(e) => void handleSubmitNewVideo(e)}
          >
            <div className="ohq-publish-closure-head">
              <strong>创建短视频分镜草稿（0 费用，仅保存分镜不自动扣费渲染）</strong>
              {activeVideoSummary && (
                <button
                  type="button"
                  className="ohq-text-link"
                  onClick={() => setVideoCreateOpen(false)}
                >
                  取消
                </button>
              )}
            </div>
            <div className="ohq-publish-closure-row">
              <div style={{ flex: '1 1 12rem', minWidth: 0 }}>
                <AppInput
                  size="sm"
                  value={videoTitleDraft}
                  onValueChange={setVideoTitleDraft}
                  placeholder="短视频标题（例如：3个AI反而更累？30秒实测）"
                />
              </div>
              <AppSelect
                size="sm"
                fitContent
                value={videoFormatDraft}
                onChange={(v) => setVideoFormatDraft(v as 'portrait' | 'landscape')}
                options={[
                  { value: 'portrait', label: '9:16 竖屏（小红书/抖音）' },
                  { value: 'landscape', label: '16:9 横屏（B站/YouTube）' },
                ]}
                aria-label="选择视频画幅"
              />
            </div>
            <AppTextarea
              rows={activeVideoSummary ? 9 : 14}
              showCount
              wrapperClassName="ohq-video-script-wrap"
              className="ohq-video-script-textarea"
              value={videoScriptDraft}
              onChange={(e) => setVideoScriptDraft(e.target.value)}
              placeholder="粘贴口播稿或分镜大纲，系统会自动按句拆镜，随后可在下方逐镜选画面、配音和精剪时间线…"
            />
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                提示：保存分镜不触发付费生成；点右上角「宽屏」可展开多轨时间轴。
              </span>
              <button
                type="submit"
                className="ui-btn ui-btn-sm ui-btn-primary"
                disabled={videoCreating || videoScriptDraft.trim().length < 6}
              >
                {videoCreating ? '正在拆镜创建…' : '创建分镜并打开工作台'}
              </button>
            </div>
          </form>
        )}

        {/* Embedded VideoProjectStudio */}
        {activeVideoSummary && (
          <div className="ohq-video-studio-wrap">
            <VideoProjectStudio
              enterpriseId={enterpriseId}
              projectId={activeVideoSummary.id}
              embedded
              onProjectChange={(detail) => {
                setActiveVideoDetail(detail);
                onVideoProjectsRefresh();
              }}
              onOpenProject={(nextId) => onSelectVideoProject(nextId)}
            />
          </div>
        )}
      </div>
    );
  }

  /* ---------------- TAB 2: NODE WHITE-BOX INSPECTOR ---------------- */
  if (activeTab === 'node') {
    if (!inspectedNode || !activeGoalId) {
      return (
        <div className="ohq-artifact-empty">
          <FileText size={24} className="muted" />
          <strong>在左侧点击任意执行步骤</strong>
          <p className="muted">
            这里会展示该步骤的完整中文结论、可折叠底层思考、工具调用日志、A09 审查结论及实时插话纠偏。
          </p>
        </div>
      );
    }

    return (
      <OperatingNodeInspector
        enterpriseId={enterpriseId}
        goalId={activeGoalId}
        goalTitle={activeGoalTitle}
        showCrossGoalBanner={false}
        roleKey={inspectedRoleKey}
        node={inspectedNode}
        isQaView={inspectedIsQaView}
        isWide={isWide}
        focusNonce={focusNonce}
        liveFeed={liveFeed}
        hydratedArtifacts={hydratedArtifacts}
        annotations={annotations}
        reviews={reviews}
        profile={profile}
        canManage={canManage}
        goalActive={goalActive}
        busy={busy}
        onOpenGoal={() => undefined}
        onSwitchQaView={onSwitchQaView}
        onOpenProfile={onOpenProfile}
        onRunNode={onRunNode}
        onResetNode={onResetNode}
        onRetryQa={onRetryQa}
        onDecideGate={onDecideGate}
        onSubmitAnnotation={onSubmitAnnotation}
        onPromoteMemory={onPromoteMemory}
        onCheckWatches={onCheckWatches}
        onLiveRefresh={onLiveRefresh}
      />
    );
  }

  /* ---------------- TAB 3: RESEARCH & STRATEGY DOCUMENTS (ON-DEMAND TRACE) ---------------- */
  if (activeTab === 'docs') {
    if (allGoalDocs.length === 0) {
      return (
        <div className="ohq-artifact-empty">
          <FileText size={24} className="muted" />
          <strong>当前步骤暂无关联调研或策略文档</strong>
          <p className="muted">
            点击左侧任意已完成步骤可加载其关联文档，或前往「作品与资料 → 调研与文档」浏览全公司档案。
          </p>
          <Link
            to={`/app/c/${enterpriseId}/works?tab=docs`}
            className="ui-btn ui-btn-sm ui-btn-secondary"
          >
            浏览全部调研与文档 <ExternalLink size={12} />
          </Link>
        </div>
      );
    }

    return (
      <div className="ohq-artifact-content">
        <div className="ohq-doc-toolbar">
          {allGoalDocs.length > 1 && activeDoc ? (
            <div style={{ flex: '1 1 16rem', minWidth: 0 }}>
              <AppSelect
                size="sm"
                value={activeDoc.id}
                onChange={setSelectedDocId}
                options={allGoalDocs.map((d, idx) => ({
                  value: d.id,
                  label: `${idx + 1}/${allGoalDocs.length} · ${d.title}`,
                }))}
                aria-label="切换阅读文档"
              />
            </div>
          ) : (
            <h2 className="ohq-artifact-title" style={{ flex: 1, minWidth: 0 }}>
              {activeDoc?.title}
            </h2>
          )}

          <div className="ohq-doc-toolbar-meta">
            {activeDoc?.updatedAt && (
              <span className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                {formatSyncTime(activeDoc.updatedAt)}
              </span>
            )}
            <Link
              to={`/app/c/${enterpriseId}/works?tab=docs`}
              className="ui-btn ui-btn-xs ui-btn-ghost"
              title="在作品与资料中查看全公司调研档案"
            >
              全部文档 <ExternalLink size={12} />
            </Link>
          </div>
        </div>

        {activeDoc && (
          <>
            {activeDoc.files && activeDoc.files.length > 0 && (
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {activeDoc.files.map((f) => (
                  <a
                    key={f.id}
                    href={f.downloadUrl}
                    download={f.filename}
                    className="ui-btn ui-btn-xs ui-btn-secondary"
                  >
                    <Download size={12} /> {f.filename}
                  </a>
                ))}
              </div>
            )}
            <article className="ohq-doc-article">
              <MarkdownMessage
                text={activeDoc.content || activeDoc.summary || '（文档正文为空）'}
              />
            </article>
          </>
        )}
      </div>
    );
  }

  /* ---------------- TAB 4: REAL CHANNEL METRICS & STALE SYNC ---------------- */
  if (activeTab === 'metrics') {
    const ch = dashboard?.channels;
    const alert = dashboard?.channelFreshnessAlert;
    const publishedCampaigns = nonArchivedCampaigns.filter((c) => Boolean(c.publishedUrl));

    return (
      <div className="ohq-artifact-content">
        <div className="ohq-artifact-head">
          <div className="ohq-artifact-head-main">
            <span
              className={`ohq-coo-tag ${alert && alert.staleAccountCount > 0 ? 'is-issue' : 'is-watching'}`}
            >
              {alert && alert.staleAccountCount > 0
                ? `数据滞后 · ${alert.staleAccountCount} 个账号待同步`
                : `最后同步：${formatSyncTime(ch?.lastSyncAt ?? null)}`}
            </span>
            <h2 className="ohq-artifact-title">真实渠道数据与发布记录</h2>
          </div>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={syncingChannels}
            onClick={() => void onSyncChannels()}
          >
            <RefreshCw size={12} className={syncingChannels ? 'app-spin-icon' : undefined} />
            {syncingChannels ? '同步中…' : '立即同步真实数据'}
          </button>
        </div>

        <div className="ohq-metrics-strip">
          <div className="ohq-metric-cell">
            <span className="muted">已发布作品</span>
            <strong>{dashboard?.content.published ?? publishedCampaigns.length}</strong>
          </div>
          <div className="ohq-metric-cell">
            <span className="muted">累计真实曝光</span>
            <strong>{ch ? ch.totalViews : '暂无样本'}</strong>
          </div>
          <div className="ohq-metric-cell">
            <span className="muted">真实互动</span>
            <strong>{ch ? ch.totalEngagements : '暂无样本'}</strong>
          </div>
          <div className="ohq-metric-cell">
            <span className="muted">粉丝数</span>
            <strong>{ch ? ch.totalFollowers : '暂无样本'}</strong>
          </div>
        </div>

        {alert && alert.staleAccountCount > 0 && (
          <div className="ohq-alert-strip is-warning">
            <div className="ohq-alert-strip-text">
              <strong>诚实口径提示：</strong>
              <span>
                有 {alert.staleAccountCount} 个渠道账号快照已过期（最早快照{' '}
                {formatSyncTime(alert.oldestSyncAt)}），请同步后再判断内容成败。
              </span>
            </div>
          </div>
        )}

        <div className="ohq-published-list">
          <div className="ohq-copy-box-head">
            <span>已绑定真实链接的作品（{publishedCampaigns.length}）</span>
            <Link to={`/app/c/${enterpriseId}/works?tab=channels`} className="ohq-text-link">
              完整复盘 →
            </Link>
          </div>
          {publishedCampaigns.length === 0 ? (
            <p className="muted" style={{ fontSize: 12.5, padding: '12px 0' }}>
              暂无已回填链接的作品。
            </p>
          ) : (
            <div className="ohq-timeline">
              {publishedCampaigns.map((c) => (
                <div key={c.id} className="ohq-pub-row">
                  <div className="ohq-pub-row-main">
                    <strong>{c.title}</strong>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {c.channel} · {formatSyncTime(c.publishedAt)}
                    </span>
                  </div>
                  {c.publishedUrl && (
                    <a
                      href={c.publishedUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="ohq-text-link"
                    >
                      查看原帖 <ExternalLink size={11} />
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  /* ---------------- TAB 5: BACKLOG / IDEAS ---------------- */
  return (
    <OperatingCoordinatorInspector
      enterpriseId={enterpriseId}
      boundGoalId={activeGoalId}
      canManage={canManage}
      onOpenNewGoal={onOpenNewGoal}
      onBacklogChanged={onBacklogChanged}
    />
  );
}
