import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('dofwdPetDesktop', {
  setIgnoreMouseEvents: (ignore: boolean) => {
    ipcRenderer.send('pet:set-ignore-mouse', Boolean(ignore));
  },
  notify: (payload: { title: string; body: string; sessionId?: string | null }) => {
    ipcRenderer.send('pet:notify', payload);
  },
  focusHostWorkspace: (sessionId?: string | null) => {
    ipcRenderer.send('pet:focus-host', { sessionId: sessionId ?? null });
  },
  onTrayAction: (handler: (action: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: string) => handler(action);
    ipcRenderer.on('pet:tray-action', listener);
    return () => {
      ipcRenderer.removeListener('pet:tray-action', listener);
    };
  },
});
