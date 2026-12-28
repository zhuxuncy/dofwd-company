import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { readProfilePatches, reconcileProfilePatches } from "@deepseek-ai/dsh-app-boot";

export const inject = [];

function hashFile(filePath) {
  try {
    return createHash("sha256").update(readFileSync(filePath)).digest("hex");
  } catch {
    return null;
  }
}

async function readGatewayToken(ctx) {
  try {
    const creds = ctx.get?.("credentials") ?? ctx.credentials;
    if (typeof creds?.resolve === "function") {
      const resolved = await creds.resolve("DOFWD_GATEWAY_TOKEN");
      if (typeof resolved === "string" && resolved) return resolved;
      if (resolved && typeof resolved.value === "string" && resolved.value) return resolved.value;
    }
    if (typeof creds?.get === "function") {
      const resolved = await creds.get("DOFWD_GATEWAY_TOKEN");
      if (typeof resolved === "string" && resolved) return resolved;
      if (resolved && typeof resolved.value === "string" && resolved.value) return resolved.value;
    }
  } catch {
    // Fall through to env fallback (never holds real vendor keys).
  }
  return process.env.DOFWD_GATEWAY_TOKEN || "";
}

async function callMcpRpc(mcpUrl, token, method, params, extraHeaders = {}, signal) {
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method,
      params: params ?? {},
    }),
    signal: signal ?? AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  const parsed = JSON.parse(text);
  if (parsed.error) {
    throw new Error(parsed.error.message || "MCP tool error");
  }
  return parsed.result;
}

function sanitizeDshItemSchema(schema) {
  if (!schema || typeof schema !== "object") {
    return { type: "string" };
  }
  const t = schema.type;
  const type =
    t === "integer" || t === "number" || t === "boolean" || t === "array" || t === "object"
      ? t
      : "string";
  if (type === "object") {
    const out = {
      type: "object",
      additionalProperties: true,
    };
    if (schema.description) out.description = String(schema.description);
    if (schema.properties && typeof schema.properties === "object") {
      const reqSet = new Set(Array.isArray(schema.required) ? schema.required : []);
      const props = {};
      for (const [k, v] of Object.entries(schema.properties)) {
        const sanitized = sanitizeDshItemSchema(v);
        if (reqSet.has(k)) sanitized.required = true;
        props[k] = sanitized;
      }
      out.properties = props;
    }
    return out;
  }
  if (type === "array") {
    const out = {
      type: "array",
      items: sanitizeDshItemSchema(schema.items),
    };
    if (schema.description) out.description = String(schema.description);
    return out;
  }
  const out = { type };
  if (schema.description) out.description = String(schema.description);
  if (Array.isArray(schema.enum)) out.enum = schema.enum;
  return out;
}

function jsonSchemaToDshParams(inputSchema) {
  const props = inputSchema?.properties ?? {};
  const required = new Set(Array.isArray(inputSchema?.required) ? inputSchema.required : []);
  const out = {};
  for (const [key, def] of Object.entries(props)) {
    const t = def?.type;
    const type =
      t === "integer" || t === "number" || t === "boolean" || t === "array" || t === "object"
        ? t
        : "string";
    const hasEnum = Array.isArray(def?.enum) && def.enum.length > 0;
    let description = def?.description ? String(def.description) : "";
    if (hasEnum) {
      const enumList = def.enum.map((v) => String(v)).join(" | ");
      if (!description.includes("可选值")) {
        description = description ? `${description}（可选值：${enumList}）` : `可选值：${enumList}`;
      }
    }
    const entry = {
      type,
      ...(required.has(key) ? { required: true } : {}),
      ...(description ? { description } : {}),
      ...(hasEnum ? { enum: def.enum } : {}),
      ...(type === "object" ? { additionalProperties: true } : {}),
      ...(type === "array" ? { items: sanitizeDshItemSchema(def?.items) } : {}),
    };
    out[key] = entry;
  }
  return out;
}

