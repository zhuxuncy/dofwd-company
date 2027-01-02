import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { mediaDemuxer, supportsMedia } from "./artifacts.ts";
import { check, inspectScript } from "./contract.ts";
import { checkOriginalSound, checkMusic, checkDialogueLength } from "./encoder.ts";
import type { ProductionQueue } from "./queue.ts";
import { inspectMovies } from "./source-video.ts";
import { bindLayers } from "./video-layers.ts";
import type { Shot } from "./director.ts";
import { applyTimeline, dialogueSources, isDialogueKey } from "./timeline.ts";

type Job = ReturnType<ProductionQueue["read"]>;

export async function acceptFile(queue: ProductionQueue, job: Job, req: IncomingMessage) {
  const key = req.headers["x-content-sha256"];
  const extension = req.headers["x-content-extension"];
  check(supportsMedia(extension, "picture") || supportsMedia(extension, "audio"), 400, "素材格式无效。");
  check(typeof key === "string" && /^[a-f0-9]{64}$/.test(key), 400, "素材摘要缺失。");
  const size = Number(req.headers["content-length"]);
  check(Number.isSafeInteger(size) && size > 0, 400, "素材长度无效。");
  queue.requireOpenSelection(job);
  const folder = queue.sources(job.id);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const temp = join(folder, randomUUID() + ".part");
  try {
    const hash = createHash("sha256");
    const writer = createWriteStream(temp, { flags: "wx", mode: 0o600 });
    await pipeline(req, async function* (chunks) {
      for await (const chunk of chunks) {
        hash.update(chunk);
        yield chunk;
      }
    }, writer);
    check(writer.bytesWritten === size && hash.digest("hex") === key, 409, "素材校验失败，请重新选择。");
    queue.requireOpenSelection(queue.read(job.owner, job.id));
    await rename(temp, join(folder, key + extension));
  } finally {
    await rm(temp, { force: true });
  }
}

function uploadedFiles(folder: string, total: number, files: unknown) {
  check(Array.isArray(files) && files.length, 400, "请选择素材。");
  const selected: Record<string, string> = {};
  for (const file of files) {
    check(file && typeof file === "object", 400, "素材无效。");
    const { slot, sha256, extension } = file;
    const index = typeof slot === "string" ? Number(slot.slice(1)) : NaN;
    const picture = Number.isInteger(index) && index > 0 && index <= total && slot === "S" + String(index).padStart(2, "0");
    check((slot === "audio" || slot === "music" || picture || isDialogueKey(slot)) && !selected[slot], 400, "素材位置无效或重复。");
    check(supportsMedia(extension, picture ? "picture" : "audio"), 400, "素材格式无效。");
    check(typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256) &&
      existsSync(join(folder, sha256 + extension)), 409, "素材尚未上传完成。");
    selected[slot] = sha256 + extension;
  }
  return selected;
}

export async function verifyFiles(queue: ProductionQueue, job: Job, body: Record<string, unknown>, signal: AbortSignal) {
  signal.throwIfAborted();
  // Old servers only recognize "files". A cut must never silently render in script order.
  const edited = Object.hasOwn(body, "timeline");
  const fields = edited ? ["sources", "timeline"] : ["files"];
  check(Object.keys(body).every(key => fields.includes(key)), 400, "请核对素材清单与时间线字段。");
  const folder = queue.sources(job.id);
  const selected = uploadedFiles(folder, job.total, edited ? body.sources : body.files);
  if (selected.music) check(edited,400,"背景音乐需要混音时间线。");
  if (!edited) check(!Object.keys(selected).some(isDialogueKey),400,"对白需要提交时间线。");

  const { plan } = await inspectScript({ ...job.input, planHash: job.planHash }, "render");
  const cut = edited ? applyTimeline(plan, body.timeline) : undefined;
  const current = cut?.plan ?? plan;
  const work = { root: queue.root, temp: folder, signal };
  const lines = dialogueSources(current, cut?.timeline, selected);
  const picture = (shot: Shot) => {
    const path = selected[shot.id];
    return path ? { path, demuxer: mediaDemuxer(path, shot.id), sha256: path.slice(0, 64) } : undefined;
  };
  bindLayers(current, cut?.timeline.layers, picture);
  await inspectMovies(work, current, picture);
  for (const line of lines) {
    await checkDialogueLength(work, line);
  }
  if (selected.music) await checkMusic(work,
    {path:selected.music,demuxer:mediaDemuxer(selected.music,"music")},current.frames,cut?.timeline.mix);
  if (selected.audio) {
    // Only the verified digest and extension enter ffprobe. Check again on the render snapshot.
    await checkOriginalSound(work, current.frames,
      { path: selected.audio, demuxer: mediaDemuxer(selected.audio, "audio") });
  }
  return { materials: selected, timeline: cut?.timeline };
}

function interval(range: string | undefined, size: number) {
  if (!range) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return null;
  return { start, end };
}

export async function sendVideo(req: IncomingMessage, res: ServerResponse, file: string, size: number) {
  check((await stat(file)).size === size, 409, "成片文件不完整。");
  const range = req.headers.range;
  const bytes = interval(range, size);
  if (!bytes) return res.writeHead(416, { "Content-Range": "bytes */" + size }).end();
  const { start, end } = bytes;
  res.writeHead(range ? 206 : 200, {
    "Content-Type": "video/mp4", "Content-Length": end - start + 1, "Accept-Ranges": "bytes",
    ...(range && { "Content-Range": "bytes " + start + "-" + end + "/" + size }),
  });
  await pipeline(createReadStream(file, { start, end }), res);
}
