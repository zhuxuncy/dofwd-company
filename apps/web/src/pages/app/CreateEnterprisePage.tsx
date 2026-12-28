import { ArrowRight, RefreshCw, RotateCcw, ShieldCheck, Sparkles, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { apiRequest, apiUploadBinary } from '../../api/client';
import { COMPANY_COVER_MAP, CompanyEmblem } from '../../components/BrandMarks';
import { useToast } from '../../components/ToastProvider';
import { generateCompanySlug, TEMPLATE_INFO } from '../../lib/roleCatalog';

const PRIMARY_TEMPLATE = 'robot-marketing' as const;
const CAPABILITY_TAGS = ['5 位 AI 员工', '内容与配图', '双人复核', '成本核算'] as const;
const ALLOWED_LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

export function CreateEnterprisePage({
  onCreated,
}: {
  onCreated: (enterpriseId: string) => Promise<void>;
}) {
  const { notify } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const info = TEMPLATE_INFO[PRIMARY_TEMPLATE]!;

  const [name, setName] = useState('');
  const [slug, setSlug] = useState(() => generateCompanySlug('', PRIMARY_TEMPLATE));
  const [slugTouched, setSlugTouched] = useState(false);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);
  const [autoActivateTeam, setAutoActivateTeam] = useState(true);
  const [loadAirumoPreset, setLoadAirumoPreset] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!slugTouched) {
      setSlug(generateCompanySlug(name, PRIMARY_TEMPLATE));
    }
  }, [name, slugTouched]);

  useEffect(() => {
    return () => {
      if (logoPreviewUrl) URL.revokeObjectURL(logoPreviewUrl);
    };
  }, [logoPreviewUrl]);

  function regenerateSlug() {
    setSlugTouched(false);
    setSlug(generateCompanySlug(name, PRIMARY_TEMPLATE));
  }

  function handleSelectLogo(file: File | null) {
    if (!file) return;
    if (!ALLOWED_LOGO_TYPES.has(file.type)) {
      setError('仅支持上传 PNG、JPG 或 WebP 格式的 Logo 图片');
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setError('Logo 图片大小不能超过 2MB');
      return;
    }
    setError('');
    if (logoPreviewUrl) URL.revokeObjectURL(logoPreviewUrl);
    setLogoFile(file);
    setLogoPreviewUrl(URL.createObjectURL(file));
  }

  function clearLogo() {
    if (logoPreviewUrl) URL.revokeObjectURL(logoPreviewUrl);
    setLogoFile(null);
    setLogoPreviewUrl(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await apiRequest<{ enterprise: { id: string } }>('/api/enterprises', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          slug: slug.trim().toLowerCase(),
          template: PRIMARY_TEMPLATE,
          autoActivateTeam,
          productPreset: loadAirumoPreset ? 'airumo' : 'none',
        }),
      });
      if (logoFile) {
        try {
          await apiUploadBinary(`/api/enterprises/${res.enterprise.id}/logo`, logoFile);
        } catch (uploadErr) {
          notify(
            `公司已创建，但 Logo 上传失败（已使用默认 Logo）：${uploadErr instanceof Error ? uploadErr.message : '未知错误'}`,
            'error',
          );
        }
      }
      notify(
        autoActivateTeam
          ? 'AI 营销推广公司已就绪，标配 AI 员工团队已自动上岗'
          : 'AI 营销推广公司已创办，可进入工作台一键启用 AI 员工团队',
        'success',
      );
      await onCreated(res.enterprise.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创办 AI 公司失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="create-company-page stack-lg" onSubmit={handleSubmit}>
      <div className="stack" style={{ gap: 6 }}>
        <h1 className="co-hero-title">创办新 AI 公司</h1>
        <p className="co-hero-sub">
          打造「固定营销流程 + 可替换产品档案」的 AI 推广团队。创建后即可直接规划选题、生成多渠道成稿、上线落地页并复盘转化数据。
        </p>
      </div>

      {error && <div className="alert-box alert-error">{error}</div>}

      <div className="ui-card stack-lg">
        <div className="stack" style={{ gap: 10 }}>
          <strong style={{ fontSize: 'var(--text-reading)' }}>1. 标准 AI 公司形态</strong>
          <div className="grid-2">
            <div className="tpl-card hub-tpl-card selected" aria-current="true">
              <div className="hub-tpl-cover">
                <img src={COMPANY_COVER_MAP[PRIMARY_TEMPLATE]} alt="" />
              </div>
              <div className="hub-tpl-body">
                <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
                  <span className="row" style={{ gap: 8 }}>
                    <CompanyEmblem template={PRIMARY_TEMPLATE} size={28} />
                    <strong style={{ fontSize: 'var(--text-reading)' }}>{info.title}</strong>
                  </span>
                  <span className="ui-badge badge-brand">{info.badge}</span>
                </div>
                <span className="secondary" style={{ fontSize: 'var(--text-support)', lineHeight: 1.55 }}>
                  {info.summary}
                </span>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap', paddingTop: 2 }}>
                  {CAPABILITY_TAGS.map((tag) => (
                    <span key={tag} className="ui-badge badge-muted">
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="hub-tpl-upcoming" aria-disabled="true">
              <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
                <span className="row" style={{ gap: 8 }}>
                  <span className="hub-create-icon" style={{ width: 30, height: 30, borderRadius: 9 }}>
                    <Sparkles size={15} />
                  </span>
                  <strong style={{ fontSize: 'var(--text-reading)' }}>更多行业形态</strong>
                </span>
                <span className="ui-badge badge-muted">即将上线</span>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 'var(--text-support)', lineHeight: 1.55 }}>
                平台后续将陆续开放「软件研发与交付公司」「客户服务与运营中心」等标准 AI 公司形态，敬请期待。
              </p>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 'auto' }}>
                <span className="ui-badge badge-muted">研发与交付</span>
                <span className="ui-badge badge-muted">客服与运营</span>
              </div>
            </div>
          </div>
        </div>

        <div className="stack" style={{ gap: 14, borderTop: '1px solid var(--border-subtle)', paddingTop: 18 }}>
          <strong style={{ fontSize: 'var(--text-reading)' }}>2. 填写基础信息</strong>

          <div className="ui-card-subtle row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
            <CompanyEmblem template={PRIMARY_TEMPLATE} size={52} logoUrl={logoPreviewUrl} />
            <div className="stack" style={{ gap: 4, flex: '1 1 200px', minWidth: 0 }}>
              <strong style={{ fontSize: 'var(--text-body)' }}>公司 Logo（可选）</strong>
              <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                {logoFile
                  ? `已选择：${logoFile.name}`
                  : '未上传时自动使用默认徽标。支持 PNG / JPG / WebP，最大 2MB，建议正方形。'}
              </span>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={(e) => handleSelectLogo(e.target.files?.[0] ?? null)}
            />
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="ui-btn ui-btn-sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={13} /> {logoFile ? '重新选择' : '上传自定义 Logo'}
              </button>
              {logoFile && (
                <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={clearLogo}>
                  <RotateCcw size={13} /> 恢复默认
                </button>
              )}
            </div>
          </div>

          <div className="grid-2">
            <label className="ui-label">
              公司名称
              <input
                className="ui-input"
                required
                placeholder="例如：智能硬件营销部 / 品牌增长中心"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>

            <div className="stack" style={{ gap: 6 }}>
              <label className="ui-label">
                公司网址标识（用于对外公开落地页）
                <div className="row-nowrap" style={{ gap: 8 }}>
                  <input
                    className="ui-input mono"
                    required
                    placeholder="mkt-team"
                    value={slug}
                    onChange={(e) => {
                      setSlugTouched(true);
                      setSlug(e.target.value.toLowerCase());
                    }}
                  />
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    title="重新生成网址标识"
                    onClick={regenerateSlug}
                    style={{ flex: 'none' }}
                  >
                    <RefreshCw size={14} /> 换一个
                  </button>
                </div>
              </label>
              <span className="muted mono" style={{ fontSize: 'var(--text-mini)', wordBreak: 'break-all' }}>
                对外推广页链接示例：/p/{slug || 'mkt-team'}/活动名
              </span>
            </div>
          </div>

          <div className="grid-2">
            <label className="create-check-card">
              <input
                type="checkbox"
                checked={autoActivateTeam}
                onChange={(e) => setAutoActivateTeam(e.target.checked)}
              />
              <div className="stack" style={{ gap: 2 }}>
                <strong style={{ fontSize: 'var(--text-support)' }}>创办后立即启用标配 AI 员工团队（推荐）</strong>
                <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                  进入工作台即可直接生成内容与发布落地页；如需手动审批草案也可取消勾选。
                </span>
              </div>
            </label>

            <label className="create-check-card">
              <input
                type="checkbox"
                checked={loadAirumoPreset}
                onChange={(e) => setLoadAirumoPreset(e.target.checked)}
              />
              <div className="stack" style={{ gap: 2 }}>
                <strong style={{ fontSize: 'var(--text-support)' }}>载入 AIRumo 标杆产品档案（airumo.cn/zh/）</strong>
                <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                  预填定位、目标人群、卖点与 3 条可核验产品依据；之后随时可改写成其他产品。
                </span>
              </div>
            </label>
          </div>
        </div>

        <div className="row" style={{ justifyContent: 'space-between', borderTop: '1px solid var(--border-subtle)', paddingTop: 16 }}>
          <span className="muted row-nowrap" style={{ fontSize: 'var(--text-caption)', gap: 6 }}>
            <ShieldCheck size={14} /> 数据与权限按 AI 公司严格隔离
          </span>
          <div className="row" style={{ gap: 8 }}>
            <Link to="/app" className="ui-btn ui-btn-sm">
              取消
            </Link>
            <button type="submit" className="ui-btn ui-btn-primary" disabled={busy}>
              {busy ? '创办中…' : '立即创办并进入工作台'} <ArrowRight size={15} />
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
