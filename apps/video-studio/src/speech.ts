import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { stat, truncate, writeFile } from "node:fs/promises";
import { release } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { artifact, type Artifact, type Workspace } from "./artifacts.ts";
import { ProductionError, type Plan } from "./director.ts";
import { audioFrames, command, pcmRate } from "./encoder.ts";
import type { Progress } from "./generation.ts";

export type Speech = {
  voice: string; revision: string;
  writePcm(work: Workspace, text: string, output: string): Promise<void>;
};

const say = promisify(execFile);

// Keep the complete native identifier, including spaces and localized qualifiers.
// The text after '#' is a sample sentence, not part of the name.
export function parseMacVoices(output: string) {
  const installed = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^(.+?)\s+([a-z]{2,3}_(?:[A-Z]{2}|\d{3}))\s+#/.exec(line);
    const voice = match?.[1].trim();
    if (match && voice && !/[\p{Cc}\p{Cs}#]/u.test(voice)) installed.set(voice, match[2]);
  }
  return Array.from(installed, ([voice, locale]) => ({ voice, locale }));
}

export async function macVoices(signal?: AbortSignal) {
  if (process.platform !== "darwin") throw new ProductionError("--voice 需要 macOS 本机语音。");
  const { stdout } = await say("/usr/bin/say", ["-v", "?"], { signal });
  return parseMacVoices(stdout);
}

export function macSpeech(voice: string): Speech {
  return {
    voice, revision: "macOS-" + release(),
    async writePcm(work, text, output) {
      if (!voice.trim() || text.includes("[["))
        throw new ProductionError("请选择语音，配音稿仅接受不含语音控制标记的纯文本。");
      const installed = await macVoices(work.signal);
      if (!installed.some(item => item.voice === voice))
        throw Object.assign(new ProductionError("本机未安装所选语音，请检查 say -v '?'。"), { code: "voice_unavailable" });
      const script = join(work.temp, "line.txt");
      const source = join(work.temp, "line.aiff");
      await writeFile(script, text, { mode: 0o600, signal: work.signal });
      const opts = { signal: work.signal };
      await say("/usr/bin/say", ["-v", voice, "-f", script, "-o", source], opts);
      await command(work, "ffmpeg", ["-v", "error", "-nostdin", "-xerror", "-f", "aiff", "-i", source,
        "-ac", "1", "-ar", String(pcmRate), "-f", "s16le", output], "本机配音转换");
    },
  };
}

const frameBytes = audioFrames(1) * 2;

// Time in whole frames. A user-specified duration is locked, a reading estimate may grow.
export async function narrate(work: Workspace, plan: Plan, speech: Speech, report: (event: Progress) => void) {
  const clips: Artifact[] = [];
  let start = 0;
  for (const shot of plan.shots) {
    const recipe = ["speech", speech.voice, speech.revision, shot.text, pcmRate];
    const clip = await artifact(work, recipe, ".pcm", async output => {
      try {
        await speech.writePcm(work, shot.text, output);
        const { size } = await stat(output);
        if (!size || size % 2) throw new ProductionError("没有有效音频。", "render");
      } catch (error) {
        work.signal?.throwIfAborted();
        const message = error instanceof ProductionError ? error.message : "请检查本机语音服务。";
        throw new ProductionError(shot.id + " 配音失败，" + message, "render");
      }
    });
    const needed = Math.ceil((await stat(clip.path)).size / frameBytes);
    if (shot.fixedDuration && shot.frames < needed)
      throw new ProductionError(`${shot.id} 配音需要至少 ${needed} 帧，请延长时长。`);
    shot.frames = Math.max(shot.frames, needed);
    shot.startFrame = start;
    start += shot.frames;
    clips.push(clip);
    report({ step: shot.id + ".speech", reused: clip.reused, sha256: clip.sha256 });
  }
  plan.frames = start;
  return clips;
}

// Sparse gaps are digital silence. No re-encoding at shot boundaries or cumulative timing drift.
export async function layVoice(work: Workspace, plan: Plan, clips: Artifact[]) {
  return placePcm(work,plan.frames,clips.map((clip,i)=>({path:clip.path,startFrame:plan.shots[i].startFrame})));
}

export async function placePcm(work:Workspace,frames:number,clips:{path:string;startFrame:number}[],channels:1|2=1) {
  const path = join(work.temp, channels === 2 ? "original.pcm" : "voice.pcm");
  await writeFile(path, "");
  await truncate(path, frames * frameBytes * channels);
  for (const clip of clips) {
    const start = clip.startFrame * frameBytes * channels;
    await pipeline(createReadStream(clip.path), createWriteStream(path, { flags: "r+", start }),
      { signal: work.signal });
  }
  return { path, demuxer: "s16le", sha256: "", channels };
}

export function timestamp(frame: number, rate: number) {
  const ms = Math.round(frame * 1000 / rate);
  const two = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return [two(ms / 3600000), two(ms / 60000 % 60), two(ms / 1000 % 60)].join(":")
    + "," + String(ms % 1000).padStart(3, "0");
}

export function subtitles(plan: Plan) {
  return plan.shots.map(({ text, startFrame, frames }, i) =>
    `${i+1}\n${timestamp(startFrame, plan.fps)} --> ${timestamp(startFrame+frames, plan.fps)}\n${text}\n`
  ).join("\n");
}
