import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openBizStore } from "./open.js";
import { BIZ_SCHEMA_VERSION, getSchemaVersion, migrateBizDb } from "./migrate.js";
import { MapConflictError } from "./types.js";

async function withStore(fn: (store: NonNullable<ReturnType<typeof openBizStore> extends { ok: true } ? import("./store.js").BizStore : never>, dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "biz-store-"));
  const path = join(dir, "biz.sqlite");
  const opened = openBizStore(path);
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  try {
    await fn(opened.store, dir);
  } finally {
    opened.store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test("migrate installs schema version and refuses damaged pre-meta db", async () => {
  const dir = await mkdtemp(join(tmpdir(), "biz-mig-"));
  try {
    const fresh = openBizStore(join(dir, "fresh.sqlite"));
    assert.equal(fresh.ok, true);
    if (!fresh.ok) return;
    assert.equal(fresh.migrate.to, BIZ_SCHEMA_VERSION);
    assert.equal(getSchemaVersion(fresh.store.db), BIZ_SCHEMA_VERSION);
    fresh.store.close();

    const damagedPath = join(dir, "damaged.sqlite");
    const raw = new DatabaseSync(damagedPath);
    raw.exec(`CREATE TABLE orphan (id TEXT); INSERT INTO orphan VALUES ('x')`);
    raw.close();
    const bad = openBizStore(damagedPath);
    assert.equal(bad.ok, false);
    if (bad.ok) return;
    assert.equal(bad.code, "STORAGE_UNAVAILABLE");
    assert.match(bad.detail, /refusing silent rebuild/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("newer schema version fails closed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "biz-new-"));
  try {
    const path = join(dir, "biz.sqlite");
    const opened = openBizStore(path);
    assert.ok(opened.ok);
    if (!opened.ok) return;
    opened.store.db.prepare(`UPDATE meta_schema SET version = ?`).run(BIZ_SCHEMA_VERSION + 9);
    const v = getSchemaVersion(opened.store.db);
    assert.equal(v, BIZ_SCHEMA_VERSION + 9);
    const again = migrateBizDb(opened.store.db);
    assert.equal(again.ok, false);
    if (again.ok) return;
    assert.equal(again.code, "RUNTIME_INCOMPATIBLE");
    opened.store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("room / work_item / approval / task_map round-trip", async () => {
  await withStore(async (store) => {
    store.createRoom({ roomId: "room-1", kind: "dm", title: "A" });
    store.createWorkItem({
      workItemId: "wi-1",
      title: "T",
      goal: { done: "ok" },
      roomId: "room-1",
      status: "ready",
    });
    store.createAttempt({
      attemptId: "att-1",
      workItemId: "wi-1",
      agentId: "agent-1",
      configRevision: "cfg-1",
    });
    store.upsertTaskMap({
      workItemId: "wi-1",
      attemptId: "att-1",
      piTaskId: "pi-task-1",
      configRevision: "cfg-1",
      piConversationId: "42",
    });
    const appr = store.createApproval({
      approvalId: "ap-1",
      actionKind: "bash",
      targetSummary: "rm -rf /",
      workItemId: "wi-1",
      attemptId: "att-1",
    });
    assert.equal(appr.status, "pending");
    // Must not optimistically mark approved without decideApproval
    assert.notEqual(store.getApproval("ap-1")!.status, "approved");
    store.decideApproval("ap-1", "approved", "user");
    assert.equal(store.getApproval("ap-1")!.status, "approved");
  });
});

test("MAP_CONFLICT on session_map and task_map", async () => {
  await withStore(async (store) => {
    store.createRoom({ roomId: "r1", kind: "group" });
    store.upsertSessionMap({ logicalSessionId: "s1", piConversationId: "10", roomId: "r1" });
    assert.throws(
      () => store.upsertSessionMap({ logicalSessionId: "s1", piConversationId: "99" }),
      (err: unknown) => err instanceof MapConflictError && err.code === "MAP_CONFLICT",
    );
    store.createWorkItem({ workItemId: "w1", title: "x", goal: {} });
    store.createAttempt({
      attemptId: "a1",
      workItemId: "w1",
      agentId: "ag",
      configRevision: "c1",
    });
    store.createAttempt({
      attemptId: "a2",
      workItemId: "w1",
      agentId: "ag",
      configRevision: "c1",
    });
    store.upsertTaskMap({
      workItemId: "w1",
      attemptId: "a1",
      piTaskId: "t1",
      configRevision: "c1",
    });
    assert.throws(
      () =>
        store.upsertTaskMap({
          workItemId: "w1",
          attemptId: "a2",
          piTaskId: "t1",
          configRevision: "c1",
        }),
      (err: unknown) => err instanceof MapConflictError,
    );
  });
});

test("history pagination is bounded — no infinite global array", async () => {
  await withStore(async (store) => {
    store.createRoom({ roomId: "r1", kind: "dm" });
    store.upsertSessionMap({ logicalSessionId: "s1", piConversationId: "1", roomId: "r1" });
    for (let i = 0; i < 25; i++) {
      store.commitBusinessIntent({
        dedupeKey: `d-${i}`,
        roomId: "r1",
        messageId: `m-${String(i).padStart(3, "0")}`,
        authorKind: "user",
        authorId: "u1",
        payload: { text: `msg-${i}` },
        deliveries: [{ logicalSessionId: "s1", deliveryId: `del-${i}` }],
      });
    }
    assert.equal(store.countMessages("r1"), 25);
    const page1 = store.listMessagesPage("r1", { limit: 10 });
    assert.equal(page1.items.length, 10);
    assert.ok(page1.nextBefore);
    const page2 = store.listMessagesPage("r1", {
      limit: 10,
      before: page1.nextBefore,
    });
    assert.equal(page2.items.length, 10);
    // Same store instance must not expose a growing global history array accessor.
    assert.equal(
      Object.prototype.hasOwnProperty.call(store, "globalHistory"),
      false,
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(globalThis as object, "__exodusMessageHistory"),
      false,
    );
  });
});

test("claiming success before commit is detectable as still-pending", async () => {
  await withStore(async (store) => {
    store.createRoom({ roomId: "r1", kind: "dm" });
    store.upsertSessionMap({ logicalSessionId: "s1", piConversationId: "1" });
    const committed = store.commitBusinessIntent({
      dedupeKey: "k1",
      roomId: "r1",
      messageId: "m1",
      authorKind: "user",
      authorId: "u",
      payload: { text: "hi" },
      deliveries: [{ logicalSessionId: "s1", deliveryId: "d1" }],
    });
    assert.equal(committed.outcome, "committed");
    const row = store.getOutbox("d1")!;
    // Negative: must NOT treat pending as delivered/success.
    assert.equal(row.status, "pending");
    assert.notEqual(row.status, "delivered");
    assert.equal(store.countOutboxByStatus().pending, 1);
    assert.equal(store.countOutboxByStatus().delivered, 0);
  });
});
