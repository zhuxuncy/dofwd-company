import { createHash } from 'node:crypto';
import {
  DomainError,
  type ProductExploreAction,
  type ProductExploreCardItem,
  type ProductExploreResult,
  type ProductExploreScreenshot,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  isDisallowedProductHost,
  loadProductDemoRuntimeCredentials,
  recordProductDemoLoginResult,
} from '@dofwd-company/governance';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { withSharedChromiumBrowser } from './chromium-runtime.js';

const NAVIGATION_TIMEOUT_MS = 25_000;
const EXPLORE_BUDGET_MS = 45_000;
const MAX_EXPLORE_ACTIONS = 10;
const MAX_INSPECTION_CAPTURES = 4;

const PASSWORD_LOGIN_SWITCH_RE = /密码登录|账号密码|帐号密码|使用密码|password\s*login/i;

function isLoginLikeUrl(urlStr: string): boolean {
  return /(?:^|[/#?])(login|signin|sign-in)(?:[/#?]|$)/i.test(urlStr);
}

export function isHostAllowed(hostname: string, allowedHosts: readonly string[]): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return allowedHosts.some((h) => h.trim().toLowerCase() === clean);
}

export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 3) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

function resolveTargetUrl(baseUrl: string, rawTarget: string | undefined): URL {
  const trimmed = rawTarget?.trim();
  if (!trimmed) return new URL(baseUrl);
  if (trimmed.startsWith('#')) {
    const base = new URL(baseUrl);
    base.hash = trimmed;
    return base;
  }
  return new URL(trimmed, baseUrl);
}

function assertAllowedNavigationUrl(
  url: URL,
  allowedHosts: readonly string[],
  allowLocalhost: boolean,
): void {
  if (url.protocol !== 'https:' && !(allowLocalhost && url.protocol === 'http:')) {
    throw new DomainError('VALIDATION_ERROR', `巡检地址协议不被允许：${url.protocol}`, {
      operation: 'product_explorer.url',
    });
  }
  if (isDisallowedProductHost(url.hostname, allowLocalhost)) {
    throw new DomainError('VALIDATION_ERROR', `巡检地址指向受限内网或本机：${url.hostname}`, {
      operation: 'product_explorer.url',
    });
  }
  if (!isHostAllowed(url.hostname, allowedHosts)) {
    throw new DomainError('VALIDATION_ERROR', `目标域名「${url.hostname}」不在该体验账号白名单内`, {
      operation: 'product_explorer.url',
    });
  }
}

