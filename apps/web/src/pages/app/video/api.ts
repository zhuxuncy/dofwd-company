import { apiRequest } from '../../../api/client';
import type {
  SpeechVoiceModelOption,
  VideoProjectDetail,
  VideoProjectSummary,
  WorkbenchPreviewResult,
  WorkspaceMediaItem,
} from './types';

export function videoMediaFileUrl(enterpriseId: string, fileId: string, download = false): string {
  return `/api/enterprises/${enterpriseId}/video-media/files/${fileId}${download ? '?download=1' : ''}`;
}

export function videoRenderOutputUrl(
  enterpriseId: string,
  projectId: string,
  jobId: string,
  download = false,
): string {
  return `/api/enterprises/${enterpriseId}/video-projects/${projectId}/render/${jobId}/video${download ? '?download=1' : ''}`;
}

export function videoSubtitleDownloadUrl(enterpriseId: string, projectId: string): string {
  return `/api/enterprises/${enterpriseId}/video-projects/${projectId}/subtitles.srt`;
}

export async function listVideoProjects(
  enterpriseId: string,
  filter?: { roomId?: string; campaignId?: string; scope?: 'all' | 'mine' | 'team' },
): Promise<VideoProjectSummary[]> {
  const params = new URLSearchParams();
  if (filter?.roomId) params.set('roomId', filter.roomId);
  if (filter?.campaignId) params.set('campaignId', filter.campaignId);
  if (filter?.scope) params.set('scope', filter.scope);
  const qs = params.toString();
  const res = await apiRequest<{ projects: VideoProjectSummary[] }>(
    `/api/enterprises/${enterpriseId}/video-projects${qs ? `?${qs}` : ''}`,
  );
  return res.projects;
}

export async function createVideoProject(
  enterpriseId: string,
  body: {
    script: string;
    title?: string;
    format?: 'landscape' | 'portrait';
    sourceMode?: 'text' | 'library';
    roomId?: string | null;
    campaignId?: string | null;
    visibility?: 'private' | 'team';
  },
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return res.project;
}

export async function getVideoProject(
  enterpriseId: string,
  projectId: string,
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}`,
  );
  return res.project;
}

export async function updateVideoProjectMeta(
  enterpriseId: string,
  projectId: string,
  body: {
    title?: string;
    visibility?: 'private' | 'team';
    campaignId?: string | null;
    sourceMode?: 'text' | 'library';
    archived?: boolean;
    director?: VideoProjectDetail['plan']['director'];
    canvas?: VideoProjectDetail['plan']['canvas'];
    expectedRevision?: number;
  },
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}`,
    { method: 'PATCH', body: JSON.stringify(body) },
  );
  return res.project;
}

export async function forkVideoProject(
  enterpriseId: string,
  projectId: string,
  title?: string,
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/fork`,
    { method: 'POST', body: JSON.stringify({ title }) },
  );
  return res.project;
}

export async function reviseVideoProjectScript(
  enterpriseId: string,
  projectId: string,
  body: {
    expectedRevision: number;
    rewrite?: Array<{ slot: string; text?: string; seconds?: number }>;
    storyboard?: Array<{ text: string; seconds?: number }>;
  },
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/revise`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return res.project;
}

export async function searchVideoWorkspaceMedia(
  enterpriseId: string,
  input?: { query?: string; kind?: 'image' | 'video' | 'audio'; limit?: number },
): Promise<WorkspaceMediaItem[]> {
  const params = new URLSearchParams();
  if (input?.query) params.set('query', input.query);
  if (input?.kind) params.set('kind', input.kind);
  if (input?.limit) params.set('limit', String(input.limit));
  const qs = params.toString();
  const res = await apiRequest<{ items: WorkspaceMediaItem[] }>(
    `/api/enterprises/${enterpriseId}/video-media/search${qs ? `?${qs}` : ''}`,
  );
  return res.items;
}

export async function fetchSpeechOptions(enterpriseId: string): Promise<SpeechVoiceModelOption[]> {
  const res = await apiRequest<{ models: SpeechVoiceModelOption[] }>(
    `/api/enterprises/${enterpriseId}/video-speech/options`,
  );
  return res.models;
}

