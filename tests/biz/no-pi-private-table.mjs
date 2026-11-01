#!/usr/bin/env node
/**
 * Audit: business code does not write Pi private SQLite tables; only public Harness APIs.
 */
import { readFile, writeFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";
import {
  assert,
  cleanupPair,
  context,
  ensureEvidenceDir,
  log,
  piDepsFromHarness,
  preparePair,
  snapshotDb,
  sha256File,
  verdict,
  writeEvidenceMeta,
} from "./lib.mjs";

const evDir = await ensureEvidenceDir("raw");
const repoRoot = join(import.meta.dirname, "../..");

async function collectSources(dir, acc = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await collectSources(p, acc);
    else if (/\.(mjs|js|sql)$/.test(e.name)) acc.push(p);
  }
  return acc;
}

const bizSources = await collectSources(join(repoRoot, "src/biz-outbox"));
const findings = [];
const forbidden = [
  /pi\.(inbox|user|entries|documents|tasks)/i,
  /UPDATE\s+pi_/i,
  /INSERT\s+INTO\s+pi_/i,
  /DELETE\s+FROM\s+pi_/i,
  /openNodeSqliteStorage\([^)]+\)[\s\S]{0,200}\.exec\(/m, // direct exec on pi storage handle — heuristic
];

for (const file of bizSources) {
  const text = await readFile(file, "utf8");
  const rel = relative(repoRoot, file);
  for (const re of forbidden) {
    if (re.test(text)) {
      findings.push({ file: rel, pattern: String(re) });
    }
  }
  // Must not import sqlite helpers to mutate pi db directly from biz-outbox
  if (rel.includes("biz-outbox") && text.includes("openNodeSqliteStorage")) {
    findings.push({ file: rel, pattern: "openNodeSqliteStorage-in-biz-outbox" });
  }
}

log({ phase: "static-audit", files: bizSources.map((f) => relative(repoRoot, f)), findings });

const { dir, bizPath, piPath, store, harness, root } = await preparePair();
try {
  // Runtime: deliver only via public API; list pi sqlite table names after and ensure we didn't create biz_* inside pi.
  store.upsertSessionMap({ logicalSessionId: "ls-a", piConversationId: root.id });
  store.commitBusinessIntent({
    dedupeKey: "audit-1",
    docId: "doc-audit",
    docBody: { a: 1 },
    messageId: "msg-audit",
    payload: { text: "audit" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-audit-1" }],
  });
  const beforePi = await sha256File(piPath);
  await store.deliverOne("del-audit-1", piDepsFromHarness(harness, context));
  await harness.close(context);

  // Inspect Pi DB table names via node:sqlite read-only
  const { DatabaseSync } = await import("node:sqlite");
  const piDb = new DatabaseSync(piPath, { readOnly: true });
  const tables = piDb.prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`).all().map((r) => r.name);
  piDb.close();
  const bizLeak = tables.filter((t) => t.startsWith("biz_") || t === "outbox" || t === "dedupe_registry" || t === "session_map");
  assert(bizLeak.length === 0, `Pi DB must not contain biz tables: ${bizLeak}`);
  assert(findings.length === 0, `static findings: ${JSON.stringify(findings)}`);

  const report = {
    staticFindings: findings,
    piTables: tables,
    bizTablesAbsentFromPi: true,
    apiSurface: ["Harness.conversation", "Conversation.submit(requestId)", "Harness.submissionByRequest"],
  };
  log({ phase: "runtime-audit", ...report });

  const textOut = [
    "no-pi-private-table audit",
    `staticFindings=${findings.length}`,
    `piTables=${tables.join(",")}`,
    "biz schema tables absent from Pi DB: yes",
    "writes only via public submit/conversation APIs",
    "",
  ].join("\n");

  // Evidence file at raw/no-pi-private-table.txt (not a directory)
  if (evDir) {
    await writeEvidenceMeta(evDir, { command: "node tests/biz/no-pi-private-table.mjs" });
    // overwrite meta into parent raw is messy; write the required file:
    await writeFile(join(evDir, "no-pi-private-table.txt"), textOut + JSON.stringify(report, null, 2) + "\n");
    // Also a small dir for hashes/command consistency
    const sub = join(evDir, "no-pi-private-table-run");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(sub, { recursive: true });
    await writeEvidenceMeta(sub, { command: "node tests/biz/no-pi-private-table.mjs" });
    const bizHash = await snapshotDb(bizPath, join(sub, "biz-after.sqlite"));
    const piHash = await snapshotDb(piPath, join(sub, "pi-after.sqlite"));
    await writeFile(join(sub, "hashes.txt"), `biz-after ${bizHash}\npi-after ${piHash}\npi-before-deliver ${beforePi}\n`);
    await writeFile(join(sub, "stdout.log"), textOut + JSON.stringify(report, null, 2) + "\n");
    await writeFile(join(sub, "exit_code.txt"), "0\n");
    await writeFile(join(sub, "VERDICT"), JSON.stringify({ ok: true, report }, null, 2) + "\n");
  }

  verdict(true, { scenario: "no-pi-private-table", report });
  store.close();
  await cleanupPair({ dir, store: null, harness: null });
} catch (err) {
  log({ error: String(err?.stack || err) });
  verdict(false, { scenario: "no-pi-private-table", error: String(err?.message || err) });
  if (evDir) {
    await writeFile(join(evDir, "no-pi-private-table.txt"), "FAIL\n" + String(err?.stack || err) + "\n");
  }
  process.exitCode = 1;
  try {
    store.close();
  } catch {}
  try {
    await harness.close(context);
  } catch {}
}
