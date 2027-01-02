import { randomUUID } from 'node:crypto';
import { DomainError } from '@dofwd-company/contracts';
import { memberWorkspaceFiles, videoRenderJobs, type AppDatabase } from '@dofwd-company/db';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember } from '../plugins/auth.js';
import type { ChatEventBus } from '../services/chat-events.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';
import { requireVisibleVideoProject, resolveVideoMediaObject, type VideoActor } from '../video/access.js';
import {
  generateShotCandidate,
  synthesizeProjectSpeech,
  transcribeProjectAudio,
} from '../video/media-service.js';
import {
  deleteVideoProject,
  forkVideoProject,
  hydrateVideoProject,
  listVisibleVideoProjects,
  planAndCreateVideoProject,
  reviseVideoProjectScript,
  updateVideoProjectMeta,
} from '../video/project-service.js';
import {
  cancelVideoRender,
  startVideoRender,
  syncRenderJobStatus,
} from '../video/render-service.js';
import { VideoStudioClient } from '../video/studio-client.js';
import {
  addWorkspaceCandidate,
  applyWorkbenchEdit,
  buildSrtFromProject,
  previewWorkbenchEdit,
  queryBoxSelection,
  readDialogueWaveform,
  redoWorkbenchGroup,
  searchWorkspaceMedia,
  undoShotAdoption,
  undoWorkbenchGroup,
  type WorkbenchEditPatch,
} from '../video/workbench-service.js';

export interface VideoStudioRouteDeps {
  db: AppDatabase;
  redis: RedisService;
  gateway: ModelGatewayClient;
  storage: StorageService;
  chatEvents: ChatEventBus;
  videoStudio?: VideoStudioClient;
}

function toVideoActor(
  enterpriseId: string,
  auth: Awaited<ReturnType<typeof requireEnterpriseMember>>,
): VideoActor {
  return {
    enterpriseId,
    userId: auth.user.id,
    role: auth.role,
    permissions: auth.permissions,
  };
}

