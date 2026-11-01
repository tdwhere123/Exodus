#!/usr/bin/env node
/**
 * Missing target Pi session: outbox becomes blocked; reconcile without silent drop or wrong deliver.
 */
import { writeFile } from "node:fs/promises";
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

const evDir = await ensureEvidenceDir("raw/missing-target-session");
await writeEvidenceMeta(evDir, { command: "node tests/biz/missing-target-session.mjs" });

const { dir, bizPath, store, harness, root } = await preparePair();

try {
  // Map points at a conversation id that does not exist in Pi.
  store.upsertSessionMap({
    logicalSessionId: "ls-missing",
    piConversationId: "conv_does_not_exist_000000000000000000000000",
    status: "active",
  });

  // Negative: a valid mapped session CAN deliver (proves harness wiring works).
  store.upsertSessionMap({ logicalSessionId: "ls-ok", piConversationId: root.id });
  store.commitBusinessIntent({
    dedupeKey: "neg-miss-ok",
    docId: "doc-ok",
    docBody: { ok: true },
    messageId: "msg-ok",
    payload: { text: "ok-path" },
    deliveries: [{ logicalSessionId: "ls-ok", deliveryId: "del-ok" }],
  });
  const ok = await store.deliverOne("del-ok", piDepsFromHarness(harness, context));
  assert(ok.outcome === "delivered", `negative-control deliverable path: ${ok.outcome}`);
  log({ phase: "negative-valid-session-delivers", submissionId: ok.submissionId });

  const before = evDir ? await snapshotDb(bizPath, join(evDir, "biz-before.sqlite")) : await sha256File(bizPath);

  store.commitBusinessIntent({
    dedupeKey: "intent-miss-1",
    docId: "doc-miss",
    docBody: { title: "orphan" },
    messageId: "msg-miss-1",
    payload: { text: "no-target" },
    deliveries: [{ logicalSessionId: "ls-missing", deliveryId: "del-miss-1" }],
  });
  assert(store.getOutbox("del-miss-1").status === "pending");

  const result = await store.deliverOne("del-miss-1", piDepsFromHarness(harness, context));
  assert(result.outcome === "blocked", `expected blocked, got ${result.outcome}`);
  assert(result.reason === "missing-target-session", `reason=${result.reason}`);
  const row = store.getOutbox("del-miss-1");
  assert(row.status === "blocked", "outbox blocked");
  assert(String(row.last_error).includes("missing-target-session"), "error mentions missing session");

  // No silent drop: message still present for reconcile
  assert(store.getMessage("msg-miss-1"), "business message retained");
  assert(store.countMessages() === 2, "ok + miss messages retained");

  // Retry still blocked (no wrong deliver)
  const retry = await store.deliverOne("del-miss-1", piDepsFromHarness(harness, context));
  assert(retry.outcome === "already-blocked" || retry.outcome === "blocked", `retry=${retry.outcome}`);

  const after = evDir ? await snapshotDb(bizPath, join(evDir, "biz-after.sqlite")) : await sha256File(bizPath);
  const v = verdict(true, {
    scenario: "missing-target-session",
    outboxStatus: row.status,
    lastError: row.last_error,
    hashes: { before, after },
  });
  log(v);
  if (evDir) {
    await writeFile(join(evDir, "VERDICT"), JSON.stringify(v, null, 2) + "\n");
    await writeFile(join(evDir, "stdout.log"), JSON.stringify(v, null, 2) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "0\n");
    await writeFile(join(evDir, "hashes.txt"), `biz-before ${before}\nbiz-after ${after}\n`);
  }
} catch (err) {
  log({ error: String(err?.stack || err) });
  verdict(false, { scenario: "missing-target-session", error: String(err?.message || err) });
  if (evDir) {
    await writeFile(join(evDir, "stderr.log"), String(err?.stack || err) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "1\n");
  }
  process.exitCode = 1;
} finally {
  await cleanupPair({ dir, store, harness });
}
