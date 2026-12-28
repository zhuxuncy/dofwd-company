import { MotionConfig } from 'motion/react';
import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useMatch, useNavigate } from 'react-router';
import {
  apiRequest,
  type ControlSnapshot,
  type EnterpriseSummary,
  type UserInfo,
} from './api/client';
import { PageLoadingScreen } from './components/AppLoading';
import { ToastProvider } from './components/ToastProvider';
import { AdminRoutes } from './pages/admin/AdminRoutes';
import { AgentChatWorkspace } from './pages/app/chat/AgentChatWorkspace';
import { CompanyWorkspace } from './pages/app/CompanyWorkspace';
import { CreateEnterprisePage } from './pages/app/CreateEnterprisePage';
import { EnterprisesHubPage } from './pages/app/EnterprisesHubPage';
import { AdminLoginPage } from './pages/auth/AdminLoginPage';
import { LoginPage } from './pages/auth/LoginPage';
import { RegisterPage } from './pages/auth/RegisterPage';
import { DesktopPetPage } from './pages/pet/DesktopPetPage';
import { InviteAcceptPage } from './pages/public/InviteAcceptPage';
import { PublicLandingPage } from './pages/public/PublicLandingPage';
import { HubShell } from './shell/HubShell';

const SECTION_TITLES: Record<string, string> = {
  '': '任务工作台',
  overview: '概览',
  operating: '经营总览',
  product: '知识与产品',
  campaigns: '推广与渠道',
  spaces: '文件与草稿',
  analytics: '推广与渠道',
  'governance-hub': '团队治理',
  team: '团队治理',
  projects: '推广项目',
  operations: '运营与协同',
  evidence: '证据素材库',
  governance: '治理与权限',
  models: '公司模型',
  audit: '审计日志',
};

function WorkspaceContainer() {
  const navigate = useNavigate();
  const matchCompany = useMatch('/app/c/:enterpriseId/*');
  const matchNew = useMatch('/app/new');
  const routeEnterpriseId = matchCompany?.params.enterpriseId ?? null;
  const subSegment = (matchCompany?.params['*'] ?? '').split('/')[0] ?? '';

  const [user, setUser] = useState<UserInfo | null>(null);
  const [enterprises, setEnterprises] = useState<EnterpriseSummary[]>([]);
  const [snapshot, setSnapshot] = useState<ControlSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [modelsRevision, setModelsRevision] = useState(0);

  const loadSnapshot = useCallback(async (enterpriseId: string | null) => {
    if (!enterpriseId) {
      setSnapshot(null);
      return;
    }
    const snap = await apiRequest<ControlSnapshot>(`/api/enterprises/${enterpriseId}/control`);
    setSnapshot(snap);
  }, []);

  const refreshAll = useCallback(
    async (preferId?: string) => {
      const me = await apiRequest<{ user: UserInfo }>('/api/auth/me');
      setUser(me.user);
      const list = await apiRequest<{ enterprises: EnterpriseSummary[] }>('/api/enterprises');
      setEnterprises(list.enterprises);

      const targetId = preferId ?? routeEnterpriseId;
      if (targetId && list.enterprises.some((e) => e.id === targetId)) {
        await loadSnapshot(targetId);
      } else {
        setSnapshot(null);
      }
    },
    [routeEnterpriseId, loadSnapshot],
  );

  useEffect(() => {
    refreshAll()
      .catch(() => navigate('/login'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!user) return;
    if (routeEnterpriseId && enterprises.some((e) => e.id === routeEnterpriseId)) {
      void loadSnapshot(routeEnterpriseId);
    } else {
      setSnapshot(null);
    }
  }, [routeEnterpriseId, enterprises, user, loadSnapshot]);

  if (loading || !user) {
    return <PageLoadingScreen label="正在加载工作台…" fullscreen />;
  }

  const activeEnterprise = routeEnterpriseId
    ? (enterprises.find((e) => e.id === routeEnterpriseId) ?? null)
    : null;

  // Unified Three-Column Agent Chat Shell for ALL company routes (including toolbox sub-pages)
  if (routeEnterpriseId && activeEnterprise) {
    const toolContent =
      subSegment !== '' ? (
        snapshot ? (
          <Routes>
            <Route
              path="c/:enterpriseId/*"
              element={
                <CompanyWorkspace
                  enterprise={activeEnterprise}
                  snapshot={snapshot}
                  currentUserId={user.id}
                  modelsRevision={modelsRevision}
                  onModelsChanged={() => setModelsRevision((v) => v + 1)}
                  onRefresh={() => refreshAll(activeEnterprise.id)}
                />
              }
            />
          </Routes>
        ) : (
          <PageLoadingScreen label="正在读取 AI 公司空间…" />
        )
      ) : undefined;

    return (
      <AgentChatWorkspace
        user={user}
        enterprises={enterprises}
        enterprise={activeEnterprise}
        snapshot={snapshot}
        subSegment={subSegment}
        currentSectionTitle={SECTION_TITLES[subSegment] ?? '任务工作台'}
        toolContent={toolContent}
        onRefresh={() => refreshAll(activeEnterprise.id)}
      />
    );
  }

  // Standalone Hub / Create layout (no sidebar)
  return (
    <HubShell
      user={user}
      enterprises={enterprises}
      backTo={matchNew ? '/app' : undefined}
    >
      <Routes>
        <Route index element={<EnterprisesHubPage enterprises={enterprises} onRefresh={() => refreshAll()} />} />
        <Route path="settings/models" element={<Navigate to="/app" replace />} />
        <Route
          path="new"
          element={
            <CreateEnterprisePage
              onCreated={async (id) => {
                await refreshAll(id);
                navigate(`/app/c/${id}`);
              }}
            />
          }
        />
        <Route path="*" element={<Navigate to="/app" replace />} />
      </Routes>
    </HubShell>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <ToastProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<Navigate to="/app" replace />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/admin/login" element={<AdminLoginPage />} />
            <Route path="/admin/*" element={<AdminRoutes />} />
            <Route path="/p/:enterpriseSlug/:campaignSlug" element={<PublicLandingPage />} />
            <Route path="/invite/:token" element={<InviteAcceptPage />} />
            <Route path="/pet" element={<Navigate to="/app" replace />} />
            <Route path="/pet/desktop" element={<DesktopPetPage />} />
            <Route path="/app/*" element={<WorkspaceContainer />} />
          </Routes>
        </BrowserRouter>
      </ToastProvider>
    </MotionConfig>
  );
}
