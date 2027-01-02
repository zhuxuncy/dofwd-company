import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  computeModelDefaults,
  deriveModelCapabilities,
  DomainError,
  normalizeModelDefaultMode,
  type ModelProviderScope,
  type OperatingSessionLiveFeed,
  type SavedModelDefaults,
} from '@dofwd-company/contracts';
import { parseDshActivityEvents, type RawDshEventRecord } from './activity-feed.js';
import { enterpriseModelDefaults, type AppDatabase } from '@dofwd-company/db';
import { eq } from 'drizzle-orm';
import {
  issueDshGatewayToken,
  listActiveCoreMemoriesByRole,
  listRecentEpisodesForContext,
  revokeDshGatewayTokens,
} from '@dofwd-company/governance';
import type { StorageService } from '../services/s3.js';
import {
  collectCompanyRoleSkillBundles,
  loadCompanyEnabledModels,
  loadCompanyProductSummary,
  renderCompanyCordisPatchYaml,
  renderCredentialsYaml,
  type RoleSkillBundle,
} from './config.js';

const DEFAULT_DSH_IMAGE = process.env.DOFWD_COMPANY_DSH_IMAGE || 'dofwd-company-dsh:dev';
const DEFAULT_NAMESPACE = process.env.DOFWD_COMPANY_DSH_NAMESPACE || 'dofwd-company-dev';
const TOKEN_REFRESH_THRESHOLD_MS = 2 * 60 * 60 * 1000;
const TOKEN_REFRESH_CHECK_MS = 15 * 60 * 1000;
const CONTAINER_HOME = '/home/dsh';
const OWNER_LABEL = 'org.dofwd.company-dsh';
const ENTERPRISE_LABEL = 'org.dofwd.enterprise';
const SCOPE_LABEL = 'org.dofwd.environment';
const PRESET_SCHEMA_LABEL = 'com.dofwd.dsh.preset_schema';
const CURRENT_PRESET_SCHEMA = 'req069-autonomous-company-v1';
const SAFE_PREVIEW_FILENAME_RE = /^[a-zA-Z0-9._-]{1,80}\.(png|jpg|jpeg|webp)$/;
const MAX_VISUAL_PREVIEWS_KEPT = 30;
const VISUAL_PREVIEW_DIR_NAME = '.visual-previews';

function findRepoRoot(): string {
  let current = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 7; i += 1) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

export function getWriteRuntimeScriptPath(): string {
  return join(findRepoRoot(), 'docker/dsh/write-runtime.mjs');
}

export function dshCompanyInstanceId(
  enterpriseId: string,
  namespace = DEFAULT_NAMESPACE,
): string {
  return createHash('sha256')
    .update(JSON.stringify([namespace, 'company-dsh', enterpriseId]))
    .digest('hex')
    .slice(0, 32);
}

export interface RunningCompanyDshInstance {
  enterpriseId: string;
  instanceId: string;
  port: number;
  cookie: string;
  lastActivityAt: number;
  tokenExpiresAt: number;
  homeDir?: string;
}

export interface CompanyDshStatus {
  enterpriseId: string;
  instanceId: string;
  mode: 'docker' | 'stub';
  image: string;
  state: 'running' | 'stopped';
  lastActivityAt: number | null;
  documentsDirectory: string;
}

export interface DshSessionImageAttachment {
  index: number;
  seq: number;
  uploadedAt: string;
  attachmentId: string;
  name: string | null;
  mediaType: string;
  width: number;
  height: number;
  bytes: number;
  originalDimensions?: {
    width: number;
    height: number;
  };
}

export interface DshLoadedAttachmentImage {
  buffer: Buffer;
  base64: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataUri: string;
  attachment: DshSessionImageAttachment;
}

interface RawDshAttachmentEntry {
  publicInfo: DshSessionImageAttachment;
  rawRef: Record<string, unknown>;
}

function detectSupportedImageMime(
  buffer: Buffer,
): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (
    buffer.length >= 6 &&
    (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' ||
      buffer.subarray(0, 6).toString('ascii') === 'GIF89a')
  ) {
    return 'image/gif';
  }
  return null;
}

export interface StubDshLauncherContext {
  enterpriseId: string;
  instanceId: string;
  homeDir: string;
}

export interface StubDshLaunchedInstance {
  port: number;
  cookie: string;
  stop?: () => Promise<void> | void;
}

export interface CompanyDshManagerOptions {
  db: AppDatabase;
  storage?: StorageService;
  gatewayProxyUrl: string;
  mcpUrl?: string;
  publicUrl?: string;
  image?: string;
  namespace?: string;
  /** Optional opt-in idle stop timeout in ms. Disabled (null) by default so company containers stay warm. */
  idleMs?: number | null;
  mode?: 'docker' | 'stub';
  stubRootDir?: string;
  stubLauncher?: (ctx: StubDshLauncherContext) => Promise<StubDshLaunchedInstance>;
}

interface ManagedRuntimeFiles {
  credentialsYaml: string;
  patchYaml: string;
  roleSkills: RoleSkillBundle[];
}

function infraError(message: string): DomainError {
  return new DomainError('RETRYABLE_INFRA_ERROR', message, { operation: 'dsh.manager' });
}

function runDocker(args: string[], input?: string, timeout = 30_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'docker',
      args,
      { encoding: 'buffer', timeout, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        const detail = stderr?.toString('utf8').trim() || error.message;
        if (/No such image|Unable to find image/i.test(detail)) {
          reject(
            infraError(`官方 DSH 镜像 ${DEFAULT_DSH_IMAGE} 尚未构建，请先运行 pnpm build:dsh。`),
          );
          return;
        }
        if (/Cannot connect to the Docker daemon|Is the docker daemon running/i.test(detail)) {
          reject(infraError('本机 Docker 服务未运行，请启动 Docker 后重试。'));
          return;
        }
        reject(infraError(`操作公司 DSH 容器失败：${detail.slice(0, 200)}`));
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

export function runWriteRuntimeLocally(
  accountHome: string,
  files: Partial<ManagedRuntimeFiles> & { docker?: boolean },
): Promise<string> {
  const script = readFileSync(getWriteRuntimeScriptPath(), 'utf8');
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      ['--input-type=module', '-e', script],
      { timeout: 15_000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        reject(
          infraError(
            `写入 DSH 运行时配置失败：${(stderr || error.message).toString().slice(0, 240)}`,
          ),
        );
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify({ accountHome, ...files }));
  });
}

