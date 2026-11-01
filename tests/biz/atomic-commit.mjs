#!/usr/bin/env node
/**
 * Atomic business commit: document + outbox + dedupe same success / same failure.
 * Negative first: mid-tx failure rolls everything back.
 */
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  assert,
  cleanupPair,
  context,
  ensureEvidenceDir,
  log,
  piDepsFromHarness,
  preparePair,
  sha256File,
  snapshotDb,
  verdict,
  writeEvidenceMeta,
} from "./lib.mjs";

const evDir = await ensureEvidenceDir("raw/atomic-commit");
await writeEvidenceMeta(evDir, {
  command: "node tests/biz/atomic-commit.mjs",
});

const { dir, bizPath, store, harness, root } = await preparePair();
const results = { negative: null, positive: null };

try {
  store.upsertSessionMap({
    logicalSessionId: "ls-a",
    piConversationId: root.id,
    status: "active",
  });

  // --- negative: crash before commit → nothing persisted ---
  const beforeNeg = evDir ? await snapshotDb(bizPath, join(evDir, "biz-before-negative.sqlite")) : await sha256File(bizPath);
  let threw = false;
  try {
    store.commitBusinessIntent(
      {
        dedupeKey: "intent-neg-1",
        docId: "doc-1",
        docBody: { title: "should-not-exist" },
        messageId: "msg-neg-1",
        payload: { text: "neg" },
        deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-neg-1" }],
      },
      { crashBeforeCommit: true },
    );
  } catch (err) {
    threw = err.code === "INJECTED_CRASH";
    log({ phase: "negative-rollback", error: err.message, code: err.code });
  }
  assert(threw, "negative must throw injected crash");
  assert(store.countMessages() === 0, "negative: no business messages after rollback");
  assert(store.getDocument("doc-1") === undefined, "negative: document absent");
  assert(store.getOutbox("del-neg-1") === undefined, "negative: outbox absent");
  assert(store.db.prepare("SELECT COUNT(*) AS n FROM dedupe_registry").get().n === 0, "negative: dedupe absent");
  const afterNeg = evDir ? await snapshotDb(bizPath, join(evDir, "biz-after-negative.sqlite")) : await sha256File(bizPath);
  results.negative = { ok: true, beforeHash: beforeNeg, afterHash: afterNeg, messages: 0 };

  // --- positive: all three succeed together ---
  const beforePos = evDir ? await snapshotDb(bizPath, join(evDir, "biz-before-positive.sqlite")) : await sha256File(bizPath);
  const committed = store.commitBusinessIntent({
    dedupeKey: "intent-pos-1",
    docId: "doc-1",
    docBody: { title: "atomic-ok" },
    messageId: "msg-pos-1",
    payload: { text: "hello-atomic" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-pos-1" }],
  });
  assert(committed.outcome === "committed", "positive commit");
  assert(store.countMessages() === 1, "positive: one message");
  assert(store.getDocument("doc-1").body.title === "atomic-ok", "positive: doc body");
  assert(store.getOutbox("del-pos-1").status === "pending", "positive: outbox pending");
  assert(store.db.prepare("SELECT message_id FROM dedupe_registry WHERE dedupe_key=?").get("intent-pos-1").message_id === "msg-pos-1", "positive: dedupe");

  // Deliver outside TX
  const deps = piDepsFromHarness(harness, context);
  const delivered = await store.deliverOne("del-pos-1", deps);
  assert(delivered.outcome === "delivered", `deliver: ${delivered.outcome}`);
  assert(store.getOutbox("del-pos-1").status === "delivered", "outbox delivered");

  // Dedupe same intent key → no second message
  const again = store.commitBusinessIntent({
    dedupeKey: "intent-pos-1",
    docId: "doc-1",
    docBody: { title: "should-not-overwrite-via-dedupe-path" },
    messageId: "msg-pos-2-should-not",
    payload: { text: "dup" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-pos-2-should-not" }],
  });
  assert(again.outcome === "deduped", "same dedupe key returns deduped");
  assert(store.countMessages() === 1, "dedupe: still one message");

  const afterPos = evDir ? await snapshotDb(bizPath, join(evDir, "biz-after-positive.sqlite")) : await sha256File(bizPath);
  results.positive = {
    ok: true,
    beforeHash: beforePos,
    afterHash: afterPos,
    deliveryId: "del-pos-1",
    submissionId: delivered.submissionId,
    messages: 1,
  };

  log({ phase: "summary", results });
  const v = verdict(true, { scenario: "atomic-commit", results });
  if (evDir) {
    await writeFile(join(evDir, "VERDICT"), JSON.stringify(v, null, 2) + "\n");
    await writeFile(join(evDir, "stdout.log"), JSON.stringify({ results }, null, 2) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "0\n");
    await writeFile(
      join(evDir, "hashes.txt"),
      [
        `biz-before-negative ${beforeNeg}`,
        `biz-after-negative ${afterNeg}`,
        `biz-before-positive ${beforePos}`,
        `biz-after-positive ${afterPos}`,
      ].join("\n") + "\n",
    );
  }
} catch (err) {
  log({ error: String(err?.stack || err) });
  verdict(false, { scenario: "atomic-commit", error: String(err?.message || err) });
  if (evDir) {
    await writeFile(join(evDir, "stderr.log"), String(err?.stack || err) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "1\n");
  }
  process.exitCode = 1;
} finally {
  await cleanupPair({ dir, store, harness });
}
