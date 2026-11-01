#!/usr/bin/env node
/**
 * Session map conflict: same logical id cannot bind two Pi conversations;
 * same Pi conversation cannot bind two logical ids. Conflict is explicit.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  assert,
  cleanupPair,
  context,
  ensureEvidenceDir,
  log,
  preparePair,
  sha256File,
  snapshotDb,
  verdict,
  writeEvidenceMeta,
} from "./lib.mjs";

const evDir = await ensureEvidenceDir("raw/map-conflict");
await writeEvidenceMeta(evDir, { command: "node tests/biz/map-conflict.mjs" });

const { dir, bizPath, store, harness, root } = await preparePair();

try {
  const other = await harness.createConversation(
    { ownership: { kind: "ownerless" }, agent: { model: { provider: "faux", modelId: "faux-1" } } },
    context,
  );

  // Negative: re-upserting the SAME mapping succeeds (idempotent bind).
  store.upsertSessionMap({ logicalSessionId: "ls-1", piConversationId: root.id });
  const again = store.upsertSessionMap({ logicalSessionId: "ls-1", piConversationId: root.id, status: "active" });
  assert(String(again.pi_conversation_id) === String(root.id), "negative: same mapping is allowed");
  log({ phase: "negative-same-map-ok", map: again });

  const before = evDir ? await snapshotDb(bizPath, join(evDir, "biz-before.sqlite")) : await sha256File(bizPath);

  let conflictLogical = false;
  try {
    store.upsertSessionMap({ logicalSessionId: "ls-1", piConversationId: other.id });
  } catch (err) {
    conflictLogical = err.code === "MAP_CONFLICT";
    log({ phase: "conflict-logical-rebind", message: err.message });
  }
  assert(conflictLogical, "logical rebind to different pi id must conflict");

  store.upsertSessionMap({ logicalSessionId: "ls-2", piConversationId: other.id });
  let conflictPi = false;
  try {
    store.upsertSessionMap({ logicalSessionId: "ls-3", piConversationId: other.id });
  } catch (err) {
    conflictPi = err.code === "MAP_CONFLICT";
    log({ phase: "conflict-pi-double-bind", message: err.message });
  }
  assert(conflictPi, "one pi conversation cannot map to two logical sessions");

  // Existing maps unchanged
  assert(String(store.getSessionMap("ls-1").pi_conversation_id) === String(root.id), "ls-1 unchanged");
  assert(String(store.getSessionMap("ls-2").pi_conversation_id) === String(other.id), "ls-2 unchanged");
  assert(store.getSessionMap("ls-3") === undefined, "ls-3 not created");

  const after = evDir ? await snapshotDb(bizPath, join(evDir, "biz-after.sqlite")) : await sha256File(bizPath);
  const v = verdict(true, {
    scenario: "map-conflict",
    conflictLogical,
    conflictPi,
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
  verdict(false, { scenario: "map-conflict", error: String(err?.message || err) });
  if (evDir) {
    await writeFile(join(evDir, "stderr.log"), String(err?.stack || err) + "\n");
    await writeFile(join(evDir, "exit_code.txt"), "1\n");
  }
  process.exitCode = 1;
} finally {
  await cleanupPair({ dir, store, harness });
}
