import type { CaptionCue, CaptionStyle, DialogueClip, GainCurves } from '@dofwd-company/video-core';

export interface VideoShot {
  id: string;
  slot: string;
  text: string;
  frames: number;
}

export interface VideoDirectorCharacter {
  id: string;
  name: string;
  appearance: string;
  shotSlots: string[];
  referenceFileId?: string;
  referenceName?: string;
}

export interface VideoShotFramePlan {
  firstFrameFileId?: string;
  firstFrameName?: string;
  lastFrameFileId?: string;
  lastFrameName?: string;
  inheritPrevLastFrame?: boolean;
}

export interface VideoDirectorState {
  characters: VideoDirectorCharacter[];
  sharedFirstFrameFileId?: string;
  sharedFirstFrameName?: string;
  shotFrames: Record<string, VideoShotFramePlan>;
}

export interface VideoCanvasState {
  nodes: Record<string, { x: number; y: number }>;
  zoom?: number;
  panX?: number;
  panY?: number;
}

export interface VideoPlanData {
  planHash: string;
  script: string;
  format: 'landscape' | 'portrait';
  source: 'text' | 'library';
  fps: number;
  timelineVersion?: 1;
  shots: VideoShot[];
  director?: VideoDirectorState;
  canvas?: VideoCanvasState;
  archived?: boolean;
}

export interface VideoDialogueMeta {
  slot: string;
  speaker?: string;
  text: string;
  offsetFrames: number;
  durationSeconds: number;
  modelId: string;
  voiceId?: string;
  delivery?: { speed?: number; emotion?: string };
  adopted?: boolean;
  clip?: DialogueClip;
}

export interface VideoProjectFile {
  slot: string;
  workspaceItemId: string;
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  dialogue?: VideoDialogueMeta;
}

export interface VideoTimelineClip {
  shotId: string;
  inFrame: number;
  outFrame: number;
  sourceVideo?: true;
  keepAudio?: true;
}

export interface VideoOverlayKey {
  frame: number;
  x: number;
  y: number;
  size: number;
}

export interface VideoOverlayLayer {
  slot: string;
  sourceSlot: string;
  track: number;
  startFrame: number;
  endFrame: number;
  sourceFrame: number;
  speed: number;
  keys: VideoOverlayKey[];
}

export interface VideoTransition {
  color: 'black' | 'white';
  frames: number;
}

export interface VideoTimelineData {
  version: 1;
  fps: number;
  clips: VideoTimelineClip[];
  layers?: VideoOverlayLayer[];
  transition?: VideoTransition;
}

export interface VideoMixSettings {
  originalPercent: number;
  dialoguePercent: number;
  musicPercent: number;
  musicStartMs?: number;
  musicEndMs?: number;
  duckPercent?: number;
  musicOffsetMs?: number;
  musicFadeInMs?: number;
  musicFadeOutMs?: number;
  keyframes?: GainCurves;
}

export interface VideoSubtitleSettings {
  enabled: boolean;
  style?: CaptionStyle;
  original?: CaptionCue[];
  corrections: Record<string, string>;
  characterMs?: Record<string, number[]>;
  characterEndMs?: Record<string, number[]>;
}

export interface VideoAudioSettings {
  mix?: VideoMixSettings | null;
  subtitles?: VideoSubtitleSettings;
}

export interface VideoCastEntry {
  speaker: string;
  modelId: string;
  voiceId: string;
  sourceKey?: string;
}

export interface VideoTranscriptEntry {
  key: string;
  scope: 'recording' | 'piece';
  text: string;
  words: Array<{ text: string; startMs: number; endMs: number }>;
  cues: Array<{ startMs: number; endMs: number; text: string }>;
  durationMs: number;
  createdAt: string;
}

