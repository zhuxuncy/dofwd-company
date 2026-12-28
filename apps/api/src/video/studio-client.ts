import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DomainError } from '@dofwd-company/contracts';

export interface StudioShotPlan {
  planHash: string;
  script: string;
  format: 'landscape' | 'portrait';
  source: 'text' | 'library';
  fps: number;
  timelineVersion?: 1;
  shots: Array<{ slot: string; text: string; frames: number }>;
}

export interface StudioJobState {
  id?: string;
  jobId?: string;
  status: 'materials' | 'queued' | 'running' | 'succeeded' | 'canceled' | 'failed';
  stage?: string;
  progress?: Record<string, unknown>;
  error?: string;
  result?: {
    sha256: string;
    size: number;
    mimeType?: string;
    durationSeconds?: number;
    frames?: number;
  };
}

export interface StudioConfig {
  baseUrl: string;
  token: string;
}

const DEFAULT_TOKEN_PATHS = [
  resolve(process.cwd(), '.local/video-studio/dev.token'),
  resolve(process.cwd(), '../../.local/video-studio/dev.token'),
  fileURLToPath(new URL('../../../../.local/video-studio/dev.token', import.meta.url)),
];

export function resolveStudioConfig(override?: Partial<StudioConfig>): StudioConfig {
  const baseUrl = (
    override?.baseUrl ||
    process.env.VIDEO_STUDIO_URL ||
    process.env.DOFWD_VIDEO_URL ||
    `http://127.0.0.1:${process.env.VIDEO_STUDIO_PORT ?? '3206'}`
  ).replace(/\/$/, '');

  let token = override?.token || process.env.VIDEO_STUDIO_TOKEN || process.env.DOFWD_VIDEO_TOKEN || '';
  if (!token) {
    for (const candidate of DEFAULT_TOKEN_PATHS) {
      try {
        const read = readFileSync(candidate, 'utf8').trim();
        if (read) {
          token = read;
          break;
        }
      } catch {
        // Ignore missing dev token candidates until all paths checked.
      }
    }
  }
  return { baseUrl, token };
}

export class VideoStudioClient {
  private readonly override?: Partial<StudioConfig>;

  constructor(override?: Partial<StudioConfig>) {
    this.override = override;
  }

  private getConfig(): StudioConfig {
    const cfg = resolveStudioConfig(this.override);
    if (!cfg.token) {
      throw new DomainError(
        'RETRYABLE_INFRA_ERROR',
        '视频制片引擎凭据未配置，请先启动 apps/video-studio（pnpm dev:video）或设置 VIDEO_STUDIO_TOKEN',
        { operation: 'video-studio.config' },
      );
    }
    return cfg;
  }

  private tenantHeader(enterpriseId: string): string {
    return `ent:${enterpriseId}`;
  }

