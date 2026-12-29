import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';

const IDLE_CLOSE_MS = 60_000;

let sharedBrowser: Browser | null = null;
let launchingPromise: Promise<Browser> | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let activeLeases = 0;

function scanPlaywrightCacheDir(cacheRoot: string): string | null {
  if (!existsSync(cacheRoot)) return null;
  let entries: string[];
  try {
    entries = readdirSync(cacheRoot);
  } catch {
    return null;
  }

  const versionOf = (dirName: string): number => {
    const match = /(\d+)$/.exec(dirName);
    return match ? Number.parseInt(match[1]!, 10) : 0;
  };

  const fullChromiumDirs = entries
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => versionOf(b) - versionOf(a));
  for (const dir of fullChromiumDirs) {
    const candidates = [
      join(cacheRoot, dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
      join(cacheRoot, dir, 'chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
      join(cacheRoot, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      join(cacheRoot, dir, 'chrome-linux', 'chrome'),
      join(cacheRoot, dir, 'chrome-win', 'chrome.exe'),
    ];
    for (const c of candidates) {
      if (existsSync(c)) return c;
    }
  }

  const headlessShellDirs = entries
    .filter((d) => /^chromium_headless_shell-\d+$/.test(d))
    .sort((a, b) => versionOf(b) - versionOf(a));
  for (const dir of headlessShellDirs) {
    const candidates = [
      join(cacheRoot, dir, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
      join(cacheRoot, dir, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
      join(cacheRoot, dir, 'chrome-headless-shell-linux', 'chrome-headless-shell'),
      join(cacheRoot, dir, 'chrome-linux', 'headless_shell'),
    ];
    for (const c of candidates) {
      if (existsSync(c)) return c;
    }
  }
  return null;
}

/**
 * Resolves a local Chromium / Google Chrome executable without forcing a redundant browser download.
 */
export function resolveChromiumExecutablePath(): string | null {
  const envOverride = process.env.DOFWD_COMPANY_CHROME_PATH?.trim();
  if (envOverride && existsSync(envOverride)) {
    return envOverride;
  }

  const cacheRoots = [
    join(homedir(), 'Library', 'Caches', 'ms-playwright'),
    join(homedir(), '.cache', 'ms-playwright'),
  ];
  for (const root of cacheRoots) {
    const found = scanPlaywrightCacheDir(root);
    if (found) return found;
  }

  const systemCandidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  for (const path of systemCandidates) {
    if (existsSync(path)) return path;
  }
  return null;
}

export function isChromiumAvailable(): boolean {
  return resolveChromiumExecutablePath() !== null;
}

function clearIdleTimer(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleClose(): void {
  clearIdleTimer();
  if (activeLeases > 0) return;
  idleTimer = setTimeout(() => {
    void closeSharedChromiumBrowser();
  }, IDLE_CLOSE_MS);
  idleTimer.unref();
}

export async function acquireSharedChromiumBrowser(): Promise<Browser> {
  clearIdleTimer();
  if (sharedBrowser && sharedBrowser.isConnected()) {
    return sharedBrowser;
  }
  if (launchingPromise) {
    return launchingPromise;
  }

  const executablePath = resolveChromiumExecutablePath();
  if (!executablePath) {
    throw new Error(
      '当前环境未找到可用的 Chromium / Google Chrome 可执行文件（可通过 DOFWD_COMPANY_CHROME_PATH 指定路径）',
    );
  }

  launchingPromise = chromium
    .launch({
      executablePath,
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-blink-features=AutomationControlled',
      ],
    })
    .then((browser) => {
      sharedBrowser = browser;
      browser.on('disconnected', () => {
        if (sharedBrowser === browser) sharedBrowser = null;
      });
      return browser;
    })
    .finally(() => {
      launchingPromise = null;
    });

  return launchingPromise;
}

/**
 * Runs an operation with a leased handle on the shared Chromium instance,
 * ensuring idle cleanup only starts after all concurrent leases complete.
 */
export async function withSharedChromiumBrowser<T>(
  fn: (browser: Browser) => Promise<T>,
): Promise<T> {
  activeLeases += 1;
  clearIdleTimer();
  try {
    const browser = await acquireSharedChromiumBrowser();
    return await fn(browser);
  } finally {
    activeLeases = Math.max(0, activeLeases - 1);
    scheduleIdleClose();
  }
}

export async function closeSharedChromiumBrowser(): Promise<void> {
  clearIdleTimer();
  const browser = sharedBrowser;
  sharedBrowser = null;
  if (browser) {
    await browser.close().catch(() => undefined);
  }
}
