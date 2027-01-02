import {
  Check,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  Layers,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Sliders,
  Sparkles,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppSelect } from '../../../components/AppSelect';
import { useToast } from '../../../components/ToastProvider';
import { editVideoWorkbench, videoMediaFileUrl } from './api';
import {
  addPipLayerToDraft,
  buildPrecisionCommitPatch,
  computeShotSpans,
  createPrecisionDraft,
  formatTimecode,
  reorderClipInDraft,
  resolvePlayheadState,
  SMART_MIX_PRESETS,
  trimClipInDraft,
  type PrecisionDraft,
} from './precision-utils';
import type { VideoProjectDetail } from './types';

type InspectorMode = 'clip' | 'pip' | 'transition' | 'mix';

export function PrecisionEditor({
  enterpriseId,
  project,
  onProjectChange,
}: {
  enterpriseId: string;
  project: VideoProjectDetail;
  onProjectChange: (next: VideoProjectDetail) => void;
}) {
  const { notify } = useToast();
  const fps = project.timeline?.fps || project.plan.fps || 24;

  // Local undo/redo history for instant frame-accurate editing before single server commit
  const [draft, setDraft] = useState<PrecisionDraft>(() => createPrecisionDraft(project));
  const [undoStack, setUndoStack] = useState<PrecisionDraft[]>([]);
  const [redoStack, setRedoStack] = useState<PrecisionDraft[]>([]);
  const [dirty, setDirty] = useState(false);
  const [committing, setCommitting] = useState(false);

  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [selectedShotId, setSelectedShotId] = useState<string>(project.plan.shots[0]?.id ?? '');
  const [inspector, setInspector] = useState<InspectorMode>('clip');
  const [dragFromIdx, setDragFromIdx] = useState<number | null>(null);
  const [pipSourceSlot, setPipSourceSlot] = useState<string>(project.plan.shots[1]?.slot ?? project.plan.shots[0]?.slot ?? 'S01');

  const monitorVideoRef = useRef<HTMLVideoElement | null>(null);

  // Sync draft when server project revision changes externally
  useEffect(() => {
    setDraft(createPrecisionDraft(project));
    setUndoStack([]);
    setRedoStack([]);
    setDirty(false);
  }, [project.id, project.revision]);

  const { spans, totalFrames } = useMemo(
    () => computeShotSpans(draft, project.plan.shots),
    [draft, project.plan.shots],
  );

  const visualFileBySlot = useMemo(() => {
    const map = new Map<string, VideoProjectDetail['files'][number]>();
    for (const f of project.files) {
      if (!f.dialogue) map.set(f.slot, f);
    }
    return map;
  }, [project.files]);

  const adoptedDialogues = useMemo(
    () => project.files.filter((f) => Boolean(f.dialogue && f.dialogue.adopted !== false)),
    [project.files],
  );
  const musicFile = useMemo(() => project.files.find((f) => f.slot === 'music'), [project.files]);

  const snapshot = useMemo(
    () =>
      resolvePlayheadState(
        playhead,
        spans,
        draft.layers,
        draft.transition,
        adoptedDialogues,
        project.audioSettings?.subtitles?.corrections,
        fps,
      ),
    [playhead, spans, draft.layers, draft.transition, adoptedDialogues, project.audioSettings?.subtitles?.corrections, fps],
  );

  // Synced frame ticker when playing
  useEffect(() => {
    if (!playing) return;
    const intervalMs = Math.max(16, Math.round(1000 / fps));
    const timer = window.setInterval(() => {
      setPlayhead((prev) => {
        if (prev + 1 >= totalFrames) {
          setPlaying(false);
          return 0;
        }
        return prev + 1;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [playing, fps, totalFrames]);

  // Sync video monitor currentTime when scrubbing or stepping frames
  useEffect(() => {
    const vid = monitorVideoRef.current;
    if (!vid || !snapshot.activeSpan) return;
    const targetSec = (snapshot.activeSpan.clip.inFrame + snapshot.localFrame) / fps;
    if (Number.isFinite(targetSec) && Math.abs(vid.currentTime - targetSec) > 0.12) {
      try {
        vid.currentTime = targetSec;
      } catch {
        // Ignore seek before metadata ready
      }
    }
  }, [snapshot.activeSpan?.shot.id, snapshot.localFrame, fps]);

  function mutateDraft(updater: (prev: PrecisionDraft) => PrecisionDraft) {
    setDraft((prev) => {
      const next = updater(prev);
      setUndoStack((u) => [...u.slice(-29), prev]);
      setRedoStack([]);
      setDirty(true);
      return next;
    });
  }

  function handleLocalUndo() {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1]!;
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r, draft]);
    setDraft(previous);
    setDirty(true);
  }

  function handleLocalRedo() {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1]!;
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, draft]);
    setDraft(next);
    setDirty(true);
  }

  function handleResetLocal() {
    setDraft(createPrecisionDraft(project));
    setUndoStack([]);
    setRedoStack([]);
    setDirty(false);
  }

  async function commitPrecisionEdit() {
    setCommitting(true);
    try {
      const { patch, changes } = buildPrecisionCommitPatch(draft, project);
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        label: `精剪台应用：${changes.join(' · ')}`,
        patch,
      });
      onProjectChange(res.project);
      setDirty(false);
      setUndoStack([]);
      setRedoStack([]);
      notify(`已应用精剪（${changes.join(' · ')}）`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '应用精剪失败', 'error');
    } finally {
      setCommitting(false);
    }
  }

  const activeFile = snapshot.activeSpan ? visualFileBySlot.get(snapshot.activeSpan.shot.slot) : undefined;
  const selectedSpan =
    spans.find((s) => s.shot.id === selectedShotId) ?? snapshot.activeSpan ?? spans[0] ?? null;

  return (
    <div className="vs-precision-root">
      {/* Top Precision Toolbar */}
      <div className="vs-precision-toolbar">
        <div className="row wrap" style={{ gap: 6 }}>
          <button
            type="button"
            className="ui-btn ui-btn-sm"
            onClick={() => setPlaying((p) => !p)}
            title="播放 / 暂停预览"
          >
            {playing ? <Pause size={12} /> : <Play size={12} />}
            {playing ? '暂停' : '播放'}
          </button>
          <button
            type="button"
            className="wc-icon-toggle"
            title="后退 1 帧"
            aria-label="后退 1 帧"
            onClick={() => {
              setPlaying(false);
              setPlayhead((p) => Math.max(0, p - 1));
            }}
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            className="wc-icon-toggle"
            title="前进 1 帧"
            aria-label="前进 1 帧"
            onClick={() => {
              setPlaying(false);
              setPlayhead((p) => Math.min(totalFrames - 1, p + 1));
            }}
          >
            <ChevronRight size={14} />
          </button>
          <span className="vs-timecode-pill">
            {formatTimecode(playhead, fps)} / {formatTimecode(totalFrames, fps)}
          </span>
        </div>

        <div className="row wrap" style={{ gap: 4 }}>
          <button
            type="button"
            className="wc-icon-toggle"
            title="本地撤销"
            aria-label="本地撤销"
            disabled={undoStack.length === 0}
            onClick={handleLocalUndo}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="wc-icon-toggle"
            title="本地重做"
            aria-label="本地重做"
            disabled={redoStack.length === 0}
            onClick={handleLocalRedo}
          >
            <Redo2 size={14} />
          </button>
          {dirty && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              onClick={handleResetLocal}
            >
              <RotateCcw size={12} /> 放弃草稿
            </button>
          )}
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={!dirty || committing}
            onClick={() => void commitPrecisionEdit()}
          >
            <Check size={12} /> {committing ? '应用中…' : dirty ? '应用精剪' : '已同步'}
          </button>
        </div>
      </div>

      {/* Upper Stage: Synced Monitor + Inspector */}
      <div className="vs-precision-stage">
        {/* Synced Preview Monitor */}
        <div className="vs-monitor-col">
          <div className={`vs-monitor-frame ${project.format === 'landscape' ? 'is-landscape' : 'is-portrait'}`}>
            {activeFile ? (
              activeFile.mimeType.startsWith('video/') ? (
                <video
                  ref={monitorVideoRef}
                  src={videoMediaFileUrl(enterpriseId, activeFile.fileId)}
                  muted
                  playsInline
                  preload="metadata"
                  className="vs-monitor-media"
                />
              ) : (
                <img
                  src={videoMediaFileUrl(enterpriseId, activeFile.fileId)}
                  alt={activeFile.name}
                  className="vs-monitor-media"
                />
              )
            ) : (
              <div className="vs-monitor-textcard">
                <span className="vs-slot-pill">{snapshot.activeSpan?.shot.slot}</span>
                <p>{snapshot.activeSpan?.shot.text}</p>
              </div>
            )}

            {/* Live PiP Overlay Layers */}
            {snapshot.activeOverlays.map((ov, idx) => {
              const ovFile = visualFileBySlot.get(ov.layer.sourceSlot);
              return (
                <div
                  key={`${ov.layer.slot}-${ov.layer.track}-${idx}`}
                  className="vs-monitor-pip"
                  style={{
                    left: `${ov.x}%`,
                    top: `${ov.y}%`,
                    width: `${ov.size}%`,
                    height: `${ov.size}%`,
                  }}
                  title={`画中画：${ov.layer.sourceSlot}`}
                >
                  {ovFile ? (
                    ovFile.mimeType.startsWith('video/') ? (
                      <video src={videoMediaFileUrl(enterpriseId, ovFile.fileId)} muted playsInline />
                    ) : (
                      <img src={videoMediaFileUrl(enterpriseId, ovFile.fileId)} alt={ovFile.name} />
                    )
                  ) : (
                    <span>{ov.layer.sourceSlot}</span>
                  )}
                </div>
              );
            })}

            {/* Live Subtitle Preview */}
            {project.audioSettings?.subtitles?.enabled && snapshot.activeSubtitle && (
              <div
                className={`vs-monitor-caption is-${project.audioSettings.subtitles.style?.position ?? 'bottom'} is-${project.audioSettings.subtitles.style?.color ?? 'white'}`}
              >
                {snapshot.activeSubtitle}
              </div>
            )}

            {/* Live Fade Transition Preview */}
            {snapshot.fadeColor && snapshot.fadeOpacity > 0 && (
              <div
                className="vs-monitor-fade"
                style={{
                  background: snapshot.fadeColor === 'white' ? '#ffffff' : '#000000',
                  opacity: snapshot.fadeOpacity,
                }}
              />
            )}
          </div>

          <input
            type="range"
            className="vs-scrubber"
            min={0}
            max={Math.max(1, totalFrames - 1)}
            value={playhead}
            onChange={(e) => {
              setPlaying(false);
              setPlayhead(Number(e.target.value));
            }}
            aria-label="播放头进度条"
          />
        </div>

        {/* Right Inspector: Clip / PiP / Transition / Smart Mix */}
        <div className="vs-inspector-col">
          <div className="vs-inspector-tabs">
            <button
              type="button"
              className={`vs-subpill ${inspector === 'clip' ? 'is-active' : ''}`}
              onClick={() => setInspector('clip')}
            >
              片段裁剪
            </button>
            <button
              type="button"
              className={`vs-subpill ${inspector === 'pip' ? 'is-active' : ''}`}
              onClick={() => setInspector('pip')}
            >
              <Layers size={11} /> 画中画 ({draft.layers.length})
            </button>
            <button
              type="button"
              className={`vs-subpill ${inspector === 'transition' ? 'is-active' : ''}`}
              onClick={() => setInspector('transition')}
            >
              <Sparkles size={11} /> 转场
            </button>
            <button
              type="button"
              className={`vs-subpill ${inspector === 'mix' ? 'is-active' : ''}`}
              onClick={() => setInspector('mix')}
            >
              <Sliders size={11} /> 智能混音
            </button>
          </div>

          {inspector === 'clip' && selectedSpan && (
            <div className="stack" style={{ gap: 8 }}>
              <div className="row between">
                <span className="vs-slot-pill">{selectedSpan.shot.slot}</span>
                <span className="vs-shot-timing">
                  时长 {Number((selectedSpan.lengthFrames / fps).toFixed(2))}s（{selectedSpan.lengthFrames} 帧）
                </span>
              </div>
              <div className="vs-field-row">
                <div className="vs-field">
                  <label>入帧 (inFrame)</label>
                  <input
                    className="ui-input"
                    type="number"
                    min={0}
                    max={Math.max(0, selectedSpan.clip.outFrame - 6)}
                    value={selectedSpan.clip.inFrame}
                    onChange={(e) =>
                      mutateDraft((prev) =>
                        trimClipInDraft(prev, selectedSpan.shot, Number(e.target.value), selectedSpan.clip.outFrame),
                      )
                    }
                  />
                </div>
                <div className="vs-field">
                  <label>出帧 (outFrame)</label>
                  <input
                    className="ui-input"
                    type="number"
                    min={selectedSpan.clip.inFrame + 6}
                    max={selectedSpan.clip.sourceVideo ? 7200 : selectedSpan.shot.frames}
                    value={selectedSpan.clip.outFrame}
                    onChange={(e) =>
                      mutateDraft((prev) =>
                        trimClipInDraft(prev, selectedSpan.shot, selectedSpan.clip.inFrame, Number(e.target.value)),
                      )
                    }
                  />
                </div>
              </div>
              <div className="row wrap" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  onClick={() =>
                    mutateDraft((prev) =>
                      trimClipInDraft(
                        prev,
                        selectedSpan.shot,
                        selectedSpan.clip.inFrame + Math.round(fps * 0.5),
                        selectedSpan.clip.outFrame,
                      ),
                    )
                  }
                >
                  裁头 0.5s
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  onClick={() =>
                    mutateDraft((prev) =>
                      trimClipInDraft(
                        prev,
                        selectedSpan.shot,
                        selectedSpan.clip.inFrame,
                        selectedSpan.clip.outFrame - Math.round(fps * 0.5),
                      ),
                    )
                  }
                >
                  裁尾 0.5s
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  onClick={() =>
                    mutateDraft((prev) => trimClipInDraft(prev, selectedSpan.shot, 0, selectedSpan.shot.frames))
                  }
                >
                  还原完整时长
                </button>
              </div>
            </div>
          )}

          {inspector === 'pip' && selectedSpan && (
            <div className="stack" style={{ gap: 8 }}>
              <div className="secondary" style={{ fontSize: 11.5 }}>
                在当前镜头 {selectedSpan.shot.slot} 上叠加其他镜头的已选素材（画中画渲染支持 FFmpeg 合成）。
              </div>
              <div className="row wrap" style={{ gap: 6 }}>
                <div style={{ flex: '1 1 120px' }}>
                  <AppSelect
                    size="sm"
                    aria-label="选择画中画来源镜头"
                    value={pipSourceSlot}
                    onChange={setPipSourceSlot}
                    options={project.plan.shots.map((s) => ({
                      value: s.slot,
                      label: `取自 ${s.slot} 素材`,
                    }))}
                  />
                </div>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  onClick={() =>
                    mutateDraft((prev) =>
                      addPipLayerToDraft(prev, selectedSpan.shot.slot, pipSourceSlot, selectedSpan.lengthFrames),
                    )
                  }
                >
                  <Plus size={12} /> 添加画中画
                </button>
              </div>

              {draft.layers.length === 0 ? (
                <div className="secondary" style={{ fontSize: 12 }}>当前暂无画中画图层。</div>
              ) : (
                <div className="stack" style={{ gap: 6 }}>
                  {draft.layers.map((layer, idx) => {
                    const key0 = layer.keys[0] ?? { frame: layer.startFrame, x: 64, y: 8, size: 30 };
                    return (
                      <div key={`${layer.slot}-${layer.track}-${idx}`} className="vs-card vs-card-muted" style={{ padding: 8, gap: 6 }}>
                        <div className="row between">
                          <span style={{ fontSize: 12, fontWeight: 600 }}>
                            {layer.slot} ← {layer.sourceSlot}（轨 {layer.track}）
                          </span>
                          <button
                            type="button"
                            className="wc-icon-toggle"
                            aria-label="移除画中画"
                            onClick={() =>
                              mutateDraft((prev) => ({
                                ...prev,
                                layers: prev.layers.filter((_, i) => i !== idx),
                              }))
                            }
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                        <div className="vs-field-row">
                          <div className="vs-field">
                            <label>X (%)</label>
                            <input
                              className="ui-input"
                              type="number"
                              min={0}
                              max={Math.max(0, 100 - key0.size)}
                              value={key0.x}
                              onChange={(e) => {
                                const x = Math.max(0, Math.min(100 - key0.size, Number(e.target.value)));
                                mutateDraft((prev) => ({
                                  ...prev,
                                  layers: prev.layers.map((l, i) =>
                                    i === idx ? { ...l, keys: [{ ...key0, x }] } : l,
                                  ),
                                }));
                              }}
                            />
                          </div>
                          <div className="vs-field">
                            <label>Y (%)</label>
                            <input
                              className="ui-input"
                              type="number"
                              min={0}
                              max={Math.max(0, 100 - key0.size)}
                              value={key0.y}
                              onChange={(e) => {
                                const y = Math.max(0, Math.min(100 - key0.size, Number(e.target.value)));
                                mutateDraft((prev) => ({
                                  ...prev,
                                  layers: prev.layers.map((l, i) =>
                                    i === idx ? { ...l, keys: [{ ...key0, y }] } : l,
                                  ),
                                }));
                              }}
                            />
                          </div>
                          <div className="vs-field">
                            <label>大小 (%)</label>
                            <input
                              className="ui-input"
                              type="number"
                              min={10}
                              max={80}
                              value={key0.size}
                              onChange={(e) => {
                                const size = Math.max(10, Math.min(80, Number(e.target.value)));
                                const x = Math.min(key0.x, 100 - size);
                                const y = Math.min(key0.y, 100 - size);
                                mutateDraft((prev) => ({
                                  ...prev,
                                  layers: prev.layers.map((l, i) =>
                                    i === idx ? { ...l, keys: [{ ...key0, x, y, size }] } : l,
                                  ),
                                }));
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {inspector === 'transition' && (
            <div className="stack" style={{ gap: 8 }}>
              <div className="secondary" style={{ fontSize: 12 }}>
                为全部相邻镜头统一添加柔和淡黑/淡白转场（原生 FFmpeg 渲染支持）。
              </div>
              <div className="vs-field-row">
                <div className="vs-field">
                  <label>转场样式</label>
                  <AppSelect
                    size="sm"
                    aria-label="转场样式"
                    value={draft.transition ? draft.transition.color : 'none'}
                    onChange={(val) => {
                      if (val === 'none') {
                        mutateDraft((prev) => ({ ...prev, transition: null }));
                      } else {
                        mutateDraft((prev) => ({
                          ...prev,
                          transition: {
                            color: val === 'white' ? 'white' : 'black',
                            frames: prev.transition?.frames ?? 12,
                          },
                        }));
                      }
                    }}
                    options={[
                      { value: 'none', label: '无转场（硬切）' },
                      { value: 'black', label: '电影淡黑过渡' },
                      { value: 'white', label: '柔和淡白闪切' },
                    ]}
                  />
                </div>
                {draft.transition && (
                  <div className="vs-field">
                    <label>时长（帧 · 24fps）</label>
                    <input
                      className="ui-input"
                      type="number"
                      min={2}
                      max={36}
                      step={2}
                      value={draft.transition.frames}
                      onChange={(e) => {
                        const frames = Math.max(2, Math.min(36, Math.round(Number(e.target.value))));
                        mutateDraft((prev) => ({
                          ...prev,
                          transition: prev.transition ? { ...prev.transition, frames } : { color: 'black', frames },
                        }));
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {inspector === 'mix' && (
            <div className="stack" style={{ gap: 8 }}>
              <div className="secondary" style={{ fontSize: 12 }}>
                一键应用专业混音与自动压低（Auto-Ducking）预设，应用精剪时统一生效。
              </div>
              <div className="stack" style={{ gap: 6 }}>
                {(Object.entries(SMART_MIX_PRESETS) as Array<[keyof typeof SMART_MIX_PRESETS, (typeof SMART_MIX_PRESETS)[keyof typeof SMART_MIX_PRESETS]]>).map(
                  ([key, preset]) => (
                    <button
                      key={key}
                      type="button"
                      className="vs-preset-btn"
                      onClick={() => mutateDraft((prev) => ({ ...prev, mix: { ...preset.mix } }))}
                    >
                      <strong>{preset.label}</strong>
                      <span className="secondary">{preset.description}</span>
                    </button>
                  ),
                )}
              </div>
              {draft.mix && (
                <div className="secondary" style={{ fontSize: 11.5 }}>
                  当前草稿混音：原声 {draft.mix.originalPercent}% · 对白 {draft.mix.dialoguePercent}% · 配乐 {draft.mix.musicPercent}% · 压低 {draft.mix.duckPercent ?? 0}%
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 5-Track Interactive Timeline Board */}
      <div className="vs-card" style={{ gap: 8 }}>
        <div className="row between wrap" style={{ gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>
            五轨精剪时间线（点击片段选中 · 拖拽画面块调序 · 点击轨道定位播放头）
          </span>
          <div className="row" style={{ gap: 4 }}>
            <button
              type="button"
              className="wc-icon-toggle"
              aria-label="缩小时间线"
              onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
            >
              <ZoomOut size={13} />
            </button>
            <span className="vs-shot-timing">{zoom}x</span>
            <button
              type="button"
              className="wc-icon-toggle"
              aria-label="放大时间线"
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))))}
            >
              <ZoomIn size={13} />
            </button>
          </div>
        </div>

        <div className="vs-precision-tracks-scroll">
          <div className="vs-precision-tracks" style={{ width: `${Math.round(zoom * 100)}%` }}>
            {/* Playhead line */}
            <div
              className="vs-playhead-line"
              style={{ left: `calc(64px + (100% - 64px) * ${playhead / Math.max(1, totalFrames)})` }}
            />

            {/* Track 1: Main Picture (Draggable reorder) */}
            <div className="vs-track-row">
              <span className="vs-track-label">画面</span>
              <div
                className="vs-track-lane vs-track-lane-lg"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  setPlaying(false);
                  setPlayhead(Math.round(ratio * totalFrames));
                }}
              >
                {spans.map((sp) => {
                  const isSelected = sp.shot.id === selectedSpan?.shot.id;
                  return (
                    <div
                      key={sp.shot.id}
                      draggable
                      onDragStart={() => setDragFromIdx(sp.index)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragFromIdx !== null && dragFromIdx !== sp.index) {
                          mutateDraft((prev) => reorderClipInDraft(prev, dragFromIdx, sp.index));
                        }
                        setDragFromIdx(null);
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedShotId(sp.shot.id);
                        setPlayhead(sp.startFrame);
                      }}
                      className={`vs-track-clip is-draggable ${isSelected ? 'is-selected' : ''}`}
                      style={{
                        left: `${(sp.startFrame / totalFrames) * 100}%`,
                        width: `${(sp.lengthFrames / totalFrames) * 100}%`,
                      }}
                      title={`拖拽调整顺序 · ${sp.shot.slot} (${sp.lengthFrames} 帧)`}
                    >
                      <GripVertical size={10} style={{ flexShrink: 0, opacity: 0.7 }} />
                      <span>{sp.shot.slot}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Track 2: PiP / Overlay Layers */}
            <div className="vs-track-row">
              <span className="vs-track-label">画中画</span>
              <div className="vs-track-lane">
                {draft.layers.map((layer, idx) => {
                  const host = spans.find((s) => s.shot.slot === layer.slot);
                  if (!host) return null;
                  const absStart = host.startFrame + layer.startFrame;
                  const absLen = Math.max(2, layer.endFrame - layer.startFrame);
                  return (
                    <div
                      key={`${layer.slot}-${layer.track}-${idx}`}
                      className="vs-track-clip is-pip"
                      style={{
                        left: `${(absStart / totalFrames) * 100}%`,
                        width: `${(absLen / totalFrames) * 100}%`,
                      }}
                      onClick={() => {
                        setSelectedShotId(host.shot.id);
                        setInspector('pip');
                      }}
                      title={`画中画 ${layer.sourceSlot} 叠加在 ${layer.slot}`}
                    >
                      PiP: {layer.sourceSlot}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Track 3: Dialogue */}
            <div className="vs-track-row">
              <span className="vs-track-label">对白</span>
              <div className="vs-track-lane">
                {adoptedDialogues.map((d) => {
                  const sp = spans.find((s) => s.shot.slot === d.dialogue?.slot);
                  if (!sp || !d.dialogue) return null;
                  const startF = sp.startFrame + (d.dialogue.offsetFrames || 0);
                  const lenF = Math.max(6, Math.round(d.dialogue.durationSeconds * fps));
                  return (
                    <div
                      key={d.slot}
                      className="vs-track-clip is-dialogue"
                      style={{
                        left: `${Math.min(96, (startF / totalFrames) * 100)}%`,
                        width: `${Math.max(4, Math.min(100, (lenF / totalFrames) * 100))}%`,
                      }}
                      title={`${d.dialogue.speaker || '对白'}：${d.dialogue.text}`}
                    >
                      {d.dialogue.speaker || d.dialogue.slot}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Track 4: Subtitles */}
            <div className="vs-track-row">
              <span className="vs-track-label">字幕</span>
              <div className="vs-track-lane">
                {project.audioSettings?.subtitles?.enabled &&
                  adoptedDialogues.map((d) => {
                    const sp = spans.find((s) => s.shot.slot === d.dialogue?.slot);
                    if (!sp || !d.dialogue) return null;
                    const startF = sp.startFrame + (d.dialogue.offsetFrames || 0);
                    const lenF = Math.max(6, Math.round(d.dialogue.durationSeconds * fps));
                    const caption = project.audioSettings?.subtitles?.corrections?.[d.slot] ?? d.dialogue.text;
                    return (
                      <div
                        key={`sub-${d.slot}`}
                        className="vs-track-clip is-subtitle"
                        style={{
                          left: `${Math.min(96, (startF / totalFrames) * 100)}%`,
                          width: `${Math.max(4, Math.min(100, (lenF / totalFrames) * 100))}%`,
                        }}
                        title={caption}
                      >
                        {caption}
                      </div>
                    );
                  })}
              </div>
            </div>

            {/* Track 5: Music */}
            <div className="vs-track-row">
              <span className="vs-track-label">配乐</span>
              <div className="vs-track-lane">
                {musicFile && (
                  <div className="vs-track-clip is-music" style={{ left: '0%', width: '100%' }}>
                    {musicFile.name}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
