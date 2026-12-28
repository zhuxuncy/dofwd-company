import { readFile, realpath } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { digest } from "./artifacts.ts";
import { macSpeech, planVideo, produceVideo, ProductionError, type Progress } from "./service.ts";

const help = "用法  pnpm video <剧本.txt 或 项目.json> [--plan] [--voice Tingting]\n示例  pnpm video:demo";
const controller = new AbortController();
process.once("SIGINT", () => controller.abort());

async function load(file: string) {
  try {
    const content = await readFile(file, "utf8");
    return extname(file).toLowerCase() === ".json" ? JSON.parse(content) : { script: content };
  } catch {
    throw new ProductionError("请检查剧本文件是否可读，JSON 项目需符合格式。");
  }
}

function showProgress({ step, reused }: Progress) {
  console.log(step, reused ? "复用" : "已制作");
}

function parse(args: string[]) {
  try {
    return parseArgs({ args, allowPositionals: true, options: {
      plan: { type: "boolean" }, voice: { type: "string" }, help: { type: "boolean" },
    }});
  } catch { throw new ProductionError(help); }
}

async function main(args: string[]) {
  const { positionals, values } = parse(args);
  if (values.help) return console.log(help);
  if (positionals.length !== 1) throw new ProductionError(help);
  const input = await load(positionals[0]);
  const speech = values.voice === undefined ? undefined : macSpeech(values.voice);
  if (values.plan) {
    console.log(JSON.stringify(await planVideo(input, { speech }), null, 2));
    return;
  }
  const path = await realpath(positionals[0]);
  const workDir = resolve(import.meta.dirname, "../../../.local/video-studio", digest(path));
  const result = await produceVideo(input, {
    projectDir: dirname(path), workDir, speech, signal: controller.signal, onProgress: showProgress,
  });
  console.log("成片", result.output);
  if (result.captions) console.log("配音字幕", result.captions);
  console.log("分镜与用量", result.receipt);
}

main(process.argv.slice(2)).catch(error => {
  const message = error instanceof ProductionError ? error.message : "制作失败，请检查本地工作目录。";
  console.error(controller.signal.aborted ? "制作已停止，重跑可复用完成的镜头。" : message);
  process.exitCode = 1;
});
