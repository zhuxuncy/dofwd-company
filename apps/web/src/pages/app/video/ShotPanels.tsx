import {
  ArrowDown,
  ArrowUp,
  Check,
  Film,
  FolderOpen,
  ImagePlus,
  LayoutGrid,
  List,
  MoreHorizontal,
  Quote,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppSelect } from '../../../components/AppSelect';
import { useToast } from '../../../components/ToastProvider';
import {
  addWorkspaceCandidate,
  editVideoWorkbench,
  generateShotCandidateApi,
  reviseVideoProjectScript,
  undoShotAdoption,
  videoMediaFileUrl,
} from './api';
import type { VideoProjectDetail, VideoShot, WorkspaceMediaItem } from './types';
import { WorkspaceMediaPickerModal } from './WorkspaceMediaPickerModal';

export function StoryboardPanel({
  enterpriseId,
  project,
  focusSlot,
  onFocusSlotChange,
  onOpenDirectorTab,
  onProjectChange,
  onQuoteShot,
}: {
  enterpriseId: string;
  project: VideoProjectDetail;
  focusSlot?: string | null;
  onFocusSlotChange?: (slot: string) => void;
  onOpenDirectorTab?: () => void;
  onProjectChange: (next: VideoProjectDetail) => void;
  onQuoteShot?: (slot: string, text: string) => void;
}) {
  const { notify } = useToast();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'focus' | 'list'>('focus');
  const [openMenuShotId, setOpenMenuShotId] = useState<string | null>(null);
  const [pickerShot, setPickerShot] = useState<{
    shot: VideoShot;
    mode: 'select' | 'candidate' | 'firstFrame';
  } | null>(null);
  const [genShot, setGenShot] = useState<{
    shot: VideoShot;
    kind: 'image' | 'video';
    prompt: string;
    firstFrameFileId?: string;
    firstFrameName?: string;
    durationSeconds: number;
  } | null>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  const fps = project.plan.fps || 24;

  const clipByShotId = useMemo(
    () => new Map((project.timeline?.clips ?? []).map((c) => [c.shotId, c])),
    [project.timeline],
  );

  const orderedShots = useMemo(() => {
    const shotById = new Map(project.plan.shots.map((s) => [s.id, s]));
    const list: VideoShot[] = [];
    for (const clip of project.timeline?.clips ?? []) {
      const matched = shotById.get(clip.shotId);
      if (matched) list.push(matched);
    }
    for (const s of project.plan.shots) {
      if (!list.some((o) => o.id === s.id)) list.push(s);
    }
    return list;
  }, [project.plan.shots, project.timeline]);

  const activeSlot = useMemo(() => {
    if (focusSlot && orderedShots.some((s) => s.slot === focusSlot)) return focusSlot;
    return orderedShots[0]?.slot ?? null;
  }, [focusSlot, orderedShots]);

  const visualFilesBySlot = useMemo(() => {
    const map = new Map<string, VideoProjectDetail['files'][number]>();
    for (const f of project.files) {
      if (!f.dialogue) map.set(f.slot, f);
    }
    return map;
  }, [project.files]);

  const visualCount = orderedShots.filter((s) => visualFilesBySlot.has(s.slot)).length;
  const allShotsEmpty = orderedShots.length > 0 && visualCount === 0;

  // Close shot secondary menu on outside click or Escape
  useEffect(() => {
    if (!openMenuShotId) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setOpenMenuShotId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuShotId(null);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenuShotId]);

  function selectSlot(slot: string) {
    onFocusSlotChange?.(slot);
  }

  function handleStripKeyDown(e: React.KeyboardEvent, idx: number) {
    if (orderedShots.length <= 1) return;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = Math.min(orderedShots.length - 1, idx + 1);
    else if (e.key === 'ArrowLeft') nextIdx = Math.max(0, idx - 1);
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = orderedShots.length - 1;
    if (nextIdx !== null && nextIdx !== idx) {
      e.preventDefault();
      selectSlot(orderedShots[nextIdx]!.slot);
    }
  }

  async function runDirectSelect(shot: VideoShot, item: WorkspaceMediaItem) {
    setBusyKey(shot.id);
    try {
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        patch: { select: [{ slot: shot.slot, workspaceItemId: item.workspaceItemId, fileId: item.fileId }] },
      });
      onProjectChange(res.project);
      notify(`已为 ${shot.slot} 选定素材：${item.filename}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '选材失败', 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function runAddCandidate(shot: VideoShot, item: WorkspaceMediaItem) {
    setBusyKey(shot.id);
    try {
      const next = await addWorkspaceCandidate(enterpriseId, project.id, {
        shotId: shot.id,
        workspaceItemId: item.workspaceItemId,
        fileId: item.fileId,
        expectedRevision: project.revision,
      });
      onProjectChange(next);
      notify(`已添加 ${shot.slot} 候选素材`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '添加候选失败', 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function runAdopt(shot: VideoShot, candidateId: string) {
    setBusyKey(shot.id);
    try {
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        patch: { adopt: [{ slot: shot.slot, candidateId }] },
      });
      onProjectChange(res.project);
      notify(`已采用 ${shot.slot} 候选画面`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '采用候选失败', 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function runUndoAdopt(shot: VideoShot) {
    setOpenMenuShotId(null);
    setBusyKey(shot.id);
    try {
      const next = await undoShotAdoption(enterpriseId, project.id, shot.id, project.revision);
      onProjectChange(next);
      notify(`已撤销 ${shot.slot} 上次采用`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '撤销失败', 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function runClearShot(shot: VideoShot) {
    setOpenMenuShotId(null);
    setBusyKey(shot.id);
    try {
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        patch: { select: [{ slot: shot.slot, workspaceItemId: null }] },
      });
      onProjectChange(res.project);
      notify(`已移除 ${shot.slot} 当前画面`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '移除失败', 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function runMoveShot(idx: number, delta: -1 | 1) {
    const target = idx + delta;
    if (target < 0 || target >= orderedShots.length) return;
    setOpenMenuShotId(null);
    const nextOrder = orderedShots.map((s) => s.slot);
    const [moved] = nextOrder.splice(idx, 1);
    if (!moved) return;
    nextOrder.splice(target, 0, moved);
    setBusyKey(orderedShots[idx]!.id);
    try {
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        patch: { order: nextOrder },
      });
      onProjectChange(res.project);
      notify(`已调整 ${moved} 镜头顺序`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '调整顺序失败', 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function runConfirmGenerate() {
    if (!genShot) return;
    setBusyKey(genShot.shot.id);
    try {
      const res = await generateShotCandidateApi(enterpriseId, project.id, {
        shotId: genShot.shot.id,
        kind: genShot.kind,
        prompt: genShot.prompt.trim() || genShot.shot.text,
        firstFrameFileId: genShot.firstFrameFileId,
        durationSeconds: genShot.durationSeconds,
      });
      onProjectChange(res.project);
      notify(
        `已生成 ${genShot.shot.slot} 候选${genShot.kind === 'video' ? '视频' : '图片'}，请在下方对比采用`,
        'success',
      );
      setGenShot(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'AI 生成失败', 'error');
    } finally {
      setBusyKey(null);
    }
  }

  const shotsToRender =
    viewMode === 'focus'
      ? orderedShots.filter((s) => s.slot === activeSlot)
      : orderedShots;

  return (
    <div className="stack" style={{ gap: 10 }}>
      {/* Compact keyboard-navigable shot strip + Focus/List toggle */}
      <div className="vs-strip-bar">
        <div className="vs-shot-strip" role="tablist" aria-label="镜头列表（支持左右方向键切换）">
          {orderedShots.map((shot, idx) => {
            const hasMedia = visualFilesBySlot.has(shot.slot);
            const isSelected = shot.slot === activeSlot;
            const clip = clipByShotId.get(shot.id);
            const sec = Number(((clip ? Math.max(1, clip.outFrame - clip.inFrame) : shot.frames) / fps).toFixed(1));
            return (
              <button
                key={shot.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                className={`vs-strip-chip ${isSelected ? 'is-active' : ''} ${hasMedia ? 'has-media' : ''}`}
                onClick={() => {
                  selectSlot(shot.slot);
                  setViewMode('focus');
                }}
                onKeyDown={(e) => handleStripKeyDown(e, idx)}
                title={`${shot.slot} · ${sec}s · ${shot.text}`}
              >
                <span className={`vs-strip-dot ${hasMedia ? 'is-filled' : ''}`} />
                <span className="vs-strip-slot">{shot.slot}</span>
                <span className="vs-strip-sec">{sec}s</span>
              </button>
            );
          })}
        </div>

        <div className="row" style={{ gap: 4, flexShrink: 0 }}>
          <span className="vs-meta-inline">
            已配 {visualCount}/{orderedShots.length}
          </span>
          <button
            type="button"
            className="wc-icon-toggle"
            title={viewMode === 'focus' ? '切换为全部展开视图' : '切换为单镜聚焦视图'}
            aria-label={viewMode === 'focus' ? '全部展开' : '单镜聚焦'}
            onClick={() => setViewMode((v) => (v === 'focus' ? 'list' : 'focus'))}
          >
            {viewMode === 'focus' ? <List size={14} /> : <LayoutGrid size={14} />}
          </button>
        </div>
      </div>

      {/* Single unified empty-board banner when no shot has visual media yet */}
      {allShotsEmpty && (
        <div className="vs-empty-board-banner">
          <div className="stack" style={{ gap: 2 }}>
            <strong style={{ fontSize: 12.5 }}>当前 {orderedShots.length} 个镜头尚未配画面（直接合成将生成动态文字卡）</strong>
            <span className="secondary" style={{ fontSize: 12 }}>
              推荐先去「导演补镜」免费一键匹配企业素材库，或对缺失镜头批量 AI 补齐；也可以在下方逐镜挑选素材。
            </span>
          </div>
          {onOpenDirectorTab && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-primary"
              onClick={onOpenDirectorTab}
            >
              <Wand2 size={12} /> 去一键配画面
            </button>
          )}
        </div>
      )}

      {/* Shot Card(s) */}
      {shotsToRender.map((shot) => {
        const shotIndex = orderedShots.findIndex((s) => s.id === shot.id);
        const selectedFile = visualFilesBySlot.get(shot.slot);
        const candidates = project.candidates.filter((c) => c.shotId === shot.id);
        const isBusy = busyKey === shot.id;
        const clip = clipByShotId.get(shot.id);
        const activeFrames = clip ? Math.max(1, clip.outFrame - clip.inFrame) : shot.frames;
        const durationSec = Number((activeFrames / fps).toFixed(2));
        const isTrimmed = activeFrames !== shot.frames;
        const rawSec = Number((shot.frames / fps).toFixed(2));
        const mediaUrl = selectedFile ? videoMediaFileUrl(enterpriseId, selectedFile.fileId) : '';
        const isVideo = selectedFile?.mimeType.startsWith('video/');
        const menuOpen = openMenuShotId === shot.id;

        return (
          <div key={shot.id} className={`vs-card ${viewMode === 'focus' ? 'vs-shot-focus-card' : ''}`}>
            <div className="row between wrap" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 8 }}>
                <span className="vs-slot-pill">{shot.slot}</span>
                <span className="vs-shot-timing">
                  {durationSec}s · {activeFrames} 帧
                  {isTrimmed ? `（原 ${rawSec}s）` : ''}
                </span>
                {selectedFile && (
                  <span className="secondary" style={{ fontSize: 11.5 }} title={selectedFile.name}>
                    {selectedFile.name}
                  </span>
                )}
              </div>

              <div className="row" style={{ gap: 4 }}>
                {onQuoteShot && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={() => onQuoteShot(shot.slot, shot.text)}
                  >
                    <Quote size={12} /> 引用
                  </button>
                )}

                <div className="vs-more-wrap" ref={menuOpen ? menuContainerRef : undefined}>
                  <button
                    type="button"
                    className={`wc-icon-toggle ${menuOpen ? 'is-active' : ''}`}
                    aria-label="镜头更多工具"
                    aria-expanded={menuOpen}
                    onClick={() => setOpenMenuShotId(menuOpen ? null : shot.id)}
                  >
                    <MoreHorizontal size={14} />
                  </button>
                  {menuOpen && (
                    <div className="vs-more-menu" role="menu">
                      <button
                        type="button"
                        className="vs-more-item"
                        role="menuitem"
                        disabled={isBusy}
                        onClick={() => {
                          setOpenMenuShotId(null);
                          setPickerShot({ shot, mode: 'candidate' });
                        }}
                      >
                        <ImagePlus size={13} />
                        <span>添加对比候选</span>
                      </button>
                      {shotIndex > 0 && (
                        <button
                          type="button"
                          className="vs-more-item"
                          role="menuitem"
                          disabled={isBusy}
                          onClick={() => void runMoveShot(shotIndex, -1)}
                        >
                          <ArrowUp size={13} />
                          <span>前移一镜</span>
                        </button>
                      )}
                      {shotIndex < orderedShots.length - 1 && (
                        <button
                          type="button"
                          className="vs-more-item"
                          role="menuitem"
                          disabled={isBusy}
                          onClick={() => void runMoveShot(shotIndex, 1)}
                        >
                          <ArrowDown size={13} />
                          <span>后移一镜</span>
                        </button>
                      )}
                      {project.undoableAdoptions[shot.id] && (
                        <button
                          type="button"
                          className="vs-more-item"
                          role="menuitem"
                          disabled={isBusy}
                          onClick={() => void runUndoAdopt(shot)}
                        >
                          <Undo2 size={13} />
                          <span>撤销上次采用</span>
                        </button>
                      )}
                      {selectedFile && (
                        <button
                          type="button"
                          className="vs-more-item"
                          role="menuitem"
                          disabled={isBusy}
                          onClick={() => void runClearShot(shot)}
                        >
                          <Trash2 size={13} />
                          <span>移除当前画面</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {viewMode === 'focus' ? (
              <div className="vs-focus-stage">
                <div className={`vs-focus-media ${project.format === 'landscape' ? 'is-landscape' : 'is-portrait'}`}>
                  {selectedFile ? (
                    isVideo ? (
                      <video src={mediaUrl} controls playsInline preload="metadata" />
                    ) : (
                      <img src={mediaUrl} alt={selectedFile.name} />
                    )
                  ) : (
                    <div className="vs-focus-placeholder">
                      <Film size={22} />
                      <span>动态文字卡预览</span>
                      <span className="secondary" style={{ fontSize: 11.5 }}>{shot.text}</span>
                    </div>
                  )}
                </div>
                <div className="stack" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                  <div className="vs-shot-script-box">{shot.text}</div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-primary"
                      disabled={isBusy}
                      onClick={() => setPickerShot({ shot, mode: 'select' })}
                    >
                      <FolderOpen size={12} /> {selectedFile ? '更换素材' : '选工作空间素材'}
                    </button>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm"
                      disabled={isBusy}
                      onClick={() =>
                        setGenShot({
                          shot,
                          kind: 'image',
                          prompt: shot.text,
                          durationSeconds: Math.min(6, Math.max(5, Math.round(durationSec))),
                        })
                      }
                    >
                      <Sparkles size={12} /> AI 生图 / 图生视频
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="vs-shot-grid">
                <div className="vs-shot-poster">
                  {selectedFile ? (
                    isVideo ? (
                      <video src={mediaUrl} muted playsInline preload="metadata" />
                    ) : (
                      <img src={mediaUrl} alt={selectedFile.name} />
                    )
                  ) : (
                    <span>文字卡</span>
                  )}
                </div>
                <div className="stack" style={{ gap: 8, minWidth: 0 }}>
                  <div style={{ fontSize: 13, lineHeight: 1.5, wordBreak: 'break-word' }}>{shot.text}</div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm"
                      disabled={isBusy}
                      onClick={() => setPickerShot({ shot, mode: 'select' })}
                    >
                      <FolderOpen size={12} /> 选素材
                    </button>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm"
                      disabled={isBusy}
                      onClick={() =>
                        setGenShot({
                          shot,
                          kind: 'image',
                          prompt: shot.text,
                          durationSeconds: Math.min(6, Math.max(5, Math.round(durationSec))),
                        })
                      }
                    >
                      <Sparkles size={12} /> AI 生成
                    </button>
                  </div>
                </div>
              </div>
            )}

            {genShot?.shot.id === shot.id && (
              <div className="vs-card vs-card-muted" style={{ gap: 8 }}>
                <div className="row between wrap" style={{ gap: 6 }}>
                  <strong style={{ fontSize: 12.5 }}>确认生成 {shot.slot} 候选素材（云端模型需人工确认）</strong>
                  <div style={{ width: 160 }}>
                    <AppSelect
                      size="sm"
                      aria-label="选择生成类型"
                      value={genShot.kind}
                      onChange={(val) =>
                        setGenShot({ ...genShot, kind: val === 'video' ? 'video' : 'image' })
                      }
                      options={[
                        { value: 'image', label: 'AI 分镜图片' },
                        { value: 'video', label: 'AI 视频 / 首帧图生视频' },
                      ]}
                    />
                  </div>
                </div>
                <textarea
                  className="ui-textarea"
                  rows={2}
                  value={genShot.prompt}
                  onChange={(e) => setGenShot({ ...genShot, prompt: e.target.value })}
                  placeholder="输入画面描述提示词…"
                />
                {genShot.kind === 'video' && (
                  <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm"
                      onClick={() => setPickerShot({ shot, mode: 'firstFrame' })}
                    >
                      <Film size={12} /> {genShot.firstFrameName ? `首帧：${genShot.firstFrameName}` : '可选：选首帧参考图 (i2v)'}
                    </button>
                    {genShot.firstFrameFileId && (
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-ghost"
                        onClick={() =>
                          setGenShot({ ...genShot, firstFrameFileId: undefined, firstFrameName: undefined })
                        }
                      >
                        清除首帧
                      </button>
                    )}
                    <span className="secondary" style={{ fontSize: 12 }}>时长</span>
                    <div style={{ width: 90 }}>
                      <AppSelect
                        size="sm"
                        aria-label="视频时长"
                        value={String(genShot.durationSeconds)}
                        onChange={(v) => setGenShot({ ...genShot, durationSeconds: Number(v) })}
                        options={[
                          { value: '5', label: '5 秒' },
                          { value: '6', label: '6 秒' },
                        ]}
                      />
                    </div>
                  </div>
                )}
                <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={() => setGenShot(null)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={isBusy}
                    onClick={() => void runConfirmGenerate()}
                  >
                    <Sparkles size={12} /> {isBusy ? '生成中…' : '确认生成候选'}
                  </button>
                </div>
              </div>
            )}

            {candidates.length > 0 && (
              <div className="stack" style={{ gap: 6 }}>
                <div className="secondary" style={{ fontSize: 11.5 }}>
                  候选画面对比（{candidates.length} 个，点击「采用」才替换当前画面）
                </div>
                <div className="vs-cand-grid">
                  {candidates.map((cand, idx) => {
                    const f = cand.file;
                    if (!f) return null;
                    const cUrl = videoMediaFileUrl(enterpriseId, f.fileId);
                    const isCurrent = selectedFile?.fileId === f.fileId;
                    return (
                      <div key={cand.id} className="vs-cand-item">
                        {f.mimeType.startsWith('video/') ? (
                          <video src={cUrl} muted playsInline preload="metadata" className="vs-cand-thumb" />
                        ) : (
                          <img src={cUrl} alt={f.name} className="vs-cand-thumb" />
                        )}
                        <div
                          style={{
                            fontSize: 11,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={f.name}
                        >
                          #{idx + 1} · {cand.kind === 'video' ? '视频' : cand.kind === 'image' ? '生图' : '素材'}
                        </div>
                        <button
                          type="button"
                          className={`ui-btn ui-btn-sm ${isCurrent ? 'ui-btn-ghost' : ''}`}
                          disabled={isBusy || isCurrent}
                          onClick={() => void runAdopt(shot, cand.id)}
                        >
                          {isCurrent ? (
                            <>
                              <Check size={11} /> 已采用
                            </>
                          ) : (
                            '采用候选'
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })}

      <WorkspaceMediaPickerModal
        open={Boolean(pickerShot)}
        enterpriseId={enterpriseId}
        kind={pickerShot?.mode === 'firstFrame' ? 'image' : undefined}
        title={
          pickerShot?.mode === 'firstFrame'
            ? '选择首帧参考图（图生视频）'
            : pickerShot?.mode === 'candidate'
              ? `为 ${pickerShot.shot.slot} 添加候选画面`
              : `为 ${pickerShot?.shot.slot ?? ''} 选择画面素材`
        }
        onClose={() => setPickerShot(null)}
        onSelect={(item) => {
          if (!pickerShot) return;
          if (pickerShot.mode === 'firstFrame' && genShot) {
            setGenShot({ ...genShot, firstFrameFileId: item.fileId, firstFrameName: item.filename });
          } else if (pickerShot.mode === 'candidate') {
            void runAddCandidate(pickerShot.shot, item);
          } else {
            void runDirectSelect(pickerShot.shot, item);
          }
        }}
      />
    </div>
  );
}

export function ScriptRevisionPanel({
  enterpriseId,
  project,
  onProjectChange,
  onOpenProject,
}: {
  enterpriseId: string;
  project: VideoProjectDetail;
  onProjectChange: (next: VideoProjectDetail) => void;
  onOpenProject?: (projectId: string) => void;
}) {
  const { notify } = useToast();
  const fps = project.plan.fps || 24;
  const [draftRows, setDraftRows] = useState(
    project.plan.shots.map((s) => ({
      slot: s.slot,
      text: s.text,
      seconds: Math.min(6, Math.max(5, Math.round(s.frames / fps))),
    })),
  );
  const [saving, setSaving] = useState(false);

  async function saveNewVersion() {
    setSaving(true);
    try {
      const next = await reviseVideoProjectScript(enterpriseId, project.id, {
        expectedRevision: project.revision,
        storyboard: draftRows.map((r) => ({ text: r.text, seconds: r.seconds })),
      });
      onProjectChange(next);
      notify('已保存为新分镜版本（未变更镜头已自动沿用素材）', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '改稿保存失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="vs-card vs-card-muted">
        <div className="row between wrap" style={{ gap: 8 }}>
          <strong style={{ fontSize: 13 }}>分镜剧本编辑器</strong>
          <div className="row" style={{ gap: 6 }}>
            {project.previousProjectId && onOpenProject && (
              <button
                type="button"
                className="ui-btn ui-btn-sm"
                onClick={() => onOpenProject(project.previousProjectId!)}
              >
                <RotateCcw size={12} /> 返回上一版
              </button>
            )}
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              onClick={() =>
                setDraftRows([
                  ...draftRows,
                  { slot: `S${String(draftRows.length + 1).padStart(2, '0')}`, text: '新增镜头描述', seconds: 5 },
                ])
              }
            >
              + 增加一镜
            </button>
          </div>
        </div>
        <span className="secondary" style={{ fontSize: 12 }}>
          保存后会创建新版草稿并保留原版；未修改文字和时长的镜头会自动沿用原有素材。
        </span>
      </div>

      {draftRows.map((row, idx) => (
        <div key={idx} className="vs-card" style={{ gap: 8 }}>
          <div className="row between wrap" style={{ gap: 6 }}>
            <span className="ui-badge badge-muted">镜头 {idx + 1}（{row.slot}）</span>
            <div className="row" style={{ gap: 6 }}>
              <div style={{ width: 92 }}>
                <AppSelect
                  size="sm"
                  aria-label="镜头时长"
                  value={String(row.seconds)}
                  onChange={(val) => {
                    const next = [...draftRows];
                    next[idx] = { ...row, seconds: Number(val) };
                    setDraftRows(next);
                  }}
                  options={[
                    { value: '5', label: '5 秒' },
                    { value: '6', label: '6 秒' },
                  ]}
                />
              </div>
              {draftRows.length > 1 && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  onClick={() => setDraftRows(draftRows.filter((_, i) => i !== idx))}
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          </div>
          <textarea
            className="ui-textarea"
            rows={2}
            value={row.text}
            onChange={(e) => {
              const next = [...draftRows];
              next[idx] = { ...row, text: e.target.value };
              setDraftRows(next);
            }}
          />
        </div>
      ))}

      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          disabled={saving}
          onClick={() => void saveNewVersion()}
        >
          {saving ? '保存中…' : '保存为新分镜版本'}
        </button>
      </div>
    </div>
  );
}
