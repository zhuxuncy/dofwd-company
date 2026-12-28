import { runRoleAgentTurn } from '@dofwd-company/agent-runtime';
import {
  type RuntimeExperienceMemory,
  type RuntimeKnowledgeDoc,
  type SkillDefinition,
  DomainError,
  type AiRoleKey,
  type ContentFormat,
  type ExecutionTraceStep,
} from '@dofwd-company/contracts';
import { campaigns, evidenceItems, type AppDatabase } from '@dofwd-company/db';
import {
  allocateContextBudget,
  claimTaskLease,
  commitFencedCampaignPipelineOutputs,
  failTaskLease,
  getProductProfile,
  resolveEffectiveSkillsForRole,
  resolveRuntimeKnowledgeForRole,
  resolveRuntimeMemoriesForRole,
  saveAiDeliverableToWorkspace,
  saveTaskStepResult,
  scoreTextRelevance,
  selectOnDemandSkills,
  summarizeStructuredText,
  verifyEffectiveDutyAuthority,
  type AllocatedContextBudget,
  type SkillIndexEntry,
  type SkillSelectionResult,
} from '@dofwd-company/governance';
import { and, eq, inArray } from 'drizzle-orm';
import type { ModelGatewayClient } from './gateway-client.js';
import {
  buildHardGuardrailsText,
  formatProductProfileForPrompt,
  parseDeliverablesFromModelText,
} from './marketing-ai.js';
import type { StorageService } from './s3.js';
import { loadRuntimeSkillAssets } from './skill-runtime-assets.js';

interface PipelineStepPayload {
  actorId: string;
  leadActorId?: string;
  actorName: string;
  text: string;
  headline?: string;
  body?: string;
  deliverablesJson?: Record<string, unknown>;
  requestId: string;
  traceStep?: ExecutionTraceStep;
}

export const ROLE_CONTEXT_BUDGET_CHARS = 12_000;
const DEFAULT_MAX_FULL_SKILLS = 3;
const WORKSPACE_BLOCK_SPLIT_RE = /\n\n(?=【(?:手动引用|授权自动参考)空间资料：)/;

type SelectableRoleSkill = SkillDefinition & { description: string };

/**
 * Selects only the Top N most relevant enabled skills for full instruction loading
 * (default 3, plus any explicitly pinned keys) and returns remaining skills as a compact 1-line index.
 */
export function selectOnDemandRoleSkills(
  skills: readonly SkillDefinition[],
  ctx: {
    roleKey: AiRoleKey;
    query: string;
    channel?: string | null;
    contentFormat?: string | null;
    mediaMode?: 'graphic' | 'video' | null;
    maxFullSkills?: number;
    pinnedSkillKeys?: readonly string[];
  },
): SkillSelectionResult<SelectableRoleSkill> {
  const adapted: SelectableRoleSkill[] = skills
    .filter((s) => s.enabled && s.roleKey === ctx.roleKey)
    .map((s) => ({ ...s, description: s.triggerHint || s.name }));
  return selectOnDemandSkills(adapted, {
    roleKey: ctx.roleKey,
    query: ctx.query,
    channel: ctx.channel,
    contentFormat: ctx.contentFormat,
    mediaMode: ctx.mediaMode,
    maxFullSkills: ctx.maxFullSkills ?? DEFAULT_MAX_FULL_SKILLS,
    pinnedSkillKeys: ctx.pinnedSkillKeys,
  });
}

export function formatSkillIndexPrompt(indexOnlySkills: readonly SkillIndexEntry[]): string {
  if (indexOnlySkills.length === 0) return '';
  const lines = indexOnlySkills.map(
    (s) => `- ${s.name}（${s.skillKey}）：${s.description}`,
  );
  return `已启用但本轮未全文加载的技能索引（需要时可按需调用）：\n${lines.join('\n')}`;
}

