import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { digest } from "./artifacts.ts";
import { check, checkedReceipt, storyboardReceipt, type Script, type InspectedScript } from "./contract.ts";
import { produceVideo, ProductionError, type Progress } from "./service.ts";
import { isDialogueKey, type Timeline } from "./timeline.ts";

type Result = { sha256: string; size: number; version: string; seconds: number; format: Script["format"] };
type Status = "queued" | "running" | "failed" | "succeeded" | "canceled";
type Job = {
  id: string; owner: string; input: Script; planHash: string; total: number;
  status: Status; materials?: Record<string, string>; timeline?: Timeline; captions?: string[]; failure?: string; result?: Result;
};
type Runner = typeof produceVideo;
type Active = { id: string; controller: AbortController; completed: number; stage: string };
type VerifySelection = (signal: AbortSignal) => Promise<{ materials: Record<string, string>; timeline?: Timeline }>;

export function progress(job: Job, active?: Active, selection: "materials" | "confirming" = "materials") {
  const current = active?.id === job.id && job.status === "running" ? active : undefined;
  const stage = waitingForFiles(job) ? selection : current?.stage ?? job.status;
  const completed = job.status === "succeeded" ? job.total : current?.completed ?? 0;
  return { status: job.status, progress: { stage, completed, total: job.total, message: job.failure,
    captions: stage === "materials" ? job.captions : undefined } };
}

export function waitingForFiles(job: Job) {
  return job.input.source === "library" && job.status === "queued" && !job.materials;
}

function project(job: Job) {
  const shots: Record<string, {file: string}> = {};
  for (const [slot, file] of Object.entries(job.materials ?? {})) {
    if (slot !== "audio" && slot !== "music" && !isDialogueKey(slot)) shots[slot] = { file };
  }
  return { script: job.input.script, format: job.input.format, shots, audio: job.materials?.audio };
}

function updateProgress(active: Active, { step }: Progress) {
  if (step.startsWith("S")) active.completed++;
  else active.stage = step;
}

// One process owns this private directory. Acknowledgements are atomically replaced
// before responding. In-flight renders can resume using completed component hashes.
export class ProductionQueue {
  readonly root: string;
  readonly runner: Runner;
  readonly pending = new Set<string>();
  private readonly confirmations = new Map<string, AbortController>();
  private active?: Active;
  private stopping = false;
  private current?: Promise<void>;

  constructor(root: string, runner: Runner = produceVideo) {
    this.root = root;
    this.runner = runner;
    mkdirSync(join(root, "jobs"), { recursive: true, mode: 0o700 });
  }

  resume() {
    for (const filename of readdirSync(join(this.root, "jobs"))) {
      if (!/^[a-f0-9]{64}\.json$/.test(filename)) continue;
      const job = this.load(filename.slice(0, -5));
      if (job.status === "running") this.save({ ...job, status: "queued" });
      else if (job.status === "queued" && !waitingForFiles(job)) this.pending.add(job.id);
    }
    this.next();
  }

  async stop() {
    this.stopping = true;
    for (const confirmation of this.confirmations.values()) confirmation.abort();
    this.active?.controller.abort();
    await this.current;
  }

  private file(id: string) {
    check(/^[0-9a-f]{64}$/.test(id), 404, "任务不存在。");
    return join(this.root, "jobs", id + ".json");
  }

  private load(id: string): Job {
    const path = this.file(id);
    check(existsSync(path), 404, "任务不存在。");
    return JSON.parse(readFileSync(path, "utf8"));
  }

  private save(job: Job) {
    const path = this.file(job.id);
    writeFileSync(path + ".tmp", JSON.stringify(job), { mode: 0o600 });
    renameSync(path + ".tmp", path);
    if (job.status === "queued" && !waitingForFiles(job)) {
      this.pending.add(job.id);
      setImmediate(() => this.next());
    }
  }

  read(owner: string, id: string) {
    const job = this.load(id);
    check(job.owner === owner, 404, "任务不存在。");
    return job;
  }

  state(job: Job) {
    return progress(job, this.active, this.confirmations.has(job.id) ? "confirming" : "materials");
  }

