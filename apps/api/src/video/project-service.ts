import { createHash, randomUUID } from 'node:crypto';
import { DomainError } from '@dofwd-company/contracts';
import {
  campaigns,
  videoProjects,
  videoRenderJobs,
  videoShotAdoptions,
  videoShotCandidates,
  videoSpeechRecords,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import {
  assertCanWriteVideo,
  assertRevisionMatches,
  requireVisibleVideoProject,
  type VideoActor,
} from './access.js';
import type { VideoStudioClient } from './studio-client.js';
import {
  buildDefaultTimeline,
  normalizeShots,
  type HydratedVideoProject,
  type VideoAudioSettings,
  type VideoCastEntry,
  type VideoEditHistory,
  type VideoPlanData,
  type VideoProjectFile,
  type VideoSpeechUsageSummary,
  type VideoTimelineData,
  type VideoTranscriptEntry,
} from './types.js';

function computePlanHash(script: string, format: string, source: string, shots: Array<{ text: string; frames: number }>): string {
  return createHash('sha256')
    .update(JSON.stringify({ script, format, source, shots }))
    .digest('hex');
}

function defaultTitleFromScript(script: string, fallback = '未命名推广短视频'): string {
  const firstLine = script
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (!firstLine) return fallback;
  return firstLine.length > 36 ? `${firstLine.slice(0, 36)}…` : firstLine;
}

export function buildFallbackRulePlan(input: {
  script: string;
  format: 'landscape' | 'portrait';
  source: 'text' | 'library';
}): VideoPlanData {
  const fps = 24;
  const lines = input.script
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const rawLines = lines.length > 0 ? lines : ['产品核心场景展示'];
  const shots = rawLines.map((text, idx) => {
    const slot = `S${String(idx + 1).padStart(2, '0')}`;
    const secsMatch = /(?:【|\[)(\d+(?:\.\d+)?)\s*[s秒](?:】|\])/i.exec(text);
    const cleaned = text.replace(/(?:【|\[)(\d+(?:\.\d+)?)\s*[s秒](?:】|\])/gi, '').trim() || text;
    const spokenMatch = /口播[：:]\s*(.+)$/.exec(cleaned);
    const paceText = spokenMatch?.[1]?.trim() || cleaned;
    const seconds = secsMatch
      ? Math.min(30, Math.max(1, Number(secsMatch[1])))
      : Math.max(2, Math.min(10, Math.ceil(Array.from(paceText).length / 5)));
    return {
      id: `shot_${idx + 1}_${slot}`,
      slot,
      text: cleaned,
      frames: seconds * fps,
    };
  });
  return {
    planHash: computePlanHash(input.script, input.format, input.source, shots),
    script: input.script,
    format: input.format,
    source: input.source,
    fps,
    timelineVersion: 1,
    shots,
  };
}

export async function planAndCreateVideoProject(
  db: AppDatabase,
  studio: VideoStudioClient,
  actor: VideoActor,
  input: {
    script: string;
    title?: string;
    format?: 'landscape' | 'portrait';
    sourceMode?: 'text' | 'library';
    roomId?: string | null;
    campaignId?: string | null;
    visibility?: 'private' | 'team';
    previousProjectId?: string | null;
    previousRevision?: number | null;
    initialFiles?: VideoProjectFile[];
  },
): Promise<HydratedVideoProject> {
  assertCanWriteVideo(actor, 'video.project.create');
  const script = input.script.trim();
  if (!script) {
    throw new DomainError('VALIDATION_ERROR', '视频脚本或分镜描述不能为空', { operation: 'video.project.create' });
  }
  const format = input.format ?? 'portrait';
  const sourceMode = input.sourceMode ?? 'library';

  let plan: VideoPlanData;
  try {
    const planned = await studio.plan(actor.enterpriseId, {
      script,
      format,
      source: sourceMode,
    });
    const normalized = normalizeShots(planned.plan.shots ?? []);
    plan = {
      planHash: planned.planHash || computePlanHash(script, format, sourceMode, normalized),
      script,
      format,
      source: sourceMode,
      fps: planned.plan.fps || 24,
      timelineVersion: 1,
      shots: normalized.map((s, idx) => ({ ...s, id: `shot_${idx + 1}_${s.slot}` })),
    };
  } catch {
    // Graceful rule-based fallback if standalone studio process is temporarily offline during script planning.
    plan = buildFallbackRulePlan({ script, format, source: sourceMode });
  }

  let visibility: 'private' | 'team' = input.visibility ?? (input.campaignId ? 'team' : 'private');
  if (input.campaignId) {
    const [camp] = await db
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, actor.enterpriseId)));
    if (!camp) {
      throw new DomainError('NOT_FOUND', '关联的推广活动不存在', { operation: 'video.project.create' });
    }
    visibility = 'team';
  }

  const [inserted] = await db
    .insert(videoProjects)
    .values({
      enterpriseId: actor.enterpriseId,
      roomId: input.roomId ?? null,
      campaignId: input.campaignId ?? null,
      visibility,
      createdByUserId: actor.userId,
      title: (input.title ?? '').trim() || defaultTitleFromScript(script),
      revision: 1,
      format,
      sourceMode,
      planHash: plan.planHash,
      planJson: plan as unknown as Record<string, unknown>,
      filesJson: (input.initialFiles ?? []) as unknown as Array<Record<string, unknown>>,
      timelineJson: buildDefaultTimeline(plan) as unknown as Record<string, unknown>,
      audioSettingsJson: { mix: null, subtitles: { enabled: false, corrections: {} } },
      castJson: [],
      editHistoryJson: { undo: [], redo: [] },
      transcriptsJson: {},
      previousProjectId: input.previousProjectId ?? null,
      previousRevision: input.previousRevision ?? null,
    })
    .returning();

  if (!inserted) {
    throw new DomainError('PERMANENT_FAILURE', '创建视频项目失败', { operation: 'video.project.create' });
  }
  return hydrateVideoProject(db, actor, inserted.id);
}

