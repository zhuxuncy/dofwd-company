export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type AuthSessionScope = 'user' | 'admin';

const authExpiredListeners: Record<AuthSessionScope, Set<() => void>> = {
  user: new Set(),
  admin: new Set(),
};

export function subscribeAuthExpired(scope: AuthSessionScope, listener: () => void): () => void {
  authExpiredListeners[scope].add(listener);
  return () => {
    authExpiredListeners[scope].delete(listener);
  };
}

function notifyAuthExpiredIfApplicable(path: string, status: number): void {
  if (status !== 401) return;
  const pathname = path.split(/[?#]/, 1)[0] ?? path;
  if (pathname.startsWith('/api/admin/')) {
    if (
      pathname === '/api/admin/auth/login' ||
      pathname === '/api/admin/auth/logout' ||
      pathname === '/api/admin/auth/me'
    ) {
      return;
    }
    for (const listener of authExpiredListeners.admin) listener();
    return;
  }
  if (
    !pathname.startsWith('/api/') ||
    pathname === '/api/auth/login' ||
    pathname === '/api/auth/register' ||
    pathname === '/api/auth/logout' ||
    pathname === '/api/auth/me' ||
    pathname === '/api/auth/config' ||
    pathname.startsWith('/api/public/')
  ) {
    return;
  }
  for (const listener of authExpiredListeners.user) listener();
}

function parseResponsePayload(text: string): { data: Record<string, unknown> | null; parseError: boolean } {
  if (!text) return { data: null, parseError: false };
  try {
    return { data: JSON.parse(text) as Record<string, unknown>, parseError: false };
  } catch {
    return { data: null, parseError: true };
  }
}

function friendlyHttpFallbackMessage(status: number, fallbackLabel: string): string {
  if (status === 502 || status === 503 || status === 504) {
    return '后端服务暂时不可用或正在重启，请稍后重试';
  }
  if (status === 401) {
    return '登录状态已失效，请重新登录';
  }
  return `${fallbackLabel} (${status})`;
}

async function fetchWithNetworkErrorHandling(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(path, init);
  } catch (err) {
    // Preserve AbortError so callers like EnterpriseDshTransport can handle cancellations cleanly.
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    if (err instanceof Error && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', '无法连接到服务器，请确认后端服务已启动后重试');
  }
}

function throwApiErrorFromResponse(
  path: string,
  status: number,
  data: Record<string, unknown> | null,
  fallbackLabel: string,
): never {
  notifyAuthExpiredIfApplicable(path, status);
  const err = (data?.error as { code?: string; message?: string; details?: Record<string, unknown> } | undefined);
  throw new ApiError(
    status,
    err?.code ?? 'HTTP_ERROR',
    err?.message ?? friendlyHttpFallbackMessage(status, fallbackLabel),
    err?.details,
  );
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...(options.headers as Record<string, string> | undefined) };
  if (options.body !== undefined && !headers['content-type']) {
    headers['content-type'] = 'application/json';
  }
  const response = await fetchWithNetworkErrorHandling(path, {
    ...options,
    headers,
    credentials: 'include',
  });
  const text = await response.text();
  const { data } = parseResponsePayload(text);
  if (!response.ok) {
    throwApiErrorFromResponse(path, response.status, data, '请求失败');
  }
  return data as T;
}

export interface UserInfo {
  id: string;
  email: string;
  displayName: string;
}

export type ProductDemoLoginStatus =
  | 'never'
  | 'ok'
  | 'needs_human_verification'
  | 'auth_failed'
  | 'error';

export interface ProductDemoAccountView {
  id: string;
  enterpriseId: string;
  label: string;
  baseUrl: string;
  loginUrl: string | null;
  allowedHosts: string[];
  usernameHint: string;
  hasPassword: boolean;
  hasSavedSession: boolean;
  loginHints: {
    usernameSelector?: string;
    passwordSelector?: string;
    submitSelector?: string;
    postLoginIndicator?: string;
  };
  enabled: boolean;
  lastLoginStatus: ProductDemoLoginStatus;
  lastLoginMessage: string | null;
  lastVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminInfo {
  id: string;
  username: string;
  displayName: string;
  isOwner: boolean;
}

export interface EnterpriseStats {
  projectCount: number;
  campaignCount: number;
  activeLeadCount: number;
  pendingDraftCount: number;
  activeStopCount: number;
  humanMemberCount?: number;
  aiStaffCount?: number;
}

export interface EnterpriseDefaultHandoff {
  defaultReviewerUserId?: string;
  defaultPublisherByPlatform?: Record<string, string>;
}

export interface EnterpriseSummary {
  id: string;
  slug: string;
  name: string;
  template: 'robot-marketing' | 'airumo-sandbox';
  status: string;
  role: 'owner' | 'admin' | 'member';
  permissions?: EnterprisePermission[];
  dualReviewEnabled?: boolean;
  xhsOverseasModelGuardEnabled?: boolean;
  defaultHandoff?: EnterpriseDefaultHandoff | null;
  createdAt: string;
  logoUrl?: string | null;
  stats?: EnterpriseStats;
}

export interface ActorRecord {
  id: string;
  kind: 'human' | 'ai_agent';
  subjectCode: string;
  displayName: string;
  principalKey: string;
  relatedActorIds: string[];
  roles: string[];
  capabilities: string[];
  rights: string[];
  active: boolean;
}

export interface DutyRecord {
  id: string;
  dutyKey: string;
  version: number;
  name: string;
  capability: string;
  requiredRight: string;
  independentKind: string | null;
  outputSpec: string;
  acceptanceSpec: string;
  retired: boolean;
  suspended: boolean;
}

export interface ProjectRecord {
  id: string;
  code: string;
  name: string;
  objective: string;
  active: boolean;
  budgetLimit: number;
  targetCount: number;
  deadlineAt: string;
  channelsJson: string[];
  version?: number;
  archivedAt?: string | null;
}

export interface BindingRecord {
  id: string;
  actorId: string;
  roleCode: string;
  dutyKey: string;
  dutyVersion: number;
  relation: 'lead' | 'execute' | 'assist' | 'review';
  projectScope: string;
  purpose: string;
  status: 'draft' | 'scheduled' | 'active' | 'revoked' | 'expired';
  effectiveFrom: string;
  effectiveUntil: string;
  controlRevision: number | null;
  createdAt: string;
}

export interface StopRecord {
  id: string;
  projectScope: string;
  mode: 'stop' | 'takeover';
  reason: string;
  active: boolean;
  controlRevision: number;
  createdAt: string;
  liftedAt: string | null;
}

export interface ControlHistoryRecord {
  id: string;
  revision: number;
  actionType: string;
  summary: string;
  createdAt: string;
}

export interface DutyCoverageItem {
  dutyKey: string;
  version: number;
  name: string;
  independentKind: string | null;
  optional?: boolean;
  status: 'active' | 'vacant' | 'conflict' | 'stopped';
  leadActorName: string | null;
  leadActorKind: 'human' | 'ai_agent' | null;
  reason: string | null;
}

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ControlSnapshot {
  revision: number;
  updatedAt: string;
  actors: ActorRecord[];
  duties: DutyRecord[];
  projects: ProjectRecord[];
  bindings: BindingRecord[];
  stops: StopRecord[];
  history: ControlHistoryRecord[];
  dutyCoverage: DutyCoverageItem[];
}

export interface DraftEvaluation {
  valid: boolean;
  diffs: Array<{
    bindingId: string;
    actorName: string;
    dutyKey: string;
    dutyName: string;
    relation: string;
    projectScope: string;
    nextStatus: 'active' | 'scheduled';
    effectiveFrom: string;
    effectiveUntil: string;
  }>;
  conflicts: Array<{
    bindingId: string;
    code: string;
    message: string;
  }>;
  warnings: string[];
}

export interface AuditLogRecord {
  id: string;
  enterpriseId: string | null;
  scope: string;
  actorType: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string | null;
  outcome: string;
  reason: string | null;
  metadataJson: Record<string, unknown>;
  createdAt: string;
}

export interface EvidenceFileRecord {
  id: string;
  evidenceItemId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
}

export interface EvidenceItemRecord {
  id: string;
  enterpriseId: string;
  projectCode: string | null;
  code: string;
  version: number;
  title: string;
  claimText: string;
  sourceType: 'claim' | 'document' | 'asset';
  status: 'active' | 'pending_source' | 'example_level' | 'revoked';
  revokedAt: string | null;
  revokedReason: string | null;
  createdAt: string;
  updatedAt: string;
  files: EvidenceFileRecord[];
}

export interface ProjectBudgetSummary {
  projectId: string;
  projectCode: string;
  projectName: string;
  budgetLimit: number;
  reservedUnits: number;
  settledUnits: number;
  reconcileUnits: number;
  committedUnits: number;
  remainingUnits: number;
}

export interface BudgetReservationRecord {
  id: string;
  projectCode: string;
  taskKey: string;
  units: number;
  status: 'reserved' | 'settled' | 'released' | 'reconcile_required';
  reason: string | null;
  createdAt: string;
}

export interface EnterpriseBudgetResponse {
  totals: {
    budgetLimit: number;
    reservedUnits: number;
    settledUnits: number;
    reconcileUnits: number;
    remainingUnits: number;
  };
  projects: ProjectBudgetSummary[];
  reservations: BudgetReservationRecord[];
}

export type ModelProviderKind = 'openai_compatible' | 'gemini' | 'anthropic' | 'synthetic_mock';
export type ModelVendor =
  | 'deepseek'
  | 'qwen'
  | 'openai'
  | 'kimi'
  | 'minimax'
  | 'anthropic'
  | 'gemini'
  | 'custom'
  | 'synthetic_mock';
export type ModelRegion = 'default' | 'cn' | 'intl';
export type ModelPurpose = 'chat' | 'reasoning' | 'vision' | 'image' | 'video' | 'audio';
export type ModelPurposeScope = 'chat' | 'image' | 'video' | 'audio';
export type ModelDefaultMode = 'enterprise' | 'platform' | 'custom';
export type ModelReasoningMode = 'auto' | 'none' | 'toggle' | 'levels' | 'always';
export type ModelPricingCurrency = 'CNY' | 'USD';

export interface ModelPricing {
  currency: ModelPricingCurrency;
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion?: number | null;
  cacheWritePerMillion?: number | null;
  perImage?: number | null;
  perSecond?: number | null;
  perThousandChars?: number | null;
  source?: 'custom' | 'official';
}

export interface ModelCapabilities {
  chat: boolean;
  reasoning: boolean;
  vision: boolean;
  image: boolean;
  video: boolean;
  audio: boolean;
  imageOnly: boolean;
  audioOnly: boolean;
  mediaOnly: boolean;
}

export interface VendorPresetRecord {
  id: ModelVendor;
  name: string;
  providerKind: ModelProviderKind;
  regions: ModelRegion[];
  baseUrls: Partial<Record<ModelRegion, string>>;
  sampleModels: Record<ModelPurposeScope, string>;
  supportsImageScope: boolean;
  supportsVideoScope: boolean;
  supportsAudioScope: boolean;
  requiresBaseUrl: boolean;
  requiresApiKey: boolean;
}

export interface ModelConnectionRecord {
  id: string;
  scope: 'platform' | 'enterprise' | 'personal';
  enterpriseId: string | null;
  ownerUserId: string | null;
  providerKind: ModelProviderKind;
  vendor: ModelVendor;
  region: ModelRegion;
  name: string;
  baseUrl: string;
  keyHint: string | null;
  hasApiKey: boolean;
  enabled: boolean;
  discoveredModelsJson: string[];
  discoveredModelCapsJson?: Record<string, string[]>;
  modelsSyncedAt: string | null;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ModelSelectionRef {
  connectionId: string;
  model: string;
}

export interface ModelProviderRecord {
  id: string;
  connectionId?: string | null;
  connectionEnabled?: boolean;
  connectionName?: string | null;
  effectiveEnabled?: boolean;
  scope: 'platform' | 'enterprise' | 'personal';
  enterpriseId: string | null;
  ownerUserId: string | null;
  providerKind: ModelProviderKind;
  vendor: ModelVendor;
  region: ModelRegion;
  purposeScope: ModelPurposeScope;
  reasoningMode: ModelReasoningMode;
  name: string;
  baseUrl: string;
  defaultModel: string;
  keyHint: string | null;
  pricingJson: ModelPricing | null;
  enabled: boolean;
  isDefault: boolean;
  isReasoningDefault?: boolean;
  isVisionDefault?: boolean;
  isImageDefault: boolean;
  isVideoDefault: boolean;
  isAudioDefault: boolean;
  capabilities: ModelCapabilities;
  createdAt: string;
  updatedAt: string;
}

export interface AccountModelDefaultsResponse {
  mode: ModelDefaultMode | 'personal';
  version: number;
  choices: Record<ModelPurpose, string | null>;
  inherited: Record<ModelPurpose, string | null>;
  enterprise?: Record<ModelPurpose, string | null>;
  personal: Record<ModelPurpose, string | null>;
  effective: Record<ModelPurpose, string | null>;
  candidates: Record<ModelPurpose, string[]>;
  invalidPurposes: ModelPurpose[];
  items: ModelProviderRecord[];
}

export interface EnterpriseModelDefaultsResponse {
  mode: ModelDefaultMode;
  version: number;
  canManageModels: boolean;
  choices: Record<ModelPurpose, string | null>;
  inherited: Record<ModelPurpose, string | null>;
  enterprise: Record<ModelPurpose, string | null>;
  effective: Record<ModelPurpose, string | null>;
  candidates: Record<ModelPurpose, string[]>;
  invalidPurposes: ModelPurpose[];
  items: ModelProviderRecord[];
}

export interface EnterpriseModelCatalogResponse {
  vendors: VendorPresetRecord[];
  curatedModels: Record<ModelVendor, string[]>;
  canManageModels: boolean;
  enterpriseConnections: ModelConnectionRecord[];
  platformConnections: ModelConnectionRecord[];
  enterprise: ModelProviderRecord[];
  platform: ModelProviderRecord[];
  defaults: Omit<EnterpriseModelDefaultsResponse, 'canManageModels'>;
}

export interface AdminModelCatalogResponse {
  vendors: VendorPresetRecord[];
  curatedModels: Record<ModelVendor, string[]>;
  connections: ModelConnectionRecord[];
  providers: ModelProviderRecord[];
  defaults: {
    mode: ModelDefaultMode;
    version: number;
    choices: Record<ModelPurpose, string | null>;
    inherited: Record<ModelPurpose, string | null>;
    enterprise: Record<ModelPurpose, string | null>;
    personal: Record<ModelPurpose, string | null>;
    effective: Record<ModelPurpose, string | null>;
    candidates: Record<ModelPurpose, string[]>;
    invalidPurposes: ModelPurpose[];
  };
}

export interface ModelRequestRecord {
  id: string;
  providerId: string;
  requestId: string;
  purpose: string;
  model: string;
  status: 'in_flight' | 'succeeded' | 'failed' | 'unknown';
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
  finishReason: string | null;
  responseText: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export async function apiUploadBinary<T>(path: string, file: File): Promise<T> {
  const response = await fetchWithNetworkErrorHandling(path, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'content-type': 'application/octet-stream',
      'x-file-name': encodeURIComponent(file.name),
      'x-file-mime': file.type || 'application/octet-stream',
    },
    body: file,
  });
  const text = await response.text();
  const { data } = parseResponsePayload(text);
  if (!response.ok) {
    throwApiErrorFromResponse(path, response.status, data, '上传失败');
  }
  return data as T;
}

export async function apiUploadFormData<T>(path: string, formData: FormData): Promise<T> {
  const response = await fetchWithNetworkErrorHandling(path, {
    method: 'POST',
    credentials: 'include',
    body: formData,
  });
  const text = await response.text();
  const { data } = parseResponsePayload(text);
  if (!response.ok) {
    throwApiErrorFromResponse(path, response.status, data, '上传失败');
  }
  return data as T;
}

export type ChannelAdapterMode = 'simulated' | 'manual_export' | 'public_landing';
export type ContentFormat =
  | 'xiaohongshu'
  | 'zhihu'
  | 'wechat_article'
  | 'short_post'
  | 'short_video'
  | 'landing_page';

export type ImageAspectRatio = '1:1' | '3:4' | '4:3' | '16:9' | '9:16';

export interface CampaignAssetRecord {
  id: string;
  campaignId: string;
  kind: string;
  model: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  mimeType: string;
  sizeBytes: number;
  isCover: boolean;
  createdAt: string;
  url: string;
}

export interface ProductValueProp {
  title: string;
  detail: string;
  proofHint?: string;
}

export type BrandCardTheme = 'glass' | 'editorial' | 'swiss' | 'dark_tech';
export type BrandFontStyle = 'modern_sans' | 'editorial_serif' | 'tech_mono';

export interface BrandAssetMeta {
  id: string;
  objectKey?: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sourceUrl?: string | null;
  uploadedAt: string;
  url?: string;
}

export interface BrandScreenshotMeta extends BrandAssetMeta {
  title: string;
  caption?: string;
  sceneTags: string[];
  sourceEvidenceId?: string | null;
}

export interface ProductProfileRecord {
  enterpriseId?: string;
  productName: string;
  tagline: string;
  websiteUrl: string;
  downloadUrl: string;
  summary: string;
  targetAudiences: string[];
  valueProps: ProductValueProp[];
  useCases: string[];
  differentiators: string[];
  ctaText: string;
  brandTone: string;
  forbiddenClaims: string[];
  operatingPrinciples?: string[];
  brandAccent?: string;
  brandDefaultTheme?: BrandCardTheme;
  brandFontStyle?: BrandFontStyle;
  brandLogo?: BrandAssetMeta | null;
  brandLogoDark?: BrandAssetMeta | null;
  brandScreenshots?: BrandScreenshotMeta[];
  updatedAt?: string;
}

export interface CampaignStoryboardScene {
  scene: string;
  duration: string;
  visual: string;
  voiceover: string;
  caption?: string;
}

export interface CampaignDeliverables {
  format: ContentFormat;
  titleOptions: string[];
  body: string;
  hashtags: string[];
  visualPrompt?: string;
  storyboard?: CampaignStoryboardScene[];
  ctaLabel?: string;
  ctaUrl?: string;
  landingHighlights?: Array<{ title: string; desc: string }>;
}

export interface CampaignMetrics {
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  manualClicks: number;
  updatedAt?: string;
}

export interface MarketingIdeaItem {
  title: string;
  contentFormat: ContentFormat;
  channel: string;
  adapterMode: ChannelAdapterMode;
  targetAudience: string;
  angle: string;
  brief: string;
}

export interface MarketingAnalyticsResponse {
  summary: {
    totalCampaigns: number;
    publishedCampaigns: number;
    totalViews: number;
    totalInteractions: number;
    totalCtaClicks: number;
    totalConversions: number;
    clickToLeadRate: number;
  };
  byFormat: Array<{
    format: string;
    campaignCount: number;
    publishedCount: number;
    views: number;
    interactions: number;
    ctaClicks: number;
    conversions: number;
  }>;
  topCampaigns: Array<{
    id: string;
    title: string;
    channel: string;
    contentFormat: string | null;
    status: string;
    views: number;
    interactions: number;
    ctaClicks: number;
    conversions: number;
  }>;
  recentLeads: Array<{
    id: string;
    campaignId: string;
    campaignTitle: string;
    contactName: string;
    contactEmail: string;
    organization: string | null;
    notes: string | null;
    utmSource: string | null;
    utmMedium: string | null;
    utmCampaign: string | null;
    createdAt: string;
  }>;
}

export interface ReviewInsightsResponse {
  summary: string;
  topWins: string[];
  bottlenecks: string[];
  nextActions: string[];
  generatedAt: string;
}

export interface ReviewVerdictRecord {
  id: string;
  revisionNo: number;
  reviewerActorId: string;
  reviewerKind: 'human' | 'ai_agent';
  decision: 'approved' | 'rejected' | 'advisory_only';
  rationale: string;
  preservesVeto: boolean;
  createdAt: string;
}

export interface ChannelActionRecord {
  id: string;
  adapterMode: ChannelAdapterMode;
  channel: string;
  status: string;
  exportPayloadJson: Record<string, unknown>;
  receiptJson: Record<string, unknown>;
  publishedUrl: string | null;
  externalPostId: string | null;
  actualSpendUnits: number;
  createdAt: string;
}

export interface CampaignRecord {
  id: string;
  projectCode: string;
  slug: string;
  title: string;
  channel: string;
  adapterMode: ChannelAdapterMode;
  contentFormat?: ContentFormat | null;
  deliverablesJson?: CampaignDeliverables | null;
  destinationUrl?: string | null;
  metricsJson?: CampaignMetrics | null;
  targetAudience: string;
  brief: string;
  citedEvidenceIds: string[];
  citedEvidenceCodes: string[];
  revokedEvidenceCodes: string[];
  selectedSkillKeys?: string[] | null;
  assigneeUserId?: string | null;
  assigneeName?: string | null;
  reviewerUserId?: string | null;
  reviewerName?: string | null;
  createdByUserId?: string;
  assignmentAlert?: string | null;
  executionTraceJson?: CampaignExecutionTrace | null;
  positioningJson: { summary?: string; actorName?: string } | null;
  copyHeadline: string | null;
  copyBody: string | null;
  maskedHeadline: string | null;
  maskedBody: string | null;
  growthNotes: string | null;
  authorActorIds: string[];
  revisionNo: number;
  status:
    | 'draft'
    | 'running'
    | 'in_review'
    | 'revision_required'
    | 'approved'
    | 'exported'
    | 'published'
    | 'suspended_evidence_revoked'
    | 'failed';
  vetoActive: boolean;
  vetoReason: string | null;
  budgetUnits: number;
  publishedUrl: string | null;
  externalPostId: string | null;
  publishedAt: string | null;
  conversionCount: number;
  ctaClickCount?: number;
  assets?: CampaignAssetRecord[];
  coverAssetId?: string | null;
  coverImageUrl?: string | null;
  verdicts: ReviewVerdictRecord[];
  actions: ChannelActionRecord[];
  createdAt: string;
  archivedAt?: string | null;
}

/* --- REQ-021: Agent Runtime, AI Role Specs & Selectable Skills --- */

export type AiRoleKey =
  | 'role_a01'
  | 'role_a02'
  | 'role_a03'
  | 'role_a04'
  | 'role_a05'
  | 'role_a06'
  | 'role_a07'
  | 'role_a08'
  | 'role_a09'
  | 'role_t01';

export interface AiRoleSpec {
  roleKey: AiRoleKey;
  roleCode?: string;
  name: string;
  stage: string;
  summary: string;
  dutyKey: string | null;
  secondaryDutyKey?: string | null;
  advisoryOnly?: boolean;
  optional?: boolean;
  inputs: string[];
  deliverables: string[];
  forbiddenRules: string[];
  acceptanceCriteria: string[];
}

export type SkillFileCategory = 'reference' | 'template' | 'script';
export type SkillScriptExecutionPolicy = 'disabled_untrusted' | 'allowlisted_builtin';

export interface SkillPackageFile {
  id: string;
  category: SkillFileCategory;
  relativePath: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  executionPolicy: SkillScriptExecutionPolicy;
  createdAt?: string;
}

export interface SkillDefinition {
  id: string;
  skillKey: string;
  roleKey: AiRoleKey;
  name: string;
  source: 'platform' | 'custom';
  triggerHint: string;
  instructions: string;
  outputFormat: string;
  guardChecklist: string[];
  defaultEnabled: boolean;
  version: number;
  enabled: boolean;
  skillMd: string;
  files: SkillPackageFile[];
}

export interface ExecutionTraceSkillRef {
  skillKey: string;
  name: string;
  version: number;
  source: 'platform' | 'custom';
  loadedFiles?: string[];
}

export interface ExecutionTraceKnowledgeRef {
  id: string;
  title: string;
  source: 'platform' | 'enterprise';
}

export interface ExecutionTraceMemoryRef {
  id: string;
  title: string;
  roleKey: AiRoleKey | null;
}

export interface ExecutionTraceStep {
  stepKey: string;
  roleKey: AiRoleKey;
  roleName: string;
  skills: ExecutionTraceSkillRef[];
  evidenceCodes: string[];
  knowledgeDocs?: ExecutionTraceKnowledgeRef[];
  memories?: ExecutionTraceMemoryRef[];
  modelRequestId: string;
  model?: string;
  runtimeEngine: 'deepseek-harness';
  runtimeVersion: string;
  guardChecklistCount: number;
  promptBudgetChars: number;
  truncated: boolean;
  executedAt: string;
}

export interface CampaignExecutionTrace {
  steps: ExecutionTraceStep[];
  updatedAt: string;
}

export interface EnterpriseAiRolesResponse {
  runtime: {
    engine: string;
    version: string;
    cordisVersion: string;
  };
  roles: AiRoleSpec[];
  skills: SkillDefinition[];
}

export interface WorkflowTaskRecord {
  id: string;
  campaignId: string;
  projectCode: string;
  taskType: string;
  dedupKey: string;
  status: 'queued' | 'leased' | 'succeeded' | 'failed' | 'dead_letter' | 'cancelled';
  generation: number;
  attemptCount: number;
  maxAttempts: number;
  stepStateJson: Record<string, unknown>;
  lastError: string | null;
  updatedAt: string;
}

export interface LedgerEntryRecord {
  id: string;
  actionId: string;
  campaignId: string;
  projectCode: string;
  accountantActorId: string;
  entryKind: 'original' | 'reversal' | 'adjustment';
  reversesEntryId: string | null;
  spendUnits: number;
  attributedConversions: number;
  netValueUnits: number;
  evidenceNote: string;
  createdAt: string;
}

export interface PublicLandingData {
  enterprise: { name: string; slug: string; logoUrl?: string | null };
  productProfile?: {
    productName: string;
    tagline: string;
    websiteUrl: string;
    downloadUrl: string;
    ctaText: string;
    valueProps: ProductValueProp[];
  } | null;
  campaign: {
    slug: string;
    title: string;
    headline: string;
    body: string;
    targetAudience: string;
    channel: string;
    contentFormat?: ContentFormat | null;
    destinationUrl?: string | null;
    deliverablesJson?: CampaignDeliverables | null;
    coverImageUrl?: string | null;
    ctaClickCount?: number;
    conversionCount?: number;
    publishedAt: string | null;
  };
  evidence: Array<{
    code: string;
    version: number;
    title: string;
    claimText: string;
  }>;
}

export interface PortfolioReviewRecord {
  id: string;
  roundNo: number;
  coordinatorActorId: string;
  focusNote: string | null;
  triggerCondition: string;
  recommendationsJson: Array<{
    projectCode: string;
    projectName: string;
    utilizationPct: number;
    conversionCount: number;
    netValueUnits: number;
    action: string;
    rationale: string;
  }>;
  requiresHumanDecision: boolean;
  nextRevisitAt: string | null;
  createdAt: string;
}

export interface ResearchReportRecord {
  id: string;
  projectCode: string | null;
  researcherActorId: string;
  topic: string;
  summary: string;
  sourcesJson: Array<{ url: string; canonicalUrl: string; title: string; publisher?: string }>;
  rawSourceCount: number;
  dedupedSourceCount: number;
  counterEvidence: string;
  uncertaintyNote: string;
  canApproveSpec: boolean;
  createdAt: string;
}

export interface BusinessHandoverRecord {
  id: string;
  projectCode: string;
  customerName: string;
  stage: 'lead_intent' | 'deal_won' | 'payment_received';
  amountUnits: number;
  evidenceSummary: string;
  initiatorActorId: string;
  recipientActorId: string | null;
  status: 'pending' | 'accepted' | 'rejected';
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface SupportTicketRecord {
  id: string;
  projectCode: string;
  kind: 'defect' | 'feature_request';
  customerLabel: string;
  sanitizedCase: string;
  status: 'triaged' | 'in_repair' | 'awaiting_qa' | 'awaiting_customer_retest' | 'closed' | 'reopened';
  triageActorId: string;
  repairActorId: string | null;
  repairEvidence: string | null;
  impactScope: string | null;
  rollbackPlan: string | null;
  qaActorId: string | null;
  qaPassed: boolean | null;
  qaNote: string | null;
  customerSignoffName: string | null;
  customerRetestConfirmed: boolean | null;
  customerRetestNote: string | null;
  createdAt: string;
}

export interface EnterprisePluginRecord {
  pluginKey: string;
  displayName: string;
  description: string;
  enabled: boolean;
  updatedAt: string | null;
}

/* --- REQ-017: Usage monitoring, split-currency cost ledger, budgets, settlements & balances --- */

export interface CurrencyBudgetProgress {
  currency: ModelPricingCurrency;
  spentMicro: number;
  warnMicro: number | null;
  capMicro: number | null;
  ratio: number;
  state: 'ok' | 'warn' | 'exceeded';
}

export interface UsageSummaryResponse {
  range: '7d' | '30d' | 'month' | 'all';
  periodStart: string | null;
  periodEnd: string | null;
  totals: {
    platformCnyMicro: number;
    platformUsdMicro: number;
    personalCnyMicro: number;
    personalUsdMicro: number;
    enterpriseCnyMicro: number;
    enterpriseUsdMicro: number;
    requestCount: number;
    succeededCount: number;
    failedCount: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reasoningTokens: number;
    imageCount: number;
    unpricedCount: number;
  };
  dailyTrend: Array<{
    day: string;
    platformCnyMicro: number;
    platformUsdMicro: number;
    personalCnyMicro: number;
    personalUsdMicro: number;
    requestCount: number;
    imageCount: number;
  }>;
  byEnterprise: Array<{
    enterpriseId: string;
    enterpriseName: string;
    requestCount: number;
    inputTokens: number;
    outputTokens: number;
    imageCount: number;
    platformCnyMicro: number;
    platformUsdMicro: number;
    personalCnyMicro: number;
    personalUsdMicro: number;
  }>;
  byUser: Array<{
    userId: string;
    displayName: string;
    email: string;
    requestCount: number;
    inputTokens: number;
    outputTokens: number;
    imageCount: number;
    platformCnyMicro: number;
    platformUsdMicro: number;
    personalCnyMicro: number;
    personalUsdMicro: number;
  }>;
  byVendorModel: Array<{
    vendor: string;
    model: string;
    requestKind: string;
    providerScope: string;
    requestCount: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    imageCount: number;
    cnyMicro: number;
    usdMicro: number;
    unpricedCount: number;
  }>;
  byKind: Array<{
    requestKind: string;
    requestCount: number;
    inputTokens: number;
    outputTokens: number;
    imageCount: number;
    cnyMicro: number;
    usdMicro: number;
  }>;
  byCampaign: Array<{
    campaignId: string;
    title: string;
    status: string;
    projectCode: string;
    channel: string;
    requestCount: number;
    inputTokens: number;
    outputTokens: number;
    imageCount: number;
    cnyMicro: number;
    usdMicro: number;
    leadsCount: number;
  }>;
  recentRequests: Array<{
    id: string;
    createdAt: string;
    enterpriseId: string;
    enterpriseName: string;
    userId: string | null;
    userName: string | null;
    providerScope: string;
    vendor: string;
    model: string;
    requestKind: string;
    purpose: string;
    projectCode: string | null;
    campaignId: string | null;
    status: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reasoningTokens: number;
    imageCount: number;
    latencyMs: number;
    billingCurrency: string | null;
    costMicroCny: number;
    costMicroUsd: number;
    pricingSource: string;
  }>;
  budgetStatus: {
    periodKey: string;
    applyScope?: 'all' | 'platform_only';
    blockOnCap: boolean;
    platformModelDisabled: boolean;
    cny: CurrencyBudgetProgress;
    usd: CurrencyBudgetProgress;
  } | null;
}

export interface ReferencePriceRecord {
  id: string;
  vendor: ModelVendor;
  modelPattern: string;
  requestKind: 'chat' | 'image' | 'video' | 'audio';
  currency: ModelPricingCurrency;
  pricingJson: ModelPricing;
  note: string;
  updatedById: string;
  updatedAt: string;
}

export interface SpendBudgetRecord {
  id: string;
  scopeType: 'platform_default' | 'platform_user' | 'enterprise';
  targetKey: string;
  enterpriseApplyScope: 'all' | 'platform_only';
  monthlyCnyWarnMicro: number | null;
  monthlyCnyCapMicro: number | null;
  monthlyUsdWarnMicro: number | null;
  monthlyUsdCapMicro: number | null;
  blockOnCap: boolean;
  platformModelDisabled: boolean;
  updatedAt: string;
}

export interface AdminBudgetsResponse {
  platformDefault: SpendBudgetRecord | null;
  users: Array<{
    id: string;
    displayName: string;
    email: string;
    status: string;
    budget: SpendBudgetRecord | null;
  }>;
}

export interface SettlementReconciliationItem {
  vendor: string;
  currency: ModelPricingCurrency;
  localCostMicro: number;
  officialCostMicro: number;
  diffMicro: number;
  note: string;
  source: 'manual' | 'balance_api';
  updatedById: string;
  updatedAt: string;
}

export interface BillingSettlementRecord {
  id: string;
  periodKey: string;
  periodStart: string;
  periodEnd: string;
  status: 'draft' | 'locked';
  summaryJson: {
    totals: UsageSummaryResponse['totals'];
    byEnterprise: UsageSummaryResponse['byEnterprise'];
    byUser: UsageSummaryResponse['byUser'];
    byVendorModel: UsageSummaryResponse['byVendorModel'];
    byKind: UsageSummaryResponse['byKind'];
  };
  reconciliationsJson: SettlementReconciliationItem[];
  generatedById: string;
  generatedAt: string;
  lockedById: string | null;
  lockedAt: string | null;
}

export interface VendorBalanceOverviewItem {
  providerId: string;
  name: string;
  vendor: ModelVendor;
  defaultModel: string;
  enabled: boolean;
  supportsBalanceApi: boolean;
  latestSnapshot: {
    id: string;
    currency: ModelPricingCurrency;
    totalBalanceMicro: number;
    grantedBalanceMicro: number;
    toppedUpBalanceMicro: number;
    fetchedAt: string;
  } | null;
  previousSnapshot: {
    id: string;
    currency: ModelPricingCurrency;
    totalBalanceMicro: number;
    fetchedAt: string;
  } | null;
  deltaMicro: number | null;
}

/* --- REQ-018: Pricing Watch, Change Alerts & Retrospective Reprice --- */

export interface PricingWatchSourceRecord {
  id: string;
  vendor: ModelVendor;
  displayName: string;
  pricingUrl: string;
  enabled: boolean;
  checkIntervalHours: number;
  lastCheckedAt: string | null;
  lastStatus: 'never' | 'ok' | 'changed' | 'error';
  lastError: string | null;
  lastContentHash: string | null;
}

export interface PricingChangeAlertRecord {
  id: string;
  sourceId: string;
  vendor: ModelVendor;
  previousHash: string | null;
  newHash: string;
  diffSummary: string;
  excerptSnippet: string;
  status: 'pending' | 'applied' | 'dismissed';
  detectedAt: string;
  resolvedById: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
}

export interface PricingRepriceBatchRecord {
  id: string;
  vendor: ModelVendor;
  modelPattern: string;
  requestKind: 'chat' | 'image' | 'video' | 'audio';
  effectiveFrom: string;
  effectiveUntil: string | null;
  currency: ModelPricingCurrency;
  newPricingJson: ModelPricing;
  affectedUnclosedCount: number;
  unclosedDeltaMicro: number;
  lockedPeriodCount: number;
  lockedDeltaMicro: number;
  refreshedPeriodsJson: string[];
  alertId: string | null;
  note: string;
  createdById: string;
  createdAt: string;
}

export interface PricingWatchStateResponse {
  sources: PricingWatchSourceRecord[];
  alerts: PricingChangeAlertRecord[];
  repriceBatches: PricingRepriceBatchRecord[];
}

export interface RepricePreviewResponse {
  vendor: string;
  modelPattern: string;
  requestKind: string;
  currency: ModelPricingCurrency;
  effectiveFrom: string;
  effectiveUntil: string | null;
  affectedUnclosedCount: number;
  unclosedOldMicro: number;
  unclosedNewMicro: number;
  unclosedDeltaMicro: number;
  affectedPeriods: string[];
  lockedPeriodCount: number;
  lockedOldMicro: number;
  lockedNewMicro: number;
  lockedDeltaMicro: number;
  lockedPeriods: string[];
  sampleChanges: Array<{
    id: string;
    createdAt: string;
    model: string;
    requestKind: string;
    periodKey: string;
    isLocked: boolean;
    oldCurrency: string | null;
    oldCostMicro: number;
    newCostMicro: number;
    deltaMicro: number;
  }>;
}

/* --- REQ-028: Three-column Agent Chat Workspace & Bi-directional Member Tasks --- */

export type ChatRoomKind = 'channel' | 'campaign_room' | 'dm_ai' | 'dm_human';
export type ChatSenderType = 'human' | 'ai_role' | 'system';
export type ChatCardType =
  | 'ideas'
  | 'campaign_draft'
  | 'image_gallery'
  | 'review_request'
  | 'channel_snapshot'
  | 'workspace_item'
  | 'task_assignment'
  | 'media_asset'
  | 'video_project'
  | 'topic_divider'
  | 'context_compact'
  | 'cohort_weekly_report'
  | 'positioning_confirm'
  | 'relay_progress'
  | 'video_storyboard_confirm';

export type ChatCardActionType =
  | 'review_approve'
  | 'review_reject'
  | 'save_to_workspace'
  | 'save_attachment_to_workspace'
  | 'task_status'
  | 'confirm_positioning'
  | 'relay_stop'
  | 'relay_retry_step'
  | 'relay_fallback_cards'
  | 'confirm_video_storyboard'
  | 'publish_landing_inline'
  | 'backfill_publish_url'
  | 'mark_published_without_url'
  | 'request_ai_revision';

export type ChatSseEventType =
  | 'ready'
  | 'message.created'
  | 'message.deleted'
  | 'card.updated'
  | 'ai.thinking'
  | 'message.stream.start'
  | 'message.stream.delta'
  | 'message.stream.end'
  | 'unread.updated'
  | 'task.updated'
  | 'video.project.updated'
  | 'video.render.updated'
  | 'video.action.prepared';

export interface ChatCardActionPayload {
  action: ChatCardActionType;
  rationale?: string;
  status?: MemberTaskStatus;
  targetOwnerType?: 'human' | 'ai_role';
  targetRoleKey?: string;
  attachmentFileId?: string;
  overrideGuardrails?: boolean;
  overrideReason?: string;
  publishedUrl?: string;
  publishedPlatform?: string;
  note?: string;
  stepKey?: string;
}

export interface LaunchCampaignRelayPayload {
  goal: string;
  channel: string;
  contentFormat?: ContentFormat;
  mediaMode?: 'graphic' | 'video';
  skipPositioning?: boolean;
  skipStoryboardConfirm?: boolean;
  attachmentFileIds?: string[];
  sourceWeeklyReportRef?: string;
}

export type UnifiedInboxCategory =
  | 'pending_confirm'
  | 'pending_review'
  | 'pending_publish'
  | 'assigned_task';

export interface UnifiedInboxItem {
  id: string;
  category: UnifiedInboxCategory;
  title: string;
  subtitle: string;
  roomId?: string | null;
  messageId?: string | null;
  campaignId?: string | null;
  linkedThreadId?: string | null;
  taskId?: string | null;
  priority?: string | null;
  status?: string | null;
  createdAt: string;
}

export type TaskThreadVisibility = 'private' | 'team';

export interface TaskThreadSummary {
  id: string;
  enterpriseId: string;
  dshSessionId: string;
  roleKey: string;
  title: string;
  visibility: TaskThreadVisibility;
  ownerUserId: string | null;
  ownerDisplayName: string | null;
  lastActorUserId: string | null;
  linkedCampaignId: string | null;
  linkedCampaign: {
    id: string;
    title: string;
    status: string;
    revisionNo: number;
    contentFormat: string | null;
    channel: string;
  } | null;
  linkedVideoProjectId: string | null;
  linkedVideoProject: {
    id: string;
    title: string;
    format: string;
  } | null;
  pinnedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BaselineProposalDiffPreview {
  l1FieldDiffs: Array<{
    field: string;
    label: string;
    before: string;
    after: string;
  }>;
  evidenceOpSummaries: Array<{
    index: number;
    op: 'create' | 'revise' | 'revoke';
    code: string;
    itemId?: string;
    title?: string;
    status?: 'active' | 'pending_source' | 'example_level' | 'revoked';
    beforeStatus?: 'active' | 'pending_source' | 'example_level' | 'revoked' | null;
    reason?: string;
    note?: string;
  }>;
  baseProfileUpdatedAt: string | null;
}

export interface ConfirmationGateRecord {
  id: string;
  enterpriseId: string;
  threadId: string | null;
  dshSessionId: string;
  requestedByUserId: string | null;
  actionType:
    | 'baseline_change_apply'
    | 'capability_policy_apply'
    | 'campaign_approve'
    | 'campaign_reject'
    | 'campaign_publish'
    | 'evidence_revoke'
    | 'memory_approve'
    | 'memory_revoke'
    | 'budget_update'
    | 'emergency_stop'
    | 'secret_entry_modal'
    | 'ledger_post'
    | 'ledger_adjust'
    | 'ticket_qa_signoff';
  title: string;
  summary: string;
  payload: Record<string, unknown>;
  proposalPreview?: {
    proposalId: string;
    title: string;
    rationale: string;
    status: string;
    contentSha256: string;
    diffPreview: BaselineProposalDiffPreview;
  };
  capabilityProposalPreview?: {
    proposalId: string;
    capabilityId: string;
    baseVersion: string;
    expectedRevision: number;
    title: string;
    rationale: string;
    status: string;
    contentSha256: string;
    diffPreview: CapabilityPolicyDiffPreview;
  };
  status: 'pending' | 'confirmed' | 'rejected' | 'expired';
  decidedByUserId: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  result: Record<string, unknown> | null;
  createdAt: string;
}

export interface TaskThreadArtifactsResponse {
  thread: TaskThreadSummary;
  campaign: Record<string, unknown> | null;
  videoProject: { id: string; title?: string; [key: string]: unknown } | null;
  pendingConfirmations?: ConfirmationGateRecord[];
  decisionSummary?: string;
}

export interface TaskThreadCampaignActionPayload {
  action:
    | 'review_approve'
    | 'review_reject'
    | 'publish_landing_inline'
    | 'backfill_publish_url'
    | 'request_ai_revision'
    | 'confirm_copy'
    | 'confirm_storyboard'
    | 'enable_auto_run';
  rationale?: string;
  overrideGuardrails?: boolean;
  overrideReason?: string;
  publishedUrl?: string;
  markWithoutUrl?: boolean;
  regenerateCards?: boolean;
}

export interface UnifiedInboxResponse {
  items: UnifiedInboxItem[];
  buckets: {
    pendingConfirm: UnifiedInboxItem[];
    pendingReview: UnifiedInboxItem[];
    pendingPublish: UnifiedInboxItem[];
    assignedTask: UnifiedInboxItem[];
  };
  counts: {
    pendingConfirm: number;
    pendingReview: number;
    pendingPublish: number;
    assignedTask: number;
    totalPending: number;
  };
  formalMemberCount: number;
}

export interface CohortReminderStatus {
  readyCount: number;
  day3Count: number;
  day7Count: number;
  newlySyncedCount: number;
  lastWeeklyReportAt: string | null;
}

export interface HandoffToHqPayload {
  campaignId?: string;
  title?: string;
  headline?: string;
  body?: string;
  channel?: string;
  contentFormat?: ContentFormat;
  assetUrls?: string[];
  tags?: string[];
  sourceMessageId?: string;
}

export interface ChatMessageAttachment {
  fileId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'image' | 'audio' | 'video' | 'file';
  url: string;
  savedToWorkspaceId?: string | null;
}

export type MemberTaskStatus = 'todo' | 'in_progress' | 'done' | 'cancelled';
export type MemberTaskPriority = 'normal' | 'high' | 'urgent';
export type MemberTaskAssigneeType = 'human' | 'ai_role';

export interface ChatMentionEntry {
  kind: 'ai_role' | 'human';
  id: string;
  label: string;
}

export interface ChatRoomSummary {
  id: string;
  enterpriseId: string;
  kind: ChatRoomKind;
  slug: string | null;
  title: string;
  description: string;
  icon: string;
  campaignId: string | null;
  dmAiRoleKey: string | null;
  dmPairKey: string | null;
  partnerUserId: string | null;
  isDefault: boolean;
  lastMessageAt: string;
  unreadCount: number;
  mentionUnreadCount: number;
}

export interface ChatAiRoleSummary {
  roleKey: string;
  name: string;
  stage: string;
  summary: string;
}

export interface ChatRoomsResponse {
  channels: ChatRoomSummary[];
  campaignRooms: ChatRoomSummary[];
  aiDirectRooms: ChatRoomSummary[];
  humanDirectRooms: ChatRoomSummary[];
  members: AssignableMemberRecord[];
  aiRoles: ChatAiRoleSummary[];
  totalUnread: number;
  totalMentionUnread: number;
}

export interface ChatMessageRecord {
  id: string;
  enterpriseId: string;
  roomId: string;
  senderType: ChatSenderType;
  senderUserId: string | null;
  senderRoleKey: string | null;
  senderName: string;
  content: string;
  mentions: ChatMentionEntry[];
  cardType: ChatCardType | null;
  cardPayload: Record<string, unknown> | null;
  linkedCampaignId: string | null;
  replyToMessageId: string | null;
  createdAt: string;
}

export interface MemberTaskRecord {
  id: string;
  enterpriseId: string;
  title: string;
  description: string;
  status: MemberTaskStatus;
  priority: MemberTaskPriority;
  assigneeType: MemberTaskAssigneeType;
  assigneeUserId: string | null;
  assigneeRoleKey: string | null;
  assigneeName: string;
  assignerUserId: string;
  assignerName: string;
  sourceRoomId: string | null;
  sourceMessageId: string | null;
  linkedCampaignId: string | null;
  resultSummary: string | null;
  dueAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskCampaignRef {
  id: string;
  slug: string;
  title: string;
  status: string;
  channel: string;
  assigneeUserId: string | null;
  assigneeName: string | null;
  reviewerUserId: string | null;
  reviewerName: string | null;
  createdByUserId: string;
  createdByName: string | null;
  assignmentAlert: string | null;
  updatedAt: string;
}

export interface MemberTaskQueueResponse {
  assignedToMe: { tasks: MemberTaskRecord[]; campaigns: TaskCampaignRef[] };
  reviewByMe: { campaigns: TaskCampaignRef[] };
  assignedByMe: { tasks: MemberTaskRecord[]; campaigns: TaskCampaignRef[] };
  needsReassign: { campaigns: TaskCampaignRef[] };
  counts: {
    assignedToMe: number;
    reviewByMe: number;
    assignedByMe: number;
    needsReassign: number;
    totalPending: number;
  };
}

export type EnterprisePermission =
  | 'product:edit'
  | 'campaign:create'
  | 'campaign:review'
  | 'channels:manage'
  | 'channels:view'
  | 'analytics:view'
  | 'budget:manage'
  | 'models:manage'
  | 'members:manage'
  | 'governance:stop';

export interface AssignableMemberRecord {
  userId: string;
  displayName: string;
  email: string;
  role: 'owner' | 'admin' | 'member';
  permissions: EnterprisePermission[];
}

export interface EnterpriseMemberRecord {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  role: 'owner' | 'admin' | 'member';
  permissions: EnterprisePermission[];
  invitedByUserId: string | null;
  createdAt: string;
}

export interface EnterpriseInvitationRecord {
  id: string;
  kind: 'direct_email' | 'share_link';
  targetEmail: string | null;
  presetLabel: string;
  permissions: EnterprisePermission[];
  maxUses: number;
  usedCount: number;
  status: 'pending' | 'accepted' | 'declined' | 'revoked' | 'expired';
  expiresAt: string;
  creatorName: string;
  createdAt: string;
}

export interface EnterpriseMembersResponse {
  dualReviewEnabled: boolean;
  xhsOverseasModelGuardEnabled?: boolean;
  defaultHandoff?: EnterpriseDefaultHandoff | null;
  members: EnterpriseMemberRecord[];
  invitations: EnterpriseInvitationRecord[];
}

export interface PublishGuardrailIssue {
  id: string;
  platform: string;
  severity: 'blocking' | 'warning';
  title: string;
  detail: string;
  matched?: string;
}

export interface PublishGuardrailReport {
  platform: string;
  platformLabel: string;
  checkedAt: string;
  ok: boolean;
  blockingCount: number;
  warningCount: number;
  issues: PublishGuardrailIssue[];
  suggestedUtmUrl: string | null;
  xhsOverseasModelGuardEnabled: boolean;
}

export type CohortDay = 1 | 3 | 7;

export interface CohortSliceMetrics {
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  clicks: number;
  interactions: number;
  engagementRate: number;
}

export interface CohortSliceResult {
  day: CohortDay;
  status: 'ready' | 'pending' | 'missing';
  snapshotAt: string | null;
  metrics: CohortSliceMetrics | null;
}

export interface CohortComparisonMetrics {
  day: CohortDay;
  currentViews: number | null;
  previousViews: number | null;
  viewsMultiple: number | null;
  currentEngagementRate: number | null;
  previousEngagementRate: number | null;
  engagementRateDelta: number | null;
}

export interface CohortReviewItem {
  id: string;
  sourceKind: 'campaign' | 'content';
  title: string;
  platform: string;
  slug: string | null;
  publishedAt: string;
  slices: Record<CohortDay, CohortSliceResult>;
  ctaClicks: number;
  conversions: number;
  vsPrevDay1Multiple: number | null;
  vsPrevDay3Multiple: number | null;
  vsPrevDay7Multiple: number | null;
}

export interface CohortPlatformShareItem {
  platform: string;
  views: number;
  sharePct: number;
  interactions: number;
  followerDelta7d: number | null;
}

export interface CohortReviewReport {
  generatedAt: string;
  hasBaseline: boolean;
  latestItemTitle: string | null;
  previousItemTitle: string | null;
  latestComparison: Record<CohortDay, CohortComparisonMetrics>;
  platformShare: CohortPlatformShareItem[];
  utmFunnel: {
    views: number;
    interactions: number;
    ctaClicks: number;
    conversions: number;
  };
  items: CohortReviewItem[];
}

export interface PersonalInvitationRecord {
  id: string;
  enterpriseId: string;
  enterpriseName: string;
  enterpriseSlug: string;
  presetLabel: string;
  permissions: EnterprisePermission[];
  expiresAt: string;
  inviterName: string;
  createdAt: string;
}

/* --- REQ-023: L3 knowledge docs & L4 experience memories --- */

export type KnowledgeDocCategory = 'industry' | 'competitor' | 'channel_rule' | 'brand_guide' | 'methodology';
export type KnowledgeDocStatus = 'active' | 'archived';
export type MemoryStatus = 'candidate' | 'active' | 'quarantined' | 'expired' | 'revoked';

export interface KnowledgeDocRecord {
  id: string;
  source: 'platform' | 'enterprise';
  enterpriseId: string | null;
  title: string;
  category: KnowledgeDocCategory;
  summary: string;
  content: string;
  roleKeys: AiRoleKey[];
  tags: string[];
  status: KnowledgeDocStatus;
  version: number;
  updatedAt?: string;
}

export type MemoryTier = 'core' | 'archive';

export interface MemoryTierCounts {
  coreCount: number;
  coreChars: number;
  archiveCount: number;
  totalCount: number;
}

export interface MemoryEpisodeRecord {
  id: string;
  enterpriseId: string;
  scope: 'group' | 'dm_ai';
  roomId: string | null;
  roleKey: AiRoleKey | null;
  ownerUserId: string | null;
  sessionId: string | null;
  topic: string;
  summary: string;
  coveredCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExperienceMemoryRecord {
  id: string;
  enterpriseId: string;
  projectCode: string | null;
  roleKey: AiRoleKey | null;
  category: 'marketing' | 'research' | 'support' | 'governance';
  title: string;
  lessonText: string;
  applicableScope: string;
  counterExample: string;
  linkedEvidenceIds: string[];
  sourceCampaignId: string | null;
  sourceRef: string | null;
  status: MemoryStatus;
  tier?: MemoryTier;
  supersedesId?: string | null;
  lastAccessedAt?: string | null;
  expiresAt: string | null;
  approvedByUserId: string | null;
  approvedAt: string | null;
  quarantinedAt: string | null;
  quarantineReason: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicInvitationPreview {
  enterpriseId: string;
  enterpriseName: string;
  enterpriseSlug: string;
  hasLogo: boolean;
  presetLabel: string;
  permissions: EnterprisePermission[];
  status: string;
  available: boolean;
  expiresAt: string;
}

export type WorkspaceOwnerType = 'human' | 'ai_role';
export type WorkspaceItemType =
  | 'note'
  | 'positioning_brief'
  | 'copy_draft'
  | 'visual_asset'
  | 'growth_plan'
  | 'review_report'
  | 'file_pack';
export type WorkspaceVisibility = 'private' | 'shared' | 'enterprise';

export interface WorkspaceFileRecord {
  id: string;
  itemId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedByUserId: string;
  createdAt: string;
}

export interface WorkspaceShareRecord {
  id: string;
  itemId: string;
  targetType: WorkspaceOwnerType;
  targetUserId: string | null;
  targetRoleKey: AiRoleKey | null;
  targetLabel: string;
  sharedByUserId: string;
  note: string | null;
  createdAt: string;
}

export interface WorkspaceItemRecord {
  id: string;
  enterpriseId: string;
  ownerType: WorkspaceOwnerType;
  ownerUserId: string | null;
  ownerRoleKey: AiRoleKey | null;
  ownerLabel: string;
  itemType: WorkspaceItemType;
  title: string;
  summary: string;
  content: string;
  tags: string[];
  visibility: WorkspaceVisibility;
  sourceCampaignId: string | null;
  createdByUserId: string;
  createdByLabel: string;
  shares: WorkspaceShareRecord[];
  files: WorkspaceFileRecord[];
  canManage: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceDirectoryEntry {
  ownerType: WorkspaceOwnerType;
  ownerId: string;
  displayName: string;
  subtitle: string;
  roleOrStage: string;
  visibleItemCount: number;
  isCurrentUser: boolean;
}

export type CreatorPlatform = 'xiaohongshu' | 'douyin' | 'x' | 'bilibili' | 'wechat_oa';
export type ChannelIngestTrack = 'official_api' | 'csv_webhook';
export type ChannelAccountStatus = 'active' | 'paused' | 'error';
export type ChannelSyncSource = 'official_api' | 'csv_import' | 'json_import' | 'webhook';

export interface CreatorChannelAccountRecord {
  id: string;
  enterpriseId: string;
  platform: CreatorPlatform;
  displayName: string;
  accountHandle: string | null;
  externalAccountId: string | null;
  ingestTrack: ChannelIngestTrack;
  status: ChannelAccountStatus;
  hasCredentials: boolean;
  credentialHint: string | null;
  webhookTokenHint: string | null;
  webhookPath: string;
  lastSyncAt: string | null;
  lastSyncStatus: 'success' | 'failed' | null;
  lastSyncError: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelContentItemRecord {
  id: string;
  enterpriseId: string;
  accountId: string;
  accountName: string;
  platform: CreatorPlatform;
  externalContentId: string;
  title: string;
  contentUrl: string | null;
  publishedAt: string | null;
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  clicks: number;
  linkedCampaignId: string | null;
  source: ChannelSyncSource;
  updatedAt: string;
}

export interface ChannelSyncRunRecord {
  id: string;
  accountId: string;
  accountName: string;
  platform: CreatorPlatform;
  triggerSource: ChannelSyncSource;
  status: 'success' | 'failed';
  snapshotsUpserted: number;
  contentsUpserted: number;
  errorMessage: string | null;
  triggeredByUserId: string | null;
  createdAt: string;
}

export interface ChannelPlatformSummary {
  platform: CreatorPlatform;
  accountCount: number;
  followers: number;
  views: number;
  interactions: number;
  clicks: number;
}

export interface ChannelDailyTrendPoint {
  date: string;
  views: number;
  interactions: number;
  clicks: number;
  followers: number;
}

export interface ChannelDashboardResponse {
  days: number;
  totals: {
    accountCount: number;
    followers: number;
    views: number;
    likes: number;
    bookmarks: number;
    comments: number;
    shares: number;
    clicks: number;
    interactions: number;
  };
  platforms: ChannelPlatformSummary[];
  trends: ChannelDailyTrendPoint[];
  contents: ChannelContentItemRecord[];
  syncRuns: ChannelSyncRunRecord[];
}

export type ProductAnalyticsProvider = 'custom_webhook' | 'ga4' | 'plausible' | 'posthog' | 'umami';
export type ProductAnalyticsIngestSource = 'webhook' | 'json_import' | 'manual';
export type ProductAnalyticsSourceStatus = 'active' | 'paused';

export interface TrafficSourceBreakdown {
  source: string;
  sessions: number;
  visitors?: number;
  conversions?: number;
}

export interface UtmCampaignBreakdown {
  campaign: string;
  source?: string;
  medium?: string;
  sessions: number;
  clicks?: number;
  conversions?: number;
}

export interface TopPageBreakdown {
  path: string;
  pageviews: number;
  visitors?: number;
}

export interface ProductAnalyticsSourceRecord {
  id: string;
  enterpriseId: string;
  name: string;
  providerType: ProductAnalyticsProvider;
  siteUrl: string | null;
  timezone: string;
  status: ProductAnalyticsSourceStatus;
  webhookTokenHint: string | null;
  lastSyncAt: string | null;
  lastSyncStatus: 'success' | 'failed' | null;
  lastSyncError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductAnalyticsSourceCreatedResponse {
  source: ProductAnalyticsSourceRecord;
  webhookToken: string;
  webhookSecret: string;
}

export interface ProductAnalyticsDailyRecord {
  id: string;
  sourceId: string;
  snapshotDate: string;
  visitors: number | null;
  pageviews: number | null;
  sessions: number | null;
  downloadViews: number | null;
  downloadClicks: number | null;
  contactSubmits: number | null;
  bounceRate: number | null;
  totalUsers: number | null;
  newRegistrations: number | null;
  firstActivated: number | null;
  activationRate7d: number | null;
  dau: number | null;
  wau: number | null;
  mau: number | null;
  retentionD1: number | null;
  retentionD7: number | null;
  retentionD30: number | null;
  trafficSources: TrafficSourceBreakdown[];
  utmCampaigns: UtmCampaignBreakdown[];
  topPages: TopPageBreakdown[];
  customMetrics: Record<string, number>;
  ingestSource: ProductAnalyticsIngestSource;
  updatedAt: string;
}

export interface ProductAnalyticsSyncRunRecord {
  id: string;
  sourceId: string;
  sourceName: string;
  triggerSource: ProductAnalyticsIngestSource;
  status: 'success' | 'failed';
  snapshotsUpserted: number;
  errorMessage: string | null;
  createdAt: string;
}

export interface ProductAnalyticsDashboardResponse {
  rangeDays: 7 | 30 | 90;
  totals: {
    visitors: number | null;
    pageviews: number | null;
    sessions: number | null;
    downloadViews: number | null;
    downloadClicks: number | null;
    contactSubmits: number | null;
    newRegistrations: number | null;
    firstActivated: number | null;
  };
  latest: {
    snapshotDate: string | null;
    totalUsers: number | null;
    dau: number | null;
    wau: number | null;
    mau: number | null;
    activationRate7d: number | null;
    retentionD1: number | null;
    retentionD7: number | null;
    retentionD30: number | null;
    bounceRate: number | null;
  };
  customMetrics: Record<string, number>;
  trafficSources: TrafficSourceBreakdown[];
  utmCampaigns: UtmCampaignBreakdown[];
  topPages: TopPageBreakdown[];
  trend: ProductAnalyticsDailyRecord[];
  sources: ProductAnalyticsSourceRecord[];
  recentRuns: ProductAnalyticsSyncRunRecord[];
}

/* --- REQ-065: Brand-new Whitebox Operating Hub --- */

export type OperatingGoalStatus = 'active' | 'paused' | 'completed' | 'archived';
export type OperatingControlMode = 'async_auto' | 'checkpoint' | 'step_approval';
export type OperatingCycleStage = 'plan' | 'execute' | 'review' | 'adjust';
export type OperatingCycleStatus = 'active' | 'paused' | 'completed' | 'cancelled';
export type OperatingNodeKind =
  | 'research'
  | 'product_inspect'
  | 'strategy'
  | 'content_creation'
  | 'publish_gate'
  | 'data_review'
  | 'custom';
export type OperatingNodeStatus =
  | 'pending'
  | 'awaiting_human'
  | 'running'
  | 'watching'
  | 'completed'
  | 'needs_revision'
  | 'skipped'
  | 'failed';
export type OperatingQaStatus = 'none' | 'pending' | 'approved' | 'rejected' | 'escalated';
export type OperatingReviewVerdict = 'approved' | 'rejected' | 'escalated';
export type OperatingBriefingKind =
  | 'qa_review'
  | 'gm_summary'
  | 'watch_reminder'
  | 'milestone_pulse'
  | 'cycle_retro'
  | 'anomaly_alert'
  | 'cycle_auto_started';
export type OperatingBriefingSeverity = 'info' | 'warn' | 'success' | 'danger';
export type OperatingWatchType =
  | 'await_publish_url'
  | 'await_observation_window'
  | 'await_channel_sync';

export interface OperatingWatchCondition {
  type?: OperatingWatchType;
  campaignIds?: string[];
  publishedAt?: string | null;
  observationDays?: number;
  milestonesSent?: string[];
  reminderSentDays?: string[];
  waitingReason?: string;
}

export interface OperatingNodeReviewRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleId: string;
  nodeId: string;
  roundNo: number;
  reviewerRoleKey: string;
  verdict: OperatingReviewVerdict;
  score: number | null;
  findingsJson: string[];
  revisionInstructions: string;
  summary: string;
  dshSessionId: string | null;
  costRmb: number;
  createdAt: string;
}

export interface OperatingCompanyBriefingRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleId: string | null;
  nodeId: string | null;
  kind: OperatingBriefingKind;
  authorRoleKey: string;
  severity: OperatingBriefingSeverity;
  title: string;
  summary: string;
  highlightsJson: string[];
  actionRequired: boolean;
  dedupeKey: string | null;
  createdAt: string;
}
export type OperatingAnnotationStance = 'approve' | 'correct' | 'pause' | 'note';
export type OperatingAnnotationStatus = 'open' | 'acknowledged' | 'applied';

export interface OperatingGoalKpi {
  metric: string;
  target: string;
  unit?: string;
}

export interface DutyCoverageHealthSummary {
  coreActiveCount: number;
  coreTotalCount: number;
  coreVacantCount: number;
  coreStoppedCount: number;
  optionalEnabledCount: number;
  optionalTotalCount: number;
  activeStopCount: number;
  hasCoreIssue: boolean;
}

export interface OperatingHubChannelAccountDigest {
  id: string;
  platform: string;
  displayName: string;
  accountHandle: string | null;
  followers: number;
  views: number;
  engagements: number;
  syncedContentCount: number;
  lastSyncAt: string | null;
  stale: boolean;
}

export interface OperatingHubPlatformDigest {
  platform: string;
  accountCount: number;
  followers: number;
  views: number;
  engagements: number;
  syncedContentCount: number;
  lastSyncAt: string | null;
}

export interface OperatingHubDashboardResponse {
  generatedAt: string;
  channels: {
    accountCount: number;
    totalFollowers: number;
    totalViews: number;
    totalEngagements: number;
    syncedContentCount: number;
    lastSyncAt: string | null;
    stale: boolean;
    accounts: OperatingHubChannelAccountDigest[];
    platforms: OperatingHubPlatformDigest[];
  };
  content: {
    total: number;
    draft: number;
    inReview: number;
    approved: number;
    published: number;
    recent30d: number;
    byChannel: Array<{ channel: string; count: number; published: number }>;
  };
  productFunnel: {
    connected: boolean;
    sourceCount: number;
    lastSyncAt: string | null;
    summary: {
      visitors: number;
      downloadClicks: number;
      newRegistrations: number;
      firstActivated: number;
      latestDau: number | null;
      latestActivationRate7d: number | null;
      snapshotDays: number;
    } | null;
  };
  modelSpend: {
    monthKey: string;
    monthCostCny: number;
    monthCostUsd: number;
    monthRequestCount: number;
    monthTotalTokens: number;
    activeGoalCount: number;
    activeBudgetCapRmb: number;
    activeSpentRmb: number;
  };
  todos: {
    awaitingHumanNodes: number;
    openAnnotations: number;
    pendingConfirmationGates: number;
    pendingPublishCampaigns: number;
    total: number;
  };
  governanceHealth: DutyCoverageHealthSummary;
  liveWorkforce: {
    runningItems: OperatingLiveWorkforceItem[];
    watchingNodeCount: number;
    producingCycleCount: number;
    observingCycleCount: number;
    nextPatrolAt: string | null;
  };
  pendingBossDecisions: OperatingPendingBossDecision[];
  recentBriefings: OperatingGlobalBriefingItem[];
  channelFreshnessAlert: OperatingChannelFreshnessAlert | null;
}

export type OperatingCyclePhase = 'producing' | 'observing' | 'completed';

export interface OperatingNodeTokenUsage {
  requests?: number;
  inputTokens?: number;
  outputTokens?: number;
  unpricedRequests?: number;
}

export interface OperatingTokenUsageSummary {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  unpricedRequests: number;
}

export interface OperatingGoalActiveCycleDigest {
  id: string;
  cycleNo: number;
  stage: OperatingCycleStage;
  status: OperatingCycleStatus;
  phase: OperatingCyclePhase;
  planVersion: number;
  parentCycleId: string | null;
  publishedAt: string | null;
  nextReviewAt: string | null;
  completedNodes: number;
  totalNodes: number;
  runningNodes: number;
  awaitingNodes: number;
  watchingNodes: number;
  observationDays: number | null;
  elapsedDays: number | null;
  watchProgressText: string | null;
}

export interface OperatingLiveWorkforceItem {
  goalId: string;
  goalTitle: string;
  cycleId: string;
  cycleNo: number;
  nodeId: string;
  nodeTitle: string;
  ownerRoleKey: string;
  status: OperatingNodeStatus;
  qaStatus: OperatingQaStatus;
}

export interface OperatingPendingBossDecision {
  goalId: string;
  goalTitle: string;
  cycleId: string;
  cycleNo: number;
  nodeId: string;
  nodeTitle: string;
  nodeKind: OperatingNodeKind;
  qaStatus: OperatingQaStatus;
  updatedAt: string;
}

export interface OperatingGlobalBriefingItem extends OperatingCompanyBriefingRecord {
  goalTitle: string;
}

export interface OperatingChannelFreshnessAlert {
  staleAccountCount: number;
  observingGoalCount: number;
  oldestSyncAt: string | null;
  accounts: Array<{
    id: string;
    platform: string;
    displayName: string;
    lastSyncAt: string | null;
    hoursSinceSync: number | null;
  }>;
}

export interface OperatingCycleRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleNo: number;
  stage: OperatingCycleStage;
  planVersion: number;
  summary: string;
  metricsSnapshotJson: Record<string, unknown>;
  decisionSnapshotJson?: OperatingCycleDecisionSnapshot | null;
  nextReviewAt: string | null;
  status: OperatingCycleStatus;
  phase: OperatingCyclePhase;
  publishedAt: string | null;
  parentCycleId: string | null;
  startedAt: string;
  endedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingNodeRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleId: string;
  nodeKey: string;
  nodeKind: OperatingNodeKind;
  title: string;
  description: string;
  dependsOnJson: string[];
  sortOrder: number;
  ownerRoleKey: string;
  status: OperatingNodeStatus;
  inputContextJson: Record<string, unknown>;
  outputSummary: string;
  outputMetricsJson: Record<string, unknown>;
  artifactRefsJson: Array<Record<string, unknown>>;
  dshSessionId: string | null;
  dshThreadId?: string | null;
  watchConditionJson: OperatingWatchCondition;
  nextCheckAt: string | null;
  qaStatus: OperatingQaStatus;
  qaScore: number | null;
  qaRounds: number;
  gmApprovedAt: string | null;
  costRmb: number;
  tokenUsageJson: OperatingNodeTokenUsage;
  durationMs: number;
  revisionNo: number;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingAnnotationRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleId: string | null;
  nodeId: string | null;
  stance: OperatingAnnotationStance;
  content: string;
  promoteAsPrinciple: boolean;
  status: OperatingAnnotationStatus;
  aiResponseJson: Record<string, unknown> | null;
  appliedRevisionId: string | null;
  authorUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingPlanRevisionRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleId: string;
  fromVersion: number;
  toVersion: number;
  triggerKind: 'initial_plan' | 'annotation' | 'review' | 'retry';
  triggerAnnotationId: string | null;
  reason: string;
  diffJson: Record<string, unknown>;
  createdByActorId: string | null;
  createdAt: string;
}

export type OperatingGoalNextActionState =
  | 'idle'
  | 'running'
  | 'awaiting_human'
  | 'paused'
  | 'completed';

export interface OperatingLiveStep {
  seq: number;
  kind: 'tool' | 'thinking' | 'message' | 'turn' | 'steer';
  label: string;
  detail?: string;
  inputSummary?: string;
  resultPreview?: string;
  errorDetail?: string;
  toolName?: string;
  status?: 'running' | 'done' | 'error';
  timestampMs?: number;
}

export interface OperatingSessionLiveFeed {
  sessionId: string | null;
  running: boolean;
  turnEnded: boolean;
  steps: OperatingLiveStep[];
  lastAssistantText: string;
  latestThinkingText?: string;
  rawEventCount: number;
}

export interface OperatingHydratedArtifactAsset {
  id: string;
  title: string;
  isCover: boolean;
  fileUrl: string;
}

export interface OperatingHydratedArtifactDocumentFile {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
}

export interface OperatingHydratedArtifact {
  kind: string;
  id: string;
  title: string;
  url?: string | null;
  campaign?: {
    id: string;
    title: string;
    channel: string;
    status: string;
    copyHeadline: string | null;
    copyBody: string | null;
    publishedUrl: string | null;
    assets: OperatingHydratedArtifactAsset[];
  } | null;
  document?: {
    id: string;
    sourceKind: 'workspace_item' | 'knowledge_doc' | 'research_report';
    title: string;
    summary: string;
    content: string;
    category?: string | null;
    updatedAt: string;
    files?: OperatingHydratedArtifactDocumentFile[];
  } | null;
}

export interface OperatingGoalSummary {
  id: string;
  enterpriseId: string;
  title: string;
  objective: string;
  kpisJson: OperatingGoalKpi[];
  projectCodesJson: string[];
  channelAccountIdsJson: string[];
  budgetCapRmb: number;
  spentRmb: number;
  reviewIntervalDays: number;
  rollingIntervalDays: number;
  maxConcurrentCycles: number;
  controlMode: OperatingControlMode;
  principlesJson: string[];
  status: OperatingGoalStatus;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  latestCycle: {
    id: string;
    cycleNo: number;
    stage: OperatingCycleStage;
    planVersion: number;
    status: OperatingCycleStatus;
    phase: OperatingCyclePhase;
    publishedAt: string | null;
    nextReviewAt: string | null;
  } | null;
  activeCycles: OperatingGoalActiveCycleDigest[];
  tokenUsage: OperatingTokenUsageSummary;
  nodeCounts: {
    total: number;
    completed: number;
    awaitingHuman: number;
  };
  openAnnotationCount: number;
  nextActionState: OperatingGoalNextActionState;
  actionHeadline: string;
  activeNodeId?: string | null;
}

export interface OperatingGoalDetail
  extends Omit<
    OperatingGoalSummary,
    'latestCycle' | 'activeCycles' | 'nodeCounts' | 'openAnnotationCount' | 'nextActionState' | 'actionHeadline' | 'activeNodeId'
  > {
  cycles: OperatingCycleRecord[];
  nodes: OperatingNodeRecord[];
  annotations: OperatingAnnotationRecord[];
  revisions: OperatingPlanRevisionRecord[];
  reviews: OperatingNodeReviewRecord[];
  briefings: OperatingCompanyBriefingRecord[];
}

export type WebSearchVendor = 'tavily' | 'bocha' | 'brave' | 'serper' | 'mock';
export type WebSearchProviderScope = 'platform' | 'enterprise';

export interface WebSearchVendorPreset {
  vendor: WebSearchVendor;
  label: string;
  region: 'global' | 'cn' | 'local';
  defaultBaseUrl: string;
  description: string;
  requiresApiKey: boolean;
}

export interface WebSearchProviderRecord {
  id: string;
  scope: WebSearchProviderScope;
  enterpriseId: string | null;
  vendor: WebSearchVendor;
  name: string;
  baseUrl: string;
  keyHint: string | null;
  hasApiKey: boolean;
  enabled: boolean;
  isDefault: boolean;
  defaultMaxResults: number;
  monthlyQuota: number | null;
  monthlyUsed: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export type NativeWebSearchVendor = 'qwen' | 'gemini' | 'openai' | 'kimi';

export interface WebSearchNativeFallbackInfo {
  providerId: string;
  connectionId?: string | null;
  providerName: string;
  vendor: NativeWebSearchVendor;
  model: string;
  scope: 'enterprise' | 'platform';
}

export type WebSearchDefaultMode = 'auto' | 'provider' | 'native_model' | 'disabled';

export type WebSearchResolvedTarget =
  | { kind: 'provider'; id: string; name: string; vendor: WebSearchVendor; scope: WebSearchProviderScope }
  | {
      kind: 'native_model';
      id: string;
      name: string;
      vendor: NativeWebSearchVendor;
      model: string;
      scope: 'enterprise' | 'platform';
    }
  | { kind: 'disabled' };

export interface WebSearchDefaultSetting {
  mode: WebSearchDefaultMode;
  providerId: string | null;
  modelProviderId: string | null;
  invalid: boolean;
  invalidReason: string | null;
  resolved: WebSearchResolvedTarget | null;
}

export interface WebSearchCatalogResponse {
  vendors: WebSearchVendorPreset[];
  canManage: boolean;
  enterprise: WebSearchProviderRecord[];
  platform: WebSearchProviderRecord[];
  effectiveProviderId: string | null;
  monthlyUsed: number;
  nativeFallback?: WebSearchNativeFallbackInfo | null;
  nativeCandidates?: WebSearchNativeFallbackInfo[];
  defaultSetting?: WebSearchDefaultSetting;
}

export interface WebSearchTestResult {
  ok: boolean;
  vendor: WebSearchVendor;
  latencyMs: number;
  resultCount: number;
  sampleTitle: string | null;
  message: string;
  isMock: boolean;
}

export interface CapabilityPolicyDiffPreview {
  capabilityName: string;
  scopeText: string;
  impactText: string;
  items: Array<{
    field: string;
    label: string;
    currentValue: string;
    proposedValue: string;
  }>;
}

export interface CapabilityPolicyRuleView {
  ruleId: string;
  when: {
    projectCode?: string;
    channel?: string;
    needsNewVisual?: boolean;
  };
  change: {
    confirmCopyBeforeVisual?: boolean;
    confirmStoryboardBeforeVisual?: boolean;
    candidateTitleCount?: number;
    draftDisplayOrder?: 'title_first' | 'body_first';
  };
  rationale: string;
  source: 'user_confirmed' | 'admin_manual';
  addedAtRevision: number;
  createdAt: string;
}

export interface CapabilityRevisionEntryView {
  revision: number;
  action: 'add_rule' | 'remove_rule' | 'reset_standard' | 'mode_change';
  summary: string;
  ruleId?: string | null;
  createdAt: string;
}

export interface EnterpriseCapabilityPackView {
  capabilityId: 'content.xhs' | 'content.wechat_oa';
  baseVersion: string;
  name: string;
  description: string;
  roleKeys: string[];
  entrySummary: string;
  defaultChannels: string[];
  requiredSkillKeys: string[];
  optionalSkillKeys: string[];
  enabled: boolean;
  mode: 'standard_only' | 'confirm_each';
  revision: number;
  ready: boolean;
  missingRequiredSkillKeys: string[];
  disabledOptionalSkillKeys: string[];
  effectiveSkillKeys: string[];
  activeRules: CapabilityPolicyRuleView[];
  revisionHistory: CapabilityRevisionEntryView[];
}

export function listEnterpriseCapabilities(enterpriseId: string) {
  return apiRequest<{ capabilities: EnterpriseCapabilityPackView[] }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/capabilities`,
  );
}

export function updateEnterpriseCapability(
  enterpriseId: string,
  capabilityId: string,
  body: { enabled?: boolean; mode?: 'standard_only' | 'confirm_each' },
) {
  return apiRequest<{ capability: EnterpriseCapabilityPackView }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/capabilities/${encodeURIComponent(capabilityId)}`,
    { method: 'PATCH', body: JSON.stringify(body) },
  );
}

export function revokeEnterpriseCapabilityRule(
  enterpriseId: string,
  capabilityId: string,
  ruleId: string,
) {
  return apiRequest<{ capability: EnterpriseCapabilityPackView }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/capabilities/${encodeURIComponent(capabilityId)}/rules/${encodeURIComponent(ruleId)}`,
    { method: 'DELETE' },
  );
}

export function resetEnterpriseCapabilityStandard(enterpriseId: string, capabilityId: string) {
  return apiRequest<{ capability: EnterpriseCapabilityPackView }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/capabilities/${encodeURIComponent(capabilityId)}/reset-standard`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

// REQ-074: Governance policies, launch items & versioned decisions
export type GovernancePolicyScope = 'all_new' | 'normal_new' | 'brand_launch';
export type GovernancePolicyMaterial = 'price' | 'inventory' | 'risk';
export type GovernancePolicyAfterMeeting = 'wait' | 'auto';
export type GovernancePolicyApproverRole = 'owner' | 'admin';
export type GovernanceLaunchClass = 'normal_new' | 'brand_launch' | 'non_launch' | 'unclassified';
export type GovernanceDecisionStatus = 'pending' | 'approved' | 'rejected' | 'superseded' | 'expired';

export interface GovernancePolicyDraft {
  title?: string;
  sourceText: string;
  template: 'launch_review';
  scope: GovernancePolicyScope;
  trigger: 'launch_preparation';
  action: 'campaign_publish';
  materials: GovernancePolicyMaterial[];
  afterMeeting: GovernancePolicyAfterMeeting | null;
  approverRole: GovernancePolicyApproverRole | null;
  dependsOnRuleCodes: string[];
  applyTo: 'future';
}

export interface GovernancePolicyRuleView {
  id: string;
  enterpriseId: string;
  ruleCode: string;
  revision: number;
  status: 'active' | 'superseded' | 'disabled';
  title: string;
  sourceText: string;
  template: 'launch_review';
  scope: GovernancePolicyScope;
  triggerEvent: 'launch_preparation';
  action: 'campaign_publish';
  materials: GovernancePolicyMaterial[];
  afterMeeting: GovernancePolicyAfterMeeting;
  approverRole: GovernancePolicyApproverRole | null;
  dependsOnRuleCodes: string[];
  applyTo: 'future';
  effectiveFrom: string;
  createdByUserId: string;
  disabledByUserId: string | null;
  disabledAt: string | null;
  createdAt: string;
}

export interface GovernancePolicyConflict {
  id: string;
  code:
    | 'DEPENDENCY_CYCLE'
    | 'APPROVER_UNAVAILABLE'
    | 'EXISTING_STRICTER_RULE'
    | 'EMERGENCY_STOP_ACTIVE';
  severity: 'hard' | 'advisory';
  title: string;
  message: string;
  relatedRuleCodes: string[];
  ackId?: string;
}

export interface GovernancePolicyEvalResult {
  outcome: 'ALLOW' | 'WAIT_MATERIAL' | 'WAIT_APPROVAL' | 'BLOCKED' | 'DENY';
  reasonCode: string;
  message: string;
  matchedRules: Array<{
    ruleId: string;
    ruleCode: string;
    revision: number;
    title: string;
    afterMeeting: GovernancePolicyAfterMeeting;
    approverRole: GovernancePolicyApproverRole | null;
  }>;
  requiredMaterials: GovernancePolicyMaterial[];
  missingMaterials: GovernancePolicyMaterial[];
  missingMeetingSummary: boolean;
  cyclePaths: string[][];
}

export interface GovernancePolicyPreviewView {
  previewId: string;
  baseSetRevision: number;
  draft: GovernancePolicyDraft;
  scenarios: Array<{
    launchClass: 'normal_new' | 'brand_launch';
    label: string;
    evaluation: GovernancePolicyEvalResult;
  }>;
  conflicts: GovernancePolicyConflict[];
  requiredAckIds: string[];
  hasHardConflict: boolean;
  coverageNote: string;
  expiresAt: string;
}

export interface GovernanceLaunchItemView {
  id: string;
  enterpriseId: string;
  projectCode: string;
  campaignId: string | null;
  launchClass: GovernanceLaunchClass;
  title: string;
  planRevision: number;
  materialsStatus: { price?: boolean; inventory?: boolean; risk?: boolean };
  meetingSummary: string | null;
  evidenceSnapshot: Array<{ label: string; value: string; source?: string }>;
  createdAt: string;
  updatedAt: string;
}

export interface GovernanceDecisionView {
  id: string;
  enterpriseId: string;
  targetType: 'campaign_publish' | 'launch_item' | 'operating_node';
  targetId: string;
  targetRevision: number;
  action: string;
  requirementKey: string;
  subject: string;
  question: string;
  reason: string;
  proposal: string;
  waitingImpact: string;
  deadlineAt: string | null;
  matchedRuleRefs: Array<{
    ruleId: string;
    ruleCode: string;
    revision: number;
    title: string;
    afterMeeting: GovernancePolicyAfterMeeting;
    approverRole: GovernancePolicyApproverRole | null;
  }>;
  requiredApproverRole: GovernancePolicyApproverRole;
  status: GovernanceDecisionStatus;
  decidedByUserId: string | null;
  decidedByName?: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export function listGovernancePoliciesApi(enterpriseId: string) {
  return apiRequest<{ currentRevision: number; rules: GovernancePolicyRuleView[] }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/policies`,
  );
}

export function draftGovernancePolicyApi(enterpriseId: string, text: string) {
  return apiRequest<{
    draft: GovernancePolicyDraft;
    unresolvedFields: string[];
    unrecognizedNotes: string[];
  }>(`/api/enterprises/${encodeURIComponent(enterpriseId)}/policies/draft`, {
    method: 'POST',
    body: JSON.stringify({ text, template: 'launch_review' }),
  });
}

export function previewGovernancePolicyApi(
  enterpriseId: string,
  draft: GovernancePolicyDraft,
) {
  return apiRequest<GovernancePolicyPreviewView>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/policies/preview`,
    { method: 'POST', body: JSON.stringify(draft) },
  );
}

export function activateGovernancePolicyApi(
  enterpriseId: string,
  body: {
    previewId: string;
    expectedRevision: number;
    ackIds: string[];
    requestId: string;
  },
) {
  return apiRequest<{
    rule: GovernancePolicyRuleView;
    currentRevision: number;
    idempotent: boolean;
  }>(`/api/enterprises/${encodeURIComponent(enterpriseId)}/policies/activate`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function disableGovernancePolicyApi(
  enterpriseId: string,
  ruleId: string,
  reason?: string,
) {
  return apiRequest<{ rule: GovernancePolicyRuleView; currentRevision: number }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/policies/${encodeURIComponent(ruleId)}/disable`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

export function listGovernanceDecisionsApi(
  enterpriseId: string,
  status?: GovernanceDecisionStatus,
) {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiRequest<{
    decisions: GovernanceDecisionView[];
    launchItems: GovernanceLaunchItemView[];
  }>(`/api/enterprises/${encodeURIComponent(enterpriseId)}/decisions${qs}`);
}

export function resolveGovernanceDecisionApi(
  enterpriseId: string,
  decisionId: string,
  body: {
    decision: 'approved' | 'rejected';
    expectedRevision: number;
    requestId: string;
    note?: string;
  },
) {
  return apiRequest<{ decision: GovernanceDecisionView; idempotent: boolean }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/decisions/${encodeURIComponent(decisionId)}/resolve`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

// REQ-075: Post-hoc interventions, external receipts, resource conflicts & mid-run steer
export type InterventionIntent = 'inquiry' | 'suggestion' | 'adjust' | 'pause' | 'resume' | 'terminate';
export type InterventionStatus = 'recorded' | 'awaiting_receipts' | 'completed' | 'cancelled';
export type ExternalReceiptStatus = 'pending_check' | 'confirmed_stopped' | 'external_unknown' | 'manual_verified';
export type ResourceConflictSeverity = 'blocking' | 'advisory';

export interface GoalInterventionImpactView {
  goalId: string;
  goalTitle: string;
  status: string;
  controlRevision: number;
  spentRmb: number;
  budgetCapRmb: number;
  runningNodeCount: number;
  pendingNodeCount: number;
  watchingNodeCount: number;
  activeCycleCount: number;
  publishedActions: Array<{
    id: string;
    channel: string;
    adapterMode: string;
    status: string;
    publishedUrl: string | null;
    externalPostId: string | null;
  }>;
  unverifiedReceiptCount: number;
}

export interface ExternalReceiptView {
  id: string;
  enterpriseId: string;
  interventionId: string;
  goalId: string;
  channelActionId: string | null;
  channel: string;
  externalRef: string;
  receiptStatus: ExternalReceiptStatus;
  note: string | null;
  verifiedByUserId: string | null;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GoalInterventionView {
  id: string;
  enterpriseId: string;
  goalId: string;
  intent: InterventionIntent;
  message: string;
  responseSummary: string;
  impactSnapshot: Record<string, unknown>;
  status: InterventionStatus;
  controlRevisionAtAction: number;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  receipts: ExternalReceiptView[];
}

export interface ResourceConflictView {
  id: string;
  enterpriseId: string;
  conflictKey: string;
  conflictType: 'budget_oversubscribed' | 'channel_overlap';
  severity: ResourceConflictSeverity;
  resourceLabel: string;
  availableAmount: number | null;
  requestedAmount: number | null;
  shortfallAmount: number | null;
  affectedGoalIds: string[];
  summary: string;
  status: 'open' | 'resolved';
  resolutionNote: string | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  lastCheckedAt: string;
  createdAt: string;
  updatedAt: string;
}

export function getGoalInterventionImpactApi(enterpriseId: string, goalId: string) {
  return apiRequest<{ impact: GoalInterventionImpactView }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/operating-hub/goals/${encodeURIComponent(goalId)}/intervention-impact`,
  );
}

export function listInterventionsApi(enterpriseId: string, goalId?: string) {
  const qs = goalId ? `?goalId=${encodeURIComponent(goalId)}` : '';
  return apiRequest<{
    interventions: GoalInterventionView[];
    unverifiedReceipts: ExternalReceiptView[];
  }>(`/api/enterprises/${encodeURIComponent(enterpriseId)}/interventions${qs}`);
}

export function executeGoalInterventionApi(
  enterpriseId: string,
  goalId: string,
  body: {
    intent: InterventionIntent;
    message: string;
    forceAckUnknownReceipts?: boolean;
  },
) {
  return apiRequest<{
    intervention: GoalInterventionView;
    goalStatus: string;
    controlRevision: number;
  }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/operating-hub/goals/${encodeURIComponent(goalId)}/intervene`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export function verifyExternalReceiptApi(
  enterpriseId: string,
  receiptId: string,
  body: { status: 'confirmed_stopped' | 'manual_verified' | 'external_unknown'; note?: string },
) {
  return apiRequest<{ receipt: ExternalReceiptView; interventionStatus: string }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/external-receipts/${encodeURIComponent(receiptId)}/verify`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export function listResourceConflictsApi(enterpriseId: string) {
  return apiRequest<{ conflicts: ResourceConflictView[] }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/resource-conflicts`,
  );
}

export function resolveResourceConflictApi(
  enterpriseId: string,
  conflictId: string,
  note?: string,
) {
  return apiRequest<{ conflict: ResourceConflictView }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/resource-conflicts/${encodeURIComponent(conflictId)}/resolve`,
    { method: 'POST', body: JSON.stringify({ note }) },
  );
}

export function steerOperatingNodeApi(enterpriseId: string, nodeId: string, message: string) {
  return apiRequest<{
    annotationId: string;
    deliveryStatus: 'injected_live' | 'saved_annotation_only';
    note: string;
  }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/operating-hub/nodes/${encodeURIComponent(nodeId)}/steer`,
    { method: 'POST', body: JSON.stringify({ message }) },
  );
}

// REQ-076: Topic backlog queue, cycle decision snapshot & factual workforce profiles
export type OperatingBacklogPriority = 'high' | 'normal' | 'low';
export type OperatingBacklogStatus = 'queued' | 'consumed' | 'archived';

export interface OperatingBacklogItemView {
  id: string;
  enterpriseId: string;
  goalId: string;
  title: string;
  notes: string;
  channel: string | null;
  priority: OperatingBacklogPriority;
  status: OperatingBacklogStatus;
  consumedByCycleId: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingCycleDecisionSnapshot {
  capturedAt: string;
  controlMode: OperatingControlMode;
  budgetCapRmb: number;
  spentRmb: number;
  remainingRmb: number;
  openAnnotationCount: number;
  queuedBacklogTitles: string[];
  recentPublishedCount: number;
  summary: string;
}

export interface OperatingStaffWorkforceProfile {
  roleKey: string;
  totalNodes: number;
  completedNodes: number;
  runningNodes: number;
  failedNodes: number;
  qaReviewCount: number;
  qaApprovedCount: number;
  avgQaScore: number | null;
  approvedMemoryCount: number;
  capabilityPacks: Array<{
    capabilityId: string;
    name: string;
    enabled: boolean;
    revision: number;
  }>;
  enabledSkillsCount: number;
}

export function getOperatingWorkforceProfilesApi(enterpriseId: string) {
  return apiRequest<{ profiles: OperatingStaffWorkforceProfile[] }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/operating-hub/workforce-profiles`,
  );
}

export function listOperatingBacklogApi(
  enterpriseId: string,
  goalId: string,
  status?: OperatingBacklogStatus,
) {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiRequest<{ items: OperatingBacklogItemView[] }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/operating-hub/goals/${encodeURIComponent(goalId)}/backlog${qs}`,
  );
}

export function createOperatingBacklogApi(
  enterpriseId: string,
  goalId: string,
  body: {
    title: string;
    notes?: string;
    channel?: string | null;
    priority?: OperatingBacklogPriority;
  },
) {
  return apiRequest<{ item: OperatingBacklogItemView }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/operating-hub/goals/${encodeURIComponent(goalId)}/backlog`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export function updateOperatingBacklogApi(
  enterpriseId: string,
  itemId: string,
  body: {
    title?: string;
    notes?: string;
    channel?: string | null;
    priority?: OperatingBacklogPriority;
    status?: OperatingBacklogStatus;
  },
) {
  return apiRequest<{ item: OperatingBacklogItemView }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/operating-hub/backlog/${encodeURIComponent(itemId)}`,
    { method: 'PATCH', body: JSON.stringify(body) },
  );
}

export function deleteOperatingBacklogApi(enterpriseId: string, itemId: string) {
  return apiRequest<{ deleted: true }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/operating-hub/backlog/${encodeURIComponent(itemId)}`,
    { method: 'DELETE' },
  );
}
