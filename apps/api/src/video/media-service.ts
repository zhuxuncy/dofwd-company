import { createHash, randomUUID } from 'node:crypto';
import { DomainError, type ImageAspectRatio } from '@dofwd-company/contracts';
import {
  memberWorkspaceFiles,
  videoProjects,
  videoShotCandidates,
  videoSpeechRecords,
  type AppDatabase,
} from '@dofwd-company/db';
import {
  attachWorkspaceFileRecord,
  buildWorkspaceFileObjectKey,
  createWorkspaceItem,
} from '@dofwd-company/governance';
import { and, eq } from 'drizzle-orm';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import type { StorageService } from '../services/s3.js';
import { assertCanWriteVideo, requireVisibleVideoProject, resolveVideoMediaObject, type VideoActor } from './access.js';
import { hydrateVideoProject } from './project-service.js';
import type {
  HydratedVideoProject,
  VideoPlanData,
  VideoProjectFile,
  VideoTranscriptEntry,
} from './types.js';

export async function persistVideoAssetToWorkspace(
  db: AppDatabase,
  storage: StorageService,
  actor: VideoActor,
  input: {
    project: { id: string; title: string; visibility: string; campaignId: string | null };
    itemType: 'visual_asset' | 'copy_draft' | 'note';
    title: string;
    summary: string;
    filename: string;
    mimeType: string;
    buffer: Buffer;
  },
): Promise<{
  workspaceItemId: string;
  fileId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  objectKey: string;
}> {
  const isTeam = input.project.visibility === 'team' || Boolean(input.project.campaignId);
  const viewer = {
    userId: actor.userId,
    role: actor.role,
    permissions: actor.permissions,
  };
  const tags = ['video-studio', isTeam ? 'team' : 'private', `video-project:${input.project.id}`];
  if (input.project.campaignId) {
    tags.push(`campaign:${input.project.campaignId}`);
  }
  const item = await createWorkspaceItem(db, {
    enterpriseId: actor.enterpriseId,
    viewer,
    ownerType: isTeam ? 'ai_role' : 'human',
    ownerRoleKey: isTeam ? 'role_a04' : undefined,
    itemType: input.itemType,
    title: input.title.slice(0, 120),
    summary: input.summary.slice(0, 300),
    content: '',
    tags,
    // Do not set sourceCampaignId here: member_ws_items_campaign_ai_role_uq limits
    // ai_role rows to one draft per campaign, while video production archives multiple
    // assets (shots, voiceovers, final MP4, SRT). Campaign linkage lives on video_projects
    // and campaign_assets.
  });

  const fileId = randomUUID();
  const sha256 = createHash('sha256').update(input.buffer).digest('hex');
  const safeName = input.filename.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
  const objectKey = buildWorkspaceFileObjectKey(actor.enterpriseId, item.id, fileId, safeName);

  await storage.putObject({
    key: objectKey,
    body: input.buffer,
    contentType: input.mimeType,
    sha256,
  });

  const fileRec = await attachWorkspaceFileRecord(db, {
    id: fileId,
    enterpriseId: actor.enterpriseId,
    itemId: item.id,
    viewer,
    filename: safeName,
    objectKey,
    mimeType: input.mimeType,
    sizeBytes: input.buffer.length,
    sha256,
  });

  return {
    workspaceItemId: item.id,
    fileId: fileRec.id,
    filename: safeName,
    mimeType: input.mimeType,
    sizeBytes: input.buffer.length,
    sha256,
    objectKey,
  };
}