export function rankByTextRelevance<T>(
  items: readonly T[],
  query: string,
  toText: (item: T) => string,
): T[] {
  const trimmed = query.trim();
  if (!trimmed || items.length <= 1) return [...items];
  return items
    .map((item, idx) => ({ item, idx, score: scoreTextRelevance(trimmed, toText(item)) }))
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map((entry) => entry.item);
}

export function rankWorkspaceSnippet(snippet: string, query: string): string {
  if (!snippet.trim() || !query.trim()) return snippet;
  const blocks = snippet.split(WORKSPACE_BLOCK_SPLIT_RE).filter((b) => b.trim().length > 0);
  if (blocks.length <= 1) return snippet;
  return rankByTextRelevance(blocks, query, (b) => b).join('\n\n');
}

function estimateSkillsFullText(fullSkills: readonly SkillDefinition[]): string {
  return fullSkills
    .map((s) => `### ${s.name} (${s.skillKey})\n${s.instructions}`)
    .join('\n\n');
}

function formatKnowledgeEstimate(docs: readonly RuntimeKnowledgeDoc[]): string {
  return docs.map((d) => `### ${d.title}\n${d.summary ? `${d.summary}\n` : ''}${d.content}`).join('\n\n');
}

function formatMemoryEstimate(memories: readonly RuntimeExperienceMemory[]): string {
  return memories
    .map((m) => `### ${m.title}\n${m.lessonText}`)
    .join('\n\n');
}

