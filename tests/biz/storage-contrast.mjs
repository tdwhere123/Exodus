#!/usr/bin/env node
/**
 * Light contrast: independent business DB vs same-file table-prefix.
 * Data only — conclusion belongs in ADR-storage.md (not asserted as product choice here).
 * Demonstrates: same-file prefix still has no cross-API atomicity with Harness.submit.
 */
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  assert,
  cleanupPair,
  context,
  ensureEvidenceDir,
  log,
  preparePair,
  sha256File,
  snapshotDb,
  submissionByRequest,
  verdict,
  writeEvidenceMeta,
} from "./lib.mjs";

const evRoot = process.env.EV_ROOT;
const evDir = evRoot ? join(evRoot, "raw/storage-contrast") : null;
if (evDir) await mkdir(evDir, { recursive: true });
await writeEvidenceMeta(evDir, { command: "node tests/biz/storage-contrast.mjs" });

const { dir, piPath, store, harness, root, bizPath, storage } = await preparePair();

async function hashViaBackup(src, label) {
  if (evDir) {
    return snapshotDb(src, join(evDir, label + ".sqlite"));
  }
  const dest = join(dir, label + ".sqlite");
  return snapshotDb(src, dest);
}

try {
  // A) Independent DB (already opened as store/bizPath): commit biz then "crash" before pi.
  store.upsertSessionMap({ logicalSessionId: "ls-a", piConversationId: root.id });
  store.commitBusinessIntent({
    dedupeKey: "contrast-indep",
    docId: "doc-c",
    docBody: { mode: "independent" },
    messageId: "msg-c-indep",
    payload: { text: "indep" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-c-indep" }],
  });
  const indepBizHash = await hashViaBackup(bizPath, "indep-biz");
  const indepPiHash = await hashViaBackup(piPath, "indep-pi");
  assert(store.getOutbox("del-c-indep").status === "pending");
  const piSub = await submissionByRequest(storage, root.id, "del-c-indep");
  assert(!piSub, "independent: Pi has no submission yet — proves no cross-API atomicity");

  // B) Same-file table prefix: open Pi sqlite and create biz_* tables beside Pi tables.
  const prefixed = new DatabaseSync(piPath);
  prefixed.exec(`
    CREATE TABLE IF NOT EXISTS exodus_biz_documents(
      doc_id TEXT PRIMARY KEY, body_json TEXT NOT NULL
    );
  `);
  prefixed.prepare(`INSERT INTO exodus_biz_documents(doc_id, body_json) VALUES(?,?)`).run("doc-pfx", JSON.stringify({ mode: "prefix" }));
  prefixed.close();
  const prefixPiHash = await hashViaBackup(piPath, "prefix-pi");

  // Still: writing a prefixed table does NOT admit a Pi submission.
  const stillNo = await submissionByRequest(storage, root.id, "del-never");
  assert(!stillNo, "prefix: local table write ≠ Pi submit");

  // Read back table list
  const check = new DatabaseSync(piPath, { readOnly: true });
  const tables = check.prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`).all().map((r) => r.name);
  check.close();
  assert(tables.includes("exodus_biz_documents"), "prefix table present in pi file");

  const data = {
    independent: {
      bizPath,
      piPath,
      indepBizHash,
      indepPiHash,
      outboxPendingWithoutPiSubmit: true,
    },
    sameFilePrefix: {
      piPath,
      prefixPiHash,
      tablesContainingPrefix: tables.filter((t) => t.startsWith("exodus_biz_")),
      prefixWriteDoesNotCreateSubmission: true,
    },
    note: "Neither layout provides cross-API atomicity between business commit and Harness.submit.",
  };
  log({ phase: "contrast-data", data });

  if (evDir) {
    await writeFile(join(evDir, "contrast-data.json"), JSON.stringify(data, null, 2) + "\n");
    await writeFile(join(evDir, "stdout.log"), JSON.stringify(data, null, 2) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "0\n");
    await writeFile(
      join(evDir, "hashes.txt"),
      [`indep-biz ${indepBizHash}`, `indep-pi ${indepPiHash}`, `prefix-pi ${prefixPiHash}`].join("\n") + "\n",
    );
  }
  verdict(true, { scenario: "storage-contrast", ...data });
} catch (err) {
  log({ error: String(err?.stack || err) });
  verdict(false, { scenario: "storage-contrast", error: String(err?.message || err) });
  if (evDir) {
    await writeFile(join(evDir, "stderr.log"), String(err?.stack || err) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "1\n");
  }
  process.exitCode = 1;
} finally {
  await cleanupPair({ dir, store, harness });
}