  private async requestJson<T>(
    enterpriseId: string,
    path: string,
    init: {
      method: 'GET' | 'POST';
      body?: unknown;
      requestId?: string;
      timeoutMs?: number;
    },
  ): Promise<T> {
    const cfg = this.getConfig();
    const headers: Record<string, string> = {
      authorization: `Bearer ${cfg.token}`,
      'x-dofwd-tenant': this.tenantHeader(enterpriseId),
      'x-dofwd-account': this.tenantHeader(enterpriseId),
    };
    if (init.body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    if (init.requestId) {
      headers['x-dofwd-request-id'] = init.requestId;
    }

    let response: Response;
    try {
      response = await fetch(`${cfg.baseUrl}${path}`, {
        method: init.method,
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(init.timeoutMs ?? 25_000),
      });
    } catch (error) {
      throw new DomainError(
        'RETRYABLE_INFRA_ERROR',
        `视频制片引擎暂不可达（${cfg.baseUrl}）：${error instanceof Error ? error.message : String(error)}`,
        { operation: 'video-studio.fetch' },
      );
    }

    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { error: text.slice(0, 200) };
      }
    }
    if (!response.ok) {
      const msg = typeof parsed.error === 'string' ? parsed.error : `视频制片引擎返回 HTTP ${response.status}`;
      if (response.status === 400 || response.status === 413 || response.status === 415) {
        const extra =
          parsed.code === 'audio_too_long'
            ? `（缺少约 ${Math.ceil(Number(parsed.missingMs ?? 0) / 1000)} 秒画面）`
            : '';
        throw new DomainError('VALIDATION_ERROR', `${msg}${extra}`, { operation: 'video-studio' });
      }
      if (response.status === 404) {
        throw new DomainError('NOT_FOUND', msg, { operation: 'video-studio' });
      }
      if (response.status === 409) {
        throw new DomainError('CONFLICT', msg, { operation: 'video-studio' });
      }
      throw new DomainError('RETRYABLE_INFRA_ERROR', msg, { operation: 'video-studio' });
    }
    return parsed as T;
  }

  async plan(
    enterpriseId: string,
    input: { script: string; format: 'landscape' | 'portrait'; source: 'text' | 'library' },
  ): Promise<{ plan: StudioShotPlan; planHash: string; storyboard?: StudioShotPlan; summary?: string }> {
    const raw = await this.requestJson<Record<string, unknown>>(enterpriseId, '/v1/plan', {
      method: 'POST',
      body: input,
      timeoutMs: 20_000,
    });
    const sb = (raw.storyboard ?? raw.plan ?? raw) as StudioShotPlan;
    const planHash = typeof raw.planHash === 'string' ? raw.planHash : (sb.planHash ?? '');
    return {
      plan: { ...sb, planHash },
      planHash,
      storyboard: { ...sb, planHash },
      summary: typeof raw.summary === 'string' ? raw.summary : undefined,
    };
  }

  async submit(
    enterpriseId: string,
    requestId: string,
    input: { script: string; format: 'landscape' | 'portrait'; source: 'text' | 'library'; planHash: string },
  ): Promise<StudioJobState> {
    return this.requestJson<StudioJobState>(enterpriseId, '/v1/jobs', {
      method: 'POST',
      body: input,
      requestId,
      timeoutMs: 20_000,
    });
  }

  async uploadMaterial(
    enterpriseId: string,
    studioJobId: string,
    input: { slot: string; name: string; sha256: string; bytes: Buffer; mimeType: string },
  ): Promise<void> {
    const cfg = this.getConfig();
    const headers: Record<string, string> = {
      authorization: `Bearer ${cfg.token}`,
      'x-dofwd-tenant': this.tenantHeader(enterpriseId),
      'x-dofwd-account': this.tenantHeader(enterpriseId),
      'content-type': input.mimeType || 'application/octet-stream',
      'content-length': String(input.bytes.length),
      'x-dofwd-file-slot': input.slot,
      'x-dofwd-file-name': encodeURIComponent(input.name),
      'x-dofwd-file-sha256': input.sha256,
    };
    const res = await fetch(`${cfg.baseUrl}/v1/jobs/${encodeURIComponent(studioJobId)}/materials`, {
      method: 'PUT',
      headers,
      body: new Uint8Array(input.bytes),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new DomainError(
        res.status === 400 ? 'VALIDATION_ERROR' : 'RETRYABLE_INFRA_ERROR',
        `上传素材 ${input.slot} 到制片引擎失败（HTTP ${res.status}）：${txt.slice(0, 180)}`,
        { operation: 'video-studio.uploadMaterial' },
      );
    }
  }

  async confirmMaterials(
    enterpriseId: string,
    studioJobId: string,
    payload: {
      files?: Array<{ slot: string; name: string; sha256: string; size: number }>;
      sources?: Array<{ slot: string; name: string; sha256: string; size: number }>;
      timeline?: Record<string, unknown>;
    },
  ): Promise<void> {
    await this.requestJson<{ confirmed: boolean }>(
      enterpriseId,
      `/v1/jobs/${encodeURIComponent(studioJobId)}/materials`,
      {
        method: 'POST',
        body: payload,
        timeoutMs: 60_000,
      },
    );
  }

  async getStatus(enterpriseId: string, studioJobId: string): Promise<StudioJobState> {
    return this.requestJson<StudioJobState>(
      enterpriseId,
      `/v1/jobs/${encodeURIComponent(studioJobId)}/status`,
      { method: 'GET', timeoutMs: 15_000 },
    );
  }

  async cancel(enterpriseId: string, studioJobId: string): Promise<StudioJobState> {
    return this.requestJson<StudioJobState>(
      enterpriseId,
      `/v1/jobs/${encodeURIComponent(studioJobId)}/cancel`,
      { method: 'POST', body: {}, timeoutMs: 15_000 },
    );
  }

  async getResult(
    enterpriseId: string,
    studioJobId: string,
  ): Promise<{ sha256: string; size: number; mimeType?: string; durationSeconds?: number; frames?: number }> {
    return this.requestJson(enterpriseId, `/v1/jobs/${encodeURIComponent(studioJobId)}/result`, {
      method: 'GET',
      timeoutMs: 15_000,
    });
  }

  async fetchVideoBuffer(
    enterpriseId: string,
    studioJobId: string,
    rangeHeader?: string,
  ): Promise<{ status: number; buffer: Buffer; contentType: string; contentRange?: string }> {
    const cfg = this.getConfig();
    const headers: Record<string, string> = {
      authorization: `Bearer ${cfg.token}`,
      'x-dofwd-tenant': this.tenantHeader(enterpriseId),
      'x-dofwd-account': this.tenantHeader(enterpriseId),
    };
    if (rangeHeader) headers.range = rangeHeader;
    const res = await fetch(`${cfg.baseUrl}/v1/jobs/${encodeURIComponent(studioJobId)}/video`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new DomainError(
        res.status === 404 ? 'NOT_FOUND' : 'RETRYABLE_INFRA_ERROR',
        `读取成片失败（HTTP ${res.status}）：${txt.slice(0, 160)}`,
        { operation: 'video-studio.fetchVideo' },
      );
    }
    return {
      status: res.status,
      buffer: Buffer.from(await res.arrayBuffer()),
      contentType: res.headers.get('content-type') || 'video/mp4',
      contentRange: res.headers.get('content-range') ?? undefined,
    };
  }
}