export function allocateRoleContextSections(input: {
  coreProfileText: string;
  fullSkills: readonly SkillDefinition[];
  indexOnlySkills: readonly SkillIndexEntry[];
  skillAssetsChars?: number;
  hardGuardrailsChars?: number;
  evidenceText?: string;
  workspaceSnippet?: string;
  knowledgeDocs: readonly RuntimeKnowledgeDoc[];
  memories: readonly RuntimeExperienceMemory[];
  historyEpisodesText?: string;
  query: string;
  totalBudgetChars?: number;
}): {
  budget: AllocatedContextBudget;
  coreProfileText: string;
  skillIndexText: string;
  evidenceText?: string;
  workspaceSnippet: string;
  knowledgeDocs: RuntimeKnowledgeDoc[];
  memories: RuntimeExperienceMemory[];
  historyEpisodesText: string;
  maxSystemChars: number;
} {
  const rankedDocs = rankByTextRelevance(
    input.knowledgeDocs,
    input.query,
    (d) => `${d.title} ${d.summary ?? ''} ${d.content}`,
  );
  const rankedMemories = rankByTextRelevance(
    input.memories,
    input.query,
    (m) => `${m.title} ${m.lessonText} ${m.applicableScope ?? ''} ${m.counterExample ?? ''}`,
  );
  const rankedWorkspace = rankWorkspaceSnippet(input.workspaceSnippet ?? '', input.query);
  const rawSkillIndex = formatSkillIndexPrompt(input.indexOnlySkills);
  const rawEvidence = input.evidenceText?.trim() ?? '';
  const combinedEvWs = [rawEvidence, rankedWorkspace].filter(Boolean).join('\n\n');
  const rawKnowledge = formatKnowledgeEstimate(rankedDocs);
  const rawMemories = formatMemoryEstimate(rankedMemories);
  const combinedKm = [rawKnowledge, rawMemories].filter(Boolean).join('\n\n');
  const rawSkillsText = [estimateSkillsFullText(input.fullSkills), rawSkillIndex]
    .filter(Boolean)
    .join('\n\n');

  const budget = allocateContextBudget(
    [
      { key: 'coreProfile', weight: 20, required: true, content: input.coreProfileText },
      { key: 'skills', weight: 25, required: true, content: rawSkillsText },
      { key: 'evidenceWorkspace', weight: 20, content: combinedEvWs },
      { key: 'knowledgeMemory', weight: 15, content: combinedKm },
      { key: 'historyEpisodes', weight: 20, content: input.historyEpisodesText ?? '' },
    ],
    input.totalBudgetChars ?? ROLE_CONTEXT_BUDGET_CHARS,
  );

  // Split allocated evidence/workspace budget cleanly without blind mid-rule slicing.
  const evWsLimit = Math.max(0, budget.sections.evidenceWorkspace?.text.length ?? 0);
  let evidenceOut = rawEvidence;
  let workspaceOut = rankedWorkspace;
  if (rawEvidence && rankedWorkspace && rawEvidence.length + rankedWorkspace.length > evWsLimit) {
    const evTarget = Math.max(240, Math.min(rawEvidence.length, Math.floor(evWsLimit * 0.65)));
    evidenceOut = summarizeStructuredText(rawEvidence, evTarget).digest;
    const wsTarget = Math.max(200, evWsLimit - evidenceOut.length);
    workspaceOut = summarizeStructuredText(rankedWorkspace, wsTarget).digest;
  } else if (rawEvidence && !rankedWorkspace) {
    evidenceOut = budget.sections.evidenceWorkspace?.text ?? rawEvidence;
  } else if (!rawEvidence && rankedWorkspace) {
    workspaceOut = budget.sections.evidenceWorkspace?.text ?? rankedWorkspace;
  }

  // Distribute allocated knowledge+memory budget (60/40 with slack shift) while preserving structure.
  const kmLimit = Math.max(600, budget.sections.knowledgeMemory?.text.length ?? 0);
  const kmTotalRaw = rawKnowledge.length + rawMemories.length;
  let boundedDocs = rankedDocs;
  let boundedMemories = rankedMemories;
  if (kmTotalRaw > kmLimit) {
    const memShare = Math.min(rawMemories.length, Math.max(240, Math.floor(kmLimit * 0.4)));
    const docShare = Math.max(240, kmLimit - memShare);
    const perDocCap = rankedDocs.length > 0 ? Math.max(240, Math.floor(docShare / rankedDocs.length)) : 0;
    const perMemCap = rankedMemories.length > 0 ? Math.max(180, Math.floor(memShare / rankedMemories.length)) : 0;
    boundedDocs = rankedDocs.map((d) => ({
      ...d,
      content: summarizeStructuredText(d.content, perDocCap).digest,
    }));
    boundedMemories = rankedMemories.map((m) => ({
      ...m,
      lessonText: summarizeStructuredText(m.lessonText, perMemCap).digest,
    }));
  }

  const skillIndexText = rawSkillIndex
    ? summarizeStructuredText(rawSkillIndex, 1200).digest
    : '';
  const skillsBudget = Math.max(2000, budget.sections.skills?.text.length ?? 3000);
  // Reserve headroom for already-loaded skill assets, role identity, and hard guardrails
  // so assembleRoleContext never silently starves ranked L3 knowledge or L4 active memories.
  const fixedSystemOverhead =
    (input.skillAssetsChars ?? 0) + (input.hardGuardrailsChars ?? 0) + 2400;
  const maxSystemChars = Math.max(
    24_000,
    skillsBudget + kmLimit + evidenceOut.length + skillIndexText.length + workspaceOut.length + fixedSystemOverhead,
  );

  return {
    budget,
    coreProfileText: budget.sections.coreProfile?.text ?? input.coreProfileText,
    skillIndexText,
    evidenceText: evidenceOut || undefined,
    workspaceSnippet: workspaceOut,
    knowledgeDocs: boundedDocs,
    memories: boundedMemories,
    historyEpisodesText: budget.sections.historyEpisodes?.text ?? '',
    maxSystemChars,
  };
}

/**
 * Executes positioning -> copywriting -> growth steps inside a leased workflow task
 * via the isolated DeepSeek Harness runtime (`@dofwd-company/agent-runtime`).
 * Reuses already persisted steps in `stepStateJson` so crash recovery resumes cleanly.
 */
