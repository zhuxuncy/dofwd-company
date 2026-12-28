import { digest } from "./artifacts.ts";
import { planVideo, type Plan } from "./director.ts";

export class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function check(condition: unknown, status: number, message: string): asserts condition {
  if (!condition) throw new RequestError(status, message);
}

export const skillPath = "/dofwd/skills/video-production/SKILL.md";
const description = "将原稿拆成分镜，确认后使用文字画面或用户在任务卡中指定的资料库素材合成 MP4。";
export const skill = [
  "---", "name: video-production", "description: " + description, "---",
  "若平台已绑定当前工作台且提供相应工具，查看、修改分镜原稿、采用候选、调整时间线、预览及撤销按平台工作台指引执行。此时不要另调 plan 或创建制作任务。以下步骤用于预览新原稿和确认制片。",
  "仅在用户明确要求制作短片或查看分镜时使用。制片服务支持静音文字样片和资料库素材剪辑，暂不支持自动配音。",
  "先整理原稿，每行一个镜头。调用 dofwd_service_call，slug 为 video-studio，action 为 plan。",
  "params 使用 script、format（landscape 或 portrait）、source（text 文字样片或 library 资料库素材）。",
  "需要 AI 生成镜头时选择 library。用户在工作台选中镜头，点击「用 AI 生成镜头」，本人选模型、核对费用并确认。可选一张首帧。生成后先对比候选，本人采用后仍需确认传输。不要代替本人提交生成请求。",
  "用户通过「引用·视频镜头」讨论改动时，按引用中的项目、修订、镜头与原文给出单镜建议和可复制的画面描述。没有提供实际素材时不可声称看过画面。引用本身不授权制作。保持原声和其他镜头，不自动提交新任务或修改选材。",
  "只看分镜时到此为止。先向用户展示分镜、画幅、素材方式和片长，等用户确认。修改后重新 plan。",
  "本人可在分镜卡保存为视频项目，关页后从视频制作服务的最近项目继续。保存项目不等于同意制作、外发素材或付费生成。",
  "资料库模式支持剪辑时，引导本人在工作台「时间线」调序、裁短、预览。原分镜的顺序和片长用于核对原稿，实际剪辑以确认素材时显示的时间线为准。复用已剪项目时保持原稿、空行、画幅和素材模式不变，避免重排原稿或重复生成镜头。成片修改请先创建副本。",
  "确认后调用 render，原样传递以上三个字段和返回的 planHash，走平台审批。同一委托重试沿用原 requestId。",
  "library 任务由本人在任务卡中指定素材并授权。不要请求路径、网址、凭据或文件内容，未选画面的镜头使用文字卡。",
  "回应任务已登记，提示在原对话的任务卡查看。无需循环轮询。用户追问或要求取消时通过 dofwd_service_job 使用平台 jobId。",
  "未成功前不要承诺已完成。仅由本人在卡片中保存或下载，不向外发布。",
].join("\n");

