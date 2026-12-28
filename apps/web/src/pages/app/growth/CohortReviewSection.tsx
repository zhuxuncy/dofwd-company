import { CalendarClock, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  apiRequest,
  type CohortDay,
  type CohortReviewReport,
  type CohortSliceResult,
  type EnterpriseSummary,
} from '../../../api/client';
import { TableSkeleton } from '../../../components/AppLoading';
import { AppPagination, useClientPagination } from '../../../components/AppPagination';
import { useToast } from '../../../components/ToastProvider';

const PLATFORM_NAMES: Record<string, string> = {
  xiaohongshu: '小红书',
  douyin: '抖音',
  bilibili: '哔哩哔哩',
  x: 'X',
  wechat_oa: '微信公众号',
  wechat_article: '公众号',
  zhihu: '知乎',
  short_post: '短帖',
  short_video: '短视频',
  landing_page: '落地页',
};

function renderSliceCell(slice: CohortSliceResult) {
  if (slice.status === 'pending') {
    return <span className="muted">待满第 {slice.day} 天</span>;
  }
  if (slice.status === 'missing' || !slice.metrics) {
    return <span className="muted">—</span>;
  }
  return (
    <div style={{ lineHeight: 1.35 }}>
      <strong>{slice.metrics.views.toLocaleString()}</strong>
      <div className="muted" style={{ fontSize: 11.5 }}>
        互动率 {slice.metrics.engagementRate}%
      </div>
    </div>
  );
}