export async function listVisibleVideoProjects(
  db: AppDatabase,
  actor: VideoActor,
  filter?: {
    roomId?: string;
    campaignId?: string;
    scope?: 'all' | 'mine' | 'team';
    limit?: number;
  },
) {
  const conditions = [eq(videoProjects.enterpriseId, actor.enterpriseId)];
  if (filter?.scope === 'mine') {
    conditions.push(eq(videoProjects.createdByUserId, actor.userId));
  } else if (filter?.scope === 'team') {
    conditions.push(eq(videoProjects.visibility, 'team'));
  } else {
    conditions.push(
      or(eq(videoProjects.visibility, 'team'), eq(videoProjects.createdByUserId, actor.userId))!,
    );
  }
  if (filter?.roomId) conditions.push(eq(videoProjects.roomId, filter.roomId));
  if (filter?.campaignId) conditions.push(eq(videoProjects.campaignId, filter.campaignId));

  const rows = await db
    .select()
    .from(videoProjects)
    .where(and(...conditions))
    .orderBy(desc(videoProjects.updatedAt))
    .limit(Math.min(50, Math.max(1, filter?.limit ?? 30)));

  const jobIds = rows.map((r) => r.activeRenderJobId).filter((id): id is string => Boolean(id));
  const jobsMap = new Map<string, typeof videoRenderJobs.$inferSelect>();
  if (jobIds.length > 0) {
    const allJobs = await db
      .select()
      .from(videoRenderJobs)
      .where(eq(videoRenderJobs.enterpriseId, actor.enterpriseId));
    for (const j of allJobs) {
      if (jobIds.includes(j.id)) jobsMap.set(j.id, j);
    }
  }

  return rows.map((r) => {
    const plan = r.planJson as unknown as VideoPlanData;
    const files = (r.filesJson as unknown as VideoProjectFile[]) ?? [];
    const job = r.activeRenderJobId ? jobsMap.get(r.activeRenderJobId) : undefined;
    return {
      id: r.id,
      title: r.title,
      revision: r.revision,
      format: r.format as 'landscape' | 'portrait',
      sourceMode: r.sourceMode as 'text' | 'library',
      visibility: r.visibility as 'private' | 'team',
      roomId: r.roomId,
      campaignId: r.campaignId,
      shotCount: plan.shots?.length ?? 0,
      fileCount: files.length,
      status: job?.status ?? 'draft',
      stage: job?.stage ?? null,
      outputWorkspaceItemId: job?.outputWorkspaceItemId ?? null,
      previousProjectId: r.previousProjectId,
      archived: Boolean(plan.archived),
      updatedAt: r.updatedAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
    };
  });
}

