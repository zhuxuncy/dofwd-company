import type {
  CompanyEventCategory,
  CompanyEventMood,
  CompanyEventSeverity,
  CompanyFeedbackEventRecord,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  evaluateMetricDelta,
  getEnterpriseBudget,
  recordCompanyFeedbackEvent,
} from '@dofwd-company/governance';
import type { ChatEventBus } from './chat-events.js';

export interface EmitCompanyEventInput {
  enterpriseId: string;
  targetUserId?: string | null;
  category: CompanyEventCategory;
  eventCode: string;
  severity: CompanyEventSeverity;
  mood: CompanyEventMood;
  title: string;
  summary: string;
  targetHref?: string | null;
  dedupeKey?: string | null;
  metrics?: Record<string, unknown> | null;
}

/**
 * Centralized emitter that persists a company feedback event to PostgreSQL
 * and fans it out over Redis Pub/Sub SSE (`company.event`).
 * Errors are swallowed & logged so telemetry never breaks primary mutations.
 */
export class CompanyEventEmitter {
  private readonly db: AppDatabase;
  private readonly chatEvents: ChatEventBus;

  constructor(deps: { db: AppDatabase; chatEvents: ChatEventBus }) {
    this.db = deps.db;
    this.chatEvents = deps.chatEvents;
  }

