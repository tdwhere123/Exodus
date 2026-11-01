#!/usr/bin/env node
/**
 * SQLite session persistence: reopen reads same session, documents, pending submission.
 * Order: negative control first, then positive (crash mid-tool + reopen).
 * 对应检查项：P02
 */
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineDoc,
  defineExtension,
  defineTool,
  Harness,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import {
  assert,
  bumpCounter,
  context,
  log,
  openStack,
  readCounter,
  runChild,
  shortWorkDir,
  verdict,
  waitForFile,
} from "./lib.mjs";

const self = fileURLToPath(import.meta.url);
const mode = process.argv[2] ?? "main";

const Notes = defineDoc({
  kind: "app.notes",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ text: "" }),
  checkpointWhen: () => false,
});

function persistRegistry(hangPath) {
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "persist",
      tools: [
        defineTool({
          name: "hang",
          description: "hang after flag",
          parameters: Type.Object({}),
          replay: "unsafe",
          execute: async () => {
            if (hangPath) {
              await bumpCounter(hangPath);
              await writeFile(hangPath + ".started", "1");
            }
            await new Promise(() => {});
          },
        }),
      ],
    }),
  );
  return registry;
}

if (mode === "writer") {
  const dir = process.argv[3];
  const db = join(dir, "session.sqlite");
  const hangPath = join(dir, "hang-count");
  const { harness, root } = await openStack(db, {
    registry: persistRegistry(hangPath),
    responses: [fauxAssistantMessage([fauxToolCall("hang", {}, { id: "c1" })], { stopReason: "toolUse" })],
  });
  await root.commit(async (tx) => {
    (await tx.doc(Notes, root.id)).text = "persist-marker";
  }, context);
  const sub = await root.submit({ type: "input", content: "run hang", requestId: "persist-req-1" }, context);
  await waitForFile(hangPath + ".started");
  await writeFile(
    join(dir, "writer-meta.json"),
    JSON.stringify({ rootId: root.id, submissionId: sub.id, requestId: "persist-req-1" }),
  );
  // Abrupt exit: simulates crash with pending tool / unsettled run (no harness.close).
  process.exit(0);
}

async function negativeEmptyDb(dir) {
  const emptyDb = join(dir, "empty.sqlite");
  const { harness, root } = await openStack(emptyDb, {
    registry: persistRegistry(null),
    responses: [fauxAssistantMessage("unused")],
  });
  const entries = await root.entries({}, 50, undefined, context);
  const note = await harness.snapshot(Notes, root.id, context);
  const kinds = entries.items.map((e) => e.kind);
  log({ phase: "negative-empty", rootId: root.id, kinds, note });
  assert(kinds.length === 0, "empty db should have no transcript entries before submit");
  assert(note === undefined || note.text === "", "empty db must not carry persist marker");
  await harness.close(context);
  return { ok: true, kinds, note };
}

async function negativeWrongDb(dir, markerDbMeta) {
  // Open a different sqlite file; must NOT see the marker written to session.sqlite.
  const other = join(dir, "other.sqlite");
  const { harness, root } = await openStack(other, {
    registry: persistRegistry(null),
    responses: [fauxAssistantMessage("unused")],
  });
  const note = await harness.snapshot(Notes, root.id, context);
  const entries = await root.entries({}, 50, undefined, context);
  log({ phase: "negative-wrong-db", note, kinds: entries.items.map((e) => e.kind), expectAbsent: markerDbMeta });
  assert(note === undefined || note.text !== "persist-marker", "wrong db must not show marker");
  await harness.close(context);
  return { ok: true };
}

