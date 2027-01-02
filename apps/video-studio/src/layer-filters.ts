import { fps } from "./director.ts";
import { sampledRange, type BoundLayer, type VideoLayer } from "./video-layers.ts";

type Canvas = readonly [number, number];

export function fitCanvas([w, h]: Canvas) {
  return [
    `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2`, "setsar=1",
    `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=0x102433`,
  ];
}

function sampleMovie(layer: VideoLayer) {
  const { first, last, phase } = sampledRange(layer);
  const trim = `trim=start_frame=${first}:end_frame=${last + 1}`;
  const inputs = ["setpts=PTS-STARTPTS", `fps=${fps}`, trim];
  if (layer.speed === 100) return [...inputs, "setpts=PTS-STARTPTS"];
  return [...inputs, "tpad=stop_mode=clone:stop=1",
    `setpts='max(0,ceil((N*100-${phase})/${layer.speed}))'`, `fps=${fps}`,
    `trim=end_frame=${layer.endFrame - layer.startFrame}`];
}

function curve(keys: VideoLayer["keys"], field: "x" | "y" | "size") {
  const frame = `round(t*${fps})`;
  function interval(from: number, to: number): string {
    if (from === to) {
      const a = keys[from], b = keys[from + 1];
      if (!b || a[field] === b[field]) return String(a[field]);
      return `(${a[field]}+(${b[field]}-${a[field]})*(${frame}-${a.frame})/${b.frame - a.frame})`;
    }
    const mid = Math.ceil((from + to) / 2);
    return `if(lt(${frame},${keys[mid].frame}),${interval(from, mid - 1)},${interval(mid, to)})`;
  }
  return interval(0, keys.length - 1);
}

function layerFilters({ layer, media }: BoundLayer, canvas: Canvas) {
  const [w, h] = canvas;
  const filters = fitCanvas(canvas);
  if (media.demuxer === "mov") filters.unshift(...sampleMovie(layer));
  else filters.push("trim=end_frame=1", `zoompan=z=1:d=${layer.endFrame - layer.startFrame}:fps=${fps}:s=${w}x${h}`);
  filters.push("format=yuv420p", `setpts=PTS+${layer.startFrame}`);
  if (layer.track) {
    const size = curve(layer.keys, "size");
    const length = (pixels: number) => `'max(2,2*round(${pixels}*${size}/200))'`;
    filters.push(`scale=w=${length(w)}:h=${length(h)}:eval=frame`, "setsar=1");
  }
  return filters.join(",");
}

function placement({ keys, startFrame, endFrame }: VideoLayer) {
  const x = `'min(W-w,2*round(W*${curve(keys, "x")}/200))'`;
  const y = `'min(H-h,2*round(H*${curve(keys, "y")}/200))'`;
  return `overlay=x=${x}:y=${y}:eof_action=pass:repeatlast=0:enable='between(n,${startFrame},${endFrame - 1})'`;
}

export function layerGraph(canvas: Canvas, base: string[], overlays: BoundLayer[], fades: string[]) {
  const steps = [`[0:v:0]${base.join(",")}[base0]`];
  overlays.forEach((entry, index) => {
    steps.push(`[${index + 1}:v:0]${layerFilters(entry, canvas)}[layer${index}]`);
    steps.push(`[base${index}][layer${index}]${placement(entry.layer)}[base${index + 1}]`);
  });
  steps.push(`[base${overlays.length}]${fades.join(",") || "null"}[picture]`);
  return steps.join(";\n");
}