export function CohortReviewSection({
  enterprise,
}: {
  enterprise: EnterpriseSummary;
}) {
  const { notify } = useToast();
  const [report, setReport] = useState<CohortReviewReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [focusDay, setFocusDay] = useState<CohortDay>(7);
  const [posting, setPosting] = useState(false);
  const [postedRoomId, setPostedRoomId] = useState<string | null>(null);

  async function loadReport() {
    setLoading(true);
    try {
      const res = await apiRequest<CohortReviewReport>(
        `/api/enterprises/${enterprise.id}/analytics/cohort-review`,
      );
      setReport(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载同龄复盘数据失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadReport();
  }, [enterprise.id]);

  async function handlePostWeeklyCard() {
    setPosting(true);
    try {
      const res = await apiRequest<{ roomId: string; roomTitle: string }>(
        `/api/enterprises/${enterprise.id}/analytics/weekly-report-card`,
        {
          method: 'POST',
          body: JSON.stringify({ focusDay }),
        },
      );
      setPostedRoomId(res.roomId);
      notify(`已将第 ${focusDay} 天同龄复盘周报卡投递至「# ${res.roomTitle}」`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '投递周报卡失败', 'error');
    } finally {
      setPosting(false);
    }
  }

  const cmp = report?.latestComparison[focusDay];
  const cohortPaging = useClientPagination(report?.items ?? [], {
    initialPageSize: 10,
    resetKey: `${enterprise.id}:${focusDay}`,
  });

  return (
    <div className="ui-card stack" style={{ gap: 12 }}>
      <div className="row between wrap" style={{ gap: 10 }}>
        <div className="row" style={{ gap: 8 }}>
          <CalendarClock size={17} style={{ color: 'var(--brand-primary)', flexShrink: 0 }} />
          <div>
            <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>
              1 / 3 / 7 天同龄复盘（Cohort Review）
            </h2>
            <div className="muted" style={{ fontSize: 12 }}>
              按发布后相同天数横向对比上期表现；缺失历史快照时诚实展示 —，绝不伪造基准。
            </div>
          </div>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <div className="seg-tabs" role="tablist" aria-label="同龄观察窗口">
            {([1, 3, 7] as const).map((day) => (
              <button
                key={day}
                type="button"
                role="tab"
                aria-selected={focusDay === day}
                className={`seg-tab ${focusDay === day ? 'active' : ''}`}
                onClick={() => setFocusDay(day)}
              >
                第 {day} 天
              </button>
            ))}
          </div>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={posting}
            onClick={() => void handlePostWeeklyCard()}
          >
            <Send size={13} /> {posting ? '投递中…' : '一键投递周报卡到频道'}
          </button>
        </div>
      </div>

      {postedRoomId && (
        <div className="row between wrap ui-card-subtle" style={{ padding: '8px 12px', gap: 8 }}>
          <span style={{ fontSize: 12.5 }}>已投递至「# 渠道数据与复盘」，可直接查看并提炼 L4 经验记忆候选。</span>
          <Link to={`/app/c/${enterprise.id}?room=${encodeURIComponent(postedRoomId)}`} className="ui-btn ui-btn-sm">
            打开频道查看
          </Link>
        </div>
      )}

      <div className="tp-stat-bar">
        <div className="tp-stat-group">
          <span className="tp-stat-item">
            第 {focusDay} 天曝光{' '}
            <strong>{cmp?.currentViews !== null && cmp?.currentViews !== undefined ? cmp.currentViews.toLocaleString() : '—'}</strong>
          </span>
          <span className="tp-stat-item">
            较上期同龄{' '}
            <strong>
              {cmp?.viewsMultiple !== null && cmp?.viewsMultiple !== undefined ? `${cmp.viewsMultiple}×` : '—'}
            </strong>
          </span>
          <span className="tp-stat-item">
            互动率变化{' '}
            <strong>
              {cmp?.engagementRateDelta !== null && cmp?.engagementRateDelta !== undefined
                ? `${cmp.engagementRateDelta >= 0 ? '+' : ''}${cmp.engagementRateDelta}%`
                : '—'}
            </strong>
          </span>
          <span className="tp-stat-item">
            UTM 漏斗{' '}
            <strong>
              {report
                ? `${report.utmFunnel.views} → ${report.utmFunnel.interactions} → ${report.utmFunnel.ctaClicks} → ${report.utmFunnel.conversions}`
                : '—'}
            </strong>
          </span>
        </div>
        {!report?.hasBaseline && (
          <span className="muted" style={{ fontSize: 12 }}>暂无上一期同龄基准</span>
        )}
      </div>

      {report && report.platformShare.length > 0 && (
        <div className="row wrap" style={{ gap: 8 }}>
          {report.platformShare.map((p) => (
            <span key={p.platform} className="ui-badge badge-muted" style={{ fontSize: 12 }}>
              {PLATFORM_NAMES[p.platform] ?? p.platform} · 占比 {p.sharePct}% · 7日涨粉{' '}
              {p.followerDelta7d === null
                ? '—'
                : `${p.followerDelta7d >= 0 ? '+' : ''}${p.followerDelta7d}`}
            </span>
          ))}
        </div>
      )}

      {loading ? (
        <TableSkeleton rows={4} cols={7} compact label="正在计算 1 / 3 / 7 天同龄切片…" />
      ) : !report || report.items.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          暂无已发布内容或作品快照。在「推广发布」发布活动或通过「渠道账号」同步多日作品数据后将自动生成同龄对比。
        </p>
      ) : (
        <div className="studio-table-wrap">
          <table className="studio-table">
            <thead>
              <tr>
                <th>活动 / 作品</th>
                <th>平台</th>
                <th>发布日期</th>
                <th>第 1 天</th>
                <th>第 3 天</th>
                <th>第 7 天</th>
                <th>vs 上期 (D{focusDay})</th>
                <th>导流 / 留资</th>
              </tr>
            </thead>
            <tbody>
              {cohortPaging.pagedItems.map((item) => {
                const mult =
                  focusDay === 1
                    ? item.vsPrevDay1Multiple
                    : focusDay === 3
                      ? item.vsPrevDay3Multiple
                      : item.vsPrevDay7Multiple;
                return (
                  <tr key={`${item.sourceKind}:${item.id}`}>
                    <td>
                      <strong style={{ display: 'block', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.title}
                      </strong>
                    </td>
                    <td>{PLATFORM_NAMES[item.platform] ?? item.platform}</td>
                    <td className="muted">{item.publishedAt.slice(0, 10)}</td>
                    <td>{renderSliceCell(item.slices[1])}</td>
                    <td>{renderSliceCell(item.slices[3])}</td>
                    <td>{renderSliceCell(item.slices[7])}</td>
                    <td>{mult !== null ? <strong>{mult}×</strong> : <span className="muted">—</span>}</td>
                    <td>
                      {item.ctaClicks} / {item.conversions}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <AppPagination
            page={cohortPaging.page}
            pageSize={cohortPaging.pageSize}
            total={cohortPaging.total}
            onPageChange={cohortPaging.setPage}
            onPageSizeChange={cohortPaging.setPageSize}
          />
        </div>
      )}
    </div>
  );
}