function parseLaunchToken(logs: string): string | null {
  const matches = [...logs.matchAll(/dsh web:\s+\S+\?token=([A-Za-z0-9_-]+)/g)];
  return matches.length > 0 ? (matches[matches.length - 1]?.[1] ?? null) : null;
}

async function exchangeLaunchCookie(port: number, token: string): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(8_000),
  });
  const setCookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter((v): v is string => Boolean(v));
  await response.body?.cancel().catch(() => {});
  const pairs = setCookies.map((raw) => raw.split(';', 1)[0]?.trim() ?? '').filter(Boolean);
  if (pairs.length === 0) {
    throw infraError('官方 DSH 容器未能完成启动令牌握手，请重试。');
  }
  return pairs.join('; ');
}

export class CompanyDshManager {
  readonly #db: AppDatabase;
  readonly #storage?: StorageService;
  readonly #gatewayProxyUrl: string;
  readonly #mcpUrl?: string;
  readonly #publicUrl: string;
  readonly #image: string;
  readonly #namespace: string;
  readonly #idleMs: number | null;
  readonly #mode: 'docker' | 'stub';
  readonly #stubRootDir?: string;
  readonly #ownsStubRoot: boolean;
  readonly #stubLauncher?: (ctx: StubDshLauncherContext) => Promise<StubDshLaunchedInstance>;
  readonly #instances = new Map<string, RunningCompanyDshInstance>();
  readonly #stubStoppers = new Map<string, () => Promise<void> | void>();
  readonly #inFlightWake = new Map<string, Promise<RunningCompanyDshInstance>>();
  readonly #inFlightRefresh = new Map<string, Promise<boolean>>();
  readonly #idleTimer: ReturnType<typeof setInterval> | null;
  readonly #tokenRefreshTimer: ReturnType<typeof setInterval>;

  constructor(opts: CompanyDshManagerOptions) {
    this.#db = opts.db;
    this.#storage = opts.storage;
    this.#gatewayProxyUrl = opts.gatewayProxyUrl;
    this.#mcpUrl = opts.mcpUrl;
    this.#publicUrl = opts.publicUrl ?? 'http://127.0.0.1:3200/';
    this.#image = opts.image ?? DEFAULT_DSH_IMAGE;
    this.#namespace = opts.namespace ?? DEFAULT_NAMESPACE;
    this.#idleMs = opts.idleMs && opts.idleMs > 0 ? opts.idleMs : null;
    this.#mode = opts.mode ?? 'docker';
    this.#stubLauncher = opts.stubLauncher;

    if (this.#mode === 'stub') {
      if (opts.stubRootDir) {
        this.#stubRootDir = opts.stubRootDir;
        this.#ownsStubRoot = false;
      } else {
        this.#stubRootDir = mkdtempSync(join(tmpdir(), 'dofwd-company-dsh-stub-'));
        this.#ownsStubRoot = true;
      }
    } else {
      this.#ownsStubRoot = false;
    }

    // Company containers stay resident by default; idle eviction runs only when explicitly configured.
    if (this.#idleMs !== null) {
      this.#idleTimer = setInterval(() => {
        void this.#reapIdleInstances();
      }, Math.min(60_000, Math.max(1_000, Math.floor(this.#idleMs / 2))));
      this.#idleTimer.unref?.();
    } else {
      this.#idleTimer = null;
    }

    this.#tokenRefreshTimer = setInterval(() => {
      void this.#refreshExpiringTokens();
    }, TOKEN_REFRESH_CHECK_MS);
    this.#tokenRefreshTimer.unref?.();
  }

