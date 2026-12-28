import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { inspectScript, preview } from "../src/contract.ts";
import { ProductionQueue } from "../src/queue.ts";
import { produceVideo } from "../src/service.ts";

const script = { script: "清晨抵达。", source: "text", format: "landscape" };
async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), "studio-queue-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function terminal(queue, id) {
  for (let i = 0; i < 100; i++) {
    const state = queue.read("first", id);
    if (!["queued", "running"].includes(state.status)) return state;
    await delay(100);
  }
  assert.fail("no terminal state");
}
test("reject empty, local or modified input before acquiring a render slot", async () => {
  assert.equal(preview(await inspectScript(script, "plan")).storyboard.timelineVersion, undefined);
  await assert.rejects(inspectScript({ ...script, script: " " }, "plan"), /原稿/);
  await assert.rejects(inspectScript({ ...script, audio: "/tmp/test.mp3" }, "plan"), /未知字段/);
  const { planHash } = await inspectScript(script, "plan");
  await assert.rejects(inspectScript({ ...script, format: "portrait", planHash }, "render"), /重新预览/);
  await assert.rejects(inspectScript({ ...script, source: "library", planHash }, "render"), /重新预览/);
});

test("plan, submission and replay describe the same structured shots for the project", async t => {
  const queue = new ProductionQueue(await folder(t));
  t.after(() => queue.stop());
  const draft = { format: "portrait", source: "library", script: "末班车\n\n最后一镜是站台上的黄色雨伞。" };
  const planned = await inspectScript(draft, "plan");
  const { planHash, storyboard, serviceUiCard } = preview(planned);
  assert.equal(planHash, planned.planHash);
  assert.equal(serviceUiCard.cardKind, "choice-card");
  assert.equal(queue.pending.size, 0);
  assert.deepEqual(storyboard, {
    format: draft.format, source: draft.source, fps: planned.plan.fps, timelineVersion: 1,
    shots: [
      { slot: "S01", text: "末班车", frames: planned.plan.shots[0].frames },
      { slot: "S02", text: "最后一镜是站台上的黄色雨伞。", frames: planned.plan.shots[1].frames },
    ],
  });
  const reviewed = await inspectScript({ ...draft, planHash }, "render");
  const first = queue.submit("owner", "same-plan", reviewed);
  assert.deepEqual(first.storyboard, storyboard);
  assert.equal(first.planHash, planHash);
  assert.deepEqual(queue.submit("owner", "same-plan", reviewed), first);
  assert.equal(first.progress.stage, "materials");
});

test("a storyboard larger than the service response budget cannot start a job", async t => {
  const queue = new ProductionQueue(await folder(t));
  t.after(() => queue.stop());
  const planned = await inspectScript({ ...script, script: "x\n".repeat(16_000) }, "plan");
  assert.throws(() => preview(planned), { status: 413 });
  assert.throws(() => queue.submit("owner", "too-large", planned), { status: 413 });
  assert.equal(queue.pending.size, 0);
});

test("a stopped process resumes an interrupted job with the original receipt and private output", async t => {
  const root = await folder(t);
  const started = Promise.withResolvers();
  const original = new ProductionQueue(root, async (_, { signal }) => {
    started.resolve();
    await delay(60000, null, { signal });
  });
  const planned = await inspectScript(script, "plan");
  const { jobId } = original.submit("first", "req", planned);
  await started.promise;
  await original.stop();
  const resumed = new ProductionQueue(root);
  t.after(() => resumed.stop());
  resumed.resume();
  const done = await terminal(resumed, jobId);
  assert.equal(done.status, "succeeded");
  assert.equal(resumed.submit("first", "req", planned).jobId, jobId);
  assert.throws(() => resumed.read("other", jobId), /不存在/);
  const modified = await inspectScript({ ...script, script: "别的原稿" }, "plan");
  assert.throws(() => resumed.submit("first", "req", modified), /另一版/);
  const next = new ProductionQueue(root);
  next.resume();
  assert.equal(next.read("first", jobId).result.sha256, done.result.sha256);
  await next.stop();
});

