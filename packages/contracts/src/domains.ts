export const STATE_DOMAINS = [
  'access',
  'budget',
  'activation',
  'goal',
  'task',
  'action',
  'handover',
  'verdict',
  'outcome',
  'posting',
  'proof',
  'experience',
] as const;

export type StateDomain = (typeof STATE_DOMAINS)[number];

export const BINDING_RELATIONS = ['lead', 'execute', 'assist', 'review'] as const;
export type BindingRelation = (typeof BINDING_RELATIONS)[number];

export const BINDING_STATUSES = ['draft', 'scheduled', 'active', 'revoked', 'expired'] as const;
export type BindingStatus = (typeof BINDING_STATUSES)[number];

export const ACTOR_KINDS = ['human', 'ai_agent'] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

export const ENTERPRISE_TEMPLATES = ['robot-marketing', 'airumo-sandbox'] as const;
export type EnterpriseTemplate = (typeof ENTERPRISE_TEMPLATES)[number];

export const SUCCESS_METRIC_MODES = ['autonomous_trial_save', 'lead_conversion'] as const;
export type SuccessMetricMode = (typeof SUCCESS_METRIC_MODES)[number];

export const EXPIRY_PROOF_SOURCES = [
  'control_commit',
  'v5_verified_anchor',
  'missing_historical_proof',
] as const;
export type ExpiryProofSource = (typeof EXPIRY_PROOF_SOURCES)[number];

export const CONVERSION_EVENT_KINDS = [
  'lead_reservation',
  'valid_registration',
  'trial_started',
  'autonomous_save',
  'assisted_save',
] as const;
export type ConversionEventKind = (typeof CONVERSION_EVENT_KINDS)[number];

export const REVENUE_STATUSES = ['confirmed', 'unknown'] as const;
export type RevenueStatus = (typeof REVENUE_STATUSES)[number];

export const REVIEW_OPINION_REQUEST_STATUSES = [
  'pending',
  'completed',
  'superseded',
  'cancelled',
] as const;
export type ReviewOpinionRequestStatus = (typeof REVIEW_OPINION_REQUEST_STATUSES)[number];

export const MEMBERSHIP_ROLES = ['owner', 'admin', 'member'] as const;
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];

export const ENTERPRISE_PERMISSIONS = [
  'product:edit',
  'campaign:create',
  'campaign:review',
  'channels:manage',
  'channels:view',
  'analytics:view',
  'budget:manage',
  'models:manage',
  'members:manage',
  'governance:stop',
] as const;
export type EnterprisePermission = (typeof ENTERPRISE_PERMISSIONS)[number];

export const INVITATION_KINDS = ['direct_email', 'share_link'] as const;
export type InvitationKind = (typeof INVITATION_KINDS)[number];

export const INVITATION_STATUSES = ['pending', 'accepted', 'declined', 'revoked', 'expired'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const STOP_MODES = ['stop', 'takeover'] as const;
export type StopMode = (typeof STOP_MODES)[number];

export const INDEPENDENT_KINDS = ['review', 'ledger', 'quality'] as const;
export type IndependentKind = (typeof INDEPENDENT_KINDS)[number];

export const EVIDENCE_SOURCE_TYPES = ['claim', 'document', 'asset'] as const;
export type EvidenceSourceType = (typeof EVIDENCE_SOURCE_TYPES)[number];

export const EVIDENCE_WRITABLE_STATUSES = ['active', 'pending_source', 'example_level'] as const;
export type EvidenceWritableStatus = (typeof EVIDENCE_WRITABLE_STATUSES)[number];

export const EVIDENCE_STATUSES = ['active', 'pending_source', 'example_level', 'revoked'] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

export const BASELINE_PROPOSAL_STATUSES = [
  'draft',
  'pending_confirmation',
  'applied',
  'rejected',
  'superseded',
] as const;
export type BaselineProposalStatus = (typeof BASELINE_PROPOSAL_STATUSES)[number];

export const MODEL_PROVIDER_SCOPES = ['platform', 'enterprise', 'personal'] as const;
export type ModelProviderScope = (typeof MODEL_PROVIDER_SCOPES)[number];

export const MODEL_PROVIDER_KINDS = ['openai_compatible', 'gemini', 'anthropic', 'synthetic_mock'] as const;
export type ModelProviderKind = (typeof MODEL_PROVIDER_KINDS)[number];

export const MODEL_VENDORS = [
  'deepseek',
  'qwen',
  'openai',
  'kimi',
  'minimax',
  'anthropic',
  'gemini',
  'custom',
  'synthetic_mock',
] as const;
export type ModelVendor = (typeof MODEL_VENDORS)[number];

export const MODEL_REGIONS = ['default', 'cn', 'intl'] as const;
export type ModelRegion = (typeof MODEL_REGIONS)[number];

export const MODEL_PURPOSES = ['chat', 'reasoning', 'vision', 'image', 'video', 'audio'] as const;
export type ModelPurpose = (typeof MODEL_PURPOSES)[number];

export const MODEL_PURPOSE_SCOPES = ['chat', 'image', 'video', 'audio'] as const;
export type ModelPurposeScope = (typeof MODEL_PURPOSE_SCOPES)[number];

export const MODEL_DEFAULT_MODES = ['enterprise', 'platform', 'custom'] as const;
export type ModelDefaultMode = (typeof MODEL_DEFAULT_MODES)[number];

export const LEGACY_MODEL_DEFAULT_MODES = ['enterprise', 'platform', 'personal', 'custom'] as const;
export type LegacyModelDefaultMode = (typeof LEGACY_MODEL_DEFAULT_MODES)[number];

export const MODEL_REASONING_MODES = ['auto', 'none', 'toggle', 'levels', 'always'] as const;
export type ModelReasoningMode = (typeof MODEL_REASONING_MODES)[number];

export const MODEL_PRICING_CURRENCIES = ['CNY', 'USD'] as const;
export type ModelPricingCurrency = (typeof MODEL_PRICING_CURRENCIES)[number];

export const MODEL_REQUEST_STATUSES = ['in_flight', 'succeeded', 'failed', 'unknown'] as const;
export type ModelRequestStatus = (typeof MODEL_REQUEST_STATUSES)[number];

export const MODEL_REQUEST_KINDS = ['chat', 'reasoning', 'vision', 'image', 'video', 'audio'] as const;
export type ModelRequestKind = (typeof MODEL_REQUEST_KINDS)[number];

export const PRICING_SOURCES = ['custom', 'reference', 'free_mock', 'unpriced'] as const;
export type PricingSource = (typeof PRICING_SOURCES)[number];

export const BUDGET_SCOPE_TYPES = ['platform_default', 'platform_user', 'enterprise'] as const;
export type BudgetScopeType = (typeof BUDGET_SCOPE_TYPES)[number];

export const ENTERPRISE_BUDGET_APPLY_SCOPES = ['all', 'platform_only'] as const;
export type EnterpriseBudgetApplyScope = (typeof ENTERPRISE_BUDGET_APPLY_SCOPES)[number];

export const SETTLEMENT_STATUSES = ['draft', 'locked'] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];

