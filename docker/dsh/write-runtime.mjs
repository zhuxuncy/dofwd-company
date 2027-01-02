// Writes managed DSH runtime config and role skill text assets atomically as the container uid.
// Strictly blocks path traversal and non-text/script files (.sh/.js/.ts/.py etc.).
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

const SAFE_ROLE_KEY = /^[a-z0-9_-]{1,64}$/;
const SAFE_SKILL_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SKILL_KEY_LENGTH = 80;
const ALLOWED_EXT = /\.(md|txt|json)$/i;

const stat = (path) => lstatSync(path, { throwIfNoEntry: false });

function ensureDir(path) {
  if (!stat(path)) mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!stat(path)?.isDirectory()) {
    throw new Error(`Expected directory at ${path}`);
  }
}

function writeAtomic(filePath, content, mode = 0o600) {
  ensureDir(dirname(filePath));
  const tmp = join(dirname(filePath), `.dofwd-tmp-${randomUUID()}`);
  writeFileSync(tmp, content, { flag: "wx", mode });
  try {
    renameSync(tmp, filePath);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function validateRelativeSkillPath(relPath) {
  if (typeof relPath !== "string" || !relPath.trim()) {
    throw new Error("Invalid skill file path: empty");
  }
  if (relPath.startsWith("/") || /[\\\x00-\x1f]/.test(relPath)) {
    throw new Error(`Invalid skill file path: ${relPath}`);
  }
  const parts = relPath.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    throw new Error(`Invalid skill file path segment: ${relPath}`);
  }
  if (parts[0] === "scripts") {
    throw new Error(`Untrusted scripts directory is blocked: ${relPath}`);
  }
  if (!ALLOWED_EXT.test(relPath)) {
    throw new Error(`Unsupported skill file extension (only .md/.txt/.json allowed): ${relPath}`);
  }
}

function syncRoleSkills(dshHome, roleSkills) {
  const root = join(dshHome, "dofwd-role-skills");
  ensureDir(root);

  const grouped = new Map();
  for (const bundle of roleSkills ?? []) {
    if (!bundle || !SAFE_ROLE_KEY.test(bundle.roleKey)) {
      throw new Error(`Invalid roleKey: ${String(bundle?.roleKey)}`);
    }
    if (!SAFE_SKILL_KEY.test(bundle.skillKey) || bundle.skillKey.length > MAX_SKILL_KEY_LENGTH) {
      throw new Error(`Invalid skillKey: ${String(bundle?.skillKey)}`);
    }
    const list = grouped.get(bundle.roleKey) ?? [];
    list.push(bundle);
    grouped.set(bundle.roleKey, list);
  }

  // Also sweep existing role directories so disabling a role's last skill leaves no stale SKILL.md behind.
  const roleKeysToSync = new Set(grouped.keys());
  for (const existingRole of readdirSync(root)) {
    if (SAFE_ROLE_KEY.test(existingRole)) {
      roleKeysToSync.add(existingRole);
    }
  }

  for (const roleKey of roleKeysToSync) {
    const bundles = grouped.get(roleKey) ?? [];
    const skillsDir = join(root, roleKey, "skills");
    ensureDir(skillsDir);
    const keep = new Set();

    for (const bundle of bundles) {
      keep.add(bundle.skillKey);
      const targetDir = join(skillsDir, bundle.skillKey);
      const stagingDir = join(skillsDir, `.stage-${randomUUID()}`);
      ensureDir(stagingDir);
      try {
        for (const file of bundle.files ?? []) {
          validateRelativeSkillPath(file.path);
          const outFile = join(stagingDir, file.path);
          ensureDir(dirname(outFile));
          writeFileSync(outFile, String(file.content ?? ""), { flag: "wx", mode: 0o600 });
        }
        rmSync(targetDir, { recursive: true, force: true });
        renameSync(stagingDir, targetDir);
      } finally {
        rmSync(stagingDir, { recursive: true, force: true });
      }
    }

    for (const existing of readdirSync(skillsDir)) {
      if (!existing.startsWith(".stage-") && !keep.has(existing)) {
        rmSync(join(skillsDir, existing), { recursive: true, force: true });
      }
    }
  }
}

async function readStdinJson() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const payload = await readStdinJson();
const accountHome = payload.accountHome;
if (typeof accountHome !== "string" || !accountHome.trim()) {
  throw new Error("Missing accountHome");
}
const dshHome = join(accountHome, ".dsh");
ensureDir(dshHome);
ensureDir(join(dshHome, "profiles/web"));
ensureDir(join(accountHome, "workspace"));

if (typeof payload.credentialsYaml === "string") {
  writeAtomic(join(dshHome, ".credentials.yaml"), payload.credentialsYaml, 0o600);
}
if (typeof payload.patchYaml === "string") {
  writeAtomic(join(dshHome, "dofwd-managed.patch.yml"), payload.patchYaml, 0o600);
}
if (Array.isArray(payload.roleSkills)) {
  syncRoleSkills(dshHome, payload.roleSkills);
}
if (payload.docker === true) {
  writeAtomic("/tmp/dofwd-config-ready", new Date().toISOString(), 0o644);
}
process.stdout.write("ok\n");
