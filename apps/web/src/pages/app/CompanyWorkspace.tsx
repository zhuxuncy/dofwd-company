import { Navigate, Route, Routes } from 'react-router';
import type { ControlSnapshot, EnterpriseSummary } from '../../api/client';
import { CompanyModelSettings } from '../../components/models/CompanyModelSettings';
import { AuditTab } from './AuditTab';
import { EvidenceTab } from './EvidenceTab';
import { GovernanceHubTab } from './GovernanceHubTab';
import { GrowthHubTab } from './GrowthHubTab';
import { MemberSpacesTab } from './MemberSpacesTab';
import { OperatingOverviewTab } from './OperatingOverviewTab';
import { OverviewTab } from './OverviewTab';
import { ProductProfileTab } from './ProductProfileTab';
import { ProjectsTab } from './ProjectsTab';

export function CompanyWorkspace({
  enterprise,
  snapshot,
  currentUserId,
  modelsRevision = 0,
  onModelsChanged,
  onRefresh,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
  currentUserId?: string;
  modelsRevision?: number;
  onModelsChanged?: () => void;
  onRefresh: () => Promise<void>;
}) {
  return (
    <Routes>
      <Route
        path="overview"
        element={
          <OverviewTab
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            modelsRevision={modelsRevision}
            onRefresh={onRefresh}
          />
        }
      />
      <Route path="operating" element={<OperatingOverviewTab enterprise={enterprise} snapshot={snapshot} />} />
      <Route path="product" element={<ProductProfileTab enterprise={enterprise} snapshot={snapshot} />} />
      <Route
        path="campaigns"
        element={
          <GrowthHubTab
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            defaultTab="publish"
          />
        }
      />
      <Route
        path="spaces"
        element={<MemberSpacesTab enterprise={enterprise} currentUserId={currentUserId} />}
      />
      <Route
        path="analytics"
        element={
          <GrowthHubTab
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            defaultTab="channels"
          />
        }
      />
      <Route
        path="models"
        element={<CompanyModelSettings enterprise={enterprise} onChanged={onModelsChanged} />}
      />
      <Route
        path="governance-hub"
        element={
          <GovernanceHubTab
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            onRefresh={onRefresh}
          />
        }
      />
      {/* Legacy nine-role governance routes redirect to the streamlined hub */}
      <Route path="team" element={<Navigate to="../governance-hub" replace />} />
      <Route path="operations" element={<Navigate to="../governance-hub" replace />} />
      <Route path="governance" element={<Navigate to="../governance-hub" replace />} />
      {/* Legacy direct routes retained for full compatibility */}
      <Route path="projects" element={<ProjectsTab enterprise={enterprise} snapshot={snapshot} onRefresh={onRefresh} />} />
      <Route path="evidence" element={<EvidenceTab enterprise={enterprise} snapshot={snapshot} />} />
      <Route path="audit" element={<AuditTab enterprise={enterprise} />} />
    </Routes>
  );
}
