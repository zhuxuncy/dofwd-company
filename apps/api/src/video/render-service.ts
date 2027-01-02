import { createHash, randomUUID } from 'node:crypto';
import { DomainError } from '@dofwd-company/contracts';
import {
  memberWorkspaceFiles,
  videoProjects,
  videoRenderJobs,
  type AppDatabase,
} from '@dofwd-company/db';
import { createCampaignAsset } from '@dofwd-company/governance';
import { and, desc, eq } from 'drizzle-orm';
import type { ChatEventBus } from '../services/chat-events.js';
import type { StorageService } from '../services/s3.js';
import { assertCanWriteVideo, requireVisibleVideoProject, resolveVideoMediaObject, type VideoActor } from './access.js';
import { persistVideoAssetToWorkspace } from './media-service.js';
import { hydrateVideoProject } from './project-service.js';
import type { VideoStudioClient } from './studio-client.js';
import {
  buildDefaultTimeline,
  type HydratedVideoProject,
  type VideoAudioSettings,
  type VideoPlanData,
  type VideoProjectFile,
  type VideoTimelineData,
} from './types.js';
import { buildSrtFromProject } from './workbench-service.js';

function buildStudioTimelinePayload(
  plan: VideoPlanData,
  timeline: VideoTimelineData,
  files: VideoProjectFile[],
  audioSettings: VideoAudioSettings | null,
) {
  const shotById = new Map(plan.shots.map((s) => [s.id, s]));
  const clips = timeline.clips.map((c) => {
    const shot = shotById.get(c.shotId);
    return {
      slot: shot?.slot ?? c.shotId,
      inFrame: c.inFrame,
      outFrame: c.outFrame,
      ...(c.sourceVideo ? { sourceVideo: true } : {}),
      ...(c.keepAudio && c.sourceVideo ? { keepAudio: true } : {}),
    };
  });
  const payload: Record<string, unknown> = {
    version: 1,
    fps: timeline.fps || plan.fps || 24,
    clips,
  };
  if (timeline.layers && timeline.layers.length > 0) {
    payload.layers = timeline.layers;
  }
  if (timeline.transition) {
    payload.transition = timeline.transition;
  }
  const activeDialogues = files.filter((f) => Boolean(f.dialogue && f.dialogue.adopted !== false));
  if (activeDialogues.length > 0) {
    payload.dialogue = activeDialogues.map((f) => ({
      slot: f.dialogue!.slot,
      key: f.slot,
      offsetFrames: f.dialogue!.offsetFrames,
      ...(f.dialogue!.clip ? { clip: f.dialogue!.clip } : {}),
      ...(audioSettings?.subtitles?.enabled
        ? { caption: audioSettings.subtitles.corrections?.[f.slot] ?? f.dialogue!.text }
        : {}),
    }));
  }
  if (audioSettings?.mix) {
    payload.mix = { ...audioSettings.mix };
  }
  if (audioSettings?.subtitles?.enabled && audioSettings.subtitles.original?.length) {
    payload.originalCaptions = audioSettings.subtitles.original;
  }
  if (audioSettings?.subtitles?.enabled && audioSettings.subtitles.style) {
    payload.captionStyle = audioSettings.subtitles.style;
  }
  return payload;
}

