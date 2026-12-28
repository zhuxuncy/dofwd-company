import type {
  CompanyEventCategory,
  CompanyEventMood,
  CompanyEventSeverity,
  CompanyFeedbackEventRecord,
  PetAnimationBucket,
} from '@dofwd-company/contracts';

export interface CompanyEventPackDefinition {
  packKey: string;
  label: string;
  categories: readonly CompanyEventCategory[];
}

/**
 * Pluggable event pack registry so future company types (e.g. R&D, Support)
 * can register their own domain events without modifying the core feedback bus.
 */
export const MARKETING_COMPANY_EVENT_PACK: CompanyEventPackDefinition = {
  packKey: 'marketing_company',
  label: '营销推广公司',
  categories: [
    'task_lifecycle',
    'channel_metrics',
    'product_evidence',
    'product_analytics',
    'inbox_todo',
    'budget_alert',
  ],
};

const EVENT_PACK_REGISTRY = new Map<string, CompanyEventPackDefinition>([
  [MARKETING_COMPANY_EVENT_PACK.packKey, MARKETING_COMPANY_EVENT_PACK],
]);

export function registerCompanyEventPack(pack: CompanyEventPackDefinition): void {
  EVENT_PACK_REGISTRY.set(pack.packKey, pack);
}

export function getCompanyEventPack(packKey: string): CompanyEventPackDefinition | null {
  return EVENT_PACK_REGISTRY.get(packKey) ?? null;
}

export interface MetricDeltaEvaluation {
  direction: 'up' | 'down' | 'flat';
  deltaPct: number | null;
  isSignificant: boolean;
  severity: CompanyEventSeverity;
  mood: CompanyEventMood;
}

/**
 * Evaluates period-over-period percentage change for channel or product metrics.
 * Changes >= thresholdPct (default 20%) escalate to `important` with celebrate/alert mood.
 */
export function evaluateMetricDelta(
  previous: number | null | undefined,
  current: number | null | undefined,
  thresholdPct = 20,
): MetricDeltaEvaluation {
  if (
    previous === null ||
    previous === undefined ||
    current === null ||
    current === undefined ||
    !Number.isFinite(previous) ||
    !Number.isFinite(current) ||
    previous <= 0
  ) {
    return { direction: 'flat', deltaPct: null, isSignificant: false, severity: 'info', mood: 'work' };
  }
  const deltaPct = Math.round(((current - previous) / previous) * 1000) / 10;
  const abs = Math.abs(deltaPct);
  const direction: 'up' | 'down' | 'flat' = deltaPct > 0.5 ? 'up' : deltaPct < -0.5 ? 'down' : 'flat';
  const isSignificant = abs >= thresholdPct;
  if (!isSignificant || direction === 'flat') {
    return { direction, deltaPct, isSignificant: false, severity: 'info', mood: 'work' };
  }
  return {
    direction,
    deltaPct,
    isSignificant: true,
    severity: 'important',
    mood: direction === 'up' ? 'celebrate' : 'alert',
  };
}

const SEVERITY_RANK: Record<CompanyEventSeverity, number> = {
  info: 1,
  important: 2,
  critical: 3,
};

export interface CoalescedFeedbackItem {
  event: CompanyFeedbackEventRecord;
  mergedCount: number;
}

/**
 * Coalesces bursts of events from the same category within `windowMs` (default 15s)
 * while ALWAYS preserving the highest severity inside each window.
 */
export function coalesceFeedbackEvents(
  events: readonly CompanyFeedbackEventRecord[],
  windowMs = 15_000,
): CoalescedFeedbackItem[] {
  if (events.length === 0) return [];
  if (windowMs <= 0) return events.map((event) => ({ event, mergedCount: 1 }));

  const groups: CoalescedFeedbackItem[] = [];
  for (const ev of events) {
    const evTime = new Date(ev.createdAt).getTime();
    const match = groups.find((g) => {
      if (g.event.category !== ev.category) return false;
      const gTime = new Date(g.event.createdAt).getTime();
      return Math.abs(evTime - gTime) <= windowMs;
    });
    if (!match) {
      groups.push({ event: ev, mergedCount: 1 });
      continue;
    }
    match.mergedCount += 1;
    if (SEVERITY_RANK[ev.severity] > SEVERITY_RANK[match.event.severity]) {
      match.event = ev;
    }
  }
  return groups;
}

export interface PetFeedbackDirective {
  bucket: PetAnimationBucket;
  durationMs: number; // 0 = persistent until dismissed
  sfx: 'none' | 'chime' | 'alert';
  allowSystemNotification: boolean;
  allowVoiceSpeech: boolean;
}

/**
 * Maps a domain event's severity & mood into multi-modal pet feedback.
 */
export function mapEventToPetFeedback(event: {
  severity: CompanyEventSeverity;
  mood: CompanyEventMood;
}): PetFeedbackDirective {
  const bucketByMood: Record<CompanyEventMood, PetAnimationBucket> = {
    work: 'work',
    thinking: 'thinking',
    waiting: 'waiting',
    celebrate: 'celebrate',
    alert: 'alert',
    curious: 'play',
    idle: 'idle',
  };

  if (event.severity === 'critical') {
    return {
      bucket: 'alert',
      durationMs: 0,
      sfx: 'alert',
      allowSystemNotification: true,
      allowVoiceSpeech: true,
    };
  }
  if (event.severity === 'important') {
    return {
      bucket: bucketByMood[event.mood] ?? 'waiting',
      durationMs: 8000,
      sfx: event.mood === 'alert' ? 'alert' : 'chime',
      allowSystemNotification: true,
      allowVoiceSpeech: false,
    };
  }
  return {
    bucket: bucketByMood[event.mood] ?? 'work',
    durationMs: 5000,
    sfx: 'none',
    allowSystemNotification: false,
    allowVoiceSpeech: false,
  };
}