  #resourceNames(instanceId: string) {
    return {
      name: `dofwd-co-dsh-${instanceId}`,
      volume: `dofwd-co-dsh-vol-${instanceId}`,
    };
  }

  async #reapIdleInstances(): Promise<void> {
    if (this.#idleMs === null) return;
    const now = Date.now();
    for (const [enterpriseId, inst] of this.#instances.entries()) {
      if (now - inst.lastActivityAt >= this.#idleMs) {
        await this.stop(enterpriseId).catch(() => {});
      }
    }
  }

  async #refreshExpiringTokens(): Promise<void> {
    for (const enterpriseId of this.#instances.keys()) {
      await this.refreshTokenIfExpiring(enterpriseId).catch(() => {});
    }
  }

  /**
   * Hot-rotates the short-lived gateway token in `.credentials.yaml` without restarting the container
   * when remaining TTL falls below TOKEN_REFRESH_THRESHOLD_MS (or immediately when `force` is true).
   */
  async refreshTokenIfExpiring(enterpriseId: string, force = false): Promise<boolean> {
    const running = this.#instances.get(enterpriseId);
    if (!running) return false;
    if (!force && running.tokenExpiresAt - Date.now() > TOKEN_REFRESH_THRESHOLD_MS) {
      return false;
    }
    const inflight = this.#inFlightRefresh.get(enterpriseId);
    if (inflight) return inflight;

    const task = (async () => {
      const { token, expiresAt } = await issueDshGatewayToken(this.#db, {
        enterpriseId,
        instanceId: running.instanceId,
      });
      const credentialsYaml = renderCredentialsYaml(token);
      if (this.#mode === 'stub') {
        await runWriteRuntimeLocally(running.homeDir!, { credentialsYaml, docker: false });
      } else {
        await this.#writeDockerFiles(this.#resourceNames(running.instanceId).name, {
          credentialsYaml,
        });
      }
      running.tokenExpiresAt = expiresAt.getTime();
      return true;
    })().finally(() => {
      this.#inFlightRefresh.delete(enterpriseId);
    });

    this.#inFlightRefresh.set(enterpriseId, task);
    return task;
  }

  async #buildRuntimeFiles(
    enterpriseId: string,
    instanceId: string,
  ): Promise<ManagedRuntimeFiles & { tokenExpiresAt: number }> {
    const [
      { token, expiresAt },
      models,
      savedDefaultRows,
      productProfileSummary,
      roleSkills,
      coreMemoriesByRole,
      recentEpisodes,
    ] = await Promise.all([
      issueDshGatewayToken(this.#db, { enterpriseId, instanceId }),
      loadCompanyEnabledModels(this.#db, enterpriseId),
      this.#db
        .select()
        .from(enterpriseModelDefaults)
        .where(eq(enterpriseModelDefaults.enterpriseId, enterpriseId)),
      loadCompanyProductSummary(this.#db, enterpriseId),
      collectCompanyRoleSkillBundles(this.#db, this.#storage, enterpriseId),
      listActiveCoreMemoriesByRole(this.#db, enterpriseId),
      listRecentEpisodesForContext(this.#db, {
        enterpriseId,
        isGroupSession: true,
        limit: 3,
      }),
    ]);
    const savedRow = savedDefaultRows[0];
    const saved: SavedModelDefaults | undefined = savedRow
      ? {
          mode: normalizeModelDefaultMode(savedRow.mode),
          version: savedRow.version,
          choices: {
            chat: savedRow.chatProviderId,
            reasoning: savedRow.reasoningProviderId,
            vision: savedRow.visionProviderId,
            image: savedRow.imageProviderId,
            video: savedRow.videoProviderId,
            audio: savedRow.audioProviderId,
          },
        }
      : undefined;
    const computed = computeModelDefaults(
      models.map((m) => ({
        id: m.id,
        scope: m.scope as ModelProviderScope,
        enabled: true,
        isDefault: m.isDefault,
        isImageDefault: false,
        isVideoDefault: false,
        isAudioDefault: false,
        capabilities: deriveModelCapabilities({
          vendor: m.vendor,
          model: m.defaultModel,
          purposeScope: m.purposeScope,
          reasoningMode: m.reasoningMode,
        }),
      })),
      saved,
    );
    const defaultModelId = computed.invalidPurposes.includes('chat')
      ? null
      : (computed.effective.chat ?? computed.effective.reasoning ?? null);
    const patchYaml = renderCompanyCordisPatchYaml({
      enterpriseId,
      gatewayBaseUrl: this.#gatewayProxyUrl,
      mcpUrl: this.#mcpUrl,
      models,
      defaultModelId,
      productProfileSummary,
      documentsDirectory: `${CONTAINER_HOME}/workspace`,
      enableCompanyPlugin: true,
      coreMemoriesByRole,
      recentGroupEpisodes: recentEpisodes.map((e) => ({ topic: e.topic, summary: e.summary })),
    });
    return {
      credentialsYaml: renderCredentialsYaml(token),
      patchYaml,
      roleSkills,
      tokenExpiresAt: expiresAt.getTime(),
    };
  }

  async #writeDockerFiles(
    containerName: string,
    files: Partial<ManagedRuntimeFiles>,
  ): Promise<void> {
    const script = readFileSync(getWriteRuntimeScriptPath(), 'utf8');
    const payload = JSON.stringify({ accountHome: CONTAINER_HOME, docker: true, ...files });
    await runDocker(
      ['exec', '-i', containerName, 'node', '--input-type=module', '-e', script],
      payload,
    );
  }

  async #waitForPatchApplied(
    containerName: string,
    expectedHash: string,
    timeoutMs = 3500,
  ): Promise<boolean> {
    const safeAttempts = Math.max(1, Math.ceil(timeoutMs / 100));
    const script = [
      'i=0',
      `while [ "$i" -lt ${safeAttempts} ]; do`,
      '  val=$(cat /tmp/dofwd-patch-applied 2>/dev/null | tr -d " \\r\\n" || true)',
      `  if [ "$val" = "${expectedHash}" ]; then echo ok; exit 0; fi`,
      '  i=$((i + 1))',
      '  sleep 0.1',
      'done',
      'exit 1',
    ].join('\n');
    try {
      const out = await runDocker(
        ['exec', containerName, 'sh', '-c', script],
        undefined,
        timeoutMs + 2000,
      );
      return out.toString('utf8').trim() === 'ok';
    } catch {
      return false;
    }
  }

  async #containerNeedsRecreate(info: {
    Image: string;
    Config: { Labels: Record<string, string> };
  }): Promise<{ needsRecreate: boolean; targetImageId: string }> {
    const targetImageId = (
      await runDocker(['image', 'inspect', '--format', '{{.Id}}', this.#image])
    )
      .toString('utf8')
      .trim();
    const needsRecreate =
      info.Image !== targetImageId ||
      info.Config.Labels?.[PRESET_SCHEMA_LABEL] !== CURRENT_PRESET_SCHEMA;
    return { needsRecreate, targetImageId };
  }

  async #inspectContainer(instanceId: string) {
    const { name, volume } = this.#resourceNames(instanceId);
    const raw = await runDocker(['container', 'inspect', name]);
    const parsed = JSON.parse(raw.toString('utf8')) as Array<{
      Id: string;
      Image: string;
      Config: { User: string; Labels: Record<string, string> };
      State: { Running: boolean; StartedAt: string };
      Mounts: Array<{ Type: string; Name?: string; Destination: string; RW: boolean }>;
      HostConfig: { Privileged: boolean; CapDrop?: string[]; CapAdd?: string[]; SecurityOpt?: string[] };
      NetworkSettings: { Ports?: Record<string, Array<{ HostIp: string; HostPort: string }> | null> };
    }>;
    const info = parsed[0];
    if (!info) throw infraError('未找到公司 DSH 容器元数据');
    const labels = info.Config.Labels ?? {};
    const owns = labels[OWNER_LABEL] === instanceId && labels[SCOPE_LABEL] === this.#namespace;
    const hardened =
      !info.HostConfig.Privileged &&
      !info.HostConfig.CapAdd?.length &&
      Boolean(info.HostConfig.CapDrop?.includes('ALL')) &&
      Boolean(info.HostConfig.SecurityOpt?.some((opt) => opt.startsWith('no-new-privileges')));
    const mounts = info.Mounts.filter((m) => m.Type !== 'tmpfs' || m.Destination !== '/tmp');
    const validMount =
      mounts.length === 1 &&
      mounts[0]?.Type === 'volume' &&
      mounts[0]?.Name === volume &&
      mounts[0]?.Destination === CONTAINER_HOME &&
      mounts[0]?.RW;
    if (!owns || !hardened || info.Config.User !== '1000:1000' || !validMount) {
      throw infraError('公司 DSH 容器与登记的安全隔离策略不符');
    }
    return info;
  }

  async #containerExists(containerName: string): Promise<boolean> {
    const found = await runDocker([
      'container',
      'ls',
      '-a',
      '-q',
      '--filter',
      `name=^/${containerName}$`,
    ]);
    return Boolean(found.toString('utf8').trim());
  }

  async #provisionAndStartDocker(
    enterpriseId: string,
    instanceId: string,
  ): Promise<RunningCompanyDshInstance> {
    const { name, volume } = this.#resourceNames(instanceId);
    const exists = await this.#containerExists(name);
    let info = exists ? await this.#inspectContainer(instanceId) : null;
    const targetImageId = (
      await runDocker(['image', 'inspect', '--format', '{{.Id}}', this.#image])
    )
      .toString('utf8')
      .trim();

    const needsRecreate = info
      ? info.Image !== targetImageId ||
        info.Config.Labels?.[PRESET_SCHEMA_LABEL] !== CURRENT_PRESET_SCHEMA
      : false;
    if (info && needsRecreate) {
      if (info.State.Running) {
        // Persist latest patch & skills to the named volume before stopping so the new container boots directly with them.
        const preFiles = await this.#buildRuntimeFiles(enterpriseId, instanceId);
        await this.#writeDockerFiles(name, preFiles).catch(() => undefined);
        await runDocker(['container', 'stop', info.Id]);
      }
      // Recreate container on image or preset-schema upgrade while keeping the named volume intact.
      await runDocker(['container', 'rm', info.Id]);
      info = null;
    }

    if (!info) {
      await runDocker([
        'volume',
        'create',
        '--label',
        `${OWNER_LABEL}=${instanceId}`,
        '--label',
        `${ENTERPRISE_LABEL}=${enterpriseId}`,
        '--label',
        `${SCOPE_LABEL}=${this.#namespace}`,
        volume,
      ]);
      await runDocker([
        'container',
        'create',
        '--pull=never',
        '--name',
        name,
        '--label',
        `${OWNER_LABEL}=${instanceId}`,
        '--label',
        `${ENTERPRISE_LABEL}=${enterpriseId}`,
        '--label',
        `${SCOPE_LABEL}=${this.#namespace}`,
        '--label',
        `${PRESET_SCHEMA_LABEL}=${CURRENT_PRESET_SCHEMA}`,
        '--user',
        '1000:1000',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--pids-limit',
        '512',
        '--memory',
        '2048m',
        '--memory-swap',
        '2048m',
        '--cpus',
        '2',
        '--init',
        '--restart',
        'no',
        '--add-host',
        'host.docker.internal:host-gateway',
        '-p',
        '127.0.0.1:0:3080',
        '--mount',
        `type=volume,src=${volume},dst=${CONTAINER_HOME}`,
        '--tmpfs',
        '/tmp:rw,exec,nosuid,nodev,mode=1777,size=256m',
        '-e',
        `DOFWD_DSH_PUBLIC_URL=${this.#publicUrl}`,
        targetImageId,
      ]);
      info = await this.#inspectContainer(instanceId);
    }

    const since = new Date().toISOString();
    const wasRunning = info.State.Running;
    if (!wasRunning) {
      await runDocker(['container', 'start', name]);
    }
    const files = await this.#buildRuntimeFiles(enterpriseId, instanceId);
    await this.#writeDockerFiles(name, files);

    info = await this.#inspectContainer(instanceId);
    const binding = info.NetworkSettings.Ports?.['3080/tcp']?.[0];
    const port = Number(binding?.HostPort);
    if (!Number.isInteger(port) || port < 1) {
      throw infraError('无法读取公司 DSH 容器监听端口');
    }

    let launchToken: string | null = null;
    const maxAttempts = wasRunning ? 10 : 120;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const logArgs = wasRunning
        ? ['logs', '--since', info.State.StartedAt, name]
        : ['logs', '--since', since, '--tail', '200', name];
      const logs = (await runDocker(logArgs)).toString('utf8');
      launchToken = parseLaunchToken(logs);
      if (launchToken) break;
      const live = await this.#inspectContainer(instanceId);
      if (!live.State.Running) {
        throw infraError('公司 DSH 容器启动后提前退出，请检查容器日志');
      }
      await delay(250);
    }
    if (!launchToken) {
      const allLogs = (await runDocker(['logs', '--tail', '200', name])).toString('utf8');
      launchToken = parseLaunchToken(allLogs);
    }
    if (!launchToken) {
      throw infraError('等待公司 DSH 容器就绪超时，请稍后重试');
    }

    const cookie = await exchangeLaunchCookie(port, launchToken);
    return {
      enterpriseId,
      instanceId,
      port,
      cookie,
      lastActivityAt: Date.now(),
      tokenExpiresAt: files.tokenExpiresAt,
    };
  }

  async #startStub(enterpriseId: string, instanceId: string): Promise<RunningCompanyDshInstance> {
    if (!this.#stubLauncher) {
      throw infraError('stub 模式缺少 stubLauncher 实现');
    }
    const homeDir = join(this.#stubRootDir!, instanceId);
    mkdirSync(homeDir, { recursive: true, mode: 0o700 });
    const files = await this.#buildRuntimeFiles(enterpriseId, instanceId);
    await runWriteRuntimeLocally(homeDir, { ...files, docker: false });
    const launched = await this.#stubLauncher({ enterpriseId, instanceId, homeDir });
    if (launched.stop) {
      this.#stubStoppers.set(enterpriseId, launched.stop);
    }
    return {
      enterpriseId,
      instanceId,
      port: launched.port,
      cookie: launched.cookie,
      lastActivityAt: Date.now(),
      tokenExpiresAt: files.tokenExpiresAt,
      homeDir,
    };
  }

  /**
   * Ensures the single company-scoped DSH instance is running.
   * Deduplicates concurrent wake requests so exactly one container is provisioned per company.
   */
  async ensureRunning(enterpriseId: string): Promise<RunningCompanyDshInstance> {
    const existing = this.#instances.get(enterpriseId);
    if (existing) {
      existing.lastActivityAt = Date.now();
      await this.refreshTokenIfExpiring(enterpriseId);
      return existing;
    }

    const pending = this.#inFlightWake.get(enterpriseId);
    if (pending) return pending;

    const instanceId = dshCompanyInstanceId(enterpriseId, this.#namespace);
    const wakePromise = (
      this.#mode === 'stub'
        ? this.#startStub(enterpriseId, instanceId)
        : this.#provisionAndStartDocker(enterpriseId, instanceId)
    )
      .then((instance) => {
        this.#instances.set(enterpriseId, instance);
        return instance;
      })
      .finally(() => {
        this.#inFlightWake.delete(enterpriseId);
      });

    this.#inFlightWake.set(enterpriseId, wakePromise);
    return wakePromise;
  }

  getRunning(enterpriseId: string): RunningCompanyDshInstance | null {
    return this.#instances.get(enterpriseId) ?? null;
  }

  touch(enterpriseId: string): void {
    const inst = this.#instances.get(enterpriseId);
    if (inst) inst.lastActivityAt = Date.now();
  }

  invalidate(enterpriseId: string): void {
    this.#instances.delete(enterpriseId);
  }

  async syncCompanyConfig(enterpriseId: string): Promise<{ synced: boolean; instanceId: string }> {
    const instanceId = dshCompanyInstanceId(enterpriseId, this.#namespace);
    const running = this.#instances.get(enterpriseId);
    if (this.#mode === 'stub') {
      if (!running) return { synced: false, instanceId };
      const files = await this.#buildRuntimeFiles(enterpriseId, instanceId);
      await runWriteRuntimeLocally(running.homeDir!, {
        credentialsYaml: files.credentialsYaml,
        patchYaml: files.patchYaml,
        roleSkills: files.roleSkills,
        docker: false,
      });
      running.tokenExpiresAt = files.tokenExpiresAt;
      running.lastActivityAt = Date.now();
      return { synced: true, instanceId };
    }

    const { name } = this.#resourceNames(instanceId);
    let info: {
      Image: string;
      Config: { Labels: Record<string, string> };
      State: { Running: boolean };
    } | null = null;
    try {
      if (await this.#containerExists(name)) {
        info = await this.#inspectContainer(instanceId);
      }
    } catch {
      return { synced: false, instanceId };
    }
    if (!info || !info.State.Running) {
      if (running) this.#instances.delete(enterpriseId);
      return { synced: false, instanceId };
    }

    const { needsRecreate } = await this.#containerNeedsRecreate(info).catch(() => ({
      needsRecreate: false,
      targetImageId: info!.Image,
    }));
    if (needsRecreate) {
      // Recreate via ensureRunning so the named volume stays intact while upgrading to the new image.
      this.#instances.delete(enterpriseId);
      await this.ensureRunning(enterpriseId);
      return { synced: true, instanceId };
    }

    const files = await this.#buildRuntimeFiles(enterpriseId, instanceId);
    await this.#writeDockerFiles(name, {
      credentialsYaml: files.credentialsYaml,
      patchYaml: files.patchYaml,
      roleSkills: files.roleSkills,
    });
    const expectedHash = createHash('sha256').update(files.patchYaml, 'utf8').digest('hex');
    const applied = await this.#waitForPatchApplied(name, expectedHash);
    if (!applied) {
      // Watcher did not apply within timeout; stop cleanly and re-provision so tmpfs config-ready marker is rewritten.
      await this.stop(enterpriseId);
      await this.ensureRunning(enterpriseId);
      return { synced: true, instanceId };
    }
    if (running) {
      running.tokenExpiresAt = files.tokenExpiresAt;
      running.lastActivityAt = Date.now();
    }
    return { synced: true, instanceId };
  }

  async #callDshRpc<T>(
    enterpriseId: string,
    method: string,
    args: Record<string, unknown>,
    timeoutMs = 15_000,
  ): Promise<T> {
    const inst = await this.ensureRunning(enterpriseId);
    const rpcId = randomUUID();
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${inst.port}/api/${method}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: inst.cookie,
        },
        body: JSON.stringify({
          type: 'client-request',
          method,
          rpcId,
          payload: { args },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new DomainError(
        'RETRYABLE_INFRA_ERROR',
        `调用 DSH 接口 ${method} 失败：${error instanceof Error ? error.message : String(error)}`,
        { operation: 'dsh.rpc' },
      );
    }

    const text = await response.text();
    if (!response.ok) {
      throw new DomainError(
        'RETRYABLE_INFRA_ERROR',
        `DSH 接口 ${method} 返回 HTTP ${response.status}：${text.slice(0, 200)}`,
        { operation: 'dsh.rpc' },
      );
    }

    let envelope: {
      type?: string;
      rpcId?: string;
      result?: {
        ok?: boolean;
        value?: T;
        error?: { code?: string; message?: string };
      };
    };
    try {
      envelope = JSON.parse(text);
    } catch {
      throw new DomainError('PERMANENT_FAILURE', `DSH 接口 ${method} 返回了非 JSON 响应`, {
        operation: 'dsh.rpc',
      });
    }

    if (envelope.type !== 'server-response' || envelope.result?.ok !== true) {
      const msg = envelope.result?.error?.message || `DSH 接口 ${method} 执行失败`;
      throw new DomainError('PERMANENT_FAILURE', msg, { operation: 'dsh.rpc' });
    }

    return envelope.result.value as T;
  }

  async #listSessionImageAttachmentsWithRaw(
    enterpriseId: string,
    dshSessionId: string,
  ): Promise<RawDshAttachmentEntry[]> {
    const sid = dshSessionId.trim();
    if (!sid) return [];

    type DshEventRecord = {
      type?: string;
      event?: {
        type?: string;
        seq?: number;
        time?: number;
        data?: {
          source?: { kind?: string };
          content?: Array<{
            type?: string;
            attachment?: Record<string, unknown>;
          }>;
        };
      };
    };
    type DshEventsPage = {
      cursor?: number;
      hasMore?: boolean;
      records?: DshEventRecord[];
    };

    const allRecords: Array<NonNullable<DshEventRecord['event']>> = [];
    let beforeSeq: number | undefined;
    let throughSeq: number | undefined;

    for (let pageIdx = 0; pageIdx < 5; pageIdx += 1) {
      const requestPayload: Record<string, unknown> = {
        address: { kind: 'session', sessionId: sid },
        maxMessages: 100,
      };
      if (beforeSeq !== undefined && throughSeq !== undefined) {
        requestPayload.beforeSeq = beforeSeq;
        requestPayload.throughSeq = throughSeq;
      }

      const page = await this.#callDshRpc<DshEventsPage>(enterpriseId, 'session/events', {
        request: requestPayload,
      });
      const records = Array.isArray(page?.records) ? page.records : [];
      if (records.length === 0) break;

      let minSeq = Number.POSITIVE_INFINITY;
      for (const wrapper of records) {
        const ev = wrapper?.event;
        if (!ev || typeof ev.seq !== 'number') continue;
        if (ev.seq < minSeq) minSeq = ev.seq;
        allRecords.push(ev);
      }

      if (!page?.hasMore || !Number.isFinite(minSeq) || typeof page.cursor !== 'number') {
        break;
      }
      // Guard against non-advancing pagination cursor.
      if (beforeSeq !== undefined && minSeq >= beforeSeq) break;
      beforeSeq = minSeq;
      throughSeq = page.cursor;
    }

    allRecords.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

    const seen = new Set<string>();
    const out: RawDshAttachmentEntry[] = [];
    for (const ev of allRecords) {
      if (ev.type !== 'user/message' || ev.data?.source?.kind !== 'user') continue;
      if (!Array.isArray(ev.data.content)) continue;
      for (const part of ev.data.content) {
        if (part?.type !== 'image' || !part.attachment || typeof part.attachment !== 'object') {
          continue;
        }
        const raw = part.attachment;
        const attachmentId = typeof raw.attachmentId === 'string' ? raw.attachmentId.trim() : '';
        if (!attachmentId || seen.has(attachmentId)) continue;
        seen.add(attachmentId);

        const origDims =
          raw.originalDimensions && typeof raw.originalDimensions === 'object'
            ? (raw.originalDimensions as { width?: unknown; height?: unknown })
            : null;
        const originalDimensions =
          origDims && typeof origDims.width === 'number' && typeof origDims.height === 'number'
            ? { width: origDims.width, height: origDims.height }
            : undefined;

        const uploadedAt =
          typeof ev.time === 'number' && Number.isFinite(ev.time)
            ? new Date(ev.time).toISOString()
            : '';

        out.push({
          publicInfo: {
            index: out.length + 1,
            seq: typeof ev.seq === 'number' ? ev.seq : 0,
            uploadedAt,
            attachmentId,
            name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : null,
            mediaType: typeof raw.mediaType === 'string' ? raw.mediaType : 'image/png',
            width: typeof raw.width === 'number' ? raw.width : 0,
            height: typeof raw.height === 'number' ? raw.height : 0,
            bytes: typeof raw.bytes === 'number' ? raw.bytes : 0,
            ...(originalDimensions ? { originalDimensions } : {}),
          },
          rawRef: raw,
        });
      }
    }
    return out;
  }

  async listSessionImageAttachments(
    enterpriseId: string,
    dshSessionId: string,
  ): Promise<DshSessionImageAttachment[]> {
    const entries = await this.#listSessionImageAttachmentsWithRaw(enterpriseId, dshSessionId);
    return entries.map((entry) => entry.publicInfo);
  }

  async readSessionImageAttachment(
    enterpriseId: string,
    dshSessionId: string,
    attachmentRef: string,
  ): Promise<DshLoadedAttachmentImage> {
    const needle = attachmentRef.trim();
    if (!needle) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'attachmentId 不能为空，请先调用 company_list_chat_images 获取有效的 attachmentId',
        { operation: 'dsh.attachment.read', field: 'attachmentId' },
      );
    }

    // DSH session/attachment is store-scoped; always verify ownership in the caller's own session events first.
    const entries = await this.#listSessionImageAttachmentsWithRaw(enterpriseId, dshSessionId);
    const needleHex = needle.startsWith('sha256:') ? needle.slice('sha256:'.length) : needle;
    const matched = entries.find((entry) => {
      const id = entry.publicInfo.attachmentId;
      const idHex = id.startsWith('sha256:') ? id.slice('sha256:'.length) : id;
      return id === needle || idHex === needleHex;
    });
    if (!matched) {
      throw new DomainError(
        'NOT_FOUND',
        '当前对话中未找到指定的图片附件，请先调用 company_list_chat_images 获取有效的 attachmentId',
        { operation: 'dsh.attachment.read', field: 'attachmentId' },
      );
    }

    const res = await this.#callDshRpc<{
      attachment?: Record<string, unknown>;
      data?: string;
    }>(enterpriseId, 'session/attachment', {
      request: {
        sessionId: dshSessionId,
        attachment: matched.rawRef,
      },
    });
    if (typeof res?.data !== 'string' || !res.data) {
      throw new DomainError('PERMANENT_FAILURE', 'DSH 未返回有效的图片附件数据', {
        operation: 'dsh.attachment.read',
      });
    }

    const buffer = Buffer.from(res.data, 'base64');
    if (buffer.length === 0 || buffer.length > 12 * 1024 * 1024) {
      throw new DomainError('VALIDATION_ERROR', '对话图片附件体积须在 12MB 以内', {
        operation: 'dsh.attachment.read',
      });
    }
    const detected = detectSupportedImageMime(buffer);
    if (!detected) {
      throw new DomainError('VALIDATION_ERROR', '对话图片附件内容不是合法的 PNG / JPG / WebP 图片', {
        operation: 'dsh.attachment.read',
      });
    }
    if (detected === 'image/gif') {
      throw new DomainError('VALIDATION_ERROR', '当前暂不支持将 GIF 动图作为生图参考图或卡片素材，请上传 PNG / JPG / WebP', {
        operation: 'dsh.attachment.read',
      });
    }

    const base64 = buffer.toString('base64');
    return {
      buffer,
      base64,
      mimeType: detected,
      dataUri: `data:${detected};base64,${base64}`,
      attachment: matched.publicInfo,
    };
  }

  /**
   * Persists a rendered/generated image into the enterprise DSH workspace `.visual-previews/`
   * directory so DSH's built-in `read_image` tool can inspect the real pixels.
   * Returns `null` when the container is not running or on best-effort write failure.
   */
  async writeWorkspacePreviewFile(
    enterpriseId: string,
    filename: string,
    buffer: Buffer,
  ): Promise<string | null> {
    const safeName = filename.trim();
    if (!SAFE_PREVIEW_FILENAME_RE.test(safeName) || safeName.includes('..')) {
      throw new DomainError('VALIDATION_ERROR', '预览文件名不合法（禁止路径穿越）', {
        operation: 'dsh.preview.write',
        field: 'filename',
      });
    }
    if (buffer.length === 0 || buffer.length > 12 * 1024 * 1024) {
      throw new DomainError('VALIDATION_ERROR', '预览图片体积须在 12MB 以内', {
        operation: 'dsh.preview.write',
      });
    }

    if (this.#mode === 'stub') {
      const homeDir = this.#instances.get(enterpriseId)?.homeDir;
      if (!homeDir) return null;
      try {
        const previewDir = join(homeDir, 'workspace', VISUAL_PREVIEW_DIR_NAME);
        mkdirSync(previewDir, { recursive: true, mode: 0o700 });
        const targetPath = join(previewDir, safeName);
        const tmpPath = join(previewDir, `.tmp-${randomUUID()}`);
        writeFileSync(tmpPath, buffer, { mode: 0o644 });
        try {
          renameSync(tmpPath, targetPath);
        } finally {
          rmSync(tmpPath, { force: true });
        }
        const entries = readdirSync(previewDir)
          .filter((name) => !name.startsWith('.tmp-'))
          .map((name) => ({ name, mtimeMs: statSync(join(previewDir, name)).mtimeMs }))
          .sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const stale of entries.slice(MAX_VISUAL_PREVIEWS_KEPT)) {
          rmSync(join(previewDir, stale.name), { force: true });
        }
        return targetPath;
      } catch {
        return null;
      }
    }

    const instanceId = dshCompanyInstanceId(enterpriseId, this.#namespace);
    const { name } = this.#resourceNames(instanceId);
    let running = Boolean(this.#instances.get(enterpriseId));
    if (!running) {
      try {
        if (!(await this.#containerExists(name))) return null;
        const info = await this.#inspectContainer(instanceId);
        running = info.State.Running;
      } catch {
        return null;
      }
    }
    if (!running) return null;

    const inlineScript = [
      'import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";',
      'import { randomUUID } from "node:crypto";',
      'import { join } from "node:path";',
      'const chunks = [];',
      'for await (const c of process.stdin) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));',
      'const { filename, base64, maxKeep } = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
      'if (!/^[a-zA-Z0-9._-]{1,80}\\.(png|jpg|jpeg|webp)$/.test(filename) || filename.includes("..")) process.exit(2);',
      'const dir = "/home/dsh/workspace/.visual-previews";',
      'mkdirSync(dir, { recursive: true, mode: 0o755 });',
      'const target = join(dir, filename);',
      'const tmp = join(dir, `.tmp-${randomUUID()}`);',
      'writeFileSync(tmp, Buffer.from(base64, "base64"), { mode: 0o644 });',
      'try { renameSync(tmp, target); } finally { rmSync(tmp, { force: true }); }',
      'const files = readdirSync(dir).filter((f) => !f.startsWith(".tmp-")).map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);',
      'for (const s of files.slice(maxKeep)) rmSync(join(dir, s.f), { force: true });',
      'process.stdout.write(target);',
    ].join('\n');

    try {
      const payload = JSON.stringify({
        filename: safeName,
        base64: buffer.toString('base64'),
        maxKeep: MAX_VISUAL_PREVIEWS_KEPT,
      });
      const out = await runDocker(
        ['exec', '-i', name, 'node', '--input-type=module', '-e', inlineScript],
        payload,
        15_000,
      );
      const writtenPath = out.toString('utf8').trim();
      return writtenPath || null;
    } catch {
      return null;
    }
  }

  async createAndPromptSession(
    enterpriseId: string,
    input: {
      sessionId: string;
      agentPreset: string;
      prompt: string;
      modelSelection?: {
        provider: string;
        model: string;
        reasoningEffort?: string;
      } | null;
      clientTimeZone?: string;
    },
  ): Promise<{ sessionId: string; workspaceId: string; accepted: boolean }> {
    const wsRes = await this.#callDshRpc<{ workspace?: { workspaceId?: string } }>(
      enterpriseId,
      'workspace/create',
      { request: { path: `${CONTAINER_HOME}/workspace` } },
    );
    const workspaceId = wsRes.workspace?.workspaceId;
    if (typeof workspaceId !== 'string' || !workspaceId) {
      throw new DomainError('PERMANENT_FAILURE', 'DSH workspace/create 未返回有效的 workspaceId', {
        operation: 'dsh.session.create',
      });
    }

    const createReq = {
      workspaceId,
      agentPreset: input.agentPreset,
      sessionId: input.sessionId,
    };
    try {
      await this.#callDshRpc(enterpriseId, 'session/create', { request: createReq });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('agent-preset/not-found')) throw err;
      await new Promise((resolve) => setTimeout(resolve, 600));
      await this.#callDshRpc(enterpriseId, 'session/create', { request: createReq });
    }

    if (input.modelSelection) {
      const selectReq = {
        sessionId: input.sessionId,
        provider: input.modelSelection.provider,
        model: input.modelSelection.model,
        ...(input.modelSelection.reasoningEffort
          ? { reasoningEffort: input.modelSelection.reasoningEffort }
          : {}),
      };
      try {
        await this.#callDshRpc(enterpriseId, 'session/selectModel', { request: selectReq });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('session/model-unavailable')) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          await this.#callDshRpc(enterpriseId, 'session/selectModel', { request: selectReq }).catch(
            () => undefined,
          );
        }
      }
    }

    const promptReq: Record<string, unknown> = {
      sessionId: input.sessionId,
      requestId: randomUUID(),
      mode: 'queue',
      content: [{ type: 'text', text: input.prompt }],
      ...(input.clientTimeZone ? { clientTimeZone: input.clientTimeZone } : {}),
    };
    await this.#callDshRpc<{ accepted?: boolean }>(enterpriseId, 'session/prompt', {
      request: promptReq,
    });
    return { sessionId: input.sessionId, workspaceId, accepted: true };
  }

  /**
   * REQ-075: Injects a mid-run steer instruction into an active DSH session without
   * creating a new thread or restarting completed work.
   */
  async promptExistingSession(
    enterpriseId: string,
    input: { sessionId: string; prompt: string },
  ): Promise<{ accepted: boolean }> {
    const promptReq: Record<string, unknown> = {
      sessionId: input.sessionId,
      requestId: randomUUID(),
      mode: 'queue',
      content: [{ type: 'text', text: input.prompt }],
    };
    await this.#callDshRpc<{ accepted?: boolean }>(enterpriseId, 'session/prompt', {
      request: promptReq,
    });
    return { accepted: true };
  }

  async getSessionActivityFeed(
    enterpriseId: string,
    dshSessionId: string,
  ): Promise<OperatingSessionLiveFeed> {
    const page = await this.#callDshRpc<{ records?: RawDshEventRecord[] }>(
      enterpriseId,
      'session/events',
      {
        request: {
          address: { kind: 'session', sessionId: dshSessionId },
          maxMessages: 120,
        },
      },
    );
    return parseDshActivityEvents(dshSessionId, Array.isArray(page?.records) ? page.records : []);
  }

  async getSessionLatestTurnSummary(
    enterpriseId: string,
    dshSessionId: string,
  ): Promise<{ turnEnded: boolean; lastAssistantText: string; eventCount: number }> {
    const feed = await this.getSessionActivityFeed(enterpriseId, dshSessionId);
    return {
      turnEnded: feed.turnEnded,
      lastAssistantText: feed.lastAssistantText,
      eventCount: feed.rawEventCount,
    };
  }

  async status(enterpriseId: string): Promise<CompanyDshStatus> {
    const instanceId = dshCompanyInstanceId(enterpriseId, this.#namespace);
    const running = this.#instances.get(enterpriseId);
    let state: 'running' | 'stopped' = running ? 'running' : 'stopped';
    if (!running && this.#mode === 'docker') {
      const { name } = this.#resourceNames(instanceId);
      try {
        if (await this.#containerExists(name)) {
          const info = await this.#inspectContainer(instanceId);
          if (info.State.Running) state = 'running';
        }
      } catch {
        // Keep reporting stopped if Docker is unavailable or container inspection fails.
      }
    }
    return {
      enterpriseId,
      instanceId,
      mode: this.#mode,
      image: this.#image,
      state,
      lastActivityAt: running?.lastActivityAt ?? null,
      documentsDirectory: `${CONTAINER_HOME}/workspace`,
    };
  }

  async stop(enterpriseId: string): Promise<void> {
    const instanceId = dshCompanyInstanceId(enterpriseId, this.#namespace);
    this.#instances.delete(enterpriseId);
    await revokeDshGatewayTokens(this.#db, { enterpriseId, instanceId }).catch(() => {});

    if (this.#mode === 'stub') {
      const stopper = this.#stubStoppers.get(enterpriseId);
      this.#stubStoppers.delete(enterpriseId);
      if (stopper) await stopper();
      return;
    }

    const { name } = this.#resourceNames(instanceId);
    if (await this.#containerExists(name)) {
      await runDocker(['container', 'stop', name]).catch(() => {});
    }
  }

  async close(): Promise<void> {
    if (this.#idleTimer) clearInterval(this.#idleTimer);
    clearInterval(this.#tokenRefreshTimer);
    if (this.#mode === 'stub') {
      for (const [entId, stopper] of this.#stubStoppers.entries()) {
        this.#stubStoppers.delete(entId);
        await Promise.resolve(stopper()).catch(() => {});
      }
      this.#instances.clear();
      if (this.#ownsStubRoot && this.#stubRootDir) {
        rmSync(this.#stubRootDir, { recursive: true, force: true });
      }
    }
  }
}