export interface VideoSpeechUsageSummary {
  synthesisCharacters: number;
  recognitionMilliseconds: number;
  costMicroUsd: number;
  costMicroCny: number;
  heldMicroUsd: number;
  localFreeCount: number;
  pendingCount: number;
  unknownCount: number;
  failedCount: number;
  records: Array<{
    id: string;
    operation: string;
    shotId: string | null;
    speaker: string | null;
    modelId: string;
    voiceId: string | null;
    isLocalFree: boolean;
    units: number;
    durationMs: number;
    costMicroUsd: number;
    costMicroCny: number;
    state: string;
    createdAt: string;
  }>;
}

export interface VideoProjectSummary {
  id: string;
  title: string;
  revision: number;
  format: 'landscape' | 'portrait';
  sourceMode: 'text' | 'library';
  visibility: 'private' | 'team';
  roomId: string | null;
  campaignId: string | null;
  shotCount: number;
  fileCount: number;
  status: string;
  stage: string | null;
  outputWorkspaceItemId: string | null;
  previousProjectId: string | null;
  archived?: boolean;
  updatedAt: string;
  createdAt: string;
}

export interface VideoProjectDetail {
  id: string;
  enterpriseId: string;
  roomId: string | null;
  campaignId: string | null;
  visibility: 'private' | 'team';
  createdByUserId: string;
  title: string;
  revision: number;
  format: 'landscape' | 'portrait';
  sourceMode: 'text' | 'library';
  planHash: string;
  plan: VideoPlanData;
  files: VideoProjectFile[];
  timeline: VideoTimelineData | null;
  audioSettings: VideoAudioSettings | null;
  cast: VideoCastEntry[];
  transcripts: Record<string, VideoTranscriptEntry>;
  previousProjectId: string | null;
  previousRevision: number | null;
  canUndo: boolean;
  canRedo: boolean;
  undoDepth: number;
  redoDepth: number;
  undoKind: string | null;
  redoKind: string | null;
  candidates: Array<{
    id: string;
    shotId: string;
    baseRevision: number;
    kind: string;
    workspaceItemId: string | null;
    file: VideoProjectFile | null;
    createdAt: string;
  }>;
  undoableAdoptions: Record<string, boolean>;
  speechUsage: VideoSpeechUsageSummary;
  activeRenderJob: {
    id: string;
    requestId: string;
    studioJobId: string | null;
    status: string;
    stage: string | null;
    progress: Record<string, unknown>;
    outputWorkspaceItemId: string | null;
    subtitleWorkspaceItemId: string | null;
    campaignVideoAssetId: string | null;
    campaignSubtitleAssetId: string | null;
    resultSha256: string | null;
    resultSizeBytes: number | null;
    errorMessage: string | null;
    createdAt: string;
    updatedAt: string;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface SpeechVoiceModelOption {
  id: string;
  label: string;
  providerKind: 'local' | 'cloud' | 'synthetic_mock';
  providerId?: string;
  vendor: string;
  isLocalFree: boolean;
  supportsDelivery: boolean;
  supportsTranscribe: boolean;
  voices: Array<{ id: string; label: string; locale?: string }>;
  rateHint: string;
}

export interface WorkspaceMediaItem {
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
}

export interface PreparedVideoAction {
  preparedId: string;
  projectId: string;
  roomId?: string;
  operation:
    | 'shot_image'
    | 'shot_video'
    | 'batch_missing'
    | 'voice'
    | 'dialogue'
    | 'dubbing'
    | 'transcribe'
    | 'render';
  shotId?: string;
  slot?: string;
  speaker?: string;
  text?: string;
  prompt?: string;
  modelId?: string;
  voiceId?: string;
  key?: string;
  offsetFrames?: number;
  delivery?: { speed?: number; emotion?: string };
  requiresHumanConfirmation: boolean;
  createdAt: string;
}

export interface WorkbenchPreviewResult {
  previewId: string | null;
  baseRevision: number;
  summary: string[];
  timeline: VideoTimelineData;
  audioSettings: VideoAudioSettings;
}