const scriptFields = {
  script: { type: "string", pattern: "\\S" },
  format: { enum: ["landscape", "portrait"] },
  source: { enum: ["text", "library"] },
};
function schema(properties: object) {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}
export const manifest = {
  schemaVersion: "dofwd-service/v1",
  service: { slug: "video-studio", version: "1.0.0", name: "视频制作", summary: "拆分剧本，剪辑素材，制作短片",
    description, category: "创作" },
  skills: [{ name: "video-production", title: "短片制作", description, entry: "video-production/SKILL.md",
    files: [{ path: "video-production/SKILL.md", url: skillPath }] }],
  actions: [
    { name: "plan", summary: "仅预览分镜与片长", method: "POST", path: "/v1/plan", mode: "sync", risk: "read",
      requiresApproval: false, timeoutMs: 15000, inputSchema: schema(scriptFields) },
    { name: "render", summary: "按已确认分镜制作 MP4", method: "POST", path: "/v1/jobs", mode: "async", risk: "write",
      requiresApproval: true, approvalHint: "将本版原稿交给视频制作服务。资料库素材须在卡片中另行选择。无付费模型调用。",
      timeoutMs: 15000, inputSchema: schema({ ...scriptFields, planHash: { type: "string", pattern: "^[a-f0-9]{64}$" } }) },
  ],
  asyncJobs: {
    statusPath: "/v1/jobs/{jobId}/status", resultPath: "/v1/jobs/{jobId}/result", cancelPath: "/v1/jobs/{jobId}/cancel",
    video: { action: "render", mediaPath: "/v1/jobs/{jobId}/video", materialsPath: "/v1/jobs/{jobId}/materials" },
  },
  ui: { cards: [{ kind: "choice-card" }, { kind: "video-job" }] },
  showcase: { examples: ["用两行文字做一部竖屏短片，第一行写清晨出发，第二行写傍晚到家。先给我看分镜。",
    "帮我用资料库里的照片做一段搬家纪念短片，先确认故事。"] },
};

export type Script = { script: string; format: Plan["format"]; source: "text" | "library" };

export async function inspectScript(body: Record<string, unknown>, operation: "plan" | "render") {
  const allowed = Object.keys(scriptFields);
  if (operation === "render") allowed.push("planHash");
  check(Object.keys(body).every(key => allowed.includes(key)), 400, "制片参数含有未知字段。");
  const { script, format, source } = body;
  check(typeof script === "string" && script.trim(), 400, "请提供非空原稿。");
  check(format === "landscape" || format === "portrait", 400, "画幅无效。");
  check(source === "text" || source === "library", 400, "素材来源无效。");
  const input: Script = { script, format, source };
  const plan = await planVideo({ script, format });
  const planHash = digest({ input, plan });
  check(operation === "plan" || body.planHash === planHash, 409, "原稿或分镜有变化，请重新预览后确认。");
  return { input, plan, planHash };
}

export type InspectedScript = Awaited<ReturnType<typeof inspectScript>>;

// A slot belongs to this specific plan. The platform assigns persistent shot IDs.
export function storyboardReceipt({ input, plan, planHash }: InspectedScript) {
  const shots = plan.shots.map(({ id, text, frames }) => ({ slot: id, text, frames }));
  return { planHash, storyboard: { format: plan.format, source: input.source, fps: plan.fps, shots,
    ...(input.source === "library" && { timelineVersion: 1 }) } };
}

// Match the platform service-v1 fetchActionJson response budget. A render must not
// enter the queue if the platform could never receive its acknowledgement.
export function checkedReceipt<T extends object>(value: T): T {
  check(Buffer.byteLength(JSON.stringify(value)) <= 512 * 1024, 413, "分镜回执超出平台响应大小限制，请拆分原稿。");
  return value;
}

export function preview(script: InspectedScript) {
  const { plan, input, planHash } = script;
  const seconds = (frames: number) => Number((frames / plan.fps).toFixed(2));
  const title = [plan.format === "portrait" ? "竖屏" : "横屏", plan.shots.length + " 个镜头", seconds(plan.frames) + " 秒"].join(" · ");
  const lines = plan.shots.map(s => s.id + "　" + seconds(s.frames) + " 秒　" + s.text);
  const source = input.source === "text" ? "静音文字样片" : "可先保存项目并选材，确认制作后才传输素材";
  return checkedReceipt({ ...storyboardReceipt(script), serviceUiCard: { cardKind: "choice-card", title,
    description: [source + " · 分镜预览不调用付费生成模型", ...lines].join("\n"),
    options: [{ id: "start", label: "确认分镜", replyText: "确认分镜 " + planHash.slice(0, 8) + "，请按原稿和画幅提交视频制作审批。" },
      { id: "edit", label: "调整分镜", replyText: "先别制作，我想修改这版分镜。" }] } });
}
