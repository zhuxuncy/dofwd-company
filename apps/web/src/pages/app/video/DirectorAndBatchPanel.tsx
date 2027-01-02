import {
  AlertTriangle,
  Check,
  Film,
  FolderSearch,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { AppSelect } from '../../../components/AppSelect';
import { AppCheckbox } from '../../../components/form/AppCheckbox';
import { useToast } from '../../../components/ToastProvider';
import {
  editVideoWorkbench,
  generateShotCandidateApi,
  searchVideoWorkspaceMedia,
  updateVideoProjectMeta,
  videoMediaFileUrl,
} from './api';
import type {
  VideoDirectorCharacter,
  VideoDirectorState,
  VideoProjectDetail,
  VideoShot,
  WorkspaceMediaItem,
} from './types';
import { WorkspaceMediaPickerModal } from './WorkspaceMediaPickerModal';

type BatchShotStatus = 'idle' | 'running' | 'done' | 'error';

function emptyDirectorState(project: VideoProjectDetail): VideoDirectorState {
  return (
    project.plan.director ?? {
      characters: [],
      shotFrames: {},
    }
  );
}

function scoreMediaMatch(shotText: string, item: WorkspaceMediaItem): number {
  const hay = `${item.title} ${item.filename}`.toLowerCase();
  const tokens = shotText
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  let score = 0;
  for (const token of tokens) {
    if (hay.includes(token)) score += 2;
  }
  // Chinese 2-char bigram fallback for descriptive matches
  const han = shotText.replace(/[^\u4e00-\u9fa5]/g, '');
  for (let i = 0; i < Math.min(han.length - 1, 24); i += 2) {
    const gram = han.slice(i, i + 2);
    if (gram.length === 2 && hay.includes(gram)) score += 1;
  }
  return score;
}

export function DirectorAndBatchPanel({
  enterpriseId,
  project,
  onProjectChange,
  onJumpToShot,
}: {
  enterpriseId: string;
  project: VideoProjectDetail;
  onProjectChange: (next: VideoProjectDetail) => void;
  onJumpToShot?: (slot: string) => void;
}) {
  const { notify } = useToast();
  const [director, setDirector] = useState<VideoDirectorState>(() => emptyDirectorState(project));
  const [savingDirector, setSavingDirector] = useState(false);

  // Picker target: character reference, shared first frame, or per-shot first/last frame
  const [pickerTarget, setPickerTarget] = useState<
    | { kind: 'character'; charId: string }
    | { kind: 'sharedFirst' }
    | { kind: 'shotFirst'; slot: string }
    | { kind: 'shotLast'; slot: string }
    | null
  >(null);

  // Free workspace media auto-matcher
  const [matching, setMatching] = useState(false);
  const [matchedPlan, setMatchedPlan] = useState<
    Array<{ slot: string; shotText: string; item: WorkspaceMediaItem; checked: boolean }>
  >([]);
  const [applyingMatch, setApplyingMatch] = useState(false);

  // Batch missing-shot generator
  const visualFileBySlot = useMemo(() => {
    const map = new Map<string, VideoProjectDetail['files'][number]>();
    for (const f of project.files) {
      if (!f.dialogue) map.set(f.slot, f);
    }
    return map;
  }, [project.files]);

  const missingShots = useMemo(
    () => project.plan.shots.filter((s) => !visualFileBySlot.has(s.slot)),
    [project.plan.shots, visualFileBySlot],
  );

  const [selectedMissingSlots, setSelectedMissingSlots] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const s of project.plan.shots) {
      if (!project.files.some((f) => f.slot === s.slot && !f.dialogue)) {
        init[s.slot] = true;
      }
    }
    return init;
  });
  const [batchKind, setBatchKind] = useState<'image' | 'video'>('image');
  const [batchDuration, setBatchDuration] = useState(5);
  const [batchAutoAdopt, setBatchAutoAdopt] = useState(true);
  const [batchConfirmed, setBatchConfirmed] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchStatus, setBatchStatus] = useState<Record<string, { state: BatchShotStatus; message?: string }>>({});

  function addCharacter() {
    const id = `char_${Date.now().toString(36)}`;
    setDirector((prev) => ({
      ...prev,
      characters: [
        ...prev.characters,
        {
          id,
          name: `角色 ${prev.characters.length + 1}`,
          appearance: '',
          shotSlots: [],
        },
      ],
    }));
  }

  function updateCharacter(charId: string, patch: Partial<VideoDirectorCharacter>) {
    setDirector((prev) => ({
      ...prev,
      characters: prev.characters.map((c) => (c.id === charId ? { ...c, ...patch } : c)),
    }));
  }

  function removeCharacter(charId: string) {
    setDirector((prev) => ({
      ...prev,
      characters: prev.characters.filter((c) => c.id !== charId),
    }));
  }

  function toggleCharShot(charId: string, slot: string, checked: boolean) {
    setDirector((prev) => ({
      ...prev,
      characters: prev.characters.map((c) => {
        if (c.id !== charId) return c;
        const set = new Set(c.shotSlots);
        if (checked) set.add(slot);
        else set.delete(slot);
        return { ...c, shotSlots: Array.from(set) };
      }),
    }));
  }

  async function saveDirector() {
    setSavingDirector(true);
    try {
      const next = await updateVideoProjectMeta(enterpriseId, project.id, {
        director,
        expectedRevision: project.revision,
      });
      onProjectChange(next);
      notify('已保存导演角色与首尾帧设定', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存导演设定失败', 'error');
    } finally {
      setSavingDirector(false);
    }
  }

  async function runFreeMediaMatch() {
    if (missingShots.length === 0) {
      notify('全部镜头均已配齐画面', 'info');
      return;
    }
    setMatching(true);
    try {
      const [images, videos] = await Promise.all([
        searchVideoWorkspaceMedia(enterpriseId, { kind: 'image', limit: 50 }),
        searchVideoWorkspaceMedia(enterpriseId, { kind: 'video', limit: 50 }),
      ]);
      const pool = [...videos, ...images];
      if (pool.length === 0) {
        notify('企业素材库暂无图片或视频素材，可直接使用下方 AI 批量补镜', 'info');
        setMatchedPlan([]);
        return;
      }
      const used = new Set<string>();
      const plan: Array<{ slot: string; shotText: string; item: WorkspaceMediaItem; checked: boolean }> = [];
      for (const shot of missingShots) {
        let best: WorkspaceMediaItem | null = null;
        let bestScore = -1;
        for (const item of pool) {
          if (used.has(item.fileId)) continue;
          const sc = scoreMediaMatch(shot.text, item);
          if (sc > bestScore) {
            bestScore = sc;
            best = item;
          }
        }
        if (best) {
          used.add(best.fileId);
          plan.push({
            slot: shot.slot,
            shotText: shot.text,
            item: best,
            checked: bestScore > 0,
          });
        }
      }
      setMatchedPlan(plan);
      notify(`已完成零费用试匹配（命中 ${plan.filter((p) => p.checked).length}/${plan.length} 镜），请核对后应用`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '检索素材库失败', 'error');
    } finally {
      setMatching(false);
    }
  }

  async function applyMatchedMedia() {
    const picked = matchedPlan.filter((m) => m.checked);
    if (picked.length === 0) {
      notify('请先勾选至少 1 个匹配项', 'info');
      return;
    }
    setApplyingMatch(true);
    try {
      const res = await editVideoWorkbench(enterpriseId, project.id, {
        expectedRevision: project.revision,
        label: `一键匹配素材库 (${picked.length} 镜)`,
        patch: {
          select: picked.map((p) => ({
            slot: p.slot,
            workspaceItemId: p.item.workspaceItemId,
            fileId: p.item.fileId,
          })),
        },
      });
      onProjectChange(res.project);
      setMatchedPlan([]);
      notify(`已采用 ${picked.length} 个企业素材库画面（零模型费）`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '应用匹配失败', 'error');
    } finally {
      setApplyingMatch(false);
    }
  }

  function buildDirectorHintForShot(shot: VideoShot): string {
    const parts: string[] = [];
    const boundChars = director.characters.filter((c) => c.shotSlots.includes(shot.slot));
    for (const c of boundChars) {
      if (c.name.trim() || c.appearance.trim()) {
        parts.push(`角色「${c.name.trim()}」：${c.appearance.trim() || '保持与参考图一致的人物造型与画风'}`);
      }
    }
    return parts.join('；');
  }

  function resolveFirstFrameFileId(
    shot: VideoShot,
    shotIndex: number,
    latestProject: VideoProjectDetail,
  ): string | undefined {
    const frameCfg = director.shotFrames[shot.slot];
    if (frameCfg?.firstFrameFileId) return frameCfg.firstFrameFileId;
    if (frameCfg?.inheritPrevLastFrame && shotIndex > 0) {
      const prevShot = latestProject.plan.shots[shotIndex - 1];
      if (prevShot) {
        const prevCfg = director.shotFrames[prevShot.slot];
        if (prevCfg?.lastFrameFileId) return prevCfg.lastFrameFileId;
        const prevFile = latestProject.files.find(
          (f) => f.slot === prevShot.slot && !f.dialogue && f.mimeType.startsWith('image/'),
        );
        if (prevFile) return prevFile.fileId;
      }
    }
    const boundCharWithRef = director.characters.find(
      (c) => c.shotSlots.includes(shot.slot) && c.referenceFileId,
    );
    if (boundCharWithRef?.referenceFileId) return boundCharWithRef.referenceFileId;
    return director.sharedFirstFrameFileId;
  }

  const chosenMissingShots = missingShots.filter((s) => selectedMissingSlots[s.slot] !== false);

  async function runBatchGenerate(onlySlots?: string[]) {
    const targets = onlySlots
      ? missingShots.filter((s) => onlySlots.includes(s.slot))
      : chosenMissingShots;
    if (targets.length === 0) {
      notify('请选择至少一个待补齐的镜头', 'info');
      return;
    }
    if (!batchConfirmed && !onlySlots) {
      notify('请先勾选费用确认框后再发起批量 AI 生成', 'error');
      return;
    }

    setBatchRunning(true);
    let latest = project;
    let okCount = 0;
    let failCount = 0;

    for (const shot of targets) {
      setBatchStatus((prev) => ({ ...prev, [shot.slot]: { state: 'running' } }));
      const idx = latest.plan.shots.findIndex((s) => s.id === shot.id);
      const firstFrameFileId = resolveFirstFrameFileId(shot, idx, latest);
      const lastFrameFileId = director.shotFrames[shot.slot]?.lastFrameFileId;
      const directorHint = buildDirectorHintForShot(shot);

      try {
        const res = await generateShotCandidateApi(enterpriseId, latest.id, {
          shotId: shot.id,
          kind: batchKind,
          prompt: shot.text,
          firstFrameFileId,
          lastFrameFileId,
          directorHint: directorHint || undefined,
          autoAdopt: batchAutoAdopt,
          durationSeconds: batchDuration,
        });
        latest = res.project;
        onProjectChange(latest);
        okCount += 1;
        setBatchStatus((prev) => ({ ...prev, [shot.slot]: { state: 'done' } }));
      } catch (err) {
        failCount += 1;
        setBatchStatus((prev) => ({
          ...prev,
          [shot.slot]: {
            state: 'error',
            message: err instanceof Error ? err.message : '生成失败',
          },
        }));
      }
    }

    setBatchRunning(false);
    if (failCount === 0) {
      notify(`批量补镜完成：成功 ${okCount} 镜`, 'success');
    } else {
      notify(`批量补镜结束：成功 ${okCount} 镜，失败 ${failCount} 镜（可单独点击重试）`, 'error');
    }
  }

  return (
    <div className="stack" style={{ gap: 12 }}>
      {/* 1. Zero-cost Workspace Media Matcher */}
      <div className="vs-card">
        <div className="row between wrap" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 6 }}>
            <FolderSearch size={14} style={{ color: 'var(--brand-primary)' }} />
            <strong style={{ fontSize: 13 }}>企业素材库智能试匹配</strong>
            <span className="vs-meta-inline">零模型费</span>
          </div>
          <button
            type="button"
            className="ui-btn ui-btn-sm"
            disabled={matching || missingShots.length === 0}
            onClick={() => void runFreeMediaMatch()}
          >
            <RefreshCw size={12} className={matching ? 'app-spin-icon' : ''} />
            {matching ? '匹配中…' : `扫描缺失镜头 (${missingShots.length})`}
          </button>
        </div>
        <div className="secondary" style={{ fontSize: 12 }}>
          优先按分镜台词关键词检索企业工作空间与活动配图（如已生成好的小红书配图/真实截图），勾选后再一次性采纳。
        </div>

        {matchedPlan.length > 0 && (
          <div className="stack" style={{ gap: 6 }}>
            {matchedPlan.map((entry, idx) => (
              <div key={entry.slot} className="vs-clip-row">
                <AppCheckbox
                  size="sm"
                  checked={entry.checked}
                  onChange={(checked) =>
                    setMatchedPlan((prev) =>
                      prev.map((p, i) => (i === idx ? { ...p, checked } : p)),
                    )
                  }
                  label={
                    <span className="row" style={{ gap: 6 }}>
                      <span className="vs-slot-pill">{entry.slot}</span>
                      <span style={{ fontSize: 12 }}>{entry.item.filename}</span>
                    </span>
                  }
                />
                <span className="secondary" style={{ fontSize: 11.5 }}>
                  {entry.item.title}
                </span>
              </div>
            ))}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                onClick={() => setMatchedPlan([])}
              >
                清空
              </button>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                disabled={applyingMatch}
                onClick={() => void applyMatchedMedia()}
              >
                <Check size={12} /> {applyingMatch ? '采纳中…' : '采纳已勾选素材'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 2. Batch Missing-Shot Generator with explicit fee confirmation */}
      <div className="vs-card">
        <div className="row between wrap" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 6 }}>
            <Sparkles size={14} style={{ color: 'var(--brand-primary)' }} />
            <strong style={{ fontSize: 13 }}>批量补齐缺失镜头</strong>
            <span className="vs-meta-inline">
              待补 {missingShots.length} / 共 {project.plan.shots.length} 镜
            </span>
          </div>
        </div>

        {missingShots.length === 0 ? (
          <div className="secondary" style={{ fontSize: 12.5 }}>
            所有镜头均已配有画面，无需批量补镜。
          </div>
        ) : (
          <div className="stack" style={{ gap: 10 }}>
            <div className="vs-field-row">
              <div className="vs-field">
                <label>生成类型</label>
                <AppSelect
                  size="sm"
                  aria-label="批量补镜类型"
                  value={batchKind}
                  onChange={(v) => setBatchKind(v === 'video' ? 'video' : 'image')}
                  options={[
                    { value: 'image', label: 'AI 静态分镜图（更快、低成本）' },
                    { value: 'video', label: 'AI 动态视频片段（支持首帧连贯）' },
                  ]}
                />
              </div>
              {batchKind === 'video' && (
                <div className="vs-field">
                  <label>单镜时长</label>
                  <AppSelect
                    size="sm"
                    aria-label="单镜视频时长"
                    value={String(batchDuration)}
                    onChange={(v) => setBatchDuration(Number(v))}
                    options={[
                      { value: '5', label: '5 秒' },
                      { value: '6', label: '6 秒' },
                    ]}
                  />
                </div>
              )}
            </div>

            <div className="stack" style={{ gap: 6 }}>
              {missingShots.map((shot) => {
                const st = batchStatus[shot.slot]?.state ?? 'idle';
                const msg = batchStatus[shot.slot]?.message;
                return (
                  <div key={shot.id} className="vs-clip-row">
                    <div className="row" style={{ gap: 8, minWidth: 0, flex: 1 }}>
                      <AppCheckbox
                        size="sm"
                        disabled={batchRunning}
                        checked={selectedMissingSlots[shot.slot] !== false}
                        onChange={(checked) =>
                          setSelectedMissingSlots((prev) => ({ ...prev, [shot.slot]: checked }))
                        }
                      />
                      <span className="vs-slot-pill">{shot.slot}</span>
                      <span
                        style={{
                          fontSize: 12.5,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={shot.text}
                      >
                        {shot.text}
                      </span>
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      {st === 'running' && <span className="vs-meta-inline">生成中…</span>}
                      {st === 'done' && <span className="vs-pill-ok">已补齐</span>}
                      {st === 'error' && (
                        <>
                          <span className="vs-pill-jump" title={msg}>失败</span>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            disabled={batchRunning}
                            onClick={() => void runBatchGenerate([shot.slot])}
                          >
                            重试
                          </button>
                        </>
                      )}
                      {onJumpToShot && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          onClick={() => onJumpToShot(shot.slot)}
                        >
                          查看
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="vs-card vs-card-muted" style={{ gap: 8 }}>
              <AppCheckbox
                size="sm"
                checked={batchAutoAdopt}
                onChange={setBatchAutoAdopt}
                label="生成完成后自动采纳到对应分镜（仅对空镜生效，不覆盖已有画面）"
              />
              <div className="row" style={{ gap: 6, fontSize: 12, color: 'var(--fg-secondary)' }}>
                <AlertTriangle size={13} style={{ flexShrink: 0, color: 'var(--status-warn, #d97706)' }} />
                <span>
                  本次将调用企业配置的 {batchKind === 'video' ? '视频生成' : '图片生成'} 模型共{' '}
                  <strong>{chosenMissingShots.length}</strong> 次，按所选供应商实际单价计入企业用量。
                </span>
              </div>
              <AppCheckbox
                size="sm"
                checked={batchConfirmed}
                onChange={setBatchConfirmed}
                label="我已核对以上镜头数量与计费范围，确认发起批量生成"
              />
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  disabled={batchRunning || !batchConfirmed || chosenMissingShots.length === 0}
                  onClick={() => void runBatchGenerate()}
                >
                  <Sparkles size={12} />
                  {batchRunning ? '逐镜补齐中…' : `开始批量补齐 (${chosenMissingShots.length} 镜)`}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 3. Director Cast & First/Last Frame Continuity */}
      <div className="vs-card">
        <div className="row between wrap" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 6 }}>
            <Users size={14} style={{ color: 'var(--brand-primary)' }} />
            <strong style={{ fontSize: 13 }}>导演角色表与首尾帧连贯设定</strong>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="ui-btn ui-btn-sm" onClick={addCharacter}>
              <Plus size={12} /> 新增角色
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={savingDirector}
              onClick={() => void saveDirector()}
            >
              <Save size={12} /> {savingDirector ? '保存中…' : '保存导演设定'}
            </button>
          </div>
        </div>

        <div className="secondary" style={{ fontSize: 12 }}>
          设定角色外貌与参考图后，批量补镜会自动把对应角色设定注入提示词，并优先继承首尾帧参考图以减少人物跳脸。
        </div>

        {/* Shared First Frame */}
        <div className="vs-clip-row">
          <div className="row" style={{ gap: 8 }}>
            <ImageIcon size={13} className="secondary" />
            <span style={{ fontSize: 12.5, fontWeight: 500 }}>全局共用首帧参考图</span>
            <span className="secondary" style={{ fontSize: 12 }}>
              {director.sharedFirstFrameName || '未设置'}
            </span>
          </div>
          <div className="row" style={{ gap: 4 }}>
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              onClick={() => setPickerTarget({ kind: 'sharedFirst' })}
            >
              选参考图
            </button>
            {director.sharedFirstFrameFileId && (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                onClick={() =>
                  setDirector((prev) => ({
                    ...prev,
                    sharedFirstFrameFileId: undefined,
                    sharedFirstFrameName: undefined,
                  }))
                }
              >
                清除
              </button>
            )}
          </div>
        </div>

        {/* Character Cards */}
        {director.characters.length === 0 ? (
          <div className="secondary" style={{ fontSize: 12 }}>
            暂无固定角色。点击「新增角色」可设定人物外貌、参考图并勾选出场镜头。
          </div>
        ) : (
          <div className="stack" style={{ gap: 8 }}>
            {director.characters.map((char) => (
              <div key={char.id} className="vs-card vs-card-muted" style={{ gap: 8 }}>
                <div className="row between wrap" style={{ gap: 6 }}>
                  <input
                    className="ui-input"
                    style={{ maxWidth: 180 }}
                    value={char.name}
                    onChange={(e) => updateCharacter(char.id, { name: e.target.value })}
                    placeholder="角色名（如：职场产品经理）"
                  />
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm"
                      onClick={() => setPickerTarget({ kind: 'character', charId: char.id })}
                    >
                      <ImageIcon size={12} /> {char.referenceName ? '换参考图' : '选参考图'}
                    </button>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-ghost"
                      aria-label="删除角色"
                      onClick={() => removeCharacter(char.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                {char.referenceFileId && (
                  <div className="row" style={{ gap: 8 }}>
                    <img
                      src={videoMediaFileUrl(enterpriseId, char.referenceFileId)}
                      alt={char.referenceName || char.name}
                      className="vs-dir-ref-thumb"
                    />
                    <span className="secondary" style={{ fontSize: 11.5 }}>{char.referenceName}</span>
                  </div>
                )}

                <textarea
                  className="ui-textarea"
                  rows={2}
                  value={char.appearance}
                  onChange={(e) => updateCharacter(char.id, { appearance: e.target.value })}
                  placeholder="外貌、服装、风格约束（如：30岁亚洲女性，米白色西装外套，干净明亮现代办公光影）…"
                />

                <div className="row wrap" style={{ gap: 8 }}>
                  <span className="secondary" style={{ fontSize: 11.5 }}>出场镜头：</span>
                  {project.plan.shots.map((shot) => (
                    <AppCheckbox
                      key={shot.id}
                      size="sm"
                      checked={char.shotSlots.includes(shot.slot)}
                      onChange={(checked) => toggleCharShot(char.id, shot.slot, checked)}
                      label={shot.slot}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Per-shot first/last frame continuity */}
        <details className="vs-card vs-card-muted">
          <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 600 }}>
            <Film size={12} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
            逐镜首尾帧与上镜继承设置（{project.plan.shots.length} 镜）
          </summary>
          <div className="stack" style={{ gap: 6, marginTop: 8 }}>
            {project.plan.shots.map((shot, idx) => {
              const cfg = director.shotFrames[shot.slot] ?? {};
              return (
                <div key={shot.id} className="vs-clip-row">
                  <div className="row wrap" style={{ gap: 8 }}>
                    <span className="vs-slot-pill">{shot.slot}</span>
                    {idx > 0 && (
                      <AppCheckbox
                        size="sm"
                        checked={Boolean(cfg.inheritPrevLastFrame)}
                        onChange={(checked) =>
                          setDirector((prev) => ({
                            ...prev,
                            shotFrames: {
                              ...prev.shotFrames,
                              [shot.slot]: { ...cfg, inheritPrevLastFrame: checked },
                            },
                          }))
                        }
                        label="继承上镜尾帧"
                      />
                    )}
                  </div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-ghost"
                      onClick={() => setPickerTarget({ kind: 'shotFirst', slot: shot.slot })}
                    >
                      {cfg.firstFrameName ? `首帧：${cfg.firstFrameName}` : '+ 指定首帧'}
                    </button>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-ghost"
                      onClick={() => setPickerTarget({ kind: 'shotLast', slot: shot.slot })}
                    >
                      {cfg.lastFrameName ? `尾帧：${cfg.lastFrameName}` : '+ 指定尾帧'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </details>
      </div>

      <WorkspaceMediaPickerModal
        open={Boolean(pickerTarget)}
        enterpriseId={enterpriseId}
        kind="image"
        title="选择参考图片"
        onClose={() => setPickerTarget(null)}
        onSelect={(item) => {
          if (!pickerTarget) return;
          if (pickerTarget.kind === 'sharedFirst') {
            setDirector((prev) => ({
              ...prev,
              sharedFirstFrameFileId: item.fileId,
              sharedFirstFrameName: item.filename,
            }));
          } else if (pickerTarget.kind === 'character') {
            updateCharacter(pickerTarget.charId, {
              referenceFileId: item.fileId,
              referenceName: item.filename,
            });
          } else if (pickerTarget.kind === 'shotFirst') {
            setDirector((prev) => ({
              ...prev,
              shotFrames: {
                ...prev.shotFrames,
                [pickerTarget.slot]: {
                  ...prev.shotFrames[pickerTarget.slot],
                  firstFrameFileId: item.fileId,
                  firstFrameName: item.filename,
                },
              },
            }));
          } else if (pickerTarget.kind === 'shotLast') {
            setDirector((prev) => ({
              ...prev,
              shotFrames: {
                ...prev.shotFrames,
                [pickerTarget.slot]: {
                  ...prev.shotFrames[pickerTarget.slot],
                  lastFrameFileId: item.fileId,
                  lastFrameName: item.filename,
                },
              },
            }));
          }
          setPickerTarget(null);
        }}
      />
    </div>
  );
}