export async function estimateSpeechCost(
  enterpriseId: string,
  body: { modelId: string; text?: string; durationMs?: number; isLocalFree?: boolean },
) {
  return apiRequest<{
    modelId: string;
    units: number;
    unitKind: 'characters' | 'milliseconds';
    estimatedMicroUsd: number;
    estimatedMicroCny: number;
    isLocalFree: boolean;
    rateHint: string;
  }>(`/api/enterprises/${enterpriseId}/video-speech/estimate`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function previewWorkbenchEdit(
  enterpriseId: string,
  projectId: string,
  expectedRevision: number,
  patch: Record<string, unknown>,
): Promise<WorkbenchPreviewResult> {
  const res = await apiRequest<{ preview: WorkbenchPreviewResult }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/preview`,
    { method: 'POST', body: JSON.stringify({ expectedRevision, patch }) },
  );
  return res.preview;
}

export async function editVideoWorkbench(
  enterpriseId: string,
  projectId: string,
  body: { expectedRevision: number; patch?: Record<string, unknown>; previewId?: string; label?: string },
): Promise<{ project: VideoProjectDetail; summary: string[] }> {
  return apiRequest<{ project: VideoProjectDetail; summary: string[] }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/edit`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export async function undoVideoWorkbench(
  enterpriseId: string,
  projectId: string,
  expectedRevision: number,
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/undo`,
    { method: 'POST', body: JSON.stringify({ expectedRevision }) },
  );
  return res.project;
}

export async function redoVideoWorkbench(
  enterpriseId: string,
  projectId: string,
  expectedRevision: number,
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/redo`,
    { method: 'POST', body: JSON.stringify({ expectedRevision }) },
  );
  return res.project;
}

export async function addWorkspaceCandidate(
  enterpriseId: string,
  projectId: string,
  body: { shotId: string; workspaceItemId: string; fileId?: string; expectedRevision?: number },
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/candidates`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return res.project;
}

export async function undoShotAdoption(
  enterpriseId: string,
  projectId: string,
  shotId: string,
  expectedRevision?: number,
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/shots/${encodeURIComponent(shotId)}/undo-adopt`,
    { method: 'POST', body: JSON.stringify({ expectedRevision }) },
  );
  return res.project;
}

export async function generateShotCandidateApi(
  enterpriseId: string,
  projectId: string,
  body: {
    shotId: string;
    kind: 'image' | 'video';
    prompt: string;
    providerId?: string;
    firstFrameFileId?: string;
    lastFrameFileId?: string;
    directorHint?: string;
    autoAdopt?: boolean;
    durationSeconds?: number;
    submissionId?: string;
  },
): Promise<{ project: VideoProjectDetail; candidateId: string }> {
  return apiRequest<{ project: VideoProjectDetail; candidateId: string }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/generate-shot`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export async function synthesizeProjectSpeechApi(
  enterpriseId: string,
  projectId: string,
  body: {
    operation: 'voice' | 'dialogue' | 'dubbing';
    modelId: string;
    voiceId?: string;
    providerId?: string;
    text: string;
    slot?: string;
    speaker?: string;
    offsetFrames?: number;
    delivery?: { speed?: number; emotion?: string };
    autoAdopt?: boolean;
    submissionId?: string;
  },
): Promise<{ project: VideoProjectDetail; key: string; isLocalFree: boolean; durationSeconds: number }> {
  return apiRequest(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/speech`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export async function transcribeProjectAudioApi(
  enterpriseId: string,
  projectId: string,
  body: { key: string; modelId?: string; submissionId?: string },
): Promise<{ project: VideoProjectDetail }> {
  return apiRequest(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/transcribe`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export async function fetchDialogueWaveform(
  enterpriseId: string,
  projectId: string,
  body: { key: string; range?: { startMs: number; endMs: number } },
): Promise<{ key: string; durationSeconds: number; range: { startMs: number; endMs: number } | null; peaks: number[] }> {
  return apiRequest(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/waveform`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export async function queryBoxSelectionApi(
  enterpriseId: string,
  projectId: string,
  body: { fromFrame: number; toFrame: number },
): Promise<{ keys: string[] }> {
  return apiRequest(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/selection`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export async function startVideoRenderApi(
  enterpriseId: string,
  projectId: string,
  requestId?: string,
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/render`,
    { method: 'POST', body: JSON.stringify({ requestId }) },
  );
  return res.project;
}

export async function pollVideoRenderStatusApi(
  enterpriseId: string,
  projectId: string,
  jobId: string,
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/render/${jobId}/status`,
  );
  return res.project;
}

export async function cancelVideoRenderApi(
  enterpriseId: string,
  projectId: string,
  jobId: string,
): Promise<VideoProjectDetail> {
  const res = await apiRequest<{ project: VideoProjectDetail }>(
    `/api/enterprises/${enterpriseId}/video-projects/${projectId}/render/${jobId}/cancel`,
    { method: 'POST', body: JSON.stringify({}) },
  );
  return res.project;
}
