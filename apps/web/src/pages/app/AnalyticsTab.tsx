import type { ControlSnapshot, EnterpriseSummary } from '../../api/client';
import { GrowthHubTab } from './GrowthHubTab';

/**
 * Legacy compatibility wrapper kept for direct imports; renders the unified
 * Growth & Channels hub defaulting to the Channels tab.
 */
export function AnalyticsTab({
  enterprise,
  snapshot,
  currentUserId,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
  currentUserId?: string;
}) {
  return (
    <GrowthHubTab
      enterprise={enterprise}
      snapshot={snapshot}
      currentUserId={currentUserId}
      defaultTab="channels"
    />
  );
}
