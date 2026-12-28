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
  PetChatTurnResponse,
  PetClipEntry,
  PetHostAdapter,
  PetHostMode,
  PetInstanceRecord,
  PetMemoryRecord,
  PetNoteRecord,
  PetNotificationPayload,
  PetPackRecord,
  PetPreferences,
  PetSpeechOption,
  PetTodoRecord,
  PetWeatherSnapshot,
  UpdatePetBalanceProviderInput,
  UpdatePetInstanceInput,
  UpdatePetNoteInput,
  UpdatePetPackInput,
  UpdatePetTodoInput,
} from '@dofwd-company/pet-engine';
import { apiRequest } from '../../api/client';

/**
 * Adapter connecting @dofwd-company/pet-engine to /api/enterprises/:enterpriseId/pet/*.
 */
export class EnterprisePetAdapter implements PetHostAdapter {
  readonly mode: PetHostMode;
  readonly supportsRemoteBalanceProviders = true;
  readonly supportsAssetUpload = true;
  private readonly enterpriseId: string;
  private readonly onNotify?: (payload: PetNotificationPayload) => void;
  private readonly onOpenWorkspace?: (sessionId?: string | null) => void;
  private readonly onMouseIgnore?: (ignore: boolean) => void;

  constructor(options: {
    enterpriseId: string;
    mode?: PetHostMode;
    onNotify?: (payload: PetNotificationPayload) => void;
    onOpenWorkspace?: (sessionId?: string | null) => void;
    onMouseIgnore?: (ignore: boolean) => void;
  }) {
    this.enterpriseId = options.enterpriseId;
    this.mode = options.mode ?? 'web_overlay';
    this.onNotify = options.onNotify;
    this.onOpenWorkspace = options.onOpenWorkspace;
    this.onMouseIgnore = options.onMouseIgnore;
  }

  private base(path = ''): string {
    return `/api/enterprises/${this.enterpriseId}/pet${path}`;
  }

  bootstrap(): Promise<PetBootstrapResponse> {
    return apiRequest<PetBootstrapResponse>(this.base('/bootstrap'));
  }

  async createPet(input: CreatePetInstanceInput): Promise<PetInstanceRecord> {
    return (await apiRequest<{ pet: PetInstanceRecord }>(this.base('/instances'), { method: 'POST', body: JSON.stringify(input) })).pet;
  }

  async updatePet(petId: string, input: UpdatePetInstanceInput): Promise<PetInstanceRecord> {
    return (await apiRequest<{ pet: PetInstanceRecord }>(this.base(`/instances/${petId}`), { method: 'PATCH', body: JSON.stringify(input) })).pet;
  }

  async deletePet(petId: string): Promise<void> {
    await apiRequest(this.base(`/instances/${petId}`), { method: 'DELETE' });
  }

  async createPack(input: CreatePetPackInput): Promise<PetPackRecord> {
    return (await apiRequest<{ pack: PetPackRecord }>(this.base('/packs'), { method: 'POST', body: JSON.stringify(input) })).pack;
  }

  async updatePack(packId: string, input: UpdatePetPackInput): Promise<PetPackRecord> {
    return (await apiRequest<{ pack: PetPackRecord }>(this.base(`/packs/${packId}`), { method: 'PATCH', body: JSON.stringify(input) })).pack;
  }

  async deletePack(packId: string): Promise<void> {
    await apiRequest(this.base(`/packs/${packId}`), { method: 'DELETE' });
  }

