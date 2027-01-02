import { Navigate, Route, Routes } from 'react-router';
import type { ControlSnapshot, EnterpriseSummary } from '../../api/client';
import { AuditTab } from './AuditTab';
import { CompanyAdminHubPage } from './CompanyAdminHubPage';
import { EvidenceTab } from './EvidenceTab';
import { OperatingHqPage } from './operating-hub/OperatingHqPage';
import { ProjectsTab } from './ProjectsTab';
import { WorksHubPage } from './WorksHubPage';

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
      <Route path="overview" element={<Navigate to="../operating" replace />} />
      <Route path="operating" element={<OperatingHqPage enterprise={enterprise} snapshot={snapshot} />} />
      <Route path="operating/:goalId" element={<OperatingHqPage enterprise={enterprise} snapshot={snapshot} />} />
      <Route
        path="works"
        element={
          <WorksHubPage
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            defaultTab="publish"
          />
        }
      />
      <Route
        path="company-admin"
        element={
          <CompanyAdminHubPage
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            defaultTab="charter"
            onModelsChanged={onModelsChanged}
            onRefresh={onRefresh}
          />
        }
      />

      {/* Backward-compatible aliases for legacy toolbox URLs (preserve query params like ?campaignId= & ?tab=) */}
      <Route
        path="product"
        element={
          <WorksHubPage
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            defaultTab="product"
          />
        }
      />
      <Route
        path="campaigns"
        element={
          <WorksHubPage
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            defaultTab="publish"
          />
        }
      />
      <Route
        path="spaces"
        element={
          <WorksHubPage
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            defaultTab="docs"
          />
        }
      />
      <Route
        path="analytics"
        element={
          <WorksHubPage
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            defaultTab="channels"
          />
        }
      />
      <Route
        path="models"
        element={
          <CompanyAdminHubPage
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            defaultTab="models"
            onModelsChanged={onModelsChanged}
            onRefresh={onRefresh}
          />
        }
      />
      <Route
        path="governance-hub"
        element={
          <CompanyAdminHubPage
            enterprise={enterprise}
            snapshot={snapshot}
            currentUserId={currentUserId}
            defaultTab="charter"
            onModelsChanged={onModelsChanged}
            onRefresh={onRefresh}
          />
        }
      />
      <Route path="team" element={<Navigate to="../company-admin?tab=team" replace />} />
      <Route path="operations" element={<Navigate to="../company-admin?tab=charter" replace />} />
      <Route path="governance" element={<Navigate to="../company-admin?tab=charter" replace />} />
      <Route path="projects" element={<ProjectsTab enterprise={enterprise} snapshot={snapshot} onRefresh={onRefresh} />} />
      <Route path="evidence" element={<EvidenceTab enterprise={enterprise} snapshot={snapshot} />} />
      <Route path="audit" element={<AuditTab enterprise={enterprise} />} />
    </Routes>
  );
}
