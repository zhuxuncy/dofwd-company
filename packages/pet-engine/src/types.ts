import type {
  CreatePetBalanceProviderInput,
  CreatePetInstanceInput,
  CreatePetMemoryInput,
  CreatePetNoteInput,
  CreatePetPackInput,
  CreatePetTodoInput,
  PetAnimationBucket,
  PetBalanceItem,
  PetBootstrapResponse,
  PetChatInput,
  PetChatMessageRecord,
  PetClipEntry,
  PetHostMode,
  PetInstanceRecord,
  PetMemoryRecord,
  PetNoteRecord,
  PetNotificationPayload,
  PetPackRecord,
  PetPreferences,
  PetTodoRecord,
  PetWeatherSnapshot,
  PetWorkStateSignal,
  UpdatePetBalanceProviderInput,
  UpdatePetInstanceInput,
  UpdatePetNoteInput,
  UpdatePetPackInput,
  UpdatePetTodoInput,
} from '@dofwd-company/contracts';

export interface PetSpeechOption {
  id: string;
  label: string;
  isLocalFree: boolean;
  voices: Array<{ id: string; label: string; locale?: string }>;
}

export interface PetChatTurnResponse {
  userMessage: PetChatMessageRecord;
  assistantMessage: PetChatMessageRecord;
  newMemory: PetMemoryRecord | null;
}

export interface PetHostAdapter {
  readonly mode: PetHostMode;
  readonly supportsRemoteBalanceProviders: boolean;
  readonly supportsAssetUpload: boolean;
  bootstrap(): Promise<PetBootstrapResponse>;
  createPet(input: CreatePetInstanceInput): Promise<PetInstanceRecord>;
  updatePet(petId: string, input: UpdatePetInstanceInput): Promise<PetInstanceRecord>;
  deletePet(petId: string): Promise<void>;
  createPack(input: CreatePetPackInput): Promise<PetPackRecord>;
  updatePack(packId: string, input: UpdatePetPackInput): Promise<PetPackRecord>;
  deletePack(packId: string): Promise<void>;
  uploadPackAsset(
    packId: string,
    file: File,
    options: { bucket: PetAnimationBucket; label?: string; weight?: number },
  ): Promise<{ pack: PetPackRecord; clip: PetClipEntry }>;
  savePreferences(next: PetPreferences): Promise<PetPreferences>;
  createTodo(input: CreatePetTodoInput): Promise<PetTodoRecord>;
  updateTodo(todoId: string, input: UpdatePetTodoInput): Promise<PetTodoRecord>;
  deleteTodo(todoId: string): Promise<void>;
  createNote(input: CreatePetNoteInput): Promise<PetNoteRecord>;
  updateNote(noteId: string, input: UpdatePetNoteInput): Promise<PetNoteRecord>;
  deleteNote(noteId: string): Promise<void>;
  listChat(petId: string): Promise<{ messages: PetChatMessageRecord[]; memories: PetMemoryRecord[] }>;
  sendChat(petId: string, input: PetChatInput): Promise<PetChatTurnResponse>;
  clearChat(petId: string): Promise<void>;
  createMemory(petId: string, input: CreatePetMemoryInput): Promise<PetMemoryRecord>;
  deleteMemory(petId: string, memoryId: string): Promise<void>;
  generateChatter(
    petId: string,
    input: { mode: 'normal' | 'dream'; useAi: boolean; weatherSummary?: string; workSummary?: string },
  ): Promise<{ text: string; source: 'ai' | 'builtin' }>;
  queryWeather(force?: boolean): Promise<PetWeatherSnapshot>;
  listBalances(): Promise<PetBalanceItem[]>;
  refreshBalances(): Promise<PetBalanceItem[]>;
  createBalanceProvider?(input: CreatePetBalanceProviderInput): Promise<PetBalanceItem>;
  updateBalanceProvider?(providerId: string, input: UpdatePetBalanceProviderInput): Promise<PetBalanceItem>;
  deleteBalanceProvider?(providerId: string): Promise<void>;
  listSpeechOptions?(): Promise<PetSpeechOption[]>;
  synthesizeSpeech?(input: { text: string; modelId?: string; voiceId?: string; rate?: number }): Promise<{
    wavBase64: string;
    mimeType: string;
  }>;
  transcribeSpeech?(input: { audioBase64: string; durationMs?: number; modelId?: string }): Promise<{ text: string }>;
  notify?(payload: PetNotificationPayload): void;
  openWorkspace?(sessionId?: string | null): void;
  setMouseIgnore?(ignore: boolean): void;
}

