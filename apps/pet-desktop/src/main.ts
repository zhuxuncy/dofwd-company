import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  screen,
  shell,
  Tray,
} from 'electron';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_ORIGIN = process.env.DOFWD_COMPANY_WEB_URL || 'http://127.0.0.1:5190';
const INITIAL_ENTERPRISE_ID = process.env.DOFWD_COMPANY_ENTERPRISE_ID || '';

let petWindow: BrowserWindow | null = null;
let hostWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let currentDisplayIndex = 0;
let standaloneMode = process.argv.includes('--standalone');

function extractFocusSessionArg(argv: string[]): string | null {
  const found = argv.find((arg) => arg.startsWith('--focus-session='));
  return found ? found.slice('--focus-session='.length) || null : null;
}

function buildPetUrl(): string {
  const url = new URL('/pet/desktop', WEB_ORIGIN);
  if (standaloneMode) {
    url.searchParams.set('standalone', '1');
  } else if (INITIAL_ENTERPRISE_ID) {
    url.searchParams.set('enterpriseId', INITIAL_ENTERPRISE_ID);
  }
  return url.toString();
}

function buildWorkspaceUrl(sessionId?: string | null): string {
  if (INITIAL_ENTERPRISE_ID) {
    const base = new URL(`/app/c/${INITIAL_ENTERPRISE_ID}`, WEB_ORIGIN);
    if (sessionId) base.searchParams.set('session', sessionId);
    return base.toString();
  }
  return new URL('/app', WEB_ORIGIN).toString();
}

function createTrayIcon() {
  // Minimal 16x16 amber robot icon encoded as inline SVG data URL (zero external file dependency).
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect x="3" y="6" width="10" height="8" rx="2" fill="#eab308" stroke="#78350f" stroke-width="1"/><circle cx="6" cy="4" r="2" fill="#64748b"/><circle cx="10" cy="4" r="2" fill="#64748b"/><circle cx="6" cy="4" r="1" fill="#0f172a"/><circle cx="10" cy="4" r="1" fill="#0f172a"/></svg>`;
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
}

function focusOrOpenHostWorkspace(sessionId?: string | null): void {
  const targetUrl = buildWorkspaceUrl(sessionId);
  if (hostWindow && !hostWindow.isDestroyed()) {
    if (hostWindow.isMinimized()) hostWindow.restore();
    hostWindow.show();
    hostWindow.focus();
    void hostWindow.loadURL(targetUrl);
    return;
  }
  hostWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    title: 'DoFwd AI 公司工作台',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  hostWindow.on('closed', () => {
    hostWindow = null;
  });
  void hostWindow.loadURL(targetUrl);
}

/**
 * Brings the host window to the foreground via the single-instance lock mechanism
 * by relaunching the app binary with --focus-session, avoiding OS foreground-lock denial
 * when triggered from a background notification click (REQ-054).
 */
function relaunchSelfToFocus(sessionId?: string | null): void {
  const args = process.argv.slice(1).filter((a) => !a.startsWith('--focus-session='));
  args.push('--focus-host');
  if (sessionId) args.push(`--focus-session=${sessionId}`);
  try {
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  } catch {
    focusOrOpenHostWorkspace(sessionId);
  }
}

function positionOnDisplay(win: BrowserWindow, displayIdx: number): void {
  const displays = screen.getAllDisplays();
  if (displays.length === 0) return;
  const safeIdx = ((displayIdx % displays.length) + displays.length) % displays.length;
  currentDisplayIndex = safeIdx;
  const area = displays[safeIdx]!.workArea;
  win.setBounds(area);
}

function createPetWindow(): BrowserWindow {
  const primary = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({
    x: primary.x,
    y: primary.y,
    width: primary.width,
    height: primary.height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    hasShadow: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    fullscreenable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  void win.loadURL(buildPetUrl());
  return win;
}

function rebuildTrayMenu(): void {
  if (!tray) return;
  const displays = screen.getAllDisplays();
  const displayItems = displays.map((d, idx) => ({
    label: `显示器 ${idx + 1}（${d.workArea.width}×${d.workArea.height}）`,
    type: 'radio' as const,
    checked: idx === currentDisplayIndex,
    click: () => {
      if (petWindow) positionOnDisplay(petWindow, idx);
      rebuildTrayMenu();
    },
  }));

  const menu = Menu.buildFromTemplate([
    { label: 'DoFwd Pet · 瓦宝', enabled: false },
    { type: 'separator' },
    {
      label: petWindow?.isVisible() ? '隐藏宠物' : '显示宠物',
      click: () => {
        if (!petWindow) return;
        if (petWindow.isVisible()) petWindow.hide();
        else petWindow.show();
        rebuildTrayMenu();
      },
    },
    {
      label: '睡觉 / 叫醒',
      click: () => petWindow?.webContents.send('pet:tray-action', 'toggle-sleep'),
    },
    {
      label: '宠物设置',
      click: () => petWindow?.webContents.send('pet:tray-action', 'settings'),
    },
    {
      label: standaloneMode ? '切换为联机模式' : '切换为独立模式',
      click: () => {
        standaloneMode = !standaloneMode;
        if (petWindow) void petWindow.loadURL(buildPetUrl());
        rebuildTrayMenu();
      },
    },
    {
      label: '选择显示器',
      submenu: displayItems,
    },
    {
      label: '打开 DoFwd 工作台',
      click: () => focusOrOpenHostWorkspace(null),
    },
    {
      label: '重载宠物配置',
      click: () => petWindow?.webContents.send('pet:tray-action', 'reload'),
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => app.quit(),
    },
  ]);
  tray.setContextMenu(menu);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const sessionId = extractFocusSessionArg(argv);
    if (argv.includes('--focus-host') || sessionId) {
      focusOrOpenHostWorkspace(sessionId);
    } else if (petWindow) {
      petWindow.show();
      petWindow.focus();
    }
  });

  app.whenReady().then(() => {
    petWindow = createPetWindow();
    tray = new Tray(createTrayIcon());
    tray.setToolTip('DoFwd Pet · 瓦宝');
    rebuildTrayMenu();

    ipcMain.on('pet:set-ignore-mouse', (event, ignore: boolean) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (win && win === petWindow) {
        win.setIgnoreMouseEvents(Boolean(ignore), { forward: true });
      }
    });

    ipcMain.on('pet:focus-host', (_event, payload: { sessionId?: string | null }) => {
      relaunchSelfToFocus(payload?.sessionId ?? null);
    });

    ipcMain.on('pet:notify', (_event, payload: { title: string; body: string; sessionId?: string | null }) => {
      if (!Notification.isSupported()) return;
      const notification = new Notification({
        title: payload.title || 'DoFwd Pet',
        body: payload.body || '',
      });
      notification.on('click', () => {
        relaunchSelfToFocus(payload.sessionId ?? null);
      });
      notification.show();
    });

    screen.on('display-added', rebuildTrayMenu);
    screen.on('display-removed', rebuildTrayMenu);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
