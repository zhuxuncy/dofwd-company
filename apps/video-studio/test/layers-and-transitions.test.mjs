import assert from "node:assert/strict";
import test from "node:test";
import { applyTimeline } from "../src/timeline.ts";
import { layerGraph } from "../src/layer-filters.ts";

const basePlan = {
  version: 1,
  format: "portrait",
  fps: 24,
  frames: 240,
  modelCalls: 0,
  shots: [
    { id: "S01", text: "开场", startFrame: 0, frames: 120 },
    { id: "S02", text: "主体", startFrame: 120, frames: 120 },
  ],
};

test("applyTimeline validates and applies fade transitions across shots", () => {
  const { plan, timeline } = applyTimeline(basePlan, {
    version: 1,
    fps: 24,
    clips: [
      { slot: "S01", inFrame: 0, outFrame: 120 },
      { slot: "S02", inFrame: 0, outFrame: 120 },
    ],
    transition: { color: "black", frames: 12 },
  });
  assert.deepEqual(timeline.transition, { color: "black", frames: 12 });
  assert.deepEqual(plan.shots[0].fade, { color: "black", incoming: 0, outgoing: 6 });
  assert.deepEqual(plan.shots[1].fade, { color: "black", incoming: 6, outgoing: 0 });
});

test("applyTimeline validates PiP overlay layers and generates FFmpeg layerGraph", () => {
  const { timeline } = applyTimeline(basePlan, {
    version: 1,
    fps: 24,
    clips: [
      { slot: "S01", inFrame: 0, outFrame: 120 },
      { slot: "S02", inFrame: 0, outFrame: 120 },
    ],
    layers: [
      {
        slot: "S01",
        sourceSlot: "S02",
        track: 1,
        startFrame: 12,
        endFrame: 96,
        sourceFrame: 0,
        speed: 100,
        keys: [{ frame: 12, x: 60, y: 10, size: 30 }],
      },
    ],
  });
  assert.equal(timeline.layers?.length, 1);
  const graph = layerGraph(
    [1080, 1920],
    ["scale=1080:1920"],
    [{ layer: timeline.layers[0], media: { path: "/tmp/a.png", demuxer: "png_pipe", sha256: "abc" } }],
    ["fade=t=out:s=113:n=6:color=black"],
  );
  assert.match(graph, /\[base0\]\[layer0\]overlay=/);
  assert.match(graph, /\[picture\]$/);
});

test("applyTimeline supports sourceVideo & keepAudio cut options", () => {
  const { plan } = applyTimeline(basePlan, {
    version: 1,
    fps: 24,
    clips: [
      { slot: "S01", inFrame: 48, outFrame: 192, sourceVideo: true, keepAudio: true },
      { slot: "S02", inFrame: 0, outFrame: 120 },
    ],
  });
  assert.equal(plan.shots[0].frames, 144);
  assert.equal(plan.shots[0].sourceVideo, true);
  assert.equal(plan.shots[0].keepAudio, true);
  assert.deepEqual(plan.shots[0].trim, { inFrame: 48 });
});
