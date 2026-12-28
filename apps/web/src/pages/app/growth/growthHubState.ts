export type GrowthHubTabKey = 'publish' | 'channels' | 'insights';
export type InsightsSubView = 'marketing' | 'product' | 'cost';

export interface GrowthHubPermissionInput {
  routeDefaultTab: 'publish' | 'channels';
  requestedTab: string | null | undefined;
  canPublish: boolean;
  canViewChannels: boolean;
  canViewAnalytics: boolean;
}

export interface ResolvedGrowthHubView {
  tab: GrowthHubTabKey;
  insightsSubView: InsightsSubView;
  tabQueryParam: 'publish' | 'channels' | 'marketing' | 'product' | 'cost';
}

function fallbackTabOrder(
  routeDefaultTab: 'publish' | 'channels',
): GrowthHubTabKey[] {
  if (routeDefaultTab === 'channels') {
    return ['channels', 'insights', 'publish'];
  }
  return ['publish', 'channels', 'insights'];
}

function isTabAllowed(
  tab: GrowthHubTabKey,
  canPublish: boolean,
  canViewChannels: boolean,
  canViewAnalytics: boolean,
): boolean {
  if (tab === 'publish') return canPublish;
  if (tab === 'channels') return canViewChannels;
  return canViewAnalytics;
}

function parseRequestedTab(
  requestedTab: string | null | undefined,
): { tab: GrowthHubTabKey; insightsSubView: InsightsSubView } | null {
  switch (requestedTab) {
    case 'publish':
    case 'campaigns':
      return { tab: 'publish', insightsSubView: 'marketing' };
    case 'channels':
      return { tab: 'channels', insightsSubView: 'marketing' };
    case 'insights':
    case 'marketing':
      return { tab: 'insights', insightsSubView: 'marketing' };
    case 'product':
      return { tab: 'insights', insightsSubView: 'product' };
    case 'cost':
      return { tab: 'insights', insightsSubView: 'cost' };
    default:
      return null;
  }
}

export function tabToQueryParam(
  tab: GrowthHubTabKey,
  insightsSubView: InsightsSubView,
): 'publish' | 'channels' | 'marketing' | 'product' | 'cost' {
  if (tab === 'insights') return insightsSubView;
  return tab;
}

/**
 * Resolves the active tab and sub-view for the merged Growth & Channels hub.
 * Ensures legacy query parameters (?tab=campaigns|channels|marketing|product|cost) stay
 * compatible while preventing users from landing on an unauthorized blank tab.
 */
export function resolveGrowthHubView({
  routeDefaultTab,
  requestedTab,
  canPublish,
  canViewChannels,
  canViewAnalytics,
}: GrowthHubPermissionInput): ResolvedGrowthHubView {
  const parsed = parseRequestedTab(requestedTab);
  if (
    parsed &&
    isTabAllowed(parsed.tab, canPublish, canViewChannels, canViewAnalytics)
  ) {
    return {
      tab: parsed.tab,
      insightsSubView: parsed.insightsSubView,
      tabQueryParam: tabToQueryParam(parsed.tab, parsed.insightsSubView),
    };
  }

  for (const candidate of fallbackTabOrder(routeDefaultTab)) {
    if (isTabAllowed(candidate, canPublish, canViewChannels, canViewAnalytics)) {
      const subView: InsightsSubView = 'marketing';
      return {
        tab: candidate,
        insightsSubView: subView,
        tabQueryParam: tabToQueryParam(candidate, subView),
      };
    }
  }

  return {
    tab: routeDefaultTab,
    insightsSubView: 'marketing',
    tabQueryParam: routeDefaultTab,
  };
}

/**
 * Maps a campaign contentFormat/channel identifier to a creator platform key
 * used by the Channels tab, or null if the format has no external platform account.
 */
export function mapCampaignToCreatorPlatform(
  contentFormat?: string | null,
  channel?: string | null,
): 'xiaohongshu' | 'douyin' | 'x' | 'bilibili' | 'wechat_oa' | null {
  const raw = `${contentFormat ?? ''} ${channel ?? ''}`.toLowerCase();
  if (raw.includes('xiaohongshu') || raw.includes('xhs') || raw.includes('小红书')) {
    return 'xiaohongshu';
  }
  if (raw.includes('douyin') || raw.includes('抖音')) {
    return 'douyin';
  }
  if (raw.includes('bilibili') || raw.includes('b站') || raw.includes('哔哩')) {
    return 'bilibili';
  }
  if (raw.includes('wechat') || raw.includes('公众号') || raw.includes('微信')) {
    return 'wechat_oa';
  }
  if (
    raw.includes('twitter') ||
    raw.includes('social') ||
    /\bx\b/.test(raw)
  ) {
    return 'x';
  }
  return null;
}
