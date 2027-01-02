import {
  Archive,
  ArchiveRestore,
  CheckCircle2,
  Clapperboard,
  Copy,
  Download,
  Eye,
  Film,
  Mic,
  MoreHorizontal,
  Network,
  Play,
  Redo2,
  RefreshCw,
  Scissors,
  Share2,
  Sparkles,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useToast } from '../../../components/ToastProvider';
import {
  cancelVideoRenderApi,
  forkVideoProject,
  getVideoProject,
  pollVideoRenderStatusApi,
  redoVideoWorkbench,
  startVideoRenderApi,
  undoVideoWorkbench,
  updateVideoProjectMeta,
  videoRenderOutputUrl,
  videoSubtitleDownloadUrl,
} from './api';
import { AutoFilmAndRoughCutPanel } from './AutoFilmAndRoughCutPanel';
import { CreativeCanvas } from './CreativeCanvas';
import { DirectorAndBatchPanel } from './DirectorAndBatchPanel';
import { NarrationAndSubtitlesPanel } from './NarrationAndSubtitlesPanels';
import { ScriptRevisionPanel, StoryboardPanel } from './ShotPanels';
import { TimelineAndAudioPanel } from './TimelineAndAudioPanels';
import type { VideoProjectDetail } from './types';
import type { VisualContinuityReport } from './visual-review';
import { VisualReviewModal } from './VisualReviewModal';
import './video-studio.css';

type StudioTab = 'board' | 'director' | 'audio' | 'timeline' | 'canvas' | 'autofilm' | 'script' | 'delivery';

