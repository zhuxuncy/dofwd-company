import { Check, ChevronDown, ChevronRight, Download, Mic, Play, Square, Subtitles, Trash2, UserCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AppSelect } from '../../../components/AppSelect';
import { AppCheckbox } from '../../../components/form/AppCheckbox';
import { useToast } from '../../../components/ToastProvider';
import {
  editVideoWorkbench,
  estimateSpeechCost,
  fetchSpeechOptions,
  synthesizeProjectSpeechApi,
  transcribeProjectAudioApi,
  videoMediaFileUrl,
  videoSubtitleDownloadUrl,
} from './api';
import type { SpeechVoiceModelOption, VideoProjectDetail } from './types';

export function NarrationAndSubtitlesPanel({
  enterpriseId,
  project,
  onProjectChange,
}: {
  enterpriseId: string;
  project: VideoProjectDetail;
  onProjectChange: (next: VideoProjectDetail) => void;
}) {
  const { notify } = useToast();
  const [models, setModels] = useState<SpeechVoiceModelOption[]>([]);
  const [selectedModelId, setSelectedModelId] = useState('macos-speech');
  const [selectedVoiceId, setSelectedVoiceId] = useState('Tingting');
  const [speed, setSpeed] = useState(1);
  const [emotion, setEmotion] = useState('calm');

  const [mode, setMode] = useState<'dialogue' | 'voice'>('dialogue');
  const [targetSlot, setTargetSlot] = useState(project.plan.shots[0]?.slot ?? 'S01');
  const [speaker, setSpeaker] = useState('旁白');
  const [text, setText] = useState(project.plan.shots[0]?.text ?? '');
  const [estimateText, setEstimateText] = useState('');
  const [paidConfirmed, setPaidConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);

  // Collapsed-by-default dialogue accordion + inline quick preview audio
  const [expandedDialogueKey, setExpandedDialogueKey] = useState<string | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [offsetDrafts, setOffsetDrafts] = useState<Record<string, number>>({});
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Batch dubbing lines
  const [batchLines, setBatchLines] = useState<Array<{ slot: string; speaker: string; text: string }>>(
    project.plan.shots.map((s) => ({ slot: s.slot, speaker: '旁白', text: s.text })),
  );
  const [batchConfirmed, setBatchConfirmed] = useState(false);

  // Subtitle controls
  const subs = project.audioSettings?.subtitles;
  const [subStylePos, setSubStylePos] = useState<'bottom' | 'top'>(subs?.style?.position ?? 'bottom');
  const [subStyleSize, setSubStyleSize] = useState<'small' | 'medium' | 'large'>(subs?.style?.size ?? 'medium');
  const [subStyleColor, setSubStyleColor] = useState<'white' | 'gold' | 'mint'>(subs?.style?.color ?? 'white');

  useEffect(() => {
    void fetchSpeechOptions(enterpriseId)
      .then((list) => {
        setModels(list);
        if (list.length > 0 && !list.some((m) => m.id === selectedModelId)) {
          setSelectedModelId(list[0]!.id);
          setSelectedVoiceId(list[0]!.voices[0]?.id ?? '');
        }
      })
      .catch(() => undefined);
  }, [enterpriseId]);

  useEffect(() => {
    return () => {
      previewAudioRef.current?.pause();
    };
  }, []);

  const activeModel = models.find((m) => m.id === selectedModelId);
  const isPaidModel = Boolean(activeModel && !activeModel.isLocalFree);
  const dialogueFiles = project.files.filter((f) => Boolean(f.dialogue));
  const fps = project.plan.fps || 24;

  function toggleInlinePlay(key: string, url: string) {
    if (playingKey === key && previewAudioRef.current) {
      previewAudioRef.current.pause();
      setPlayingKey(null);
      return;
    }
    previewAudioRef.current?.pause();
    const audio = new Audio(url);
    previewAudioRef.current = audio;
    audio.onended = () => setPlayingKey(null);
    audio.onerror = () => setPlayingKey(null);
    setPlayingKey(key);
    void audio.play().catch(() => setPlayingKey(null));
  }

  async function runEstimate() {
    try {
      const est = await estimateSpeechCost(enterpriseId, {
        modelId: selectedModelId,
        text,
        isLocalFree: activeModel?.isLocalFree,
      });
      setEstimateText(
        est.isLocalFree
          ? `预计费用：0（${est.rateHint}，共 ${est.units} 字）`
          : `预计参考费用：约 \$${(est.estimatedMicroUsd / 1_000_000).toFixed(4)} / ¥${(est.estimatedMicroCny / 1_000_000).toFixed(4)}（${est.rateHint}）`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '估价失败', 'error');
    }
  }

  async function runSynthesize() {
    if (!text.trim()) {
      notify('请填写配音台词', 'error');
      return;
    }
    if (isPaidModel && !paidConfirmed) {
      notify('云端付费配音请先勾选费用确认框', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await synthesizeProjectSpeechApi(enterpriseId, project.id, {
        operation: mode,
        modelId: selectedModelId,
        providerId: activeModel?.providerId,
        voiceId: selectedVoiceId,
        text: text.trim(),
        slot: mode === 'dialogue' ? targetSlot : undefined,
        speaker: mode === 'dialogue' ? speaker.trim() || '旁白' : undefined,
        delivery: activeModel?.supportsDelivery ? { speed, emotion } : undefined,
        autoAdopt: true,
      });
      onProjectChange(res.project);
      notify(
        `已完成配音（${res.durationSeconds}s${res.isLocalFree ? ' · 本机零费用' : ''}）并已采用`,
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '配音合成失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function runBatchDubbing() {
    if (isPaidModel && !batchConfirmed) {
      notify('批量云端付费配音请先勾选费用确认框', 'error');
      return;
    }
    setBusy(true);
    let latest = project;
    try {
      for (const line of batchLines) {
        if (!line.text.trim()) continue;
        const boundCast = latest.cast.find((c) => c.speaker === line.speaker);
        const res = await synthesizeProjectSpeechApi(enterpriseId, project.id, {
          operation: 'dubbing',
          modelId: boundCast?.modelId || selectedModelId,
          providerId: activeModel?.providerId,
          voiceId: boundCast?.voiceId || selectedVoiceId,
          text: line.text.trim(),
          slot: line.slot,
          speaker: line.speaker,
          autoAdopt: true,
        });
        latest = res.project;
        onProjectChange(latest);
      }
      notify('批量配音已完成并同步至时间线', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '批量配音中断，已保留成功录音', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function saveDialogueOffset(fileSlot: string, shotSlot: string, offsetSec: number) {
    setBusy(true);
    try {
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        patch: {
          dialogue: [{ slot: shotSlot, key: fileSlot, offsetSeconds: Math.max(0, offsetSec) }],
        },
      });
      onProjectChange(res.project);
      notify('已更新对白起点位置', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '调整起点失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function removeDialogue(fileSlot: string, shotSlot: string) {
    setBusy(true);
    try {
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        patch: { dialogue: [{ slot: shotSlot, key: fileSlot, remove: true }] },
      });
      onProjectChange(res.project);
      if (expandedDialogueKey === fileSlot) setExpandedDialogueKey(null);
      notify('已移除该条对白', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '移除对白失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function bindSpeakerVoice(dlgKey: string, spk: string) {
    setBusy(true);
    try {
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        patch: { cast: { changes: [{ speaker: spk, key: dlgKey }] } },
      });
      onProjectChange(res.project);
      notify(`已固定角色「${spk}」音色`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '绑定失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function runTranscribe(key: string) {
    setBusy(true);
    try {
      const res = await transcribeProjectAudioApi(enterpriseId, project.id, {
        key,
        modelId: 'synthetic-mock-stt',
      });
      onProjectChange(res.project);
      notify('已完成词级时码转写，可用于字幕对齐', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '转写失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 12 }}>
      {/* Single / Full Narration Synthesis */}
      <div className="vs-card">
        <div className="row between wrap" style={{ gap: 6 }}>
          <strong style={{ fontSize: 13 }}>
            <Mic size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> AI 配音（本机免费 + 云端多厂商）
          </strong>
          <div style={{ width: 130 }}>
            <AppSelect
              size="sm"
              aria-label="配音模式"
              value={mode}
              onChange={(v) => setMode(v === 'voice' ? 'voice' : 'dialogue')}
              options={[
                { value: 'dialogue', label: '逐镜对白' },
                { value: 'voice', label: '全片旁白' },
              ]}
            />
          </div>
        </div>

        <div className="vs-field-row">
          <div className="vs-field">
            <label>语音模型</label>
            <AppSelect
              size="sm"
              aria-label="语音模型"
              value={selectedModelId}
              onChange={(v) => {
                setSelectedModelId(v);
                const m = models.find((x) => x.id === v);
                if (m?.voices[0]) setSelectedVoiceId(m.voices[0].id);
                setEstimateText('');
                setPaidConfirmed(false);
              }}
              options={
                models.length > 0
                  ? models.map((m) => ({
                      value: m.id,
                      label: `${m.label}${m.isLocalFree ? ' · 免费' : ''}`,
                    }))
                  : [{ value: 'macos-speech', label: '本机免费语音（macOS say）' }]
              }
            />
          </div>
          <div className="vs-field">
            <label>音色</label>
            <AppSelect
              size="sm"
              aria-label="音色"
              value={selectedVoiceId}
              onChange={setSelectedVoiceId}
              options={
                activeModel?.voices?.map((v) => ({ value: v.id, label: v.label })) ?? [
                  { value: 'Tingting', label: 'Tingting（zh_CN）' },
                ]
              }
            />
          </div>
        </div>

        {mode === 'dialogue' && (
          <div className="vs-field-row">
            <div className="vs-field">
              <label>目标镜头</label>
              <AppSelect
                size="sm"
                aria-label="目标镜头"
                value={targetSlot}
                onChange={(v) => {
                  setTargetSlot(v);
                  const found = project.plan.shots.find((s) => s.slot === v);
                  if (found) setText(found.text);
                }}
                options={project.plan.shots.map((s) => ({ value: s.slot, label: s.slot }))}
              />
            </div>
            <div className="vs-field">
              <label>说话人</label>
              <input className="ui-input" value={speaker} onChange={(e) => setSpeaker(e.target.value)} />
            </div>
          </div>
        )}

        {activeModel?.supportsDelivery && (
          <div className="vs-field-row">
            <div className="vs-field">
              <label>语速倍速（0.5–2.0）</label>
              <input
                className="ui-input"
                type="number"
                step={0.1}
                min={0.5}
                max={2}
                value={speed}
                onChange={(e) => setSpeed(Number(e.target.value))}
              />
            </div>
            <div className="vs-field">
              <label>情绪</label>
              <AppSelect
                size="sm"
                aria-label="情绪"
                value={emotion}
                onChange={setEmotion}
                options={[
                  { value: 'calm', label: '沉稳平静' },
                  { value: 'happy', label: '明快积极' },
                  { value: 'fluent', label: '自然流畅' },
                  { value: 'surprised', label: '惊喜强调' },
                ]}
              />
            </div>
          </div>
        )}

        <textarea
          className="ui-textarea"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="输入纯口播台词（请勿填入音乐指令）…"
        />

        {estimateText && <div className="secondary" style={{ fontSize: 12 }}>{estimateText}</div>}

        {isPaidModel && (
          <AppCheckbox
            size="sm"
            checked={paidConfirmed}
            onChange={setPaidConfirmed}
            label="我已核对云端语音模型计费范围，确认发起合成"
          />
        )}

        <div className="row wrap" style={{ gap: 6, justifyContent: 'flex-end' }}>
          <button type="button" className="ui-btn ui-btn-sm" disabled={busy} onClick={() => void runEstimate()}>
            先询价核对
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={busy || (isPaidModel && !paidConfirmed)}
            onClick={() => void runSynthesize()}
          >
            <Mic size={12} /> {busy ? '合成中…' : !isPaidModel ? '免费合成并采用' : '确认费用并合成'}
          </button>
        </div>
      </div>

      {/* Collapsed-by-default Dialogue Lines */}
      {dialogueFiles.length > 0 && (
        <div className="vs-card">
          <div className="row between wrap" style={{ gap: 6 }}>
            <strong style={{ fontSize: 13 }}>
              <UserCheck size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> 已保存对白（{dialogueFiles.length} 条 · 点击展开精调）
            </strong>
          </div>
          <div className="stack" style={{ gap: 6 }}>
            {dialogueFiles.map((f) => {
              const dlg = f.dialogue!;
              const transcript = project.transcripts[f.slot];
              const isCast = project.cast.some((c) => c.speaker === dlg.speaker);
              const isExpanded = expandedDialogueKey === f.slot;
              const isPlaying = playingKey === f.slot;
              const mediaUrl = videoMediaFileUrl(enterpriseId, f.fileId);
              const offsetSec = Number(((dlg.offsetFrames || 0) / fps).toFixed(2));
              const draftOffset = offsetDrafts[f.slot] ?? offsetSec;

              return (
                <div key={f.slot} className={`vs-dlg-row ${isExpanded ? 'is-expanded' : ''}`}>
                  <div className="vs-dlg-summary">
                    <button
                      type="button"
                      className="vs-dlg-toggle"
                      onClick={() => setExpandedDialogueKey(isExpanded ? null : f.slot)}
                    >
                      {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span className="vs-slot-pill">{dlg.slot}</span>
                      <span className="vs-dlg-speaker">{dlg.speaker || '旁白'}</span>
                      <span className="vs-dlg-text-preview">{dlg.text}</span>
                      <span className="vs-shot-timing">
                        +{offsetSec}s · {dlg.durationSeconds}s
                      </span>
                    </button>
                    <button
                      type="button"
                      className="wc-icon-toggle"
                      title={isPlaying ? '停止试听' : '试听本句'}
                      aria-label={isPlaying ? '停止试听' : '试听本句'}
                      onClick={() => toggleInlinePlay(f.slot, mediaUrl)}
                    >
                      {isPlaying ? <Square size={12} /> : <Play size={12} />}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="vs-dlg-detail">
                      <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>{dlg.text}</div>
                      <audio controls src={mediaUrl} style={{ width: '100%', height: 32 }} />
                      <div className="row between wrap" style={{ gap: 8 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <span className="secondary" style={{ fontSize: 11.5 }}>镜内起点 (s)</span>
                          <input
                            className="ui-input"
                            type="number"
                            step={0.1}
                            min={0}
                            style={{ width: 78 }}
                            value={draftOffset}
                            onChange={(e) =>
                              setOffsetDrafts((prev) => ({ ...prev, [f.slot]: Number(e.target.value) }))
                            }
                          />
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm"
                            disabled={busy}
                            onClick={() => void saveDialogueOffset(f.slot, dlg.slot, draftOffset)}
                          >
                            保存起点
                          </button>
                        </div>

                        <div className="row wrap" style={{ gap: 4 }}>
                          {dlg.speaker && (
                            <button
                              type="button"
                              className="ui-btn ui-btn-sm ui-btn-ghost"
                              disabled={busy}
                              onClick={() => void bindSpeakerVoice(f.slot, dlg.speaker!)}
                            >
                              {isCast ? (
                                <>
                                  <Check size={11} /> 已固定音色
                                </>
                              ) : (
                                '固定角色音色'
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            disabled={busy}
                            onClick={() => void runTranscribe(f.slot)}
                          >
                            识别词时码
                          </button>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            disabled={busy}
                            onClick={() => void removeDialogue(f.slot, dlg.slot)}
                          >
                            <Trash2 size={12} /> 移除
                          </button>
                        </div>
                      </div>
                      {transcript && (
                        <div className="secondary" style={{ fontSize: 11.5 }}>
                          已识别 {transcript.words.length} 个词时码：{transcript.text}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Batch Dubbing */}
      <details className="vs-card">
        <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
          批量对白配音（按镜头逐句合成）
        </summary>
        <div className="stack" style={{ gap: 6, marginTop: 8 }}>
          {batchLines.map((line, i) => (
            <div key={i} className="row wrap" style={{ gap: 6 }}>
              <span className="ui-badge badge-muted">{line.slot}</span>
              <input
                className="ui-input"
                style={{ width: 90 }}
                value={line.speaker}
                onChange={(e) => {
                  const next = [...batchLines];
                  next[i] = { ...line, speaker: e.target.value };
                  setBatchLines(next);
                }}
              />
              <input
                className="ui-input"
                style={{ flex: '1 1 160px' }}
                value={line.text}
                onChange={(e) => {
                  const next = [...batchLines];
                  next[i] = { ...line, text: e.target.value };
                  setBatchLines(next);
                }}
              />
            </div>
          ))}
          {isPaidModel && (
            <AppCheckbox
              size="sm"
              checked={batchConfirmed}
              onChange={setBatchConfirmed}
              label={`确认使用云端收费模型批量合成 ${batchLines.filter((l) => l.text.trim()).length} 句对白`}
            />
          )}
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={busy || (isPaidModel && !batchConfirmed)}
            onClick={() => void runBatchDubbing()}
          >
            {isPaidModel ? '确认费用并批量合成' : '一键免费批量合成并采用'}
          </button>
        </div>
      </details>

      {/* Subtitles & Style */}
      <div className="vs-card">
        <div className="row between wrap" style={{ gap: 6 }}>
          <strong style={{ fontSize: 13 }}>
            <Subtitles size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> 自动字幕与样式
          </strong>
          <a href={videoSubtitleDownloadUrl(enterpriseId, project.id)} className="ui-btn ui-btn-sm">
            <Download size={12} /> 导出 SRT
          </a>
        </div>
        <div className="vs-field-row">
          <div className="vs-field">
            <label>位置</label>
            <AppSelect
              size="sm"
              aria-label="字幕位置"
              value={subStylePos}
              onChange={(v) => setSubStylePos(v === 'top' ? 'top' : 'bottom')}
              options={[
                { value: 'bottom', label: '底部' },
                { value: 'top', label: '顶部' },
              ]}
            />
          </div>
          <div className="vs-field">
            <label>字号</label>
            <AppSelect
              size="sm"
              aria-label="字幕字号"
              value={subStyleSize}
              onChange={(v) => setSubStyleSize(v as 'small' | 'medium' | 'large')}
              options={[
                { value: 'small', label: '小号' },
                { value: 'medium', label: '中号' },
                { value: 'large', label: '大号' },
              ]}
            />
          </div>
          <div className="vs-field">
            <label>颜色</label>
            <AppSelect
              size="sm"
              aria-label="字幕颜色"
              value={subStyleColor}
              onChange={(v) => setSubStyleColor(v as 'white' | 'gold' | 'mint')}
              options={[
                { value: 'white', label: '白色' },
                { value: 'gold', label: '金色' },
                { value: 'mint', label: '薄荷绿' },
              ]}
            />
          </div>
        </div>
        <div className="row wrap" style={{ gap: 6 }}>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const res = await editVideoWorkbench(enterpriseId, project.id, {
                  expectedRevision: project.revision,
                  patch: {
                    subtitles: {
                      enabled: true,
                      style: { position: subStylePos, size: subStyleSize, color: subStyleColor },
                    },
                  },
                });
                onProjectChange(res.project);
                notify('已开启自动字幕并保存样式', 'success');
              } catch (err) {
                notify(err instanceof Error ? err.message : '保存字幕失败', 'error');
              } finally {
                setBusy(false);
              }
            }}
          >
            {subs?.enabled ? '更新字幕样式' : '开启自动字幕'}
          </button>
          {subs?.enabled && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await editVideoWorkbench(enterpriseId, project.id, {
                    expectedRevision: project.revision,
                    patch: { subtitles: { enabled: false } },
                  });
                  onProjectChange(res.project);
                  notify('已关闭字幕', 'success');
                } finally {
                  setBusy(false);
                }
              }}
            >
              关闭字幕
            </button>
          )}
        </div>
      </div>

      {/* Speech Usage Summary */}
      <details className="vs-card vs-card-muted">
        <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 600 }}>
          本稿语音用量与费用明细（已记 {project.speechUsage.records.length} 笔 · 免费本机 {project.speechUsage.localFreeCount} 笔）
        </summary>
        <div className="stack" style={{ gap: 4, marginTop: 8, fontSize: 12 }}>
          <div>累计合成：{project.speechUsage.synthesisCharacters} 字符 · 累计识别：{project.speechUsage.recognitionMilliseconds} ms</div>
          <div>
            已记参考费用：${(project.speechUsage.costMicroUsd / 1_000_000).toFixed(4)} / ¥{(project.speechUsage.costMicroCny / 1_000_000).toFixed(4)}
            {project.speechUsage.heldMicroUsd > 0 && `（预留中：$${(project.speechUsage.heldMicroUsd / 1_000_000).toFixed(4)}）`}
          </div>
        </div>
      </details>
    </div>
  );
}
