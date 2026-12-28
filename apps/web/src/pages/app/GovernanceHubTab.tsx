import { Plus, ShieldAlert } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { ControlSnapshot, EnterpriseSummary } from '../../api/client';
import { ToolPageShell, type ToolPageTabItem } from '../../components/ToolPageShell';
import { hasPermission } from '../../lib/permissions';
import { EmergencyModal } from '../../shell/EmergencyModal';
import { AiStaffTab } from './AiStaffTab';
import { AuditTab } from './AuditTab';
import { MembersTab } from './MembersTab';
import { ProjectsTab } from './ProjectsTab';

type HubSection = 'members' | 'ai-staff' | 'projects' | 'audit';

export function GovernanceHubTab({
  enterprise,
  snapshot,
  currentUserId,
  onRefresh,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
  currentUserId?: string;
  onRefresh: () => Promise<void>;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [emergencyOpen, setEmergencyOpen] = useState(false);
  const [inviteTrigger, setInviteTrigger] = useState(0);
  const [createProjectTrigger, setCreateProjectTrigger] = useState(0);

  const canManageMembers = hasPermission(enterprise, 'members:manage');
  const canManageBudget = hasPermission(enterprise, 'budget:manage');
  const canStop = hasPermission(enterprise, 'governance:stop');

  const tabs: ToolPageTabItem[] = [
    ...(canManageMembers ? [{ id: 'members', label: '团队成员' }] : []),
    ...(canManageMembers ? [{ id: 'ai-staff', label: 'AI 员工' }] : []),
    ...(canManageBudget ? [{ id: 'projects', label: '项目与预算' }] : []),
    ...(canStop ? [{ id: 'audit', label: '审计日志' }] : []),
  ];

  const requestedTab = searchParams.get('tab') as HubSection | null;
  const effectiveSection: HubSection =
    requestedTab && tabs.some((t) => t.id === requestedTab)
      ? requestedTab
      : ((tabs[0]?.id as HubSection | undefined) ?? 'members');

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
      {effectiveSection === 'members' && canManageMembers && (
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          onClick={() => setInviteTrigger((n) => n + 1)}
        >
          <Plus size={14} /> 邀请成员
        </button>
      )}
      {effectiveSection === 'projects' && canManageBudget && (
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
      title="团队治理"
      subtitle="管理真人成员权限与双人复核、标配 AI 员工与技能包、项目预算及审计日志。"
      tabs={tabs}
      activeTab={effectiveSection}
      onTabChange={handleTabChange}
      tabsLabel="团队治理分组"
      actions={headerActions}
    >
      {effectiveSection === 'members' && canManageMembers && (
        <MembersTab
          enterprise={enterprise}
          currentUserId={currentUserId}
          externalInviteTrigger={inviteTrigger}
          hideInlineInviteButton
          onEnterpriseRefresh={onRefresh}
        />
      )}
      {effectiveSection === 'ai-staff' && canManageMembers && (
        <AiStaffTab enterprise={enterprise} snapshot={snapshot} />
      )}
      {effectiveSection === 'projects' && canManageBudget && (
        <ProjectsTab
          enterprise={enterprise}
          snapshot={snapshot}
          externalCreateTrigger={createProjectTrigger}
          hideInlineCreateButton
          onRefresh={onRefresh}
        />
      )}
      {effectiveSection === 'audit' && canStop && <AuditTab enterprise={enterprise} />}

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
