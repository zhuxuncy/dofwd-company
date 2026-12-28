import { Context } from '@deepseek-ai/cordis';
import { createUserMessage, LlmRuntime } from '@deepseek-ai/dsh-llm';
import { createScope } from '@deepseek-ai/dsh-scope';
import { renderPrompt, SystemPrompt } from '@deepseek-ai/dsh-system-prompt';
import type {
  AiRoleKey,
  ExecutionTraceStep,
  RuntimeExperienceMemory,
  RuntimeKnowledgeDoc,
  RuntimeSkillAsset,
  SkillDefinition,
} from '@dofwd-company/contracts';
import { assembleRoleContext } from './context-assembler.js';
import {
  GATEWAY_PROVIDER_ROUTE,
  GatewayLlmAdapter,
  type GatewayImagePart,
  type GatewayInferFn,
  type GatewayInferReceipt,
  type GatewayInferStreamFn,
  type GatewayStreamDelta,
} from './gateway-adapter.js';

export const AGENT_RUNTIME_META = {
  engine: 'deepseek-harness' as const,
  version: '0.3.0-rc.5',
  cordisVersion: '4.2.1',
};

export interface RunRoleAgentTurnInput {
  stepKey: string;
  roleKey: AiRoleKey;
  skills: readonly SkillDefinition[];
  skillAssets?: readonly RuntimeSkillAsset[];
  knowledgeDocs?: readonly RuntimeKnowledgeDoc[];
  memories?: readonly RuntimeExperienceMemory[];
  evidenceCodes: string[];
  evidenceText?: string;
  hardGuardrailsText?: string;
  extraContextText?: string;
  fileContextText?: string;
  taskPrompt: string;
  images?: GatewayImagePart[];
  maxSystemChars?: number;
  maxTokens?: number;
  temperature?: number;
  gatewayInfer: GatewayInferFn;
  gatewayInferStream?: GatewayInferStreamFn;
  onStreamDelta?: (delta: GatewayStreamDelta) => void;
  enterpriseId: string;
  userId?: string;
  providerId?: string;
  routingPurpose?: 'chat' | 'reasoning' | 'vision';
  requestKind?: 'chat' | 'reasoning' | 'vision';
  projectCode?: string;
  campaignId?: string;
  requestId: string;
  purpose: string;
  model?: string;
}

export interface RunRoleAgentTurnResult {
  text: string;
  reasoningText: string | null;
  durationMs: number;
  receipt: GatewayInferReceipt;
  idempotent: boolean;
  systemPrompt: string;
  traceStep: ExecutionTraceStep;
}

/**
 * Runs a single AI role turn inside an isolated, disposable DeepSeek Harness Cordis scope.
 * - Mounts only `LlmRuntime` and `SystemPrompt` (zero shell, filesystem, or external publish tools).
 * - Routes every model call through `GatewayLlmAdapter` -> `apps/model-gateway`.
 * - Disposes the scope and root Cordis context unconditionally on exit.
 */
