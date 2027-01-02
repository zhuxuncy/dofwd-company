import { Plus, ShieldAlert } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { ControlSnapshot, EnterpriseSummary } from '../../api/client';
import { CompanyModelSettings } from '../../components/models/CompanyModelSettings';
import { ToolPageShell, type ToolPageTabItem } from '../../components/ToolPageShell';
import { Segments } from '../../design-system';
import { hasPermission } from '../../lib/permissions';
import { EmergencyModal } from '../../shell/EmergencyModal';
import { AiStaffTab } from './AiStaffTab';
import { AuditTab } from './AuditTab';
import { MembersTab } from './MembersTab';
import { GovernanceRulesPanel } from './operating-hub/GovernanceRulesPanel';
import { ProjectsTab } from './ProjectsTab';

export type CompanyAdminTabKey = 'charter' | 'ai-staff' | 'team' | 'models' | 'audit';

export function CompanyAdminHubPage({
  enterprise,
  snapshot,
  currentUserId,
  defaultTab = 'charter',
  onModelsChanged,
  onRefresh,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
  currentUserId?: string;
  defaultTab?: CompanyAdminTabKey;
  onModelsChanged?: () => void;
  onRefresh: () => Promise<void>;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [emergencyOpen, setEmergencyOpen] = useState(false);
  const [teamSubView, setTeamSubView] = useState<'members' | 'projects'>(() =>
    searchParams.get('sub') === 'projects' ? 'projects' : 'members',
  );
  const [inviteTrigger, setInviteTrigger] = useState(0);
  const [createProjectTrigger, setCreateProjectTrigger] = useState(0);

  const canManageCharter = enterprise.role === 'owner' || enterprise.role === 'admin';
  const canManageMembers = hasPermission(enterprise, 'members:manage');
  const canManageBudget = hasPermission(enterprise, 'budget:manage');
  const canStop = hasPermission(enterprise, 'governance:stop');

  const tabs: ToolPageTabItem[] = [
    { id: 'charter', label: '公司章程' },
    ...(canManageMembers ? [{ id: 'ai-staff', label: 'AI 员工' }] : []),
    ...(canManageMembers || canManageBudget ? [{ id: 'team', label: '成员与项目' }] : []),
    { id: 'models', label: '模型配置' },
    ...(canStop ? [{ id: 'audit', label: '审计与记录' }] : []),
  ];

  const requestedTab = searchParams.get('tab') as CompanyAdminTabKey | 'members' | 'projects' | null;
  let normalizedRequested: CompanyAdminTabKey | null = null;
  if (requestedTab === 'members' || requestedTab === 'projects') {
    normalizedRequested = 'team';
  } else if (
    requestedTab === 'charter' ||
    requestedTab === 'ai-staff' ||
    requestedTab === 'team' ||
    requestedTab === 'models' ||
    requestedTab === 'audit'
  ) {
    normalizedRequested = requestedTab;
  }

  const effectiveTab: CompanyAdminTabKey =
    normalizedRequested && tabs.some((t) => t.id === normalizedRequested)
      ? normalizedRequested
      : tabs.some((t) => t.id === defaultTab)
        ? defaultTab
        : ((tabs[0]?.id as CompanyAdminTabKey | undefined) ?? 'charter');

  const handleTabChange = useCallback(
    (next: string) => {
      const params = new URLSearchParams(searchParams);
      params.set('tab', next);
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const headerActions = (
    <>
      {effectiveTab === 'team' && teamSubView === 'members' && canManageMembers && (
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          onClick={() => setInviteTrigger((n) => n + 1)}
        >
          <Plus size={14} /> 邀请成员
        </button>
      )}
      {effectiveTab === 'team' && teamSubView === 'projects' && canManageBudget && (
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          onClick={() => setCreateProjectTrigger((n) => n + 1)}
        >
          <Plus size={14} /> 新建项目
        </button>
      )}
      {canStop && (
        <button
          type="button"
          className="ui-btn ui-btn-sm ui-btn-danger"
          onClick={() => setEmergencyOpen(true)}
          title="独立紧急停派 / 人工接管 (⌘.)"
        >
          <ShieldAlert size={14} /> 紧急停派 / 接管
        </button>
      )}
    </>
  );

  return (
    <ToolPageShell
      title="公司管理"
      subtitle="统一管理治理章程与放行红线、AI 员工能力包与差异策略、成员权限与预算、模型池及审计日志。"
      tabs={tabs}
      activeTab={effectiveTab}
      onTabChange={handleTabChange}
      tabsLabel="公司管理分组"
      actions={headerActions}
    >
      {effectiveTab === 'charter' && (
        <div className="df-ui">
          <GovernanceRulesPanel
            enterpriseId={enterprise.id}
            canManage={canManageCharter}
            onChanged={() => void onRefresh()}
          />
        </div>
      )}

      {effectiveTab === 'ai-staff' && canManageMembers && (
        <AiStaffTab enterprise={enterprise} snapshot={snapshot} />
      )}

      {effectiveTab === 'team' && (canManageMembers || canManageBudget) && (
        <div className="df-ui df-stack" style={{ gap: 14 }}>
          {canManageMembers && canManageBudget && (
            <div className="row" style={{ justifyContent: 'flex-start' }}>
              <Segments
                label="切换成员与项目"
                value={teamSubView}
                onChange={(v) => setTeamSubView(v as 'members' | 'projects')}
                options={[
                  { id: 'members', label: '团队成员' },
                  { id: 'projects', label: '项目与预算' },
                ]}
              />
            </div>
          )}
          {teamSubView === 'members' && canManageMembers ? (
            <MembersTab
              enterprise={enterprise}
              currentUserId={currentUserId}
              externalInviteTrigger={inviteTrigger}
              hideInlineInviteButton
              onEnterpriseRefresh={onRefresh}
            />
          ) : canManageBudget ? (
            <ProjectsTab
              enterprise={enterprise}
              snapshot={snapshot}
              externalCreateTrigger={createProjectTrigger}
              hideInlineCreateButton
              onRefresh={onRefresh}
            />
          ) : null}
        </div>
      )}

      {effectiveTab === 'models' && (
        <CompanyModelSettings enterprise={enterprise} onChanged={onModelsChanged} />
      )}

      {effectiveTab === 'audit' && canStop && <AuditTab enterprise={enterprise} />}

      <EmergencyModal
        open={emergencyOpen}
        enterpriseId={enterprise.id}
        projects={snapshot.projects}
        onClose={() => setEmergencyOpen(false)}
        onDone={onRefresh}
      />
    </ToolPageShell>
  );
}
