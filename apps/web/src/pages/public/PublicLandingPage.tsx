import { ArrowUpRight, CheckCircle2, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { apiRequest, type PublicLandingData } from '../../api/client';
import { PageLoadingScreen } from '../../components/AppLoading';
import { AppCheckbox } from '../../components/form';

function getOrCreateVisitorKey(): string {
  const key = 'dc-visitor-key';
  const existing = localStorage.getItem(key);
  if (existing) return existing;
  const created = `v-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  localStorage.setItem(key, created);
  return created;
}

function appendUtm(rawUrl: string, source: string, medium: string, campaign: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.searchParams.has('utm_source')) parsed.searchParams.set('utm_source', source);
    if (!parsed.searchParams.has('utm_medium')) parsed.searchParams.set('utm_medium', medium);
    if (!parsed.searchParams.has('utm_campaign')) parsed.searchParams.set('utm_campaign', campaign);
    return parsed.toString();
  } catch {
    return '';
  }
}

export function PublicLandingPage() {
  const { enterpriseSlug = '', campaignSlug = '' } = useParams();
  const [searchParams] = useSearchParams();
  const [data, setData] = useState<PublicLandingData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [logoFailed, setLogoFailed] = useState(false);

  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [organization, setOrganization] = useState('');
  const [notes, setNotes] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submittedState, setSubmittedState] = useState<'none' | 'created' | 'deduplicated'>('none');
  const [ctaClicks, setCtaClicks] = useState(0);

  useEffect(() => {
    setLoading(true);
    setLogoFailed(false);
    apiRequest<PublicLandingData>(`/api/public/p/${enterpriseSlug}/${campaignSlug}`)
      .then((res) => {
        setData(res);
        setCtaClicks(res.campaign.ctaClickCount ?? 0);
      })
      .catch((err) => setError(err instanceof Error ? err.message : '落地页不可用'))
      .finally(() => setLoading(false));
  }, [enterpriseSlug, campaignSlug]);

  async function handleCtaClick() {
    if (!data) return;
    const rawTarget =
      data.campaign.destinationUrl ||
      data.campaign.deliverablesJson?.ctaUrl ||
      data.productProfile?.downloadUrl ||
      data.productProfile?.websiteUrl ||
      '';
    const utmSource = searchParams.get('utm_source') ?? data.campaign.channel;
    const utmMedium = searchParams.get('utm_medium') ?? 'landing_page';
    const utmCampaign = searchParams.get('utm_campaign') ?? data.campaign.slug;
    const targetUrl = rawTarget ? appendUtm(rawTarget, utmSource, utmMedium, utmCampaign) : '';

    try {
      const res = await apiRequest<{ totalClicks: number }>(
        `/api/public/p/${enterpriseSlug}/${campaignSlug}/cta-click`,
        {
          method: 'POST',
          body: JSON.stringify({
            visitorKey: getOrCreateVisitorKey(),
            targetUrl: targetUrl || undefined,
            utmSource,
            utmMedium,
            utmCampaign,
          }),
        },
      );
      setCtaClicks(res.totalClicks);
    } catch {
      // Non-blocking: still let visitor navigate to official site.
    }
    if (targetUrl) {
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError('');
    try {
      const res = await apiRequest<{ deduplicated: boolean }>(
        `/api/public/p/${enterpriseSlug}/${campaignSlug}/conversions`,
        {
          method: 'POST',
          body: JSON.stringify({
            visitorKey: getOrCreateVisitorKey(),
            contactName: contactName.trim(),
            contactEmail: contactEmail.trim(),
            organization: organization.trim() || undefined,
            consentAccepted,
            utmSource: searchParams.get('utm_source') ?? undefined,
            utmMedium: searchParams.get('utm_medium') ?? undefined,
            utmCampaign: searchParams.get('utm_campaign') ?? undefined,
            notes: notes.trim() || undefined,
          }),
        },
      );
      setSubmittedState(res.deduplicated ? 'deduplicated' : 'created');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '提交失败');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return <PageLoadingScreen label="正在加载产品推广页面…" fullscreen />;
  }

  if (error || !data) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <h1 style={{ margin: 0, fontSize: 'var(--text-title)' }}>页面暂不可访问</h1>
          <p className="secondary" style={{ margin: 0 }}>{error || '该推广页面尚未发布或已下线。'}</p>
        </div>
      </div>
    );
  }

  const brandName = data.productProfile?.productName || data.enterprise.name;
  const ctaLabel =
    data.campaign.deliverablesJson?.ctaLabel ||
    data.productProfile?.ctaText ||
    `前往 ${brandName} 官网`;
  const hasCtaTarget = Boolean(
    data.campaign.destinationUrl ||
      data.campaign.deliverablesJson?.ctaUrl ||
      data.productProfile?.downloadUrl ||
      data.productProfile?.websiteUrl,
  );
  const highlights =
    data.campaign.deliverablesJson?.landingHighlights &&
    data.campaign.deliverablesJson.landingHighlights.length > 0
      ? data.campaign.deliverablesJson.landingHighlights
      : (data.productProfile?.valueProps ?? []).slice(0, 4).map((v) => ({ title: v.title, desc: v.detail }));

  return (
    <div
      style={{
        minHeight: '100dvh',
        padding: 'clamp(20px, 4vw, 48px)',
        background:
          'radial-gradient(820px 520px at 14% 10%, var(--accent-aura), transparent 72%), var(--bg-backdrop)',
      }}
    >
      <div className="stack-lg" style={{ width: 'min(70rem, 100%)', margin: '0 auto' }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div className="row" style={{ gap: 10 }}>
            {data.enterprise.logoUrl && !logoFailed ? (
              <img
                src={data.enterprise.logoUrl}
                alt={brandName}
                className="landing-logo-img"
                onError={() => setLogoFailed(true)}
              />
            ) : (
              <span className="shell-brand-mark">{brandName.slice(0, 2).toUpperCase()}</span>
            )}
            <div className="stack" style={{ gap: 1 }}>
              <strong>{brandName}</strong>
              {data.productProfile?.tagline && (
                <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                  {data.productProfile.tagline}
                </span>
              )}
            </div>
          </div>
          <span className="ui-badge badge-active">
            <ShieldCheck size={13} /> 已通过内容核验
          </span>
        </div>

        <div className="grid-2-asym">
          <div className="ui-card stack-lg">
            <div className="stack" style={{ gap: 10 }}>
              <span className="ui-badge badge-brand" style={{ alignSelf: 'flex-start' }}>
                {data.campaign.targetAudience}
              </span>
              <h1 style={{ margin: 0, fontSize: 'clamp(1.5rem, 3vw, 2.2rem)', letterSpacing: '-0.025em', lineHeight: 1.25 }}>
                {data.campaign.headline}
              </h1>
            </div>

            {hasCtaTarget && (
              <div className="landing-cta-bar">
                <button type="button" className="ui-btn ui-btn-primary" onClick={() => void handleCtaClick()}>
                  {ctaLabel} <ArrowUpRight size={15} />
                </button>
                <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                  已有 {ctaClicks} 次前往体验点击
                </span>
              </div>
            )}

            {data.campaign.coverImageUrl && (
              <div className="landing-cover-wrap">
                <img src={data.campaign.coverImageUrl} alt={data.campaign.headline} />
              </div>
            )}

            <div className="secondary" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.75 }}>
              {data.campaign.body}
            </div>

            {highlights.length > 0 && (
              <div className="stack" style={{ gap: 10, borderTop: '1px solid var(--border-subtle)', paddingTop: 16 }}>
                <strong style={{ fontSize: 'var(--text-support)' }}>核心亮点</strong>
                <div className="landing-highlight-grid">
                  {highlights.map((item, i) => (
                    <div key={i} className="ui-card-subtle stack" style={{ gap: 4 }}>
                      <strong style={{ fontSize: 'var(--text-support)' }}>{item.title}</strong>
                      <span className="secondary" style={{ fontSize: 'var(--text-caption)', lineHeight: 1.5 }}>
                        {item.desc}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {data.evidence.length > 0 && (
              <div className="stack" style={{ gap: 10, borderTop: '1px solid var(--border-subtle)', paddingTop: 16 }}>
                <strong style={{ fontSize: 'var(--text-support)' }}>已核验产品依据</strong>
                {data.evidence.map((ev) => (
                  <div key={`${ev.code}-${ev.version}`} className="ui-card-subtle stack" style={{ gap: 4 }}>
                    <div className="row" style={{ gap: 6 }}>
                      <span className="mono muted" style={{ fontSize: 'var(--text-mini)' }}>
                        {ev.code} · v{ev.version}
                      </span>
                      <strong style={{ fontSize: 'var(--text-support)' }}>{ev.title}</strong>
                    </div>
                    <span className="secondary" style={{ fontSize: 'var(--text-caption)' }}>{ev.claimText}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="ui-card stack">
            <h2 style={{ margin: 0, fontSize: 'var(--text-title)' }}>预约试用 / 加入内测交流</h2>
            <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>
              留下联系方式，获取使用指引、更新动态与团队协作建议。
            </p>
            {submittedState !== 'none' ? (
              <div className="alert-box alert-ok stack" style={{ gap: 6 }}>
                <div className="row" style={{ gap: 6 }}>
                  <CheckCircle2 size={16} />
                  <strong>{submittedState === 'deduplicated' ? '已收到您的重复登记（已自动去重）' : '申请已提交成功！'}</strong>
                </div>
                <span style={{ fontSize: 'var(--text-caption)' }}>
                  团队将通过您留下的邮箱尽快联系。本次来源归因已记录。
                </span>
              </div>
            ) : (
              <form className="stack" onSubmit={handleSubmit}>
                {submitError && <div className="alert-box alert-error">{submitError}</div>}
                <label className="ui-label">
                  姓名
                  <input className="ui-input" required value={contactName} onChange={(e) => setContactName(e.target.value)} />
                </label>
                <label className="ui-label">
                  工作邮箱
                  <input className="ui-input" type="email" required value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />
                </label>
                <label className="ui-label">
                  公司 / 团队（可选）
                  <input className="ui-input" value={organization} onChange={(e) => setOrganization(e.target.value)} />
                </label>
                <label className="ui-label">
                  需求简述（可选）
                  <textarea className="ui-textarea" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
                </label>
                <label className="row-nowrap" style={{ alignItems: 'flex-start', fontSize: 'var(--text-caption)', color: 'var(--fg-secondary)' }}>
                  <AppCheckbox
                    size="sm"
                    checked={consentAccepted}
                    onChange={setConsentAccepted}
                    style={{ marginTop: 2 }}
                  />
                  <span>我已阅读并同意授权 {data.enterprise.name} 为处理本次试用预约采集上述联系信息与渠道归因参数。</span>
                </label>
                <button type="submit" className="ui-btn ui-btn-primary" disabled={submitting}>
                  {submitting ? '提交中…' : '提交试用申请'}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
