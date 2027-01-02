import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clapperboard,
  Film,
  FolderOpen,
  Mic,
  Play,
  Scissors,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { AppSelect } from '../../../components/AppSelect';
import { AppCheckbox } from '../../../components/form/AppCheckbox';
import { useToast } from '../../../components/ToastProvider';
import {
  editVideoWorkbench,
  generateShotCandidateApi,
  searchVideoWorkspaceMedia,
  startVideoRenderApi,
  synthesizeProjectSpeechApi,
  videoMediaFileUrl,
} from './api';
import {
  computeAutoFilmReadiness,
  planRoughCutSegments,
  type RoughCutSegment,
} from './canvas-utils';
import { SMART_MIX_PRESETS } from './precision-utils';
import type { VideoProjectDetail, WorkspaceMediaItem } from './types';
import { WorkspaceMediaPickerModal } from './WorkspaceMediaPickerModal';

function readVideoDurationFromUrl(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    const timer = window.setTimeout(() => reject(new Error('读取原片时长超时')), 8000);
    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const dur = Number(video.duration);
      video.src = '';
      if (Number.isFinite(dur) && dur > 0) resolve(dur);
      else reject(new Error('无法识别该视频时长'));
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error('视频解码失败，请确认格式为 MP4/MOV'));
    };
    video.src = url;
  });
}