  async emit(input: EmitCompanyEventInput): Promise<CompanyFeedbackEventRecord | null> {
    try {
      const record = await recordCompanyFeedbackEvent(this.db, {
        ...input,
        domainPack: 'marketing_company',
      });
      if (!record) return null; // deduplicated
      await this.chatEvents.publish(input.enterpriseId, 'company.event', { event: record });
      return record;
    } catch (err) {
      console.warn('[company-events] emit failed:', err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  async emitChannelSync(input: {
    enterpriseId: string;
    platform: string;
    accountLabel: string;
    ok: boolean;
    importedSnapshots?: number;
    importedContents?: number;
    metricName?: string;
    previousValue?: number | null;
    currentValue?: number | null;
    errorMessage?: string;
  }): Promise<CompanyFeedbackEventRecord | null> {
    const href = `/app/c/${input.enterpriseId}/analytics`;
    if (!input.ok) {
      return this.emit({
        enterpriseId: input.enterpriseId,
        category: 'channel_metrics',
        eventCode: 'channel.sync_failed',
        severity: 'important',
        mood: 'alert',
        title: `渠道同步失败 · ${input.platform}`,
        summary: `${input.accountLabel}：${input.errorMessage || '同步遇到异常，请检查账号凭据或网络'}`,
        targetHref: href,
        metrics: { platform: input.platform },
      });
    }

    const delta = evaluateMetricDelta(input.previousValue, input.currentValue, 20);
    const deltaLabel =
      delta.deltaPct !== null
        ? `，${input.metricName ?? '核心指标'}环比 ${delta.deltaPct > 0 ? '+' : ''}${delta.deltaPct}%`
        : '';
    const summary = `已更新 ${input.importedSnapshots ?? 0} 条快照、${input.importedContents ?? 0} 篇作品${deltaLabel}`;

    return this.emit({
      enterpriseId: input.enterpriseId,
      category: 'channel_metrics',
      eventCode: delta.isSignificant ? 'channel.metric_swing' : 'channel.sync_completed',
      severity: delta.severity,
      mood: delta.mood,
      title: delta.isSignificant
        ? `渠道指标${delta.direction === 'up' ? '显著上涨' : '显著下跌'} · ${input.accountLabel}`
        : `渠道数据已同步 · ${input.accountLabel}`,
      summary,
      targetHref: href,
      metrics: {
        platform: input.platform,
        importedSnapshots: input.importedSnapshots ?? 0,
        importedContents: input.importedContents ?? 0,
        deltaPct: delta.deltaPct,
      },
    });
  }

  async emitProductOrEvidenceChange(input: {
    enterpriseId: string;
    action: 'profile_updated' | 'proposal_applied' | 'evidence_created' | 'evidence_updated' | 'evidence_revoked';
    title: string;
    summary: string;
    affectedCount?: number;
  }): Promise<CompanyFeedbackEventRecord | null> {
    const isRevoked = input.action === 'evidence_revoked';
    const isProposal = input.action === 'proposal_applied';
    return this.emit({
      enterpriseId: input.enterpriseId,
      category: 'product_evidence',
      eventCode: `product.${input.action}`,
      severity: isRevoked ? 'critical' : isProposal ? 'important' : 'info',
      mood: isRevoked ? 'alert' : isProposal ? 'celebrate' : 'work',
      title: input.title,
      summary: input.summary,
      targetHref: `/app/c/${input.enterpriseId}/product`,
      metrics: input.affectedCount !== undefined ? { affectedCount: input.affectedCount } : null,
    });
  }

  async emitProductAnalyticsChange(input: {
    enterpriseId: string;
    sourceName: string;
    importedRows: number;
    metricName?: string;
    previousValue?: number | null;
    currentValue?: number | null;
  }): Promise<CompanyFeedbackEventRecord | null> {
    const delta = evaluateMetricDelta(input.previousValue, input.currentValue, 20);
    const deltaLabel =
      delta.deltaPct !== null
        ? `，${input.metricName ?? '核心指标'}环比 ${delta.deltaPct > 0 ? '+' : ''}${delta.deltaPct}%`
        : '';
    return this.emit({
      enterpriseId: input.enterpriseId,
      category: 'product_analytics',
      eventCode: delta.isSignificant ? 'analytics.metric_swing' : 'analytics.imported',
      severity: delta.severity,
      mood: delta.mood,
      title: delta.isSignificant
        ? `产品运营数据${delta.direction === 'up' ? '大涨' : '波动'} · ${input.sourceName}`
        : `产品运营数据已更新 · ${input.sourceName}`,
      summary: `已写入 ${input.importedRows} 条日快照${deltaLabel}`,
      targetHref: `/app/c/${input.enterpriseId}/analytics`,
      metrics: {
        importedRows: input.importedRows,
        deltaPct: delta.deltaPct,
      },
    });
  }

  async emitInboxOrApprovalEvent(input: {
    enterpriseId: string;
    targetUserId?: string | null;
    eventCode: string;
    severity?: CompanyEventSeverity;
    mood?: CompanyEventMood;
    title: string;
    summary: string;
    targetHref?: string | null;
  }): Promise<CompanyFeedbackEventRecord | null> {
    return this.emit({
      enterpriseId: input.enterpriseId,
      targetUserId: input.targetUserId ?? null,
      category: 'inbox_todo',
      eventCode: input.eventCode,
      severity: input.severity ?? 'important',
      mood: input.mood ?? 'waiting',
      title: input.title,
      summary: input.summary,
      targetHref: input.targetHref ?? `/app/c/${input.enterpriseId}`,
    });
  }

  async emitEmergencyStop(input: {
    enterpriseId: string;
    active: boolean;
    reason?: string;
  }): Promise<CompanyFeedbackEventRecord | null> {
    return this.emit({
      enterpriseId: input.enterpriseId,
      category: 'task_lifecycle',
      eventCode: input.active ? 'control.emergency_stop' : 'control.emergency_lifted',
      severity: input.active ? 'critical' : 'important',
      mood: input.active ? 'alert' : 'celebrate',
      title: input.active ? '已触发紧急停派' : '紧急停派已解除',
      summary: input.active
        ? input.reason || '所有自动派单与任务已暂停，请点击查看控制中心。'
        : '公司恢复正常运行。',
      targetHref: `/app/c/${input.enterpriseId}/governance-hub`,
    });
  }

  async emitBudgetAlertIfCrossed(enterpriseId: string): Promise<void> {
    try {
      const budget = await getEnterpriseBudget(this.db, enterpriseId);
      if (!budget.status) return;
      const { periodKey, cny, usd } = budget.status;
      for (const progress of [cny, usd]) {
        if (progress.state === 'ok') continue;
        const symbol = progress.currency === 'CNY' ? '¥' : '$';
        const spent = (progress.spentMicro / 1_000_000).toFixed(2);
        const cap = ((progress.capMicro ?? progress.warnMicro ?? 0) / 1_000_000).toFixed(2);
        const isExceeded = progress.state === 'exceeded';
        await this.emit({
          enterpriseId,
          category: 'budget_alert',
          eventCode: isExceeded ? 'budget.exceeded' : 'budget.warn',
          severity: isExceeded ? 'critical' : 'important',
          mood: 'alert',
          title: isExceeded
            ? `月度预算已超限 (${progress.currency})`
            : `月度预算临近上限 (${progress.currency})`,
          summary: `本月已消耗 ${symbol}${spent} / 上限 ${symbol}${cap}`,
          targetHref: `/app/c/${enterpriseId}/models`,
          dedupeKey: `budget:${periodKey}:${progress.currency}:${progress.state}`,
          metrics: { currency: progress.currency, spentMicro: progress.spentMicro, ratio: progress.ratio },
        });
      }
    } catch {
      // Never block caller on budget alert check
    }
  }
}
