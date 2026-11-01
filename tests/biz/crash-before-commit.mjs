#!/usr/bin/env node
/**
 * Crash before business commit: no document, message, outbox, or dedupe rows.
 * Negative control proves the probe can detect a dirty partial write if one leaked.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  assert,
  cleanupPair,
  ensureEvidenceDir,
  log,
  preparePair,
  sha256File,
  snapshotDb,
  verdict,
  writeEvidenceMeta,
} from "./lib.mjs";

const evDir = await ensureEvidenceDir("raw/crash-before-commit");
await writeEvidenceMeta(evDir, { command: "node tests/biz/crash-before-commit.mjs" });

const { dir, bizPath, store, harness, root } = await preparePair();

try {
  store.upsertSessionMap({ logicalSessionId: "ls-a", piConversationId: root.id });

  // Negative control: manually prove we CAN detect a leaked row if commit were wrong.
  store.db.prepare(
    `INSERT INTO biz_documents(doc_id, kind, body_json, version, updated_at) VALUES('leak','biz.doc','{}',1,?)`,
  ).run(new Date().toISOString());
  assert(store.getDocument("leak") !== undefined, "negative: can observe leaked document");
  store.db.prepare(`DELETE FROM biz_documents WHERE doc_id='leak'`).run();
  assert(store.getDocument("leak") === undefined, "negative cleanup");
  log({ phase: "negative-can-detect-leak", ok: true });

  const before = evDir ? await snapshotDb(bizPath, join(evDir, "biz-before.sqlite")) : await sha256File(bizPath);
  let crashed = false;
  try {
    store.commitBusinessIntent(
      {
        dedupeKey: "crash-bc-1",
        docId: "doc-bc",
        docBody: { v: 1 },
        messageId: "msg-bc-1",
        payload: { text: "nope" },
        deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-bc-1" }],
      },
      { crashBeforeCommit: true },
    );
  } catch (err) {
    crashed = err.code === "INJECTED_CRASH";
  }
  assert(crashed, "must inject crash");
  assert(store.countMessages() === 0, "no messages");
  assert(store.getDocument("doc-bc") === undefined, "no doc");
  assert(store.getOutbox("del-bc-1") === undefined, "no outbox");
  const after = evDir ? await snapshotDb(bizPath, join(evDir, "biz-after.sqlite")) : await sha256File(bizPath);

  // Hashes may match (empty delta) — still record both snapshots as distinct files.
  const v = verdict(true, {
    scenario: "crash-before-commit",
    beforeHash: before,
    afterHash: after,
    messages: 0,
  });
  if (evDir) {
    await writeFile(join(evDir, "VERDICT"), JSON.stringify(v, null, 2) + "\n");
    await writeFile(join(evDir, "stdout.log"), JSON.stringify(v, null, 2) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "0\n");
    await writeFile(join(evDir, "hashes.txt"), `biz-before ${before}\nbiz-after ${after}\n`);
  }
} catch (err) {
  verdict(false, { scenario: "crash-before-commit", error: String(err?.message || err) });
  if (evDir) {
    await writeFile(join(evDir, "stderr.log"), String(err?.stack || err) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "1\n");
  }
  process.exitCode = 1;
} finally {
  await cleanupPair({ dir, store, harness });
}
