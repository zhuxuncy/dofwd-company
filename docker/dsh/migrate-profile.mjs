import { mkdirSync } from "node:fs";
import { join } from "node:path";

const dshHome = process.env.DSH_HOME || "/home/dsh/.dsh";
mkdirSync(join(dshHome, "profiles/web"), { recursive: true, mode: 0o700 });