export interface PetBubbleState {
  id: string;
  text: string;
  kind: 'chatter' | 'dream' | 'weather' | 'balance' | 'todo' | 'work' | 'chat';
  weather?: PetWeatherSnapshot | null;
  expiresAt: number;
}

export interface PetRuntimeWorkContext {
  signal: PetWorkStateSignal;
  primaryBalanceTier: 'abundant' | 'healthy' | 'low' | 'critical' | 'unknown';
}

export interface PetCoordinatorMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  thinkingText?: string | null;
  toolNames?: string[];
  streaming?: boolean;
  createdAt?: string | null;
}

export interface PetCoordinatorThreadOption {
  id: string;
  title: string;
  updatedAt: string;
}

/**
 * Connects the pet chat drawer directly to the company's official DSH
 * `company-coordinator` session threads so the pet IS the embodied coordinator.
 */
export interface PetCoordinatorChatBridge {
  assistantLabel: string;
  activeThreadId: string | null;
  activeThreadTitle: string | null;
  threads: PetCoordinatorThreadOption[];
  messages: PetCoordinatorMessage[];
  running: boolean;
  connection: string;
  pendingApprovalCount: number;
  sendMessage: (text: string, files: File[]) => Promise<void>;
  stopGenerating?: () => Promise<void>;
  selectThread: (threadId: string | null) => void;
  startNewThread: () => void;
  openFullWorkspace: () => void;
}

export type PetHubTab = 'coordinator' | 'events' | 'inbox' | 'notes';

export interface PetNativeInboxItem {
  id: string;
  category: 'pending_confirm' | 'pending_review' | 'pending_publish' | 'assigned_task';
  title: string;
  subtitle?: string;
  taskId?: string | null;
  linkedThreadId?: string | null;
  campaignId?: string | null;
  status?: string;
  createdAt: string;
}

export interface PetNativeInboxBridge {
  items: PetNativeInboxItem[];
  counts: {
    pendingConfirm: number;
    pendingReview: number;
    pendingPublish: number;
    assignedTask: number;
    totalPending: number;
  };
  loading: boolean;
  refresh: () => Promise<void>;
  createTask: (title: string) => Promise<void>;
  toggleTaskDone: (taskId: string, done: boolean) => Promise<void>;
  openItem: (item: PetNativeInboxItem) => void;
  openFullInbox: () => void;
}

export interface PetNativeNoteItem {
  id: string;
  title: string;
  content: string;
  summary: string;
  tags: string[];
  updatedAt: string;
}

export interface PetNativeNotesBridge {
  items: PetNativeNoteItem[];
  loading: boolean;
  refresh: () => Promise<void>;
  createNote: (input: { title: string; content: string }) => Promise<PetNativeNoteItem>;
  updateNote: (itemId: string, patch: { title?: string; content?: string }) => Promise<PetNativeNoteItem>;
  deleteNote: (itemId: string) => Promise<void>;
  openSpacesPage: () => void;
}

export interface PetCompanyEventView {
  id: string;
  category: 'task_lifecycle' | 'channel_metrics' | 'product_evidence' | 'product_analytics' | 'inbox_todo' | 'budget_alert';
  eventCode: string;
  severity: 'info' | 'important' | 'critical';
  mood: 'work' | 'thinking' | 'waiting' | 'celebrate' | 'alert' | 'curious' | 'idle';
  title: string;
  summary: string;
  targetHref: string | null;
  createdAt: string;
  mergedCount?: number;
}

