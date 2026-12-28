import { ArrowUp, Paperclip, Square, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { detectFilePreviewKind, previewKindIcon } from './FilePreviewModal';

export const MAX_COMPOSER_FILES = 6;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimeStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function mimeToExt(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower === 'image/png') return 'png';
  if (lower === 'image/jpeg') return 'jpg';
  if (lower === 'image/webp') return 'webp';
  if (lower === 'image/gif') return 'gif';
  if (lower === 'image/svg+xml') return 'svg';
  return 'bin';
}

/**
 * Normalizes pasted/dropped files (assigning unique names to generic clipboard screenshots)
 * and enforces the per-message attachment cap.
 */
export function normalizeIncomingFiles(
  raw: File[],
  existingCount: number,
  maxCount = MAX_COMPOSER_FILES,
): { accepted: File[]; rejectedOverLimit: number } {
  const remaining = Math.max(0, maxCount - existingCount);
  const sliced = raw.slice(0, remaining);
  const rejectedOverLimit = Math.max(0, raw.length - sliced.length);
  const stamp = formatTimeStamp();

  const accepted = sliced.map((file, idx) => {
    const cleanName = file.name.trim();
    const isGenericPastedImage =
      file.type.startsWith('image/') &&
      (!cleanName || /^image\.(png|jpe?g|webp|gif)$/i.test(cleanName));
    if (!isGenericPastedImage) return file;
    const ext = mimeToExt(file.type);
    const nextName = `screenshot-${stamp}-${existingCount + idx + 1}.${ext}`;
    return new File([file], nextName, { type: file.type, lastModified: file.lastModified });
  });

  return { accepted, rejectedOverLimit };
}

/**
 * Minimal natural-language task thread composer supporting click-pick, clipboard paste (⌘V
 * screenshots & copied files), full-chat drag-and-drop, and inline thumbnail/file chips.
 */
export function ThreadComposer({
  running,
  disabled,
  placeholder,
  files,
  dragActive = false,
  onAddFiles,
  onRemoveFile,
  onSend,
  onCancel,
}: {
  running: boolean;
  disabled?: boolean;
  placeholder?: string;
  files: File[];
  dragActive?: boolean;
  onAddFiles: (incoming: File[]) => void;
  onRemoveFile: (index: number) => void;
  onSend: (text: string, files: File[]) => Promise<void>;
  onCancel: () => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const previewUrls = useMemo(() => {
    return files.map((file) =>
      file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
    );
  }, [files]);

  useEffect(() => {
    return () => {
      for (const url of previewUrls) {
        if (url) URL.revokeObjectURL(url);
      }
    };
  }, [previewUrls]);

  const isExpanded = files.length > 0 || text.includes('\n');
  const isReady = !disabled && !submitting && (Boolean(text.trim()) || files.length > 0);

  async function submit() {
    const trimmed = text.trim();
    if ((!trimmed && files.length === 0) || submitting || disabled) return;
    setSubmitting(true);
    try {
      await onSend(trimmed, files);
      setText('');
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
    } catch {
      // Keep draft text and attachments when send fails; parent displays the error.
    } finally {
      setSubmitting(false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'u') {
      e.preventDefault();
      fileInputRef.current?.click();
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const data = e.clipboardData;
    if (!data) return;

    const pastedFiles: File[] = [];
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) pastedFiles.push(f);
      }
    }
    // Fallback for browsers populating only clipboardData.files.
    if (pastedFiles.length === 0 && data.files && data.files.length > 0) {
      pastedFiles.push(...Array.from(data.files));
    }
    if (pastedFiles.length === 0) return;

    const plainText = data.getData('text/plain').trim();
    const isOnlyFilenameEcho =
      Boolean(plainText) &&
      pastedFiles.every((f) => Boolean(f.name) && plainText.includes(f.name)) &&
      plainText.length <= pastedFiles.reduce((acc, f) => acc + f.name.length + 4, 0);
    if (!plainText || isOnlyFilenameEcho) {
      e.preventDefault();
    }
    onAddFiles(pastedFiles);
  }

  return (
    <div className="wc-thread-composer-dock">
      <div
        className={`wc-composer-pill ${isExpanded ? 'is-expanded' : ''} ${dragActive ? 'is-dragover' : ''}`}
      >
        {files.length > 0 && (
          <div className="wc-attach-bar" aria-label="待发送附件">
            {files.map((f, idx) => {
              const thumbUrl = previewUrls[idx];
              const Icon = previewKindIcon(detectFilePreviewKind(f.name));
              return (
                <div key={`${f.name}-${f.size}-${idx}`} className="wc-attach-chip">
                  {thumbUrl ? (
                    <img src={thumbUrl} alt={f.name} className="wc-attach-thumb" />
                  ) : (
                    <span className="wc-attach-icon-box" aria-hidden="true">
                      <Icon size={15} />
                    </span>
                  )}
                  <div className="wc-attach-detail">
                    <span title={f.name}>{f.name}</span>
                    <small>{formatBytes(f.size)}</small>
                  </div>
                  <button
                    type="button"
                    className="wc-attach-x"
                    aria-label={`移除 ${f.name}`}
                    onClick={() => onRemoveFile(idx)}
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div className="wc-composer-row">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              if (picked.length > 0) onAddFiles(picked);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="wc-composer-plus"
            title="上传附件 (⌘U)"
            aria-label="上传附件"
            disabled={disabled}
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip size={16} />
          </button>

          <textarea
            id="thread-composer-input"
            name="prompt"
            ref={textareaRef}
            className="wc-composer-input"
            rows={1}
            disabled={disabled}
            value={text}
            placeholder={placeholder ?? '直接说你想做什么，支持粘贴截图或拖拽文件到此…'}
            style={{ maxHeight: 'min(32dvh, 180px)' }}
            onChange={(e) => {
              setText(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(180, e.target.scrollHeight)}px`;
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />

          {running ? (
            <button
              type="button"
              className="wc-composer-send is-stop"
              title="停止生成"
              aria-label="停止生成"
              onClick={() => void onCancel()}
            >
              <Square size={14} />
            </button>
          ) : (
            <button
              type="button"
              className={`wc-composer-send ${isReady ? 'is-ready' : ''}`}
              title="发送"
              aria-label="发送"
              disabled={!isReady}
              onClick={() => void submit()}
            >
              <ArrowUp size={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
