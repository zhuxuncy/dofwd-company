import { Download, Lightbulb, Plus, Sparkles } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { ControlSnapshot, EnterpriseSummary } from '../../api/client';
import { ToolPageShell, type ToolPageTabItem } from '../../components/ToolPageShell';
import { downloadCsvFile } from '../../components/usage/UsageFormatting';
import { Segments } from '../../design-system';
import { getVisibleCompanySections, hasAnyPermission, hasPermission } from '../../lib/permissions';
import { CreatorChannelsPanel } from './channels/CreatorChannelsPanel';
import { CampaignPublishPanel } from './growth/CampaignPublishPanel';
import type { InsightsSubView } from './growth/growthHubState';
import { InsightsAndCostPanel } from './growth/InsightsAndCostPanel';
import { MemberSpacesTab } from './MemberSpacesTab';
import { ProductProfileTab } from './ProductProfileTab';

export type WorksHubTabKey = 'publish' | 'channels' | 'docs' | 'product';

function resolveWorksTab(
  requested: string | null,
  defaultTab: WorksHubTabKey,
  available: WorksHubTabKey[],
): WorksHubTabKey {
  if (requested === 'insights' || requested === 'channels') {
    return available.includes('channels') ? 'channels' : (available[0] ?? 'publish');
  }
  if (
    requested === 'publish' ||
    requested === 'docs' ||
    requested === 'product'
  ) {
    if (available.includes(requested)) return requested;
  }
  if (available.includes(defaultTab)) return defaultTab;
  return available[0] ?? 'publish';
}

export function WorksHubPage({
  enterprise,
  snapshot,
  currentUserId,
  defaultTab = 'publish',
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
  currentUserId?: string;
  defaultTab?: WorksHubTabKey;
}) {
  const [searchParams, setSearchParams] = useSearchParams();

  const canPublish = hasAnyPermission(enterprise, ['campaign:create', 'campaign:review']);
  const canCreateCampaign = hasPermission(enterprise, 'campaign:create');
  const canViewChannels = hasAnyPermission(enterprise, ['channels:view', 'channels:manage']);
  const canManageChannels = hasPermission(enterprise, 'channels:manage');
  const canViewAnalytics = hasPermission(enterprise, 'analytics:view');
  const canViewProduct = getVisibleCompanySections(enterprise).product;

  const availableTabs: WorksHubTabKey[] = [];
  if (canPublish) availableTabs.push('publish');
  if (canViewChannels || canViewAnalytics) availableTabs.push('channels');
  availableTabs.push('docs');
  if (canViewProduct) availableTabs.push('product');

  const requestedTab = searchParams.get('tab');
  const activeTab = resolveWorksTab(requestedTab, defaultTab, availableTabs);

  const [channelSubMode, setChannelSubMode] = useState<'accounts' | 'insights'>(() =>
    requestedTab === 'insights' || (!canViewChannels && canViewAnalytics) ? 'insights' : 'accounts',
  );
  const [insightsSubView, setInsightsSubView] = useState<InsightsSubView>('marketing');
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
    (nextTab: WorksHubTabKey) => {
      const params = new URLSearchParams(searchParams);
      params.set('tab', nextTab);
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const tabs: ToolPageTabItem[] = [
    ...(canPublish
      ? [
          {
            id: 'publish',
            label: '推广作品',
            count: publishSummary.total,
            alertCount: publishSummary.alertCount,
          },
        ]
      : []),
    ...(canViewChannels || canViewAnalytics
      ? [{ id: 'channels', label: '渠道与效果', count: channelAccountCount }]
      : []),
    { id: 'docs', label: '调研与文档' },
    ...(canViewProduct ? [{ id: 'product', label: '产品与知识库' }] : []),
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
    ) : activeTab === 'channels' && channelSubMode === 'accounts' && canManageChannels ? (
      <button
        type="button"
        className="ui-btn ui-btn-primary"
        onClick={() => setCreateAccountTrigger((n) => n + 1)}
      >
        <Plus size={14} /> 接入账号
      </button>
    ) : activeTab === 'channels' && channelSubMode === 'insights' && insightsSubView === 'marketing' && canViewAnalytics ? (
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
    ) : activeTab === 'channels' && channelSubMode === 'insights' && insightsSubView === 'product' && canManageChannels ? (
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
    ) : activeTab === 'channels' && channelSubMode === 'insights' && insightsSubView === 'cost' && canViewAnalytics ? (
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
      title="作品与资料"
      subtitle="统一管理推广作品与发布回填、创作者渠道与效果复盘、调研文档草稿及产品事实知识库。"
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={(id) => navigateTab(id as WorksHubTabKey)}
      tabsLabel="作品与资料分组"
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
          onOpenChannelsTab={() => {
            setChannelSubMode('accounts');
            navigateTab('channels');
          }}
        />
      ) : activeTab === 'channels' ? (
        <div className="df-ui df-stack" style={{ gap: 14 }}>
          {canViewChannels && canViewAnalytics && (
            <div className="row" style={{ justifyContent: 'flex-start' }}>
              <Segments
                label="切换渠道账号与效果复盘"
                value={channelSubMode}
                onChange={(v) => setChannelSubMode(v as 'accounts' | 'insights')}
                options={[
                  { id: 'accounts', label: '渠道账号同步' },
                  { id: 'insights', label: '效果与成本复盘' },
                ]}
              />
            </div>
          )}
          {channelSubMode === 'accounts' && canViewChannels ? (
            <CreatorChannelsPanel
              enterprise={enterprise}
              externalCreateTrigger={createAccountTrigger}
              onAccountCountChange={setChannelAccountCount}
            />
          ) : canViewAnalytics ? (
            <InsightsAndCostPanel
              enterprise={enterprise}
              snapshot={snapshot}
              subView={insightsSubView}
              onSubViewChange={setInsightsSubView}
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
        </div>
      ) : activeTab === 'docs' ? (
        <MemberSpacesTab enterprise={enterprise} currentUserId={currentUserId} />
      ) : activeTab === 'product' && canViewProduct ? (
        <ProductProfileTab enterprise={enterprise} snapshot={snapshot} />
      ) : null}
    </ToolPageShell>
  );
}