export async function generateShotCandidate(
  db: AppDatabase,
  gateway: ModelGatewayClient,
  storage: StorageService,
  actor: VideoActor,
  projectId: string,
  input: {
    shotId: string;
    kind: 'image' | 'video';
    prompt: string;
    providerId?: string;
    submissionId: string;
    firstFrameFileId?: string;
    lastFrameFileId?: string;
    directorHint?: string;
    autoAdopt?: boolean;
    durationSeconds?: number;
  },
): Promise<{ project: HydratedVideoProject; candidateId: string }> {
  assertCanWriteVideo(actor, 'video.shot.generate');
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.shot.generate');
  const plan = row.planJson as unknown as VideoPlanData;
  const shot = plan.shots.find((s) => s.id === input.shotId || s.slot === input.shotId);
  if (!shot) throw new DomainError('NOT_FOUND', `镜头 ${input.shotId} 不存在`, { operation: 'video.shot.generate' });

  const effectivePrompt = input.directorHint?.trim()
    ? `${input.prompt.trim()}\n[视觉一致性参考] ${input.directorHint.trim()}`
    : input.prompt.trim();

  let firstFrameBase64: string | undefined;
  let firstFrameMimeType: string | undefined;
  if (input.kind === 'video' && input.firstFrameFileId) {
    const ff = await resolveVideoMediaObject(db, actor.enterpriseId, input.firstFrameFileId);
    if (ff) {
      const obj = await storage.getObjectBuffer(ff.objectKey);
      firstFrameBase64 = obj.buffer.toString('base64');
      firstFrameMimeType = ff.mimeType;
    }
  }

  let savedFile: VideoProjectFile;
  let modelRequestId: string | undefined;
  if (input.kind === 'image') {
    const aspectRatio: ImageAspectRatio = row.format === 'landscape' ? '16:9' : '9:16';
    const generated = await gateway.generateImage({
      enterpriseId: actor.enterpriseId,
      userId: actor.userId,
      providerId: input.providerId,
      campaignId: row.campaignId ?? undefined,
      requestId: input.submissionId,
      purpose: 'video_studio_shot_image',
      prompt: effectivePrompt,
      aspectRatio,
    });
    const buffer = Buffer.from(generated.imageBase64, 'base64');
    const ext = generated.mimeType === 'image/jpeg' ? 'jpg' : generated.mimeType === 'image/webp' ? 'webp' : 'png';
    const stored = await persistVideoAssetToWorkspace(db, storage, actor, {
      project: row,
      itemType: 'visual_asset',
      title: `${row.title} · ${shot.slot} 分镜图`,
      summary: effectivePrompt,
      filename: `${shot.slot}-${input.submissionId.slice(0, 8)}.${ext}`,
      mimeType: generated.mimeType,
      buffer,
    });
    modelRequestId = generated.request.id;
    savedFile = {
      slot: shot.slot,
      workspaceItemId: stored.workspaceItemId,
      fileId: stored.fileId,
      name: stored.filename,
      mimeType: stored.mimeType,
      sizeBytes: stored.sizeBytes,
      sha256: stored.sha256,
    };
  } else {
    const generated = await gateway.generateVideo({
      enterpriseId: actor.enterpriseId,
      userId: actor.userId,
      providerId: input.providerId,
      campaignId: row.campaignId ?? undefined,
      requestId: input.submissionId,
      purpose: 'video_studio_shot_video',
      prompt: effectivePrompt,
      durationSeconds: input.durationSeconds ?? 5,
      firstFrameBase64,
      firstFrameMimeType,
      aspectRatio: row.format as 'landscape' | 'portrait',
    });
    const buffer = Buffer.from(generated.mediaBase64, 'base64');
    const stored = await persistVideoAssetToWorkspace(db, storage, actor, {
      project: row,
      itemType: 'visual_asset',
      title: `${row.title} · ${shot.slot} 视频片段`,
      summary: effectivePrompt,
      filename: `${shot.slot}-${input.submissionId.slice(0, 8)}.mp4`,
      mimeType: generated.mimeType || 'video/mp4',
      buffer,
    });
    modelRequestId = generated.request.id;
    savedFile = {
      slot: shot.slot,
      workspaceItemId: stored.workspaceItemId,
      fileId: stored.fileId,
      name: stored.filename,
      mimeType: stored.mimeType,
      sizeBytes: stored.sizeBytes,
      sha256: stored.sha256,
    };
  }

  const [cand] = await db
    .insert(videoShotCandidates)
    .values({
      enterpriseId: actor.enterpriseId,
      projectId,
      shotId: shot.id,
      baseRevision: row.revision,
      kind: input.kind,
      workspaceItemId: savedFile.workspaceItemId,
      modelRequestId,
      fileJson: savedFile as unknown as Record<string, unknown>,
      createdByUserId: actor.userId,
    })
    .returning();

  // Optional autoAdopt for batch missing-shot fill: adopt immediately when slot has no visual file yet.
  if (input.autoAdopt) {
    const currentFiles = (row.filesJson as unknown as VideoProjectFile[]) ?? [];
    const hasVisual = currentFiles.some((f) => f.slot === shot.slot && !f.dialogue);
    if (!hasVisual) {
      const nextFiles = [...currentFiles.filter((f) => f.slot !== shot.slot), savedFile];
      await db
        .update(videoProjects)
        .set({
          filesJson: nextFiles as unknown as Array<Record<string, unknown>>,
          revision: row.revision + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(videoProjects.id, projectId), eq(videoProjects.enterpriseId, actor.enterpriseId)));
    }
  }

  const project = await hydrateVideoProject(db, actor, projectId);
  return { project, candidateId: cand?.id ?? '' };
}

