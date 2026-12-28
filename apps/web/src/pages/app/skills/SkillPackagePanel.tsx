import { Download, FileCode2, FileText, FolderOpen, ShieldAlert, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  apiRequest,
  type SkillDefinition,
  type SkillFileCategory,
  type SkillPackageFile,
} from '../../../api/client';
import { AppSelect } from '../../../components/AppSelect';
import { ConfirmModal } from '../../../components/ConfirmModal';
import { useToast } from '../../../components/ToastProvider';

const CATEGORY_LABELS: Record<SkillFileCategory, { dir: string; label: string }> = {
  reference: { dir: 'references/', label: '参考资料' },
  template: { dir: 'templates/', label: '模板文件' },
  script: { dir: 'scripts/', label: '脚本文件' },
};

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  return `${(size / 1024).toFixed(1)} KB`;
}

export function SkillPackagePanel({
  enterpriseId,
  skill,
  canManage,
  onChanged,
}: {
  enterpriseId: string;
  skill: SkillDefinition;
  canManage: boolean;
  onChanged: () => Promise<void>;
}) {
  const { notify } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadCategory, setUploadCategory] = useState<SkillFileCategory>('reference');
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<{ file: SkillPackageFile; content: string } | null>(null);
  const [loadingPreviewId, setLoadingPreviewId] = useState<string | null>(null);
  const [deleteFileTarget, setDeleteFileTarget] = useState<SkillPackageFile | null>(null);

  const grouped: Record<SkillFileCategory, SkillPackageFile[]> = {
    reference: skill.files.filter((f) => f.category === 'reference'),
    template: skill.files.filter((f) => f.category === 'template'),
    script: skill.files.filter((f) => f.category === 'script'),
  };

  async function handlePreviewFile(file: SkillPackageFile) {
    if (preview?.file.id === file.id) {
      setPreview(null);
      return;
    }
    setLoadingPreviewId(file.id);
    try {
      const url =
        skill.source === 'platform'
          ? `/api/enterprises/${enterpriseId}/skills/official/${encodeURIComponent(skill.skillKey)}/files?path=${encodeURIComponent(file.relativePath)}`
          : `/api/enterprises/${enterpriseId}/skills/custom/${skill.id}/files/${file.id}`;
      const res = await apiRequest<{ file: SkillPackageFile; content: string }>(url);
      setPreview(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : '读取文件内容失败', 'error');
    } finally {
      setLoadingPreviewId(null);
    }
  }

  async function handleUploadFile(fileObj: File) {
    setUploading(true);
    try {
      const res = await fetch(
        `/api/enterprises/${enterpriseId}/skills/custom/${skill.id}/files`,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            'content-type': 'application/octet-stream',
            'x-file-category': uploadCategory,
            'x-file-name': encodeURIComponent(fileObj.name),
            'x-file-mime': fileObj.type || 'text/plain',
          },
          body: await fileObj.arrayBuffer(),
        },
      );
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(payload?.error?.message || `上传失败（HTTP ${res.status}）`);
      }
      notify(`已上传到 ${CATEGORY_LABELS[uploadCategory].dir}${fileObj.name}`, 'success');
      await onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : '上传附件失败', 'error');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  const exportUrl = `/api/enterprises/${enterpriseId}/skills/${encodeURIComponent(skill.skillKey)}/export.zip`;

  return (
    <div
      className="ui-card-subtle stack"
      style={{ gap: 10, padding: 12, marginTop: 4, border: '1px solid var(--border-subtle)' }}
    >
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <span className="row-nowrap" style={{ gap: 6, fontSize: 12, fontWeight: 600 }}>
          <FolderOpen size={13} style={{ color: 'var(--brand-primary)' }} />
          标准技能包结构
        </span>
        <a
          href={exportUrl}
          className="ui-btn ui-btn-sm ui-btn-ghost"
          download
          style={{ textDecoration: 'none' }}
        >
          <Download size={12} /> 导出 .zip
        </a>
      </div>

      {/* SKILL.md */}
      <div className="stack" style={{ gap: 4 }}>
        <div className="row-nowrap" style={{ gap: 6, fontSize: 12, fontWeight: 600 }}>
          <FileText size={12} /> SKILL.md（必需）
        </div>
        <pre
          className="mono"
          style={{
            margin: 0,
            padding: 10,
            borderRadius: 8,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
            fontSize: 11,
            lineHeight: 1.5,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            maxHeight: 220,
            overflowY: 'auto',
          }}
        >
          {skill.skillMd}
        </pre>
      </div>

      {/* Sub-directories */}
      {(['reference', 'template', 'script'] as SkillFileCategory[]).map((cat) => {
        const list = grouped[cat];
        const meta = CATEGORY_LABELS[cat];
        return (
          <div key={cat} className="stack" style={{ gap: 4 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <span className="row-nowrap" style={{ gap: 6, fontSize: 12, fontWeight: 600 }}>
                {cat === 'script' ? <FileCode2 size={12} /> : <FileText size={12} />}
                <span className="mono">{meta.dir}</span>
                <span className="muted" style={{ fontWeight: 400 }}>
                  {meta.label}（{list.length}）
                </span>
              </span>
              {cat === 'script' && list.length > 0 && (
                <span className="ui-badge badge-draft" style={{ gap: 4 }}>
                  <ShieldAlert size={11} /> 仅托管展示 · 禁止自动执行
                </span>
              )}
            </div>

            {list.length === 0 ? (
              <div className="muted" style={{ fontSize: 11, paddingLeft: 18 }}>
                暂无文件
              </div>
            ) : (
              <div className="stack" style={{ gap: 4 }}>
                {list.map((file) => (
                  <div
                    key={file.id}
                    className="ui-card row"
                    style={{
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 6,
                      padding: '6px 10px',
                      fontSize: 12,
                    }}
                  >
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-ghost mono"
                      style={{ padding: '2px 6px', height: 'auto', textAlign: 'left' }}
                      onClick={() => void handlePreviewFile(file)}
                    >
                      {loadingPreviewId === file.id ? '读取中…' : file.relativePath}
                    </button>
                    <div className="row-nowrap" style={{ gap: 6 }}>
                      <span className="muted" style={{ fontSize: 11 }}>
                        {formatBytes(file.sizeBytes)}
                      </span>
                      {file.category === 'script' && (
                        <span className="ui-badge badge-muted" style={{ fontSize: 10 }}>
                          {file.executionPolicy === 'disabled_untrusted' ? '未授权执行' : '官方白名单'}
                        </span>
                      )}
                      {skill.source === 'custom' && canManage && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-danger"
                          aria-label={`删除附件 ${file.relativePath}`}
                          onClick={() => setDeleteFileTarget(file)}
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {/* File Preview */}
      {preview && (
        <div className="stack" style={{ gap: 4 }}>
          <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
            <span className="mono" style={{ fontSize: 11, fontWeight: 600 }}>
              预览：{preview.file.relativePath}
            </span>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              onClick={() => setPreview(null)}
            >
              收起预览
            </button>
          </div>
          <pre
            className="mono"
            style={{
              margin: 0,
              padding: 10,
              borderRadius: 8,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              fontSize: 11,
              lineHeight: 1.5,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: 240,
              overflowY: 'auto',
            }}
          >
            {preview.content}
          </pre>
        </div>
      )}

      {/* Upload row for custom skills */}
      {skill.source === 'custom' && canManage && (
        <div
          className="row"
          style={{
            gap: 8,
            flexWrap: 'wrap',
            paddingTop: 6,
            borderTop: '1px dashed var(--border-subtle)',
          }}
        >
          <AppSelect
            size="sm"
            aria-label="上传目标目录"
            style={{ width: 'auto', minWidth: 165 }}
            value={uploadCategory}
            onChange={(v) => setUploadCategory(v as SkillFileCategory)}
            options={[
              { value: 'reference', label: 'references/（参考资料）' },
              { value: 'template', label: 'templates/（模板文件）' },
              { value: 'script', label: 'scripts/（仅托管不执行）' },
            ]}
          />
          <input
            ref={fileInputRef}
            type="file"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUploadFile(f);
            }}
          />
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-secondary"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={12} /> {uploading ? '上传中…' : '上传附件'}
          </button>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteFileTarget)}
        title="删除技能包附件"
        description={`确定删除「${deleteFileTarget?.relativePath ?? ''}」吗？文件将从对象存储中同步清理。`}
        defaultReason="附件已过期，清理移除"
        confirmText="确认删除"
        danger
        onClose={() => setDeleteFileTarget(null)}
        onConfirm={async () => {
          if (!deleteFileTarget) return;
          await apiRequest(
            `/api/enterprises/${enterpriseId}/skills/custom/${skill.id}/files/${deleteFileTarget.id}`,
            { method: 'DELETE' },
          );
          if (preview?.file.id === deleteFileTarget.id) setPreview(null);
          notify('技能包附件已删除', 'success');
          await onChanged();
        }}
      />
    </div>
  );
}
