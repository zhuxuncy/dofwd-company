import { randomUUID } from 'node:crypto';
import { DomainError } from '@dofwd-company/contracts';
import {
  campaignAssets,
  campaigns,
  memberWorkspaceFiles,
  memberWorkspaceItems,
  videoProjects,
  videoShotAdoptions,
  videoShotCandidates,
  videoWorkbenchPreviews,
  type AppDatabase,
} from '@dofwd-company/db';
import {
  dialogueAnchors,
  evenCaptionMs,
  fitDialogue,
  gainProblem,
  layoutDialogue,
  musicAnchor,
  musicWindow,
  separateDialogue,
  serializeSubtitles,
  shiftDialogue,
  validCaptionStyle,
  validWaveRange,
  waveformPeaks,
  selectedKeys,
} from '@dofwd-company/video-core';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import type { StorageService } from '../services/s3.js';
import {
  assertCanWriteVideo,
  assertRevisionMatches,
  requireVisibleVideoProject,
  resolveVideoMediaObject,
  type VideoActor,
} from './access.js';
import { hydrateVideoProject } from './project-service.js';
import {
  buildDefaultTimeline,
  type HydratedVideoProject,
  type VideoAudioSettings,
  type VideoCastEntry,
  type VideoEditHistory,
  type VideoPlanData,
  type VideoProjectFile,
  type VideoTimelineData,
} from './types.js';

export interface WorkbenchEditPatch {
  adopt?: Array<{ slot: string; candidateId: string }>;
  select?: Array<{
    slot: string;
    workspaceItemId?: string | null;
    fileId?: string | null;
    campaignAssetId?: string | null;
  }>;
  order?: string[];
  trim?: Array<{
    slot: string;
    inFrame?: number;
    outFrame?: number;
    startSeconds?: number;
    endSeconds?: number;
    sourceVideo?: boolean;
    keepAudio?: boolean;
  }>;
  layers?: VideoTimelineData['layers'] | null;
  transition?: VideoTimelineData['transition'] | null;
  fitDialogue?: { tailFrames: number };
  dialogue?:
    | Array<{
        slot: string;
        key?: string;
        targetSlot?: string;
        offsetFrames?: number;
        offsetSeconds?: number;
        snap?: 'previous' | 'next' | 'shotStart' | 'shotEnd';
        remove?: boolean;
        clip?: Record<string, unknown> | null;
      }>
    | { keys: string[]; targetSlot: string; offsetFrames: number; snap?: boolean }
    | { align: 'start' | 'end'; gapFrames: number; paddingFrames: number }
    | { separate: { slot: string; key: string; atMs: number; targetSlot: string; offsetFrames: number; afterCharacters?: number; afterCaptionCharacters?: number } };
  mix?: Record<string, unknown> | null;
  subtitles?: {
    enabled?: boolean;
    style?: Record<string, unknown> | null;
    original?: Array<{ start: number; end: number; text: string }> | null;
    changes?: Array<{
      slot?: string;
      key: string;
      text?: string | null;
      characterMs?: number[] | 'even' | null;
      characterEndMs?: number[] | null;
    }>;
  };
  cast?: {
    changes: Array<{ speaker: string; slot?: string; key?: string; modelId?: string; voiceId?: string; remove?: boolean }>;
  };
  sequence?: {
    copy?: { keys: string[]; targetSlot: string; offsetFrames: number };
    pace?: { maxGapFrames: number; tailFrames: number };
    titles?: { preset: 'clean' | 'headline' | 'mint'; motion?: 'fade' | 'line'; keyword?: string };
    history?: 'undo' | 'redo';
  };
}

function cloneSnapshot(row: typeof videoProjects.$inferSelect) {
  return {
    filesJson: structuredClone((row.filesJson as unknown as VideoProjectFile[]) ?? []),
    timelineJson: structuredClone((row.timelineJson as unknown as VideoTimelineData | null) ?? null),
    audioSettingsJson: structuredClone((row.audioSettingsJson as unknown as VideoAudioSettings | null) ?? null),
    castJson: structuredClone((row.castJson as unknown as VideoCastEntry[]) ?? []),
  };
}

function shotLengthsMap(timeline: VideoTimelineData, plan: VideoPlanData): Map<string, number> {
  const byId = new Map(plan.shots.map((s) => [s.id, s]));
  const lengths = new Map<string, number>();
  for (const clip of timeline.clips) {
    const shot = byId.get(clip.shotId);
    if (shot) lengths.set(shot.slot, Math.max(1, clip.outFrame - clip.inFrame));
  }
  return lengths;
}

function shotWindows(timeline: VideoTimelineData, plan: VideoPlanData) {
  const byId = new Map(plan.shots.map((s) => [s.id, s]));
  let cursor = 0;
  return timeline.clips.map((clip) => {
    const shot = byId.get(clip.shotId);
    const len = Math.max(1, clip.outFrame - clip.inFrame);
    const win = { slot: shot?.slot ?? clip.shotId, shotId: clip.shotId, start: cursor, end: cursor + len, frames: len };
    cursor += len;
    return win;
  });
}

export function buildSrtFromProject(project: {
  plan: VideoPlanData;
  timeline: VideoTimelineData | null;
  files: VideoProjectFile[];
  audioSettings: VideoAudioSettings | null;
}): string {
  const timeline = project.timeline ?? buildDefaultTimeline(project.plan);
  const fps = timeline.fps || project.plan.fps || 24;
  const subs = project.audioSettings?.subtitles;
  if (subs?.original && subs.original.length > 0) {
    return serializeSubtitles(subs.original);
  }
  const wins = shotWindows(timeline, project.plan);
  const winBySlot = new Map(wins.map((w) => [w.slot, w]));
  const cues: Array<{ start: number; end: number; text: string }> = [];
  for (const f of project.files) {
    if (!f.dialogue || f.dialogue.adopted === false) continue;
    const win = winBySlot.get(f.dialogue.slot);
    if (!win) continue;
    const startMs = Math.round(((win.start + f.dialogue.offsetFrames) / fps) * 1000);
    const durationMs = Math.max(200, Math.round(f.dialogue.durationSeconds * 1000));
    const text = subs?.corrections?.[f.slot] ?? f.dialogue.text;
    if (text.trim()) {
      cues.push({ start: startMs, end: startMs + durationMs, text: text.trim() });
    }
  }
  cues.sort((a, b) => a.start - b.start);
  return serializeSubtitles(cues);
}