export function AutoFilmAndRoughCutPanel({
  enterpriseId,
  project,
  onProjectChange,
  onOpenTab,
}: {
  enterpriseId: string;
  project: VideoProjectDetail;
  onProjectChange: (next: VideoProjectDetail) => void;
  onOpenTab: (tab: 'board' | 'director' | 'audio' | 'timeline' | 'delivery') => void;
}) {
  const { notify } = useToast();
  const [subMode, setSubMode] = useState<'autofilm' | 'roughcut'>('autofilm');

  // Auto-Film state
  const readiness = useMemo(() => computeAutoFilmReadiness(project), [project]);
  const [autoBusy, setAutoBusy] = useState<string | null>(null);
  const [aiFillKind, setAiFillKind] = useState<'image' | 'video'>('image');
  const [aiFillConfirmed, setAiFillConfirmed] = useState(false);

  // Rough-Cut state
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [sourceVideo, setSourceVideo] = useState<WorkspaceMediaItem | null>(null);
  const [sourceDuration, setSourceDuration] = useState<number | null>(null);
  const [analyzingSource, setAnalyzingSource] = useState(false);
  const [segmentSec, setSegmentSec] = useState(5);
  const [keepCameraAudio, setKeepCameraAudio] = useState(true);
  const [segments, setSegments] = useState<RoughCutSegment[]>([]);
  const [applyingCut, setApplyingCut] = useState(false);

  const fps = project.plan.fps || 24;

  async function handleAutoMatchFree() {
    setAutoBusy('match');
    try {
      const visualSlots = new Set(project.files.filter((f) => !f.dialogue).map((f) => f.slot));
      const missing = project.plan.shots.filter((s) => !visualSlots.has(s.slot));
      if (missing.length === 0) {
        notify('所有镜头均已配齐画面', 'info');
        return;
      }
      const [videos, images] = await Promise.all([
        searchVideoWorkspaceMedia(enterpriseId, { kind: 'video', limit: 50 }),
        searchVideoWorkspaceMedia(enterpriseId, { kind: 'image', limit: 50 }),
      ]);
      const pool = [...videos, ...images];
      if (pool.length === 0) {
        notify('企业素材库暂无图片或视频，可使用下方 AI 补镜', 'info');
        return;
      }
      const select: Array<{ slot: string; workspaceItemId: string; fileId: string }> = [];
      missing.forEach((shot, idx) => {
        const picked = pool[idx % pool.length];
        if (picked) {
          select.push({ slot: shot.slot, workspaceItemId: picked.workspaceItemId, fileId: picked.fileId });
        }
      });
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        label: `自动成片：匹配素材库 (${select.length} 镜)`,
        patch: { select },
      });
      onProjectChange(res.project);
      notify(`已从企业素材库免费匹配 ${select.length} 镜画面`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '匹配失败', 'error');
    } finally {
      setAutoBusy(null);
    }
  }

  async function handleAutoFillMissingAi() {
    if (!aiFillConfirmed) {
      notify('请先勾选费用确认框', 'error');
      return;
    }
    const visualSlots = new Set(project.files.filter((f) => !f.dialogue).map((f) => f.slot));
    const missing = project.plan.shots.filter((s) => !visualSlots.has(s.slot));
    if (missing.length === 0) {
      notify('已无缺失镜头', 'info');
      return;
    }
    setAutoBusy('ai-fill');
    let latest = project;
    let ok = 0;
    try {
      for (const shot of missing) {
        const res = await generateShotCandidateApi(enterpriseId, latest.id, {
          shotId: shot.id,
          kind: aiFillKind,
          prompt: shot.text,
          autoAdopt: true,
          durationSeconds: 5,
        });
        latest = res.project;
        onProjectChange(latest);
        ok += 1;
      }
      notify(`已自动补齐 ${ok} 个缺失镜头并采纳`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : `已完成 ${ok} 镜后中断`, 'error');
    } finally {
      setAutoBusy(null);
    }
  }

  async function handleAutoFreeVoiceAndMix() {
    setAutoBusy('voice-mix');
    let latest = project;
    try {
      const existingDlgSlots = new Set(
        latest.files
          .filter((f) => Boolean(f.dialogue && f.dialogue.adopted !== false))
          .map((f) => f.dialogue!.slot),
      );
      for (const shot of latest.plan.shots) {
        if (existingDlgSlots.has(shot.slot)) continue;
        const res = await synthesizeProjectSpeechApi(enterpriseId, latest.id, {
          operation: 'dubbing',
          modelId: 'macos-speech',
          voiceId: 'Tingting',
          text: shot.text,
          slot: shot.slot,
          speaker: '旁白',
          autoAdopt: true,
        });
        latest = res.project;
        onProjectChange(latest);
      }

      const editRes = await editVideoWorkbench(enterpriseId, latest.id, {
        expectedRevision: latest.revision,
        label: '自动成片：开启字幕与口播智能混音',
        patch: {
          subtitles: {
            enabled: true,
            style: { position: 'bottom', size: 'medium', color: 'white' },
          },
          mix: SMART_MIX_PRESETS.voice_focus.mix,
          transition: latest.plan.shots.length >= 2 ? { color: 'black', frames: 12 } : null,
        },
      });
      onProjectChange(editRes.project);
      notify('已完成本机免费配音、开启自动字幕并套用口播混音与淡黑转场', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '配音与混音配置失败', 'error');
    } finally {
      setAutoBusy(null);
    }
  }

  async function handleAutoRender() {
    setAutoBusy('render');
    try {
      const next = await startVideoRenderApi(enterpriseId, project.id);
      onProjectChange(next);
      notify('已提交至 FFmpeg 制片引擎，成片完成后将自动切至交付播放器', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '提交渲染失败', 'error');
    } finally {
      setAutoBusy(null);
    }
  }

  async function handleSelectSourceVideo(item: WorkspaceMediaItem) {
    setSourceVideo(item);
    setAnalyzingSource(true);
    try {
      const url = videoMediaFileUrl(enterpriseId, item.fileId);
      const dur = await readVideoDurationFromUrl(url);
      setSourceDuration(dur);
      setSegments(planRoughCutSegments(dur, project.plan.shots, fps, segmentSec, keepCameraAudio));
      notify(`已解析原片时长 ${dur.toFixed(1)}s，并按 ${project.plan.shots.length} 个分镜切出推荐选段`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '分析原片失败', 'error');
      setSourceDuration(null);
      setSegments([]);
    } finally {
      setAnalyzingSource(false);
    }
  }

  function recomputeSegments(nextSec: number, nextKeepAudio: boolean) {
    setSegmentSec(nextSec);
    setKeepCameraAudio(nextKeepAudio);
    if (sourceDuration) {
      setSegments(planRoughCutSegments(sourceDuration, project.plan.shots, fps, nextSec, nextKeepAudio));
    }
  }

  async function applyRoughCutToTimeline() {
    if (!sourceVideo) return;
    const chosen = segments.filter((s) => s.checked);
    if (chosen.length === 0) {
      notify('请至少勾选 1 个粗剪片段', 'info');
      return;
    }
    setApplyingCut(true);
    try {
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        label: `原片智能粗剪：${sourceVideo.filename} (${chosen.length} 段)`,
        patch: {
          select: chosen.map((seg) => ({
            slot: seg.slot,
            workspaceItemId: sourceVideo.workspaceItemId,
            fileId: sourceVideo.fileId,
          })),
          trim: chosen.map((seg) => ({
            slot: seg.slot,
            inFrame: seg.inFrame,
            outFrame: seg.outFrame,
            sourceVideo: true,
            keepAudio: seg.keepAudio,
          })),
        },
      });
      onProjectChange(res.project);
      notify(`已将 ${chosen.length} 段原片粗剪写入时间线，可去「时间线 → 五轨专业精剪台」继续细调`, 'success');
      onOpenTab('timeline');
    } catch (err) {
      notify(err instanceof Error ? err.message : '应用原片粗剪失败', 'error');
    } finally {
      setApplyingCut(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="vs-mode-switch" role="tablist" aria-label="智能成片与原片粗剪">
        <button
          type="button"
          role="tab"
          aria-selected={subMode === 'autofilm'}
          className={`vs-subpill ${subMode === 'autofilm' ? 'is-active' : ''}`}
          onClick={() => setSubMode('autofilm')}
        >
          <Clapperboard size={12} /> AI 自动成片引导
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subMode === 'roughcut'}
          className={`vs-subpill ${subMode === 'roughcut' ? 'is-active' : ''}`}
          onClick={() => setSubMode('roughcut')}
        >
          <Scissors size={12} /> 原片智能粗剪
        </button>
      </div>

      {subMode === 'autofilm' ? (
        <div className="stack" style={{ gap: 10 }}>
          <div className="vs-card vs-card-muted">
            <strong style={{ fontSize: 13 }}>一站式诚实成片向导（每步透明边界，无隐式扣费）</strong>
            <span className="secondary" style={{ fontSize: 12 }}>
              按顺序完成画面配齐、本机免费配音/字幕/混音与 FFmpeg 合成。可随时跳到对应分栏手动精修。
            </span>
          </div>

          {/* Step 1: Storyboard */}
          <div className="vs-autofilm-step">
            <div className="row between wrap" style={{ gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                <CheckCircle2 size={15} className="vs-status-ok" />
                <strong style={{ fontSize: 12.5 }}>1. 分镜脚本已就绪</strong>
                <span className="vs-meta-inline">{readiness.totalShots} 镜</span>
              </div>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => onOpenTab('board')}>
                查看分镜
              </button>
            </div>
          </div>

          {/* Step 2: Visuals */}
          <div className="vs-autofilm-step">
            <div className="row between wrap" style={{ gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                {readiness.missingShots === 0 ? (
                  <CheckCircle2 size={15} className="vs-status-ok" />
                ) : (
                  <Film size={15} style={{ color: 'var(--brand-primary)' }} />
                )}
                <strong style={{ fontSize: 12.5 }}>2. 分镜画面配齐</strong>
                <span className="vs-meta-inline">
                  已配 {readiness.filledShots}/{readiness.totalShots} 镜
                </span>
              </div>
              <div className="row wrap" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  disabled={autoBusy !== null || readiness.missingShots === 0}
                  onClick={() => void handleAutoMatchFree()}
                >
                  <Wand2 size={12} /> {autoBusy === 'match' ? '匹配中…' : '免费优先匹配素材库'}
                </button>
                <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => onOpenTab('director')}>
                  导演细致设置
                </button>
              </div>
            </div>

            {readiness.missingShots > 0 && (
              <div className="vs-card vs-card-muted" style={{ gap: 8 }}>
                <div className="row between wrap" style={{ gap: 8 }}>
                  <span className="row" style={{ gap: 6, fontSize: 12 }}>
                    <AlertTriangle size={13} style={{ color: '#d97706' }} />
                    剩余 {readiness.missingShots} 个空镜可用 AI 一键补齐（调用企业模型额度）
                  </span>
                  <div style={{ width: 150 }}>
                    <AppSelect
                      size="sm"
                      aria-label="自动补镜类型"
                      value={aiFillKind}
                      onChange={(v) => setAiFillKind(v === 'video' ? 'video' : 'image')}
                      options={[
                        { value: 'image', label: 'AI 静态分镜图' },
                        { value: 'video', label: 'AI 动态视频片段' },
                      ]}
                    />
                  </div>
                </div>
                <AppCheckbox
                  size="sm"
                  checked={aiFillConfirmed}
                  onChange={setAiFillConfirmed}
                  label={`我已确认调用企业 ${aiFillKind === 'video' ? '视频' : '图片'} 模型补齐剩余 ${readiness.missingShots} 镜`}
                />
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={autoBusy !== null || !aiFillConfirmed}
                    onClick={() => void handleAutoFillMissingAi()}
                  >
                    <Sparkles size={12} /> {autoBusy === 'ai-fill' ? 'AI 补镜中…' : '确认并补齐空镜'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Step 3: Free Voice + Subtitles + Smart Mix + Transition */}
          <div className="vs-autofilm-step">
            <div className="row between wrap" style={{ gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                {readiness.dialogueCount >= readiness.totalShots && readiness.subtitlesEnabled ? (
                  <CheckCircle2 size={15} className="vs-status-ok" />
                ) : (
                  <Mic size={15} style={{ color: 'var(--brand-primary)' }} />
                )}
                <strong style={{ fontSize: 12.5 }}>3. 配音、自动字幕、智能混音与淡黑转场</strong>
                <span className="vs-meta-inline">
                  对白 {readiness.dialogueCount} 条 · {readiness.subtitlesEnabled ? '字幕开' : '字幕关'}
                </span>
              </div>
              <div className="row wrap" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  disabled={autoBusy !== null}
                  onClick={() => void handleAutoFreeVoiceAndMix()}
                >
                  <Check size={12} /> {autoBusy === 'voice-mix' ? '配置中…' : '一键免费配音 + 字幕 + 混音'}
                </button>
                <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => onOpenTab('audio')}>
                  换云端音色
                </button>
              </div>
            </div>
          </div>

          {/* Step 4: Render Final MP4 */}
          <div className="vs-autofilm-step">
            <div className="row between wrap" style={{ gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                {readiness.mp4Ready ? (
                  <CheckCircle2 size={15} className="vs-status-ok" />
                ) : (
                  <Play size={15} style={{ color: 'var(--brand-primary)' }} />
                )}
                <strong style={{ fontSize: 12.5 }}>4. 合成最终成片 MP4</strong>
                <span className="vs-meta-inline">
                  {readiness.mp4Ready ? '成片已就绪' : 'FFmpeg 本地合成 · 0 模型费'}
                </span>
              </div>
              <div className="row wrap" style={{ gap: 6 }}>
                {readiness.mp4Ready && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm"
                    onClick={() => onOpenTab('delivery')}
                  >
                    查看成片
                  </button>
                )}
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  disabled={autoBusy !== null}
                  onClick={() => void handleAutoRender()}
                >
                  <Play size={12} /> {autoBusy === 'render' ? '提交中…' : '立即合成 MP4'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          <div className="vs-card">
            <div className="row between wrap" style={{ gap: 8 }}>
              <div className="row" style={{ gap: 6 }}>
                <Scissors size={14} style={{ color: 'var(--brand-primary)' }} />
                <strong style={{ fontSize: 13 }}>原片智能粗剪（零费用本地解析）</strong>
              </div>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                disabled={analyzingSource}
                onClick={() => setSourcePickerOpen(true)}
              >
                <FolderOpen size={12} /> {sourceVideo ? '更换源视频' : '从素材库选源视频'}
              </button>
            </div>
            <div className="secondary" style={{ fontSize: 12 }}>
              选择企业工作空间中的长视频（MP4/MOV），自动按分镜数量切分原片时间区间，可选保留原片现场同期声（已打通 video-studio 原片引擎）。
            </div>

            {sourceVideo && (
              <div className="vs-card vs-card-muted" style={{ gap: 8 }}>
                <div className="row between wrap" style={{ gap: 8 }}>
                  <strong style={{ fontSize: 12.5 }}>{sourceVideo.filename}</strong>
                  <span className="vs-meta-inline">
                    {analyzingSource
                      ? '解析时长中…'
                      : sourceDuration
                        ? `总长 ${sourceDuration.toFixed(1)}s · ${Math.round(sourceDuration * fps)} 帧`
                        : '未解析'}
                  </span>
                </div>

                {sourceDuration && (
                  <div className="row wrap" style={{ gap: 12, alignItems: 'center' }}>
                    <div className="row" style={{ gap: 6 }}>
                      <span className="secondary" style={{ fontSize: 12 }}>每段目标时长</span>
                      <div style={{ width: 92 }}>
                        <AppSelect
                          size="sm"
                          aria-label="每段时长"
                          value={String(segmentSec)}
                          onChange={(v) => recomputeSegments(Number(v), keepCameraAudio)}
                          options={[
                            { value: '3', label: '3 秒' },
                            { value: '4', label: '4 秒' },
                            { value: '5', label: '5 秒' },
                            { value: '6', label: '6 秒' },
                            { value: '8', label: '8 秒' },
                          ]}
                        />
                      </div>
                    </div>
                    <AppCheckbox
                      size="sm"
                      checked={keepCameraAudio}
                      onChange={(checked) => recomputeSegments(segmentSec, checked)}
                      label="保留原片同期声 (keepAudio)"
                    />
                  </div>
                )}
              </div>
            )}

            {segments.length > 0 && (
              <div className="stack" style={{ gap: 6 }}>
                {segments.map((seg, idx) => (
                  <div key={seg.id} className="vs-clip-row">
                    <AppCheckbox
                      size="sm"
                      checked={seg.checked}
                      onChange={(checked) =>
                        setSegments((prev) =>
                          prev.map((s, i) => (i === idx ? { ...s, checked } : s)),
                        )
                      }
                      label={
                        <span className="row" style={{ gap: 6 }}>
                          <span className="vs-slot-pill">{seg.slot}</span>
                          <span className="vs-shot-timing">
                            {seg.startSec}s – {seg.endSec}s（帧 {seg.inFrame}–{seg.outFrame}）
                          </span>
                        </span>
                      }
                    />
                    <span className="secondary" style={{ fontSize: 11.5 }}>
                      {seg.keepAudio ? '含同期声' : '静音画面'}
                    </span>
                  </div>
                ))}

                <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={applyingCut}
                    onClick={() => void applyRoughCutToTimeline()}
                  >
                    <Check size={12} /> {applyingCut ? '写入中…' : `应用粗剪到时间线 (${segments.filter((s) => s.checked).length} 段)`}
                  </button>
                </div>
              </div>
            )}
          </div>

          <WorkspaceMediaPickerModal
            open={sourcePickerOpen}
            enterpriseId={enterpriseId}
            kind="video"
            title="选择源视频素材（MP4 / MOV）"
            onClose={() => setSourcePickerOpen(false)}
            onSelect={(item) => {
              setSourcePickerOpen(false);
              void handleSelectSourceVideo(item);
            }}
          />
        </div>
      )}
    </div>
  );
}
