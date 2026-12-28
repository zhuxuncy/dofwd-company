import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { check, inspectScript, manifest, preview, RequestError, skill, skillPath } from "./contract.ts";
import { ProductionQueue } from "./queue.ts";
import { ProductionError } from "./director.ts";
import { OriginalSoundTooLong } from "./encoder.ts";
import { acceptFile, sendVideo, verifyFiles } from "./transport.ts";

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

// Match the API's base action budget and projectAllowance for file selections.
// The larger envelope applies only to material confirmation. File bytes arrive via PUT.
const actionJsonBytes = 64 * 1024;
const materialsJsonBytes = actionJsonBytes + 512 * 1024;

async function read(req: IncomingMessage, maxBytes = actionJsonBytes): Promise<Record<string, unknown>> {
  check(req.headers["content-type"]?.split(";")[0].trim().toLowerCase() === "application/json", 415, "需要 JSON。");
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    bytes += part.length;
    check(bytes <= maxBytes, 413, "请求超过平台的 JSON 请求大小限制。");
    parts.push(part);
  }
  let value;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))); }
  catch { throw new RequestError(400, "JSON 无效。"); }
  check(value && typeof value === "object" && !Array.isArray(value), 400, "需要 JSON 对象。");
  return value;
}

function header(req: IncomingMessage, name: string) {
  const value = req.headers[name];
  check(typeof value === "string" && value.trim() !== "", 400, "缺少 " + name + "。");
  return value;
}

const secretHash = (value: string) => createHash("sha256").update(value).digest();

async function route(req: IncomingMessage, res: ServerResponse, queue: ProductionQueue, expected: Buffer) {
  const op = req.method + " " + req.url;
  if (op === "GET /health") return json(res, 200, { ok: true });
  check(timingSafeEqual(secretHash(req.headers.authorization ?? ""), expected), 401, "服务身份无效。");
  if (op === "GET /dofwd/manifest") return json(res, 200, manifest);
  if (op === "GET " + skillPath) return res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" }).end(skill);

  const rawTenant = req.headers["x-dofwd-tenant"] ?? req.headers["x-dofwd-account"];
  check(typeof rawTenant === "string" && rawTenant.trim() !== "", 400, "缺少 x-dofwd-tenant 或 x-dofwd-account。");
  const owner = rawTenant;
  if (op === "POST /v1/plan") return json(res, 200, preview(await inspectScript(await read(req), "plan")));
  if (op === "POST /v1/jobs") {
    const requestId = header(req, "x-dofwd-request-id");
    return json(res, 202, queue.submit(owner, requestId, await inspectScript(await read(req), "render")));
  }
  const match = /^\/v1\/jobs\/([0-9a-f]{64})\/([a-z]+)$/.exec(req.url ?? "");
  check(match, 404, "接口不存在。");
  const job = queue.read(owner, match[1]);
  switch (req.method + " " + match[2]) {
    case "GET status": return json(res, 200, queue.state(job));
    case "POST cancel": return json(res, 200, queue.cancel(job));
    case "GET result":
      check(job.status === "succeeded" && job.result, 409, "成片暂不可用。");
      return json(res, 200, job.result);
    case "GET video": return sendVideo(req, res, queue.output(job), job.result!.size);
    case "PUT materials":
      await acceptFile(queue, job, req);
      return json(res, 200, { received: true });
    case "POST materials": {
      // The body may already be complete when the client stops waiting for ffprobe.
      const connection = new AbortController();
      const disconnect = () => connection.abort();
      res.once("close", disconnect);
      try {
        await queue.confirm(job, connection.signal, async signal =>
          verifyFiles(queue, job, await read(req, materialsJsonBytes), signal));
      } finally {
        res.off("close", disconnect);
      }
      return json(res, 200, { confirmed: true });
    }
    default: throw new RequestError(404, "接口不存在。");
  }
}

export function createStudio(options: { root: string; token: string; runner?: ConstructorParameters<typeof ProductionQueue>[1] }) {
  check(options.token.trim() && options.token === options.token.trim(), 500, "需要配置视频服务凭据。");
  const expected = secretHash("Bearer " + options.token);
  const queue = new ProductionQueue(options.root, options.runner);
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try { await route(req, res, queue, expected); }
    catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (error instanceof RequestError) return json(res, error.status, { error: error.message });
      if (error instanceof OriginalSoundTooLong)
        return json(res, 400, { error: error.message, code: "audio_too_long", missingMs: error.missingMs });
      if (error instanceof ProductionError) return json(res, 400, { error: error.message });
      json(res, 500, { error: "视频服务暂不可用，请检查存储后重试。" });
    }
  });
  server.once("listening", () => queue.resume());
  return { server, async close() {
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    await Promise.all([closed, queue.stop()]);
  } };
}