export interface PetEventsBridge {
  events: PetCompanyEventView[];
  unreadCount: number;
  markAllRead: () => void;
  openEventTarget: (event: PetCompanyEventView) => void;
}

export const BUILTIN_LOCAL_WALLE_PACK_ID = 'builtin-wally-01';
export const DEFAULT_LOCAL_WALLE_PACK: PetPackRecord = {
  id: BUILTIN_LOCAL_WALLE_PACK_ID,
  enterpriseId: null,
  ownerUserId: null,
  slug: 'wally-01',
  name: '瓦宝 WALLY-01',
  description: '原创致敬版双目履带小机械工：眼神追随光标、能源格随预算变色、支持缩壳/蹲睡/趴睡与压方块彩蛋。',
  rendererKind: 'procedural_walle',
  isBuiltin: true,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
  manifest: {
    version: 1,
    defaultScale: 1,
    defaultPersona:
      '你是「瓦宝」，一台用履带走来走去、喜欢把杂乱事务压整齐归档的小机械工。说话简洁真诚，带一点呆萌的机械拟声（如「滴」「咔哒」），只说人话。',
    accentColor: '#eab308',
    sleepPoses: ['cube_tuck', 'crouch', 'prone'],
    animations: {
      idle: [
        { id: 'walle-idle-look', label: '左右张望', weight: 3, poseKey: 'look_around' },
        { id: 'walle-idle-blink', label: '乖巧眨眼', weight: 2, poseKey: 'blink' },
        { id: 'walle-idle-curious', label: '歪头好奇', weight: 1.5, poseKey: 'curious' },
      ],
      walk: [
        { id: 'walle-walk-roll', label: '履带巡逻', weight: 3, poseKey: 'roll' },
        { id: 'walle-walk-patrol', label: '小步慢走', weight: 1.5, poseKey: 'patrol' },
      ],
      play: [
        { id: 'walle-play-cube', label: '压小方块', weight: 2, poseKey: 'compact_cube' },
        { id: 'walle-play-sprout', label: '呵护小绿芽', weight: 2, poseKey: 'hold_sprout' },
        { id: 'walle-play-wave', label: '举臂挥手', weight: 1.5, poseKey: 'wave' },
      ],
      work: [
        { id: 'walle-work-sort', label: '专注归档', weight: 3, poseKey: 'sort' },
        { id: 'walle-work-scan', label: '扫描核对', weight: 2, poseKey: 'scan' },
      ],
      thinking: [{ id: 'walle-think-focus', label: '眯眼计算', weight: 3, poseKey: 'focus' }],
      waiting: [{ id: 'walle-wait-sign', label: '举牌待批', weight: 3, poseKey: 'hold_sprout' }],
      alert: [{ id: 'walle-alert-tuck', label: '缩壳防卫', weight: 3, poseKey: 'cube_tuck' }],
      chat: [{ id: 'walle-chat-nod', label: '倾听点头', weight: 3, poseKey: 'curious' }],
      celebrate: [{ id: 'walle-celebrate-cheer', label: '满电欢呼', weight: 3, poseKey: 'cheer' }],
      sleep: [
        { id: 'walle-sleep-tuck', label: '缩壳睡', weight: 2, poseKey: 'cube_tuck' },
        { id: 'walle-sleep-crouch', label: '蹲着睡', weight: 2, poseKey: 'crouch' },
        { id: 'walle-sleep-prone', label: '趴着睡', weight: 1.5, poseKey: 'prone' },
      ],
      drag: [{ id: 'walle-drag-dangle', label: '晃荡爪子', weight: 3, poseKey: 'dangle' }],
      eat: [{ id: 'walle-eat-rice', label: '端碗吃白饭', weight: 3, poseKey: 'eat_rice' }],
    },
  },
};
