import {
  AlertTriangle,
  ArrowRight,
  Building2,
  FolderKanban,
  Mail,
  Megaphone,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  apiRequest,
  type EnterpriseSummary,
  type PersonalInvitationRecord,
} from '../../api/client';
import { COMPANY_COVER_MAP, CompanyEmblem, HUB_HERO_AMBIENT } from '../../components/BrandMarks';
import { useToast } from '../../components/ToastProvider';
import { PERMISSION_LABELS } from '../../lib/permissions';
import { TEMPLATE_INFO } from '../../lib/roleCatalog';

type StatusFilter = 'all' | 'pending' | 'healthy';

const PRIMARY_TEMPLATE = 'robot-marketing' as const;

const FILTER_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'pending', label: '待我拍板' },
  { value: 'healthy', label: '运行正常' },
];

export function EnterprisesHubPage({
  enterprises,
  onRefresh,
}: {
  enterprises: EnterpriseSummary[];
  onRefresh?: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const { notify } = useToast();
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');
  const [invitations, setInvitations] = useState<PersonalInvitationRecord[]>([]);
  const [invBusyId, setInvBusyId] = useState<string | null>(null);

  const primaryInfo = TEMPLATE_INFO[PRIMARY_TEMPLATE]!;

  useEffect(() => {
    let active = true;
    apiRequest<{ invitations: PersonalInvitationRecord[] }>('/api/personal/invitations')
      .then((res) => {
        if (active) setInvitations(res.invitations ?? []);
      })
      .catch(() => {
        if (active) setInvitations([]);
      });
    return () => {
      active = false;
    };
  }, []);

  async function respondInvitation(inviteId: string, action: 'accept' | 'decline') {
    setInvBusyId(inviteId);
    try {
      const res = await apiRequest<{ enterpriseId: string; status: string }>(
        `/api/personal/invitations/${inviteId}/${action}`,
        { method: 'POST', body: '{}' },
      );
      setInvitations((prev) => prev.filter((item) => item.id !== inviteId));
      if (action === 'accept') {
        notify('已接受邀请并加入该公司', 'success');
        await onRefresh?.();
        navigate(`/app/c/${res.enterpriseId}/operating`);
      } else {
        notify('已拒绝该邀请', 'info');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '处理邀请失败', 'error');
    } finally {
      setInvBusyId(null);
    }
  }

  const totals = useMemo(() => {
    return enterprises.reduce(
      (acc, ent) => {
        const s = ent.stats;
        acc.projects += s?.projectCount ?? 0;
        acc.campaigns += s?.campaignCount ?? 0;
        acc.pending += (s?.pendingDraftCount ?? 0) + (s?.activeStopCount ?? 0);
        acc.stops += s?.activeStopCount ?? 0;
        return acc;
      },
      { projects: 0, campaigns: 0, pending: 0, stops: 0 },
    );
  }, [enterprises]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return enterprises.filter((ent) => {
      const pending = (ent.stats?.pendingDraftCount ?? 0) + (ent.stats?.activeStopCount ?? 0);
      if (filter === 'pending' && pending === 0) return false;
      if (filter === 'healthy' && pending > 0) return false;
      if (keyword && !ent.name.toLowerCase().includes(keyword)) return false;
      return true;
    });
  }, [enterprises, filter, query]);

  const hasActiveFilter = filter !== 'all' || query.trim() !== '';

  return (
    <div className="hub-container">
      {invitations.length > 0 && (
        <section className="ui-card stack" style={{ gap: 10, borderColor: 'var(--brand-primary)' }}>
          <div className="row" style={{ gap: 8 }}>
            <Mail size={16} style={{ color: 'var(--brand-primary)' }} />
            <strong style={{ fontSize: 'var(--text-section)' }}>待处理的公司邀请（{invitations.length}）</strong>
          </div>
          {invitations.map((inv) => (
            <div
              key={inv.id}
              className="ui-card-subtle row"
              style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}
            >
              <div className="stack" style={{ gap: 4 }}>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <strong>{inv.enterpriseName}</strong>
                  <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                    {inv.inviterName} 邀请你加入（{inv.presetLabel || '团队成员'}）
                  </span>
                </div>
                <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                  {inv.permissions.map((perm) => (
                    <span key={perm} className="ui-badge badge-muted">
                      {PERMISSION_LABELS[perm] ?? perm}
                    </span>
                  ))}
                </div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  disabled={invBusyId === inv.id}
                  onClick={() => void respondInvitation(inv.id, 'decline')}
                >
                  拒绝
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  disabled={invBusyId === inv.id}
                  onClick={() => void respondInvitation(inv.id, 'accept')}
                >
                  {invBusyId === inv.id ? '加入中…' : '接受加入'}
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
      <section className="hub-hero">
        <img className="hub-hero-bg" src={HUB_HERO_AMBIENT} alt="" aria-hidden="true" />
        <div className="hub-hero-content">
          <div className="hub-hero-head">
            <div>
              <h1 className="hub-hero-title">全部 AI 公司</h1>
              <p className="hub-hero-sub">
                每家 AI 营销推广公司内置 5 位标配 AI 员工与完整推广流程，数据、预算、证据与审计记录完全隔离。
              </p>
            </div>
            <Link to="/app/new" className="ui-btn ui-btn-primary">
              <Plus size={16} /> 创办新 AI 公司
            </Link>
          </div>

          <div className="hub-kpi-grid">
            <div className="hub-kpi-card">
              <span className="hub-kpi-label">
                <Building2 size={13} /> 名下 AI 公司
              </span>
              <span className="hub-kpi-value">{enterprises.length}</span>
              <span className="hub-kpi-hint">独立数据与治理边界</span>
            </div>

            <div className="hub-kpi-card">
              <span className="hub-kpi-label">
                <FolderKanban size={13} /> 活跃推广项目
              </span>
              <span className="hub-kpi-value">{totals.projects}</span>
              <span className="hub-kpi-hint">跨公司启用中的项目</span>
            </div>

            <div className="hub-kpi-card">
              <span className="hub-kpi-label">
                <AlertTriangle size={13} /> 待我拍板
              </span>
              <span
                className={`hub-kpi-value ${
                  totals.stops > 0 ? 'is-danger' : totals.pending > 0 ? 'is-warn' : ''
                }`}
              >
                {totals.pending}
              </span>
              <span className="hub-kpi-hint">
                {totals.stops > 0 ? `含 ${totals.stops} 条紧急停派` : '待启团队与紧急停派'}
              </span>
            </div>

            <div className="hub-kpi-card">
              <span className="hub-kpi-label">
                <Megaphone size={13} /> 推广活动总数
              </span>
              <span className="hub-kpi-value">{totals.campaigns}</span>
              <span className="hub-kpi-hint">跨公司累计策划内容</span>
            </div>
          </div>
        </div>
      </section>

      {enterprises.length === 0 ? (
        <section className="stack" style={{ gap: 14 }}>
          <h2 className="hub-section-title">创办你的第一家 AI 营销推广公司</h2>
          <div className="hub-empty-grid">
            <article className="hub-empty-card">
              <div className="hub-card-cover">
                <img src={COMPANY_COVER_MAP[PRIMARY_TEMPLATE]} alt="" className="hub-card-cover-img" />
              </div>
              <div className="hub-card-body">
                <div className="hub-card-emblem-row">
                  <span className="hub-card-emblem-frame">
                    <CompanyEmblem template={PRIMARY_TEMPLATE} size={38} />
                  </span>
                  <span className="ui-badge badge-brand">{primaryInfo.badge}</span>
                </div>
                <strong style={{ fontSize: 'var(--text-reading)' }}>{primaryInfo.title}</strong>
                <p className="secondary" style={{ margin: 0, fontSize: 'var(--text-support)', flex: 1 }}>
                  {primaryInfo.summary}
                </p>
                <Link
                  to="/app/new"
                  className="ui-btn ui-btn-primary ui-btn-sm"
                  style={{ alignSelf: 'flex-start', marginTop: 4 }}
                >
                  立即创办 <ArrowRight size={14} />
                </Link>
              </div>
            </article>

            <div className="hub-tpl-upcoming" aria-disabled="true">
              <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
                <span className="row" style={{ gap: 8 }}>
                  <span className="hub-create-icon" style={{ width: 34, height: 34, borderRadius: 10 }}>
                    <Sparkles size={16} />
                  </span>
                  <strong style={{ fontSize: 'var(--text-reading)' }}>更多行业形态</strong>
                </span>
                <span className="ui-badge badge-muted">即将上线</span>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 'var(--text-support)', lineHeight: 1.55 }}>
                后续将陆续开放「软件研发与交付公司」「客户服务与运营中心」等预置形态，敬请期待。
              </p>
            </div>
          </div>
        </section>
      ) : (
        <section className="stack" style={{ gap: 14 }}>
          <div className="hub-toolbar">
            <div className="hub-toolbar-left">
              <h2 className="hub-section-title">
                我的 AI 公司（{filtered.length}
                {hasActiveFilter ? ` / ${enterprises.length}` : ''}）
              </h2>
              <div className="filter-pills" role="group" aria-label="按运行状态筛选">
                {FILTER_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`filter-pill ${filter === opt.value ? 'active' : ''}`}
                    onClick={() => setFilter(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="hub-search-box">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                className="hub-search-input"
                placeholder="搜索公司名称…"
                aria-label="搜索公司名称"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="hub-empty-filter">
              <strong>未找到符合条件的 AI 公司</strong>
              <span style={{ fontSize: 'var(--text-support)' }}>
                尝试切换状态筛选或更换搜索关键词。
              </span>
              <button
                type="button"
                className="ui-btn ui-btn-sm"
                onClick={() => {
                  setFilter('all');
                  setQuery('');
                }}
              >
                清除筛选
              </button>
            </div>
          ) : (
            <div className="hub-company-grid">
              {filtered.map((ent) => {
                const info = TEMPLATE_INFO[ent.template];
                const stats = ent.stats ?? {
                  projectCount: 0,
                  campaignCount: 0,
                  activeLeadCount: 0,
                  pendingDraftCount: 0,
                  activeStopCount: 0,
                  humanMemberCount: 1,
                  aiStaffCount: 5,
                };
                const pendingCount = stats.pendingDraftCount + stats.activeStopCount;
                const statusClass =
                  stats.activeStopCount > 0 ? 'is-danger' : pendingCount > 0 ? 'is-warn' : '';
                const statusText =
                  stats.activeStopCount > 0
                    ? `停派 ${stats.activeStopCount}`
                    : pendingCount > 0
                      ? `待拍板 ${pendingCount}`
                      : '运行正常';
                const base = `/app/c/${ent.id}`;
                const homeUrl = `${base}/operating`;

                return (
                  <article key={ent.id} className="hub-company-card">
                    <Link to={homeUrl} className="hub-card-cover" aria-label={`进入 ${ent.name} AI 公司`}>
                      <img src={COMPANY_COVER_MAP[ent.template]} alt="" className="hub-card-cover-img" />
                      <span className={`hub-cover-status hub-status-pill ${statusClass}`}>{statusText}</span>
                    </Link>

                    <div className="hub-card-body">
                      <div className="hub-company-head">
                        <span className="hub-card-emblem-frame">
                          <CompanyEmblem template={ent.template} size={42} logoUrl={ent.logoUrl} />
                        </span>
                        <div className="hub-company-identity">
                          <Link to={homeUrl} className="hub-company-name" title={ent.name}>
                            {ent.name}
                          </Link>
                          <span className="hub-company-type">{info?.title ?? ent.template}</span>
                        </div>
                      </div>

                      <div className="hub-card-metrics">
                        <div className="hub-card-metric">
                          <span className="hub-card-metric-label">推广活动</span>
                          <span className="hub-card-metric-val">{stats.campaignCount}</span>
                        </div>
                        <div className="hub-card-metric">
                          <span className="hub-card-metric-label">真人 / AI</span>
                          <span className="hub-card-metric-val">
                            {stats.humanMemberCount ?? 1} / {stats.aiStaffCount ?? 5}
                          </span>
                        </div>
                        <div className="hub-card-metric">
                          <span className="hub-card-metric-label">待我拍板</span>
                          <span
                            className={`hub-card-metric-val ${
                              stats.activeStopCount > 0
                                ? 'is-danger'
                                : pendingCount > 0
                                  ? 'is-warn'
                                  : ''
                            }`}
                          >
                            {pendingCount}
                          </span>
                        </div>
                      </div>

                      <div className="hub-card-foot">
                        <div className="hub-quick-links">
                          <Link to={`${base}/works`} className="hub-quick-link">
                            作品与资料
                          </Link>
                          <Link to={`${base}/works?tab=channels`} className="hub-quick-link">
                            渠道与效果
                          </Link>
                          <Link to={`${base}/company-admin`} className="hub-quick-link">
                            公司管理
                          </Link>
                        </div>
                        <Link to={homeUrl} className="hub-enter-link">
                          进入 AI 公司 <ArrowRight size={13} />
                        </Link>
                      </div>
                    </div>
                  </article>
                );
              })}

              <aside className="hub-create-card" aria-label="快速创办新 AI 营销推广公司">
                <div className="hub-create-head">
                  <CompanyEmblem template={PRIMARY_TEMPLATE} size={40} />
                  <div>
                    <strong style={{ fontSize: 'var(--text-reading)' }}>{primaryInfo.title}</strong>
                    <div className="muted" style={{ fontSize: 'var(--text-caption)', marginTop: 2 }}>
                      新建独立工作台与标配 AI 员工团队
                    </div>
                  </div>
                </div>

                <p className="secondary" style={{ margin: 0, fontSize: 'var(--text-support)', lineHeight: 1.55 }}>
                  覆盖产品定位、内容创作、多渠道推广、独立审校与独立核算全闭环，数据与预算按公司严格隔离。
                </p>

                <Link to="/app/new" className="hub-preset-link">
                  <span className="row" style={{ gap: 8 }}>
                    <Plus size={15} />
                    <span style={{ fontWeight: 600 }}>创办 {primaryInfo.title}</span>
                  </span>
                  <ArrowRight size={14} />
                </Link>
              </aside>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
