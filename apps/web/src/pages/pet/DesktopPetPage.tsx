import { LocalStoragePetAdapter, PetStage, type PetWorkStateSignal } from '@dofwd-company/pet-engine';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { apiRequest } from '../../api/client';
import { EnterprisePetAdapter } from '../../components/pet/EnterprisePetAdapter';

declare global {
  interface Window {
    dofwdPetDesktop?: {
      setIgnoreMouseEvents: (ignore: boolean) => void;
      notify: (payload: { title: string; body: string; sessionId?: string | null }) => void;
      focusHostWorkspace: (sessionId?: string | null) => void;
      onTrayAction: (handler: (action: string) => void) => () => void;
    };
  }
}

/**
 * Transparent always-on-top desktop shell renderer (/pet/desktop).
 * Kept ready for the future unified DoFwd Desktop client.
 */
export function DesktopPetPage() {
  const [params] = useSearchParams();
  const enterpriseId = params.get('enterpriseId');
  const standalone = params.get('standalone') === '1' || !enterpriseId;
  const [workState, setWorkState] = useState<PetWorkStateSignal>({
    state: 'idle',
    headline: '',
    updatedAt: new Date().toISOString(),
  });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    document.documentElement.classList.add('is-pet-desktop');
    document.body.classList.add('is-pet-desktop');
    return () => {
      document.documentElement.classList.remove('is-pet-desktop');
      document.body.classList.remove('is-pet-desktop');
    };
  }, []);

  const adapter = useMemo(() => {
    const bridge = window.dofwdPetDesktop;
    if (standalone || !enterpriseId) {
      const local = new LocalStoragePetAdapter('desktop_transparent');
      return Object.assign(local, {
        setMouseIgnore: (ignore: boolean) => bridge?.setIgnoreMouseEvents(ignore),
        notify: (payload: { title: string; body: string; sessionId?: string | null }) => bridge?.notify(payload),
        openWorkspace: (sessionId?: string | null) => bridge?.focusHostWorkspace(sessionId),
      });
    }
    return new EnterprisePetAdapter({
      enterpriseId,
      mode: 'desktop_transparent',
      onMouseIgnore: (ignore) => bridge?.setIgnoreMouseEvents(ignore),
      onNotify: (payload) => bridge?.notify(payload),
      onOpenWorkspace: (sessionId) => bridge?.focusHostWorkspace(sessionId),
    });
  }, [enterpriseId, standalone]);

  useEffect(() => {
    if (standalone || !enterpriseId) return;
    let alive = true;
    const poll = () => {
      apiRequest<{ workState: PetWorkStateSignal }>(`/api/enterprises/${enterpriseId}/pet/status-feed`)
        .then((res) => {
          if (alive) setWorkState(res.workState);
        })
        .catch(() => undefined);
    };
    poll();
    const timer = window.setInterval(poll, 10_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [enterpriseId, standalone]);

  useEffect(() => {
    const bridge = window.dofwdPetDesktop;
    if (!bridge) return;
    return bridge.onTrayAction((action) => {
      if (action === 'reload') setReloadToken((v) => v + 1);
      else if (action === 'settings') bridge.focusHostWorkspace(null);
    });
  }, []);

  return (
    <PetStage
      adapter={adapter}
      workState={workState}
      reloadToken={reloadToken}
      onOpenSettings={() => window.dofwdPetDesktop?.focusHostWorkspace(null)}
      onWorkSessionFocus={(sid) => window.dofwdPetDesktop?.focusHostWorkspace(sid)}
    />
  );
}
