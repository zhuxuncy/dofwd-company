import {
  ArrowRight,
  CheckCircle2,
  Cpu,
  FolderKanban,
  Megaphone,
  Package,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  apiRequest,
  apiUploadBinary,
  type CampaignRecord,
  type ControlSnapshot,
  type EnterpriseModelDefaultsResponse,
  type EnterpriseSummary,
  type MarketingAnalyticsResponse,
  type ProductProfileRecord,
} from '../../api/client';
import { CompanyEmblem } from '../../components/BrandMarks';
import { useToast } from '../../components/ToastProvider';
import { getVisibleCompanySections, hasPermission } from '../../lib/permissions';
import { TEMPLATE_INFO } from '../../lib/roleCatalog';

const ALLOWED_LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

export function OverviewTab({
  enterprise,
  snapshot,
  currentUserId,
  modelsRevision = 0,
  onRefresh,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
  currentUserId?: string;
  modelsRevision?: number;
  onRefresh?: () => Promise<void>;
}) {
  const { notify } = useToast();
  const logoInputRef = useRef<HTMLInputElement>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const [profile, setProfile] = useState<ProductProfileRecord | null>(null);
  const [modelReady, setModelReady] = useState<boolean>(false);
  const [analytics, setAnalytics] = useState<MarketingAnalyticsResponse | null>(null);
  const [todoCounts, setTodoCounts] = useState({ assigned: 0, review: 0, reassign: 0 });
  const [overviewLoaded, setOverviewLoaded] = useState<boolean>(false);

  const visible = getVisibleCompanySections(enterprise);
  const canViewAnalytics = hasPermission(enterprise, 'analytics:view');
  const canManage = enterprise.role === 'owner' || enterprise.role === 'admin';
  const draftCount = snapshot.bindings.filter((b) => b.status === 'draft').length;
  const activeCount = snapshot.dutyCoverage.filter((d) => d.status === 'active').length;
  const info = TEMPLATE_INFO[enterprise.template];
  const base = `/app/c/${enterprise.id}`;

  async function loadOverviewData() {
    const [profRes, defRes, anaRes, campRes] = await Promise.allSettled([
      apiRequest<{ profile: ProductProfileRecord | null }>(`/api/enterprises/${enterprise.id}/product-profile`),
      apiRequest<EnterpriseModelDefaultsResponse>(`/api/enterprises/${enterprise.id}/models/defaults`),
      canViewAnalytics
        ? apiRequest<MarketingAnalyticsResponse>(`/api/enterprises/${enterprise.id}/marketing/analytics`)
        : Promise.resolve(null),
      apiRequest<{ campaigns: CampaignRecord[] }>(`/api/enterprises/${enterprise.id}/campaigns`),
    ]);
    if (profRes.status === 'fulfilled') setProfile(profRes.value.profile);
    if (defRes.status === 'fulfilled') setModelReady(Boolean(defRes.value.effective.chat));
    if (anaRes.status === 'fulfilled' && anaRes.value) setAnalytics(anaRes.value);
    if (campRes.status === 'fulfilled') {
      const list = campRes.value.campaigns;
      setTodoCounts({
        assigned: currentUserId ? list.filter((c) => c.assigneeUserId === currentUserId).length : 0,
        review: currentUserId ? list.filter((c) => c.reviewerUserId === currentUserId).length : 0,
        reassign: list.filter((c) => Boolean(c.assignmentAlert)).length,
      });
    }
    setOverviewLoaded(true);
  }

  useEffect(() => {
    void loadOverviewData();
  }, [enterprise.id, snapshot.revision, modelsRevision]);

  async function handleLogoUpload(file: File | null) {
    if (!file) return;
    if (!ALLOWED_LOGO_TYPES.has(file.type)) {
      notify('仅支持上传 PNG、JPG 或 WebP 格式的 Logo 图片', 'error');
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      notify('Logo 图片大小不能超过 2MB', 'error');
      return;
    }
    setLogoBusy(true);
    try {
      await apiUploadBinary(`/api/enterprises/${enterprise.id}/logo`, file);
      await onRefresh?.();
      notify('公司 Logo 已更新', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Logo 上传失败', 'error');
    } finally {
      setLogoBusy(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  }

  async function handleLogoReset() {
    setLogoBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/logo`, { method: 'DELETE' });
      await onRefresh?.();
      notify('已恢复默认 Logo', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '恢复默认 Logo 失败', 'error');
    } finally {
      setLogoBusy(false);
    }
  }

  async function handleActivateTeam() {
    setActionBusy(true);
    try {
      await apiRequest<{ activatedCount: number }>(
        `/api/enterprises/${enterprise.id}/control/activate-recommended`,
        { method: 'POST', body: '{}' },
      );
      await onRefresh?.();
      notify('已启用标配 AI 员工团队', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '启用团队失败', 'error');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleLoadAirumoPreset() {
    setActionBusy(true);
    try {
      const res = await apiRequest<{ profile: ProductProfileRecord; seededEvidenceCount: number }>(
        `/api/enterprises/${enterprise.id}/product-profile/preset`,
        { method: 'POST', body: JSON.stringify({ preset: 'airumo' }) },
      );
      setProfile(res.profile);
      notify(`已载入 AIRumo 官网档案（补充 ${res.seededEvidenceCount} 条产品事实依据）`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '载入预设档案失败', 'error');
    } finally {
      setActionBusy(false);
    }
  }

  const teamReady = draftCount === 0 && activeCount > 0;
  const profileReady = Boolean(profile?.productName);
  const campaignReady = (analytics?.summary.totalCampaigns ?? 0) > 0;

  const steps = [
    {
      key: 'team',
      title: '1. AI 员工团队就绪',
      done: teamReady,
      desc: teamReady
        ? '5 位标配 AI 员工已就绪，可直接执行选题、写稿、配图与复盘。'
        : '标配 AI 员工团队尚未激活，点击即可一键就绪。',
      action: teamReady ? (
        <Link to={`${base}/governance-hub`} className="ui-btn ui-btn-sm ui-btn-ghost">查看团队</Link>
      ) : (
        <button
          type="button"
          className="ui-btn ui-btn-sm ui-btn-primary"
          disabled={actionBusy || !canManage}
          onClick={() => void handleActivateTeam()}
        >
          一键启用团队
        </button>
      ),
    },
    {
      key: 'model',
      title: '2. 大模型通道就绪',
      done: modelReady,
      desc: modelReady
        ? '已检测到本公司 6 用途模型池默认对话模型，全员可直接调用。'
        : '本公司尚未配置可用对话模型（可添加零费用合成模拟或使用平台共享模型）。',
      action: (
        <Link
          to={`${base}/models`}
          className={modelReady ? 'ui-btn ui-btn-sm ui-btn-ghost' : 'ui-btn ui-btn-sm ui-btn-primary'}
        >
          {modelReady ? '查看模型池' : '去配置公司模型'}
        </Link>
      ),
    },
    {
      key: 'product',
      title: '3. 产品档案就绪',
      done: profileReady,
      desc: profileReady
        ? `当前推广产品：${profile!.productName}${profile!.websiteUrl ? `（${profile!.websiteUrl}）` : ''}`
        : '完善定位、卖点与官网链接，让 AI 输出不跑偏。',
      action: profileReady ? (
        <Link to={`${base}/product`} className="ui-btn ui-btn-sm ui-btn-ghost">编辑档案</Link>
      ) : (
        <div className="row" style={{ gap: 6 }}>
          <Link to={`${base}/product`} className="ui-btn ui-btn-sm">去填写</Link>
          {canManage && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={actionBusy}
              onClick={() => void handleLoadAirumoPreset()}
            >
              载入 AIRumo
            </button>
          )}
        </div>
      ),
    },
    {
      key: 'campaign',
      title: '4. 发起推广内容',
      done: campaignReady,
      desc: campaignReady
        ? `已创建 ${analytics!.summary.totalCampaigns} 条内容，已发布 ${analytics!.summary.publishedCampaigns} 条。`
        : '用 AI 灵感选题一键生成小红书、知乎、短视频脚本或落地页。',
      action: (
        <Link to={`${base}/campaigns`} className={campaignReady ? 'ui-btn ui-btn-sm ui-btn-ghost' : 'ui-btn ui-btn-sm ui-btn-primary'}>
          {campaignReady ? '进入推广' : '去生成首稿'}
        </Link>
      ),
    },
  ];

  const firstPendingIndex = steps.findIndex((s) => !s.done);
  const summary = analytics?.summary;

  return (
    <div className="stack-lg">
      <div className="co-hero-row" style={{ alignItems: 'center' }}>
        <div className="row" style={{ gap: 14, minWidth: 0 }}>
          <CompanyEmblem template={enterprise.template} size={52} logoUrl={enterprise.logoUrl} />
          <div style={{ minWidth: 0 }}>
            <h1 className="co-hero-title">{enterprise.name}</h1>
            <p className="co-hero-sub">
              {profile?.productName ? `当前推广：${profile.productName}` : info?.title ?? 'AI 营销推广公司'} · 网址标识{' '}
              <span className="mono">{enterprise.slug}</span>
            </p>
            {canManage && (
              <div className="row" style={{ gap: 6, marginTop: 8 }}>
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  hidden
                  onChange={(e) => void handleLogoUpload(e.target.files?.[0] ?? null)}
                />
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  disabled={logoBusy}
                  onClick={() => logoInputRef.current?.click()}
                >
                  <Upload size={12} /> {logoBusy ? '处理中…' : '更换 Logo'}
                </button>
                {enterprise.logoUrl && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    disabled={logoBusy}
                    onClick={() => void handleLogoReset()}
                  >
                    <RotateCcw size={12} /> 恢复默认
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        <Link to={`${base}/campaigns`} className="ui-btn ui-btn-primary">
          <Sparkles size={14} /> 去策划推广内容
        </Link>
      </div>

      <div className="ui-card stack" style={{ gap: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>开张与运营 4 步进度</h2>
          {!overviewLoaded ? (
            <span className="ui-badge badge-muted">检查状态中…</span>
          ) : firstPendingIndex === -1 ? (
            <span className="ui-badge badge-active">已全部就绪</span>
          ) : (
            <span className="ui-badge badge-brand">下一步：第 {firstPendingIndex + 1} 步</span>
          )}
        </div>
        {!overviewLoaded ? (
          <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>正在核验团队、模型与产品档案状态…</p>
        ) : (
        <div className="studio-checklist">
          {steps.map((step, idx) => {
            const isNext = idx === firstPendingIndex;
            return (
              <div
                key={step.key}
                className={`studio-step-card ${step.done ? 'is-done' : ''} ${isNext ? 'is-next' : ''}`}
              >
                <div className="studio-step-head">
                  <strong style={{ fontSize: 'var(--text-support)' }}>{step.title}</strong>
                  {step.done && <CheckCircle2 size={16} style={{ color: 'var(--brand-accent)', flex: 'none' }} />}
                </div>
                <span className="muted" style={{ fontSize: 'var(--text-caption)', lineHeight: 1.5, flex: 1 }}>
                  {step.desc}
                </span>
                <div style={{ paddingTop: 2 }}>{step.action}</div>
              </div>
            );
          })}
        </div>
        )}
      </div>

      <div className="ui-card stack" style={{ gap: 12 }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>我的待办</h2>
          <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
            按指派归属精准汇总，点击直达对应推广清单
          </span>
        </div>
        <div className="grid-3" style={{ gap: 10 }}>
          <Link
            to={`${base}/campaigns?scope=assigned_to_me`}
            className="ui-card-subtle stack"
            style={{ gap: 4, textDecoration: 'none', color: 'inherit', padding: '12px 14px' }}
          >
            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>我跟进的</span>
            <strong style={{ fontSize: 'var(--text-title)' }}>{todoCounts.assigned}</strong>
            <span className="muted" style={{ fontSize: 11 }}>负责产稿、配图、外发与回填</span>
          </Link>
          <Link
            to={`${base}/campaigns?scope=review_by_me`}
            className="ui-card-subtle stack"
            style={{ gap: 4, textDecoration: 'none', color: 'inherit', padding: '12px 14px' }}
          >
            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>待我审校的</span>
            <strong style={{ fontSize: 'var(--text-title)' }}>{todoCounts.review}</strong>
            <span className="muted" style={{ fontSize: 11 }}>核对溯源依据并拍板放行</span>
          </Link>
          <Link
            to={`${base}/campaigns?scope=needs_reassign`}
            className="ui-card-subtle stack"
            style={{
              gap: 4,
              textDecoration: 'none',
              color: 'inherit',
              padding: '12px 14px',
              borderColor: todoCounts.reassign > 0 ? 'var(--status-danger)' : undefined,
            }}
          >
            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>待重派</span>
            <strong style={{ fontSize: 'var(--text-title)', color: todoCounts.reassign > 0 ? 'var(--status-danger)' : undefined }}>
              {todoCounts.reassign}
            </strong>
            <span className="muted" style={{ fontSize: 11 }}>原成员撤权/移出待负责人重派</span>
          </Link>
        </div>
      </div>

      <div className="metric-strip">
        <div className="metric-cell">
          <span className="metric-label">已发布内容</span>
          <span className="metric-value">{summary?.publishedCampaigns ?? 0}</span>
          <span className="metric-hint">累计创建 {summary?.totalCampaigns ?? 0} 条</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">累计曝光</span>
          <span className="metric-value">{summary?.totalViews ?? 0}</span>
          <span className="metric-hint">互动 {summary?.totalInteractions ?? 0}</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">官网导流点击</span>
          <span className="metric-value">{summary?.totalCtaClicks ?? 0}</span>
          <span className="metric-hint">含落地页 CTA 与外链回填</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">留资线索数</span>
          <span className="metric-value">{summary?.totalConversions ?? 0}</span>
          <span className="metric-hint">点击转化率 {summary?.clickToLeadRate ?? 0}%</span>
        </div>
      </div>

      <div className="grid-2" style={{ gap: 12 }}>
        {(visible.campaigns || visible.analytics) && (
          <Link to={`${base}/campaigns`} className="ui-card stack" style={{ gap: 6, textDecoration: 'none', color: 'inherit' }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="row-nowrap" style={{ gap: 8, fontWeight: 600 }}>
                <Megaphone size={16} style={{ color: 'var(--brand-primary)' }} />
                推广与渠道
              </span>
              <ArrowRight size={14} className="muted" />
            </div>
            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
              内容审稿发布、5 大创作者渠道同步，以及推广复盘与 CNY/USD 成本。
            </span>
          </Link>
        )}

        {visible.product && (
          <Link to={`${base}/product`} className="ui-card stack" style={{ gap: 6, textDecoration: 'none', color: 'inherit' }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="row-nowrap" style={{ gap: 8, fontWeight: 600 }}>
                <Package size={16} style={{ color: 'var(--brand-primary)' }} />
                知识与产品
              </span>
              <ArrowRight size={14} className="muted" />
            </div>
            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
              维护官网、经营原则、真实证据、行业知识库与经验记忆体。
            </span>
          </Link>
        )}

        {visible.spaces && (
          <Link to={`${base}/spaces`} className="ui-card stack" style={{ gap: 6, textDecoration: 'none', color: 'inherit' }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="row-nowrap" style={{ gap: 8, fontWeight: 600 }}>
                <FolderKanban size={16} style={{ color: 'var(--brand-primary)' }} />
                文件与草稿
              </span>
              <ArrowRight size={14} className="muted" />
            </div>
            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
              每位真人与 AI 员工拥有独立工作空间，默认私有，支持定向共享与一键引用到推广发布。
            </span>
          </Link>
        )}

        {visible.governanceHub && (
          <Link to={`${base}/governance-hub`} className="ui-card stack" style={{ gap: 6, textDecoration: 'none', color: 'inherit' }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="row-nowrap" style={{ gap: 8, fontWeight: 600 }}>
                <ShieldCheck size={16} style={{ color: 'var(--brand-primary)' }} />
                团队与治理
              </span>
              <ArrowRight size={14} className="muted" />
            </div>
            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
              管理真实成员与 10 项权限、标配 AI 员工、推广预算与审计日志。
            </span>
          </Link>
        )}
      </div>

      {overviewLoaded && !modelReady && (
        <div className="studio-mini-alert row" style={{ justifyContent: 'space-between', gap: 10 }}>
          <span className="row-nowrap" style={{ gap: 6 }}>
            <Cpu size={14} /> 提示：配置公司级 6 用途模型池后，全体成员即可直接调用 AI 选题、写稿与配图能力。
          </span>
          <Link to={`${base}/models`} className="ui-btn ui-btn-sm ui-btn-ghost">
            前往公司模型
          </Link>
        </div>
      )}
    </div>
  );
}
