/*
 * Company-scoped DSH client store connecting the three-column Agent Chat workspace
 * to the company's isolated Docker DSH container via /api/enterprises/:id/dsh/*.
 */
import { apiRequest, type TaskThreadSummary, type TaskThreadVisibility } from '../api/client.ts';
import {
  createSession,
  openWorkspace,
  readImage,
  readPresentedFile,
  readPresentedFilePreview,
  record,
  rpcCode,
  setSessionModel,
} from './protocol/commands.ts';
import {
  mergeInteractions,
  pendingFromProjection,
  reduceInteractionFrame,
  respondApproval,
  respondUserQuestion,
  type ApprovalInteraction,
  type PendingInteraction,
  type QuestionAnswer,
} from './protocol/interactions.ts';
import { emptyConversation, prependHistory, reduceSessionFrame, SessionGapError } from './protocol/session.ts';
import { readPage, readTranscript } from './protocol/session-history.ts';
import { turnRecord } from './protocol/turn-records.ts';
import { wireId } from './protocol/wire.ts';
import { browserTimeZone } from './time-zone.ts';
import { EnterpriseDshTransport, type DshConnectionState } from './transport.ts';
import type { ArchivedTopicSegment, Conversation, ImageRef, ModelSelection, TurnRecord } from './types.ts';

export interface CompanyDshModelOption {
  id: string;
  name: string;
  scope: string;
  vendor: string;
  defaultModel: string;
  providerRoute: string;
  isDefault: boolean;
  reasoningEfforts: string[];
}

export interface DshSessionBindingRow {
  id: string;
  roomId: string | null;
  roomKind: string;
  roleKey: string;
  ownerUserId: string | null;
  dshSessionId: string;
  status?: 'active' | 'archived';
  sequenceNo?: number;
  topicLabel?: string;
  visibility?: TaskThreadVisibility;
  archivedAt?: string | null;
}

interface RuntimeResponse {
  status: { state: 'running' | 'stopped'; mode: 'docker' | 'stub'; image: string };
  models: CompanyDshModelOption[];
  defaultModel: ModelSelection | null;
  coordinatorPreset?: string;
  rolePresets: Record<string, string>;
}

export interface EnterpriseDshState {
  connection: DshConnectionState;
  issue: string;
  runtimeLoaded: boolean;
  syncing: boolean;
  models: CompanyDshModelOption[];
  defaultModel: ModelSelection | null;
  coordinatorPreset: string;
  rolePresets: Record<string, string>;
  bindings: Record<string, string>; // key: `${roomId}:${roleKey}` -> active dshSessionId
  bindingChains: Record<string, DshSessionBindingRow[]>; // newest-first (active head + archived tail)
  activeRoomId: string | null;
  activeThreadId: string | null;
  activeRoleKey: string | null;
  activeSessionId: string | null;
  conversation: Conversation;
  archivedSegments: ArchivedTopicSegment[];
  unloadedArchived: DshSessionBindingRow[];
  canLoadEarlier: boolean;
  interactions: PendingInteraction[];
  submittingIds: ReadonlySet<string>;
}

function computeCanLoadEarlier(
  conversation: Conversation,
  archivedSegments: readonly ArchivedTopicSegment[],
  unloadedArchived: readonly DshSessionBindingRow[],
): boolean {
  if (conversation.hasMore) return true;
  if (archivedSegments.length > 0 && archivedSegments[0]!.hasMore) return true;
  return unloadedArchived.length > 0;
}

function bindingKey(roomId: string, roleKey: string): string {
  return `${roomId}:${roleKey}`;
}

function mimeTypeForFilename(path: string): string {
  const ext = (path.split('.').pop() ?? '').toLowerCase();
  const map: Record<string, string> = {
    md: 'text/markdown; charset=utf-8',
    markdown: 'text/markdown; charset=utf-8',
    txt: 'text/plain; charset=utf-8',
    csv: 'text/csv; charset=utf-8',
    json: 'application/json; charset=utf-8',
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    ogg: 'audio/ogg',
    aac: 'audio/aac',
  };
  return map[ext] ?? 'application/octet-stream';
}

function initialState(): EnterpriseDshState {
  return {
    connection: 'sleeping',
    issue: '',
    runtimeLoaded: false,
    syncing: false,
    models: [],
    defaultModel: null,
    coordinatorPreset: 'company-coordinator',
    rolePresets: {},
    bindings: {},
    bindingChains: {},
    activeRoomId: null,
    activeThreadId: null,
    activeRoleKey: null,
    activeSessionId: null,
    conversation: emptyConversation(),
    archivedSegments: [],
    unloadedArchived: [],
    canLoadEarlier: false,
    interactions: [],
    submittingIds: new Set(),
  };
}

export class EnterpriseDshStore {
  readonly enterpriseId: string;
  readonly #transport: EnterpriseDshTransport;
  readonly #life = new AbortController();
  #state = initialState();
  #listeners = new Set<() => void>();
  #workspace?: Promise<string>;
  #activeStreams: Array<() => void> = [];
  #projections: Record<string, unknown> = {};
  #projectionSeq = new Map<string, number>();
  #creatingSessions = new Map<string, Promise<string>>();
  #pinnedSessionModels = new Set<string>();
  #runtimeStale = false;
  #wakeGeneration = 0;
  #imageAttachmentUrlCache = new Map<string, Promise<string>>();
  #imageAttachmentObjectUrls = new Set<string>();