  submit(owner: string, requestId: string, planned: InspectedScript) {
    const id = digest([owner, requestId]);
    const { input, planHash, plan } = planned;
    if (existsSync(this.file(id))) {
      const existing = this.read(owner, id);
      check(existing.planHash === planHash, 409, "此请求号已用于另一版短片。");
      // The service-v1 acknowledgement is always 202. The status URL is authoritative on replay.
      return checkedReceipt({ jobId: id, ...storyboardReceipt(planned), status: "queued",
        ...(waitingForFiles(existing) && { progress: this.state(existing).progress }) });
    }
    const job: Job = { id, owner, input, planHash, total: plan.shots.length, status: "queued" };
    if (input.source === "library") job.captions = plan.shots.map(shot => shot.text);
    const receipt = checkedReceipt({ jobId: id, ...storyboardReceipt(planned), ...this.state(job) });
    this.save(job);
    return receipt;
  }

  sources(id: string) {
    return join(this.root, "inputs", id);
  }

  private work(owner: string) {
    return join(this.root, "cache", digest(owner));
  }

  output(job: Job) {
    check(job.status === "succeeded" && job.result, 409, "视频暂不可用。");
    return join(this.work(job.owner), job.result.sha256 + ".mp4");
  }

  requireOpenSelection(job: Job) {
    check(!this.stopping && waitingForFiles(job) && !this.confirmations.has(job.id),
      409, "任务正在确认或已不再接收素材。");
  }

  // Reserve before reading the POST body. A second window polling after an API
  // timeout must not see an editable project while ffprobe can still finish.
  // Only the final atomic save survives a restart and authorizes rendering.
  async confirm(job: Job, connection: AbortSignal, verify: VerifySelection) {
    this.requireOpenSelection(job);
    const controller = new AbortController();
    const signal = AbortSignal.any([connection, controller.signal]);
    this.confirmations.set(job.id, controller);
    try {
      signal.throwIfAborted();
      const { materials, timeline } = await verify(signal);
      signal.throwIfAborted();
      const current = this.read(job.owner, job.id);
      check(waitingForFiles(current), 409, "此任务已取消或不再接收素材。");
      this.save({ ...current, materials, timeline, captions: undefined });
    } catch (error) {
      check(!signal.aborted, 409, "本次素材确认已中断，请刷新任务状态。");
      throw error;
    } finally {
      this.confirmations.delete(job.id);
    }
  }

  cancel(job: Job) {
    if (job.status !== "queued" && job.status !== "running") return this.state(job);
    job.status = "canceled";
    this.save(job);
    this.pending.delete(job.id);
    this.confirmations.get(job.id)?.abort();
    if (this.active?.id === job.id) this.active.controller.abort();
    else this.cleanup(job);
    return this.state(job);
  }

  private cleanup(job: Job) {
    if (job.input.source === "library") {
      void rm(this.sources(job.id), { recursive: true, force: true })
        .catch(() => console.error("视频任务的暂存素材清理失败。"));
    }
  }

  private next() {
    if (this.stopping || this.active) return;
    const id = this.pending.values().next().value;
    if (!id) return;
    this.pending.delete(id);
    this.active = { id, controller: new AbortController(), completed: 0, stage: "shots" };
    this.current = this.execute(this.active).finally(() => {
      this.active = undefined;
      setImmediate(() => this.next());
    });
  }

  private async execute(active: Active) {
    const job = this.load(active.id);
    this.save({ ...job, status: "running" });
    const signal = active.controller.signal;
    try {
      const film = await this.runner(project(job), { projectDir: this.sources(job.id), workDir: this.work(job.owner),
        timeline: job.timeline, materials:job.materials, signal, onProgress: event => updateProgress(active, event) });
      const { size } = await stat(film.output);
      signal.throwIfAborted();
      const sha256 = film.components.find(component => component.step === "film")!.sha256;
      const { frames, fps, format } = film.plan;
      this.save({ ...job, status: "succeeded",
        result: { size, sha256, version: film.version, seconds: frames / fps, format } });
    } catch (error) {
      if (signal.aborted) return;
      const failure = error instanceof ProductionError ? error.message : "制作失败，请核对编码环境和可用磁盘空间。";
      this.save({ ...job, status: "failed", failure });
    } finally {
      if (!this.stopping) this.cleanup(job);
    }
  }
}