export function VideoProjectStudio({
  enterpriseId,
  projectId,
  initialProject,
  refreshSignal = 0,
  embedded = false,
  onProjectChange,
  onOpenProject,
  onQuoteShot,
  onClose,
}: {
  enterpriseId: string;
  projectId: string;
  initialProject?: VideoProjectDetail | null;
  refreshSignal?: number;
  embedded?: boolean;
  onProjectChange?: (next: VideoProjectDetail) => void;
  onOpenProject?: (nextProjectId: string) => void;
  onQuoteShot?: (slot: string, text: string) => void;
  onClose?: () => void;
}) {
  const { notify } = useToast();
  const [project, setProject] = useState<VideoProjectDetail | null>(initialProject ?? null);
  const [loading, setLoading] = useState(!initialProject || initialProject.id !== projectId);
  const [tab, setTab] = useState<StudioTab>('board');
  const [focusSlot, setFocusSlot] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState(initialProject?.title ?? '');
  const [rendering, setRendering] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewReport, setReviewReport] = useState<VisualContinuityReport | null>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  async function reload() {
    setLoading(true);
    try {
      const next = await getVideoProject(enterpriseId, projectId);
      setProject(next);
      setTitleDraft(next.title);
      onProjectChange?.(next);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载视频项目失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setReviewReport(null);
    void reload();
  }, [enterpriseId, projectId, refreshSignal]);

  // Close overflow menu on outside click or Escape.
  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [moreMenuOpen]);

  // Poll active render job cleanly while queued/running/confirming.
  useEffect(() => {
    const job = project?.activeRenderJob;
    if (!job) return;
    if (job.status !== 'queued' && job.status !== 'running' && job.status !== 'confirming') return;
    const timer = window.setInterval(() => {
      void pollVideoRenderStatusApi(enterpriseId, projectId, job.id)
        .then((next) => {
          setProject(next);
          onProjectChange?.(next);
          if (next.activeRenderJob?.status === 'succeeded') {
            setTab('delivery');
          }
        })
        .catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [enterpriseId, projectId, project?.activeRenderJob?.id, project?.activeRenderJob?.status]);

  function applyProject(next: VideoProjectDetail) {
    setProject(next);
    setTitleDraft(next.title);
    onProjectChange?.(next);
  }

  function jumpToShot(slot: string) {
    setFocusSlot(slot);
    setTab('board');
  }

  async function saveTitle() {
    if (!project || !titleDraft.trim() || titleDraft.trim() === project.title) return;
    try {
      const next = await updateVideoProjectMeta(enterpriseId, project.id, {
        title: titleDraft.trim(),
      });
      applyProject(next);
      notify('项目标题已更新', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '修改标题失败', 'error');
    }
  }

  async function handleStartVisualMode() {
    if (!project) return;
    try {
      const next = await updateVideoProjectMeta(enterpriseId, project.id, {
        sourceMode: 'library',
      });
      applyProject(next);
      setTab('director');
      notify('已切换为配画面模式，可立即匹配素材或批量补镜', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '切换失败', 'error');
    }
  }

  async function toggleArchive() {
    if (!project) return;
    setMoreMenuOpen(false);
    const nextArchived = !project.plan.archived;
    try {
      const next = await updateVideoProjectMeta(enterpriseId, project.id, {
        archived: nextArchived,
      });
      applyProject(next);
      notify(nextArchived ? '已归档该视频项目（可随时恢复）' : '已从归档恢复该项目', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error');
    }
  }

  async function toggleShareTeam() {
    if (!project) return;
    setMoreMenuOpen(false);
    const nextVis = project.visibility === 'team' ? 'private' : 'team';
    try {
      const next = await updateVideoProjectMeta(enterpriseId, project.id, { visibility: nextVis });
      applyProject(next);
      notify(nextVis === 'team' ? '已共享给团队成员协作' : '已设为个人私有草稿', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '切换可见性失败', 'error');
    }
  }

  async function handleStartRender() {
    if (!project) return;
    setRendering(true);
    try {
      const next = await startVideoRenderApi(enterpriseId, project.id);
      applyProject(next);
      notify('已提交至 FFmpeg 制片引擎队列，完成后将自动归档成片与字幕', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '提交渲染失败', 'error');
    } finally {
      setRendering(false);
    }
  }

  async function handleCancelRender() {
    if (!project?.activeRenderJob) return;
    try {
      const next = await cancelVideoRenderApi(enterpriseId, project.id, project.activeRenderJob.id);
      applyProject(next);
      notify('已取消制片任务', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '取消失败', 'error');
    }
  }

  async function handleFork() {
    if (!project) return;
    setMoreMenuOpen(false);
    try {
      const copy = await forkVideoProject(enterpriseId, project.id);
      notify(`已创建副本「${copy.title}」`, 'success');
      onOpenProject?.(copy.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : '创建副本失败', 'error');
    }
  }

  async function handleUndo() {
    if (!project) return;
    try {
      const next = await undoVideoWorkbench(enterpriseId, project.id, project.revision);
      applyProject(next);
      notify('已撤销上一步编辑', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '撤销失败', 'error');
    }
  }

  async function handleRedo() {
    if (!project) return;
    try {
      const next = await redoVideoWorkbench(enterpriseId, project.id, project.revision);
      applyProject(next);
      notify('已重做编辑', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '重做失败', 'error');
    }
  }

  if (loading && !project) {
    return (
      <div className="vs-root vs-center-state">
        <span className="secondary" style={{ fontSize: 13 }}>加载视频工作台中…</span>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="vs-root vs-center-state">
        <span className="secondary" style={{ fontSize: 13 }}>未能加载该项目，请重试。</span>
      </div>
    );
  }

  const job = project.activeRenderJob;
  const isJobRunning = Boolean(
    job && (job.status === 'queued' || job.status === 'running' || job.status === 'confirming'),
  );
  const hasDelivery = job?.status === 'succeeded';
  const fps = project.plan.fps || 24;
  const totalFrames = (
    project.timeline?.clips ?? project.plan.shots.map((s) => ({ inFrame: 0, outFrame: s.frames }))
  ).reduce((a, c) => a + Math.max(1, c.outFrame - c.inFrame), 0);
  const totalSeconds = Number((totalFrames / fps).toFixed(1));
  const missingShotCount = project.plan.shots.filter(
    (s) => !project.files.some((f) => f.slot === s.slot && !f.dialogue),
  ).length;

  return (
    <div className={`vs-root ${embedded ? 'is-embedded' : ''}`}>
      {/* Streamlined 2-row header */}
      <div className="vs-header">
        <div className="vs-head-row">
          <div className="vs-head-title-wrap">
            <Film size={14} className="vs-brand-icon" />
            <input
              className="vs-title-input"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => void saveTitle()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              aria-label="视频项目标题"
            />
            <span className="vs-meta-inline">
              {project.format === 'landscape' ? '16:9' : '9:16'} · v{project.revision} · {project.plan.shots.length} 镜 · {totalSeconds}s
            </span>
            {project.plan.archived && <span className="vs-pill-muted">已归档</span>}
          </div>

          <div className="vs-head-actions">
            {project.sourceMode === 'text' && (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                onClick={() => void handleStartVisualMode()}
              >
                <Wand2 size={12} /> 开始配画面
              </button>
            )}

            <button
              type="button"
              className="wc-icon-toggle"
              title="检查画面衔接（本地零费用）"
              aria-label="检查画面衔接"
              onClick={() => setReviewOpen(true)}
            >
              <Eye size={14} />
            </button>

            <button
              type="button"
              className="wc-icon-toggle"
              title={project.undoDepth > 0 ? `撤销 (${project.undoDepth})` : '撤销'}
              aria-label="撤销"
              disabled={!project.canUndo}
              onClick={() => void handleUndo()}
            >
              <Undo2 size={14} />
            </button>
            <button
              type="button"
              className="wc-icon-toggle"
              title={project.redoDepth > 0 ? `重做 (${project.redoDepth})` : '重做'}
              aria-label="重做"
              disabled={!project.canRedo}
              onClick={() => void handleRedo()}
            >
              <Redo2 size={14} />
            </button>

            <div className="vs-more-wrap" ref={moreMenuRef}>
              <button
                type="button"
                className={`wc-icon-toggle ${moreMenuOpen ? 'is-active' : ''}`}
                title="更多操作"
                aria-label="更多操作"
                aria-expanded={moreMenuOpen}
                onClick={() => setMoreMenuOpen((v) => !v)}
              >
                <MoreHorizontal size={15} />
              </button>
              {moreMenuOpen && (
                <div className="vs-more-menu" role="menu">
                  {!project.campaignId && (
                    <button
                      type="button"
                      className="vs-more-item"
                      role="menuitem"
                      onClick={() => void toggleShareTeam()}
                    >
                      <Share2 size={13} />
                      <span>{project.visibility === 'team' ? '转为个人私有' : '共享给团队'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="vs-more-item"
                    role="menuitem"
                    onClick={() => void handleFork()}
                  >
                    <Copy size={13} />
                    <span>创建副本</span>
                  </button>
                  <button
                    type="button"
                    className="vs-more-item"
                    role="menuitem"
                    onClick={() => void toggleArchive()}
                  >
                    {project.plan.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                    <span>{project.plan.archived ? '恢复项目' : '归档项目'}</span>
                  </button>
                  <button
                    type="button"
                    className="vs-more-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void reload();
                    }}
                  >
                    <RefreshCw size={13} />
                    <span>刷新项目</span>
                  </button>
                </div>
              )}
            </div>

            {!embedded && onClose && (
              <button
                type="button"
                className="wc-icon-toggle"
                title="收起工作台"
                aria-label="收起工作台"
                onClick={onClose}
              >
                <X size={15} />
              </button>
            )}
          </div>
        </div>

        <div className="vs-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'board'}
            className={`vs-tab ${tab === 'board' ? 'is-active' : ''}`}
            onClick={() => setTab('board')}
          >
            <Film size={12} /> 分镜
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'director'}
            className={`vs-tab ${tab === 'director' ? 'is-active' : ''}`}
            onClick={() => setTab('director')}
          >
            <Wand2 size={12} /> 导演补镜
            {missingShotCount > 0 && <span className="vs-tab-badge">{missingShotCount}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'audio'}
            className={`vs-tab ${tab === 'audio' ? 'is-active' : ''}`}
            onClick={() => setTab('audio')}
          >
            <Mic size={12} /> 配音与字幕
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'timeline'}
            className={`vs-tab ${tab === 'timeline' ? 'is-active' : ''}`}
            onClick={() => setTab('timeline')}
          >
            <Scissors size={12} /> 精剪台
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'canvas'}
            className={`vs-tab ${tab === 'canvas' ? 'is-active' : ''}`}
            onClick={() => setTab('canvas')}
          >
            <Network size={12} /> 画布
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'autofilm'}
            className={`vs-tab ${tab === 'autofilm' ? 'is-active' : ''}`}
            onClick={() => setTab('autofilm')}
          >
            <Clapperboard size={12} /> 智能成片
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'script'}
            className={`vs-tab ${tab === 'script' ? 'is-active' : ''}`}
            onClick={() => setTab('script')}
          >
            <Sparkles size={12} /> 改稿
          </button>
          {hasDelivery && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'delivery'}
              className={`vs-tab ${tab === 'delivery' ? 'is-active' : ''}`}
              onClick={() => setTab('delivery')}
            >
              <CheckCircle2 size={12} /> 成片交付
            </button>
          )}
        </div>
      </div>

      {/* Scrollable active studio view (Delivery MP4 is mutually exclusive with storyboard editing) */}
      <div className="vs-body">
        {tab === 'board' && (
          <StoryboardPanel
            enterpriseId={enterpriseId}
            project={project}
            focusSlot={focusSlot}
            onFocusSlotChange={setFocusSlot}
            onOpenDirectorTab={() => setTab('director')}
            onProjectChange={applyProject}
            onQuoteShot={onQuoteShot}
          />
        )}
        {tab === 'director' && (
          <DirectorAndBatchPanel
            enterpriseId={enterpriseId}
            project={project}
            onProjectChange={applyProject}
            onJumpToShot={jumpToShot}
          />
        )}
        {tab === 'audio' && (
          <NarrationAndSubtitlesPanel
            enterpriseId={enterpriseId}
            project={project}
            onProjectChange={applyProject}
          />
        )}
        {tab === 'timeline' && (
          <TimelineAndAudioPanel
            enterpriseId={enterpriseId}
            project={project}
            onProjectChange={applyProject}
          />
        )}
        {tab === 'canvas' && (
          <CreativeCanvas
            enterpriseId={enterpriseId}
            project={project}
            onProjectChange={applyProject}
            onJumpToShot={jumpToShot}
            onJumpToPrecision={() => setTab('timeline')}
          />
        )}
        {tab === 'autofilm' && (
          <AutoFilmAndRoughCutPanel
            enterpriseId={enterpriseId}
            project={project}
            onProjectChange={applyProject}
            onOpenTab={(nextTab) => setTab(nextTab)}
          />
        )}
        {tab === 'script' && (
          <ScriptRevisionPanel
            enterpriseId={enterpriseId}
            project={project}
            onProjectChange={applyProject}
            onOpenProject={onOpenProject}
          />
        )}
        {tab === 'delivery' && hasDelivery && job && (
          <div className="vs-delivery-stage">
            <div className="row between wrap" style={{ gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                <CheckCircle2 size={16} className="vs-status-ok" />
                <strong style={{ fontSize: 14 }}>成片 MP4 已就绪（v{project.revision}）</strong>
                {job.resultSizeBytes && (
                  <span className="vs-meta-inline">
                    {(job.resultSizeBytes / 1024 / 1024).toFixed(2)} MB
                  </span>
                )}
              </div>
              <div className="row wrap" style={{ gap: 6 }}>
                <a
                  href={videoRenderOutputUrl(enterpriseId, project.id, job.id, true)}
                  className="ui-btn ui-btn-sm ui-btn-primary"
                >
                  <Download size={12} /> 下载 MP4
                </a>
                {project.audioSettings?.subtitles?.enabled && (
                  <a
                    href={videoSubtitleDownloadUrl(enterpriseId, project.id)}
                    className="ui-btn ui-btn-sm"
                  >
                    <Download size={12} /> 下载 SRT 字幕
                  </a>
                )}
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  onClick={() => setTab('board')}
                >
                  返回继续编辑
                </button>
              </div>
            </div>

            <div className={`vs-delivery-player-wrap ${project.format === 'landscape' ? 'is-landscape' : 'is-portrait'}`}>
              <video
                controls
                playsInline
                preload="metadata"
                src={videoRenderOutputUrl(enterpriseId, project.id, job.id)}
                className="vs-delivery-video"
              />
            </div>

            <div className="secondary" style={{ fontSize: 12 }}>
              成片已自动归档至企业工作空间。如需外发至小红书、抖音或视频号，请下载 MP4 后人工发布，系统不会自动代发。
            </div>
          </div>
        )}
      </div>

      {/* Sticky bottom render dock */}
      <footer className="vs-render-dock">
        <div className="vs-render-bar">
          <div className="vs-render-status">
            {hasDelivery && job ? (
              <>
                <span className="vs-status-ok">成片已就绪</span>
                {tab !== 'delivery' && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={() => setTab('delivery')}
                  >
                    <Play size={12} /> 查看成片
                  </button>
                )}
                <a
                  href={videoRenderOutputUrl(enterpriseId, project.id, job.id, true)}
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  title="下载 MP4"
                >
                  <Download size={12} /> MP4
                </a>
                {project.audioSettings?.subtitles?.enabled && (
                  <a
                    href={videoSubtitleDownloadUrl(enterpriseId, project.id)}
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    title="下载 SRT"
                  >
                    <Download size={12} /> SRT
                  </a>
                )}
              </>
            ) : job?.status === 'failed' ? (
              <span className="vs-status-danger" title={job.errorMessage || '请检查素材与引擎'}>
                合成失败：{job.errorMessage || '请检查素材与引擎'}
              </span>
            ) : job?.status === 'canceled' ? (
              <span className="muted">已取消合成</span>
            ) : isJobRunning ? (
              <span className="vs-status-active">合成中（{job?.stage || job?.status}）…</span>
            ) : (
              <span className="muted vs-shot-timing">
                {project.plan.shots.length} 镜 · {totalSeconds}s
                {project.visibility === 'team' ? ' · 团队共享' : ' · 私有'}
              </span>
            )}
          </div>

          <div className="vs-render-actions">
            {isJobRunning ? (
              <button
                type="button"
                className="ui-btn ui-btn-sm"
                onClick={() => void handleCancelRender()}
              >
                取消合成
              </button>
            ) : (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                disabled={rendering}
                onClick={() => void handleStartRender()}
              >
                <Play size={12} /> {rendering ? '提交中…' : hasDelivery ? '重新合成 MP4' : '确认素材并合成 MP4'}
              </button>
            )}
          </div>
        </div>
      </footer>

      <VisualReviewModal
        open={reviewOpen}
        enterpriseId={enterpriseId}
        project={project}
        report={reviewReport}
        onReportChange={setReviewReport}
        onJumpToShot={jumpToShot}
        onClose={() => setReviewOpen(false)}
      />
    </div>
  );
}
