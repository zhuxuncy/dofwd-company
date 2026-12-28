import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { inspectScript } from "../src/contract.ts";
import { createStudio } from "../src/server.ts";

async function serve(t) {
  const root = await mkdtemp(join(tmpdir(), "studio-materials-"));
  const token = randomUUID();
  const studio = createStudio({ root, token, runner: (_, { signal }) => delay(60000, null, { signal }) });
  t.after(async () => {
    await studio.close();
    await rm(root, { recursive: true, force: true });
  });
  studio.server.listen(0, "127.0.0.1");
  await once(studio.server, "listening");
  const base = "http://127.0.0.1:" + studio.server.address().port;
  const headers = { Authorization: "Bearer " + token, "X-DoFwd-Account": "owner", "X-DoFwd-Request-Id": "once" };
  const post = (path, body) => fetch(base + path, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body,
  });
  return { studio, base, headers, post };
}

test("only material confirmation accepts the extra project selection budget", async t => {
  const { base, headers, post } = await serve(t);
  const input = { script: "画面\n".repeat(620), source: "library", format: "portrait" };
  const { planHash } = await inspectScript(input, "plan");
  const receipt = await post("/v1/jobs", JSON.stringify({ ...input, planHash }));
  assert.equal(receipt.status, 202);
  const { jobId, storyboard } = await receipt.json();
  const path = "/v1/jobs/" + jobId + "/materials";
  const photo = Buffer.from("test");
  const sha256 = createHash("sha256").update(photo).digest("hex");
  const upload = await fetch(base + path, { method: "PUT", body: photo,
    headers: { ...headers, "X-Content-Sha256": sha256, "X-Content-Extension": ".png" } });
  assert.equal(upload.status, 200);
  const files = storyboard.shots.map(({ slot }) => ({ slot, extension: ".png", sha256 }));
  const body = JSON.stringify({ files });
  assert.ok(Buffer.byteLength(body) > 64 * 1024);
  assert.equal((await post("/v1/plan", body)).status, 413);
  assert.equal((await post(path, body.padEnd((64 + 512) * 1024 + 1))).status, 413);
  const confirmed = await post(path, body);
  assert.equal(confirmed.status, 200, await confirmed.text());
});

test("收到确认请求头就锁定选材，中断与清单核验失败后可以重新确认", async t => {
  const { studio, base, headers, post } = await serve(t);
  const input = { script: "清晨", source: "library", format: "portrait" };
  const { planHash } = await inspectScript(input, "plan");
  const { jobId } = await (await post("/v1/jobs", JSON.stringify({ ...input, planHash }))).json();
  const path = "/v1/jobs/" + jobId;
  const materials = path + "/materials";
  const status = async () => (await fetch(base + path + "/status", { headers })).json();
  const accepted = once(studio.server, "request");
  const pending = request(base + materials, { method: "POST", headers: { ...headers, "Content-Type": "application/json" } });
  pending.on("error", () => {}); // The incomplete POST below deliberately closes its socket.
  pending.write("{");
  const [, response] = await accepted;
  const closed = once(response, "close");
  try {
    const current = await status();
    assert.equal(current.progress.stage, "confirming");
    assert.equal(current.progress.captions, undefined);
    assert.equal((await post(materials, "{}")).status, 409);
    const upload = await fetch(base + materials, { method: "PUT", body: "test",
      headers: { ...headers, "X-Content-Sha256": createHash("sha256").update("test").digest("hex"),
        "X-Content-Extension": ".png" } });
    assert.equal(upload.status, 409);
  } finally {
    pending.destroy();
    await closed;
  }
  assert.equal((await status()).progress.stage, "materials");
  assert.equal((await post(materials, "{}")).status, 400);
  assert.deepEqual((await status()).progress.captions, ["清晨"]);
  assert.equal((await post(path + "/cancel", "{}")).status, 200);
  assert.equal((await status()).status, "canceled");
  assert.equal((await post(materials, "{}")).status, 409);
});