export async function runMarketingTaskPipeline(input: {
  db: AppDatabase;
  gateway: ModelGatewayClient;
  storage?: StorageService;
  enterpriseId: string;
  taskId: string;
  leaseOwner: string;
  providerId?: string;
  userId?: string;
  selectedSkillKeys?: string[] | null;
}) {
  const leased = await claimTaskLease(input.db, {
    enterpriseId: input.enterpriseId,
    taskId: input.taskId,
    leaseOwner: input.leaseOwner,
  });

  try {
    const [camp] = await input.db
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, leased.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!camp) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'marketing.pipeline' });
    }

    const effectiveUserId = input.userId ?? camp.createdByUserId;
    const effectiveSkillOverride =
      input.selectedSkillKeys !== undefined ? input.selectedSkillKeys : (camp.selectedSkillKeys ?? null);
    const productProfile = await getProductProfile(input.db, input.enterpriseId);
    const productContext = formatProductProfileForPrompt(productProfile);
    const hardGuardrails = buildHardGuardrailsText(productProfile);

    let evidenceSummary = '无引用证据';
    let evidenceCodes: string[] = [];
    if (camp.citedEvidenceIds.length > 0) {
      const evRows = await input.db
        .select({
          code: evidenceItems.code,
          version: evidenceItems.version,
          title: evidenceItems.title,
          claimText: evidenceItems.claimText,
          status: evidenceItems.status,
        })
        .from(evidenceItems)
        .where(and(eq(evidenceItems.enterpriseId, input.enterpriseId), inArray(evidenceItems.id, camp.citedEvidenceIds)));
      if (evRows.some((e) => e.status !== 'active')) {
        throw new DomainError('CONFLICT', '活动引用的证据已撤回，终止生成', { operation: 'marketing.pipeline' });
      }
      evidenceSummary = evRows.map((e) => `[${e.code} v${e.version}] ${e.title}: ${e.claimText}`).join('\n');
      evidenceCodes = [...new Set(evRows.map((e) => e.code))];
    }

    const steps = { ...(leased.stepStateJson as Record<string, PipelineStepPayload | undefined>) };

    // Step 1: positioning
    let posStep = steps.position;
    if (!posStep) {
      const auth = await verifyEffectiveDutyAuthority(input.db, input.enterpriseId, {
        projectCode: camp.projectCode,
        dutyKey: 'position',
      });
      if (!auth.ok) {
        throw new DomainError(auth.code === 'EMERGENCY_STOPPED' ? 'EMERGENCY_STOPPED' : 'CONFLICT', auth.message, {
          operation: 'marketing.position',
        });
      }

      const posQuery = `${camp.title} ${camp.channel} ${camp.targetAudience} ${camp.brief}`;
      const [skills, knowledgeDocs, memories] = await Promise.all([
        resolveEffectiveSkillsForRole(
          input.db,
          input.enterpriseId,
          'role_a07',
          effectiveSkillOverride,
        ),
        resolveRuntimeKnowledgeForRole(
          input.db,
          input.enterpriseId,
          'role_a07',
          `${camp.title} ${camp.channel} ${camp.targetAudience}`,
        ),
        resolveRuntimeMemoriesForRole(input.db, input.enterpriseId, 'role_a07'),
      ]);
      const selectedPosSkills = selectOnDemandRoleSkills(skills, {
        roleKey: 'role_a07',
        query: posQuery,
        channel: camp.channel,
        contentFormat: camp.contentFormat,
        pinnedSkillKeys: effectiveSkillOverride ?? undefined,
      });
      const skillAssets = await loadRuntimeSkillAssets({
        db: input.db,
        storage: input.storage,
        enterpriseId: input.enterpriseId,
        activeSkills: selectedPosSkills.fullSkills,
      });
      const posCtx = allocateRoleContextSections({
        coreProfileText: productContext,
        fullSkills: selectedPosSkills.fullSkills,
        indexOnlySkills: selectedPosSkills.indexOnlySkills,
        skillAssetsChars: skillAssets.reduce((sum, a) => sum + a.content.length + a.relativePath.length + 32, 0),
        hardGuardrailsChars: hardGuardrails?.length ?? 0,
        evidenceText: evidenceCodes.length > 0 ? evidenceSummary : undefined,
        knowledgeDocs,
        memories,
        historyEpisodesText: camp.brief,
        query: posQuery,
      });
      const requestId = `mkt:${leased.id}:pos`;
      const turn = await runRoleAgentTurn({
        stepKey: 'position',
        roleKey: 'role_a07',
        skills: selectedPosSkills.fullSkills,
        skillAssets,
        knowledgeDocs: posCtx.knowledgeDocs,
        memories: posCtx.memories,
        evidenceCodes,
        evidenceText: posCtx.evidenceText,
        hardGuardrailsText: hardGuardrails,
        extraContextText: posCtx.skillIndexText || undefined,
        maxSystemChars: posCtx.maxSystemChars,
        taskPrompt: `请结合产品档案与有效证据，为推广活动「${camp.title}」（受众：${camp.targetAudience}，渠道：${camp.channel}）产出简洁的定位摘要与核心切入点。\n\n产品档案：\n${posCtx.coreProfileText}\n\n活动简报：${posCtx.historyEpisodesText}`,
        maxTokens: 8192,
        gatewayInfer: (req) => input.gateway.infer(req),
        enterpriseId: input.enterpriseId,
        userId: effectiveUserId,
        routingPurpose: input.providerId ? undefined : 'reasoning',
        requestKind: 'reasoning',
        projectCode: camp.projectCode,
        campaignId: camp.id,
        providerId: input.providerId,
        requestId,
        purpose: 'campaign.position',
      });
      posStep = {
        actorId: auth.executor.id,
        leadActorId: auth.lead.id,
        actorName: auth.executor.displayName,
        text: turn.text || `定位完成：面向${camp.targetAudience}`,
        requestId,
        traceStep: turn.traceStep,
      };
      await saveTaskStepResult(input.db, {
        enterpriseId: input.enterpriseId,
        taskId: leased.id,
        leaseOwner: input.leaseOwner,
        generation: leased.generation,
        stepKey: 'position',
        stepValue: posStep as unknown as Record<string, unknown>,
      });
    }

    // Step 2: copywriting
    let copyStep = steps.copy;
    if (!copyStep) {
      const auth = await verifyEffectiveDutyAuthority(input.db, input.enterpriseId, {
        projectCode: camp.projectCode,
        dutyKey: 'copy',
      });
      if (!auth.ok) {
        throw new DomainError(auth.code === 'EMERGENCY_STOPPED' ? 'EMERGENCY_STOPPED' : 'CONFLICT', auth.message, {
          operation: 'marketing.copy',
        });
      }

      const copyQuery = `${camp.title} ${camp.channel} ${camp.contentFormat ?? ''} ${camp.brief}`;
      const [skills, knowledgeDocs, memories] = await Promise.all([
        resolveEffectiveSkillsForRole(
          input.db,
          input.enterpriseId,
          'role_a04',
          effectiveSkillOverride,
        ),
        resolveRuntimeKnowledgeForRole(
          input.db,
          input.enterpriseId,
          'role_a04',
          `${camp.title} ${camp.channel} ${camp.contentFormat ?? ''}`,
        ),
        resolveRuntimeMemoriesForRole(input.db, input.enterpriseId, 'role_a04'),
      ]);
      const selectedCopySkills = selectOnDemandRoleSkills(skills, {
        roleKey: 'role_a04',
        query: copyQuery,
        channel: camp.channel,
        contentFormat: camp.contentFormat,
        mediaMode: camp.contentFormat === 'short_video' ? 'video' : 'graphic',
        pinnedSkillKeys: effectiveSkillOverride ?? undefined,
      });
      const skillAssets = await loadRuntimeSkillAssets({
        db: input.db,
        storage: input.storage,
        enterpriseId: input.enterpriseId,
        activeSkills: selectedCopySkills.fullSkills,
      });
      const format = (camp.contentFormat as ContentFormat | null) ?? null;
      const formatInstruction = format
        ? `请按格式「${format}」输出 JSON 对象：{ "titleOptions": ["备选标题1", "备选标题2"], "body": "可直接发布的完整正文", "hashtags": ["标签1", "标签2"], "visualPrompt": "配图建议", "storyboard": [{"scene":"","duration":"","visual":"","voiceover":"","caption":""}], "landingHighlights": [{"title":"","desc":""}], "ctaLabel": "按钮文案" }（非短视频可省略 storyboard，非落地页可省略 landingHighlights）。`
        : '';

      const copyCtx = allocateRoleContextSections({
        coreProfileText: productContext,
        fullSkills: selectedCopySkills.fullSkills,
        indexOnlySkills: selectedCopySkills.indexOnlySkills,
        skillAssetsChars: skillAssets.reduce((sum, a) => sum + a.content.length + a.relativePath.length + 32, 0),
        hardGuardrailsChars: hardGuardrails?.length ?? 0,
        evidenceText: evidenceCodes.length > 0 ? evidenceSummary : undefined,
        knowledgeDocs,
        memories,
        historyEpisodesText: `定位：${posStep.text}\n\n活动简报：${camp.brief}`,
        query: copyQuery,
      });
      const requestId = `mkt:${leased.id}:copy`;
      const turn = await runRoleAgentTurn({
        stepKey: 'copy',
        roleKey: 'role_a04',
        skills: selectedCopySkills.fullSkills,
        skillAssets,
        knowledgeDocs: copyCtx.knowledgeDocs,
        memories: copyCtx.memories,
        evidenceCodes,
        evidenceText: copyCtx.evidenceText,
        hardGuardrailsText: hardGuardrails,
        extraContextText: copyCtx.skillIndexText || undefined,
        maxSystemChars: copyCtx.maxSystemChars,
        taskPrompt: `请依据定位摘要、产品档案与有效证据撰写渠道文案（仅可引用有效证据编号，严禁编造功能）。\n\n产品档案：\n${copyCtx.coreProfileText}\n\n${copyCtx.historyEpisodesText}\n\n${formatInstruction}`,
        maxTokens: 6144,
        gatewayInfer: (req) => input.gateway.infer(req),
        enterpriseId: input.enterpriseId,
        userId: effectiveUserId,
        routingPurpose: input.providerId ? undefined : 'chat',
        requestKind: 'chat',
        projectCode: camp.projectCode,
        campaignId: camp.id,
        providerId: input.providerId,
        requestId,
        purpose: 'campaign.copy',
      });
      const rawCopy = turn.text;
      // Keep default fallback headline within Xiaohongshu's 20-char hard limit (REQ-036).
      const isXhs =
        camp.contentFormat === 'xiaohongshu' ||
        camp.channel.toLowerCase().includes('xiaohongshu');
      let headline = isXhs
        ? [...camp.title.trim()].slice(0, 20).join('')
        : `${camp.title} · ${camp.channel} 推广稿`;
      let body = `${rawCopy}\n\n${camp.brief}\n${camp.citedEvidenceCodes.length > 0 ? `（证据引用：${camp.citedEvidenceCodes.join('、')}）` : ''}`.trim();
      let deliverablesJson: Record<string, unknown> | undefined;

      if (format) {
        const structured = parseDeliverablesFromModelText({
          rawText: rawCopy,
          format,
          title: camp.title,
          targetAudience: camp.targetAudience,
          brief: camp.brief,
          destinationUrl: camp.destinationUrl,
          evidenceCodes: camp.citedEvidenceCodes,
          profile: productProfile,
        });
        headline = structured.titleOptions[0] ?? headline;
        body = structured.body;
        deliverablesJson = structured as unknown as Record<string, unknown>;
      }

      copyStep = {
        actorId: auth.executor.id,
        leadActorId: auth.lead.id,
        actorName: auth.executor.displayName,
        text: rawCopy,
        headline,
        body,
        deliverablesJson,
        requestId,
        traceStep: turn.traceStep,
      };
      await saveTaskStepResult(input.db, {
        enterpriseId: input.enterpriseId,
        taskId: leased.id,
        leaseOwner: input.leaseOwner,
        generation: leased.generation,
        stepKey: 'copy',
        stepValue: copyStep as unknown as Record<string, unknown>,
      });
    }

    // Step 3: growth notes
    let growthStep = steps.growth;
    if (!growthStep) {
      const auth = await verifyEffectiveDutyAuthority(input.db, input.enterpriseId, {
        projectCode: camp.projectCode,
        dutyKey: 'growth',
      });
      if (!auth.ok) {
        throw new DomainError(auth.code === 'EMERGENCY_STOPPED' ? 'EMERGENCY_STOPPED' : 'CONFLICT', auth.message, {
          operation: 'marketing.growth',
        });
      }

      const growthQuery = `${camp.title} ${camp.channel} 投放 止损 ${camp.contentFormat ?? ''}`;
      const [skills, knowledgeDocs, memories] = await Promise.all([
        resolveEffectiveSkillsForRole(
          input.db,
          input.enterpriseId,
          'role_a05',
          effectiveSkillOverride,
        ),
        resolveRuntimeKnowledgeForRole(
          input.db,
          input.enterpriseId,
          'role_a05',
          `${camp.title} ${camp.channel} 投放 止损`,
        ),
        resolveRuntimeMemoriesForRole(input.db, input.enterpriseId, 'role_a05'),
      ]);
      const selectedGrowthSkills = selectOnDemandRoleSkills(skills, {
        roleKey: 'role_a05',
        query: growthQuery,
        channel: camp.channel,
        contentFormat: camp.contentFormat,
        pinnedSkillKeys: effectiveSkillOverride ?? undefined,
      });
      const skillAssets = await loadRuntimeSkillAssets({
        db: input.db,
        storage: input.storage,
        enterpriseId: input.enterpriseId,
        activeSkills: selectedGrowthSkills.fullSkills,
      });
      const growthCtx = allocateRoleContextSections({
        coreProfileText: productContext,
        fullSkills: selectedGrowthSkills.fullSkills,
        indexOnlySkills: selectedGrowthSkills.indexOnlySkills,
        skillAssetsChars: skillAssets.reduce((sum, a) => sum + a.content.length + a.relativePath.length + 32, 0),
        hardGuardrailsChars: hardGuardrails?.length ?? 0,
        evidenceText: evidenceCodes.length > 0 ? evidenceSummary : undefined,
        knowledgeDocs,
        memories,
        historyEpisodesText: `定位：${posStep.text}\n\n活动简报：${camp.brief}`,
        query: growthQuery,
      });
      const requestId = `mkt:${leased.id}:growth`;
      const turn = await runRoleAgentTurn({
        stepKey: 'growth',
        roleKey: 'role_a05',
        skills: selectedGrowthSkills.fullSkills,
        skillAssets,
        knowledgeDocs: growthCtx.knowledgeDocs,
        memories: growthCtx.memories,
        evidenceCodes,
        evidenceText: growthCtx.evidenceText,
        hardGuardrailsText: hardGuardrails,
        extraContextText: growthCtx.skillIndexText || undefined,
        maxSystemChars: growthCtx.maxSystemChars,
        taskPrompt: `请评估渠道「${camp.channel}」（格式：${camp.contentFormat ?? '常规'}，模式：${camp.adapterMode}）的发布时机、互动指标观察点与预算止损建议。\n活动：${camp.title}\n\n待审成稿标题：${copyStep.headline ?? camp.title}\n待审成稿正文：\n${(copyStep.body ?? copyStep.text).slice(0, 4000)}\n\n产品摘要：\n${summarizeStructuredText(growthCtx.coreProfileText, 1200).digest}`,
        maxTokens: 4096,
        gatewayInfer: (req) => input.gateway.infer(req),
        enterpriseId: input.enterpriseId,
        userId: effectiveUserId,
        routingPurpose: input.providerId ? undefined : 'chat',
        requestKind: 'chat',
        projectCode: camp.projectCode,
        campaignId: camp.id,
        providerId: input.providerId,
        requestId,
        purpose: 'campaign.growth',
      });
      growthStep = {
        actorId: auth.executor.id,
        leadActorId: auth.lead.id,
        actorName: auth.executor.displayName,
        text: turn.text || `建议通过 ${camp.channel} 追踪 UTM 转化并设置预算止损线。`,
        requestId,
        traceStep: turn.traceStep,
      };
      await saveTaskStepResult(input.db, {
        enterpriseId: input.enterpriseId,
        taskId: leased.id,
        leaseOwner: input.leaseOwner,
        generation: leased.generation,
        stepKey: 'growth',
        stepValue: growthStep as unknown as Record<string, unknown>,
      });
    }

    const traceSteps = [posStep.traceStep, copyStep.traceStep, growthStep.traceStep].filter(
      (s): s is ExecutionTraceStep => Boolean(s),
    );
    const allAuthorActorIds = [
      ...new Set(
        [
          posStep.actorId,
          posStep.leadActorId,
          copyStep.actorId,
          copyStep.leadActorId,
          growthStep.actorId,
          growthStep.leadActorId,
        ].filter((id): id is string => Boolean(id)),
      ),
    ];
    const { campaign: updatedCampaign, task: completedTask } = await commitFencedCampaignPipelineOutputs(
      input.db,
      {
        enterpriseId: input.enterpriseId,
        taskId: leased.id,
        leaseOwner: input.leaseOwner,
        generation: leased.generation,
        campaignId: camp.id,
        positioningJson: { summary: posStep.text, actorName: posStep.actorName, requestId: posStep.requestId },
        deliverablesJson: copyStep.deliverablesJson,
        executionTraceJson: {
          steps: traceSteps,
          updatedAt: new Date().toISOString(),
        },
        selectedSkillKeys: input.selectedSkillKeys !== undefined ? input.selectedSkillKeys : undefined,
        copyHeadline: copyStep.headline ?? `${camp.title} 推广稿`,
        copyBody: copyStep.body ?? copyStep.text,
        growthNotes: growthStep.text,
        authorActorIds: allAuthorActorIds,
      },
    );

    // Best-effort archive into each AI role's independent workspace (always default private on insert).
    await Promise.allSettled([
      saveAiDeliverableToWorkspace(input.db, {
        enterpriseId: input.enterpriseId,
        sourceCampaignId: camp.id,
        ownerRoleKey: 'role_a07',
        itemType: 'positioning_brief',
        title: `${camp.title} · 定位简报`,
        summary: `受众：${camp.targetAudience} · 渠道：${camp.channel}`.slice(0, 500),
        content: posStep.text,
        tags: ['AI自动归档', '定位策划', camp.channel],
        createdByUserId: effectiveUserId,
      }),
      saveAiDeliverableToWorkspace(input.db, {
        enterpriseId: input.enterpriseId,
        sourceCampaignId: camp.id,
        ownerRoleKey: 'role_a04',
        itemType: 'copy_draft',
        title: copyStep.headline ?? `${camp.title} · 稿件草稿`,
        summary: `渠道：${camp.channel}${camp.contentFormat ? ` · 格式：${camp.contentFormat}` : ''}`.slice(0, 500),
        content: copyStep.body ?? copyStep.text,
        tags: ['AI自动归档', '稿件草稿', camp.channel],
        createdByUserId: effectiveUserId,
      }),
      saveAiDeliverableToWorkspace(input.db, {
        enterpriseId: input.enterpriseId,
        sourceCampaignId: camp.id,
        ownerRoleKey: 'role_a05',
        itemType: 'growth_plan',
        title: `${camp.title} · 投放与增长建议`,
        summary: `渠道：${camp.channel} · 模式：${camp.adapterMode}`.slice(0, 500),
        content: growthStep.text,
        tags: ['AI自动归档', '增长建议', camp.channel],
        createdByUserId: effectiveUserId,
      }),
    ]);

    return { campaign: updatedCampaign, task: completedTask };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await failTaskLease(input.db, {
      enterpriseId: input.enterpriseId,
      taskId: leased.id,
      leaseOwner: input.leaseOwner,
      generation: leased.generation,
      errorMessage: message,
    }).catch(() => undefined);
    throw error;
  }
}