async function isSplashStillLoading(page: Page): Promise<boolean> {
  return page
    .evaluate(() => {
      const text = (document.body?.innerText || '').trim();
      const hasInteractive = Array.from(
        document.querySelectorAll('input, button, a[href], [role="tab"], main, nav'),
      ).some((el) => {
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      if (hasInteractive) return false;
      if (!text) return true;
      return /^(?:[a-z0-9\s._-]*\n+)?(?:正在加载|加载中|loading)[….\s]*$/i.test(text);
    })
    .catch(() => true);
}

async function settleSpa(page: Page, initialLoad = false): Promise<void> {
  const hydrationBudgetMs = initialLoad ? 22_000 : 8_000;
  await page
    .waitForFunction(() => {
      const text = (document.body?.innerText || '').trim();
      const isLoadingSplash =
        !text || /^(?:[a-z0-9\s._-]*\n+)?(?:正在加载|加载中|loading)[….\s]*$/i.test(text);
      if (isLoadingSplash) return false;
      return Array.from(
        document.querySelectorAll('input, button, a[href], [role="tab"], main, nav'),
      ).some((el) => {
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
    }, undefined, { timeout: hydrationBudgetMs })
    .catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 4_000 }).catch(() => undefined);
  await page.waitForTimeout(400);
}

async function detectCaptchaChallenge(page: Page): Promise<string | null> {
  const captchaFrame = page.locator(
    'iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="turnstile" i], .geetest_holder, [class*="captcha" i], [id*="captcha" i]',
  );
  if ((await captchaFrame.count()) > 0 && (await captchaFrame.first().isVisible().catch(() => false))) {
    return '检测到图形/人机验证组件（CAPTCHA），请人工完成一次验证后再试';
  }
  const hasVisiblePassword = await page
    .locator('input[type="password"]')
    .first()
    .isVisible()
    .catch(() => false);
  if (!hasVisiblePassword) {
    const otpInput = page.locator(
      'input[name*="otp" i], input[name*="code" i], input[placeholder*="验证码"]',
    );
    if ((await otpInput.count()) > 0 && (await otpInput.first().isVisible().catch(() => false))) {
      return '目标站点当前仅显示验证码登录，请人工完成验证后再试';
    }
  }
  return null;
}

async function findPasswordLoginSwitcher(page: Page): Promise<Locator | null> {
  const candidates = [
    page.getByRole('button', { name: PASSWORD_LOGIN_SWITCH_RE }),
    page.getByRole('tab', { name: PASSWORD_LOGIN_SWITCH_RE }),
    page.locator('a').filter({ hasText: PASSWORD_LOGIN_SWITCH_RE }),
  ];
  for (const loc of candidates) {
    const matched = await findVisibleFirst(loc);
    if (matched) return matched;
  }
  return null;
}

async function isLoginScreenVisible(page: Page, postLoginIndicator?: string): Promise<boolean> {
  if (postLoginIndicator?.trim()) {
    const ok = await page
      .locator(postLoginIndicator.trim())
      .first()
      .isVisible()
      .catch(() => false);
    if (ok) return false;
  }
  const pwVisible = await page
    .locator('input[type="password"]')
    .first()
    .isVisible()
    .catch(() => false);
  if (pwVisible) return true;
  if (await findPasswordLoginSwitcher(page)) return true;
  const otpVisible = await page
    .locator('input[name*="otp" i], input[placeholder*="验证码"]')
    .first()
    .isVisible()
    .catch(() => false);
  if (otpVisible) return true;
  if (isLoginLikeUrl(page.url())) {
    const hasForm = await page.locator('form').first().isVisible().catch(() => false);
    if (hasForm) return true;
    const hasLoginSubmit = await findVisibleFirst(
      page.getByRole('button', { name: /登录|登入|sign\s*in|log\s*in/i }),
    );
    if (hasLoginSubmit) return true;
  }
  return false;
}

async function findVisibleFirst(locator: Locator): Promise<Locator | null> {
  const count = await locator.count();
  for (let i = 0; i < Math.min(count, 6); i += 1) {
    const item = locator.nth(i);
    if (await item.isVisible().catch(() => false)) {
      return item;
    }
  }
  return null;
}

async function checkAgreementCheckboxesIfNeeded(page: Page): Promise<void> {
  const checkboxes = page.locator('input[type="checkbox"]');
  const count = await checkboxes.count();
  for (let i = 0; i < Math.min(count, 6); i += 1) {
    const box = checkboxes.nth(i);
    if (!(await box.isVisible().catch(() => false))) continue;
    if (await box.isChecked().catch(() => true)) continue;
    const labelText = await box
      .evaluate((el) => {
        const label = el.closest('label') || el.parentElement;
        return (label?.textContent || '').replace(/\s+/g, ' ').trim();
      })
      .catch(() => '');
    if (/同意|协议|隐私|条款|terms|privacy|agree/i.test(labelText)) {
      await box.check({ force: true }).catch(() => undefined);
    }
  }
}

async function performAutonomousLogin(params: {
  page: Page;
  username: string;
  password: string;
  loginHints: {
    usernameSelector?: string;
    passwordSelector?: string;
    submitSelector?: string;
    postLoginIndicator?: string;
  };
}): Promise<{ ok: boolean; status: 'ok' | 'needs_human_verification' | 'auth_failed'; message: string }> {
  const { page, username, password, loginHints } = params;

  // Switch from default SMS/OTP tab to password login BEFORE flagging OTP-only verification.
  const initialPw = await findVisibleFirst(
    loginHints.passwordSelector?.trim()
      ? page.locator(loginHints.passwordSelector.trim())
      : page.locator('input[type="password"]'),
  );
  if (!initialPw) {
    const switcher = await findPasswordLoginSwitcher(page);
    if (switcher) {
      await switcher.click().catch(() => undefined);
      await page
        .locator(loginHints.passwordSelector?.trim() || 'input[type="password"]')
        .first()
        .waitFor({ state: 'visible', timeout: 4_000 })
        .catch(() => undefined);
    }
  }

  const captchaReason = await detectCaptchaChallenge(page);
  if (captchaReason) {
    return { ok: false, status: 'needs_human_verification', message: captchaReason };
  }

  const pwLocator = loginHints.passwordSelector?.trim()
    ? page.locator(loginHints.passwordSelector.trim())
    : page.locator('input[type="password"]');
  const passwordInput = await findVisibleFirst(pwLocator);
  if (!passwordInput) {
    return {
      ok: false,
      status: 'auth_failed',
      message: '未找到可用的密码输入框，请在体验账号配置中补充 loginHints 选择器',
    };
  }

  const userCandidates = [
    ...(loginHints.usernameSelector?.trim() ? [loginHints.usernameSelector.trim()] : []),
    'input[type="email"]',
    'input[autocomplete="username"]',
    'input[name*="email" i], input[name*="user" i], input[name*="account" i], input[name*="phone" i]',
    'input[placeholder*="用户名"], input[placeholder*="邮箱"], input[placeholder*="账号"], input[placeholder*="手机"], input[placeholder*="用户"]',
    'input[type="text"]',
  ];
  let userInput: Locator | null = null;
  for (const selector of userCandidates) {
    userInput = await findVisibleFirst(page.locator(selector));
    if (userInput) break;
  }
  if (!userInput) {
    return {
      ok: false,
      status: 'auth_failed',
      message: '未找到可用的账号/邮箱输入框，请在体验账号配置中补充 loginHints 选择器',
    };
  }

  await userInput.fill(username);
  await passwordInput.fill(password);
  await checkAgreementCheckboxesIfNeeded(page);

  let submitted = false;
  if (loginHints.submitSelector?.trim()) {
    const customBtn = await findVisibleFirst(page.locator(loginHints.submitSelector.trim()));
    if (customBtn) {
      await customBtn.click();
      submitted = true;
    }
  }
  if (!submitted) {
    const submitBtn = await findVisibleFirst(page.locator('button[type="submit"]'));
    if (submitBtn) {
      await submitBtn.click();
      submitted = true;
    }
  }
  if (!submitted) {
    const textBtn = await findVisibleFirst(
      page.getByRole('button', { name: /^登录$|登入|sign\s*in|log\s*in|继续|进入/i }),
    );
    if (textBtn) {
      await textBtn.click();
      submitted = true;
    }
  }
  if (!submitted) {
    await passwordInput.press('Enter');
  }

  // Wait up to 12s for the login form to disappear and URL to move off login route.
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(400);
    const stillLogin = await isLoginScreenVisible(page, loginHints.postLoginIndicator);
    if (!stillLogin) {
      await settleSpa(page);
      return { ok: true, status: 'ok', message: '自动登录成功并已加密保存登录态' };
    }
    const postCaptcha = await detectCaptchaChallenge(page);
    if (postCaptcha) {
      return { ok: false, status: 'needs_human_verification', message: postCaptcha };
    }
  }

  const errText = await page
    .evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll('[role="alert"], .error, .alert-error, [class*="error" i]'),
      );
      return nodes
        .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
        .filter((t) => t.length > 0 && t.length <= 160)
        .slice(0, 2)
        .join('；');
    })
    .catch(() => '');

  return {
    ok: false,
    status: 'auth_failed',
    message: scrubSecrets(
      errText ? `登录未成功：${errText}` : '提交账密后仍停留在登录页，请核对体验账号与密码',
      [username, password],
    ),
  };
}

