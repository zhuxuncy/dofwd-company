import { Download, Lightbulb, Plus, Sparkles } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { ControlSnapshot, EnterpriseSummary } from '../../api/client';
import { ToolPageShell, type ToolPageTabItem } from '../../components/ToolPageShell';
import { downloadCsvFile } from '../../components/usage/UsageFormatting';
import { hasAnyPermission, hasPermission } from '../../lib/permissions';
import { CreatorChannelsPanel } from './channels/CreatorChannelsPanel';
import { CampaignPublishPanel } from './growth/CampaignPublishPanel';
import {
  resolveGrowthHubView,
  tabToQueryParam,
  type GrowthHubTabKey,
  type InsightsSubView,
} from './growth/growthHubState';
import { InsightsAndCostPanel } from './growth/InsightsAndCostPanel';

export function GrowthHubTab({
  enterprise,
  snapshot,
  currentUserId,
  defaultTab = 'publish',
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
  currentUserId?: string;
  defaultTab?: 'publish' | 'channels';
}) {
  const [searchParams, setSearchParams] = useSearchParams();

  const canPublish = hasAnyPermission(enterprise, ['campaign:create', 'campaign:review']);
  const canCreateCampaign = hasPermission(enterprise, 'campaign:create');
  const canViewChannels = hasAnyPermission(enterprise, ['channels:view', 'channels:manage']);
  const canManageChannels = hasPermission(enterprise, 'channels:manage');
  const canViewAnalytics = hasPermission(enterprise, 'analytics:view');

  const requestedTab = searchParams.get('tab');
  const resolved = resolveGrowthHubView({
    routeDefaultTab: defaultTab,
    requestedTab,
    canPublish,
    canViewChannels,
    canViewAnalytics,
  });

  const activeTab = resolved.tab;
  const insightsSubView = resolved.insightsSubView;

  const [publishSummary, setPublishSummary] = useState<{ total: number; alertCount: number }>({
    total: 0,
    alertCount: 0,
  });
  const [channelAccountCount, setChannelAccountCount] = useState<number | undefined>(undefined);
  const [usageRange, setUsageRange] = useState<'7d' | '30d' | 'month' | 'all'>('30d');
  const [createCampaignTrigger, setCreateCampaignTrigger] = useState(0);
  const [ideasTrigger, setIdeasTrigger] = useState(0);
  const [createAccountTrigger, setCreateAccountTrigger] = useState(0);
  const [insightTrigger, setInsightTrigger] = useState(0);
  const [extractTrigger, setExtractTrigger] = useState(0);
  const [productCreateTrigger, setProductCreateTrigger] = useState(0);
  const [productDocsTrigger, setProductDocsTrigger] = useState(0);
  const [insightBusy, setInsightBusy] = useState<{ insightBusy: boolean; extractBusy: boolean }>({
    insightBusy: false,
    extractBusy: false,
  });

  const handleSummaryChange = useCallback(
    (summary: { total: number; alertCount: number }) => {
      setPublishSummary((prev) =>
        prev.total === summary.total && prev.alertCount === summary.alertCount ? prev : summary,
      );
    },
    [],
  );

  const navigateTab = useCallback(
    (nextTab: GrowthHubTabKey, nextSubView: InsightsSubView = 'marketing') => {
      const params = new URLSearchParams(searchParams);
      params.set('tab', tabToQueryParam(nextTab, nextSubView));
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const tabs: ToolPageTabItem[] = [
    ...(canPublish
      ? [
          {
            id: 'publish',
            label: '推广发布',
            count: publishSummary.total,
            alertCount: publishSummary.alertCount,
          },
        ]
      : []),
    ...(canViewChannels
      ? [{ id: 'channels', label: '渠道账号', count: channelAccountCount }]
      : []),
    ...(canViewAnalytics ? [{ id: 'insights', label: '效果与成本' }] : []),
  ];

  const headerActions =
    activeTab === 'publish' && canCreateCampaign ? (
      <>
        <button
          type="button"
          className="ui-btn ui-btn-sm"
          onClick={() => setIdeasTrigger((n) => n + 1)}
        >
          <Sparkles size={14} /> AI 灵感选题
        </button>
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          onClick={() => setCreateCampaignTrigger((n) => n + 1)}
        >
          <Plus size={14} /> 新建推广内容
        </button>
      </>
    ) : activeTab === 'channels' && canManageChannels ? (
      <button
        type="button"
        className="ui-btn ui-btn-primary"
        onClick={() => setCreateAccountTrigger((n) => n + 1)}
      >
        <Plus size={14} /> 接入账号
      </button>
    ) : activeTab === 'insights' && insightsSubView === 'marketing' && canViewAnalytics ? (
      <>
        <button
          type="button"
          className="ui-btn ui-btn-sm"
          disabled={insightBusy.extractBusy}
          onClick={() => setExtractTrigger((n) => n + 1)}
        >
          <Lightbulb size={14} /> {insightBusy.extractBusy ? '提炼中…' : '提炼经验候选'}
        </button>
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          disabled={insightBusy.insightBusy}
          onClick={() => setInsightTrigger((n) => n + 1)}
        >
          <Sparkles size={14} /> {insightBusy.insightBusy ? '分析中…' : 'AI 复盘建议'}
        </button>
      </>
    ) : activeTab === 'insights' && insightsSubView === 'product' && canManageChannels ? (
      <>
        <button
          type="button"
          className="ui-btn ui-btn-sm"
          onClick={() => setProductDocsTrigger((n) => n + 1)}
        >
          对接文档
        </button>
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          onClick={() => setProductCreateTrigger((n) => n + 1)}
        >
          <Plus size={14} /> 接入数据源
        </button>
      </>
    ) : activeTab === 'insights' && insightsSubView === 'cost' && canViewAnalytics ? (
      <button
        type="button"
        className="ui-btn ui-btn-sm"
        onClick={() =>
          downloadCsvFile(
            `/api/enterprises/${enterprise.id}/usage/export.csv?range=${usageRange}`,
            `${enterprise.slug}-usage-${usageRange}.csv`,
          )
        }
      >
        <Download size={14} /> 导出成本 CSV
      </button>
    ) : null;

  return (
    <ToolPageShell
      title="推广与渠道"
      subtitle="统一承接内容审稿发布、5 大创作者渠道同步，以及推广效果与模型成本复盘。"
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={(id) => navigateTab(id as GrowthHubTabKey, insightsSubView)}
      tabsLabel="推广与渠道分组"
      actions={headerActions}
    >
      {activeTab === 'publish' && canPublish ? (
        <CampaignPublishPanel
          enterprise={enterprise}
          snapshot={snapshot}
          currentUserId={currentUserId}
          externalCreateTrigger={createCampaignTrigger}
          externalIdeasTrigger={ideasTrigger}
          onSummaryChange={handleSummaryChange}
          onOpenChannelsTab={() => navigateTab('channels')}
        />
      ) : activeTab === 'channels' && canViewChannels ? (
        <CreatorChannelsPanel
          enterprise={enterprise}
          externalCreateTrigger={createAccountTrigger}
          onAccountCountChange={setChannelAccountCount}
        />
      ) : activeTab === 'insights' && canViewAnalytics ? (
        <InsightsAndCostPanel
          enterprise={enterprise}
          snapshot={snapshot}
          subView={insightsSubView}
          onSubViewChange={(next) => navigateTab('insights', next)}
          usageRange={usageRange}
          onUsageRangeChange={setUsageRange}
          externalInsightTrigger={insightTrigger}
          externalExtractTrigger={extractTrigger}
          externalProductCreateTrigger={productCreateTrigger}
          externalProductDocsTrigger={productDocsTrigger}
          onOpenPublishTab={() => navigateTab('publish')}
          onBusyChange={setInsightBusy}
        />
      ) : null}
    </ToolPageShell>
  );
}