export function registerVideoStudioRoutes(
  app: FastifyInstance,
  deps: VideoStudioRouteDeps,
): void {
  const studio = deps.videoStudio ?? new VideoStudioClient();

  // Scoped 1 MiB JSON body limit for structured storyboards, timelines, and subtitle cues.
  const structuredOpts = { bodyLimit: 1024 * 1024 };

  app.get<{
    Params: { enterpriseId: string };
    Querystring: { roomId?: string; campaignId?: string; scope?: 'all' | 'mine' | 'team'; limit?: string };
  }>('/api/enterprises/:enterpriseId/video-projects', async (request, reply) => {
    const { enterpriseId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const projects = await listVisibleVideoProjects(deps.db, actor, {
      roomId: request.query.roomId,
      campaignId: request.query.campaignId,
      scope: request.query.scope,
      limit: request.query.limit ? Number(request.query.limit) : undefined,
    });
    return reply.send({ projects });
  });

  app.post<{
    Params: { enterpriseId: string };
    Body: {
      script: string;
      title?: string;
      format?: 'landscape' | 'portrait';
      sourceMode?: 'text' | 'library';
      roomId?: string | null;
      campaignId?: string | null;
      visibility?: 'private' | 'team';
    };
  }>('/api/enterprises/:enterpriseId/video-projects', structuredOpts, async (request, reply) => {
    const { enterpriseId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const project = await planAndCreateVideoProject(deps.db, studio, actor, request.body);
    await deps.chatEvents.publish(enterpriseId, 'video.project.updated', {
      projectId: project.id,
      roomId: project.roomId,
      revision: project.revision,
    });
    return reply.code(201).send({ project });
  });

  app.get<{ Params: { enterpriseId: string; projectId: string } }>(
    '/api/enterprises/:enterpriseId/video-projects/:projectId',
    async (request, reply) => {
      const { enterpriseId, projectId } = request.params;
      const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const actor = toVideoActor(enterpriseId, auth);
      const project = await hydrateVideoProject(deps.db, actor, projectId);
      return reply.send({ project });
    },
  );

  app.patch<{
    Params: { enterpriseId: string; projectId: string };
    Body: {
      title?: string;
      visibility?: 'private' | 'team';
      campaignId?: string | null;
      sourceMode?: 'text' | 'library';
      archived?: boolean;
      director?: {
        characters: Array<{
          id: string;
          name: string;
          appearance: string;
          shotSlots: string[];
          referenceFileId?: string;
          referenceName?: string;
        }>;
        sharedFirstFrameFileId?: string;
        sharedFirstFrameName?: string;
        shotFrames: Record<
          string,
          {
            firstFrameFileId?: string;
            firstFrameName?: string;
            lastFrameFileId?: string;
            lastFrameName?: string;
            inheritPrevLastFrame?: boolean;
          }
        >;
      };
      canvas?: {
        nodes: Record<string, { x: number; y: number }>;
        zoom?: number;
        panX?: number;
        panY?: number;
      };
      expectedRevision?: number;
    };
  }>('/api/enterprises/:enterpriseId/video-projects/:projectId', structuredOpts, async (request, reply) => {
    const { enterpriseId, projectId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const project = await updateVideoProjectMeta(deps.db, actor, projectId, request.body);
    await deps.chatEvents.publish(enterpriseId, 'video.project.updated', {
      projectId: project.id,
      roomId: project.roomId,
      revision: project.revision,
    });
    return reply.send({ project });
  });

  app.delete<{ Params: { enterpriseId: string; projectId: string } }>(
    '/api/enterprises/:enterpriseId/video-projects/:projectId',
    async (request, reply) => {
      const { enterpriseId, projectId } = request.params;
      const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const actor = toVideoActor(enterpriseId, auth);
      await deleteVideoProject(deps.db, actor, projectId);
      return reply.send({ deleted: true });
    },
  );

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: { title?: string };
  }>('/api/enterprises/:enterpriseId/video-projects/:projectId/fork', async (request, reply) => {
    const { enterpriseId, projectId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const project = await forkVideoProject(deps.db, actor, projectId, request.body);
    return reply.code(201).send({ project });
  });

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: {
      expectedRevision: number;
      rewrite?: Array<{ slot: string; text?: string; seconds?: number }>;
      storyboard?: Array<{ text: string; seconds?: number }>;
    };
  }>(
    '/api/enterprises/:enterpriseId/video-projects/:projectId/revise',
    structuredOpts,
    async (request, reply) => {
      const { enterpriseId, projectId } = request.params;
      const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const actor = toVideoActor(enterpriseId, auth);
      const project = await reviseVideoProjectScript(deps.db, studio, actor, projectId, request.body);
      await deps.chatEvents.publish(enterpriseId, 'video.project.updated', {
        projectId: project.id,
        roomId: project.roomId,
        revision: project.revision,
        previousProjectId: project.previousProjectId,
      });
      return reply.code(201).send({ project });
    },
  );

  app.get<{
    Params: { enterpriseId: string };
    Querystring: { query?: string; kind?: 'image' | 'video' | 'audio'; limit?: string };
  }>('/api/enterprises/:enterpriseId/video-media/search', async (request, reply) => {
    const { enterpriseId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const items = await searchWorkspaceMedia(deps.db, actor, {
      query: request.query.query,
      kind: request.query.kind,
      limit: request.query.limit ? Number(request.query.limit) : undefined,
    });
    return reply.send({ items });
  });

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/video-speech/options',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const out = await deps.gateway.getSpeechOptions(enterpriseId);
      return reply.send(out);
    },
  );

  app.post<{
    Params: { enterpriseId: string };
    Body: { modelId: string; text?: string; durationMs?: number; isLocalFree?: boolean };
  }>('/api/enterprises/:enterpriseId/video-speech/estimate', async (request, reply) => {
    const { enterpriseId } = request.params;
    await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const out = await deps.gateway.estimateSpeech(request.body);
    return reply.send(out);
  });

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: { expectedRevision: number; patch: WorkbenchEditPatch; roomId?: string | null };
  }>(
    '/api/enterprises/:enterpriseId/video-projects/:projectId/preview',
    structuredOpts,
    async (request, reply) => {
      const { enterpriseId, projectId } = request.params;
      const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const actor = toVideoActor(enterpriseId, auth);
      const preview = await previewWorkbenchEdit(deps.db, actor, projectId, request.body);
      return reply.send({ preview });
    },
  );

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: { expectedRevision: number; patch?: WorkbenchEditPatch; previewId?: string; label?: string };
  }>(
    '/api/enterprises/:enterpriseId/video-projects/:projectId/edit',
    structuredOpts,
    async (request, reply) => {
      const { enterpriseId, projectId } = request.params;
      const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const actor = toVideoActor(enterpriseId, auth);
      const result = await applyWorkbenchEdit(deps.db, actor, projectId, request.body);
      await deps.chatEvents.publish(enterpriseId, 'video.project.updated', {
        projectId: result.project.id,
        roomId: result.project.roomId,
        revision: result.project.revision,
        summary: result.summary,
      });
      return reply.send(result);
    },
  );

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: { expectedRevision?: number };
  }>('/api/enterprises/:enterpriseId/video-projects/:projectId/undo', async (request, reply) => {
    const { enterpriseId, projectId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const project = await undoWorkbenchGroup(deps.db, actor, projectId, request.body?.expectedRevision);
    await deps.chatEvents.publish(enterpriseId, 'video.project.updated', {
      projectId: project.id,
      roomId: project.roomId,
      revision: project.revision,
    });
    return reply.send({ project });
  });

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: { expectedRevision?: number };
  }>('/api/enterprises/:enterpriseId/video-projects/:projectId/redo', async (request, reply) => {
    const { enterpriseId, projectId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const project = await redoWorkbenchGroup(deps.db, actor, projectId, request.body?.expectedRevision);
    await deps.chatEvents.publish(enterpriseId, 'video.project.updated', {
      projectId: project.id,
      roomId: project.roomId,
      revision: project.revision,
    });
    return reply.send({ project });
  });

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: { shotId: string; workspaceItemId: string; fileId?: string | null; expectedRevision?: number };
  }>('/api/enterprises/:enterpriseId/video-projects/:projectId/candidates', async (request, reply) => {
    const { enterpriseId, projectId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const project = await addWorkspaceCandidate(deps.db, actor, projectId, request.body);
    return reply.code(201).send({ project });
  });

  app.post<{
    Params: { enterpriseId: string; projectId: string; shotId: string };
    Body: { expectedRevision?: number };
  }>(
    '/api/enterprises/:enterpriseId/video-projects/:projectId/shots/:shotId/undo-adopt',
    async (request, reply) => {
      const { enterpriseId, projectId, shotId } = request.params;
      const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const actor = toVideoActor(enterpriseId, auth);
      const project = await undoShotAdoption(
        deps.db,
        actor,
        projectId,
        shotId,
        request.body?.expectedRevision,
      );
      return reply.send({ project });
    },
  );

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: {
      shotId: string;
      kind: 'image' | 'video';
      prompt: string;
      providerId?: string;
      submissionId?: string;
      firstFrameFileId?: string;
      lastFrameFileId?: string;
      directorHint?: string;
      autoAdopt?: boolean;
      durationSeconds?: number;
    };
  }>('/api/enterprises/:enterpriseId/video-projects/:projectId/generate-shot', async (request, reply) => {
    const { enterpriseId, projectId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const result = await generateShotCandidate(deps.db, deps.gateway, deps.storage, actor, projectId, {
      ...request.body,
      submissionId: request.body.submissionId || `shot_${randomUUID()}`,
    });
    await deps.chatEvents.publish(enterpriseId, 'video.project.updated', {
      projectId: result.project.id,
      roomId: result.project.roomId,
      revision: result.project.revision,
    });
    return reply.code(201).send(result);
  });

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: {
      operation: 'voice' | 'dialogue' | 'dubbing';
      submissionId?: string;
      modelId: string;
      voiceId?: string;
      providerId?: string;
      text: string;
      slot?: string;
      speaker?: string;
      offsetFrames?: number;
      delivery?: { speed?: number; emotion?: string };
      autoAdopt?: boolean;
    };
  }>('/api/enterprises/:enterpriseId/video-projects/:projectId/speech', async (request, reply) => {
    const { enterpriseId, projectId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const result = await synthesizeProjectSpeech(deps.db, deps.gateway, deps.storage, actor, projectId, {
      ...request.body,
      submissionId: request.body.submissionId || `tts_${randomUUID()}`,
    });
    await deps.chatEvents.publish(enterpriseId, 'video.project.updated', {
      projectId: result.project.id,
      roomId: result.project.roomId,
      revision: result.project.revision,
    });
    return reply.code(201).send(result);
  });

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: { key: string; modelId?: string; submissionId?: string };
  }>('/api/enterprises/:enterpriseId/video-projects/:projectId/transcribe', async (request, reply) => {
    const { enterpriseId, projectId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const result = await transcribeProjectAudio(deps.db, deps.gateway, deps.storage, actor, projectId, {
      ...request.body,
      submissionId: request.body.submissionId || `stt_${randomUUID()}`,
    });
    return reply.send(result);
  });

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: { key: string; range?: { startMs: number; endMs: number } };
  }>('/api/enterprises/:enterpriseId/video-projects/:projectId/waveform', async (request, reply) => {
    const { enterpriseId, projectId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const out = await readDialogueWaveform(deps.db, deps.storage, actor, projectId, request.body);
    return reply.send(out);
  });

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: { fromFrame: number; toFrame: number };
  }>('/api/enterprises/:enterpriseId/video-projects/:projectId/selection', async (request, reply) => {
    const { enterpriseId, projectId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const out = await queryBoxSelection(deps.db, actor, projectId, request.body);
    return reply.send(out);
  });

  app.get<{ Params: { enterpriseId: string; projectId: string } }>(
    '/api/enterprises/:enterpriseId/video-projects/:projectId/subtitles.srt',
    async (request, reply) => {
      const { enterpriseId, projectId } = request.params;
      const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const actor = toVideoActor(enterpriseId, auth);
      const project = await hydrateVideoProject(deps.db, actor, projectId);
      const srt = buildSrtFromProject(project);
      reply.header('content-type', 'application/x-subrip; charset=utf-8');
      reply.header('content-disposition', `attachment; filename="subtitles-${project.id.slice(0, 8)}.srt"`);
      return reply.send(srt);
    },
  );

  // Proxy workspace media file bytes (Range-supported) for in-studio <video>, <audio>, <img>, and waveform playback.
  app.get<{
    Params: { enterpriseId: string; fileId: string };
    Querystring: { download?: string };
  }>('/api/enterprises/:enterpriseId/video-media/files/:fileId', async (request, reply) => {
    const { enterpriseId, fileId } = request.params;
    await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const rec = await resolveVideoMediaObject(deps.db, enterpriseId, fileId);
    if (!rec) throw new DomainError('NOT_FOUND', '媒体文件不存在', { operation: 'video.media.file' });
    const { buffer, contentType } = await deps.storage.getObjectBuffer(rec.objectKey);
    const mime = rec.mimeType || contentType || 'application/octet-stream';
    reply.header('content-type', mime);
    reply.header('accept-ranges', 'bytes');
    reply.header('cache-control', 'private, max-age=300');
    if (request.query.download === '1') {
      reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(rec.filename)}`);
    }
    const range = request.headers.range;
    if (typeof range === 'string') {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (m) {
        const total = buffer.length;
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
        if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end < total) {
          reply.header('content-range', `bytes ${start}-${end}/${total}`);
          reply.header('content-length', String(end - start + 1));
          return reply.code(206).send(buffer.subarray(start, end + 1));
        }
      }
    }
    reply.header('content-length', String(buffer.length));
    return reply.send(buffer);
  });

  app.post<{
    Params: { enterpriseId: string; projectId: string };
    Body: { requestId?: string };
  }>('/api/enterprises/:enterpriseId/video-projects/:projectId/render', async (request, reply) => {
    const { enterpriseId, projectId } = request.params;
    const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const actor = toVideoActor(enterpriseId, auth);
    const project = await startVideoRender(
      deps.db,
      studio,
      deps.storage,
      deps.chatEvents,
      actor,
      projectId,
      request.body ?? {},
    );
    return reply.code(202).send({ project });
  });

  app.get<{ Params: { enterpriseId: string; projectId: string; jobId: string } }>(
    '/api/enterprises/:enterpriseId/video-projects/:projectId/render/:jobId/status',
    async (request, reply) => {
      const { enterpriseId, projectId, jobId } = request.params;
      const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const actor = toVideoActor(enterpriseId, auth);
      const project = await syncRenderJobStatus(
        deps.db,
        studio,
        deps.storage,
        deps.chatEvents,
        actor,
        projectId,
        jobId,
      );
      return reply.send({ project });
    },
  );

  app.post<{ Params: { enterpriseId: string; projectId: string; jobId: string } }>(
    '/api/enterprises/:enterpriseId/video-projects/:projectId/render/:jobId/cancel',
    async (request, reply) => {
      const { enterpriseId, projectId, jobId } = request.params;
      const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const actor = toVideoActor(enterpriseId, auth);
      const project = await cancelVideoRender(
        deps.db,
        studio,
        deps.chatEvents,
        actor,
        projectId,
        jobId,
      );
      return reply.send({ project });
    },
  );

  app.get<{
    Params: { enterpriseId: string; projectId: string; jobId: string };
    Querystring: { download?: string };
  }>(
    '/api/enterprises/:enterpriseId/video-projects/:projectId/render/:jobId/video',
    async (request, reply) => {
      const { enterpriseId, projectId, jobId } = request.params;
      const auth = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const actor = toVideoActor(enterpriseId, auth);
      await requireVisibleVideoProject(deps.db, actor, projectId, 'video.render.video');
      const [jobRow] = await deps.db
        .select()
        .from(videoRenderJobs)
        .where(and(eq(videoRenderJobs.id, jobId), eq(videoRenderJobs.enterpriseId, enterpriseId)));
      if (!jobRow || !jobRow.studioJobId) {
        throw new DomainError('NOT_FOUND', '成片暂不可用', { operation: 'video.render.video' });
      }
      const vid = await studio.fetchVideoBuffer(
        enterpriseId,
        jobRow.studioJobId,
        typeof request.headers.range === 'string' ? request.headers.range : undefined,
      );
      reply.header('content-type', vid.contentType || 'video/mp4');
      reply.header('accept-ranges', 'bytes');
      if (vid.contentRange) reply.header('content-range', vid.contentRange);
      if (request.query.download === '1') {
        reply.header('content-disposition', `attachment; filename="video-${projectId.slice(0, 8)}.mp4"`);
      }
      reply.header('content-length', String(vid.buffer.length));
      return reply.code(vid.status).send(vid.buffer);
    },
  );
}