async function extractStructuredDomReport(
  page: Page,
  maxTextChars: number,
  allowedHosts: readonly string[],
): Promise<{
  pageTitle: string;
  navigationItems: string[];
  headings: string[];
  tabsAndButtons: string[];
  cards: ProductExploreCardItem[];
  inDomainLinks: Array<{ text: string; href: string }>;
  readableText: string;
}> {
  const raw = await page.evaluate((textLimit: number) => {
    const clean = (s: string | null | undefined, maxLen = 140) =>
      (s || '').replace(/\s+/g, ' ').trim().slice(0, maxLen);

    const isVisible = (el: Element): boolean => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const uniquePush = (arr: string[], seen: Set<string>, value: string, limit: number) => {
      if (!value || arr.length >= limit || seen.has(value)) return;
      seen.add(value);
      arr.push(value);
    };

    const navSeen = new Set<string>();
    const navigationItems: string[] = [];
    for (const el of document.querySelectorAll('nav a, nav button, aside a, aside button, [role="navigation"] a, [role="navigation"] button')) {
      if (!isVisible(el)) continue;
      uniquePush(navigationItems, navSeen, clean(el.textContent, 36), 20);
    }

    const headingSeen = new Set<string>();
    const headings: string[] = [];
    for (const el of document.querySelectorAll('h1, h2, h3')) {
      if (!isVisible(el)) continue;
      uniquePush(headings, headingSeen, clean(el.textContent, 80), 25);
    }

    const btnSeen = new Set<string>();
    const tabsAndButtons: string[] = [];
    for (const el of document.querySelectorAll('button, [role="tab"], [role="button"]')) {
      if (!isVisible(el)) continue;
      const t = clean(el.textContent, 32);
      if (t.length >= 1) uniquePush(tabsAndButtons, btnSeen, t, 30);
    }

    const cardSeen = new Set<string>();
    const cards: Array<{ title: string; summary: string; tags: string[]; href?: string }> = [];
    for (const el of document.querySelectorAll('article, [class*="card" i], [data-testid*="card" i], li')) {
      if (cards.length >= 20 || !isVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 140 || rect.height < 80) continue;
      const titleEl = el.querySelector('h2, h3, h4, [class*="title" i], strong');
      const title = clean(titleEl?.textContent, 60);
      if (!title || title.length < 2 || cardSeen.has(title)) continue;
      const descEl = el.querySelector('p, [class*="desc" i], [class*="summary" i]');
      const summary = clean(descEl?.textContent, 160);
      const tags: string[] = [];
      for (const tagEl of el.querySelectorAll('[class*="tag" i], [class*="badge" i], [class*="chip" i], [class*="category" i]')) {
        const tag = clean(tagEl.textContent, 24);
        if (tag && tag !== title && !tags.includes(tag) && tags.length < 5) {
          tags.push(tag);
        }
      }
      const linkEl = el.querySelector('a[href]') as HTMLAnchorElement | null;
      cardSeen.add(title);
      cards.push({
        title,
        summary,
        tags,
        ...(linkEl?.href ? { href: linkEl.href } : {}),
      });
    }

    const linkSeen = new Set<string>();
    const inDomainLinks: Array<{ text: string; href: string }> = [];
    for (const a of document.querySelectorAll('a[href]')) {
      if (inDomainLinks.length >= 40 || !isVisible(a)) continue;
      const href = (a as HTMLAnchorElement).href;
      if (!href || href.startsWith('javascript:') || linkSeen.has(href)) continue;
      const text = clean(a.textContent, 50);
      if (!text) continue;
      linkSeen.add(href);
      inDomainLinks.push({ text, href });
    }

    const rawText = (document.body?.innerText || '')
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const dedupLines: string[] = [];
    for (const line of rawText) {
      if (dedupLines[dedupLines.length - 1] !== line) dedupLines.push(line);
    }

    return {
      pageTitle: clean(document.title, 120),
      navigationItems,
      headings,
      tabsAndButtons,
      cards,
      inDomainLinks,
      readableText: dedupLines.join('\n').slice(0, textLimit),
    };
  }, maxTextChars);

  const filteredLinks = raw.inDomainLinks
    .filter((item) => {
      try {
        return isHostAllowed(new URL(item.href).hostname, allowedHosts);
      } catch {
        return false;
      }
    })
    .slice(0, 25);

  return {
    ...raw,
    inDomainLinks: filteredLinks,
  };
}

