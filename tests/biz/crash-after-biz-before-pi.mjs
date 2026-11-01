#!/usr/bin/env node
/**
 * Crash after business commit, before Pi ack:
 * - business rows durable
 * - Pi has no submission yet
 * - retry with same deliveryId/requestId is safe; no duplicate business message
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry } from "@earendil-works/pi-durable";
import {
  assert,
  cleanupPair,
  context,
  ensureEvidenceDir,
  log,
  openBizStore,
  piDepsFromHarness,
  preparePair,
  sha256File,
  snapshotDb,
  submissionByRequest,
  verdict,
  writeEvidenceMeta,
} from "./lib.mjs";

const evDir = await ensureEvidenceDir("raw/crash-after-biz-before-pi");
await writeEvidenceMeta(evDir, { command: "node tests/biz/crash-after-biz-before-pi.mjs" });

const { dir, bizPath, piPath, store, harness, root, storage } = await preparePair();

try {
  store.upsertSessionMap({ logicalSessionId: "ls-a", piConversationId: root.id });

  // Negative: if someone marked delivered without Pi, probe must catch mismatch.
  store.commitBusinessIntent({
    dedupeKey: "neg-cabp",
    docId: "doc-neg",
    docBody: { n: 1 },
    messageId: "msg-neg",
    payload: { text: "neg" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-neg-cabp" }],
  });
  store.markOutbox("del-neg-cabp", { status: "delivered", piSubmissionId: "fake-sub" });
  const fake = store.getOutbox("del-neg-cabp");
  const negSub = await submissionByRequest(storage, root.id, "del-neg-cabp");
  assert(fake.status === "delivered" && !negSub, "negative: can detect delivered-without-pi mismatch");
  log({ phase: "negative-detect-false-delivered", outboxStatus: fake.status, piSubmission: negSub ?? null });
  // Clean negative fixture rows for the positive path (new intent keys below).
  store.db.exec("DELETE FROM outbox; DELETE FROM dedupe_registry; DELETE FROM biz_messages; DELETE FROM biz_documents;");

  const beforeBiz = evDir ? await snapshotDb(bizPath, join(evDir, "biz-before.sqlite")) : await sha256File(bizPath);
  const beforePi = evDir ? await snapshotDb(piPath, join(evDir, "pi-before.sqlite")) : await sha256File(piPath);

  const committed = store.commitBusinessIntent({
    dedupeKey: "intent-cabp-1",
    docId: "doc-cabp",
    docBody: { title: "after-biz" },
    messageId: "msg-cabp-1",
    payload: { text: "deliver-me" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-cabp-1" }],
  });
  assert(committed.outcome === "committed", "biz committed");
  assert(store.countMessages() === 1, "one biz message");

  // Simulate crash before Pi: skip Pi call, leave pending, close without deliver.
  const skipped = await store.deliverOne("del-cabp-1", piDepsFromHarness(harness, context), { skipPi: true });
  assert(skipped.outcome === "skipped-pi", "skipped pi");
  assert(store.getOutbox("del-cabp-1").status === "pending", "still pending");

  const midBiz = evDir ? await snapshotDb(bizPath, join(evDir, "biz-after-commit-before-pi.sqlite")) : await sha256File(bizPath);
  const midPi = evDir ? await snapshotDb(piPath, join(evDir, "pi-after-commit-before-pi.sqlite")) : await sha256File(piPath);

  const subBeforeRetry = await submissionByRequest(storage, root.id, "del-cabp-1");
  assert(!subBeforeRetry, "Pi must not have submission before retry");

  // "Restart": reopen stores from same files (harness still open; also prove reopen path).
  store.close();
  await harness.close(context);

  const store2 = openBizStore(bizPath);
  const faux = fauxProvider();
  faux.setResponses([
    fauxAssistantMessage([fauxText("retry-ack")]),
    fauxAssistantMessage([fauxText("extra")]),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const storage2 = await openNodeSqliteStorage(piPath);
  const harness2 = await Harness.open(storage2, { models, registry: createRegistry() }, context);
  const root2 = await harness2.conversation(root.id, context);
  assert(root2, "reopened conversation");

  assert(store2.countMessages() === 1, "reopen: still one biz message");
  assert(store2.getOutbox("del-cabp-1").status === "pending", "reopen: still pending");

  const delivered = await store2.deliverOne("del-cabp-1", piDepsFromHarness(harness2, context));
  assert(delivered.outcome === "delivered", `retry deliver: ${delivered.outcome}`);

  // Idempotent redelivery attempt (same deliveryId / requestId)
  const again = await store2.deliverOne("del-cabp-1", piDepsFromHarness(harness2, context));
  assert(again.outcome === "already-delivered", "second deliver is already-delivered");
  assert(store2.countMessages() === 1, "still exactly one biz message");

  const sub = await submissionByRequest(storage2, root.id, "del-cabp-1");
  assert(sub && sub.id === delivered.submissionId, "requestId maps to same submission");

  // Same requestId submit again via Pi API directly
  const resub = await root2.submit({ type: "input", content: "deliver-me", requestId: "del-cabp-1" }, context);
  assert(resub.id === delivered.submissionId, "Pi requestId dedupe holds");

  const afterBiz = evDir ? await snapshotDb(bizPath, join(evDir, "biz-after-retry.sqlite")) : await sha256File(bizPath);
  const afterPi = evDir ? await snapshotDb(piPath, join(evDir, "pi-after-retry.sqlite")) : await sha256File(piPath);

  const v = verdict(true, {
    scenario: "crash-after-biz-before-pi",
    bizMessages: 1,
    deliveryStatus: store2.getOutbox("del-cabp-1").status,
    submissionId: delivered.submissionId,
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
        `biz-after-commit-before-pi ${midBiz}`,
        `biz-after-retry ${afterBiz}`,
        `pi-before ${beforePi}`,
        `pi-after-commit-before-pi ${midPi}`,
        `pi-after-retry ${afterPi}`,
      ].join("\n") + "\n",
    );
  }
  store2.close();
  await harness2.close(context);
  await cleanupPair({ dir, store: null, harness: null });
} catch (err) {
  log({ error: String(err?.stack || err) });
  verdict(false, { scenario: "crash-after-biz-before-pi", error: String(err?.message || err) });
  if (evDir) {
    await writeFile(join(evDir, "stderr.log"), String(err?.stack || err) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "1\n");
  }
  process.exitCode = 1;
  try {
    store.close();
  } catch {}
  try {
    await harness.close(context);
  } catch {}
}
