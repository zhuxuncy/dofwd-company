import { stat } from "node:fs/promises";
import { artifact, type Media, type Workspace } from "./artifacts.ts";
import { fps, ProductionError, type Plan, type Shot } from "./director.ts";
import { audioFrames, command, mediaInput, pcmRate, streams } from "./encoder.ts";
import { placePcm } from "./speech.ts";

type SoundCut = { shot: Shot; source: Media; firstSample: number };

async function movieInfo(work: Workspace, source: Media, slot: string) {
  const info = await streams(work, mediaInput(source), slot + " 读取原片");
  const picture = info.find(stream => stream.codec_type === "video");
  const duration = Number(picture?.duration);
  const firstSample = Math.round(Number(picture?.start_time ?? 0) * pcmRate);
  if (!Number.isSafeInteger(firstSample) || !Number.isSafeInteger(Math.round(duration * pcmRate)) || duration <= 0)
    throw new ProductionError(slot + " 无法核实原片画面时长，请检查视频文件。");
  return { duration, firstSample, hasSound: info.some(stream => stream.codec_type === "audio") };
}

export async function inspectMovies(work: Workspace, plan: Plan, selected: (shot: Shot) => Media | undefined) {
  const probed = new Map<string, Awaited<ReturnType<typeof movieInfo>>>();
  const cuts: SoundCut[] = [];
  for (const shot of plan.shots) {
    const source = selected(shot);
    if (source?.demuxer !== "mov") {
      if (shot.sourceVideo) throw new ProductionError(shot.id + " 的原片选段需要 MP4 或 MOV 视频。");
      continue;
    }
    const info = probed.get(source.path) ?? await movieInfo(work, source, shot.id);
    probed.set(source.path, info);
    const outFrame = (shot.trim?.inFrame ?? 0) + shot.frames;
    if (outFrame > info.duration * fps + 0.001)
      throw new ProductionError(shot.id + " 的原片画面过短，请将出帧调至 " +
        Math.floor(info.duration * fps + 0.001) + " 以内，或替换视频。");
    if (shot.keepAudio && info.hasSound) cuts.push({ shot, source, firstSample: info.firstSample });
  }
  if (cuts.length) return { cuts, key: cuts.map(cut => [cut.shot.startFrame, soundRecipe(cut)]) };
}

function soundRecipe({ shot, source, firstSample }: SoundCut) {
  return ["movie-sound-v1", source.sha256, firstSample, pcmRate, fps, shot.trim?.inFrame, shot.frames];
}

async function extractSound(work: Workspace, cut: SoundCut) {
  const { shot, source, firstSample } = cut;
  const start = audioFrames(shot.trim?.inFrame ?? 0);
  const count = audioFrames(shot.frames);
  const filters = [
    `aresample=${pcmRate}:ochl=stereo:clev=1:async=1:first_pts=${firstSample}`,
    `atrim=start_sample=${start}:end_sample=${start + count}`, "asetpts=N/SR/TB",
  ];
  return artifact(work, soundRecipe(cut), ".pcm", async path => {
    await command(work, "ffmpeg", ["-v", "error", "-nostdin", "-xerror", "-copyts", ...mediaInput(source),
      "-map", "0:a:0", "-vn", "-af", filters.join(","), "-ac", "2", "-ar", String(pcmRate), "-f", "s16le", path],
      shot.id + " 读取原片同期声");
    const { size } = await stat(path);
    if (size % 4 || size > count * 4) throw new ProductionError(shot.id + " 的同期声长度无效。", "render");
  });
}

export async function layMovieSound(work: Workspace, frames: number, cuts: SoundCut[]) {
  const clips: { path: string; startFrame: number }[] = [];
  for (const cut of cuts) {
    const { path } = await extractSound(work, cut);
    clips.push({ path, startFrame: cut.shot.startFrame });
  }
  return placePcm(work, frames, clips, 2);
}