export async function hydrateVideoProject(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
): Promise<HydratedVideoProject> {
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.project.read');
  const plan = row.planJson as unknown as VideoPlanData;
  const files = (row.filesJson as unknown as VideoProjectFile[]) ?? [];
  const timeline = (row.timelineJson as unknown as VideoTimelineData | null) ?? buildDefaultTimeline(plan);
  const audioSettings = (row.audioSettingsJson as unknown as VideoAudioSettings | null) ?? {
    mix: null,
    subtitles: { enabled: false, corrections: {} },
  };
  const cast = (row.castJson as unknown as VideoCastEntry[]) ?? [];
  const editHistory = (row.editHistoryJson as unknown as VideoEditHistory) ?? { undo: [], redo: [] };
  const transcripts = (row.transcriptsJson as unknown as Record<string, VideoTranscriptEntry>) ?? {};

  const [candidates, adoptions, speechRows, latestJobs] = await Promise.all([
    db
      .select()
      .from(videoShotCandidates)
      .where(and(eq(videoShotCandidates.projectId, projectId), eq(videoShotCandidates.enterpriseId, actor.enterpriseId)))
      .orderBy(desc(videoShotCandidates.createdAt)),
    db
      .select()
      .from(videoShotAdoptions)
      .where(
        and(
          eq(videoShotAdoptions.projectId, projectId),
          eq(videoShotAdoptions.enterpriseId, actor.enterpriseId),
          isNull(videoShotAdoptions.closedRevision),
        ),
      ),
    db
      .select()
      .from(videoSpeechRecords)
      .where(and(eq(videoSpeechRecords.projectId, projectId), eq(videoSpeechRecords.enterpriseId, actor.enterpriseId)))
      .orderBy(desc(videoSpeechRecords.createdAt)),
    db
      .select()
      .from(videoRenderJobs)
      .where(and(eq(videoRenderJobs.projectId, projectId), eq(videoRenderJobs.enterpriseId, actor.enterpriseId)))
      .orderBy(desc(videoRenderJobs.createdAt))
      .limit(1),
  ]);

  const undoableAdoptions: Record<string, boolean> = {};
  for (const a of adoptions) undoableAdoptions[a.shotId] = true;

  const speechUsage: VideoSpeechUsageSummary = {
    synthesisCharacters: 0,
    recognitionMilliseconds: 0,
    costMicroUsd: 0,
    costMicroCny: 0,
    heldMicroUsd: 0,
    localFreeCount: 0,
    pendingCount: 0,
    unknownCount: 0,
    failedCount: 0,
    records: [],
  };
  for (const s of speechRows) {
    if (s.state === 'succeeded') {
      if (s.operation === 'transcribe') speechUsage.recognitionMilliseconds += s.units;
      else speechUsage.synthesisCharacters += s.units;
      speechUsage.costMicroUsd += Number(s.costMicroUsd);
      speechUsage.costMicroCny += Number(s.costMicroCny);
      if (s.isLocalFree) speechUsage.localFreeCount += 1;
    } else if (s.state === 'pending') {
      speechUsage.pendingCount += 1;
      speechUsage.heldMicroUsd += Number(s.costMicroUsd);
    } else if (s.state === 'unknown') {
      speechUsage.unknownCount += 1;
      speechUsage.heldMicroUsd += Number(s.costMicroUsd);
    } else if (s.state === 'failed') {
      speechUsage.failedCount += 1;
    }
    speechUsage.records.push({
      id: s.id,
      operation: s.operation,
      shotId: s.shotId,
      speaker: s.speaker,
      modelId: s.modelId,
      voiceId: s.voiceId,
      isLocalFree: s.isLocalFree,
      units: s.units,
      durationMs: s.durationMs,
      costMicroUsd: Number(s.costMicroUsd),
      costMicroCny: Number(s.costMicroCny),
      state: s.state,
      createdAt: s.createdAt.toISOString(),
    });
  }

  const activeJob = latestJobs[0] ?? null;
  const undoTop = editHistory.undo[editHistory.undo.length - 1] ?? null;
  const redoTop = editHistory.redo[editHistory.redo.length - 1] ?? null;

  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    roomId: row.roomId,
    campaignId: row.campaignId,
    visibility: row.visibility as 'private' | 'team',
    createdByUserId: row.createdByUserId,
    title: row.title,
    revision: row.revision,
    format: row.format as 'landscape' | 'portrait',
    sourceMode: row.sourceMode as 'text' | 'library',
    planHash: row.planHash,
    plan,
    files,
    timeline,
    audioSettings,
    cast,
    transcripts,
    previousProjectId: row.previousProjectId,
    previousRevision: row.previousRevision,
    canUndo: editHistory.undo.length > 0,
    canRedo: editHistory.redo.length > 0,
    undoDepth: editHistory.undo.length,
    redoDepth: editHistory.redo.length,
    undoKind: undoTop?.kind ?? null,
    redoKind: redoTop?.kind ?? null,
    candidates: candidates.map((c) => ({
      id: c.id,
      shotId: c.shotId,
      baseRevision: c.baseRevision,
      kind: c.kind,
      workspaceItemId: c.workspaceItemId,
      file: (c.fileJson as unknown as VideoProjectFile | null) ?? null,
      createdAt: c.createdAt.toISOString(),
    })),
    undoableAdoptions,
    speechUsage,
    activeRenderJob: activeJob
      ? {
          id: activeJob.id,
          requestId: activeJob.requestId,
          studioJobId: activeJob.studioJobId,
          status: activeJob.status,
          stage: activeJob.stage,
          progress: activeJob.progressJson,
          outputWorkspaceItemId: activeJob.outputWorkspaceItemId,
          subtitleWorkspaceItemId: activeJob.subtitleWorkspaceItemId,
          campaignVideoAssetId: activeJob.campaignVideoAssetId,
          campaignSubtitleAssetId: activeJob.campaignSubtitleAssetId,
          resultSha256: activeJob.resultSha256,
          resultSizeBytes: activeJob.resultSizeBytes,
          errorMessage: activeJob.errorMessage,
          createdAt: activeJob.createdAt.toISOString(),
          updatedAt: activeJob.updatedAt.toISOString(),
        }
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function updateVideoProjectMeta(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
  input: {
    title?: string;
    visibility?: 'private' | 'team';
    campaignId?: string | null;
    sourceMode?: 'text' | 'library';
    archived?: boolean;
    director?: VideoPlanData['director'];
    canvas?: VideoPlanData['canvas'];
    expectedRevision?: number;
  },
): Promise<HydratedVideoProject> {
  assertCanWriteVideo(actor, 'video.project.update');
  const current = await requireVisibleVideoProject(db, actor, projectId, 'video.project.update');
  assertRevisionMatches(current.revision, input.expectedRevision, 'video.project.update');

  let nextVisibility = input.visibility ?? (current.visibility as 'private' | 'team');
  let nextCampaignId = input.campaignId !== undefined ? input.campaignId : current.campaignId;
  if (nextCampaignId) {
    const [camp] = await db
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(and(eq(campaigns.id, nextCampaignId), eq(campaigns.enterpriseId, actor.enterpriseId)));
    if (!camp) {
      throw new DomainError('NOT_FOUND', '要关联的推广活动不存在', { operation: 'video.project.update' });
    }
    nextVisibility = 'team';
  }

  const currentPlan = current.planJson as unknown as VideoPlanData;
  const nextSourceMode = input.sourceMode ?? (current.sourceMode as 'text' | 'library');
  let planMutated = false;
  const nextPlan: VideoPlanData = { ...currentPlan };
  if (input.sourceMode && input.sourceMode !== currentPlan.source) {
    nextPlan.source = input.sourceMode;
    planMutated = true;
  }
  if (input.archived !== undefined) {
    nextPlan.archived = Boolean(input.archived);
    planMutated = true;
  }
  if (input.director !== undefined) {
    nextPlan.director = input.director;
    planMutated = true;
  }
  if (input.canvas !== undefined) {
    nextPlan.canvas = input.canvas;
    planMutated = true;
  }

  await db
    .update(videoProjects)
    .set({
      title: input.title?.trim() || current.title,
      visibility: nextVisibility,
      campaignId: nextCampaignId,
      sourceMode: nextSourceMode,
      ...(planMutated ? { planJson: nextPlan as unknown as Record<string, unknown> } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(videoProjects.id, projectId), eq(videoProjects.enterpriseId, actor.enterpriseId)));

  return hydrateVideoProject(db, actor, projectId);
}

export async function forkVideoProject(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
  input?: { title?: string },
): Promise<HydratedVideoProject> {
  assertCanWriteVideo(actor, 'video.project.fork');
  const current = await requireVisibleVideoProject(db, actor, projectId, 'video.project.fork');
  const newId = randomUUID();
  const [inserted] = await db
    .insert(videoProjects)
    .values({
      id: newId,
      enterpriseId: actor.enterpriseId,
      roomId: current.roomId,
      campaignId: current.campaignId,
      visibility: current.visibility,
      createdByUserId: actor.userId,
      title: input?.title?.trim() || `${current.title}（副本）`,
      revision: 1,
      format: current.format,
      sourceMode: current.sourceMode,
      planHash: current.planHash,
      planJson: current.planJson,
      filesJson: current.filesJson,
      timelineJson: current.timelineJson,
      audioSettingsJson: current.audioSettingsJson,
      castJson: current.castJson,
      editHistoryJson: { undo: [], redo: [] },
      transcriptsJson: current.transcriptsJson,
      previousProjectId: current.id,
      previousRevision: current.revision,
    })
    .returning();
  if (!inserted) {
    throw new DomainError('PERMANENT_FAILURE', '创建视频副本失败', { operation: 'video.project.fork' });
  }
  return hydrateVideoProject(db, actor, inserted.id);
}

export async function reviseVideoProjectScript(
  db: AppDatabase,
  studio: VideoStudioClient,
  actor: VideoActor,
  projectId: string,
  input: {
    expectedRevision: number;
    rewrite?: Array<{ slot: string; text?: string; seconds?: number }>;
    storyboard?: Array<{ text: string; seconds?: number }>;
  },
): Promise<HydratedVideoProject> {
  assertCanWriteVideo(actor, 'video.project.revise');
  const current = await requireVisibleVideoProject(db, actor, projectId, 'video.project.revise');
  assertRevisionMatches(current.revision, input.expectedRevision, 'video.project.revise');

  const oldPlan = current.planJson as unknown as VideoPlanData;
  const oldFiles = (current.filesJson as unknown as VideoProjectFile[]) ?? [];
  const fps = oldPlan.fps || 24;

  let nextShots: Array<{ text: string; seconds: number }>;
  if (input.storyboard && input.storyboard.length > 0) {
    nextShots = input.storyboard.map((s) => ({
      text: s.text.trim(),
      seconds: s.seconds ? Math.min(6, Math.max(5, Math.round(s.seconds))) : 5,
    }));
  } else if (input.rewrite && input.rewrite.length > 0) {
    const map = new Map(input.rewrite.map((r) => [r.slot, r]));
    nextShots = oldPlan.shots.map((shot) => {
      const patch = map.get(shot.slot);
      const seconds = patch?.seconds
        ? Math.min(6, Math.max(5, Math.round(patch.seconds)))
        : Math.max(1, Math.round(shot.frames / fps));
      return {
        text: (patch?.text ?? shot.text).trim(),
        seconds,
      };
    });
  } else {
    throw new DomainError('VALIDATION_ERROR', '请提供逐镜修改 rewrite 或整篇分镜 storyboard', {
      operation: 'video.project.revise',
    });
  }

  if (nextShots.some((s) => !s.text)) {
    throw new DomainError('VALIDATION_ERROR', '分镜描述不能为空', { operation: 'video.project.revise' });
  }

  const nextScript = nextShots.map((s) => `${s.text} [${s.seconds}s]`).join('\n');
  const created = await planAndCreateVideoProject(db, studio, actor, {
    script: nextScript,
    title: current.title,
    format: current.format as 'landscape' | 'portrait',
    sourceMode: current.sourceMode as 'text' | 'library',
    roomId: current.roomId,
    campaignId: current.campaignId,
    visibility: current.visibility as 'private' | 'team',
    previousProjectId: current.id,
    previousRevision: current.revision,
    // Retain unchanged shot files + full-length audio/music automatically.
    initialFiles: oldFiles.filter((f) => {
      if (f.slot === 'audio' || f.slot === 'music') return true;
      const oldShot = oldPlan.shots.find((s) => s.slot === f.slot);
      const idx = oldPlan.shots.findIndex((s) => s.slot === f.slot);
      const newShot = nextShots[idx];
      if (!oldShot || !newShot) return false;
      return oldShot.text === newShot.text && Math.round(oldShot.frames / fps) === newShot.seconds;
    }),
  });
  return created;
}

export async function deleteVideoProject(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
): Promise<void> {
  assertCanWriteVideo(actor, 'video.project.delete');
  await requireVisibleVideoProject(db, actor, projectId, 'video.project.delete');
  await db
    .delete(videoProjects)
    .where(and(eq(videoProjects.id, projectId), eq(videoProjects.enterpriseId, actor.enterpriseId)));
}
