import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { ProductionError } from "./director.ts";

export type Workspace = { root: string; temp: string; signal?: AbortSignal };
export type Artifact = { path: string; sha256: string; reused: boolean };
export type Media = { path: string; demuxer: string; sha256: string; channels?: 1 | 2 };

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function fileHash(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function withWorkspace<T>(root: string, signal: AbortSignal | undefined,
  action: (workspace: Workspace) => Promise<T>) {
  signal?.throwIfAborted();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(root, "work-"));
  try { return await action({ root, temp, signal }); }
  finally { await rm(temp, { recursive: true, force: true }); }
}

// Explicit demuxers prevent a playlist disguised as a photo or movie reading additional files.
const images = { ".jpg": "jpeg_pipe", ".jpeg": "jpeg_pipe", ".png": "png_pipe" };
const movie = { ".mp4": "mov", ".mov": "mov" };
const audio = { ".wav": "wav", ".mp3": "mp3", ".m4a": "mov" };
const formats: Record<string, Record<string, string>> = { picture: { ...images, ...movie }, audio };

export function supportsMedia(extension: unknown, kind: "picture" | "audio") {
  return typeof extension === "string" && Object.hasOwn(formats[kind], extension);
}

export function mediaDemuxer(file: string, label: string) {
  const demuxer = formats[label === "audio" || label==="music" ? "audio" : "picture"][extname(file).toLowerCase()];
  if (!demuxer) throw new ProductionError(`${label} 素材格式不支持。`);
  return demuxer;
}

export async function snapshot(dir: string, temp: string, file: string, label: string, audioIndex?:number): Promise<Media> {
  const ext = extname(file).toLowerCase();
  const demuxer = mediaDemuxer(file, label);
  const denied = new ProductionError(`${label} 只能使用项目目录内的素材。`, "permission");
  if (isAbsolute(file) || file.includes(":") || file.split(/[\\/]/).includes("..")) throw denied;
  try {
    const base = await realpath(dir);
    const source = await realpath(join(base, file));
    const rel = relative(base, source);
    if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) throw denied;
    if (!(await stat(source)).isFile()) throw new ProductionError(`${label} 需要普通文件。`);
    const path = join(temp, (audioIndex===undefined ? label : "dialogue-"+audioIndex) + ext);
    await copyFile(source, path);
    return { path, demuxer, sha256: await fileHash(path) };
  } catch (error) {
    if (error instanceof ProductionError) throw error;
    throw new ProductionError(`${label} 素材不存在或无法读取。`);
  }
}

export async function publish(work: Workspace, name: string, data: string) {
  const path = join(work.root, name);
  const tmp = join(work.temp, name);
  await writeFile(tmp, data, { mode: 0o600 });
  work.signal?.throwIfAborted();
  await rename(tmp, path);
  return path;
}

// One atomic pointer per recipe. Concurrent renders never expose a partially encoded file.
export async function artifact(work: Workspace, recipe: unknown, ext: string,
  build: (target: string) => Promise<void>): Promise<Artifact> {
  const key = digest(["studio-local-v1", recipe]);
  const index = key + ".sha256";
  work.signal?.throwIfAborted();
  try {
    const sha256 = await readFile(join(work.root, index), "utf8");
    if (/^[a-f0-9]{64}$/.test(sha256)) {
      const path = join(work.root, sha256 + ext);
      if (await fileHash(path) === sha256) return { path, sha256, reused: true };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  work.signal?.throwIfAborted();
  const tmp = join(work.temp, key + ext);
  await build(tmp);
  const sha256 = await fileHash(tmp);
  const path = join(work.root, sha256 + ext);
  work.signal?.throwIfAborted();
  await rename(tmp, path);
  await publish(work, index, sha256);
  return { path, sha256, reused: false };
}
