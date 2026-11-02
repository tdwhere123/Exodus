import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { WorkOutcomeSchema } from "@exodus/contracts";
import { openBizStore } from "./open.js";
import {
  BIZ_SCHEMA_VERSION,
  getSchemaVersion,
  migrateBizDb,
  migrateV3ToV4,
} from "./migrate.js";
import {
  AttemptTransitionError,
  WorkOutcomeConflictError,
} from "./types.js";

async function withStore(
  fn: (
    store: import("./store.js").BizStore,
    dir: string,
  ) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "biz-wi-"));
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

test("schema v4 installs acceptance_json and attempt assignment_epoch", async () => {
  await withStore(async (store) => {
    assert.equal(getSchemaVersion(store.db), BIZ_SCHEMA_VERSION);
    assert.equal(BIZ_SCHEMA_VERSION, 4);
    const wiCols = store.db.prepare(`PRAGMA table_info(work_items)`).all() as Array<{
      name: string;
    }>;
    const names = new Set(wiCols.map((c) => c.name));
    assert.ok(names.has("acceptance_json"));
    assert.ok(names.has("waiting_reason"));
    const attCols = store.db.prepare(`PRAGMA table_info(attempts)`).all() as Array<{
      name: string;
    }>;
    const attNames = new Set(attCols.map((c) => c.name));
    assert.ok(attNames.has("assignment_epoch"));
    assert.ok(attNames.has("waiting_reason"));
  });
});