export async function searchWorkspaceMedia(
  db: AppDatabase,
  actor: VideoActor,
  input: { query?: string; kind?: 'image' | 'video' | 'audio'; limit?: number },
) {
  const [wsRows, assetRows] = await Promise.all([
    db
      .select({
        itemId: memberWorkspaceItems.id,
        title: memberWorkspaceItems.title,
        itemType: memberWorkspaceItems.itemType,
        visibility: memberWorkspaceItems.visibility,
        ownerRoleKey: memberWorkspaceItems.ownerRoleKey,
        ownerUserId: memberWorkspaceItems.ownerUserId,
        fileId: memberWorkspaceFiles.id,
        filename: memberWorkspaceFiles.filename,
        mimeType: memberWorkspaceFiles.mimeType,
        sizeBytes: memberWorkspaceFiles.sizeBytes,
        sha256: memberWorkspaceFiles.sha256,
        createdAt: memberWorkspaceFiles.createdAt,
      })
      .from(memberWorkspaceFiles)
      .innerJoin(memberWorkspaceItems, eq(memberWorkspaceFiles.itemId, memberWorkspaceItems.id))
      .where(
        and(
          eq(memberWorkspaceFiles.enterpriseId, actor.enterpriseId),
          or(
            inArray(memberWorkspaceItems.visibility, ['enterprise', 'shared']),
            eq(memberWorkspaceItems.ownerUserId, actor.userId),
            eq(memberWorkspaceItems.createdByUserId, actor.userId),
          ),
        ),
      )
      .orderBy(desc(memberWorkspaceFiles.createdAt))
      .limit(200),
    db
      .select({
        id: campaignAssets.id,
        campaignTitle: campaigns.title,
        prompt: campaignAssets.prompt,
        mimeType: campaignAssets.mimeType,
        sizeBytes: campaignAssets.sizeBytes,
        sha256: campaignAssets.sha256,
        createdAt: campaignAssets.createdAt,
      })
      .from(campaignAssets)
      .leftJoin(campaigns, eq(campaignAssets.campaignId, campaigns.id))
      .where(eq(campaignAssets.enterpriseId, actor.enterpriseId))
      .orderBy(desc(campaignAssets.createdAt))
      .limit(100),
  ]);

  const seenSha = new Set<string>();
  const combined: Array<{
    workspaceItemId: string;
    fileId: string;
    title: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    ownerRoleKey: string | null;
    visibility: string;
    createdAt: string;
    sortMs: number;
  }> = [];

  for (const r of wsRows) {
    if (r.sha256) seenSha.add(r.sha256);
    combined.push({
      workspaceItemId: r.itemId,
      fileId: r.fileId,
      title: r.title,
      filename: r.filename,
      mimeType: r.mimeType,
      sizeBytes: r.sizeBytes,
      sha256: r.sha256,
      ownerRoleKey: r.ownerRoleKey,
      visibility: r.visibility,
      createdAt: r.createdAt.toISOString(),
      sortMs: r.createdAt.getTime(),
    });
  }

  for (const a of assetRows) {
    if (a.sha256 && seenSha.has(a.sha256)) continue;
    if (a.sha256) seenSha.add(a.sha256);
    const ext =
      a.mimeType === 'image/jpeg'
        ? 'jpg'
        : a.mimeType === 'image/webp'
          ? 'webp'
          : a.mimeType === 'video/mp4'
            ? 'mp4'
            : 'png';
    const promptPrefix = (a.prompt ?? '')
      .replace(/[^\w\-\u4e00-\u9fa5]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24);
    combined.push({
      workspaceItemId: `campaign-asset:${a.id}`,
      fileId: a.id,
      title: a.campaignTitle ? `${a.campaignTitle} · 活动素材` : 'AI 生成素材',
      filename: `${promptPrefix || 'asset'}-${a.id.slice(0, 6)}.${ext}`,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      sha256: a.sha256,
      ownerRoleKey: 'role_a04',
      visibility: 'enterprise',
      createdAt: a.createdAt.toISOString(),
      sortMs: a.createdAt.getTime(),
    });
  }

  combined.sort((a, b) => b.sortMs - a.sortMs);

  const q = (input.query ?? '').trim().toLowerCase();
  const filtered = combined.filter((row) => {
    const mime = row.mimeType.toLowerCase();
    const isMedia = mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/');
    if (!isMedia) return false;
    if (input.kind === 'image' && !mime.startsWith('image/')) return false;
    if (input.kind === 'video' && !mime.startsWith('video/')) return false;
    if (input.kind === 'audio' && !mime.startsWith('audio/')) return false;
    if (!q) return true;
    return row.filename.toLowerCase().includes(q) || row.title.toLowerCase().includes(q);
  });

  return filtered.slice(0, Math.min(50, Math.max(1, input.limit ?? 30))).map(({ sortMs: _, ...rest }) => rest);
}