async function positive(dir) {
  await runChild(self, ["writer", dir]);
  const meta = JSON.parse(await readFile(join(dir, "writer-meta.json"), "utf8"));
  const hangCountAfterCrash = await readCounter(join(dir, "hang-count"));
  assert(hangCountAfterCrash === 1, "writer must have entered hang once");

  const { harness, root } = await openStack(join(dir, "session.sqlite"), {
    registry: persistRegistry(join(dir, "hang-count-reopen")),
    responses: [fauxAssistantMessage("should-not-call")],
  });
  assert(root.id === meta.rootId, `root id mismatch ${root.id} vs ${meta.rootId}`);
  const note = await harness.snapshot(Notes, root.id, context);
  assert(note?.text === "persist-marker", `note missing: ${JSON.stringify(note)}`);
  const entries = await root.entries({}, 50, undefined, context);
  const kinds = entries.items.map((e) => e.kind);
  assert(kinds.includes("pi.user"), "user entry missing after reopen");
  assert(kinds.includes("pi.assistant"), "assistant entry missing after reopen");

  const again = await root.submit({ type: "input", content: "run hang", requestId: "persist-req-1" }, context);
  assert(again.id === meta.submissionId, `requestId did not reacquire submission ${again.id} vs ${meta.submissionId}`);
  const reacquired = await harness.submission(meta.submissionId, context);
  assert(!!reacquired, "harness.submission(id) missing");

  const beforeResume = await harness.inspect(context);
  log({
    phase: "positive-reopen",
    rootId: root.id,
    note,
    kinds,
    submissionId: again.id,
    inspectTaskKinds: beforeResume.tasks.map((t) => t.record.kind),
    inspectTaskStatuses: beforeResume.tasks.map((t) => t.record.state.status),
  });
  assert(
    beforeResume.tasks.some((t) => t.record.kind === "pi.tool" || t.record.kind === "pi.generation"),
    "pending generation/tool tasks must still be visible after reopen",
  );

  harness.resume();
  const settled = await again.wait(context);
  log({ phase: "positive-settled", settled });
  // unsafe hang interrupted → input still settles done with interrupted tool result typically
  assert(settled.status === "done" || settled.status === "unanswered", "submission should settle after resume");

  await harness.close(context);
  return {
    ok: true,
    rootId: root.id,
    submissionId: again.id,
    note,
    kinds,
    hangCountAfterCrash,
    settled,
  };
}

const dir = await shortWorkDir("persist-");
try {
  const neg1 = await negativeEmptyDb(dir);
  // Writer creates session.sqlite; then wrong-db negative; then positive reopen.
  // Run positive writer first into dir, then wrong-db negative against that marker expectation, then reopen positive checks.
  // Checklist: negative before positive. empty-db is before any write. wrong-db after write but before claiming reopen success.
  await runChild(self, ["writer", dir]);
  const meta = JSON.parse(await readFile(join(dir, "writer-meta.json"), "utf8"));
  const neg2 = await negativeWrongDb(dir, meta);

  // Re-open the written DB for positive assertions (writer already ran).
  const { harness, root } = await openStack(join(dir, "session.sqlite"), {
    registry: persistRegistry(join(dir, "hang-count-reopen")),
    responses: [fauxAssistantMessage("should-not-call")],
  });
  assert(root.id === meta.rootId, "root id");
  const note = await harness.snapshot(Notes, root.id, context);
  assert(note?.text === "persist-marker", "document");
  const entries = await root.entries({}, 50, undefined, context);
  const kinds = entries.items.map((e) => e.kind);
  assert(kinds.includes("pi.user") && kinds.includes("pi.assistant"), "session entries");
  const again = await root.submit({ type: "input", content: "run hang", requestId: "persist-req-1" }, context);
  assert(again.id === meta.submissionId, "pending submission reacquired by requestId");
  const insp = await harness.inspect(context);
  assert(
    insp.tasks.some((t) => t.record.kind === "pi.tool" || t.record.kind === "pi.generation"),
    "pending tasks present",
  );
  log({
    phase: "positive",
    rootId: root.id,
    note,
    kinds,
    submissionId: again.id,
    tasks: insp.tasks.map((t) => ({
      id: t.record.id,
      kind: t.record.kind,
      status: t.record.state.status,
      replay: t.record.state.checkpoint?.replay,
    })),
  });
  harness.resume();
  const settled = await again.wait(context);
  log({ phase: "positive-after-resume", settled });
  await harness.close(context);

  verdict(true, {
    case: "sqlite-session-persist",
    negativeEmpty: neg1,
    negativeWrongDb: neg2,
    positive: { rootId: root.id, note, kinds, submissionId: again.id, settledStatus: settled.status },
  });
} catch (err) {
  console.error(err);
  verdict(false, { case: "sqlite-session-persist", error: String(err?.stack || err) });
} finally {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
