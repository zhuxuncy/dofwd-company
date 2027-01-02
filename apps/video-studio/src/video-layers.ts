import type { Media } from "./artifacts.ts";
import { ProductionError, type Plan, type Shot } from "./director.ts";

type VideoKey = { frame: number; x: number; y: number; size: number };
export type VideoLayer = {
  slot: string; sourceSlot: string; track: number; startFrame: number; endFrame: number;
  sourceFrame: number; speed: number; keys: VideoKey[];
};
export type BoundLayer = { layer: VideoLayer; media: Media };

const whole = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const percent = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 100;

function fields(value: unknown, names: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== names.length || !names.every(name => Object.hasOwn(value, name)))
    throw new ProductionError("请核对视频轨道和关键帧字段。");
  return value as Record<string, unknown>;
}

function readKeys(value: unknown, start: number, end: number): VideoKey[] {
  if (!Array.isArray(value) || !value.length) throw new ProductionError("请设置片段起点的画面关键帧。");
  let last = -1;
  return value.map((item, index) => {
    const { frame, x, y, size } = fields(item, ["frame", "x", "y", "size"]);
    if (!whole(frame) || frame <= last || frame >= end || (!index && frame !== start) ||
        !percent(x) || !percent(y) || !percent(size) || !size || x + size > 100 || y + size > 100)
      throw new ProductionError("请检查画面关键帧顺序、位置和大小。");
    last = frame;
    return { frame, x, y, size };
  });
}

export function sampledRange(layer: VideoLayer) {
  const from = Math.round(layer.sourceFrame * 100);
  const last = from + (layer.endFrame - layer.startFrame - 1) * layer.speed;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(last) || from / 100 !== layer.sourceFrame)
    throw new ProductionError(layer.slot + " 的视频取帧精度无效。");
  return { first: Math.floor(from / 100), last: Math.floor(last / 100), phase: from % 100 };
}

function checkSource(layer: VideoLayer, shot: Shot, movie: boolean) {
  const { first, last } = sampledRange(layer);
  const start = shot.trim?.inFrame ?? 0;
  if (!movie) {
    if (layer.speed !== 100 || layer.sourceFrame !== 0)
      throw new ProductionError(shot.id + " 的静态图片不支持变速或偏移取材。");
  } else if (first < start || last >= start + shot.frames) {
    throw new ProductionError(shot.id + " 的视频片段取帧超出已选区间。");
  }
}

function readLayer(value: unknown, shots: Map<string, Shot>): VideoLayer {
  const { slot, sourceSlot, track, startFrame, endFrame, sourceFrame, speed, keys } =
    fields(value, ["slot", "sourceSlot", "track", "startFrame", "endFrame", "sourceFrame", "speed", "keys"]);
  const host = typeof slot === "string" && shots.get(slot);
  const source = typeof sourceSlot === "string" && shots.get(sourceSlot);
  if (!host || !source) throw new ProductionError("视频轨道只能引用本稿的镜头。");
  if (!whole(track) || !whole(startFrame) || !whole(endFrame) || startFrame >= endFrame || endFrame > host.frames ||
      !whole(speed) || !speed || typeof sourceFrame !== "number" || !(sourceFrame >= 0))
    throw new ProductionError(host.id + " 的轨道、画面区间或变速参数无效。");
  const points = readKeys(keys, startFrame, endFrame);
  if (!track) {
    if (host !== source || points.length !== 1 || points[0].size !== 100 ||
        points[0].x !== 0 || points[0].y !== 0)
      throw new ProductionError(host.id + " 的主画面分段只能全屏使用本镜素材。");
    if (host.keepAudio && (speed !== 100 || sourceFrame !== (host.trim?.inFrame ?? 0) + startFrame))
      throw new ProductionError(host.id + " 保留同期声时不能单独调整主画面速度或取材位置。");
  }
  const layer = { slot: host.id, sourceSlot: source.id, track, startFrame, endFrame, sourceFrame, speed, keys: points };
  if (source.sourceVideo || speed !== 100 || sourceFrame !== 0) checkSource(layer, source, true);
  return layer;
}

const byTrack = (a: VideoLayer, b: VideoLayer) => a.track - b.track || a.startFrame - b.startFrame;

export function readLayers(value: unknown, plan: Plan) {
  if (!Array.isArray(value)) throw new ProductionError("请提供视频轨道列表。");
  const shots = new Map(plan.shots.map(shot => [shot.id, shot]));
  const layers = value.map(item => readLayer(item, shots));
  const lastEnd = new Map<string, number>();
  for (const layer of layers.toSorted(byTrack)) {
    const key = layer.slot + "/" + layer.track;
    if (layer.startFrame < (lastEnd.get(key) ?? 0))
      throw new ProductionError(layer.slot + " 同一视频轨道的片段不能重叠。");
    lastEnd.set(key, layer.endFrame);
  }
  return layers;
}

// Called both at upload confirmation and on the actual render snapshots.
// The layer specifies a slot only, never a new path or a filter expression.
export function bindLayers(plan: Plan, layers: VideoLayer[] | undefined, selected: (shot: Shot) => Media | undefined) {
  const bound = new Map<string, BoundLayer[]>();
  if (!layers?.length) return bound;
  const shots = new Map(plan.shots.map(shot => [shot.id, shot]));
  for (const layer of layers.toSorted(byTrack)) {
    const source = shots.get(layer.sourceSlot)!;
    const media = selected(source);
    if (!media) throw new ProductionError(source.id + " 尚未选择视频轨道需要的画面素材。");
    const movie = media.demuxer === "mov";
    checkSource(layer, source, movie);
    if (!layer.track && (!movie || layer.speed === 100 && layer.sourceFrame ===
        (source.trim?.inFrame ?? 0) + layer.startFrame)) continue;
    const entries = bound.get(layer.slot) ?? [];
    entries.push({ layer, media });
    bound.set(layer.slot, entries);
  }
  return bound;
}