export async function synthesizeProjectSpeech(
  db: AppDatabase,
  gateway: ModelGatewayClient,
  storage: StorageService,
  actor: VideoActor,
  projectId: string,
  input: {
    operation: 'voice' | 'dialogue' | 'dubbing';
    submissionId: string;
    modelId: string;
    voiceId?: string;
    providerId?: string;
    text: string;
    slot?: string;
    speaker?: string;
    offsetFrames?: number;
    delivery?: { speed?: number; emotion?: string };
    autoAdopt?: boolean;
  },
): Promise<{ project: HydratedVideoProject; key: string; isLocalFree: boolean; durationSeconds: number }> {
  assertCanWriteVideo(actor, 'video.speech.synthesize');
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.speech.synthesize');

  // Strict idempotency check per enterprise + submissionId
  const [existing] = await db
    .select()
    .from(videoSpeechRecords)
    .where(
      and(
        eq(videoSpeechRecords.enterpriseId, actor.enterpriseId),
        eq(videoSpeechRecords.submissionId, input.submissionId),
      ),
    );
  if (existing) {
    if (existing.state === 'succeeded') {
      const project = await hydrateVideoProject(db, actor, projectId);
      const resultKey = String((existing.resultJson as Record<string, unknown>).key ?? '');
      return {
        project,
        key: resultKey,
        isLocalFree: existing.isLocalFree,
        durationSeconds: Math.max(0.1, existing.durationMs / 1000),
      };
    }
    throw new DomainError('CONFLICT', '相同 submissionId 的配音请求正在处理或已记录，请勿重复提交', {
      operation: 'video.speech.synthesize',
    });
  }

  const isKnownFree = input.modelId === 'macos-speech' || input.modelId === 'synthetic-mock-speech';
  const [record] = await db
    .insert(videoSpeechRecords)
    .values({
      enterpriseId: actor.enterpriseId,
      projectId,
      submissionId: input.submissionId,
      operation: input.operation,
      shotId: input.slot ?? null,
      speaker: input.speaker ?? null,
      textContent: input.text,
      modelId: input.modelId,
      voiceId: input.voiceId ?? null,
      isLocalFree: isKnownFree,
      units: Array.from(input.text).length,
      state: 'pending',
      createdByUserId: actor.userId,
    })
    .returning();

  try {
    const out = await gateway.synthesizeSpeech({
      enterpriseId: actor.enterpriseId,
      userId: actor.userId,
      providerId: input.providerId,
      modelId: input.modelId,
      voiceId: input.voiceId,
      text: input.text,
      delivery: input.delivery,
      submissionId: input.submissionId,
      campaignId: row.campaignId ?? undefined,
    });
    const buffer = Buffer.from(out.wavBase64, 'base64');
    const slotKey =
      input.operation === 'voice'
        ? 'audio'
        : `dlg_${input.submissionId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}`;

    const stored = await persistVideoAssetToWorkspace(db, storage, actor, {
      project: row,
      itemType: 'visual_asset',
      title: `${row.title} · ${input.operation === 'voice' ? '全片旁白' : `${input.slot ?? ''} ${input.speaker ?? '对白'}`}`.trim(),
      summary: input.text,
      filename: `${slotKey}.wav`,
      mimeType: 'audio/wav',
      buffer,
    });

    const durationSeconds = Number((out.durationMs / 1000).toFixed(3));
    const files = structuredClone((row.filesJson as unknown as VideoProjectFile[]) ?? []);
    if (input.operation === 'voice' && input.autoAdopt) {
      const next = files.filter((f) => f.slot !== 'audio');
      next.push({
        slot: 'audio',
        workspaceItemId: stored.workspaceItemId,
        fileId: stored.fileId,
        name: stored.filename,
        mimeType: 'audio/wav',
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
      });
      await db
        .update(videoProjects)
        .set({ filesJson: next as unknown as Array<Record<string, unknown>>, revision: row.revision + 1, updatedAt: new Date() })
        .where(eq(videoProjects.id, projectId));
    } else if (input.operation !== 'voice') {
      const targetSlot = input.slot || (row.planJson as unknown as VideoPlanData).shots[0]?.slot || 'S01';
      files.push({
        slot: slotKey,
        workspaceItemId: stored.workspaceItemId,
        fileId: stored.fileId,
        name: stored.filename,
        mimeType: 'audio/wav',
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        dialogue: {
          slot: targetSlot,
          speaker: input.speaker,
          text: input.text,
          offsetFrames: input.offsetFrames ?? 0,
          durationSeconds,
          modelId: out.modelId,
          voiceId: out.voiceId,
          delivery: input.delivery,
          adopted: input.autoAdopt ?? false,
        },
      });
      await db
        .update(videoProjects)
        .set({ filesJson: files as unknown as Array<Record<string, unknown>>, revision: row.revision + 1, updatedAt: new Date() })
        .where(eq(videoProjects.id, projectId));
    }

    if (record) {
      await db
        .update(videoSpeechRecords)
        .set({
          state: 'succeeded',
          isLocalFree: out.isLocalFree,
          durationMs: out.durationMs,
          costMicroUsd: out.costMicroUsd,
          costMicroCny: out.costMicroCny,
          workspaceItemId: stored.workspaceItemId,
          resultJson: { key: slotKey, fileId: stored.fileId, filename: stored.filename },
          updatedAt: new Date(),
        })
        .where(eq(videoSpeechRecords.id, record.id));
    }

    const project = await hydrateVideoProject(db, actor, projectId);
    return { project, key: slotKey, isLocalFree: out.isLocalFree, durationSeconds };
  } catch (err) {
    if (record) {
      await db
        .update(videoSpeechRecords)
        .set({
          state: 'failed',
          resultJson: { error: err instanceof Error ? err.message : String(err) },
          updatedAt: new Date(),
        })
        .where(eq(videoSpeechRecords.id, record.id));
    }
    throw err;
  }
}

