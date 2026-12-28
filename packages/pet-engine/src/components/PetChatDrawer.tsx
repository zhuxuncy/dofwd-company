import type {
  PetChatMessageRecord,
  PetInstanceRecord,
  PetMemoryRecord,
  PetVoicePreferences,
  PetWeatherSnapshot,
} from '@dofwd-company/contracts';
import {
  Brain,
  ChevronDown,
  CloudSun,
  ExternalLink,
  ImagePlus,
  Mic,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  Wrench,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { speakPetText, startVoiceInput, type VoiceRecorderHandle } from '../audio.js';
import type { PetCoordinatorChatBridge, PetHostAdapter } from '../types.js';

export function PetChatDrawer({
  pet,
  adapter,
  voicePrefs,
  weather,
  coordinatorBridge,
  onClose,
  onChatter,
}: {
  pet: PetInstanceRecord;
  adapter: PetHostAdapter;
  voicePrefs: PetVoicePreferences;
  weather: PetWeatherSnapshot | null;
  coordinatorBridge?: PetCoordinatorChatBridge;
  onClose: () => void;
  onChatter: (text: string) => void;
}) {
  const isCoordinator = Boolean(coordinatorBridge);
  const [tab, setTab] = useState<'chat' | 'memory'>('chat');
  const [messages, setMessages] = useState<PetChatMessageRecord[]>([]);
  const [memories, setMemories] = useState<PetMemoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState('');
  const [memoryDraft, setMemoryDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [recording, setRecording] = useState(false);
  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [pendingImage, setPendingImage] = useState<{
    base64: string;
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
    previewUrl: string;
  } | null>(null);

  const recorderRef = useRef<VoiceRecorderHandle | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const threadMenuRef = useRef<HTMLDivElement | null>(null);
  const prevCoordRunningRef = useRef(false);

  useEffect(() => {
    setLoading(true);
    adapter
      .listChat(pet.id)
      .then((res) => {
        if (!isCoordinator) setMessages(res.messages);
        setMemories(res.memories);
      })
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, [adapter, pet.id, isCoordinator]);

  useEffect(() => {
    if (!threadMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (threadMenuRef.current && !threadMenuRef.current.contains(e.target as Node)) {
        setThreadMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [threadMenuOpen]);

  const coordMessages = coordinatorBridge?.messages ?? [];
  const displayedCount = isCoordinator ? coordMessages.length : messages.length;

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [displayedCount, tab, coordinatorBridge?.running]);

  // Speak & bubble the final coordinator reply once generation settles
  useEffect(() => {
    if (!coordinatorBridge) return;
    const wasRunning = prevCoordRunningRef.current;
    prevCoordRunningRef.current = coordinatorBridge.running;
    if (wasRunning && !coordinatorBridge.running) {
      const lastBot = [...coordinatorBridge.messages].reverse().find((m) => m.role === 'assistant' && m.text.trim());
      if (lastBot) {
        onChatter(lastBot.text.slice(0, 120));
        if (voicePrefs.enabled && voicePrefs.speakReply) {
          void speakPetText(lastBot.text.slice(0, 260), voicePrefs, adapter);
        }
      }
    }
  }, [coordinatorBridge, voicePrefs, adapter, onChatter]);

  const handleSend = async () => {
    const text = input.trim();
    if ((!text && pendingFiles.length === 0) || sending) return;
    setSendError('');

    if (coordinatorBridge) {
      const filesToSend = [...pendingFiles];
      setSending(true);
      setInput('');
      setPendingFiles([]);
      try {
        await coordinatorBridge.sendMessage(text, filesToSend);
      } catch (err) {
        setInput(text);
        setPendingFiles(filesToSend);
        setSendError(err instanceof Error ? err.message : '发送失败，请稍后重试');
      } finally {
        setSending(false);
      }
      return;
    }

    if (!text) return;
    setSending(true);
    setInput('');
    const img = pendingImage;
    setPendingImage(null);
    try {
      const res = await adapter.sendChat(pet.id, {
        message: text,
        imageBase64: img?.base64,
        imageMimeType: img?.mimeType,
        weather,
      });
      setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);
      if (res.newMemory) {
        setMemories((prev) => [res.newMemory!, ...prev]);
      }
      onChatter(res.assistantMessage.content);
      if (voicePrefs.enabled && voicePrefs.speakReply) {
        void speakPetText(res.assistantMessage.content, voicePrefs, adapter);
      }
    } catch (err) {
      setInput(text);
      setSendError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  const handlePickFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (coordinatorBridge) {
      setPendingFiles((prev) => [...prev, ...Array.from(files)].slice(0, 6));
      return;
    }
    const file = files[0];
    if (!file || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) return;
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result ?? '');
      const base64 = raw.includes(',') ? raw.split(',')[1]! : raw;
      setPendingImage({
        base64,
        mimeType: file.type as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
        previewUrl: raw,
      });
    };
    reader.readAsDataURL(file);
  };

  const handleMicDown = () => {
    if (recording) return;
    const handle = startVoiceInput(adapter);
    if (!handle) return;
    recorderRef.current = handle;
    setRecording(true);
  };

  const handleMicUp = async () => {
    if (!recorderRef.current) return;
    const handle = recorderRef.current;
    recorderRef.current = null;
    setRecording(false);
    const transcript = await handle.stop();
    if (transcript) {
      setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
    }
  };

  const handleManualChatter = async () => {
    const res = await adapter.generateChatter(pet.id, {
      mode: 'normal',
      useAi: true,
      weatherSummary: weather ? `${weather.city} ${weather.condition} ${weather.temperatureC}°C` : undefined,
    });
    onChatter(res.text);
    if (voicePrefs.enabled && voicePrefs.speakChatter) {
      void speakPetText(res.text, voicePrefs, adapter);
    }
  };

  const handleAddMemory = async () => {
    const summary = memoryDraft.trim();
    if (!summary) return;
    const created = await adapter.createMemory(pet.id, { summary, importance: 4 });
    setMemories((prev) => [created, ...prev]);
    setMemoryDraft('');
  };

  const isGenerating = Boolean(coordinatorBridge?.running);

  return (
    <div
      className="pet-drawer pet-chat-drawer"
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div className="pet-drawer-header">
        <div className="pet-drawer-title">
          <span className={`pet-coord-dot ${isGenerating ? 'is-running' : coordinatorBridge?.connection === 'connected' ? 'is-online' : ''}`} />
          <strong>
            {pet.name}
            {coordinatorBridge ? ` · ${coordinatorBridge.assistantLabel}` : ''}
          </strong>
          {weather && (
            <span className="pet-weather-pill">
              <CloudSun size={12} />
              {weather.city} {weather.temperatureC}°C
            </span>
          )}
        </div>
        <div className="pet-drawer-actions">
          {coordinatorBridge && (
            <button
              type="button"
              className="pet-icon-btn"
              title="在主工作台打开"
              onClick={() => coordinatorBridge.openFullWorkspace()}
            >
              <ExternalLink size={14} />
            </button>
          )}
          <button type="button" className="pet-icon-btn" title="碎碎念一句" onClick={() => void handleManualChatter()}>
            <Sparkles size={14} />
          </button>
          <button type="button" className="pet-icon-btn" title="关闭" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </div>

      {coordinatorBridge && (
        <div className="pet-coord-bar">
          <div className="pet-coord-thread-picker" ref={threadMenuRef}>
            <button
              type="button"
              className="pet-coord-thread-trigger"
              onClick={() => setThreadMenuOpen((v) => !v)}
            >
              <span>{coordinatorBridge.activeThreadTitle || '新任务对话'}</span>
              <ChevronDown size={13} />
            </button>
            {threadMenuOpen && (
              <div className="pet-coord-thread-menu">
                <button
                  type="button"
                  className={`pet-coord-thread-option ${!coordinatorBridge.activeThreadId ? 'is-active' : ''}`}
                  onClick={() => {
                    coordinatorBridge.startNewThread();
                    setThreadMenuOpen(false);
                  }}
                >
                  + 新建空白对话
                </button>
                {coordinatorBridge.threads.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`pet-coord-thread-option ${coordinatorBridge.activeThreadId === t.id ? 'is-active' : ''}`}
                    onClick={() => {
                      coordinatorBridge.selectThread(t.id);
                      setThreadMenuOpen(false);
                    }}
                  >
                    {t.title}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            className="pet-secondary-btn pet-coord-new-btn"
            onClick={() => coordinatorBridge.startNewThread()}
          >
            <Plus size={12} /> 新对话
          </button>
        </div>
      )}

      {coordinatorBridge && coordinatorBridge.pendingApprovalCount > 0 && (
        <button
          type="button"
          className="pet-coord-approval-bar"
          onClick={() => coordinatorBridge.openFullWorkspace()}
        >
          有 {coordinatorBridge.pendingApprovalCount} 项操作等待你在主工作台确认批准 →
        </button>
      )}

      <div className="pet-tabs">
        <button type="button" className={`pet-tab ${tab === 'chat' ? 'is-active' : ''}`} onClick={() => setTab('chat')}>
          {coordinatorBridge ? `总控对话 (${coordMessages.length})` : `对话 (${messages.length})`}
        </button>
        <button type="button" className={`pet-tab ${tab === 'memory' ? 'is-active' : ''}`} onClick={() => setTab('memory')}>
          <Brain size={13} /> 个人记忆 ({memories.length})
        </button>
      </div>

      {tab === 'chat' ? (
        <>
          <div className="pet-chat-messages" ref={listRef}>
            {coordinatorBridge ? (
              coordMessages.length === 0 ? (
                <div className="pet-empty-hint">
                  直接给 {pet.name}（公司总控助手）下达任务即可——支持调用全部平台工具、委派 10 位 AI 员工、附带文件或按住话筒说话。
                </div>
              ) : (
                coordMessages.map((msg) => (
                  <div key={msg.id} className={`pet-chat-msg ${msg.role === 'user' ? 'is-user' : 'is-bot'}`}>
                    {msg.role === 'assistant' && ((msg.toolNames && msg.toolNames.length > 0) || msg.thinkingText) && (
                      <div className="pet-coord-badges">
                        {msg.thinkingText && (
                          <span className="pet-coord-badge">思考中…</span>
                        )}
                        {msg.toolNames?.slice(0, 3).map((name, i) => (
                          <span key={`${name}-${i}`} className="pet-coord-badge">
                            <Wrench size={10} /> {name}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="pet-chat-bubble">
                      <span className="pet-chat-text">
                        {msg.text || (msg.streaming ? '正在组织回复…' : '（已执行操作）')}
                      </span>
                      {msg.role === 'assistant' && msg.text && !msg.streaming && (
                        <button
                          type="button"
                          className="pet-speak-btn"
                          title="朗读"
                          onClick={() => void speakPetText(msg.text, { ...voicePrefs, enabled: true }, adapter)}
                        >
                          <Volume2 size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )
            ) : loading ? (
              <div className="pet-empty-hint">正在读取历史对话…</div>
            ) : messages.length === 0 ? (
              <div className="pet-empty-hint">和 {pet.name} 聊点什么吧，可以附带图片或按住话筒说话。</div>
            ) : (
              messages.map((msg) => (
                <div key={msg.id} className={`pet-chat-msg ${msg.role === 'user' ? 'is-user' : 'is-bot'}`}>
                  {msg.imageUrl && <img src={msg.imageUrl} alt="聊天配图" className="pet-chat-img" />}
                  <div className="pet-chat-bubble">
                    <span>{msg.content}</span>
                    {msg.role === 'assistant' && (
                      <button
                        type="button"
                        className="pet-speak-btn"
                        title="朗读"
                        onClick={() => void speakPetText(msg.content, { ...voicePrefs, enabled: true }, adapter)}
                      >
                        <Volume2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {sendError && <div className="pet-chat-error">{sendError}</div>}

          {coordinatorBridge && pendingFiles.length > 0 && (
            <div className="pet-pending-files-bar">
              {pendingFiles.map((file, idx) => (
                <span key={`${file.name}-${idx}`} className="pet-pending-file-chip">
                  {file.name}
                  <button
                    type="button"
                    className="pet-icon-btn"
                    onClick={() => setPendingFiles((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {!coordinatorBridge && pendingImage && (
            <div className="pet-pending-img-bar">
              <img src={pendingImage.previewUrl} alt="待发送配图" />
              <button type="button" className="pet-icon-btn" onClick={() => setPendingImage(null)}>
                <X size={13} />
              </button>
            </div>
          )}

          <div className="pet-chat-composer">
            <input
              ref={fileRef}
              type="file"
              multiple={Boolean(coordinatorBridge)}
              accept={coordinatorBridge ? undefined : 'image/png,image/jpeg,image/webp,image/gif'}
              style={{ display: 'none' }}
              onChange={(e) => {
                handlePickFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="pet-icon-btn"
              title={coordinatorBridge ? '添加文件或图片' : '附带图片'}
              onClick={() => fileRef.current?.click()}
            >
              <ImagePlus size={15} />
            </button>
            <button
              type="button"
              className={`pet-icon-btn ${recording ? 'is-recording' : ''}`}
              title="按住说话"
              onPointerDown={handleMicDown}
              onPointerUp={() => void handleMicUp()}
              onPointerLeave={() => {
                if (recording) void handleMicUp();
              }}
            >
              <Mic size={15} />
            </button>
            <input
              type="text"
              value={input}
              placeholder={
                recording
                  ? '正在聆听…松开转文字'
                  : coordinatorBridge
                    ? '直接吩咐公司总控助手…'
                    : `对 ${pet.name} 说一句话…`
              }
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />
            {isGenerating && coordinatorBridge?.stopGenerating ? (
              <button
                type="button"
                className="pet-stop-btn"
                title="停止生成"
                onClick={() => void coordinatorBridge.stopGenerating!()}
              >
                <Square size={12} />
              </button>
            ) : (
              <button
                type="button"
                className="pet-primary-btn"
                disabled={sending || (!input.trim() && pendingFiles.length === 0)}
                onClick={() => void handleSend()}
              >
                <Send size={14} />
              </button>
            )}
          </div>
          {!coordinatorBridge && messages.length > 0 && (
            <div className="pet-chat-footer">
              <button
                type="button"
                className="pet-link-btn"
                onClick={() => {
                  void adapter.clearChat(pet.id).then(() => setMessages([]));
                }}
              >
                <Trash2 size={12} /> 清空当前对话（保留长期记忆）
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="pet-memory-pane">
          <div className="pet-inline-form">
            <input
              type="text"
              value={memoryDraft}
              placeholder="手动添加一条希望它记住的事…"
              onChange={(e) => setMemoryDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleAddMemory();
              }}
            />
            <button type="button" className="pet-primary-btn" onClick={() => void handleAddMemory()}>
              记住
            </button>
          </div>
          <div className="pet-memory-list">
            {memories.length === 0 ? (
              <div className="pet-empty-hint">还没有长期记忆。对话中说「记住我喜欢……」会自动沉淀到这里。</div>
            ) : (
              memories.map((mem) => (
                <div key={mem.id} className="pet-memory-item">
                  <span>{mem.summary}</span>
                  <button
                    type="button"
                    className="pet-icon-btn"
                    onClick={() => {
                      void adapter.deleteMemory(pet.id, mem.id).then(() => {
                        setMemories((prev) => prev.filter((m) => m.id !== mem.id));
                      });
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
