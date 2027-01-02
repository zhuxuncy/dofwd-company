import {
  ArrowLeft,
  ArrowRight,
  Check,
  Layers,
  Music,
  Scissors,
  Sliders,
  Sparkles,
  Volume2,
  Wand2,
} from 'lucide-react';
import { useState } from 'react';
import { AppSelect } from '../../../components/AppSelect';
import { useToast } from '../../../components/ToastProvider';
import {
  editVideoWorkbench,
  fetchDialogueWaveform,
  previewWorkbenchEdit,
  queryBoxSelectionApi,
  videoMediaFileUrl,
} from './api';
import { PrecisionEditor } from './PrecisionEditor';
import type { VideoProjectDetail, WorkbenchPreviewResult, WorkspaceMediaItem } from './types';
import { WorkspaceMediaPickerModal } from './WorkspaceMediaPickerModal';

export function TimelineAndAudioPanel({
  enterpriseId,
  project,
  onProjectChange,
}: {
  enterpriseId: string;
  project: VideoProjectDetail;
  onProjectChange: (next: VideoProjectDetail) => void;
}) {
  const { notify } = useToast();
  const [timelineMode, setTimelineMode] = useState<'precision' | 'audio-tools'>('precision');
  const fps = project.timeline?.fps || project.plan.fps || 24;
  const clips = project.timeline?.clips ?? project.plan.shots.map((s) => ({ shotId: s.id, inFrame: 0, outFrame: s.frames }));
  const shotById = new Map(project.plan.shots.map((s) => [s.id, s]));
  const totalFrames = clips.reduce((acc, c) => acc + Math.max(1, c.outFrame - c.inFrame), 0);
  const totalSeconds = Number((totalFrames / fps).toFixed(2));
  const dialogueFiles = project.files.filter((f) => Boolean(f.dialogue));
  const adoptedDialogues = dialogueFiles.filter((f) => f.dialogue?.adopted !== false);
  const originalAudio = project.files.find((f) => f.slot === 'audio');
  const musicAudio = project.files.find((f) => f.slot === 'music');
  const mix = project.audioSettings?.mix ?? null;

  const [busy, setBusy] = useState(false);
  const [musicPickerOpen, setMusicPickerOpen] = useState(false);

  // Waveform editor state
  const [selectedDlgKey, setSelectedDlgKey] = useState<string>(adoptedDialogues[0]?.slot ?? '');
  const [wavePeaks, setWavePeaks] = useState<number[]>([]);
  const [trimStartMs, setTrimStartMs] = useState(0);
  const [trimEndMs, setTrimEndMs] = useState(0);
  const [fadeInMs, setFadeInMs] = useState(0);
  const [fadeOutMs, setFadeOutMs] = useState(0);
  const [sepAtMs, setSepAtMs] = useState(500);
  const [sepTargetSlot, setSepTargetSlot] = useState(project.plan.shots[0]?.slot ?? 'S01');
  const [sepChars, setSepChars] = useState(2);

  // Box selection / cross-shot move / align
  const [boxFrom, setBoxFrom] = useState(0);
  const [boxTo, setBoxTo] = useState(Math.max(24, totalFrames));
  const [boxKeys, setBoxKeys] = useState<string[]>([]);
  const [moveTargetSlot, setMoveTargetSlot] = useState(project.plan.shots[0]?.slot ?? 'S01');
  const [moveOffsetFrames, setMoveOffsetFrames] = useState(0);
  const [fitTailFrames, setFitTailFrames] = useState(6);

  // Mix controls
  const [origPct, setOrigPct] = useState(mix?.originalPercent ?? 100);
  const [dlgPct, setDlgPct] = useState(mix?.dialoguePercent ?? 100);
  const [musicPct, setMusicPct] = useState(mix?.musicPercent ?? 25);
  const [duckPct, setDuckPct] = useState(mix?.duckPercent ?? 30);
  const [musicStartMs, setMusicStartMs] = useState(mix?.musicStartMs ?? 0);
  const [musicEndMs, setMusicEndMs] = useState(mix?.musicEndMs ?? 0);
  const [musicOffsetMs, setMusicOffsetMs] = useState(mix?.musicOffsetMs ?? 0);
  const [musicFadeInMs, setMusicFadeInMs] = useState(mix?.musicFadeInMs ?? 200);
  const [musicFadeOutMs, setMusicFadeOutMs] = useState(mix?.musicFadeOutMs ?? 300);

  // Rhythm plan (sequence)
  const [seqMaxGap, setSeqMaxGap] = useState(4);
  const [seqTailFrames, setSeqTailFrames] = useState(6);
  const [seqPreset, setSeqPreset] = useState<'clean' | 'headline' | 'mint'>('clean');
  const [seqMotion, setSeqMotion] = useState<'fade' | 'line'>('fade');
  const [seqKeyword, setSeqKeyword] = useState('');
  const [seqPreview, setSeqPreview] = useState<WorkbenchPreviewResult | null>(null);

  async function applyPatch(patch: Record<string, unknown>, label?: string) {
    setBusy(true);
    try {
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        patch,
        label,
      });
      onProjectChange(res.project);
      notify(res.summary.join('；') || '时间线已更新', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function reorder(idx: number, delta: -1 | 1) {
    const order = clips.map((c) => shotById.get(c.shotId)?.slot ?? c.shotId);
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= order.length) return;
    [order[idx], order[nextIdx]] = [order[nextIdx]!, order[idx]!];
    await applyPatch({ order });
  }

  async function loadWaveform(key: string) {
    setSelectedDlgKey(key);
    try {
      const res = await fetchDialogueWaveform(enterpriseId, project.id, { key });
      setWavePeaks(res.peaks);
    } catch (err) {
      notify(err instanceof Error ? err.message : '读取波形失败', 'error');
    }
  }

  async function selectMusic(item: WorkspaceMediaItem) {
    await applyPatch({
      mix: { originalPercent: origPct, dialoguePercent: dlgPct, musicPercent: musicPct },
      select: [{ slot: 'music', workspaceItemId: item.workspaceItemId, fileId: item.fileId }],
    });
  }

  async function runBoxQuery() {
    try {
      const res = await queryBoxSelectionApi(enterpriseId, project.id, {
        fromFrame: Math.max(0, boxFrom),
        toFrame: Math.max(boxFrom + 1, boxTo),
      });
      setBoxKeys(res.keys);
      notify(`框选命中 ${res.keys.length} 句对白`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '框选查询失败', 'error');
    }
  }

  async function runSequencePreview() {
    setBusy(true);
    try {
      const p = await previewWorkbenchEdit(enterpriseId, project.id, project.revision, {
        sequence: {
          pace: { maxGapFrames: seqMaxGap, tailFrames: seqTailFrames },
          titles: { preset: seqPreset, motion: seqMotion, keyword: seqKeyword.trim() || undefined },
        },
      });
      setSeqPreview(p);
      notify('已生成节奏计划预览，核对后点击「应用预览」生效', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '预览失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function applySequencePreview() {
    if (!seqPreview?.previewId) return;
    setBusy(true);
    try {
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        previewId: seqPreview.previewId,
      });
      onProjectChange(res.project);
      setSeqPreview(null);
      notify('已应用节奏计划', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '应用预览失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  let runningFrame = 0;
  const shotPositions = clips.map((c) => {
    const shot = shotById.get(c.shotId);
    const len = Math.max(1, c.outFrame - c.inFrame);
    const start = runningFrame;
    runningFrame += len;
    return { clip: c, shot, start, len };
  });

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="vs-mode-switch" role="tablist" aria-label="时间线工作模式">
        <button
          type="button"
          role="tab"
          aria-selected={timelineMode === 'precision'}
          className={`vs-subpill ${timelineMode === 'precision' ? 'is-active' : ''}`}
          onClick={() => setTimelineMode('precision')}
        >
          <Layers size={12} /> 五轨专业精剪台
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={timelineMode === 'audio-tools'}
          className={`vs-subpill ${timelineMode === 'audio-tools' ? 'is-active' : ''}`}
          onClick={() => setTimelineMode('audio-tools')}
        >
          <Sliders size={12} /> 波形精调与配乐/节奏计划
        </button>
      </div>

      {timelineMode === 'precision' ? (
        <PrecisionEditor
          enterpriseId={enterpriseId}
          project={project}
          onProjectChange={onProjectChange}
        />
      ) : (
        <>
      {/* Multi-track visual board */}
      <div className="vs-card">
        <div className="row between wrap" style={{ gap: 6 }}>
          <strong style={{ fontSize: 13 }}>多轨时间尺（总时长 {totalSeconds}s · {totalFrames} 帧 · {fps}fps）</strong>
          <button
            type="button"
            className="ui-btn ui-btn-sm"
            disabled={busy || adoptedDialogues.length === 0}
            onClick={() => void applyPatch({ fitDialogue: { tailFrames: fitTailFrames } })}
          >
            <Scissors size={12} /> 按对白时长剪辑
          </button>
        </div>
        <div className="vs-track-board">
          <div className="vs-track-row">
            <span className="vs-track-label">画面</span>
            <div className="vs-track-lane">
              {shotPositions.map(({ shot, start, len }) => (
                <div
                  key={shot?.id ?? start}
                  className="vs-track-clip"
                  style={{
                    left: `${(start / Math.max(1, totalFrames)) * 100}%`,
                    width: `${(len / Math.max(1, totalFrames)) * 100}%`,
                  }}
                  title={`${shot?.slot} (${len} 帧)`}
                >
                  {shot?.slot} · {Number((len / fps).toFixed(1))}s
                </div>
              ))}
            </div>
          </div>

          <div className="vs-track-row">
            <span className="vs-track-label">原声</span>
            <div className="vs-track-lane">
              {originalAudio && (
                <div className="vs-track-clip is-audio" style={{ left: '0%', width: '100%' }}>
                  {originalAudio.name}
                </div>
              )}
            </div>
          </div>

          <div className="vs-track-row">
            <span className="vs-track-label">对白</span>
            <div className="vs-track-lane">
              {adoptedDialogues.map((d) => {
                const win = shotPositions.find((sp) => sp.shot?.slot === d.dialogue?.slot);
                const startF = (win?.start ?? 0) + (d.dialogue?.offsetFrames ?? 0);
                const lenF = Math.max(6, Math.round((d.dialogue?.durationSeconds ?? 1) * fps));
                return (
                  <div
                    key={d.slot}
                    className="vs-track-clip is-dialogue"
                    style={{
                      left: `${Math.min(96, (startF / Math.max(1, totalFrames)) * 100)}%`,
                      width: `${Math.max(4, Math.min(100, (lenF / Math.max(1, totalFrames)) * 100))}%`,
                    }}
                    title={`${d.dialogue?.speaker ?? '对白'}：${d.dialogue?.text}`}
                  >
                    {d.dialogue?.speaker || d.dialogue?.slot}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="vs-track-row">
            <span className="vs-track-label">配乐</span>
            <div className="vs-track-lane">
              {musicAudio && (
                <div
                  className="vs-track-clip is-music"
                  style={{
                    left: `${Math.min(90, (musicOffsetMs / Math.max(1, (totalFrames / fps) * 1000)) * 100)}%`,
                    width: '100%',
                  }}
                >
                  {musicAudio.name}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Shot reorder & trim list */}
        <div className="stack" style={{ gap: 6 }}>
          {shotPositions.map(({ clip, shot, len }, idx) => (
            <div key={clip.shotId} className="vs-clip-row">
              <div className="row" style={{ gap: 6 }}>
                <span className="vs-slot-pill">{shot?.slot}</span>
                <span className="vs-shot-timing">
                  [{clip.inFrame}, {clip.outFrame}) · {Number((len / fps).toFixed(2))}s
                </span>
              </div>
              <div className="row wrap" style={{ gap: 4 }}>
                <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" disabled={busy || idx === 0} onClick={() => void reorder(idx, -1)}>
                  <ArrowLeft size={12} /> 前移
                </button>
                <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" disabled={busy || idx === clips.length - 1} onClick={() => void reorder(idx, 1)}>
                  后移 <ArrowRight size={12} />
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  disabled={busy || len <= 12}
                  onClick={() =>
                    void applyPatch({ trim: [{ slot: shot?.slot ?? clip.shotId, startSeconds: 0.5 }] })
                  }
                >
                  裁头0.5s
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  disabled={busy || len <= 12}
                  onClick={() =>
                    void applyPatch({ trim: [{ slot: shot?.slot ?? clip.shotId, endSeconds: 0.5 }] })
                  }
                >
                  裁尾0.5s
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Waveform trim, fade, split & independent separation */}
      <div className="vs-card">
        <div className="row between wrap" style={{ gap: 6 }}>
          <strong style={{ fontSize: 13 }}><Volume2 size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> 对白波形精调与独立分离</strong>
          {adoptedDialogues.length > 0 && (
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              disabled={busy || !selectedDlgKey}
              onClick={() => void loadWaveform(selectedDlgKey || adoptedDialogues[0]!.slot)}
            >
              加载波形
            </button>
          )}
        </div>
        {adoptedDialogues.length === 0 ? (
          <span className="secondary" style={{ fontSize: 12 }}>
            暂无已采用对白，请先在「配音与字幕」Tab 合成（支持免费本机 Tingting）并采用。
          </span>
        ) : (
          <div className="stack" style={{ gap: 8 }}>
            <AppSelect
              size="sm"
              aria-label="选择对白录音"
              value={selectedDlgKey || adoptedDialogues[0]!.slot}
              onChange={(v) => setSelectedDlgKey(v)}
              options={adoptedDialogues.map((d) => ({
                value: d.slot,
                label: `${d.dialogue?.slot} · ${d.dialogue?.speaker || '角色'}：${d.dialogue?.text.slice(0, 18)}`,
              }))}
            />
            {wavePeaks.length > 0 && (
              <div className="vs-wave-bars" aria-label="对白波形预览">
                {wavePeaks.map((p, i) => (
                  <div key={i} className="vs-wave-bar" style={{ height: `${Math.max(8, p)}%` }} />
                ))}
              </div>
            )}
            {(() => {
              const active = adoptedDialogues.find((d) => d.slot === (selectedDlgKey || adoptedDialogues[0]?.slot));
              return active ? (
                <audio controls src={videoMediaFileUrl(enterpriseId, active.fileId)} style={{ width: '100%', height: 32 }} />
              ) : null;
            })()}
            <div className="vs-field-row">
              <div className="vs-field">
                <label>开头裁切(ms)</label>
                <input className="ui-input" type="number" min={0} value={trimStartMs} onChange={(e) => setTrimStartMs(Number(e.target.value))} />
              </div>
              <div className="vs-field">
                <label>结尾裁切(ms)</label>
                <input className="ui-input" type="number" min={0} value={trimEndMs} onChange={(e) => setTrimEndMs(Number(e.target.value))} />
              </div>
              <div className="vs-field">
                <label>淡入(ms)</label>
                <input className="ui-input" type="number" min={0} value={fadeInMs} onChange={(e) => setFadeInMs(Number(e.target.value))} />
              </div>
              <div className="vs-field">
                <label>淡出(ms)</label>
                <input className="ui-input" type="number" min={0} value={fadeOutMs} onChange={(e) => setFadeOutMs(Number(e.target.value))} />
              </div>
            </div>
            <div className="row wrap" style={{ gap: 6 }}>
              <button
                type="button"
                className="ui-btn ui-btn-sm"
                disabled={busy}
                onClick={() => {
                  const key = selectedDlgKey || adoptedDialogues[0]!.slot;
                  const target = adoptedDialogues.find((d) => d.slot === key);
                  if (!target?.dialogue) return;
                  void applyPatch({
                    dialogue: [{ slot: target.dialogue.slot, key, clip: { trimStartMs, trimEndMs, fadeInMs, fadeOutMs } }],
                  });
                }}
              >
                应用裁剪与淡变
              </button>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                disabled={busy}
                onClick={() => {
                  const key = selectedDlgKey || adoptedDialogues[0]!.slot;
                  const target = adoptedDialogues.find((d) => d.slot === key);
                  if (!target?.dialogue) return;
                  void applyPatch({ dialogue: [{ slot: target.dialogue.slot, key, clip: null }] });
                }}
              >
                恢复完整原录音
              </button>
            </div>
            <div className="vs-field-row vs-field-divider">
              <div className="vs-field">
                <label>分离点(ms)</label>
                <input className="ui-input" type="number" min={100} value={sepAtMs} onChange={(e) => setSepAtMs(Number(e.target.value))} />
              </div>
              <div className="vs-field">
                <label>前段字数</label>
                <input className="ui-input" type="number" min={1} value={sepChars} onChange={(e) => setSepChars(Number(e.target.value))} />
              </div>
              <div className="vs-field">
                <label>后段目标镜</label>
                <AppSelect
                  size="sm"
                  aria-label="分离后目标镜"
                  value={sepTargetSlot}
                  onChange={setSepTargetSlot}
                  options={project.plan.shots.map((s) => ({ value: s.slot, label: s.slot }))}
                />
              </div>
            </div>
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              disabled={busy}
              onClick={() => {
                const key = selectedDlgKey || adoptedDialogues[0]!.slot;
                const target = adoptedDialogues.find((d) => d.slot === key);
                if (!target?.dialogue) return;
                void applyPatch({
                  dialogue: {
                    separate: {
                      slot: target.dialogue.slot,
                      key,
                      atMs: sepAtMs,
                      targetSlot: sepTargetSlot,
                      offsetFrames: 0,
                      afterCharacters: sepChars,
                    },
                  },
                });
              }}
            >
              独立分离对白片段（共用原 WAV）
            </button>
          </div>
        )}
      </div>

      {/* Box selection & cross-shot move & whole-film alignment */}
      <div className="vs-card">
        <strong style={{ fontSize: 13 }}>框选、跨镜移动与全片编排</strong>
        <div className="vs-field-row">
          <div className="vs-field">
            <label>框选起帧</label>
            <input className="ui-input" type="number" min={0} value={boxFrom} onChange={(e) => setBoxFrom(Number(e.target.value))} />
          </div>
          <div className="vs-field">
            <label>框选止帧</label>
            <input className="ui-input" type="number" min={1} value={boxTo} onChange={(e) => setBoxTo(Number(e.target.value))} />
          </div>
          <div className="vs-field">
            <label>镜尾留白(帧)</label>
            <input className="ui-input" type="number" min={0} value={fitTailFrames} onChange={(e) => setFitTailFrames(Number(e.target.value))} />
          </div>
        </div>
        <div className="row wrap" style={{ gap: 6 }}>
          <button type="button" className="ui-btn ui-btn-sm" disabled={busy} onClick={() => void runBoxQuery()}>
            框选对白（已选 {boxKeys.length} 句）
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-sm"
            disabled={busy || adoptedDialogues.length === 0}
            onClick={() => void applyPatch({ dialogue: { align: 'start', gapFrames: 3, paddingFrames: 0 } })}
          >
            全片靠前对齐
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-sm"
            disabled={busy || adoptedDialogues.length === 0}
            onClick={() => void applyPatch({ dialogue: { align: 'end', gapFrames: 3, paddingFrames: 0 } })}
          >
            全片靠后对齐
          </button>
        </div>
        {boxKeys.length > 0 && (
          <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
            <div style={{ width: 92 }}>
              <AppSelect
                size="sm"
                aria-label="目标镜头"
                value={moveTargetSlot}
                onChange={setMoveTargetSlot}
                options={project.plan.shots.map((s) => ({ value: s.slot, label: s.slot }))}
              />
            </div>
            <input className="ui-input" style={{ width: 84 }} type="number" min={0} value={moveOffsetFrames} onChange={(e) => setMoveOffsetFrames(Number(e.target.value))} placeholder="起点帧" />
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              disabled={busy}
              onClick={() =>
                void applyPatch({
                  dialogue: { keys: boxKeys, targetSlot: moveTargetSlot, offsetFrames: moveOffsetFrames },
                })
              }
            >
              跨镜移动选中
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              disabled={busy}
              onClick={() =>
                void applyPatch({
                  sequence: { copy: { keys: boxKeys, targetSlot: moveTargetSlot, offsetFrames: moveOffsetFrames } },
                })
              }
            >
              复制到目标镜
            </button>
          </div>
        )}
      </div>

      {/* 3-track Mix & BGM trim/ducking */}
      <div className="vs-card">
        <div className="row between wrap" style={{ gap: 6 }}>
          <strong style={{ fontSize: 13 }}><Sliders size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> 三轨混音与背景音乐</strong>
          <button type="button" className="ui-btn ui-btn-sm" onClick={() => setMusicPickerOpen(true)}>
            <Music size={12} /> {musicAudio ? '更换配乐' : '选择配乐'}
          </button>
        </div>
        <div className="vs-field-row">
          <div className="vs-field">
            <label>原声音量 %</label>
            <input className="ui-input" type="number" min={0} max={100} value={origPct} onChange={(e) => setOrigPct(Number(e.target.value))} />
          </div>
          <div className="vs-field">
            <label>对白音量 %</label>
            <input className="ui-input" type="number" min={0} max={100} value={dlgPct} onChange={(e) => setDlgPct(Number(e.target.value))} />
          </div>
          <div className="vs-field">
            <label>配乐音量 %</label>
            <input className="ui-input" type="number" min={0} max={100} value={musicPct} onChange={(e) => setMusicPct(Number(e.target.value))} />
          </div>
          <div className="vs-field">
            <label>对白时保留配乐 %</label>
            <input className="ui-input" type="number" min={0} max={100} value={duckPct} onChange={(e) => setDuckPct(Number(e.target.value))} />
          </div>
        </div>
        <div className="vs-field-row">
          <div className="vs-field">
            <label>源入点(ms)</label>
            <input className="ui-input" type="number" min={0} value={musicStartMs} onChange={(e) => setMusicStartMs(Number(e.target.value))} />
          </div>
          <div className="vs-field">
            <label>源出点(ms,0=末尾)</label>
            <input className="ui-input" type="number" min={0} value={musicEndMs} onChange={(e) => setMusicEndMs(Number(e.target.value))} />
          </div>
          <div className="vs-field">
            <label>片内起点(ms)</label>
            <input className="ui-input" type="number" min={0} value={musicOffsetMs} onChange={(e) => setMusicOffsetMs(Number(e.target.value))} />
          </div>
          <div className="vs-field">
            <label>淡入 / 淡出(ms)</label>
            <div className="row" style={{ gap: 4 }}>
              <input className="ui-input" type="number" min={0} value={musicFadeInMs} onChange={(e) => setMusicFadeInMs(Number(e.target.value))} />
              <input className="ui-input" type="number" min={0} value={musicFadeOutMs} onChange={(e) => setMusicFadeOutMs(Number(e.target.value))} />
            </div>
          </div>
        </div>
        <button
          type="button"
          className="ui-btn ui-btn-sm ui-btn-primary"
          disabled={busy}
          onClick={() =>
            void applyPatch({
              mix: {
                originalPercent: origPct,
                dialoguePercent: dlgPct,
                musicPercent: musicPct,
                duckPercent: duckPct,
                musicStartMs,
                ...(musicEndMs > 0 ? { musicEndMs } : {}),
                musicOffsetMs,
                musicFadeInMs,
                musicFadeOutMs,
              },
            })
          }
        >
          应用混音设置
        </button>
      </div>

      {/* Rhythm Sequence Plan (preview -> apply) */}
      <div className="vs-card">
        <strong style={{ fontSize: 13 }}><Wand2 size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> 专业时间线与节奏计划（先预览再应用）</strong>
        <div className="vs-field-row">
          <div className="vs-field">
            <label>最大句间停顿(帧)</label>
            <input className="ui-input" type="number" min={0} value={seqMaxGap} onChange={(e) => setSeqMaxGap(Number(e.target.value))} />
          </div>
          <div className="vs-field">
            <label>镜尾留白(帧)</label>
            <input className="ui-input" type="number" min={0} value={seqTailFrames} onChange={(e) => setSeqTailFrames(Number(e.target.value))} />
          </div>
          <div className="vs-field">
            <label>字幕模板</label>
            <AppSelect
              size="sm"
              aria-label="字幕模板"
              value={seqPreset}
              onChange={(v) => setSeqPreset(v as 'clean' | 'headline' | 'mint')}
              options={[
                { value: 'clean', label: '简洁白字' },
                { value: 'headline', label: '标题金字' },
                { value: 'mint', label: '薄荷绿字' },
              ]}
            />
          </div>
          <div className="vs-field">
            <label>字幕动效</label>
            <AppSelect
              size="sm"
              aria-label="字幕动效"
              value={seqMotion}
              onChange={(v) => setSeqMotion(v as 'fade' | 'line')}
              options={[
                { value: 'fade', label: '淡入淡出' },
                { value: 'line', label: '整句直接显示' },
              ]}
            />
          </div>
        </div>
        <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
          <input
            className="ui-input"
            style={{ flex: '1 1 160px' }}
            value={seqKeyword}
            onChange={(e) => setSeqKeyword(e.target.value)}
            placeholder="可选：高亮关键词（如：效率）"
          />
          <button type="button" className="ui-btn ui-btn-sm" disabled={busy} onClick={() => void runSequencePreview()}>
            <Sparkles size={12} /> 预览计划
          </button>
          {seqPreview && (
            <button type="button" className="ui-btn ui-btn-sm ui-btn-primary" disabled={busy} onClick={() => void applySequencePreview()}>
              <Check size={12} /> 应用预览
            </button>
          )}
        </div>
        {seqPreview && (
          <div className="vs-card vs-card-muted" style={{ fontSize: 12 }}>
            <strong>预览摘要：</strong>
            <span>{seqPreview.summary.join('；')}</span>
          </div>
        )}
      </div>
        </>
      )}

      <WorkspaceMediaPickerModal
        open={musicPickerOpen}
        enterpriseId={enterpriseId}
        kind="audio"
        title="选择背景音乐（WAV/MP3/M4A）"
        onClose={() => setMusicPickerOpen(false)}
        onSelect={(item) => void selectMusic(item)}
      />
    </div>
  );
}