  constructor(enterpriseId: string) {
    this.enterpriseId = enterpriseId;
    this.#transport = new EnterpriseDshTransport(enterpriseId, {
      status: (connection, message) => {
        if (connection !== 'online') {
          this.#wakeGeneration += 1;
          this.#workspace = undefined;
          this.#patch({
            connection,
            issue: message ?? '',
            interactions: [],
            submittingIds: new Set(),
          });
        } else {
          this.#patch({ connection, issue: '' });
        }
      },
      event: (frame) => this.#onEvent(frame),
      ready: () => this.#onReady(),
    });
  }

  snapshot = (): EnterpriseDshState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #patch(change: Partial<EnterpriseDshState>): void {
    if (this.#life.signal.aborted) return;
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  clearIssue(): void {
    this.#patch({ issue: '' });
  }

  /**
   * Marks cached model runtime stale after company model settings change.
   * Clears manual per-thread pins so the updated company default propagates to existing threads and subagents.
   */
  invalidateRuntime(): void {
    this.#runtimeStale = true;
    this.#pinnedSessionModels.clear();
    void this.refreshRuntime().catch(() => undefined);
  }

  async refreshRuntime(): Promise<void> {
    if (this.#life.signal.aborted) return;
    const base = `/api/enterprises/${encodeURIComponent(this.enterpriseId)}/dsh`;
    const [runtime, sessionList] = await Promise.all([
      apiRequest<RuntimeResponse>(`${base}/runtime`, { signal: this.#life.signal }),
      apiRequest<{ sessions: DshSessionBindingRow[] }>(`${base}/sessions`, {
        signal: this.#life.signal,
      }),
    ]);
    if (this.#life.signal.aborted) return;
    const bindings: Record<string, string> = {};
    const bindingChains: Record<string, DshSessionBindingRow[]> = {};
    for (const row of sessionList.sessions) {
      if (!row.roomId) continue;
      const k = bindingKey(row.roomId, row.roleKey);
      if (!bindingChains[k]) bindingChains[k] = [];
      bindingChains[k]!.push(row);
    }
    for (const [k, chain] of Object.entries(bindingChains)) {
      chain.sort((a, b) => (b.sequenceNo ?? 1) - (a.sequenceNo ?? 1));
      const active = chain.find((r) => r.status !== 'archived') ?? chain[0];
      if (active) bindings[k] = active.dshSessionId;
    }

    const activeKey =
      this.#state.activeRoomId && this.#state.activeRoleKey
        ? bindingKey(this.#state.activeRoomId, this.#state.activeRoleKey)
        : null;
    const activeChain = activeKey ? (bindingChains[activeKey] ?? []) : [];
    const nextActiveSid = activeKey
      ? (bindings[activeKey] ?? this.#state.activeSessionId)
      : this.#state.activeSessionId;
    const loadedArchivedIds = new Set(this.#state.archivedSegments.map((s) => s.sessionId));
    const unloadedArchived = activeChain.filter(
      (r) => r.dshSessionId !== nextActiveSid && !loadedArchivedIds.has(r.dshSessionId),
    );

    this.#runtimeStale = false;
    this.#patch({
      runtimeLoaded: true,
      models: runtime.models,
      defaultModel: runtime.defaultModel,
      coordinatorPreset: runtime.coordinatorPreset ?? runtime.rolePresets.coordinator ?? 'company-coordinator',
      rolePresets: runtime.rolePresets,
      bindings,
      bindingChains,
      activeSessionId: nextActiveSid,
      unloadedArchived,
      canLoadEarlier: computeCanLoadEarlier(
        this.#state.conversation,
        this.#state.archivedSegments,
        unloadedArchived,
      ),
    });
    const activeSid = this.#state.activeSessionId;
    if (
      this.#state.connection === 'online' &&
      activeSid &&
      !this.#state.conversation.running &&
      !this.#pinnedSessionModels.has(activeSid) &&
      runtime.defaultModel &&
      this.#state.conversation.model?.model !== runtime.defaultModel.model
    ) {
      void setSessionModel(
        this.#transport,
        { sessionId: activeSid, ...runtime.defaultModel },
        this.#life.signal,
      )
        .then((selected) => {
          if (this.#state.activeSessionId === activeSid) {
            this.#patch({ conversation: { ...this.#state.conversation, model: selected } });
          }
        })
        .catch(() => undefined);
    }
    if (this.#state.connection === 'sleeping' && runtime.status.state === 'running') {
      void this.#transport.probeStatus();
    }
  }

  probeStatus(): Promise<void> {
    return this.#transport.probeStatus();
  }

  async wake(): Promise<void> {
    await this.#transport.wake();
    if (!this.#state.runtimeLoaded) {
      await this.refreshRuntime().catch(() => undefined);
    }
  }

  async sleep(): Promise<void> {
    this.#clearActiveStreams();
    await this.#transport.sleep();
  }

  async sync(): Promise<void> {
    this.#patch({ syncing: true, issue: '' });
    try {
      await this.#transport.wake();
      await apiRequest(`/api/enterprises/${encodeURIComponent(this.enterpriseId)}/dsh/sync`, {
        method: 'POST',
        body: '{}',
        signal: this.#life.signal,
      });
      await this.refreshRuntime();
    } catch (err) {
      this.#patch({
        issue: err instanceof Error ? err.message : '同步公司 DSH 配置失败，请重试。',
      });
      throw err;
    } finally {
      this.#patch({ syncing: false });
    }
  }

  openThread(thread: { id: string; dshSessionId: string; roleKey?: string } | null): void {
    if (!thread) {
      if (this.#state.activeThreadId !== null || this.#state.activeSessionId !== null) {
        this.#clearActiveStreams();
        this.#patch({
          activeRoomId: null,
          activeThreadId: null,
          activeRoleKey: null,
          activeSessionId: null,
          conversation: emptyConversation(),
          archivedSegments: [],
          unloadedArchived: [],
          canLoadEarlier: false,
          interactions: [],
        });
      }
      return;
    }
    if (
      this.#state.activeThreadId === thread.id &&
      this.#state.activeSessionId === thread.dshSessionId
    ) {
      return;
    }
    this.#clearActiveStreams();
    this.#patch({
      activeRoomId: null,
      activeThreadId: thread.id,
      activeRoleKey: thread.roleKey ?? 'coordinator',
      activeSessionId: thread.dshSessionId,
      conversation: emptyConversation(),
      archivedSegments: [],
      unloadedArchived: [],
      canLoadEarlier: false,
      interactions: [],
      issue: '',
    });
    if (this.#state.connection === 'online') {
      this.#follow(thread.dshSessionId);
    } else if (this.#state.connection === 'sleeping') {
      void this.wake().catch(() => undefined);
    }
  }

  async createAndOpenThread(opts?: {
    title?: string;
    visibility?: TaskThreadVisibility;
    linkedCampaignId?: string | null;
    linkedVideoProjectId?: string | null;
  }): Promise<TaskThreadSummary> {
    await this.wake();
    if (!this.#state.runtimeLoaded) {
      await this.refreshRuntime();
    }
    const agentPreset =
      this.#state.coordinatorPreset ||
      this.#state.rolePresets.coordinator ||
      this.#state.rolePresets.role_a07 ||
      'company-coordinator';
    const workspaceId = await this.#ensureWorkspace();
    const draftSessionId = wireId();
    const sessionId = await createSession(
      this.#transport,
      { workspaceId, agentPreset, sessionId: draftSessionId },
      this.#life.signal,
    );
    const created = await apiRequest<{ thread: TaskThreadSummary }>(
      `/api/enterprises/${encodeURIComponent(this.enterpriseId)}/threads`,
      {
        method: 'POST',
        body: JSON.stringify({
          dshSessionId: sessionId,
          title: opts?.title?.trim() || '新对话',
          visibility: opts?.visibility ?? 'private',
          linkedCampaignId: opts?.linkedCampaignId ?? null,
          linkedVideoProjectId: opts?.linkedVideoProjectId ?? null,
        }),
        signal: this.#life.signal,
      },
    );
    if (this.#state.defaultModel) {
      await setSessionModel(
        this.#transport,
        { sessionId: created.thread.dshSessionId, ...this.#state.defaultModel },
        this.#life.signal,
      ).catch(() => undefined);
    }
    this.openThread(created.thread);
    return created.thread;
  }

  #friendlyModelError(err: unknown): Error {
    if (rpcCode(err) === 'session/model-unavailable') {
      return new Error('当前默认对话模型尚未在运行容器生效或已停用，请前往「公司模型 → 默认模型」确认后重试。');
    }
    return err instanceof Error ? err : new Error(String(err));
  }

  async #ensureSessionModelCurrent(sessionId: string): Promise<void> {
    const isModelKnown = (modelId: string | undefined) =>
      Boolean(modelId && this.#state.models.some((m) => m.id === modelId));

    const currentBefore = this.#state.conversation.model?.model;
    if (
      !this.#state.runtimeLoaded ||
      this.#runtimeStale ||
      (currentBefore && !isModelKnown(currentBefore))
    ) {
      await this.refreshRuntime();
    }
    if (this.#state.models.length === 0) {
      throw new Error('公司模型池尚未启用可用对话模型，请先前往「公司模型」配置后再对话。');
    }

    const currentId = this.#state.conversation.model?.model;
    if (this.#pinnedSessionModels.has(sessionId) && currentId && isModelKnown(currentId)) {
      return;
    }

    const target = this.#state.defaultModel;
    if (!target) {
      throw new Error('当前默认对话模型或其供应商已停用，请前往「公司模型 → 默认模型」重新选择后再发送。');
    }
    if (currentId && currentId === target.model && isModelKnown(currentId)) {
      return;
    }

    let selected: ModelSelection;
    try {
      selected = await setSessionModel(
        this.#transport,
        { sessionId, ...target },
        this.#life.signal,
      );
    } catch {
      // Container may not have hot-reloaded the newly added/updated model yet; sync once and retry.
      await this.sync();
      const refreshedTarget = this.#state.defaultModel;
      if (!refreshedTarget) {
        throw new Error('当前默认对话模型或其供应商已停用，请前往「公司模型 → 默认模型」重新选择后再发送。');
      }
      try {
        selected = await setSessionModel(
          this.#transport,
          { sessionId, ...refreshedTarget },
          this.#life.signal,
        );
      } catch (retryErr) {
        if (rpcCode(retryErr) !== 'session/model-unavailable') {
          throw this.#friendlyModelError(retryErr);
        }
        await new Promise((r) => setTimeout(r, 300));
        try {
          selected = await setSessionModel(
            this.#transport,
            { sessionId, ...refreshedTarget },
            this.#life.signal,
          );
        } catch (finalErr) {
          throw this.#friendlyModelError(finalErr);
        }
      }
    }
    if (this.#state.activeSessionId === sessionId) {
      this.#patch({ conversation: { ...this.#state.conversation, model: selected } });
    }
  }

  async #submitPromptWithModelRecovery(
    sessionId: string,
    requestId: string,
    content: Array<{ type: 'text'; text: string } | { type: 'file'; receiptId: string }>,
  ): Promise<{ accepted: true }> {
    const zone = browserTimeZone();
    const submit = (clientTimeZone?: string) =>
      this.#transport.rpc<{ accepted: true }>('session/prompt', {
        request: {
          sessionId,
          requestId,
          mode: 'queue',
          content,
          ...(clientTimeZone ? { clientTimeZone } : {}),
        },
      });
    try {
      return await submit(zone);
    } catch (reason) {
      const code = rpcCode(reason);
      if (zone && code === 'session/invalid-time-zone') {
        return await submit();
      }
      if (code === 'session/model-unavailable') {
        await this.sync();
        const refreshedTarget = this.#state.defaultModel;
        if (!refreshedTarget) {
          throw new Error('当前默认对话模型或其供应商已停用，请前往「公司模型 → 默认模型」重新选择后再发送。');
        }
        try {
          const selected = await setSessionModel(
            this.#transport,
            { sessionId, ...refreshedTarget },
            this.#life.signal,
          );
          if (this.#state.activeSessionId === sessionId) {
            this.#patch({ conversation: { ...this.#state.conversation, model: selected } });
          }
          return await submit(zone);
        } catch (retryErr) {
          if (zone && rpcCode(retryErr) === 'session/invalid-time-zone') {
            return await submit();
          }
          throw this.#friendlyModelError(retryErr);
        }
      }
      throw reason;
    }
  }

  async sendThreadMessage(
    dshSessionId: string,
    text: string,
    files: File[] = [],
  ): Promise<void> {
    if (!text.trim() && files.length === 0) return;
    if (!this.#state.runtimeLoaded) {
      await this.refreshRuntime();
    }
    if (this.#state.models.length === 0) {
      throw new Error('公司模型池尚未启用可用对话模型，请先前往「公司模型」配置后再对话。');
    }
    await this.wake();
    await this.#ensureSessionModelCurrent(dshSessionId);
    const receiptIds: string[] = [];
    for (const file of files) {
      const uploaded = await this.#transport.upload(dshSessionId, file, this.#life.signal, () => undefined);
      receiptIds.push(uploaded.receiptId);
    }
    const content = [
      ...(text.trim() ? [{ type: 'text' as const, text }] : []),
      ...receiptIds.map((receiptId) => ({ type: 'file' as const, receiptId })),
    ];
    const requestId = wireId();
    const result = await this.#submitPromptWithModelRecovery(dshSessionId, requestId, content);
    if (result?.accepted !== true) {
      throw new Error('消息发送未获容器确认，请重试。');
    }
    this.#patch({ issue: '' });
  }

  openRoleRoom(roomId: string | null, roleKey: string | null): void {
    if (!roomId || !roleKey) {
      if (this.#state.activeRoomId !== null || this.#state.activeSessionId !== null) {
        this.#clearActiveStreams();
        this.#patch({
          activeRoomId: null,
          activeRoleKey: null,
          activeSessionId: null,
          conversation: emptyConversation(),
          archivedSegments: [],
          unloadedArchived: [],
          canLoadEarlier: false,
          interactions: [],
        });
      }
      return;
    }
    const key = bindingKey(roomId, roleKey);
    const knownSid = this.#state.bindings[key] ?? null;
    if (
      this.#state.activeRoomId === roomId &&
      this.#state.activeRoleKey === roleKey &&
      this.#state.activeSessionId === knownSid
    ) {
      return;
    }
    const chain = this.#state.bindingChains[key] ?? [];
    const unloadedArchived = chain.filter((r) => r.dshSessionId !== knownSid);
    this.#clearActiveStreams();
    this.#patch({
      activeRoomId: roomId,
      activeRoleKey: roleKey,
      activeSessionId: knownSid,
      conversation: emptyConversation(),
      archivedSegments: [],
      unloadedArchived,
      canLoadEarlier: unloadedArchived.length > 0,
      interactions: [],
      issue: '',
    });
    if (knownSid && this.#state.connection === 'online') {
      this.#follow(knownSid);
    } else if (this.#state.connection === 'sleeping') {
      // Automatically start and attach the company's resident DSH container on entering an AI DM.
      void this.wake().catch(() => undefined);
    }
  }

  async ensureRoleSession(roomId: string, roleKey: string): Promise<string> {
    const key = bindingKey(roomId, roleKey);
    const existing = this.#state.bindings[key];
    if (existing) return existing;
    const inflight = this.#creatingSessions.get(key);
    if (inflight) return inflight;

    const task = (async () => {
      await this.wake();
      if (!this.#state.runtimeLoaded) {
        await this.refreshRuntime();
      }
      const recheck = this.#state.bindings[key];
      if (recheck) return recheck;
      const agentPreset = this.#state.rolePresets[roleKey];
      if (!agentPreset) {
        throw new Error(`未找到 AI 员工 ${roleKey} 对应的 DSH 预设，请先同步公司配置。`);
      }
      const workspaceId = await this.#ensureWorkspace();
      const draftSessionId = wireId();
      const sessionId = await createSession(
        this.#transport,
        { workspaceId, agentPreset, sessionId: draftSessionId },
        this.#life.signal,
      );
      const bindRes = await apiRequest<{ binding: DshSessionBindingRow }>(
        `/api/enterprises/${encodeURIComponent(this.enterpriseId)}/dsh/sessions/bind`,
        {
          method: 'POST',
          body: JSON.stringify({ roomId, roleKey, dshSessionId: sessionId }),
          signal: this.#life.signal,
        },
      );
      const finalSid = bindRes.binding.dshSessionId;
      this.#patch({
        bindings: { ...this.#state.bindings, [key]: finalSid },
        ...(this.#state.activeRoomId === roomId && this.#state.activeRoleKey === roleKey
          ? { activeSessionId: finalSid }
          : {}),
      });

      if (this.#state.defaultModel) {
        await setSessionModel(
          this.#transport,
          { sessionId: finalSid, ...this.#state.defaultModel },
          this.#life.signal,
        ).catch(() => undefined);
      }

      if (
        this.#state.activeRoomId === roomId &&
        this.#state.activeRoleKey === roleKey &&
        this.#state.connection === 'online'
      ) {
        this.#clearActiveStreams();
        this.#follow(finalSid);
      }
      return finalSid;
    })().finally(() => {
      this.#creatingSessions.delete(key);
    });

    this.#creatingSessions.set(key, task);
    return task;
  }

  async sendMessage(
    roomId: string,
    roleKey: string,
    text: string,
    files: File[] = [],
  ): Promise<void> {
    if (!text.trim() && files.length === 0) return;
    if (!this.#state.runtimeLoaded) {
      await this.refreshRuntime();
    }
    if (this.#state.models.length === 0) {
      throw new Error('公司模型池尚未启用可用对话模型，请先前往「公司模型」配置后再对话。');
    }
    const sessionId = await this.ensureRoleSession(roomId, roleKey);
    await this.#ensureSessionModelCurrent(sessionId);
    const receiptIds: string[] = [];
    for (const file of files) {
      const uploaded = await this.#transport.upload(sessionId, file, this.#life.signal, () => undefined);
      receiptIds.push(uploaded.receiptId);
    }
    const content = [
      ...(text.trim() ? [{ type: 'text' as const, text }] : []),
      ...receiptIds.map((receiptId) => ({ type: 'file' as const, receiptId })),
    ];
    const requestId = wireId();
    const result = await this.#submitPromptWithModelRecovery(sessionId, requestId, content);
    if (result?.accepted !== true) {
      throw new Error('消息发送未获容器确认，请重试。');
    }
    this.#patch({ issue: '' });
  }

  async cancel(): Promise<void> {
    const sid = this.#state.activeSessionId;
    if (!sid) return;
    await this.#transport.rpc('session/cancel', { request: { sessionId: sid } });
  }

  async selectModel(modelId: string, reasoningEffort?: string): Promise<void> {
    const option = this.#state.models.find((m) => m.id === modelId);
    if (!option) throw new Error('所选模型已停用或不可用。');
    const selection: ModelSelection = {
      provider: option.providerRoute,
      model: option.id,
      ...(reasoningEffort && option.reasoningEfforts.includes(reasoningEffort)
        ? { reasoningEffort }
        : option.reasoningEfforts.includes('medium')
          ? { reasoningEffort: 'medium' }
          : {}),
    };
    this.#patch({ defaultModel: selection });
    const sid = this.#state.activeSessionId;
    if (!sid || this.#state.connection !== 'online') return;
    let selected: ModelSelection;
    try {
      selected = await setSessionModel(
        this.#transport,
        { sessionId: sid, ...selection },
        this.#life.signal,
      );
    } catch (err) {
      if (rpcCode(err) !== 'session/model-unavailable') {
        throw this.#friendlyModelError(err);
      }
      await this.sync();
      try {
        selected = await setSessionModel(
          this.#transport,
          { sessionId: sid, ...selection },
          this.#life.signal,
        );
      } catch (retryErr) {
        throw this.#friendlyModelError(retryErr);
      }
    }
    this.#pinnedSessionModels.add(sid);
    if (this.#state.activeSessionId === sid) {
      this.#patch({ conversation: { ...this.#state.conversation, model: selected } });
    }
  }

  /**
   * Starts a fresh DSH topic session on the same DM room while archiving the old session into
   * the room's continuous IM timeline (Option 2A — history is never deleted).
   */
  async startNewTopic(
    roomId: string,
    roleKey: string,
    topicLabel = '',
    options?: { collapseHistory?: boolean },
  ): Promise<string> {
    await this.wake();
    if (!this.#state.runtimeLoaded) {
      await this.refreshRuntime();
    }
    const agentPreset = this.#state.rolePresets[roleKey];
    if (!agentPreset) {
      throw new Error(`未找到 AI 员工 ${roleKey} 对应的 DSH 预设，请先同步公司配置。`);
    }

    const key = bindingKey(roomId, roleKey);
    const prevSid = this.#state.activeRoomId === roomId && this.#state.activeRoleKey === roleKey
      ? this.#state.activeSessionId
      : this.#state.bindings[key] ?? null;
    const prevConversation =
      this.#state.activeRoomId === roomId && this.#state.activeRoleKey === roleKey
        ? this.#state.conversation
        : null;
    const prevChain = this.#state.bindingChains[key] ?? [];
    const prevSeqNo = prevChain.find((r) => r.dshSessionId === prevSid)?.sequenceNo ?? prevChain.length;

    const workspaceId = await this.#ensureWorkspace();
    const draftSessionId = wireId();
    const sessionId = await createSession(
      this.#transport,
      { workspaceId, agentPreset, sessionId: draftSessionId },
      this.#life.signal,
    );

    const res = await apiRequest<{ binding: DshSessionBindingRow; archivedSessionIds: string[] }>(
      `/api/enterprises/${encodeURIComponent(this.enterpriseId)}/dsh/sessions/new-topic`,
      {
        method: 'POST',
        body: JSON.stringify({ roomId, roleKey, dshSessionId: sessionId, topicLabel }),
        signal: this.#life.signal,
      },
    );
    const finalSid = res.binding.dshSessionId;

    const nextArchivedSegments = options?.collapseHistory ? [] : [...this.#state.archivedSegments];
    if (!options?.collapseHistory && prevSid && prevConversation && prevConversation.messages.length > 0) {
      nextArchivedSegments.push({
        sessionId: prevSid,
        sequenceNo: prevSeqNo || 1,
        topicLabel: topicLabel || '',
        archivedAt: new Date().toISOString(),
        messages: prevConversation.messages,
        turnRecords: prevConversation.turnRecords,
        firstSeq: prevConversation.firstSeq,
        cursor: prevConversation.cursor,
        hasMore: prevConversation.hasMore,
      });
    }

    const updatedChain: DshSessionBindingRow[] = [
      res.binding,
      ...prevChain.map((r) =>
        res.archivedSessionIds.includes(r.dshSessionId)
          ? { ...r, status: 'archived' as const, archivedAt: new Date().toISOString() }
          : r,
      ),
    ];

    const isCurrentRoom = this.#state.activeRoomId === roomId && this.#state.activeRoleKey === roleKey;
    const nextConversation = isCurrentRoom ? emptyConversation() : this.#state.conversation;
    const loadedIds = new Set(nextArchivedSegments.map((s) => s.sessionId));
    const nextUnloaded = isCurrentRoom
      ? updatedChain.filter((r) => r.dshSessionId !== finalSid && !loadedIds.has(r.dshSessionId))
      : this.#state.unloadedArchived;

    if (isCurrentRoom) {
      this.#clearActiveStreams();
    }
    this.#patch({
      bindings: { ...this.#state.bindings, [key]: finalSid },
      bindingChains: { ...this.#state.bindingChains, [key]: updatedChain },
      ...(isCurrentRoom
        ? {
            activeSessionId: finalSid,
            conversation: nextConversation,
            archivedSegments: nextArchivedSegments,
            unloadedArchived: nextUnloaded,
            canLoadEarlier: computeCanLoadEarlier(nextConversation, nextArchivedSegments, nextUnloaded),
            interactions: [],
          }
        : {}),
    });

    if (this.#state.defaultModel) {
      await setSessionModel(
        this.#transport,
        { sessionId: finalSid, ...this.#state.defaultModel },
        this.#life.signal,
      ).catch(() => undefined);
    }
    if (isCurrentRoom && this.#state.connection === 'online') {
      this.#follow(finalSid);
    }
    return finalSid;
  }

  /**
   * Visually clears a 1-on-1 AI DM without deleting history: if the active session has content,
   * archives it and switches to a fresh session while collapsing all old topics behind the top
   * load-earlier control. If active is already empty, only collapses expanded archived segments.
   */
  async clearScreen(
    roomId: string,
    roleKey: string,
    topicLabel = '',
  ): Promise<{ rotated: boolean; collapsedTopics: number }> {
    const isCurrentRoom = this.#state.activeRoomId === roomId && this.#state.activeRoleKey === roleKey;
    const conv = isCurrentRoom ? this.#state.conversation : null;
    const hasActiveContent = Boolean(conv && (conv.messages.length > 0 || conv.live || conv.running));
    if (hasActiveContent) {
      await this.startNewTopic(roomId, roleKey, topicLabel, { collapseHistory: true });
      return { rotated: true, collapsedTopics: this.#state.unloadedArchived.length };
    }
    if (isCurrentRoom && this.#state.archivedSegments.length > 0) {
      const chain = this.#state.bindingChains[bindingKey(roomId, roleKey)] ?? [];
      const unloadedArchived = chain.filter((r) => r.dshSessionId !== this.#state.activeSessionId);
      this.#patch({
        archivedSegments: [],
        unloadedArchived,
        canLoadEarlier: computeCanLoadEarlier(this.#state.conversation, [], unloadedArchived),
      });
      return { rotated: false, collapsedTopics: unloadedArchived.length };
    }
    return { rotated: false, collapsedTopics: isCurrentRoom ? this.#state.unloadedArchived.length : 0 };
  }

  /**
   * Invokes official DSH `/compact` command on the active session without deleting history.
   */
  async compactActiveSession(): Promise<{ ok: boolean; text: string }> {
    const sid = this.#state.activeSessionId;
    if (!sid) {
      return { ok: false, text: '当前还没有可压缩的对话记录。' };
    }
    await this.wake();
    const result = record(
      await this.#transport.rpc('commands/execute', {
        agentId: sid,
        line: '/compact',
      }),
    );
    const outcome = record(result?.result) ?? result;
    const kind = typeof outcome?.kind === 'string' ? outcome.kind : 'success';
    const rawText = typeof outcome?.text === 'string' ? outcome.text.trim() : '';
    if (kind === 'error') {
      return { ok: false, text: rawText || '上下文压缩失败，请稍后重试。' };
    }
    if (/no compactable history/i.test(rawText)) {
      return { ok: true, text: '当前话题暂无可压缩的历史内容。' };
    }
    return {
      ok: true,
      text: rawText ? `已完成上下文压缩：${rawText}` : '已完成上下文压缩，历史记录仍保留。',
    };
  }

  async loadEarlier(): Promise<void> {
    const { activeSessionId, conversation, archivedSegments, unloadedArchived } = this.#state;
    const generation = this.#wakeGeneration;

    // 1. Drain older pages of the active session first.
    if (activeSessionId && conversation.hasMore && conversation.firstSeq !== null) {
      const page = await this.#transport.rpc('session/events', {
        request: {
          address: { kind: 'session', sessionId: activeSessionId },
          beforeSeq: conversation.firstSeq,
          throughSeq: conversation.cursor,
        },
      });
      if (activeSessionId === this.#state.activeSessionId && generation === this.#wakeGeneration) {
        const nextConversation = prependHistory(this.#state.conversation, page);
        this.#patch({
          conversation: nextConversation,
          canLoadEarlier: computeCanLoadEarlier(
            nextConversation,
            this.#state.archivedSegments,
            this.#state.unloadedArchived,
          ),
        });
      }
      return;
    }

    // 2. Drain older pages of the oldest loaded archived topic segment.
    const oldestSeg = archivedSegments[0];
    if (oldestSeg && oldestSeg.hasMore && oldestSeg.firstSeq !== null) {
      const raw = await this.#transport.rpc('session/events', {
        request: {
          address: { kind: 'session', sessionId: oldestSeg.sessionId },
          beforeSeq: oldestSeg.firstSeq,
          throughSeq: oldestSeg.cursor,
        },
      });
      if (activeSessionId !== this.#state.activeSessionId || generation !== this.#wakeGeneration) return;
      const page = readPage(raw);
      const olderMessages = readTranscript(page.events);
      const olderTurnRecords = page.events
        .map((e) => turnRecord(e))
        .filter((r): r is TurnRecord => r !== undefined);
      const merged: ArchivedTopicSegment = {
        ...oldestSeg,
        messages: [...olderMessages, ...oldestSeg.messages],
        turnRecords: [...olderTurnRecords, ...oldestSeg.turnRecords],
        firstSeq: page.first ?? oldestSeg.firstSeq,
        hasMore: page.hasMore,
      };
      const nextSegments = [merged, ...this.#state.archivedSegments.slice(1)];
      this.#patch({
        archivedSegments: nextSegments,
        canLoadEarlier: computeCanLoadEarlier(this.#state.conversation, nextSegments, this.#state.unloadedArchived),
      });
      return;
    }

    // 3. Load the next archived topic session from the room's chain.
    const nextBinding = unloadedArchived[0];
    if (!nextBinding) return;
    const raw = await this.#transport.rpc('session/events', {
      request: { address: { kind: 'session', sessionId: nextBinding.dshSessionId } },
    });
    if (activeSessionId !== this.#state.activeSessionId || generation !== this.#wakeGeneration) return;
    const page = readPage(raw);
    const segment: ArchivedTopicSegment = {
      sessionId: nextBinding.dshSessionId,
      sequenceNo: nextBinding.sequenceNo ?? 1,
      topicLabel: nextBinding.topicLabel ?? '',
      archivedAt: nextBinding.archivedAt ?? null,
      messages: readTranscript(page.events),
      turnRecords: page.events
        .map((e) => turnRecord(e))
        .filter((r): r is TurnRecord => r !== undefined),
      firstSeq: page.first,
      cursor: page.cursor,
      hasMore: page.hasMore,
    };
    const nextUnloaded = this.#state.unloadedArchived.slice(1);
    const nextSegments = [segment, ...this.#state.archivedSegments];
    this.#patch({
      archivedSegments: nextSegments,
      unloadedArchived: nextUnloaded,
      canLoadEarlier: computeCanLoadEarlier(this.#state.conversation, nextSegments, nextUnloaded),
    });
  }

  async downloadPresentedFile(path: string): Promise<void> {
    const sid = this.#state.activeSessionId;
    if (!sid) return;
    const blob = await readPresentedFile(this.#transport, sid, path, this.#life.signal);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = path.split('/').pop() || 'file';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  loadImageAttachmentUrl(attachment: ImageRef, sessionId?: string | null): Promise<string> {
    const sid = sessionId ?? this.#state.activeSessionId;
    if (!sid) return Promise.reject(new Error('当前无可用的 DSH 会话。'));
    const cacheKey = `${sid}:${attachment.attachmentId}`;
    const cached = this.#imageAttachmentUrlCache.get(cacheKey);
    if (cached) return cached;

    const pending = readImage(this.#transport, sid, attachment, this.#life.signal)
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        if (this.#life.signal.aborted) {
          URL.revokeObjectURL(url);
          throw new Error('会话已关闭。');
        }
        this.#imageAttachmentObjectUrls.add(url);
        return url;
      })
      .catch((err) => {
        this.#imageAttachmentUrlCache.delete(cacheKey);
        throw err;
      });
    this.#imageAttachmentUrlCache.set(cacheKey, pending);
    return pending;
  }

  async previewPresentedFile(
    path: string,
    maxBytes = 8 * 1024 * 1024,
  ): Promise<
    | { status: 'too-large'; bytes: number }
    | { status: 'ok'; blob: Blob; version: string }
  > {
    const sid = this.#state.activeSessionId;
    if (!sid) throw new Error('当前无可用的 DSH 会话。');
    const result = await readPresentedFilePreview(
      this.#transport,
      sid,
      path,
      maxBytes,
      this.#life.signal,
    );
    if (result.status === 'too-large') return result;
    const copy = new Uint8Array(result.bytes.byteLength);
    copy.set(result.bytes);
    return {
      status: 'ok',
      blob: new Blob([copy.buffer], { type: mimeTypeForFilename(path) }),
      version: result.version,
    };
  }

  async respondApproval(item: ApprovalInteraction, allow: boolean): Promise<void> {
    if (this.#state.submittingIds.has(item.id)) return;
    const next = new Set(this.#state.submittingIds).add(item.id);
    this.#patch({ submittingIds: next });
    try {
      await respondApproval(this.#transport, item, allow);
      this.#patch({
        interactions: this.#state.interactions.filter((i) => i.id !== item.id),
      });
    } finally {
      const done = new Set(this.#state.submittingIds);
      done.delete(item.id);
      this.#patch({ submittingIds: done });
    }
  }

  async respondQuestion(item: PendingInteraction, answers: readonly QuestionAnswer[]): Promise<void> {
    if (this.#state.submittingIds.has(item.id)) return;
    const next = new Set(this.#state.submittingIds).add(item.id);
    this.#patch({ submittingIds: next });
    try {
      await respondUserQuestion(this.#transport, item, answers);
      this.#patch({
        interactions: this.#state.interactions.filter((i) => i.id !== item.id),
      });
    } finally {
      const done = new Set(this.#state.submittingIds);
      done.delete(item.id);
      this.#patch({ submittingIds: done });
    }
  }

  #onReady(): void {
    this.#wakeGeneration += 1;
    this.#projections = {};
    this.#projectionSeq.clear();
    void this.#ensureWorkspace().catch((err) => {
      this.#patch({ issue: err instanceof Error ? err.message : '初始化工作区失败。' });
    });
    if (this.#state.activeSessionId && this.#activeStreams.length === 0) {
      this.#follow(this.#state.activeSessionId);
    }
  }

  #ensureWorkspace(): Promise<string> {
    if (!this.#workspace) {
      const init = openWorkspace(this.#transport);
      this.#workspace = init;
      void init.catch(() => {
        if (this.#workspace === init) this.#workspace = undefined;
      });
    }
    return this.#workspace;
  }

  #onEvent(value: unknown): void {
    const frame = record(value);
    if (!frame) return;
    if (frame.type === 'waterfall' || frame.type === 'cancel') {
      this.#patch({
        interactions: reduceInteractionFrame(this.#state.interactions, frame, this.#transport.clientId),
      });
      if (frame.type === 'cancel' && this.#state.activeSessionId) {
        this.#projectQuestions(this.#state.activeSessionId);
      }
      return;
    }
    if (frame.type !== 'emit' || !Array.isArray(frame.args)) return;
    const [id, update] = frame.args;
    if (frame.event === 'api-session/error' && id === this.#state.activeSessionId && typeof update === 'string') {
      this.#patch({ issue: update });
    }
    if (frame.event === 'api-session/status' && id === this.#state.activeSessionId && typeof update === 'boolean') {
      this.#patch({ conversation: { ...this.#state.conversation, running: update } });
    }
  }

  #clearActiveStreams(): void {
    for (const cancel of this.#activeStreams.splice(0)) cancel();
    this.#projections = {};
    this.#projectionSeq.clear();
  }

  #follow(sessionId: string): void {
    const address = { kind: 'session', sessionId };
    const reportErr = (err: Error) => {
      if (sessionId === this.#state.activeSessionId) {
        this.#patch({ issue: err.message });
      }
    };
    this.#activeStreams.push(
      this.#transport.follow(
        'session/follow',
        { request: { address, activate: true, assistantStream: true } },
        (value) => {
          if (sessionId !== this.#state.activeSessionId) return;
          try {
            const conversation = reduceSessionFrame(this.#state.conversation, value);
            this.#patch({
              conversation,
              canLoadEarlier: computeCanLoadEarlier(
                conversation,
                this.#state.archivedSegments,
                this.#state.unloadedArchived,
              ),
            });
            const frame = record(value);
            if (frame?.type === 'snapshot') {
              this.#projectionBaseline(sessionId, frame.projections);
            }
          } catch (reason) {
            if (reason instanceof SessionGapError) {
              this.#clearActiveStreams();
              this.#follow(sessionId);
            } else if (reason instanceof Error) {
              this.#patch({ issue: reason.message });
            }
          }
        },
        reportErr,
      ),
    );
    this.#activeStreams.push(
      this.#transport.follow(
        'session/observeProjections',
        { request: { sessionId } },
        (value) => {
          if (sessionId !== this.#state.activeSessionId) return;
          const f = record(value);
          if (f?.type === 'ready') {
            const generation = this.#wakeGeneration;
            void this.#transport
              .rpc('session/projections', { request: { sessionId } })
              .then((snapshot) => {
                if (sessionId === this.#state.activeSessionId && generation === this.#wakeGeneration) {
                  this.#projectionBaseline(sessionId, snapshot);
                }
              })
              .catch((err) => {
                if (err instanceof Error) this.#patch({ issue: err.message });
              });
          }
          if (Array.isArray(f?.changes)) {
            for (const change of f.changes) {
              if (change && typeof change === 'object') {
                const c = change as { key?: unknown; val?: unknown };
                this.#setProjection(c.key, c.val, f.seq);
              }
            }
            this.#projectQuestions(sessionId);
          }
        },
        reportErr,
      ),
    );
  }

  #setProjection(key: unknown, value: unknown, seq: unknown): void {
    if (key !== 'userQuestions' && key !== 'inbox') return;
    if (typeof seq !== 'number' || (this.#projectionSeq.get(key) ?? -1) > seq) return;
    this.#projectionSeq.set(key, seq);
    this.#projections[key] = value;
  }

  #projectionBaseline(sessionId: string, snapshot: unknown): void {
    const baseline = record(snapshot);
    const values = record(baseline?.values);
    if (!values) return;
    for (const key of ['userQuestions', 'inbox']) {
      this.#setProjection(key, values[key], baseline?.asOfSeq);
    }
    this.#projectQuestions(sessionId);
  }

  #projectQuestions(sessionId: string): void {
    const live = this.#state.interactions.filter(
      (item) => item.sessionId !== sessionId || item.channel === 'waterfall',
    );
    const continued = pendingFromProjection(
      sessionId,
      this.#projections.userQuestions,
      this.#transport.clientId,
      this.#projections.inbox,
    ).filter(
      (item) => !live.some((existing) => existing.sessionId === sessionId && existing.callId === item.callId),
    );
    this.#patch({ interactions: mergeInteractions(this.#state.interactions, continued, sessionId) });
  }

  dispose(): void {
    this.#life.abort();
    this.#clearActiveStreams();
    this.#transport.dispose();
    for (const url of this.#imageAttachmentObjectUrls) {
      URL.revokeObjectURL(url);
    }
    this.#imageAttachmentObjectUrls.clear();
    this.#imageAttachmentUrlCache.clear();
    this.#listeners.clear();
    this.#state = initialState();
  }
}
