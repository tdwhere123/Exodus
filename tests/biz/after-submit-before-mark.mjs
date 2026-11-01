#!/usr/bin/env node
/**
 * Crash window: Conversation.submit succeeded, outbox not yet marked delivered.
 * Leave pending; Pi has submission; retry with same deliveryId/requestId reconciles.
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
  submissionByRequest,
  verdict,
  writeEvidenceMeta,
} from "./lib.mjs";

const evDir = await ensureEvidenceDir("raw/after-submit-before-mark");
await writeEvidenceMeta(evDir, { command: "node tests/biz/after-submit-before-mark.mjs" });

const { dir, bizPath, piPath, store, harness, root, storage } = await preparePair();

try {
  store.upsertSessionMap({ logicalSessionId: "ls-a", piConversationId: root.id });
  const deps = piDepsFromHarness(harness, context);

  // Negative: if outbox marked delivered while Pi has no submission, mismatch is detectable.
  store.commitBusinessIntent({
    dedupeKey: "neg-asbm",
    docId: "doc-neg-asbm",
    docBody: { n: 0 },
    messageId: "msg-neg-asbm",
    payload: { text: "neg" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-neg-asbm" }],
  });
  store.markOutbox("del-neg-asbm", { status: "delivered", piSubmissionId: "fake-only" });
  const negPi = await submissionByRequest(storage, root.id, "del-neg-asbm");
  assert(store.getOutbox("del-neg-asbm").status === "delivered" && !negPi, "negative: delivered-without-pi detectable");
  log({ phase: "negative-delivered-without-pi", piSubmission: negPi ?? null });
  store.db.exec("DELETE FROM outbox; DELETE FROM dedupe_registry; DELETE FROM biz_messages; DELETE FROM biz_documents;");

  const beforeBiz = evDir ? await snapshotDb(bizPath, join(evDir, "biz-before.sqlite")) : await sha256File(bizPath);
  const beforePi = evDir ? await snapshotDb(piPath, join(evDir, "pi-before.sqlite")) : await sha256File(piPath);

  store.commitBusinessIntent({
    dedupeKey: "intent-asbm-1",
    docId: "doc-asbm",
    docBody: { title: "window" },
    messageId: "msg-asbm-1",
    payload: { text: "after-submit-crash" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-asbm-1" }],
  });

  const crashed = await store.deliverOne("del-asbm-1", deps, { crashAfterSubmitBeforeMark: true });
  assert(crashed.outcome === "crashed-after-submit-before-mark", `outcome=${crashed.outcome}`);
  assert(store.getOutbox("del-asbm-1").status === "pending", "outbox still pending after crash window");
  assert(crashed.submissionId, "Pi submission id returned from successful submit");

  const midBiz = evDir
    ? await snapshotDb(bizPath, join(evDir, "biz-after-submit-before-mark.sqlite"))
    : await sha256File(bizPath);
  const midPi = evDir
    ? await snapshotDb(piPath, join(evDir, "pi-after-submit-before-mark.sqlite"))
    : await sha256File(piPath);

  const subAtWindow = await submissionByRequest(storage, root.id, "del-asbm-1");
  assert(subAtWindow && subAtWindow.id === crashed.submissionId, "Pi has submission while outbox pending");

  // Retry: same requestId should reacquire and mark delivered (no second business message).
  const delivered = await store.deliverOne("del-asbm-1", deps);
  assert(delivered.outcome === "delivered", `retry=${delivered.outcome}`);
  assert(delivered.submissionId === crashed.submissionId, "same submission id on retry");
  assert(store.getOutbox("del-asbm-1").status === "delivered", "outbox delivered after reconcile");
  assert(store.countMessages() === 1, "still one biz message");

  const again = await store.deliverOne("del-asbm-1", deps);
  assert(again.outcome === "already-delivered", "third call already-delivered");

  const afterBiz = evDir ? await snapshotDb(bizPath, join(evDir, "biz-after-retry.sqlite")) : await sha256File(bizPath);
  const afterPi = evDir ? await snapshotDb(piPath, join(evDir, "pi-after-retry.sqlite")) : await sha256File(piPath);

  const v = verdict(true, {
    scenario: "after-submit-before-mark",
    submissionId: crashed.submissionId,
    windowOutboxStatus: "pending",
    afterRetryStatus: store.getOutbox("del-asbm-1").status,
    hashes: { beforeBiz, midBiz, afterBiz, beforePi, midPi, afterPi },
  });
  log(v);
  if (evDir) {
    await writeFile(join(evDir, "VERDICT"), JSON.stringify(v, null, 2) + "\n");
    await writeFile(join(evDir, "stdout.log"), JSON.stringify(v, null, 2) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "0\n");
    await writeFile(
      join(evDir, "hashes.txt"),
      [
        `biz-before ${beforeBiz}`,
        `biz-after-submit-before-mark ${midBiz}`,
        `biz-after-retry ${afterBiz}`,
        `pi-before ${beforePi}`,
        `pi-after-submit-before-mark ${midPi}`,
        `pi-after-retry ${afterPi}`,
      ].join("\n") + "\n",
    );
  }
} catch (err) {
  log({ error: String(err?.stack || err) });
  verdict(false, { scenario: "after-submit-before-mark", error: String(err?.message || err) });
  if (evDir) {
    await writeFile(join(evDir, "stderr.log"), String(err?.stack || err) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "1\n");
  }
  process.exitCode = 1;
} finally {
  await cleanupPair({ dir, store, harness });
}
