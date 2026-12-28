import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createStudio } from "./server.ts";

function devToken(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, "dev.token");
  try { writeFileSync(file, randomBytes(32).toString("base64url"), { flag: "wx", mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  console.log("视频服务开发凭据位于 " + file);
  return readFileSync(file, "utf8").trim();
}

const root = resolve(
  process.env.VIDEO_STUDIO_DIR ??
    process.env.DOFWD_VIDEO_DIR ??
    fileURLToPath(new URL("../../../.local/video-studio", import.meta.url)),
);
const token =
  process.env.VIDEO_STUDIO_TOKEN ??
  process.env.DOFWD_VIDEO_TOKEN ??
  (process.argv.includes("--dev") ? devToken(root) : "");
const port = Number(process.env.VIDEO_STUDIO_PORT ?? process.env.DOFWD_VIDEO_PORT ?? 3206);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("VIDEO_STUDIO_PORT 无效。");
const studio = createStudio({ root, token });
studio.server.listen(port, "127.0.0.1", () => console.log("视频制作服务 http://127.0.0.1:" + port));
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => void studio.close());
