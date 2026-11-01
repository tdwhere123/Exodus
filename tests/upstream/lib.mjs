import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

export const context = BACKGROUND_CONTEXT;

export function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT: ${msg}`);
}

export function log(obj) {
  console.log(typeof obj === "string" ? obj : JSON.stringify(obj));
}

export async function shortWorkDir(prefix) {
  // Keep paths short (checklist pitfall).
  return mkdtemp(join(tmpdir(), prefix.slice(0, 12)));
}

export async function openStack(dbPath, { registry, faux, responses, model } = {}) {
  const f = faux ?? fauxProvider();
  if (responses) f.setResponses(responses);
  const models = createModels();
  models.setProvider(f.provider);
  const reg = registry ?? createRegistry();
  const harness = await Harness.open(await openNodeSqliteStorage(dbPath), { models, registry: reg }, context);
  const root = await harness.root(context, {
    agent: { model: model ?? { provider: "faux", modelId: "faux-1" } },
  });
  return { harness, root, faux: f, models, registry: reg };
}

export function runChild(scriptPath, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: cwd ?? process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    const chunks = [];
    child.stdout.on("data", (d) => chunks.push(d));
    child.stderr.on("data", (d) => chunks.push(d));
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      const output = Buffer.concat(chunks).toString();
      if (code === 0) resolve({ code, signal, output });
      else reject(new Error(`child exit code=${code} signal=${signal}\n${output}`));
    });
  });
}

export async function waitForFile(path, { tries = 400, ms = 25 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      await readFile(path);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, ms));
    }
  }
  throw new Error(`timeout waiting for ${path}`);
}

export async function bumpCounter(path) {
  let n = 0;
  try {
    n = Number(await readFile(path, "utf8")) || 0;
  } catch {}
  n += 1;
  await writeFile(path, String(n));
  return n;
}

export async function readCounter(path) {
  try {
    return Number(await readFile(path, "utf8")) || 0;
  } catch {
    return 0;
  }
}

export function verdict(ok, details) {
  const payload = { ok: !!ok, ...details, ts: new Date().toISOString() };
  console.log("VERDICT " + JSON.stringify(payload));
  if (!ok) process.exitCode = 1;
  return payload;
}

/** Wait until context.abortSignal fires (for cancel probes). Never resolves otherwise. */
export function waitUntilAborted(toolContext) {
  return new Promise((_, reject) => {
    const signal = toolContext?.abortSignal;
    const err = () => reject(Object.assign(new Error("tool aborted"), { name: "AbortError" }));
    if (!signal) {
      // No signal: hang forever (crash probes). Prefer abortable tools for cancel probes.
      return;
    }
    if (signal.aborted) return err();
    signal.addEventListener("abort", err, { once: true });
  });
}