export async function startVideoRender(
  db: AppDatabase,
  studio: VideoStudioClient,
  storage: StorageService,
  chatEvents: ChatEventBus,
  actor: VideoActor,
  projectId: string,
  input: { requestId?: string },
): Promise<HydratedVideoProject> {
  assertCanWriteVideo(actor, 'video.render.start');
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.render.start');
  const requestId = (input.requestId || `render_${projectId.slice(0, 8)}_${row.revision}_${randomUUID().slice(0, 6)}`).trim();

  // Check idempotency
  const [existing] = await db
    .select()
    .from(videoRenderJobs)
    .where(and(eq(videoRenderJobs.enterpriseId, actor.enterpriseId), eq(videoRenderJobs.requestId, requestId)));
  if (existing) {
    return syncRenderJobStatus(db, studio, storage, chatEvents, actor, projectId, existing.id);
  }

  const plan = row.planJson as unknown as VideoPlanData;
  const timeline = (row.timelineJson as unknown as VideoTimelineData | null) ?? buildDefaultTimeline(plan);
  const files = (row.filesJson as unknown as VideoProjectFile[]) ?? [];
  const audioSettings = (row.audioSettingsJson as unknown as VideoAudioSettings | null) ?? null;

  // Re-verify planHash against the live studio engine if the draft was originally created offline.
  let effectivePlanHash = row.planHash;
  let studioJob;
  try {
    studioJob = await studio.submit(actor.enterpriseId, requestId, {
      script: plan.script,
      format: row.format as 'landscape' | 'portrait',
      source: row.sourceMode as 'text' | 'library',
      planHash: effectivePlanHash,
    });
  } catch (err) {
    if (err instanceof DomainError && err.httpStatus === 409) {
      const replanned = await studio.plan(actor.enterpriseId, {
        script: plan.script,
        format: row.format as 'landscape' | 'portrait',
        source: row.sourceMode as 'text' | 'library',
      });
      effectivePlanHash = replanned.planHash;
      await db
        .update(videoProjects)
        .set({ planHash: effectivePlanHash })
        .where(eq(videoProjects.id, projectId));
      studioJob = await studio.submit(actor.enterpriseId, requestId, {
        script: plan.script,
        format: row.format as 'landscape' | 'portrait',
        source: row.sourceMode as 'text' | 'library',
        planHash: effectivePlanHash,
      });
    } else {
      throw err;
    }
  }
  const studioJobId = studioJob.jobId || studioJob.id || '';
  if (!studioJobId) {
    throw new DomainError('RETRYABLE_INFRA_ERROR', '视频制片引擎未返回任务编号', {
      operation: 'video.render.start',
    });
  }

  const [jobRow] = await db
    .insert(videoRenderJobs)
    .values({
      enterpriseId: actor.enterpriseId,
      projectId,
      requestId,
      studioJobId,
      status: row.sourceMode === 'library' ? 'confirming' : studioJob.status,
      stage: studioJob.stage ?? null,
      progressJson: studioJob.progress ?? {},
      createdByUserId: actor.userId,
    })
    .returning();
  if (!jobRow) throw new DomainError('PERMANENT_FAILURE', '创建渲染任务记录失败', { operation: 'video.render.start' });

  await db
    .update(videoProjects)
    .set({ activeRenderJobId: jobRow.id, updatedAt: new Date() })
    .where(eq(videoProjects.id, projectId));

  if (row.sourceMode === 'library') {
    try {
      const uploadedMeta: Array<{ slot: string; name: string; sha256: string; size: number }> = [];
      for (const f of files) {
        // Skip unadopted dialogue takes when transferring render sources.
        if (f.dialogue && f.dialogue.adopted === false) continue;
        const fileRec = await resolveVideoMediaObject(db, actor.enterpriseId, f.fileId);
        if (!fileRec) {
          throw new DomainError('VALIDATION_ERROR', `素材文件 ${f.name} 已失效，请重新选择`, {
            operation: 'video.render.upload',
          });
        }
        const obj = await storage.getObjectBuffer(fileRec.objectKey);
        const sha = createHash('sha256').update(obj.buffer).digest('hex');
        await studio.uploadMaterial(actor.enterpriseId, studioJobId, {
          slot: f.slot,
          name: f.name,
          sha256: sha,
          bytes: obj.buffer,
          mimeType: fileRec.mimeType || f.mimeType,
        });
        uploadedMeta.push({ slot: f.slot, name: f.name, sha256: sha, size: obj.buffer.length });
      }

      const hasAdvancedTimeline =
        Boolean(audioSettings?.mix) ||
        Boolean(audioSettings?.subtitles?.enabled) ||
        Boolean(timeline.layers && timeline.layers.length > 0) ||
        Boolean(timeline.transition) ||
        files.some((f) => Boolean(f.dialogue && f.dialogue.adopted !== false)) ||
        timeline.clips.some((c, idx) => {
          const orig = plan.shots[idx];
          return (
            !orig ||
            orig.id !== c.shotId ||
            c.inFrame !== 0 ||
            c.outFrame !== orig.frames ||
            Boolean(c.sourceVideo) ||
            Boolean(c.keepAudio)
          );
        });

      await studio.confirmMaterials(
        actor.enterpriseId,
        studioJobId,
        hasAdvancedTimeline
          ? {
              sources: uploadedMeta,
              timeline: buildStudioTimelinePayload(plan, timeline, files, audioSettings),
            }
          : { files: uploadedMeta },
      );

      await db
        .update(videoRenderJobs)
        .set({ status: 'queued', stage: 'queued', updatedAt: new Date() })
        .where(eq(videoRenderJobs.id, jobRow.id));
    } catch (err) {
      await db
        .update(videoRenderJobs)
        .set({
          status: 'failed',
          errorMessage: err instanceof Error ? err.message : String(err),
          updatedAt: new Date(),
        })
        .where(eq(videoRenderJobs.id, jobRow.id));
      throw err;
    }
  }

  await chatEvents.publish(actor.enterpriseId, 'video.render.updated', {
    projectId,
    roomId: row.roomId,
    jobId: jobRow.id,
    status: row.sourceMode === 'library' ? 'queued' : studioJob.status,
  });

  return hydrateVideoProject(db, actor, projectId);
}

