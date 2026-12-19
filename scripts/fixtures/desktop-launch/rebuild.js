// Run from the repository root with Node: node scripts/fixtures/desktop-launch/rebuild.js
// Synthesize the two histories from scratch. Only production migrations create the release schema.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { profileDatabaseIncompatibility } from "../../../apps/server/src/platform/sqlite/releaseDatabaseFormat.ts";
import { createJourneyDatabase } from "../../../apps/server/test/testkit/sqlite/journeyDatabase.ts";

const at = "2026-10-27T10:00:00.000Z";
const projectId = "launch-check-project";
const histories = [
  {
    id: "launch-check-other",
    title: "Second thread",
    messages: ["A second thread so the sidebar has a list."],
  },
  {
    id: "launch-check-thread",
    title: "Release thread",
    messages: ["A local release smoke check.", "The release opens and shows this thread."],
  },
];

function populate(path) {
  using db = new NodeSqlite.DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; BEGIN");
  db.prepare(
    `INSERT INTO projection_projects
       (project_id, title, workspace_root, scripts_json, created_at, updated_at)
     VALUES (?, 'Launch Check', 'release-smoke-workspace', '[]', ?, ?)`,
  ).run(projectId, at, at);
  const event = db.prepare(
    `INSERT INTO exodus_domain_events
       (sequence, event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
        actor_kind, payload_json, metadata_json, application_event_version)
     VALUES (?, ?, 'thread', ?, ?, ?, ?, 'server', ?, '{}', 2)`,
  );
  let sequence = 0;
  for (const { id, title, messages } of histories) {
    let version = 0;
    function record(type, payload) {
      const json = JSON.stringify(payload);
      sequence++;
      event.run(sequence, `release-smoke:event:${sequence}`, id, version++, type, at, json);
      return json;
    }
    const thread = record("thread.created", {
      createdBy: "system",
      creationSource: "server",
      id,
      projectId,
      title,
      providerInstanceId: "pi",
      modelSelection: { instanceId: "pi", model: "release-fixture" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
      forkedFrom: null,
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    });
    db.prepare(
      `INSERT INTO orchestration_v2_projection_threads
         (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json, provider_instance_id)
       VALUES (?, ?, ?, 'pi', 'approval-required', 'default', ?, ?, ?, 'pi')`,
    ).run(id, projectId, title, at, at, thread);
    for (const [index, text] of messages.entries()) {
      const user = index === 0;
      const role = user ? "user" : "assistant";
      const messageId = `${id}:${role}`;
      const itemId = `release-smoke:item:${messageId}`;
      const ordinal = index + 1;
      const message = record("message.updated", {
        createdBy: user ? "user" : "agent",
        creationSource: "server",
        id: messageId,
        threadId: id,
        runId: null,
        nodeId: null,
        role,
        text,
        attachments: [],
        streaming: false,
        createdAt: at,
        updatedAt: at,
      });
      db.prepare(
        `INSERT INTO exodus_messages
           (message_id, thread_id, role, streaming, created_at, updated_at, payload_json, search_text)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?)`,
      ).run(messageId, id, role, at, at, message, text);
      const type = `${role}_message`;
      const item = record("turn-item.updated", {
        id: itemId,
        threadId: id,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        ...(user ? { createdBy: "user", creationSource: "server" } : {}),
        type,
        messageId,
        ...(user ? { inputIntent: "turn_start" } : {}),
        text,
        attachments: [],
        ...(user ? {} : { streaming: false }),
      });
      db.prepare(
        `INSERT INTO orchestration_v2_projection_turn_items
           (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
         VALUES (?, ?, ?, ?, 'completed', ?, ?)`,
      ).run(itemId, id, ordinal, type, at, item);
    }
  }
  NodeAssert.strictEqual(sequence, 8);
  const metadata = db.prepare(
    `UPDATE orchestration_v2_projection_metadata SET schema_version=2, last_sequence=?, updated_at=?
     WHERE projection_name='thread-projections'`,
  );
  NodeAssert.strictEqual(metadata.run(sequence, at).changes, 1);
  NodeAssert.deepStrictEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  db.exec("COMMIT");
}

const dir = NodeFS.mkdtempSync(NodePath.join(import.meta.dirname, ".rebuild-"));
try {
  const path = NodePath.join(dir, "statev2.sqlite");
  await createJourneyDatabase(path);
  populate(path);
  NodeAssert.strictEqual(profileDatabaseIncompatibility(path, true), undefined);
  NodeFS.renameSync(path, NodePath.join(import.meta.dirname, "statev2.sqlite"));
} finally {
  NodeFS.rmSync(dir, { recursive: true, force: true });
}