  async uploadPackAsset(
    packId: string,
    file: File,
    options: { bucket: PetAnimationBucket; label?: string; weight?: number },
  ): Promise<{ pack: PetPackRecord; clip: PetClipEntry }> {
    const qs = new URLSearchParams({
      bucket: options.bucket,
      label: options.label ?? file.name,
      weight: String(options.weight ?? 1),
    });
    const res = await fetch(`${this.base(`/packs/${packId}/assets`)}?${qs.toString()}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new Error(err.error?.message || `上传失败（HTTP ${res.status}）`);
    }
    return (await res.json()) as { pack: PetPackRecord; clip: PetClipEntry };
  }

  async savePreferences(next: PetPreferences): Promise<PetPreferences> {
    return (await apiRequest<{ preferences: PetPreferences }>(this.base('/preferences'), { method: 'PUT', body: JSON.stringify(next) })).preferences;
  }

  async createTodo(input: CreatePetTodoInput): Promise<PetTodoRecord> {
    return (await apiRequest<{ todo: PetTodoRecord }>(this.base('/todos'), { method: 'POST', body: JSON.stringify(input) })).todo;
  }

  async updateTodo(todoId: string, input: UpdatePetTodoInput): Promise<PetTodoRecord> {
    return (await apiRequest<{ todo: PetTodoRecord }>(this.base(`/todos/${todoId}`), { method: 'PATCH', body: JSON.stringify(input) })).todo;
  }

  async deleteTodo(todoId: string): Promise<void> {
    await apiRequest(this.base(`/todos/${todoId}`), { method: 'DELETE' });
  }

  async createNote(input: CreatePetNoteInput): Promise<PetNoteRecord> {
    return (await apiRequest<{ note: PetNoteRecord }>(this.base('/notes'), { method: 'POST', body: JSON.stringify(input) })).note;
  }

  async updateNote(noteId: string, input: UpdatePetNoteInput): Promise<PetNoteRecord> {
    return (await apiRequest<{ note: PetNoteRecord }>(this.base(`/notes/${noteId}`), { method: 'PATCH', body: JSON.stringify(input) })).note;
  }

  async deleteNote(noteId: string): Promise<void> {
    await apiRequest(this.base(`/notes/${noteId}`), { method: 'DELETE' });
  }

  listChat(petId: string): Promise<{ messages: PetChatMessageRecord[]; memories: PetMemoryRecord[] }> {
    return apiRequest(this.base(`/instances/${petId}/chat`));
  }

  sendChat(petId: string, input: PetChatInput): Promise<PetChatTurnResponse> {
    return apiRequest<PetChatTurnResponse>(this.base(`/instances/${petId}/chat`), { method: 'POST', body: JSON.stringify(input) });
  }

  async clearChat(petId: string): Promise<void> {
    await apiRequest(this.base(`/instances/${petId}/chat`), { method: 'DELETE' });
  }

  async createMemory(petId: string, input: CreatePetMemoryInput): Promise<PetMemoryRecord> {
    return (await apiRequest<{ memory: PetMemoryRecord }>(this.base(`/instances/${petId}/memories`), { method: 'POST', body: JSON.stringify(input) })).memory;
  }

  async deleteMemory(petId: string, memoryId: string): Promise<void> {
    await apiRequest(this.base(`/instances/${petId}/memories/${memoryId}`), { method: 'DELETE' });
  }

  generateChatter(
    petId: string,
    input: { mode: 'normal' | 'dream'; useAi: boolean; weatherSummary?: string; workSummary?: string },
  ): Promise<{ text: string; source: 'ai' | 'builtin' }> {
    return apiRequest(this.base(`/instances/${petId}/chatter`), { method: 'POST', body: JSON.stringify(input) });
  }

  async queryWeather(force = false): Promise<PetWeatherSnapshot> {
    return (await apiRequest<{ weather: PetWeatherSnapshot }>(`/api/pet/weather${force ? '?force=1' : ''}`)).weather;
  }

  async listBalances(): Promise<PetBalanceItem[]> {
    return (await apiRequest<{ items: PetBalanceItem[] }>(this.base('/balances'))).items;
  }

  async refreshBalances(): Promise<PetBalanceItem[]> {
    return (await apiRequest<{ items: PetBalanceItem[] }>(this.base('/balances/refresh'), { method: 'POST' })).items;
  }

  async createBalanceProvider(input: CreatePetBalanceProviderInput): Promise<PetBalanceItem> {
    return (await apiRequest<{ item: PetBalanceItem }>(this.base('/balances/providers'), { method: 'POST', body: JSON.stringify(input) })).item;
  }

  async updateBalanceProvider(providerId: string, input: UpdatePetBalanceProviderInput): Promise<PetBalanceItem> {
    return (await apiRequest<{ item: PetBalanceItem }>(this.base(`/balances/providers/${providerId}`), { method: 'PATCH', body: JSON.stringify(input) })).item;
  }

  async deleteBalanceProvider(providerId: string): Promise<void> {
    await apiRequest(this.base(`/balances/providers/${providerId}`), { method: 'DELETE' });
  }

  async listSpeechOptions(): Promise<PetSpeechOption[]> {
    const res = await apiRequest<{ models: PetSpeechOption[] }>(this.base('/speech/options'));
    return res.models ?? [];
  }

  synthesizeSpeech(input: { text: string; modelId?: string; voiceId?: string; rate?: number }) {
    return apiRequest<{ wavBase64: string; mimeType: string }>(this.base('/speech/synthesize'), {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  transcribeSpeech(input: { audioBase64: string; durationMs?: number; modelId?: string }) {
    return apiRequest<{ text: string }>(this.base('/speech/transcribe'), {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  notify(payload: PetNotificationPayload): void {
    this.onNotify?.(payload);
  }

  openWorkspace(sessionId?: string | null): void {
    this.onOpenWorkspace?.(sessionId);
  }

  setMouseIgnore(ignore: boolean): void {
    this.onMouseIgnore?.(ignore);
  }
}