export async function runRoleAgentTurn(input: RunRoleAgentTurnInput): Promise<RunRoleAgentTurnResult> {
  const assembled = assembleRoleContext({
    roleKey: input.roleKey,
    skills: input.skills,
    skillAssets: input.skillAssets,
    knowledgeDocs: input.knowledgeDocs,
    memories: input.memories,
    hardGuardrailsText: input.hardGuardrailsText,
    evidenceText: input.evidenceText,
    taskPrompt: input.taskPrompt,
    extraContextText: [input.extraContextText, input.fileContextText].filter(Boolean).join('\n\n') || undefined,
    maxSystemChars: input.maxSystemChars,
  });

  const activeSkills = input.skills.filter((s) => s.enabled && s.roleKey === input.roleKey);

  const root = new Context();
  const scopeKey = { runId: input.requestId };
  const turnStartedAt = Date.now();

  try {
    // PostgreSQL owns durable state; provide a stateless in-memory projection shim
    // so `@deepseek-ai/dsh-system-prompt` activates cleanly without mounting disk session stores.
    root.provide('sessionProjections', {
      register: async () => ({
        read: () => undefined,
        readCache: () => undefined,
        get: () => undefined,
        dispose: () => undefined,
      }),
    });
    root.plugin(LlmRuntime);
    root.plugin(SystemPrompt, {
      includeHarnessIdentity: false,
      includeRuntimeContext: false,
    });

    let turnResult: RunRoleAgentTurnResult | null = null;
    let turnError: unknown = null;
    let resolveDone: () => void = () => undefined;
    let assemblyTimer: ReturnType<typeof setTimeout> | null = null;
    const done = new Promise<void>((resolve, reject) => {
      // Only guard Cordis plugin assembly; long reasoning streams may legitimately exceed 10s.
      assemblyTimer = setTimeout(() => {
        reject(new Error('DeepSeek Harness 插件装配超时'));
      }, 10_000);
      assemblyTimer.unref?.();
      resolveDone = () => {
        if (assemblyTimer) {
          clearTimeout(assemblyTimer);
          assemblyTimer = null;
        }
        resolve();
      };
    });

    const runnerPlugin = {
      name: 'dofwd-role-turn-runner',
      inject: ['llm', 'systemPrompt'] as const,
      apply(ctx: Context) {
        if (assemblyTimer) {
          clearTimeout(assemblyTimer);
          assemblyTimer = null;
        }
        void (async () => {
          const scoped = createScope(ctx, scopeKey);
          try {
            const adapter = new GatewayLlmAdapter(
              input.gatewayInfer,
              {
                enterpriseId: input.enterpriseId,
                userId: input.userId,
                providerId: input.providerId,
                routingPurpose: input.routingPurpose,
                requestKind: input.requestKind,
                projectCode: input.projectCode,
                campaignId: input.campaignId,
                requestId: input.requestId,
                purpose: input.purpose,
                model: input.model,
              },
              input.gatewayInferStream,
              input.images,
            );

            const unregisterAdapter = scoped.ctx.llm.registerAdapter([GATEWAY_PROVIDER_ROUTE], adapter);
            try {
              for (const section of assembled.sections) {
                // interpolate: false prevents user-supplied `{{` literals from failing prompt assembly.
                scoped.ctx.systemPrompt.section({
                  name: section.name,
                  order: section.order,
                  text: section.text,
                  interpolate: false,
                });
              }

              const promptAssembly = await scoped.ctx.systemPrompt.assemble({ scope: scopeKey });
              const systemPrompt = renderPrompt(promptAssembly);

              const prepared = await scoped.ctx.llm.prepareCall(
                {
                  provider: GATEWAY_PROVIDER_ROUTE,
                  model: input.model || 'auto',
                  maxTokens: input.maxTokens,
                  temperature: input.temperature,
                },
                undefined,
              );

              let collectedText = '';
              let collectedReasoning = '';
              for await (const chunk of prepared.stream({
                provider: GATEWAY_PROVIDER_ROUTE,
                model: prepared.config.model,
                system: systemPrompt,
                messages: [
                  createUserMessage({
                    content: [{ type: 'text', text: input.taskPrompt }],
                    source: { kind: 'user' },
                  }),
                ],
                maxTokens: input.maxTokens,
                temperature: input.temperature,
              })) {
                if (chunk.type === 'text-delta') {
                  collectedText += chunk.text;
                  input.onStreamDelta?.({ kind: 'text', delta: chunk.text });
                } else if (chunk.type === 'reasoning-delta') {
                  collectedReasoning += chunk.text;
                  input.onStreamDelta?.({ kind: 'thinking', delta: chunk.text });
                }
              }

              const { receipt, idempotent, error } = adapter.getReceipt();
              if (error) {
                throw error;
              }
              if (!receipt) {
                throw new Error('DeepSeek Harness 运行时未收到模型网关回执');
              }

              const traceStep: ExecutionTraceStep = {
                stepKey: input.stepKey,
                roleKey: input.roleKey,
                roleName: assembled.roleName,
                skills: activeSkills.map((s) => {
                  const loadedFiles = assembled.loadedFilesBySkill[s.skillKey];
                  return {
                    skillKey: s.skillKey,
                    name: s.name,
                    version: s.version,
                    source: s.source,
                    ...(loadedFiles && loadedFiles.length > 0 ? { loadedFiles } : {}),
                  };
                }),
                evidenceCodes: [...input.evidenceCodes],
                ...(assembled.usedKnowledgeDocs.length > 0
                  ? { knowledgeDocs: assembled.usedKnowledgeDocs }
                  : {}),
                ...(assembled.usedMemories.length > 0
                  ? { memories: assembled.usedMemories }
                  : {}),
                modelRequestId: receipt.requestId,
                model: receipt.model,
                runtimeEngine: AGENT_RUNTIME_META.engine,
                runtimeVersion: AGENT_RUNTIME_META.version,
                guardChecklistCount: assembled.guardChecklistCount,
                promptBudgetChars: assembled.promptBudgetChars,
                truncated: assembled.truncated,
                executedAt: new Date().toISOString(),
              };

              turnResult = {
                text: collectedText || (receipt.responseText ?? ''),
                reasoningText: collectedReasoning.trim() || receipt.reasoningText?.trim() || null,
                durationMs: Math.max(1, Date.now() - turnStartedAt),
                receipt,
                idempotent,
                systemPrompt,
                traceStep,
              };
            } finally {
              unregisterAdapter();
            }
          } catch (err) {
            turnError = err;
          } finally {
            await scoped.dispose();
            resolveDone();
          }
        })();
      },
    };

    root.plugin(runnerPlugin);
    await done;

    if (turnError) throw turnError;
    if (!turnResult) {
      throw new Error('DeepSeek Harness 运行时未能完成角色执行');
    }
    return turnResult;
  } finally {
    await root.fiber.dispose();
  }
}
