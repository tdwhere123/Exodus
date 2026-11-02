import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { ErrorCode } from "@exodus/contracts";
import { openBizStore } from "./open.js";
import {
  BIZ_SCHEMA_VERSION,
  getSchemaVersion,
  migrateBizDb,
  migrateV2ToV3,
  readSchemaSql,
} from "./migrate.js";
import { MessageIdempotencyError } from "./types.js";
import { RoomMessageError } from "./messages.js";

async function withStore(
  fn: (
    store: import("./store.js").BizStore,
    dir: string,
  ) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "biz-msg-"));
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

test("schema migrates v2 → current and fresh install stamps current", async () => {
  const dir = await mkdtemp(join(tmpdir(), "biz-msg-mig-"));
  try {
    const fresh = openBizStore(join(dir, "fresh.sqlite"));
    assert.equal(fresh.ok, true);
    if (!fresh.ok) return;
    assert.equal(fresh.migrate.to, BIZ_SCHEMA_VERSION);
    assert.equal(getSchemaVersion(fresh.store.db), BIZ_SCHEMA_VERSION);
    const cols = fresh.store.db
      .prepare(`PRAGMA table_info(dedupe_registry)`)
      .all() as Array<{ name: string }>;
    assert.ok(cols.some((c) => c.name === "content_fingerprint"));
    fresh.store.close();

    // Build a v2-shaped DB (dedupe without fingerprint), then migrate forward.
    const v2Path = join(dir, "v2.sqlite");
    const raw = new DatabaseSync(v2Path);
    const full = readSchemaSql();
    // Install current DDL then downgrade dedupe column + version stamp to simulate v2.
    raw.exec(full);
    // Recreate dedupe without fingerprint as v2 looked.
    raw.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE dedupe_registry_v2 (
        dedupe_key TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (message_id) REFERENCES biz_messages(message_id)
      );
      DROP TABLE dedupe_registry;
      ALTER TABLE dedupe_registry_v2 RENAME TO dedupe_registry;
      PRAGMA foreign_keys = ON;
    `);
    raw
      .prepare(`INSERT INTO meta_schema(singleton, version, applied_at) VALUES (1, 2, ?)`)
      .run(new Date().toISOString());
    assert.equal(getSchemaVersion(raw), 2);

    // Seed a message + dedupe row as v2 would have, then migrate.
    const ts = new Date().toISOString();
    raw
      .prepare(
        `INSERT INTO rooms(room_id, kind, title, status, revision, created_at, updated_at)
         VALUES('r-mig','dm',NULL,'active',1,?,?)`,
      )
      .run(ts, ts);
    raw
      .prepare(
        `INSERT INTO biz_messages(message_id, room_id, author_kind, author_id, payload_json, work_item_id, created_at)
         VALUES('m-mig','r-mig','user','u1',?,?,?)`,
      )
      .run(
        JSON.stringify({
          schemaVersion: 1,
          contentParts: [{ type: "text", text: "hello" }],
          recipientAgentIds: [],
          replyTo: null,
          threadId: null,
          causationId: null,
          correlationId: null,
          sourceRef: null,
          visibility: "members",
          text: "hello",
        }),
        null,
        ts,
      );
    raw
      .prepare(
        `INSERT INTO dedupe_registry(dedupe_key, message_id, created_at) VALUES('req-mig','m-mig',?)`,
      )
      .run(ts);

    const mid = migrateBizDb(raw);
    assert.equal(mid.ok, true);
    if (!mid.ok) return;
    assert.equal(mid.from, 2);
    assert.equal(mid.to, BIZ_SCHEMA_VERSION);
    const fp = raw
      .prepare(`SELECT content_fingerprint FROM dedupe_registry WHERE dedupe_key = ?`)
      .get("req-mig") as { content_fingerprint: string };
    assert.ok(fp.content_fingerprint);
    assert.notEqual(fp.content_fingerprint, "");
    raw.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("migrateV2ToV3 is callable explicitly", () => {
  assert.equal(typeof migrateV2ToV3, "function");
});

test("ensureRoom is idempotent get-or-create for dm/group/peer", async () => {
  await withStore(async (store) => {
    const a = store.ensureRoom({ roomId: "room-dm", kind: "dm", title: "Alice" });
    const b = store.ensureRoom({ roomId: "room-dm", kind: "group", title: "ignored" });
    assert.equal(a.room_id, b.room_id);
    assert.equal(b.kind, "dm"); // existing kind preserved
    assert.equal(b.title, "Alice");
    store.ensureRoom({ roomId: "room-g", kind: "group" });
    store.ensureRoom({ roomId: "room-p", kind: "peer" });
    const listed = store.listRooms();
    assert.equal(listed.length, 3);
  });
});

test("replay same requestId yields one business message and original ack", async () => {
  await withStore(async (store) => {
    store.ensureRoom({ roomId: "r1", kind: "dm" });
    store.upsertSessionMap({
      logicalSessionId: "sess-1",
      piConversationId: "42",
      roomId: "r1",
    });
    const host = { kind: "user" as const, id: "user.host" };
    const cmd = {
      requestId: "req-replay-1",
      roomId: "r1",
      content: "hello once",
      recipientAgentIds: ["agent.default"],
      replyTo: null,
      correlationId: "corr-1",
      sourceRef: { namespace: "chat", sourceId: "s1", revision: "1", digest: "d1", originalAuthor: null, conversationRef: null, observedAt: "2026-01-01T00:00:00.000Z", eventAt: null, fidelity: "original" as const },
      deliveries: [{ logicalSessionId: "sess-1" }],
    };
    const first = store.postRoomMessage(host, cmd);
    assert.equal(first.outcome, "committed");
    assert.equal(first.author.id, "user.host");
    assert.equal(first.payload.text, "hello once");
    assert.equal(first.payload.correlationId, "corr-1");
    assert.equal(first.deliveryState.total, 1);
    assert.equal(first.deliveryState.byStatus.pending, 1);

    const second = store.postRoomMessage(host, { ...cmd });
    assert.equal(second.outcome, "deduped");
    assert.equal(second.messageId, first.messageId);
    assert.equal(store.countMessages("r1"), 1);
    assert.equal(second.outbox[0]!.delivery_id, first.outbox[0]!.delivery_id);
  });
});

test("same requestId different content raises IDEMPOTENCY_CONFLICT", async () => {
  await withStore(async (store) => {
    store.ensureRoom({ roomId: "r1", kind: "group" });
    const host = { kind: "user" as const, id: "user.host" };
    store.postRoomMessage(host, {
      requestId: "req-conflict-1",
      roomId: "r1",
      content: "alpha",
    });
    assert.throws(
      () =>
        store.postRoomMessage(host, {
          requestId: "req-conflict-1",
          roomId: "r1",
          content: "beta",
        }),
      (err: unknown) =>
        err instanceof MessageIdempotencyError &&
        err.code === ErrorCode.IDEMPOTENCY_CONFLICT,
    );
    assert.equal(store.countMessages("r1"), 1);
    const page = store.listRoomMessages("r1", { limit: 10 });
    assert.equal(page.items.length, 1);
    const payload = JSON.parse(page.items[0]!.payload_json) as { text?: string };
    assert.equal(payload.text, "alpha");
  });
});

test("host-bound author: client-claimed author is ignored", async () => {
  await withStore(async (store) => {
    store.ensureRoom({ roomId: "r1", kind: "dm" });
    const host = { kind: "agent" as const, id: "agent.trusted" };
    const result = store.postRoomMessage(host, {
      requestId: "req-author-1",
      roomId: "r1",
      content: "from host",
      // Forged client author — must not win.
      author: { kind: "user", id: "attacker" },
    });
    assert.equal(result.author.kind, "agent");
    assert.equal(result.author.id, "agent.trusted");
    assert.notEqual(result.author.id, "attacker");
    const stored = store.getRoomMessage(result.messageId)!;
    assert.equal(stored.author_kind, "agent");
    assert.equal(stored.author_id, "agent.trusted");
  });
});

test("missing hostActor is rejected", async () => {
  await withStore(async (store) => {
    store.ensureRoom({ roomId: "r1", kind: "dm" });
    assert.throws(
      () =>
        store.postRoomMessage({ kind: "user", id: "" }, {
          requestId: "req-x",
          roomId: "r1",
          content: "x",
        }),
      (err: unknown) =>
        err instanceof RoomMessageError && err.code === ErrorCode.UNAUTHORIZED,
    );
  });
});

test("refs persist and round-trip via payload authority", async () => {
  await withStore(async (store) => {
    store.ensureRoom({ roomId: "r1", kind: "peer" });
    const host = { kind: "user" as const, id: "u1" };
    const ack = store.postRoomMessage(host, {
      requestId: "req-refs-1",
      roomId: "r1",
      contentParts: [{ type: "text", text: "reply body" }],
      replyTo: "msg.prior",
      threadId: "thread-9",
      correlationId: "corr-9",
      causationId: "cause-9",
      sourceRef: { namespace: "import", sourceId: "ext-1" },
      recipientAgentIds: ["agent.a", "agent.b"],
    });
    const msg = store.getRoomMessage(ack.messageId)!;
    const p = msg.payload as {
      replyTo: string;
      threadId: string;
      correlationId: string;
      causationId: string;
      sourceRef: { sourceId: string };
      recipientAgentIds: string[];
    };
    assert.equal(p.replyTo, "msg.prior");
    assert.equal(p.threadId, "thread-9");
    assert.equal(p.correlationId, "corr-9");
    assert.equal(p.causationId, "cause-9");
    assert.equal(p.sourceRef.sourceId, "ext-1");
    assert.deepEqual(p.recipientAgentIds, ["agent.a", "agent.b"]);
  });
});

test("server ack summarizes outbox queue after commit", async () => {
  await withStore(async (store) => {
    store.ensureRoom({ roomId: "r1", kind: "dm" });
    store.upsertSessionMap({ logicalSessionId: "s1", piConversationId: "1" });
    store.upsertSessionMap({ logicalSessionId: "s2", piConversationId: "2" });
    const ack = store.postRoomMessage(
      { kind: "user", id: "u" },
      {
        requestId: "req-ack-1",
        roomId: "r1",
        content: "queued",
        deliveries: [{ logicalSessionId: "s1" }, { logicalSessionId: "s2" }],
      },
    );
    assert.equal(ack.deliveryState.total, 2);
    assert.equal(ack.deliveryState.byStatus.pending, 2);
    const again = store.getMessageDeliveryAck(ack.messageId);
    assert.equal(again.total, 2);
    // Retry does not duplicate outbox or messages.
    const replay = store.postRoomMessage(
      { kind: "user", id: "u" },
      {
        requestId: "req-ack-1",
        roomId: "r1",
        content: "queued",
        deliveries: [{ logicalSessionId: "s1" }, { logicalSessionId: "s2" }],
      },
    );
    assert.equal(replay.outcome, "deduped");
    assert.equal(store.countMessages("r1"), 1);
    assert.equal(store.listOutboxForMessage(ack.messageId).length, 2);
  });
});