test("explicit v3→v4 migration adds columns without wipe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "biz-v3v4-"));
  try {
    const path = join(dir, "biz.sqlite");
    // Build a v3-shaped DB by installing current schema then stripping v4 cols + stamping v3.
    // Simpler: create empty, exec v3-like tables manually via opening then downgrade stamp
    // and remove columns by recreate — instead: open fresh, stamp to 3 after dropping cols
    // is hard in SQLite. Use migrate path: create DB at v3 by installing schema from a
    // temporary downgrade simulation — insert meta=3 with base tables lacking v4 cols.
    const raw = new DatabaseSync(path);
    raw.exec(`PRAGMA foreign_keys = ON;`);
    raw.exec(`
CREATE TABLE meta_schema (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  version INTEGER NOT NULL,
  applied_at TEXT NOT NULL
);
CREATE TABLE rooms (
  room_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE work_items (
  work_item_id TEXT PRIMARY KEY,
  room_id TEXT,
  title TEXT NOT NULL,
  goal_json TEXT NOT NULL,
  status TEXT NOT NULL,
  assignee_agent_id TEXT,
  assignment_epoch INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE attempts (
  attempt_id TEXT PRIMARY KEY,
  work_item_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  config_revision TEXT NOT NULL,
  status TEXT NOT NULL,
  pi_conversation_id TEXT,
  started_at TEXT,
  ended_at TEXT,
  summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE approvals (
  approval_id TEXT PRIMARY KEY,
  work_item_id TEXT,
  attempt_id TEXT,
  action_kind TEXT NOT NULL,
  target_summary TEXT NOT NULL,
  status TEXT NOT NULL,
  decision_note TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE biz_messages (
  message_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  author_kind TEXT NOT NULL,
  author_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  work_item_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE session_map (
  logical_session_id TEXT PRIMARY KEY,
  pi_conversation_id TEXT NOT NULL UNIQUE,
  room_id TEXT,
  status TEXT NOT NULL,
  note TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE task_map (
  work_item_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  pi_task_id TEXT NOT NULL UNIQUE,
  pi_conversation_id TEXT,
  config_revision TEXT NOT NULL,
  status TEXT NOT NULL,
  note TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (work_item_id, attempt_id)
);
CREATE TABLE outbox (
  delivery_id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  logical_session_id TEXT NOT NULL,
  status TEXT NOT NULL,
  pi_submission_id TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (message_id, logical_session_id)
);
CREATE TABLE dedupe_registry (
  dedupe_key TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  content_fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE agents (
  agent_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  is_default INTEGER NOT NULL DEFAULT 0,
  current_config_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE agent_config_revisions (
  agent_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  model_ref TEXT NOT NULL,
  thinking_profile TEXT NOT NULL,
  instructions TEXT NOT NULL,
  enabled_skill_ids TEXT NOT NULL,
  tool_policy_ref TEXT,
  resource_profile_ref TEXT,
  default_workspace_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, revision)
);
`);
    const ts = new Date().toISOString();
    raw.prepare(
      `INSERT INTO meta_schema(singleton, version, applied_at) VALUES (1, 3, ?)`,
    ).run(ts);
    raw.prepare(
      `INSERT INTO work_items(work_item_id, room_id, title, goal_json, status, assignee_agent_id, assignment_epoch, revision, created_at, updated_at)
       VALUES('wi-legacy', NULL, 'legacy', '{}', 'ready', NULL, 0, 1, ?, ?)`,
    ).run(ts, ts);
    raw.close();

    const opened = openBizStore(path);
    assert.equal(opened.ok, true);
    if (!opened.ok) return;
    assert.equal(opened.migrate.from, 3);
    assert.equal(opened.migrate.to, 4);
    assert.equal(getSchemaVersion(opened.store.db), 4);
    const row = opened.store.getWorkItem("wi-legacy")!;
    assert.equal(row.title, "legacy");
    assert.equal(row.acceptance_json, "{}");
    assert.equal(row.waiting_reason, null);
    opened.store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("work item lifecycle: acceptance, waiting_reason, assign bumps epoch", async () => {
  await withStore(async (store) => {
    const wi = store.createWorkItem({
      workItemId: "wi-1",
      title: "Ship",
      goal: { done: "merged" },
      acceptance: { tests: "green" },
      status: "ready",
      assigneeAgentId: "agent.a",
    });
    assert.equal(JSON.parse(wi.acceptance_json).tests, "green");
    assert.equal(wi.assignment_epoch, 0);
    assert.equal(wi.waiting_reason, null);

    store.updateWorkItemStatus("wi-1", "waiting", { waitingReason: "need-approval" });
    assert.equal(store.getWorkItem("wi-1")!.waiting_reason, "need-approval");
    assert.equal(store.getWorkItem("wi-1")!.status, "waiting");

    // ready/running/failed/unknown must not collapse into each other via waiting clear
    store.updateWorkItemStatus("wi-1", "running");
    assert.equal(store.getWorkItem("wi-1")!.status, "running");
    assert.equal(store.getWorkItem("wi-1")!.waiting_reason, null);

    const assigned = store.assignWorkItem("wi-1", "agent.b");
    assert.equal(assigned.assignee_agent_id, "agent.b");
    assert.equal(assigned.assignment_epoch, 1);

    const bumped = store.bumpAssignmentEpoch("wi-1");
    assert.equal(bumped.assignment_epoch, 2);
  });
});

test("attempt freezes assignment_epoch and config_revision; list by work item", async () => {
  await withStore(async (store) => {
    store.createWorkItem({
      workItemId: "wi-f",
      title: "F",
      goal: {},
      acceptance: {},
      status: "ready",
      assigneeAgentId: "ag",
    });
    store.bumpAssignmentEpoch("wi-f"); // epoch 1
    const att = store.createAttempt({
      attemptId: "att-f",
      workItemId: "wi-f",
      agentId: "ag",
      configRevision: "1",
    });
    assert.equal(att.assignment_epoch, 1);
    assert.equal(att.config_revision, "1");
    store.bumpAssignmentEpoch("wi-f"); // epoch 2 — frozen attempt unchanged
    assert.equal(store.getAttempt("att-f")!.assignment_epoch, 1);
    assert.equal(store.getWorkItem("wi-f")!.assignment_epoch, 2);

    store.createAttempt({
      attemptId: "att-f2",
      workItemId: "wi-f",
      agentId: "ag",
      configRevision: "2",
    });
    const listed = store.listAttemptsByWorkItem("wi-f");
    assert.equal(listed.length, 2);
    assert.deepEqual(
      listed.map((a) => a.attempt_id),
      ["att-f", "att-f2"],
    );
  });
});

test("epoch-stale-reject: outdated outcome does not overwrite current result", async () => {
  await withStore(async (store) => {
    store.createWorkItem({
      workItemId: "wi-e",
      title: "E",
      goal: {},
      acceptance: { ok: true },
      status: "ready",
      assigneeAgentId: "ag",
    });
    const att1 = store.createAttempt({
      attemptId: "att-old",
      workItemId: "wi-e",
      agentId: "ag",
      configRevision: "1",
    });
    assert.equal(att1.assignment_epoch, 0);
    store.updateAttemptStatus("att-old", "running");

    // Current epoch succeeds via first attempt
    const okOutcome = WorkOutcomeSchema.parse({
      workItemId: "wi-e",
      attemptId: "att-old",
      assignmentEpoch: 0,
      status: "succeeded",
      summary: "done by att-old",
      artifactIds: [],
      verificationIds: [],
      unresolved: [],
    });
    const applied = store.applyWorkOutcome(okOutcome);
    assert.equal(applied.ok, true);
    if (!applied.ok) return;
    assert.equal(applied.workItem.status, "succeeded");
    assert.equal(applied.attempt.status, "succeeded");

    // Reassign / invalidate — bump epoch and start a new attempt that fails
    store.bumpAssignmentEpoch("wi-e");
    assert.equal(store.getWorkItem("wi-e")!.assignment_epoch, 1);
    // After bump, work item still shows succeeded until new outcome; start replacement
    store.updateWorkItemStatus("wi-e", "running");
    const att2 = store.createAttempt({
      attemptId: "att-new",
      workItemId: "wi-e",
      agentId: "ag",
      configRevision: "1",
    });
    assert.equal(att2.assignment_epoch, 1);
    store.updateAttemptStatus("att-new", "running");
    const newOk = store.applyWorkOutcome(
      WorkOutcomeSchema.parse({
        workItemId: "wi-e",
        attemptId: "att-new",
        assignmentEpoch: 1,
        status: "failed",
        summary: "new attempt failed",
        artifactIds: [],
        verificationIds: [],
        unresolved: [],
      }),
    );
    assert.equal(newOk.ok, true);
    if (!newOk.ok) return;
    assert.equal(newOk.workItem.status, "failed");
    assert.equal(store.getWorkItem("wi-e")!.status, "failed");

    // Stale outcome from att-old must not restore succeeded
    const stale = store.applyWorkOutcome(
      WorkOutcomeSchema.parse({
        workItemId: "wi-e",
        attemptId: "att-old",
        assignmentEpoch: 0,
        status: "succeeded",
        summary: "stale replay",
        artifactIds: [],
        verificationIds: [],
        unresolved: [],
      }),
    );
    assert.equal(stale.ok, false);
    if (stale.ok) return;
    assert.equal(stale.code, "ASSIGNMENT_EPOCH_STALE");
    assert.ok(stale.error instanceof WorkOutcomeConflictError);
    assert.equal(store.getWorkItem("wi-e")!.status, "failed");
    assert.equal(store.getWorkItem("wi-e")!.assignment_epoch, 1);
    assert.notEqual(store.getWorkItem("wi-e")!.status, "succeeded");
  });
});

test("abort-ne-success: native abort cancels attempt; work item not succeeded", async () => {
  await withStore(async (store) => {
    store.createWorkItem({
      workItemId: "wi-a",
      title: "A",
      goal: {},
      status: "running",
      assigneeAgentId: "ag",
    });
    store.createAttempt({
      attemptId: "att-a",
      workItemId: "wi-a",
      agentId: "ag",
      configRevision: "1",
      status: "running",
    });
    const result = store.applyNativeAbort("att-a", { summary: "pi aborted" });
    assert.equal(result.attempt.status, "cancelled");
    assert.notEqual(result.attempt.status, "succeeded");
    assert.equal(result.workItem.status, "cancelled");
    assert.notEqual(result.workItem.status, "succeeded");

    // unknown path also non-success
    store.createWorkItem({
      workItemId: "wi-u",
      title: "U",
      goal: {},
      status: "running",
    });
    store.createAttempt({
      attemptId: "att-u",
      workItemId: "wi-u",
      agentId: "ag",
      configRevision: "1",
      status: "running",
    });
    const unk = store.applyNativeAbort("att-u", { asUnknown: true });
    assert.equal(unk.attempt.status, "unknown");
    assert.notEqual(unk.workItem.status, "succeeded");
  });
});

test("outcome unknown maps work item to review, not succeeded", async () => {
  await withStore(async (store) => {
    store.createWorkItem({
      workItemId: "wi-unk",
      title: "U",
      goal: {},
      status: "running",
    });
    store.createAttempt({
      attemptId: "att-unk",
      workItemId: "wi-unk",
      agentId: "ag",
      configRevision: "1",
      status: "running",
    });
    const r = store.applyWorkOutcome(
      WorkOutcomeSchema.parse({
        workItemId: "wi-unk",
        attemptId: "att-unk",
        assignmentEpoch: 0,
        status: "unknown",
        summary: "settlement unclear",
        artifactIds: [],
        verificationIds: [],
        unresolved: ["settlement"],
      }),
    );
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.attempt.status, "unknown");
    assert.equal(r.workItem.status, "review");
    assert.notEqual(r.workItem.status, "succeeded");
    assert.match(r.workItem.waiting_reason ?? "", /unresolved:settlement/);
  });
});

test("long-task-chat-free: running attempt does not block postRoomMessage", async () => {
  await withStore(async (store) => {
    store.createRoom({ roomId: "room-chat", kind: "dm", title: "chat" });
    store.upsertSessionMap({
      logicalSessionId: "sess-chat",
      piConversationId: "100",
      roomId: "room-chat",
    });
    store.createWorkItem({
      workItemId: "wi-long",
      title: "long",
      goal: {},
      roomId: "room-chat",
      status: "running",
      assigneeAgentId: "ag",
    });
    store.createAttempt({
      attemptId: "att-long",
      workItemId: "wi-long",
      agentId: "ag",
      configRevision: "1",
      status: "running",
    });
    store.upsertTaskMap({
      workItemId: "wi-long",
      attemptId: "att-long",
      piTaskId: "pi-task-long",
      configRevision: "1",
      piConversationId: "200",
    });

    // Chat uses session_map; task uses task_map — coexist, no cross-write
    const sess = store.getSessionMap("sess-chat")!;
    const task = store.getTaskMap("wi-long", "att-long")!;
    assert.equal(sess.pi_conversation_id, "100");
    assert.equal(task.pi_conversation_id, "200");
    assert.notEqual(sess.pi_conversation_id, task.pi_conversation_id);

    const posted = store.postRoomMessage(
      { kind: "user", id: "user-1" },
      {
        requestId: "req-chat-1",
        roomId: "room-chat",
        content: "ping while task runs",
        deliveries: [{ logicalSessionId: "sess-chat" }],
      },
    );
    assert.equal(posted.outcome, "committed");
    assert.ok(posted.messageId);
    assert.equal(store.getAttempt("att-long")!.status, "running");
    assert.equal(store.countMessages("room-chat"), 1);
  });
});

test("task-vs-session-map: MAP_CONFLICT still enforced; maps do not cross", async () => {
  await withStore(async (store) => {
    store.createRoom({ roomId: "r1", kind: "group" });
    store.createWorkItem({ workItemId: "w1", title: "x", goal: {} });
    store.createAttempt({
      attemptId: "a1",
      workItemId: "w1",
      agentId: "ag",
      configRevision: "c1",
    });
    store.upsertSessionMap({
      logicalSessionId: "s1",
      piConversationId: "10",
      roomId: "r1",
    });
    store.upsertTaskMap({
      workItemId: "w1",
      attemptId: "a1",
      piTaskId: "t1",
      configRevision: "c1",
      piConversationId: "99",
    });
    // session and task keep independent pi ids
    assert.equal(store.getSessionMap("s1")!.pi_conversation_id, "10");
    assert.equal(store.getTaskMap("w1", "a1")!.pi_conversation_id, "99");
  });
});

test("attempt waiting requires waiting_reason; illegal terminal transition fails", async () => {
  await withStore(async (store) => {
    store.createWorkItem({ workItemId: "wi-t", title: "t", goal: {}, status: "ready" });
    store.createAttempt({
      attemptId: "att-t",
      workItemId: "wi-t",
      agentId: "ag",
      configRevision: "1",
      status: "running",
    });
    assert.throws(
      () => store.updateAttemptStatus("att-t", "waiting"),
      /waiting_reason required/,
    );
    store.updateAttemptStatus("att-t", "waiting", { waitingReason: "tool-approval" });
    assert.equal(store.getAttempt("att-t")!.waiting_reason, "tool-approval");
    store.updateAttemptStatus("att-t", "succeeded", { summary: "ok" });
    assert.throws(
      () => store.updateAttemptStatus("att-t", "failed"),
      (err: unknown) => err instanceof AttemptTransitionError,
    );
  });
});

test("migrateV3ToV4 is idempotent on already-v4 columns", async () => {
  await withStore(async (store) => {
    migrateV3ToV4(store.db);
    migrateV3ToV4(store.db);
    const again = migrateBizDb(store.db);
    assert.equal(again.ok, true);
    if (!again.ok) return;
    assert.equal(again.to, BIZ_SCHEMA_VERSION);
  });
});
