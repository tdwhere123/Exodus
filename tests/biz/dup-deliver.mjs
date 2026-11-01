#!/usr/bin/env node
/**
 * Duplicate delivery by same requestId (deliveryId): no duplicate business message;
 * Pi returns the same submission.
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

const evDir = await ensureEvidenceDir("raw/dup-deliver");
await writeEvidenceMeta(evDir, { command: "node tests/biz/dup-deliver.mjs" });

const { dir, bizPath, piPath, store, harness, root } = await preparePair();

try {
  store.upsertSessionMap({ logicalSessionId: "ls-a", piConversationId: root.id });

  // Negative: two different deliveryIds DO create two outbox rows / would be two submits.
  store.commitBusinessIntent({
    dedupeKey: "neg-dup-a",
    docId: "doc-dup",
    docBody: { n: 1 },
    messageId: "msg-neg-a",
    payload: { text: "a" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-neg-a" }],
  });
  store.commitBusinessIntent({
    dedupeKey: "neg-dup-b",
    docId: "doc-dup",
    docBody: { n: 2 },
    messageId: "msg-neg-b",
    payload: { text: "b" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-neg-b" }],
  });
  assert(store.countMessages() === 2, "negative: distinct intents create two messages");
  const deps = piDepsFromHarness(harness, context);
  const d1 = await store.deliverOne("del-neg-a", deps);
  const d2 = await store.deliverOne("del-neg-b", deps);
  assert(d1.submissionId !== d2.submissionId, "negative: different requestIds => different submissions");
  log({ phase: "negative-distinct-requestIds", subA: d1.submissionId, subB: d2.submissionId });

  const beforeBiz = evDir ? await snapshotDb(bizPath, join(evDir, "biz-before.sqlite")) : await sha256File(bizPath);
  const beforePi = evDir ? await snapshotDb(piPath, join(evDir, "pi-before.sqlite")) : await sha256File(piPath);

  const committed = store.commitBusinessIntent({
    dedupeKey: "intent-dup-1",
    docId: "doc-dup-pos",
    docBody: { title: "dup" },
    messageId: "msg-dup-1",
    payload: { text: "same-request" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-dup-1" }],
  });
  assert(committed.outcome === "committed");
  const first = await store.deliverOne("del-dup-1", deps);
  assert(first.outcome === "delivered");

  // Re-deliver same outbox row
  const second = await store.deliverOne("del-dup-1", deps);
  assert(second.outcome === "already-delivered");

  // Direct Pi resubmit with same requestId
  const conv = await harness.conversation(root.id, context);
  const third = await conv.submit({ type: "input", content: "same-request", requestId: "del-dup-1" }, context);
  assert(third.id === first.submissionId, "Pi requestId reacquires same submission");

  // Business dedupe: same intent key does not add message
  const deduped = store.commitBusinessIntent({
    dedupeKey: "intent-dup-1",
    docId: "doc-dup-pos",
    docBody: { title: "dup" },
    messageId: "msg-dup-should-not",
    payload: { text: "same-request" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-dup-should-not" }],
  });
  assert(deduped.outcome === "deduped");
  // Only the two negative + one positive message
  assert(store.countMessages() === 3, `messages=${store.countMessages()}`);

  const afterBiz = evDir ? await snapshotDb(bizPath, join(evDir, "biz-after.sqlite")) : await sha256File(bizPath);
  const afterPi = evDir ? await snapshotDb(piPath, join(evDir, "pi-after.sqlite")) : await sha256File(piPath);

  const v = verdict(true, {
    scenario: "dup-deliver",
    requestId: "del-dup-1",
    submissionId: first.submissionId,
    reacquired: third.id,
    bizMessageCount: store.countMessages(),
    hashes: { beforeBiz, afterBiz, beforePi, afterPi },
  });
  log(v);
  if (evDir) {
    await writeFile(join(evDir, "VERDICT"), JSON.stringify(v, null, 2) + "\n");
    await writeFile(join(evDir, "stdout.log"), JSON.stringify(v, null, 2) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "0\n");
    await writeFile(
      join(evDir, "hashes.txt"),
      [`biz-before ${beforeBiz}`, `biz-after ${afterBiz}`, `pi-before ${beforePi}`, `pi-after ${afterPi}`].join("\n") + "\n",
    );
  }
} catch (err) {
  log({ error: String(err?.stack || err) });
  verdict(false, { scenario: "dup-deliver", error: String(err?.message || err) });
  if (evDir) {
    await writeFile(join(evDir, "stderr.log"), String(err?.stack || err) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "1\n");
  }
  process.exitCode = 1;
} finally {
  await cleanupPair({ dir, store, harness });
}