test("canceling while a late render completes never publishes the film or stalls the next job", async t => {
  const first = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const root = await folder(t);
  const queue = new ProductionQueue(root, async (input, options) => {
    if (input.script !== script.script) throw Error("private debug data " + root);
    const film = await produceVideo(input, options);
    first.resolve();
    await finish.promise;
    return film;
  });
  const { jobId } = queue.submit("first", "slow", await inspectScript(script, "plan"));
  const queued = queue.submit("first", "next", await inspectScript({ ...script, script: "下一条" }, "plan"));
  await first.promise;
  assert.equal(queue.read("first", jobId).status, "running");
  queue.cancel(queue.read("first", jobId));
  finish.resolve();
  const failed = await terminal(queue, queued.jobId);
  assert.equal(failed.status, "failed");
  assert.ok(!failed.failure.includes(root));
  const canceled = queue.read("first", jobId);
  assert.equal(canceled.status, "canceled");
  assert.throws(() => queue.output(canceled), /暂不可用/);
  await queue.stop();
});

const selections = { materials: { audio: "original.wav" } };

async function cancelDuringProbe(queue, current) {
  const draft = await inspectScript({ ...script, source: "library" }, "plan");
  const first = queue.submit("owner", "old", draft);
  const read = receipt => queue.read("owner", receipt.jobId);
  const connection = new AbortController();
  const check = Promise.withResolvers();
  let probe;
  const old = queue.confirm(read(first), connection.signal, signal => { probe = signal; return check.promise; });
  assert.equal(queue.state(read(first)).progress.stage, "confirming");
  assert.equal(queue.submit("owner", "old", draft).progress.stage, "confirming");
  assert.equal(queue.state(read(current)).progress.stage, "materials");
  await assert.rejects(queue.confirm(read(first), connection.signal, async () => selections), { status: 409 });
  assert.equal(queue.cancel(read(first)).status, "canceled");
  assert.equal(probe.aborted, true);
  check.resolve(selections);
  await assert.rejects(old, { status: 409 });
  assert.equal(read(first).status, "canceled");
  assert.equal(read(first).materials, undefined);
  return first;
}

test("取消、断开或停机后，迟到的原声校验不能启动制作，重启只恢复已确认版本", async t => {
  const root = await folder(t);
  const attempts = [];
  const runner = async (input, { signal }) => {
    attempts.push(input);
    await delay(60000, null, { signal });
  };
  const queue = new ProductionQueue(root, runner);
  t.after(() => queue.stop());
  const next = await inspectScript({ ...script, source: "library", script: "修改后的画面" }, "plan");
  const current = queue.submit("owner", "new", next);
  const first = await cancelDuringProbe(queue, current);
  const read = receipt => queue.read("owner", receipt.jobId);
  const connection = new AbortController();
  const disconnected = queue.confirm(read(current), connection.signal, async () => selections);
  connection.abort();
  await assert.rejects(disconnected, { status: 409 });
  assert.deepEqual(queue.state(read(current)).progress.captions, ["修改后的画面"]);
  const interrupted = queue.confirm(read(current), new AbortController().signal, async () => selections);
  const stopped = queue.stop();
  await assert.rejects(interrupted, { status: 409 });
  await stopped;
  assert.equal(queue.pending.size, 0);

  const restart = new ProductionQueue(root, runner);
  t.after(() => restart.stop());
  restart.resume();
  assert.equal(restart.read("owner", first.jobId).status, "canceled");
  const job = restart.read("owner", current.jobId);
  assert.equal(restart.state(job).progress.stage, "materials");
  assert.equal(attempts.length, 0);
  const fresh = { materials: { S01: "updated.jpg" } };
  await restart.confirm(job, new AbortController().signal, async () => fresh);
  await assert.rejects(restart.confirm(restart.read("owner", current.jobId), new AbortController().signal,
    async () => selections), { status: 409 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].script, next.input.script);
  assert.equal(attempts[0].shots.S01.file, "updated.jpg");
  assert.equal(attempts[0].audio, undefined);
  await restart.stop();
});