export async function syncRenderJobStatus(
  db: AppDatabase,
  studio: VideoStudioClient,
  storage: StorageService,
  chatEvents: ChatEventBus,
  actor: VideoActor,
  projectId: string,
  jobId?: string,
): Promise<HydratedVideoProject> {
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.render.status');
  const [jobRow] = jobId
    ? await db
        .select()
        .from(videoRenderJobs)
        .where(and(eq(videoRenderJobs.id, jobId), eq(videoRenderJobs.enterpriseId, actor.enterpriseId)))
    : await db
        .select()
        .from(videoRenderJobs)
        .where(and(eq(videoRenderJobs.projectId, projectId), eq(videoRenderJobs.enterpriseId, actor.enterpriseId)))
        .orderBy(desc(videoRenderJobs.createdAt))
        .limit(1);

  if (!jobRow || !jobRow.studioJobId) {
    return hydrateVideoProject(db, actor, projectId);
  }
  if (jobRow.status === 'succeeded' && jobRow.outputWorkspaceItemId) {
    return hydrateVideoProject(db, actor, projectId);
  }

  const state = await studio.getStatus(actor.enterpriseId, jobRow.studioJobId);
  let outputWsId = jobRow.outputWorkspaceItemId;
  let subtitleWsId = jobRow.subtitleWorkspaceItemId;
  let campVideoId = jobRow.campaignVideoAssetId;
  let campSubId = jobRow.campaignSubtitleAssetId;
  let sha256 = jobRow.resultSha256;
  let sizeBytes = jobRow.resultSizeBytes;

  if (state.status === 'succeeded' && !outputWsId) {
    const vid = await studio.fetchVideoBuffer(actor.enterpriseId, jobRow.studioJobId);
    sha256 = createHash('sha256').update(vid.buffer).digest('hex');
    sizeBytes = vid.buffer.length;
    const filename = `${row.title.replace(/[^\w\-\u4e00-\u9fa5]/g, '_').slice(0, 32) || 'video'}-v${row.revision}.mp4`;

    const archived = await persistVideoAssetToWorkspace(db, storage, actor, {
      project: row,
      itemType: 'visual_asset',
      title: `${row.title} · 成片 MP4 (v${row.revision})`,
      summary: `由内容创作专家合成的推广短视频成片（${(sizeBytes / 1024 / 1024).toFixed(2)} MB）`,
      filename,
      mimeType: 'video/mp4',
      buffer: vid.buffer,
    });
    outputWsId = archived.workspaceItemId;

    // Auto-archive SRT subtitle when subtitles are enabled.
    const audioSettings = (row.audioSettingsJson as unknown as VideoAudioSettings | null) ?? null;
    let srtBuffer: Buffer | null = null;
    if (audioSettings?.subtitles?.enabled) {
      const srtText = buildSrtFromProject({
        plan: row.planJson as unknown as VideoPlanData,
        timeline: (row.timelineJson as unknown as VideoTimelineData | null) ?? null,
        files: (row.filesJson as unknown as VideoProjectFile[]) ?? [],
        audioSettings,
      });
      if (srtText.trim()) {
        srtBuffer = Buffer.from(srtText, 'utf8');
        const subArchived = await persistVideoAssetToWorkspace(db, storage, actor, {
          project: row,
          itemType: 'copy_draft',
          title: `${row.title} · 字幕 SRT (v${row.revision})`,
          summary: '随成片同步导出的 SRT 字幕文件',
          filename: filename.replace(/\.mp4$/i, '.srt'),
          mimeType: 'application/x-subrip',
          buffer: srtBuffer,
        });
        subtitleWsId = subArchived.workspaceItemId;
      }
    }

    // Auto-attach final MP4 (+ optional SRT) onto the linked campaign!
    if (row.campaignId) {
      const vidKey = `enterprises/${actor.enterpriseId}/campaigns/${row.campaignId}/assets/${randomUUID()}.mp4`;
      await storage.putObject({
        key: vidKey,
        body: vid.buffer,
        contentType: 'video/mp4',
        sha256,
      });
      const vAsset = await createCampaignAsset(db, {
        enterpriseId: actor.enterpriseId,
        campaignId: row.campaignId,
        providerId: null,
        model: 'video-studio-ffmpeg',
        prompt: `${row.title} (v${row.revision})`,
        aspectRatio: row.format === 'landscape' ? '16:9' : '9:16',
        objectKey: vidKey,
        mimeType: 'video/mp4',
        sizeBytes: vid.buffer.length,
        sha256,
        isCover: false,
        kind: 'video_final',
        userId: actor.userId,
      });
      campVideoId = vAsset.id;

      if (srtBuffer) {
        const subSha = createHash('sha256').update(srtBuffer).digest('hex');
        const subKey = `enterprises/${actor.enterpriseId}/campaigns/${row.campaignId}/assets/${randomUUID()}.srt`;
        await storage.putObject({
          key: subKey,
          body: srtBuffer,
          contentType: 'application/x-subrip',
          sha256: subSha,
        });
        const sAsset = await createCampaignAsset(db, {
          enterpriseId: actor.enterpriseId,
          campaignId: row.campaignId,
          providerId: null,
          model: 'video-studio-srt',
          prompt: `${row.title} 字幕 (v${row.revision})`,
          aspectRatio: row.format === 'landscape' ? '16:9' : '9:16',
          objectKey: subKey,
          mimeType: 'application/x-subrip',
          sizeBytes: srtBuffer.length,
          sha256: subSha,
          isCover: false,
          kind: 'video_subtitle',
          userId: actor.userId,
        });
        campSubId = sAsset.id;
      }
    }
  }

  await db
    .update(videoRenderJobs)
    .set({
      status: state.status,
      stage: state.stage ?? jobRow.stage,
      progressJson: state.progress ?? jobRow.progressJson,
      errorMessage: state.error ?? jobRow.errorMessage,
      outputWorkspaceItemId: outputWsId,
      subtitleWorkspaceItemId: subtitleWsId,
      campaignVideoAssetId: campVideoId,
      campaignSubtitleAssetId: campSubId,
      resultSha256: sha256,
      resultSizeBytes: sizeBytes,
      updatedAt: new Date(),
    })
    .where(eq(videoRenderJobs.id, jobRow.id));

  if (state.status !== jobRow.status) {
    await chatEvents.publish(actor.enterpriseId, 'video.render.updated', {
      projectId,
      roomId: row.roomId,
      jobId: jobRow.id,
      status: state.status,
      outputWorkspaceItemId: outputWsId,
      campaignVideoAssetId: campVideoId,
    });
  }

  return hydrateVideoProject(db, actor, projectId);
}

export async function cancelVideoRender(
  db: AppDatabase,
  studio: VideoStudioClient,
  chatEvents: ChatEventBus,
  actor: VideoActor,
  projectId: string,
  jobId: string,
): Promise<HydratedVideoProject> {
  assertCanWriteVideo(actor, 'video.render.cancel');
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.render.cancel');
  const [jobRow] = await db
    .select()
    .from(videoRenderJobs)
    .where(and(eq(videoRenderJobs.id, jobId), eq(videoRenderJobs.enterpriseId, actor.enterpriseId)));
  if (!jobRow) throw new DomainError('NOT_FOUND', '渲染任务不存在', { operation: 'video.render.cancel' });
  if (jobRow.studioJobId) {
    await studio.cancel(actor.enterpriseId, jobRow.studioJobId).catch(() => undefined);
  }
  await db
    .update(videoRenderJobs)
    .set({ status: 'canceled', updatedAt: new Date() })
    .where(eq(videoRenderJobs.id, jobRow.id));
  await chatEvents.publish(actor.enterpriseId, 'video.render.updated', {
    projectId,
    roomId: row.roomId,
    jobId: jobRow.id,
    status: 'canceled',
  });
  return hydrateVideoProject(db, actor, projectId);
}
