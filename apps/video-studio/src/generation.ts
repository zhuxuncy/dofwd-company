import { artifact, digest, type Media, type Workspace } from "./artifacts.ts";
import { ProductionError, type Plan, type Shot } from "./director.ts";
import { checkGenerated } from "./encoder.ts";

type Stage = "image" | "video";
export type MediaModel = {
  id: string;
  revision: string;
  generate(request: {
    text: string; format: Plan["format"]; fps: number; frames: number;
    referencePng?: string; destination: string; requestId: string; signal?: AbortSignal;
  }): Promise<void>;
};
export type Catalog = Partial<Record<Stage, readonly MediaModel[]>>;
export type Progress = {
  step: string; reused: boolean; sha256: string;
  model?: { id: string; revision: string };
};

const stages = ["image", "video"] as const;

// Resolve every selection before the first generation, including selections satisfied by a cache hit.
export function selectModels(plan: Plan, catalog: Catalog = {}) {
  const selected = new Map<string, Partial<Record<Stage, MediaModel>>>();
  for (const shot of plan.shots) {
    const providers: Partial<Record<Stage, MediaModel>> = {};
    for (const stage of stages) {
      const id = shot.models?.[stage];
      if (!id) continue;
      const matches = catalog[stage]?.filter(m => m.id === id) ?? [];
      if (matches.length !== 1 || !matches[0].revision.trim())
        throw new ProductionError(`${shot.id} 的 ${stage} 模型未授权或版本不明确。`, "permission");
      providers[stage] = matches[0];
    }
    selected.set(shot.id, providers);
  }
  return selected;
}

type Context = { work: Workspace; plan: Plan; report: (event: Progress) => void };

export async function generateMedia(ctx: Context, shot: Shot, providers: Partial<Record<Stage, MediaModel>>) {
  const { work, plan, report } = ctx;
  let media: Media | undefined;
  for (const stage of stages) {
    const provider = providers[stage];
    if (!provider) continue;
    const model = { id: provider.id, revision: provider.revision };
    const step = shot.id + "." + stage;
    const input = { text: shot.text, format: plan.format, fps: plan.fps, frames: shot.frames };
    const recipe = ["generate", step, model, input, media?.sha256];
    const demuxer = stage === "image" ? "png_pipe" : "mov";
    const result = await artifact(work, recipe, stage === "image" ? ".png" : ".mp4", async destination => {
      try {
        await provider.generate({ ...input, destination, requestId: digest(recipe),
          referencePng: media?.path, signal: work.signal });
      } catch {
        work.signal?.throwIfAborted();
        throw new ProductionError(step + " 请求未确认，请先核实原任务。", "model");
      }
      await checkGenerated(work, { path: destination, demuxer }, shot, step);
    });
    report({ step, model, reused: result.reused, sha256: result.sha256 });
    media = { path: result.path, sha256: result.sha256, demuxer };
  }
  return media;
}