export async function transcribeProjectAudio(
  db: AppDatabase,
  gateway: ModelGatewayClient,
  storage: StorageService,
  actor: VideoActor,
  projectId: string,
  input: { key: string; modelId?: string; submissionId: string },
): Promise<{ project: HydratedVideoProject; transcript: VideoTranscriptEntry }> {
  assertCanWriteVideo(actor, 'video.speech.transcribe');
  const row = await requireVisibleVideoProject(db, actor, projectId, 'video.speech.transcribe');
  const files = (row.filesJson as unknown as VideoProjectFile[]) ?? [];
  const target = files.find((f) => f.slot === input.key);
  if (!target) {
    throw new DomainError('NOT_FOUND', `未找到要识别的音频槽位 ${input.key}`, { operation: 'video.speech.transcribe' });
  }
  const fileRec = await resolveVideoMediaObject(db, actor.enterpriseId, target.fileId);
  if (!fileRec) throw new DomainError('NOT_FOUND', '音频文件已不存在', { operation: 'video.speech.transcribe' });

  const { buffer } = await storage.getObjectBuffer(fileRec.objectKey);
  const res = await gateway.transcribeSpeech({
    enterpriseId: actor.enterpriseId,
    modelId: input.modelId,
    textHint: target.dialogue?.text,
    durationMs: target.dialogue ? Math.round(target.dialogue.durationSeconds * 1000) : undefined,
    audioBase64: buffer.toString('base64'),
    submissionId: input.submissionId,
  });

  const transcript: VideoTranscriptEntry = {
    key: input.key,
    scope: target.dialogue?.clip?.range ? 'piece' : 'recording',
    text: res.text,
    words: res.words,
    cues: res.cues,
    durationMs: res.durationMs,
    createdAt: new Date().toISOString(),
  };

  const nextTranscripts = {
    ...((row.transcriptsJson as unknown as Record<string, VideoTranscriptEntry>) ?? {}),
    [input.key]: transcript,
  };

  await db.transaction(async (tx) => {
    await tx.insert(videoSpeechRecords).values({
      enterpriseId: actor.enterpriseId,
      projectId,
      submissionId: input.submissionId,
      operation: 'transcribe',
      shotId: target.dialogue?.slot ?? null,
      speaker: target.dialogue?.speaker ?? null,
      textContent: res.text,
      modelId: res.modelId,
      isLocalFree: res.isLocalFree,
      units: res.durationMs,
      durationMs: res.durationMs,
      costMicroUsd: res.costMicroUsd,
      costMicroCny: res.costMicroCny,
      state: 'succeeded',
      resultJson: { key: input.key, wordCount: res.words.length },
      createdByUserId: actor.userId,
    });
    await tx
      .update(videoProjects)
      .set({ transcriptsJson: nextTranscripts as unknown as Record<string, unknown>, updatedAt: new Date() })
      .where(eq(videoProjects.id, projectId));
  });

  const project = await hydrateVideoProject(db, actor, projectId);
  return { project, transcript };
}
