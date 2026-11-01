#!/usr/bin/env node
/**
 * Dedicated probe: Conversation.submit throw → outbox blocked + external-side-effect-pause.
 * Negative first: a swallow-error-as-success handler is detectable (does NOT look like pause).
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

const evDir = await ensureEvidenceDir("raw/submit-error-pause");
await writeEvidenceMeta(evDir, { command: "node tests/biz/submit-error-pause.mjs" });

const { dir, bizPath, piPath, store, harness, root } = await preparePair();

function throwingDeps() {
  return {
    context,
    async getConversation(piConversationId) {
      const real = await harness.conversation(piConversationId, context);
      return {
        id: real.id,
        async submit() {
          throw new Error("injected-submit-failure");
        },
      };
    },
  };
}

/** Bad contrast: on submit throw, wrongly mark delivered (swallow). */
async function badDeliverSwallow(deliveryId, deps) {
  const row = store.getOutbox(deliveryId);
  if (!row) throw new Error(`outbox not found: ${deliveryId}`);
  const map = store.getSessionMap(row.logical_session_id);
  const conversation = await deps.getConversation(map.pi_conversation_id);
  const message = store.getMessage(row.message_id);
  const content =
    typeof message?.payload?.text === "string" ? message.payload.text : JSON.stringify(message?.payload ?? {});
  try {
    const sub = await conversation.submit(
      { type: "input", content, requestId: row.delivery_id },
      deps.context,
    );
    return store.markOutbox(deliveryId, { status: "delivered", piSubmissionId: sub.id, lastError: null });
  } catch {
    // BAD: invent success instead of pause
    return store.markOutbox(deliveryId, {
      status: "delivered",
      piSubmissionId: "swallowed-without-pi",
      lastError: null,
    });
  }
}

function looksLikePause(row) {
  return (
    row &&
    row.status === "blocked" &&
    String(row.last_error || "").includes("external-side-effect-pause")
  );
}

try {
  store.upsertSessionMap({ logicalSessionId: "ls-a", piConversationId: root.id });

  // --- negative: bad swallow must be detectable (probe would fail if we required pause) ---
  store.commitBusinessIntent({
    dedupeKey: "neg-sep-1",
    docId: "doc-sep-neg",
    docBody: { n: 1 },
    messageId: "msg-sep-neg",
    payload: { text: "neg-swallow" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-sep-neg" }],
  });
  await badDeliverSwallow("del-sep-neg", throwingDeps());
  const badRow = store.getOutbox("del-sep-neg");
  assert(badRow.status === "delivered", "negative: bad path marks delivered");
  assert(!looksLikePause(badRow), "negative: bad path must NOT look like pause/blocked");
  let probeWouldFail = false;
  try {
    assert(looksLikePause(badRow), "expected pause/blocked");
  } catch {
    probeWouldFail = true;
  }
  assert(probeWouldFail, "negative: requiring pause/blocked against bad row must fail");
  log({
    phase: "negative-swallow-detectable",
    status: badRow.status,
    lastError: badRow.last_error,
    probeWouldFail,
  });
  store.db.exec("DELETE FROM outbox; DELETE FROM dedupe_registry; DELETE FROM biz_messages; DELETE FROM biz_documents;");

  const beforeBiz = evDir ? await snapshotDb(bizPath, join(evDir, "biz-before.sqlite")) : await sha256File(bizPath);
  const beforePi = evDir ? await snapshotDb(piPath, join(evDir, "pi-before.sqlite")) : await sha256File(piPath);

  // --- positive: real deliverOne marks blocked + external-side-effect-pause ---
  store.commitBusinessIntent({
    dedupeKey: "intent-sep-1",
    docId: "doc-sep",
    docBody: { title: "pause" },
    messageId: "msg-sep-1",
    payload: { text: "submit-will-fail" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-sep-1" }],
  });
  assert(store.getOutbox("del-sep-1").status === "pending");

  const result = await store.deliverOne("del-sep-1", throwingDeps());
  assert(result.outcome === "blocked", `outcome=${result.outcome}`);
  assert(result.reason === "unknown-external-side-effect", `reason=${result.reason}`);
  const row = store.getOutbox("del-sep-1");
  assert(looksLikePause(row), `expected pause; status=${row.status} err=${row.last_error}`);
  assert(String(row.last_error).includes("injected-submit-failure"), "error retained");
  assert(store.getMessage("msg-sep-1"), "business message retained");
  assert(store.countMessages() === 1, "one message");

  // Retry stays blocked (no silent invent-success)
  const retry = await store.deliverOne("del-sep-1", throwingDeps());
  assert(retry.outcome === "already-blocked" || retry.outcome === "blocked", `retry=${retry.outcome}`);
  assert(looksLikePause(store.getOutbox("del-sep-1")), "still paused after retry");

  // Sanity: real Pi path still delivers (wiring not broken by throwingDeps fixture)
  store.commitBusinessIntent({
    dedupeKey: "intent-sep-ok",
    docId: "doc-sep-ok",
    docBody: { ok: true },
    messageId: "msg-sep-ok",
    payload: { text: "ok-path" },
    deliveries: [{ logicalSessionId: "ls-a", deliveryId: "del-sep-ok" }],
  });
  const ok = await store.deliverOne("del-sep-ok", piDepsFromHarness(harness, context));
  assert(ok.outcome === "delivered", `ok path: ${ok.outcome}`);

  const afterBiz = evDir ? await snapshotDb(bizPath, join(evDir, "biz-after.sqlite")) : await sha256File(bizPath);
  const afterPi = evDir ? await snapshotDb(piPath, join(evDir, "pi-after.sqlite")) : await sha256File(piPath);

  const v = verdict(true, {
    scenario: "submit-error-pause",
    negative: { status: badRow.status, probeWouldFail },
    positive: {
      outcome: result.outcome,
      reason: result.reason,
      status: row.status,
      lastError: row.last_error,
    },
    hashes: { beforeBiz, afterBiz, beforePi, afterPi },
  });
  log(v);
  if (evDir) {
    await writeFile(join(evDir, "VERDICT"), JSON.stringify(v, null, 2) + "\n");
    await writeFile(join(evDir, "stdout.log"), JSON.stringify(v, null, 2) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "0\n");
    await writeFile(
      join(evDir, "hashes.txt"),
      [`biz-before ${beforeBiz}`, `biz-after ${afterBiz}`, `pi-before ${beforePi}`, `pi-after ${afterPi}`].join("\n") +
        "\n",
    );
  }
} catch (err) {
  log({ error: String(err?.stack || err) });
  verdict(false, { scenario: "submit-error-pause", error: String(err?.message || err) });
  if (evDir) {
    await writeFile(join(evDir, "stderr.log"), String(err?.stack || err) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "1\n");
  }
  process.exitCode = 1;
} finally {
  await cleanupPair({ dir, store, harness });
}
