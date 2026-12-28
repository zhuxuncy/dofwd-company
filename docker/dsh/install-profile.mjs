import { readFileSync, symlinkSync, writeFileSync } from "node:fs";

const app = "/opt/dsh/node_modules/@deepseek-ai/dsh-web-app";
const manifest = JSON.parse(readFileSync(app + "/package.json", "utf8"));
const bundle = manifest.dsh.bundle;
const patches = [bundle.patch].flat();
let runtime = readFileSync("runtime.patch.yml", "utf8");
if (patches.includes("./presets/chat.patch.yml")) {
  runtime += "\n- id: preset-chat\n  disabled: true\n";
}
writeFileSync(app + "/dofwd-runtime.patch.yml", runtime);
symlinkSync("/home/dsh/.dsh/dofwd-managed.patch.yml", app + "/dofwd-managed.patch.yml");
bundle.patch = [...patches, "./dofwd-runtime.patch.yml", "./dofwd-managed.patch.yml"];
writeFileSync(app + "/package.json", JSON.stringify(manifest));