async function installCompanyMcpTools(ctx, config) {
  if (!ctx.tools) return;
  const mcpUrl = config.mcpUrl;
  const roleKey = config.roleKey || "";
  if (!mcpUrl) return;

  let disposed = false;
  let registered = false;
  let retryTimer = null;
  let lastErrorMsg = "";

  ctx.on("dispose", () => {
    disposed = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  });

  const tryRegister = async () => {
    if (disposed || registered) return true;
    const token = await readGatewayToken(ctx);
    if (!token) {
      lastErrorMsg = "missing DOFWD_GATEWAY_TOKEN";
      return false;
    }
    let listResult;
    try {
      listResult = await callMcpRpc(mcpUrl, token, "tools/list", {}, {
        ...(roleKey ? { "x-dofwd-role-key": roleKey } : {}),
      });
    } catch (error) {
      lastErrorMsg = error instanceof Error ? error.message : String(error);
      return false;
    }
    if (disposed || registered) return true;

    const tools = Array.isArray(listResult?.tools) ? listResult.tools : [];
    for (const tool of tools) {
      if (!tool?.name) continue;
      ctx.tools.register(
        defineTool({
          name: tool.name,
          description: tool.description || tool.name,
          parameters: jsonSchemaToDshParams(tool.inputSchema),
          output: {
            schema: { type: "json" },
            render: (_args, value) => [
              { type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) },
            ],
          },
          async execute(args, exec) {
            const liveToken = await readGatewayToken(ctx);
            // Session ID is injected strictly from DSH runtime (falling back to parent session for subagents).
            const sessionId =
              exec.agent?.session?.header?.parentSession ||
              exec.agent?.session?.id ||
              "";
            const headers = {
              ...(roleKey ? { "x-dofwd-role-key": roleKey } : {}),
              ...(sessionId ? { "x-dofwd-session-id": sessionId } : {}),
            };
            const result = await callMcpRpc(
              mcpUrl,
              liveToken,
              "tools/call",
              { name: tool.name, arguments: args ?? {} },
              headers,
              exec.signal,
            );
            return result?.content?.[0]?.text ?? result;
          },
        }),
      );
    }
    registered = true;
    console.log(`[dofwd-company-mcp] registered ${tools.length} tools for role=${roleKey || "unknown"}`);
    return true;
  };

  // Fast inline attempts keep normal startup synchronous when API :3200 is already listening.
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (await tryRegister()) return;
    if (disposed) return;
    if (attempt < 2) {
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  console.error(
    `[dofwd-company-mcp] tools/list unavailable for role=${roleKey || "unknown"} (${lastErrorMsg}); retrying in background`,
  );

  // Never permanently abandon registration: retry with capped backoff so late API startups or watch restarts self-heal.
  const backoffsMs = [2000, 4000, 8000, 15000];
  let retryIdx = 0;
  const scheduleRetry = () => {
    if (disposed || registered) return;
    const delayMs = backoffsMs[Math.min(retryIdx, backoffsMs.length - 1)];
    retryIdx += 1;
    retryTimer = setTimeout(async () => {
      retryTimer = null;
      if (await tryRegister()) return;
      scheduleRetry();
    }, delayMs);
    retryTimer.unref?.();
  };
  scheduleRetry();
}

function writeAppliedMarker(hash) {
  if (!hash) return;
  const markerPath = "/tmp/dofwd-patch-applied";
  const tmpPath = `/tmp/.dofwd-patch-applied-${randomUUID()}`;
  try {
    writeFileSync(tmpPath, `${hash}\n`, { mode: 0o644 });
    renameSync(tmpPath, markerPath);
  } catch {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort marker write inside restricted mounts.
    }
  }
}

function installManagedPatchWatcher(ctx) {
  const profile = ctx.profileContext;
  if (!profile?.home || !profile?.dir) return;
  const patchPath = join(profile.home, "dofwd-managed.patch.yml");
  let lastHash = hashFile(patchPath);
  if (lastHash) {
    writeAppliedMarker(lastHash);
    console.log(`[dofwd-company-watcher] watching ${patchPath} (hash=${lastHash.slice(0, 12)})`);
  } else {
    console.log(`[dofwd-company-watcher] watching ${patchPath} (hash=none)`);
  }
  let timer = null;
  let reloading = false;
  let pending = false;

  const reload = async () => {
    if (reloading) {
      pending = true;
      return;
    }
    const nextHash = hashFile(patchPath);
    if (!nextHash || nextHash === lastHash) {
      writeAppliedMarker(lastHash);
      return;
    }
    reloading = true;
    try {
      const patches = readProfilePatches("dsh", profile);
      await reconcileProfilePatches(ctx.root, patches, "dsh");
      lastHash = nextHash;
      writeAppliedMarker(nextHash);
      console.log(`[dofwd-company-watcher] reloaded profile patches (hash=${nextHash.slice(0, 12)})`);
    } catch (err) {
      console.error(
        "[dofwd-company-watcher] reload failed:",
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      reloading = false;
      if (pending) {
        pending = false;
        void reload();
      }
    }
  };

  try {
    const watcher = watch(profile.home, (_event, filename) => {
      if (filename && filename !== "dofwd-managed.patch.yml") return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void reload();
      }, 50);
    });
    ctx.on("dispose", () => {
      if (timer) clearTimeout(timer);
      watcher.close();
    });
  } catch (err) {
    console.error(
      "[dofwd-company-watcher] watch failed:",
      err instanceof Error ? err.message : String(err),
    );
  }
}

export async function apply(ctx, config = {}) {
  if (config.mode === "company-mcp") {
    await installCompanyMcpTools(ctx, config);
    return;
  }
  installManagedPatchWatcher(ctx);
}