export interface ExploreProductDeps {
  db: AppDatabase;
  enterpriseId: string;
  accountId: string;
  sessionSecret: string;
  startPath?: string;
  actions?: ProductExploreAction[];
  maxTextChars?: number;
  allowLocalhostForTest?: boolean;
  onInspectionScreenshot?: (filename: string, buffer: Buffer) => Promise<string | null | undefined>;
}

/**
 * Explores a target web application inside an isolated Playwright BrowserContext
 * using encrypted enterprise demo credentials and strict domain-allowlist routing.
 */
export async function exploreProductWithAccount(
  deps: ExploreProductDeps,
): Promise<ProductExploreResult> {
  const allowLocalhost = deps.allowLocalhostForTest === true;
  const maxTextChars = Math.min(12_000, Math.max(500, deps.maxTextChars ?? 6_000));
  const creds = await loadProductDemoRuntimeCredentials(
    deps.db,
    deps.enterpriseId,
    deps.accountId,
    deps.sessionSecret,
  );
  if (!creds.account.enabled) {
    throw new DomainError('VALIDATION_ERROR', '该产品体验账号已停用，请先启用后再巡检', {
      operation: 'product_explorer.disabled',
    });
  }

  const allowedHosts = creds.account.allowedHosts;
  const startUrl = resolveTargetUrl(creds.account.baseUrl, deps.startPath);
  assertAllowedNavigationUrl(startUrl, allowedHosts, allowLocalhost);

  let parsedStorageState: Parameters<BrowserContext['storageState']>[0] extends never
    ? never
    : Record<string, unknown> | undefined;
  if (creds.storageStateJson) {
    try {
      parsedStorageState = JSON.parse(creds.storageStateJson) as Record<string, unknown>;
    } catch {
      parsedStorageState = undefined;
    }
  }

  const secrets = [creds.username, creds.password];
  const actions = (deps.actions ?? []).slice(0, MAX_EXPLORE_ACTIONS);
  const actionLog: string[] = [];
  const inspectionScreenshots: ProductExploreScreenshot[] = [];

  return withSharedChromiumBrowser(async (browser) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      ...(parsedStorageState
        ? { storageState: parsedStorageState as unknown as Parameters<typeof browser.newContext>[0] extends { storageState?: infer S } ? S : never }
        : {}),
    });

    try {
      // Strictly block non-allowlisted document navigations and private/metadata IPs.
      await context.route('**/*', async (route) => {
        const req = route.request();
        let reqUrl: URL;
        try {
          reqUrl = new URL(req.url());
        } catch {
          await route.abort('blockedbyclient');
          return;
        }
        if (reqUrl.protocol === 'data:' || reqUrl.protocol === 'blob:') {
          await route.continue();
          return;
        }
        if (reqUrl.protocol !== 'https:' && !(allowLocalhost && reqUrl.protocol === 'http:')) {
          await route.abort('blockedbyclient');
          return;
        }
        if (isDisallowedProductHost(reqUrl.hostname, allowLocalhost)) {
          await route.abort('blockedbyclient');
          return;
        }
        if (req.isNavigationRequest() && !isHostAllowed(reqUrl.hostname, allowedHosts)) {
          await route.abort('blockedbyclient');
          return;
        }
        await route.continue();
      });

      const page = await context.newPage();
      page.setDefaultTimeout(12_000);

      await page.goto(startUrl.toString(), {
        waitUntil: 'domcontentloaded',
        timeout: NAVIGATION_TIMEOUT_MS,
      });
      await settleSpa(page, true);
      if (await isSplashStillLoading(page)) {
        const msg = '目标页面长时间停留在加载中，请稍后重试或检查网络连通性';
        await recordProductDemoLoginResult(
          deps.db,
          deps.enterpriseId,
          deps.accountId,
          deps.sessionSecret,
          { status: 'error', message: msg },
        );
        throw new DomainError('RETRYABLE_INFRA_ERROR', msg, {
          operation: 'product_explorer.splash_timeout',
        });
      }
      actionLog.push(`打开 ${startUrl.toString()}`);

      let loginPerformed = false;
      const loginHints = creds.account.loginHints ?? {};
      const loginNeeded = await isLoginScreenVisible(page, loginHints.postLoginIndicator);
      if (loginNeeded) {
        if (creds.account.loginUrl) {
          const loginTarget = new URL(creds.account.loginUrl);
          assertAllowedNavigationUrl(loginTarget, allowedHosts, allowLocalhost);
          if (page.url() !== loginTarget.toString()) {
            await page.goto(loginTarget.toString(), {
              waitUntil: 'domcontentloaded',
              timeout: NAVIGATION_TIMEOUT_MS,
            });
            await settleSpa(page);
          }
        }

        const loginResult = await performAutonomousLogin({
          page,
          username: creds.username,
          password: creds.password,
          loginHints,
        });
        if (!loginResult.ok) {
          await recordProductDemoLoginResult(
            deps.db,
            deps.enterpriseId,
            deps.accountId,
            deps.sessionSecret,
            {
              status: loginResult.status,
              message: loginResult.message,
              clearStorageState: loginResult.status === 'auth_failed',
            },
          );
          throw new DomainError('VALIDATION_ERROR', loginResult.message, {
            operation: `product_explorer.${loginResult.status}`,
          });
        }

        loginPerformed = true;
        actionLog.push('完成账号密码自动登录');
        const freshState = JSON.stringify(await context.storageState());
        await recordProductDemoLoginResult(
          deps.db,
          deps.enterpriseId,
          deps.accountId,
          deps.sessionSecret,
          {
            status: 'ok',
            message: '自动登录成功',
            storageStateJson: freshState,
          },
        );

        // Return to requested startPath only when it is NOT itself a login route.
        if (!isLoginLikeUrl(startUrl.toString()) && page.url() !== startUrl.toString()) {
          await page.goto(startUrl.toString(), {
            waitUntil: 'domcontentloaded',
            timeout: NAVIGATION_TIMEOUT_MS,
          });
          await settleSpa(page);
        }
      }

      const captureInspection = async (label: string) => {
        if (!deps.onInspectionScreenshot || inspectionScreenshots.length >= MAX_INSPECTION_CAPTURES) {
          return;
        }
        const buf = Buffer.from(await page.screenshot({ type: 'png', fullPage: false }));
        const hash = createHash('sha256').update(buf).digest('hex').slice(0, 10);
        const filename = `explore-${inspectionScreenshots.length + 1}-${hash}.png`;
        const previewPath = await deps.onInspectionScreenshot(filename, buf);
        if (previewPath) {
          inspectionScreenshots.push({
            label,
            previewFilePath: previewPath,
            sizeBytes: buf.byteLength,
          });
        }
      };

      const deadline = Date.now() + EXPLORE_BUDGET_MS;
      for (const action of actions) {
        if (Date.now() > deadline) {
          actionLog.push('达到 45 秒巡检预算，已提前收口');
          break;
        }
        try {
          if (action.type === 'goto') {
            const nextUrl = resolveTargetUrl(creds.account.baseUrl, action.target);
            assertAllowedNavigationUrl(nextUrl, allowedHosts, allowLocalhost);
            await page.goto(nextUrl.toString(), {
              waitUntil: 'domcontentloaded',
              timeout: NAVIGATION_TIMEOUT_MS,
            });
            await settleSpa(page);
            actionLog.push(`跳转 ${nextUrl.toString()}`);
          } else if (action.type === 'click') {
            const target = action.selector
              ? await findVisibleFirst(page.locator(action.selector))
              : action.text
                ? await findVisibleFirst(page.getByText(action.text, { exact: false }))
                : null;
            if (!target) {
              actionLog.push(`未找到可点击元素：${action.selector || action.text || '空'}`);
            } else {
              await target.click({ timeout: 6_000 });
              await settleSpa(page);
              actionLog.push(`点击「${action.text || action.selector}」`);
            }
          } else if (action.type === 'fill_search') {
            const input = action.selector
              ? await findVisibleFirst(page.locator(action.selector))
              : await findVisibleFirst(
                  page.locator('input[type="search"], input[placeholder*="搜索"], input[placeholder*="查找"], input[type="text"]'),
                );
            if (!input) {
              actionLog.push('未找到搜索输入框');
            } else {
              await input.fill(action.value);
              await input.press('Enter').catch(() => undefined);
              await settleSpa(page);
              actionLog.push(`搜索「${action.value}」`);
            }
          } else if (action.type === 'scroll') {
            const delta = (action.amountPx ?? 720) * (action.direction === 'up' ? -1 : 1);
            await page.evaluate((y) => window.scrollBy(0, y), delta);
            await page.waitForTimeout(350);
            actionLog.push(`${action.direction === 'up' ? '上' : '下'}滚 ${Math.abs(delta)}px`);
          } else if (action.type === 'wait') {
            await page.waitForTimeout(Math.min(3_000, Math.max(100, action.ms ?? 800)));
            actionLog.push(`等待 ${Math.min(3_000, Math.max(100, action.ms ?? 800))}ms`);
          } else if (action.type === 'capture') {
            await captureInspection(action.label || `过程图 ${inspectionScreenshots.length + 1}`);
            actionLog.push(`记录观察图「${action.label || inspectionScreenshots.length}」`);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          actionLog.push(`步骤失败(${action.type})：${scrubSecrets(msg.slice(0, 120), secrets)}`);
        }
      }

      if (inspectionScreenshots.length === 0) {
        await captureInspection('页面总览观察图');
      }

      if (isLoginLikeUrl(page.url()) || (await isLoginScreenVisible(page, loginHints.postLoginIndicator))) {
        const msg = '仍停留在登录页，未能进入已登录界面';
        await recordProductDemoLoginResult(
          deps.db,
          deps.enterpriseId,
          deps.accountId,
          deps.sessionSecret,
          { status: 'auth_failed', message: msg, clearStorageState: true },
        );
        throw new DomainError('VALIDATION_ERROR', msg, {
          operation: 'product_explorer.auth_failed',
        });
      }

      const domReport = await extractStructuredDomReport(page, maxTextChars, allowedHosts);

      // Persist fresh session storageState after successful exploration.
      const updatedState = JSON.stringify(await context.storageState());
      await recordProductDemoLoginResult(
        deps.db,
        deps.enterpriseId,
        deps.accountId,
        deps.sessionSecret,
        {
          status: 'ok',
          message: loginPerformed ? '自动登录并巡检成功' : '复用登录态巡检成功',
          storageStateJson: updatedState,
        },
      );

      return {
        accountId: creds.account.id,
        accountLabel: creds.account.label,
        finalUrl: scrubSecrets(page.url(), secrets),
        pageTitle: scrubSecrets(domReport.pageTitle, secrets),
        authenticated: true,
        loginPerformed,
        actionLog,
        navigationItems: domReport.navigationItems.map((t) => scrubSecrets(t, secrets)),
        headings: domReport.headings.map((t) => scrubSecrets(t, secrets)),
        tabsAndButtons: domReport.tabsAndButtons.map((t) => scrubSecrets(t, secrets)),
        cards: domReport.cards.map((c) => ({
          title: scrubSecrets(c.title, secrets),
          summary: scrubSecrets(c.summary, secrets),
          tags: c.tags.map((t) => scrubSecrets(t, secrets)),
          ...(c.href ? { href: c.href } : {}),
        })),
        inDomainLinks: domReport.inDomainLinks,
        readableText: scrubSecrets(domReport.readableText, secrets),
        inspectionScreenshots,
        usageWarning:
          '过程观察截图仅用于内部理解产品真实功能与交互，严禁直接作为小红书成品配图。',
      };
    } finally {
      await context.close().catch(() => undefined);
    }
  });
}