async function resolveCampaignAssetFileRef(
  db: AppDatabase,
  enterpriseId: string,
  assetId: string,
): Promise<Omit<VideoProjectFile, 'slot'> | null> {
  const [asset] = await db
    .select({
      id: campaignAssets.id,
      prompt: campaignAssets.prompt,
      mimeType: campaignAssets.mimeType,
      sizeBytes: campaignAssets.sizeBytes,
      sha256: campaignAssets.sha256,
    })
    .from(campaignAssets)
    .where(and(eq(campaignAssets.id, assetId), eq(campaignAssets.enterpriseId, enterpriseId)))
    .limit(1);
  if (!asset) return null;
  const ext =
    asset.mimeType === 'image/jpeg'
      ? 'jpg'
      : asset.mimeType === 'image/webp'
        ? 'webp'
        : asset.mimeType === 'video/mp4'
          ? 'mp4'
          : 'png';
  const promptPrefix = (asset.prompt ?? '')
    .replace(/[^\w\-\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return {
    workspaceItemId: `campaign-asset:${asset.id}`,
    fileId: asset.id,
    name: `${promptPrefix || 'asset'}-${asset.id.slice(0, 6)}.${ext}`,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    sha256: asset.sha256,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveWorkspaceFileRef(
  db: AppDatabase,
  actor: VideoActor,
  workspaceItemId?: string | null,
  fileId?: string | null,
  campaignAssetId?: string | null,
): Promise<Omit<VideoProjectFile, 'slot'>> {
  const directAssetId =
    campaignAssetId?.trim() ||
    (workspaceItemId?.startsWith('campaign-asset:')
      ? workspaceItemId.slice('campaign-asset:'.length).trim()
      : null);
  if (directAssetId && UUID_RE.test(directAssetId)) {
    const assetRef = await resolveCampaignAssetFileRef(db, actor.enterpriseId, directAssetId);
    if (assetRef) return assetRef;
  }

  if (workspaceItemId && UUID_RE.test(workspaceItemId)) {
    const rows = await db
      .select({
        itemId: memberWorkspaceItems.id,
        visibility: memberWorkspaceItems.visibility,
        ownerUserId: memberWorkspaceItems.ownerUserId,
        createdByUserId: memberWorkspaceItems.createdByUserId,
        fileId: memberWorkspaceFiles.id,
        filename: memberWorkspaceFiles.filename,
        mimeType: memberWorkspaceFiles.mimeType,
        sizeBytes: memberWorkspaceFiles.sizeBytes,
        sha256: memberWorkspaceFiles.sha256,
      })
      .from(memberWorkspaceFiles)
      .innerJoin(memberWorkspaceItems, eq(memberWorkspaceFiles.itemId, memberWorkspaceItems.id))
      .where(
        and(
          eq(memberWorkspaceFiles.enterpriseId, actor.enterpriseId),
          eq(memberWorkspaceFiles.itemId, workspaceItemId),
          ...(fileId && UUID_RE.test(fileId) ? [eq(memberWorkspaceFiles.id, fileId)] : []),
        ),
      )
      .orderBy(desc(memberWorkspaceFiles.createdAt))
      .limit(1);
    const f = rows[0];
    if (f) {
      if (
        f.visibility === 'private' &&
        f.ownerUserId !== actor.userId &&
        f.createdByUserId !== actor.userId
      ) {
        throw new DomainError('FORBIDDEN', '无权使用其他成员的私有素材', { operation: 'video.media.resolve' });
      }
      return {
        workspaceItemId: f.itemId,
        fileId: f.fileId,
        name: f.filename,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        sha256: f.sha256,
      };
    }
  }

  // Fallback: allow resolving an existing campaign asset by fileId or workspaceItemId.
  const fallbackAssetId = [fileId, workspaceItemId].find((v): v is string => Boolean(v && UUID_RE.test(v)));
  if (fallbackAssetId) {
    const assetRef = await resolveCampaignAssetFileRef(db, actor.enterpriseId, fallbackAssetId);
    if (assetRef) return assetRef;
  }

  throw new DomainError('NOT_FOUND', '所选工作空间素材文件不存在', { operation: 'video.media.resolve' });
}

export async function addWorkspaceCandidate(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
  input: { shotId: string; workspaceItemId: string; fileId?: string | null; expectedRevision?: number },
): Promise<HydratedVideoProject> {
  assertCanWriteVideo(actor, 'video.candidate.add');
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.candidate.add');
  assertRevisionMatches(row.revision, input.expectedRevision, 'video.candidate.add');
  const ref = await resolveWorkspaceFileRef(db, actor, input.workspaceItemId, input.fileId);
  const plan = row.planJson as unknown as VideoPlanData;
  const shot = plan.shots.find((s) => s.id === input.shotId || s.slot === input.shotId);
  if (!shot) {
    throw new DomainError('NOT_FOUND', `分镜镜头 ${input.shotId} 不存在`, { operation: 'video.candidate.add' });
  }
  await db.insert(videoShotCandidates).values({
    enterpriseId: actor.enterpriseId,
    projectId,
    shotId: shot.id,
    baseRevision: row.revision,
    kind: 'workspace',
    workspaceItemId: ref.workspaceItemId,
    fileJson: { slot: shot.slot, ...ref },
    createdByUserId: actor.userId,
  });
  return hydrateVideoProject(db, actor, projectId);
}

export async function undoShotAdoption(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
  shotId: string,
  expectedRevision?: number,
): Promise<HydratedVideoProject> {
  assertCanWriteVideo(actor, 'video.adoption.undo');
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.adoption.undo');
  assertRevisionMatches(row.revision, expectedRevision, 'video.adoption.undo');
  const plan = row.planJson as unknown as VideoPlanData;
  const shot = plan.shots.find((s) => s.id === shotId || s.slot === shotId);
  if (!shot) throw new DomainError('NOT_FOUND', '镜头不存在', { operation: 'video.adoption.undo' });

  const [adoption] = await db
    .select()
    .from(videoShotAdoptions)
    .where(
      and(
        eq(videoShotAdoptions.projectId, projectId),
        eq(videoShotAdoptions.shotId, shot.id),
        isNull(videoShotAdoptions.closedRevision),
      ),
    )
    .orderBy(desc(videoShotAdoptions.revision))
    .limit(1);
  if (!adoption) {
    throw new DomainError('CONFLICT', '当前镜头没有可撤销的采用记录', { operation: 'video.adoption.undo' });
  }
  const files = structuredClone((row.filesJson as unknown as VideoProjectFile[]) ?? []).filter(
    (f) => f.slot !== shot.slot,
  );
  if (adoption.previousFileJson) {
    files.push(adoption.previousFileJson as unknown as VideoProjectFile);
  }
  const nextRev = row.revision + 1;
  await db.transaction(async (tx) => {
    await tx
      .update(videoShotAdoptions)
      .set({ closedRevision: nextRev, closedReason: 'undone' })
      .where(eq(videoShotAdoptions.id, adoption.id));
    await tx
      .update(videoProjects)
      .set({
        filesJson: files as unknown as Array<Record<string, unknown>>,
        revision: nextRev,
        updatedAt: new Date(),
      })
      .where(and(eq(videoProjects.id, projectId), eq(videoProjects.enterpriseId, actor.enterpriseId)));
  });
  return hydrateVideoProject(db, actor, projectId);
}

export async function readDialogueWaveform(
  db: AppDatabase,
  storage: StorageService,
  actor: VideoActor,
  projectId: string,
  input: { key: string; range?: { startMs: number; endMs: number } },
) {
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.waveform');
  const files = (row.filesJson as unknown as VideoProjectFile[]) ?? [];
  const target = files.find((f) => f.slot === input.key);
  if (!target || !target.dialogue) {
    throw new DomainError('NOT_FOUND', '未找到对应的对白录音', { operation: 'video.waveform' });
  }
  const fileRec = await resolveVideoMediaObject(db, actor.enterpriseId, target.fileId);
  if (!fileRec) {
    throw new DomainError('NOT_FOUND', '录音文件已不存在', { operation: 'video.waveform' });
  }
  const { buffer } = await storage.getObjectBuffer(fileRec.objectKey);
  if (input.range && !validWaveRange(input.range, target.dialogue.durationSeconds)) {
    throw new DomainError('VALIDATION_ERROR', '波形时间范围超出录音长度', { operation: 'video.waveform' });
  }
  const peaks = waveformPeaks(new Uint8Array(buffer), input.range);
  return {
    key: target.slot,
    durationSeconds: target.dialogue.durationSeconds,
    range: input.range ?? null,
    peaks,
  };
}

export async function queryBoxSelection(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
  range: { fromFrame: number; toFrame: number },
) {
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.selection');
  const plan = row.planJson as unknown as VideoPlanData;
  const timeline = (row.timelineJson as unknown as VideoTimelineData | null) ?? buildDefaultTimeline(plan);
  const files = (row.filesJson as unknown as VideoProjectFile[]) ?? [];
  const wins = shotWindows(timeline, plan).map((w) => ({ slot: w.slot, start: w.start, end: w.end }));
  const dialogueFiles = files
    .filter((f) => Boolean(f.dialogue && f.dialogue.adopted !== false))
    .map((f) => ({ slot: f.slot, dialogue: f.dialogue! }));
  return {
    keys: selectedKeys(dialogueFiles, wins, timeline.fps || 24, range),
  };
}

async function computeEditedState(
  db: AppDatabase,
  actor: VideoActor,
  row: typeof videoProjects.$inferSelect,
  patch: WorkbenchEditPatch,
) {
  const plan = row.planJson as unknown as VideoPlanData;
  const fps = plan.fps || 24;
  let files = structuredClone((row.filesJson as unknown as VideoProjectFile[]) ?? []);
  let timeline = structuredClone((row.timelineJson as unknown as VideoTimelineData | null) ?? buildDefaultTimeline(plan));
  let audioSettings: VideoAudioSettings = structuredClone(
    (row.audioSettingsJson as unknown as VideoAudioSettings | null) ?? {
      mix: null,
      subtitles: { enabled: false, corrections: {} },
    },
  );
  let cast = structuredClone((row.castJson as unknown as VideoCastEntry[]) ?? []);
  const summary: string[] = [];
  const adoptedChanges: Array<{ shotId: string; prev: VideoProjectFile | null; next: VideoProjectFile }> = [];

  // 1. Adopt candidates
  if (patch.adopt && patch.adopt.length > 0) {
    for (const req of patch.adopt) {
      const shot = plan.shots.find((s) => s.slot === req.slot || s.id === req.slot);
      if (!shot) throw new DomainError('NOT_FOUND', `镜头 ${req.slot} 不存在`, { operation: 'video.edit.adopt' });
      const [cand] = await db
        .select()
        .from(videoShotCandidates)
        .where(
          and(
            eq(videoShotCandidates.id, req.candidateId),
            eq(videoShotCandidates.projectId, row.id),
            eq(videoShotCandidates.enterpriseId, actor.enterpriseId),
          ),
        );
      if (!cand || !cand.fileJson) {
        throw new DomainError('NOT_FOUND', `候选 ${req.candidateId} 不存在或无可用文件`, { operation: 'video.edit.adopt' });
      }
      const nextFile: VideoProjectFile = { ...(cand.fileJson as unknown as VideoProjectFile), slot: shot.slot };
      const prev = files.find((f) => f.slot === shot.slot) ?? null;
      files = files.filter((f) => f.slot !== shot.slot);
      files.push(nextFile);
      adoptedChanges.push({ shotId: shot.id, prev, next: nextFile });
      summary.push(`采用 ${shot.slot} 候选画面`);
    }
  }

  // 2. Direct file selections (S01.., audio, music)
  if (patch.select && patch.select.length > 0) {
    for (const sel of patch.select) {
      if (sel.workspaceItemId === null && !sel.campaignAssetId && !sel.fileId) {
        files = files.filter((f) => f.slot !== sel.slot);
        summary.push(`移除 ${sel.slot} 素材`);
      } else {
        const ref = await resolveWorkspaceFileRef(
          db,
          actor,
          sel.workspaceItemId,
          sel.fileId,
          sel.campaignAssetId,
        );
        files = files.filter((f) => f.slot !== sel.slot);
        files.push({ slot: sel.slot, ...ref });
        summary.push(`选定 ${sel.slot} 素材：${ref.name}`);
      }
    }
  }

  // 3. Reorder shots
  if (patch.order && patch.order.length > 0) {
    const bySlot = new Map(plan.shots.map((s) => [s.slot, s]));
    if (patch.order.length !== plan.shots.length || new Set(patch.order).size !== plan.shots.length) {
      throw new DomainError('VALIDATION_ERROR', '调序必须包含全部原稿镜头且不能重复', { operation: 'video.edit.order' });
    }
    const clipById = new Map(timeline.clips.map((c) => [c.shotId, c]));
    timeline.clips = patch.order.map((slot) => {
      const shot = bySlot.get(slot);
      if (!shot) throw new DomainError('VALIDATION_ERROR', `未知镜号 ${slot}`, { operation: 'video.edit.order' });
      const existing = clipById.get(shot.id);
      return existing ?? { shotId: shot.id, inFrame: 0, outFrame: shot.frames };
    });
    summary.push(`重排镜头顺序：${patch.order.join(' → ')}`);
  }

  // 4. Trim shots
  if (patch.trim && patch.trim.length > 0) {
    const shotBySlot = new Map(plan.shots.map((s) => [s.slot, s]));
    for (const t of patch.trim) {
      const shot = shotBySlot.get(t.slot);
      if (!shot) throw new DomainError('VALIDATION_ERROR', `未知镜号 ${t.slot}`, { operation: 'video.edit.trim' });
      const clip = timeline.clips.find((c) => c.shotId === shot.id);
      if (!clip) continue;
      const nextIn =
        t.inFrame !== undefined
          ? t.inFrame
          : t.startSeconds !== undefined
            ? clip.inFrame + Math.round(t.startSeconds * fps)
            : clip.inFrame;
      const nextOut =
        t.outFrame !== undefined
          ? t.outFrame
          : t.endSeconds !== undefined
            ? clip.outFrame - Math.round(t.endSeconds * fps)
            : clip.outFrame;
      const isSourceVideo = t.sourceVideo !== undefined ? Boolean(t.sourceVideo) : Boolean(clip.sourceVideo);
      if (nextIn < 0 || (!isSourceVideo && nextOut > shot.frames) || nextOut <= nextIn) {
        throw new DomainError('VALIDATION_ERROR', `${t.slot} 裁剪区间越界或为空（[${nextIn}, ${nextOut}) / ${shot.frames} 帧）`, {
          operation: 'video.edit.trim',
        });
      }
      clip.inFrame = nextIn;
      clip.outFrame = nextOut;
      if (t.sourceVideo !== undefined) {
        if (t.sourceVideo) clip.sourceVideo = true;
        else delete clip.sourceVideo;
      }
      if (t.keepAudio !== undefined) {
        if (t.keepAudio && clip.sourceVideo) clip.keepAudio = true;
        else delete clip.keepAudio;
      }
      summary.push(`裁剪 ${t.slot} 为 ${nextIn}–${nextOut} 帧`);
    }
  }

  // 4b. Overlay / PiP layers
  if (patch.layers !== undefined) {
    if (patch.layers === null || patch.layers.length === 0) {
      delete timeline.layers;
      summary.push('清空画中画叠加图层');
    } else {
      const validSlots = new Set(plan.shots.map((s) => s.slot));
      for (const layer of patch.layers) {
        if (!validSlots.has(layer.slot) || !validSlots.has(layer.sourceSlot)) {
          throw new DomainError('VALIDATION_ERROR', '画中画图层只能引用本稿镜头槽位', {
            operation: 'video.edit.layers',
          });
        }
        if (layer.startFrame < 0 || layer.endFrame <= layer.startFrame || !layer.keys?.length) {
          throw new DomainError('VALIDATION_ERROR', `${layer.slot} 画中画区间或关键帧不合法`, {
            operation: 'video.edit.layers',
          });
        }
      }
      timeline.layers = structuredClone(patch.layers);
      summary.push(`更新画中画/叠加图层（${patch.layers.length} 个）`);
    }
  }

  // 4c. Fade transitions between shots
  if (patch.transition !== undefined) {
    if (patch.transition === null) {
      delete timeline.transition;
      summary.push('关闭镜头转场');
    } else {
      const { color, frames } = patch.transition;
      if ((color !== 'black' && color !== 'white') || !Number.isInteger(frames) || frames < 2 || frames > 48) {
        throw new DomainError('VALIDATION_ERROR', '转场需选择淡黑或淡白，帧数在 2–48 之间', {
          operation: 'video.edit.transition',
        });
      }
      if (timeline.clips.length < 2) {
        throw new DomainError('VALIDATION_ERROR', '至少需要 2 个镜头才能启用转场', {
          operation: 'video.edit.transition',
        });
      }
      timeline.transition = { color, frames };
      summary.push(`启用${color === 'white' ? '淡白' : '淡黑'}转场（${frames} 帧）`);
    }
  }

  // 5. Fit shots to dialogue durations
  if (patch.fitDialogue) {
    const dialogueFiles = files
      .filter((f) => Boolean(f.dialogue && f.dialogue.adopted !== false))
      .map((f) => ({ slot: f.slot, dialogue: f.dialogue! }));
    const fitted = fitDialogue(dialogueFiles, plan.shots, timeline.clips, {
      fps,
      tailFrames: patch.fitDialogue.tailFrames,
      allowUnchanged: true,
    });
    if (fitted.problem || !fitted.clips) {
      throw new DomainError('VALIDATION_ERROR', fitted.problem || '按对白时长剪辑失败', { operation: 'video.edit.fit' });
    }
    timeline.clips = fitted.clips;
    summary.push(`按对白时长剪辑镜尾（留白 ${patch.fitDialogue.tailFrames} 帧）`);
  }

  // 6. Dialogue edits (array, multi-select move, align, or separate)
  if (patch.dialogue) {
    const wins = shotWindows(timeline, plan);
    const lengths = shotLengthsMap(timeline, plan);
    if (Array.isArray(patch.dialogue)) {
      const anchors = dialogueAnchors(
        files.filter((f) => Boolean(f.dialogue)).map((f) => ({ slot: f.slot, dialogue: f.dialogue! })),
        lengths,
        fps,
      );
      for (const item of patch.dialogue) {
        const key = item.key ?? files.find((f) => f.dialogue?.slot === item.slot)?.slot;
        const target = files.find((f) => f.slot === key && f.dialogue);
        if (!target || !target.dialogue) {
          throw new DomainError('NOT_FOUND', `未找到 ${item.slot} 的对白录音`, { operation: 'video.edit.dialogue' });
        }
        if (item.remove) {
          files = files.filter((f) => f.slot !== target.slot);
          summary.push(`移除对白 ${target.slot}`);
          continue;
        }
        if (item.targetSlot) target.dialogue.slot = item.targetSlot;
        target.dialogue.adopted = true;
        if (item.snap) {
          const snapped = anchors.get(target.slot)?.[item.snap];
          if (snapped !== undefined) target.dialogue.offsetFrames = snapped;
        } else if (item.offsetFrames !== undefined) {
          target.dialogue.offsetFrames = Math.max(0, Math.round(item.offsetFrames));
        } else if (item.offsetSeconds !== undefined) {
          target.dialogue.offsetFrames = Math.max(0, Math.round(item.offsetSeconds * fps));
        }
        if (item.clip !== undefined) {
          target.dialogue.clip = item.clip === null ? undefined : (item.clip as unknown as VideoProjectFile['dialogue'] extends infer D ? D extends { clip?: infer C } ? C : never : never);
        }
        summary.push(`更新对白 ${target.slot}（${target.dialogue.slot} @ ${target.dialogue.offsetFrames} 帧）`);
      }
    } else if ('keys' in patch.dialogue) {
      const moved = shiftDialogue(
        files.filter((f) => Boolean(f.dialogue)).map((f) => ({ slot: f.slot, dialogue: f.dialogue! })),
        wins.map((w) => ({ slot: w.slot, start: w.start, end: w.end })),
        fps,
        patch.dialogue,
        'move',
      );
      if (moved.problem || !moved.positions) {
        throw new DomainError('VALIDATION_ERROR', moved.problem || '跨镜移动对白失败', { operation: 'video.edit.dialogue' });
      }
      for (const pos of moved.positions) {
        const f = files.find((x) => x.slot === pos.key && x.dialogue);
        if (f?.dialogue) {
          f.dialogue.slot = pos.targetSlot;
          f.dialogue.offsetFrames = pos.offsetFrames;
        }
      }
      summary.push(`跨镜移动 ${moved.positions.length} 句对白至 ${patch.dialogue.targetSlot}`);
    } else if ('align' in patch.dialogue) {
      const aligned = layoutDialogue(
        files.filter((f) => Boolean(f.dialogue)).map((f) => ({ slot: f.slot, dialogue: f.dialogue! })),
        lengths,
        fps,
        patch.dialogue,
      );
      if (aligned.problem || !aligned.offsets) {
        throw new DomainError('VALIDATION_ERROR', aligned.problem || '全片对白编排失败', { operation: 'video.edit.align' });
      }
      for (const [k, offset] of aligned.offsets) {
        const f = files.find((x) => x.slot === k && x.dialogue);
        if (f?.dialogue) f.dialogue.offsetFrames = offset;
      }
      summary.push(`全片对白按「${patch.dialogue.align === 'start' ? '靠前' : '靠后'}」编排`);
    } else if ('separate' in patch.dialogue) {
      const sepInput = patch.dialogue.separate;
      const target = files.find((f) => f.slot === sepInput.key && f.dialogue);
      if (!target || !target.dialogue) {
        throw new DomainError('NOT_FOUND', '未找到要分离的对白录音', { operation: 'video.edit.separate' });
      }
      const newKey = `dlg_${randomUUID().slice(0, 8)}`;
      const res = separateDialogue(
        { ...target, dialogue: target.dialogue },
        audioSettings.subtitles ?? { enabled: true, corrections: {} },
        sepInput,
        newKey,
      );
      if (res.problem || !res.left || !res.right) {
        throw new DomainError('VALIDATION_ERROR', res.problem || '对白分离失败', { operation: 'video.edit.separate' });
      }
      files = files.filter((f) => f.slot !== target.slot);
      files.push({ ...target, ...res.left }, { ...target, ...res.right, slot: newKey });
      if (res.subtitles) {
        audioSettings.subtitles = { ...(audioSettings.subtitles ?? { enabled: true, corrections: {} }), ...res.subtitles };
      }
      summary.push(`分离对白 ${target.slot} → ${newKey}（${sepInput.targetSlot}）`);
    }
  }

  // 7. Mix & 3-track volume keyframes
  if (patch.mix !== undefined) {
    if (patch.mix === null) {
      audioSettings.mix = null;
      summary.push('关闭多轨混音');
    } else {
      const prevMix = audioSettings.mix ?? {
        originalPercent: 100,
        dialoguePercent: 100,
        musicPercent: 100,
      };
      const nextMix = { ...prevMix, ...patch.mix } as typeof prevMix & { musicSnapSlot?: string };
      const filmFrames = timeline.clips.reduce((acc, c) => acc + Math.max(1, c.outFrame - c.inFrame), 0);
      const filmMs = Math.round((filmFrames / fps) * 1000);
      if (nextMix.musicSnapSlot) {
        const win = shotWindows(timeline, plan).find((w) => w.slot === nextMix.musicSnapSlot);
        if (win) nextMix.musicOffsetMs = musicAnchor(win.start, fps);
        delete nextMix.musicSnapSlot;
      }
      if (nextMix.keyframes) {
        const kfProblem = gainProblem(nextMix.keyframes, filmMs);
        if (kfProblem) {
          throw new DomainError('VALIDATION_ERROR', kfProblem, { operation: 'video.edit.mix' });
        }
      }
      const winCheck = musicWindow(nextMix, filmMs);
      if (winCheck.problem) {
        throw new DomainError('VALIDATION_ERROR', winCheck.problem, { operation: 'video.edit.mix' });
      }
      audioSettings.mix = nextMix;
      summary.push('更新三轨混音设置');
    }
  }

  // 8. Subtitles & character timing & style
  if (patch.subtitles) {
    const subs = audioSettings.subtitles ?? { enabled: false, corrections: {} };
    if (patch.subtitles.enabled !== undefined) subs.enabled = patch.subtitles.enabled;
    if (patch.subtitles.style !== undefined) {
      if (patch.subtitles.style === null) {
        delete subs.style;
      } else {
        if (!validCaptionStyle(patch.subtitles.style)) {
          throw new DomainError('VALIDATION_ERROR', '字幕样式参数不合法', { operation: 'video.edit.subtitles' });
        }
        subs.style = patch.subtitles.style;
      }
    }
    if (patch.subtitles.original !== undefined) {
      subs.original = patch.subtitles.original === null ? undefined : patch.subtitles.original;
    }
    if (patch.subtitles.changes) {
      subs.characterMs = subs.characterMs ?? {};
      subs.characterEndMs = subs.characterEndMs ?? {};
      for (const ch of patch.subtitles.changes) {
        if (ch.text === null) delete subs.corrections[ch.key];
        else if (typeof ch.text === 'string') subs.corrections[ch.key] = ch.text;

        if (ch.characterMs === null) {
          delete subs.characterMs[ch.key];
          delete subs.characterEndMs[ch.key];
        } else if (ch.characterMs === 'even') {
          const dlg = files.find((f) => f.slot === ch.key)?.dialogue;
          const txt = subs.corrections[ch.key] ?? dlg?.text ?? '';
          const durMs = Math.max(200, Math.round((dlg?.durationSeconds ?? 1) * 1000));
          subs.characterMs[ch.key] = evenCaptionMs(txt, durMs);
        } else if (Array.isArray(ch.characterMs)) {
          subs.characterMs[ch.key] = ch.characterMs;
          if (Array.isArray(ch.characterEndMs)) subs.characterEndMs[ch.key] = ch.characterEndMs;
        }
      }
    }
    audioSettings.subtitles = subs;
    summary.push('更新字幕与样式设置');
  }

  // 9. Role voice cast bindings
  if (patch.cast?.changes) {
    for (const ch of patch.cast.changes) {
      if (ch.remove) {
        cast = cast.filter((c) => c.speaker !== ch.speaker);
        summary.push(`解除「${ch.speaker}」音色绑定`);
        continue;
      }
      const source = ch.key ? files.find((f) => f.slot === ch.key)?.dialogue : undefined;
      const modelId = ch.modelId ?? source?.modelId ?? 'macos-speech';
      const voiceId = ch.voiceId ?? source?.voiceId ?? 'Tingting';
      cast = cast.filter((c) => c.speaker !== ch.speaker);
      cast.push({ speaker: ch.speaker, modelId, voiceId, sourceKey: ch.key });
      summary.push(`绑定「${ch.speaker}」音色：${voiceId}`);
    }
  }

  // 10. Rhythm sequence plan (copy + pace + titles)
  if (patch.sequence) {
    if (patch.sequence.copy) {
      const { keys, targetSlot, offsetFrames } = patch.sequence.copy;
      for (let i = 0; i < keys.length; i += 1) {
        const src = files.find((f) => f.slot === keys[i] && f.dialogue);
        if (!src || !src.dialogue) continue;
        const copyKey = `dlg_cp_${randomUUID().slice(0, 6)}`;
        files.push({
          ...src,
          slot: copyKey,
          dialogue: { ...structuredClone(src.dialogue), slot: targetSlot, offsetFrames: Math.max(0, offsetFrames + i * 6) },
        });
      }
      summary.push(`复制 ${keys.length} 句对白至 ${targetSlot}`);
    }
    if (patch.sequence.pace) {
      const { maxGapFrames, tailFrames } = patch.sequence.pace;
      const dialogueFiles = files
        .filter((f) => Boolean(f.dialogue))
        .map((f) => ({ slot: f.slot, dialogue: f.dialogue! }));
      const bySlot = new Map<string, typeof dialogueFiles>();
      for (const df of dialogueFiles) {
        const list = bySlot.get(df.dialogue.slot) ?? [];
        list.push(df);
        bySlot.set(df.dialogue.slot, list);
      }
      for (const [, list] of bySlot) {
        list.sort((a, b) => a.dialogue.offsetFrames - b.dialogue.offsetFrames);
        let cursor = list[0]?.dialogue.offsetFrames ?? 0;
        for (const item of list) {
          if (item.dialogue.offsetFrames > cursor + maxGapFrames) {
            item.dialogue.offsetFrames = cursor + maxGapFrames;
          }
          cursor = item.dialogue.offsetFrames + Math.ceil(item.dialogue.durationSeconds * fps);
        }
      }
      if (dialogueFiles.length > 0) {
        const fitted = fitDialogue(dialogueFiles, plan.shots, timeline.clips, {
          fps,
          tailFrames,
          allowUnchanged: true,
        });
        if (!fitted.problem && fitted.clips) timeline.clips = fitted.clips;
      }
      summary.push(`节奏压缩：句间≤${maxGapFrames}帧，镜尾留${tailFrames}帧`);
    }
    if (patch.sequence.titles) {
      const { preset, motion, keyword } = patch.sequence.titles;
      const color = preset === 'headline' ? 'gold' : preset === 'mint' ? 'mint' : 'white';
      const size = preset === 'headline' ? 'large' : 'medium';
      const subs = audioSettings.subtitles ?? { enabled: true, corrections: {} };
      subs.enabled = true;
      subs.style = { position: 'bottom', size, color, ...(motion ? { motion } : {}), ...(keyword ? { keyword } : {}) };
      audioSettings.subtitles = subs;
      summary.push(`套用字幕模板：${preset}`);
    }
  }

  return { files, timeline, audioSettings, cast, summary, adoptedChanges };
}

export async function previewWorkbenchEdit(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
  input: { expectedRevision: number; patch: WorkbenchEditPatch; roomId?: string | null },
) {
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.workbench.preview');
  assertRevisionMatches(row.revision, input.expectedRevision, 'video.workbench.preview');
  const computed = await computeEditedState(db, actor, row, input.patch);
  const [saved] = await db
    .insert(videoWorkbenchPreviews)
    .values({
      enterpriseId: actor.enterpriseId,
      projectId,
      roomId: input.roomId ?? row.roomId,
      userId: actor.userId,
      baseRevision: row.revision,
      operationKind: input.patch.sequence ? 'sequence' : 'edit',
      payloadJson: input.patch as unknown as Record<string, unknown>,
      summaryJson: { steps: computed.summary, durationFrames: computed.timeline.clips.reduce((a, c) => a + Math.max(1, c.outFrame - c.inFrame), 0) },
    })
    .returning();
  return {
    previewId: saved?.id ?? null,
    baseRevision: row.revision,
    summary: computed.summary,
    timeline: computed.timeline,
    audioSettings: computed.audioSettings,
  };
}

export async function applyWorkbenchEdit(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
  input: { expectedRevision: number; patch?: WorkbenchEditPatch; previewId?: string; label?: string },
): Promise<{ project: HydratedVideoProject; summary: string[] }> {
  assertCanWriteVideo(actor, 'video.workbench.edit');
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.workbench.edit');
  assertRevisionMatches(row.revision, input.expectedRevision, 'video.workbench.edit');

  let patch = input.patch;
  let previewRowId: string | null = null;
  if (!patch) {
    const [latestPreview] = await db
      .select()
      .from(videoWorkbenchPreviews)
      .where(
        and(
          eq(videoWorkbenchPreviews.projectId, projectId),
          eq(videoWorkbenchPreviews.userId, actor.userId),
          eq(videoWorkbenchPreviews.baseRevision, row.revision),
          isNull(videoWorkbenchPreviews.consumedAt),
          ...(input.previewId ? [eq(videoWorkbenchPreviews.id, input.previewId)] : []),
        ),
      )
      .orderBy(desc(videoWorkbenchPreviews.createdAt))
      .limit(1);
    if (!latestPreview) {
      throw new DomainError('CONFLICT', '未找到可应用的当前修订预览，请重新预览后再试', {
        operation: 'video.workbench.apply',
      });
    }
    patch = latestPreview.payloadJson as unknown as WorkbenchEditPatch;
    previewRowId = latestPreview.id;
  }

  // Handle history undo/redo when invoked via sequence.history
  if (patch.sequence?.history === 'undo') {
    const undone = await undoWorkbenchGroup(db, actor, projectId, row.revision);
    return { project: undone, summary: ['已撤销上一步时间线编辑'] };
  }
  if (patch.sequence?.history === 'redo') {
    const redone = await redoWorkbenchGroup(db, actor, projectId, row.revision);
    return { project: redone, summary: ['已重做时间线编辑'] };
  }

  const computed = await computeEditedState(db, actor, row, patch);
  const prevHistory = (row.editHistoryJson as unknown as VideoEditHistory) ?? { undo: [], redo: [] };
  const nextHistory: VideoEditHistory = {
    undo: [
      ...prevHistory.undo.slice(-24),
      {
        kind: patch.sequence ? 'sequence' : patch.fitDialogue ? 'fit' : patch.dialogue ? 'dialogue' : patch.mix !== undefined ? 'mix' : patch.subtitles ? 'subtitles' : patch.cast ? 'cast' : 'edit',
        label: input.label || computed.summary.join('；') || '工作台编辑',
        createdAt: new Date().toISOString(),
        snapshot: cloneSnapshot(row),
      },
    ],
    redo: [],
  };
  const nextRev = row.revision + 1;

  await db.transaction(async (tx) => {
    for (const ch of computed.adoptedChanges) {
      await tx
        .update(videoShotAdoptions)
        .set({ closedRevision: nextRev, closedReason: 'replaced' })
        .where(
          and(
            eq(videoShotAdoptions.projectId, projectId),
            eq(videoShotAdoptions.shotId, ch.shotId),
            isNull(videoShotAdoptions.closedRevision),
          ),
        );
      await tx.insert(videoShotAdoptions).values({
        enterpriseId: actor.enterpriseId,
        projectId,
        shotId: ch.shotId,
        revision: nextRev,
        previousFileJson: ch.prev as unknown as Record<string, unknown> | null,
        adoptedFileJson: ch.next as unknown as Record<string, unknown>,
      });
    }
    const updated = await tx
      .update(videoProjects)
      .set({
        filesJson: computed.files as unknown as Array<Record<string, unknown>>,
        timelineJson: computed.timeline as unknown as Record<string, unknown>,
        audioSettingsJson: computed.audioSettings as unknown as Record<string, unknown>,
        castJson: computed.cast as unknown as Array<Record<string, unknown>>,
        editHistoryJson: nextHistory as unknown as { undo: Array<Record<string, unknown>>; redo: Array<Record<string, unknown>> },
        revision: nextRev,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(videoProjects.id, projectId),
          eq(videoProjects.enterpriseId, actor.enterpriseId),
          eq(videoProjects.revision, row.revision),
        ),
      )
      .returning({ id: videoProjects.id });
    if (updated.length === 0) {
      throw new DomainError('CONFLICT', '项目已被其他成员同步修改，请刷新后重试', {
        operation: 'video.workbench.edit',
      });
    }
    if (previewRowId) {
      await tx
        .update(videoWorkbenchPreviews)
        .set({ consumedAt: new Date() })
        .where(eq(videoWorkbenchPreviews.id, previewRowId));
    }
  });

  const project = await hydrateVideoProject(db, actor, projectId);
  return { project, summary: computed.summary };
}

export async function undoWorkbenchGroup(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
  expectedRevision?: number,
): Promise<HydratedVideoProject> {
  assertCanWriteVideo(actor, 'video.workbench.undo');
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.workbench.undo');
  assertRevisionMatches(row.revision, expectedRevision, 'video.workbench.undo');
  const history = (row.editHistoryJson as unknown as VideoEditHistory) ?? { undo: [], redo: [] };
  const top = history.undo[history.undo.length - 1];
  if (!top) {
    throw new DomainError('CONFLICT', '当前没有可撤销的编辑步骤', { operation: 'video.workbench.undo' });
  }
  const nextHistory: VideoEditHistory = {
    undo: history.undo.slice(0, -1),
    redo: [
      ...history.redo.slice(-24),
      { kind: top.kind, label: top.label, createdAt: new Date().toISOString(), snapshot: cloneSnapshot(row) },
    ],
  };
  await db
    .update(videoProjects)
    .set({
      filesJson: top.snapshot.filesJson as unknown as Array<Record<string, unknown>>,
      timelineJson: top.snapshot.timelineJson as unknown as Record<string, unknown> | null,
      audioSettingsJson: top.snapshot.audioSettingsJson as unknown as Record<string, unknown> | null,
      castJson: top.snapshot.castJson as unknown as Array<Record<string, unknown>>,
      editHistoryJson: nextHistory as unknown as { undo: Array<Record<string, unknown>>; redo: Array<Record<string, unknown>> },
      revision: row.revision + 1,
      updatedAt: new Date(),
    })
    .where(and(eq(videoProjects.id, projectId), eq(videoProjects.enterpriseId, actor.enterpriseId)));
  return hydrateVideoProject(db, actor, projectId);
}

export async function redoWorkbenchGroup(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
  expectedRevision?: number,
): Promise<HydratedVideoProject> {
  assertCanWriteVideo(actor, 'video.workbench.redo');
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.workbench.redo');
  assertRevisionMatches(row.revision, expectedRevision, 'video.workbench.redo');
  const history = (row.editHistoryJson as unknown as VideoEditHistory) ?? { undo: [], redo: [] };
  const top = history.redo[history.redo.length - 1];
  if (!top) {
    throw new DomainError('CONFLICT', '当前没有可重做的编辑步骤', { operation: 'video.workbench.redo' });
  }
  const nextHistory: VideoEditHistory = {
    undo: [
      ...history.undo.slice(-24),
      { kind: top.kind, label: top.label, createdAt: new Date().toISOString(), snapshot: cloneSnapshot(row) },
    ],
    redo: history.redo.slice(0, -1),
  };
  await db
    .update(videoProjects)
    .set({
      filesJson: top.snapshot.filesJson as unknown as Array<Record<string, unknown>>,
      timelineJson: top.snapshot.timelineJson as unknown as Record<string, unknown> | null,
      audioSettingsJson: top.snapshot.audioSettingsJson as unknown as Record<string, unknown> | null,
      castJson: top.snapshot.castJson as unknown as Array<Record<string, unknown>>,
      editHistoryJson: nextHistory as unknown as { undo: Array<Record<string, unknown>>; redo: Array<Record<string, unknown>> },
      revision: row.revision + 1,
      updatedAt: new Date(),
    })
    .where(and(eq(videoProjects.id, projectId), eq(videoProjects.enterpriseId, actor.enterpriseId)));
  return hydrateVideoProject(db, actor, projectId);
}