export const BUDGET_RESERVATION_STATUSES = ['reserved', 'settled', 'released', 'reconcile_required'] as const;
export type BudgetReservationStatus = (typeof BUDGET_RESERVATION_STATUSES)[number];

export const BUDGET_TRANSITION_ACTIONS = ['settle', 'release', 'mark_reconcile'] as const;
export type BudgetTransitionAction = (typeof BUDGET_TRANSITION_ACTIONS)[number];

export const CAMPAIGN_STATUSES = [
  'draft',
  'running',
  'in_review',
  'revision_required',
  'approved',
  'exported',
  'published',
  'suspended_evidence_revoked',
  'failed',
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CHANNEL_ADAPTER_MODES = ['simulated', 'manual_export', 'public_landing'] as const;
export type ChannelAdapterMode = (typeof CHANNEL_ADAPTER_MODES)[number];

export const CONTENT_FORMATS = [
  'xiaohongshu',
  'zhihu',
  'wechat_article',
  'short_post',
  'short_video',
  'landing_page',
] as const;
export type ContentFormat = (typeof CONTENT_FORMATS)[number];

export const IMAGE_ASPECT_RATIOS = ['1:1', '3:4', '4:3', '16:9', '9:16'] as const;
export type ImageAspectRatio = (typeof IMAGE_ASPECT_RATIOS)[number];

export const TASK_STATUSES = [
  'queued',
  'leased',
  'succeeded',
  'failed',
  'dead_letter',
  'cancelled',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const REVIEW_DECISIONS = ['approved', 'rejected', 'advisory_only'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export const LEDGER_ENTRY_KINDS = ['original', 'reversal', 'adjustment'] as const;
export type LedgerEntryKind = (typeof LEDGER_ENTRY_KINDS)[number];

export const HANDOVER_STAGES = ['lead_intent', 'deal_won', 'payment_received'] as const;
export type HandoverStage = (typeof HANDOVER_STAGES)[number];

export const HANDOVER_STATUSES = ['pending', 'accepted', 'rejected'] as const;
export type HandoverStatus = (typeof HANDOVER_STATUSES)[number];

export const TICKET_KINDS = ['defect', 'feature_request'] as const;
export type TicketKind = (typeof TICKET_KINDS)[number];

export const TICKET_STATUSES = [
  'triaged',
  'in_repair',
  'awaiting_qa',
  'awaiting_customer_retest',
  'closed',
  'reopened',
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const MEMORY_CATEGORIES = ['marketing', 'research', 'support', 'governance'] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export const MEMORY_STATUSES = ['candidate', 'active', 'quarantined', 'expired', 'revoked'] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export const KNOWLEDGE_DOC_CATEGORIES = [
  'industry',
  'competitor',
  'channel_rule',
  'brand_guide',
  'methodology',
] as const;
export type KnowledgeDocCategory = (typeof KNOWLEDGE_DOC_CATEGORIES)[number];

export const KNOWLEDGE_DOC_STATUSES = ['active', 'archived'] as const;
export type KnowledgeDocStatus = (typeof KNOWLEDGE_DOC_STATUSES)[number];

export const KNOWLEDGE_DOC_SOURCES = ['platform', 'enterprise'] as const;
export type KnowledgeDocSource = (typeof KNOWLEDGE_DOC_SOURCES)[number];

export interface HealthComponentStatus {
  status: 'ok' | 'error';
  latencyMs?: number;
  message?: string;
}

export interface SystemHealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  timestamp: string;
  components: {
    postgres: HealthComponentStatus;
    redis: HealthComponentStatus;
    storage: HealthComponentStatus;
  };
}
