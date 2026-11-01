import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { backup, DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { openBizStore, piDepsFromHarness } from "../../src/biz-outbox/index.mjs";
import {
  assert,
  context,
  log,
  openStack,
  shortWorkDir,
  verdict,
} from "../upstream/lib.mjs";

export { assert, context, log, openStack, shortWorkDir, verdict, fauxAssistantMessage, fauxText };

export async function sha256File(path) {
  const buf = await readFile(path);
  return createHash("sha256").update(buf).digest("hex");
}

export async function snapshotDb(srcPath, destPath) {
  // Use SQLite backup so WAL-backed Pi DBs are captured consistently while still open.
  const src = new DatabaseSync(srcPath);
  try {
    await backup(src, destPath);
  } finally {
    src.close();
  }
  return sha256File(destPath);
}

export async function ensureEvidenceDir(rel) {
  const root = process.env.EV_ROOT;
  if (!root) return null;
  const dir = join(root, rel);
  await mkdir(dir, { recursive: true });
  return dir;
}

export async function writeEvidenceMeta(evDir, { command, extra = {} }) {
  if (!evDir) return;
  const { execSync } = await import("node:child_process");
  const ts = execSync("date", { encoding: "utf8" }).trim();
  await writeFile(join(evDir, "timestamp.txt"), ts + "\n");
  await writeFile(join(evDir, "command.txt"), command + "\n");
  const head = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
  const cwd = process.cwd();
  await writeFile(
    join(evDir, "binary-or-cwd.txt"),
    [`node=${process.execPath}`, `nodeVersion=${process.version}`, `cwd=${cwd}`, `gitHEAD=${head}`, ...Object.entries(extra).map(([k, v]) => `${k}=${v}`)].join("\n") + "\n",
  );
}

export async function preparePair() {
  const dir = await shortWorkDir("biz-");
  const bizPath = join(dir, "biz.sqlite");
  const piPath = join(dir, "pi.sqlite");
  const store = openBizStore(bizPath);
  const { createModels } = await import("@earendil-works/pi-ai/models");
  const { fauxProvider } = await import("@earendil-works/pi-ai/providers/faux");
  const { createRegistry, Harness } = await import("@earendil-works/pi-durable");
  const { openNodeSqliteStorage } = await import("@earendil-works/pi-durable/storage/sqlite/node");
  const faux = fauxProvider();
  faux.setResponses([
    fauxAssistantMessage([fauxText("ack-1")]),
    fauxAssistantMessage([fauxText("ack-2")]),
    fauxAssistantMessage([fauxText("ack-3")]),
    fauxAssistantMessage([fauxText("ack-4")]),
    fauxAssistantMessage([fauxText("ack-5")]),
    fauxAssistantMessage([fauxText("ack-6")]),
    fauxAssistantMessage([fauxText("ack-7")]),
    fauxAssistantMessage([fauxText("ack-8")]),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const storage = await openNodeSqliteStorage(piPath);
  const registry = createRegistry();
  const harness = await Harness.open(storage, { models, registry }, context);
  const root = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
  });
  return { dir, bizPath, piPath, store, harness, root, faux, models, registry, storage };
}

/** Public Storage API lookup (read); not a private-table write. */
export async function submissionByRequest(storage, conversationId, requestId) {
  return storage.submissionByRequest(conversationId, requestId, context);
}


export async function cleanupPair({ dir, store, harness }) {
  try {
    store?.close();
  } catch {}
  try {
    await harness?.close(context);
  } catch {}
  try {
    await rm(dir, { recursive: true, force: true });
  } catch {}
}

export { openBizStore, piDepsFromHarness };
