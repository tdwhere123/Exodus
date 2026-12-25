import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { layer as personaLayer } from "../../testkit/persona/personaRuntime.testkit.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";
import { assert, it } from "@effect/vitest";
import { ToolId, type ExecutionAppThread } from "@exodus/contracts/execution";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  EventId,
  RequestId,
  Revision,
  RunId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { GrantBotProjectCommand } from "@exodus/contracts/access";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../../../src/execution/commit/EventSink.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as ProjectionStore from "../../../src/execution/projection/ProjectionStore.ts";
import { grantBotProject } from "../../../src/access/project-grants/ProjectGrants.ts";
import { readEditorGrantRevision } from "../../../src/execution/context/editorDisclosure.ts";
import { isRestartBlocked } from "../../../src/execution/recovery/startupBarriers.ts";
import {
  botId,
  grantProject,
  insertBot,
  layer,
  projectA,
  revokeProject,
  seedMainBot,
  seedWorker,
  mainCaller,
  workerCaller,
  threadId,
} from "../session/Authorization.testkit.ts";

const readGrant = Effect.fn("ProjectGrantsTest.readGrant")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly status: string;
    readonly revision: number;
  }>`
    SELECT status, revision FROM exodus_bot_project_grants
    WHERE bot_id = ${botId} AND project_id = ${projectA}
  `;
  return row;
});

const readBinding = Effect.fn("ProjectGrantsTest.readBinding")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly status: string;
    readonly invalidationReason: string | null;
    readonly version: number;
  }>`
    SELECT status, invalidation_reason AS invalidationReason, version
    FROM exodus_execution_bindings WHERE bot_id = ${botId} AND project_id = ${projectA}
  `;
  return row;
});

it.effect(
  "grants a project, revokes it with dependent bindings, and re-grants a new revision",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      const events = yield* EventStore.OrchestrationEventStore;
      const granted = yield* grantProject("request:grant");
      assert.equal(granted.outcome.kind, "success");
      assert.deepEqual(yield* readGrant(), { status: "active", revision: 1 });
      assert.deepEqual(yield* readBinding(), {
        status: "valid",
        invalidationReason: null,
        version: 1,
      });

      const revoked = yield* revokeProject("request:revoke");
      assert.equal(revoked.outcome.kind, "success");
      assert.deepEqual(yield* readGrant(), { status: "revoked", revision: 2 });
      assert.deepEqual(yield* readBinding(), {
        status: "invalidated",
        invalidationReason: "grant_revoked",
        version: 2,
      });

      const restored = yield* grantProject("request:regrant", { expectedVersion: 2 });
      assert.equal(restored.outcome.kind, "success");
      assert.deepEqual(yield* readGrant(), { status: "active", revision: 3 });
      assert.deepEqual(yield* readBinding(), {
        status: "invalidated",
        invalidationReason: "grant_revoked",
        version: 2,
      });

      const page = yield* events.readExodusEventsPage({
        afterSequence: 0,
        throughSequence: yield* events.latestExodusSequence,
        limit: 20,
      });
      const entities = page.map(({ event }) =>
        event.change.kind === "upsert"
          ? event.change.entity.entity
          : event.change.kind === "remove"
            ? event.change.key.entity
            : event.change.scope,
      );
      assert.deepEqual(entities, ["grant", "grant", "binding", "grant"]);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "editor revision and restart checks observe revocation in the caller transaction and its rollback",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      assert.isUndefined(yield* readEditorGrantRevision(botId, projectA));
      assert.isFalse(yield* isRestartBlocked(threadId));
      yield* grantProject("request:grant");
      assert.equal(yield* readEditorGrantRevision(botId, projectA), 1);
      const result = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            // Leave the binding valid to isolate the durable grant barrier.
            yield* sql`UPDATE exodus_bot_project_grants SET status = 'revoked', revision = 2
        WHERE bot_id = ${botId} AND project_id = ${projectA}`;
            assert.isUndefined(yield* readEditorGrantRevision(botId, projectA));
            assert.isTrue(yield* isRestartBlocked(threadId));
            return yield* Effect.fail("rollback");
          }),
        )
        .pipe(Effect.flip);
      assert.equal(result, "rollback");
      assert.equal(yield* readEditorGrantRevision(botId, projectA), 1);
      assert.isFalse(yield* isRestartBlocked(threadId));
    }).pipe(Effect.provide(layer)),
);

const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);

it.effect("rejects a model-claimed grant at decode and a grant against a deleted bot", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    assert.throws(() =>
      decodeEnvelope({
        requestId: "request:model",
        expectedVersion: null,
        command: GrantBotProjectCommand,
        payload: {
          botId,
          projectId: projectA,
          reason: "Spoofed model claim",
          actor: { kind: "model" },
        },
      }),
    );
    assert.equal(yield* readGrant(), undefined);

    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_bots SET lifecycle = 'deleting', deletion_barrier_at = updated_at
      WHERE bot_id = ${botId}
    `;
    const blocked = yield* grantProject("request:deleted");
    assert.deepEqual(blocked.outcome, { kind: "error", error: { _tag: "target_invalidated" } });
  }).pipe(Effect.provide(layer)),
);

it.effect("conflicts on a stale grant revision and refuses a revoke of a missing grant", () =>
  Effect.gen(function* () {
    yield* insertBot(botId);
    const missing = yield* revokeProject("request:missing");
    assert.deepEqual(missing.outcome, { kind: "error", error: { _tag: "target_invalidated" } });

    yield* grantProject("request:first");
    const stale = yield* grantProject("request:stale", { expectedVersion: 9 });
    assert.equal(stale.outcome.kind, "error");
    if (stale.outcome.kind === "error") {
      assert.equal(stale.outcome.error._tag, "version_conflict");
    }
  }).pipe(Effect.provide(layer)),
);

const layerEventPersistence = EventSink.layer.pipe(
  Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
);
const layerWithThreadProjections = Layer.mergeAll(
  layer,
  layerEventPersistence.pipe(Layer.provide(layer)),
);

function makeThreadPayload(
  projectId: ProjectId,
  id: ThreadId,
  archivedAt: DateTime.Utc | null,
): ExecutionAppThread {
  const createdAt = DateTime.makeUnsafe("2026-11-20T00:00:00.000Z");
  const providerInstanceId = ProviderInstanceId.make("pi");
  return {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId,
    title: id,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    createdAt,
    updatedAt: archivedAt ?? createdAt,
    archivedAt,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

it.effect(
  "revoking project access via bot.project.revoke invalidates bindings while preserving active and archived project threads",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      const sql = yield* SqlClient.SqlClient;
      const eventSink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const archivedThreadId = ThreadId.make("thread:archived");
      const createdAt = DateTime.makeUnsafe("2026-11-20T00:00:00.000Z");
      const providerInstanceId = ProviderInstanceId.make("pi");

      yield* sql`
        INSERT INTO exodus_projects (
          project_id, title, workspace_root, default_model_selection_json,
          scripts_json, created_at, updated_at, deleted_at
        ) VALUES (
          ${projectA}, 'Granted Project', '/work/granted', NULL,
          '[]', '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z', NULL
        )
      `;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("evt:active:created"),
            type: "thread.created",
            threadId,
            providerInstanceId,
            occurredAt: createdAt,
            payload: makeThreadPayload(projectA, threadId, null),
          },
          {
            id: EventId.make("evt:archived:created"),
            type: "thread.created",
            threadId: archivedThreadId,
            providerInstanceId,
            occurredAt: createdAt,
            payload: makeThreadPayload(projectA, archivedThreadId, null),
          },
          {
            id: EventId.make("evt:archived:archived"),
            type: "thread.archived",
            threadId: archivedThreadId,
            providerInstanceId,
            occurredAt: createdAt,
            payload: makeThreadPayload(projectA, archivedThreadId, createdAt),
          },
        ],
      });

      const granted = yield* grantProject("request:grant-preserve");
      assert.equal(granted.outcome.kind, "success");
      assert.deepEqual(yield* readGrant(), { status: "active", revision: 1 });
      assert.deepEqual(yield* readBinding(), {
        status: "valid",
        invalidationReason: null,
        version: 1,
      });

      const revoked = yield* revokeProject("request:revoke-preserve");
      assert.equal(revoked.outcome.kind, "success");
      assert.deepEqual(yield* readGrant(), { status: "revoked", revision: 2 });
      assert.deepEqual(yield* readBinding(), {
        status: "invalidated",
        invalidationReason: "grant_revoked",
        version: 2,
      });

      const activeThread = yield* projections.getThreadProjection(threadId);
      assert.equal(activeThread.thread.projectId, projectA);
      assert.isNull(activeThread.thread.deletedAt);
      assert.isNull(activeThread.thread.archivedAt);

      const archivedThread = yield* projections.getThreadProjection(archivedThreadId);
      assert.equal(archivedThread.thread.projectId, projectA);
      assert.isNull(archivedThread.thread.deletedAt);
      assert.isNotNull(archivedThread.thread.archivedAt);

      const [projectRow] = yield* sql<{ readonly deletedAt: string | null }>`
        SELECT deleted_at AS deletedAt
        FROM exodus_projects
        WHERE project_id = ${projectA}
      `;
      assert.deepEqual(projectRow, { deletedAt: null });
    }).pipe(Effect.provide(layerWithThreadProjections)),
);

it.effect("rechecks both the Bot and running Worker after upgrade, downgrade and removal", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedWorker();
    const auth = yield* SourceAuthorization;
    const providerInstanceId = ProviderInstanceId.make("local-pi");
    const tools = ["read", "grep", "edit", "write", "bash", "mcp__exodus__ci_rerun"].map((name) =>
      ToolId.make(name),
    );
    const credentials = yield* Effect.forEach([mainCaller, workerCaller], (caller) =>
      Effect.gen(function* () {
        const runId = RunId.make("run-" + caller.kind);
        yield* seedExecutionRun({
          runId,
          caller,
          ordinal: 1,
          cwd: "/workspace/project",
          allowedToolIds: tools,
          modelSelection: { instanceId: providerInstanceId, model: "local/fixture", effort: "off" },
        });
        return {
          threadId: caller.threadId,
          providerInstanceId,
          execution: {
            runId,
            bindingId: caller.bindingId,
            bindingGeneration: caller.generation,
          },
        };
      }),
    );
    const allowed = Effect.forEach(credentials, (credential) =>
      auth.readAuthorizedToolIds(credential),
    );
    const readOnly = [ToolId.make("read"), ToolId.make("grep")];
    assert.deepEqual(yield* allowed, [undefined, undefined]);
    yield* grantProject("request:readonly");
    assert.deepEqual(yield* allowed, [readOnly, readOnly]);
    yield* grantProject("request:work", { access: "work", expectedVersion: 1 });
    assert.deepEqual(yield* allowed, [tools, tools]);
    yield* grantProject("request:downgrade", { access: "read", expectedVersion: 2 });
    assert.deepEqual(yield* allowed, [readOnly, readOnly]);
    yield* grantProject("request:stale-work", { access: "work", expectedVersion: 1 });
    assert.deepEqual(yield* allowed, [readOnly, readOnly]);
    yield* revokeProject("request:remove", { expectedVersion: 3 });
    assert.deepEqual(yield* allowed, [undefined, undefined]);
  }).pipe(Effect.provide(personaLayer)),
);

it.effect("defaults project grant access to read unless work is written", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    yield* insertBot(botId);
    const now = "2026-12-16T00:00:00.000Z";
    yield* sql`INSERT INTO exodus_bot_project_grants
      (bot_id, project_id, status, revision, created_at, updated_at) VALUES
      (${botId}, 'a', 'active', 2, ${now}, ${now}),
      (${botId}, 'b', 'revoked', 4, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_bot_project_grants
      (bot_id, project_id, status, revision, created_at, updated_at, access) VALUES
      (${botId}, 'c', 'active', 1, ${now}, ${now}, 'work')`;
    assert.deepEqual(
      yield* sql`SELECT project_id, status, revision, access FROM exodus_bot_project_grants ORDER BY project_id`,
      [
        { project_id: "a", status: "active", revision: 2, access: "read" },
        { project_id: "b", status: "revoked", revision: 4, access: "read" },
        { project_id: "c", status: "active", revision: 1, access: "work" },
      ],
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "preserves valid bindings on work -> read downgrade while live admission blocks write/edit/bash and revoke invalidates bindings",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedWorker();
      const sql = yield* SqlClient.SqlClient;
      const auth = yield* SourceAuthorization;
      const providerInstanceId = ProviderInstanceId.make("local-pi");
      const tools = ["read", "grep", "edit", "write", "bash"].map((name) => ToolId.make(name));
      const workerRunId = RunId.make("run-downgrade-worker");
      yield* seedExecutionRun({
        runId: workerRunId,
        caller: workerCaller,
        ordinal: 1,
        cwd: "/workspace/project",
        allowedToolIds: tools,
        modelSelection: { instanceId: providerInstanceId, model: "local/fixture", effort: "off" },
      });
      const workerCredential = {
        threadId: workerCaller.threadId,
        providerInstanceId,
        execution: {
          runId: workerRunId,
          bindingId: workerCaller.bindingId,
          bindingGeneration: workerCaller.generation,
        },
      };

      const initial = yield* grantBotProject({
        requestId: RequestId.make("req-grant-initial-read"),
        expectedVersion: null,
        command: GrantBotProjectCommand,
        payload: { botId, projectId: projectA, access: "read", reason: "initial read grant" },
      });
      assert.strictEqual(initial.value.access, "read");

      const upgraded = yield* grantBotProject({
        requestId: RequestId.make("req-grant-upgrade-work"),
        expectedVersion: Revision.make(initial.value.revision),
        command: GrantBotProjectCommand,
        payload: { botId, projectId: projectA, access: "work", reason: "upgrade to work" },
      });
      assert.strictEqual(upgraded.value.access, "work");
      assert.deepEqual(yield* auth.readAuthorizedToolIds(workerCredential), tools);

      const downgraded = yield* grantBotProject({
        requestId: RequestId.make("req-grant-downgrade-read"),
        expectedVersion: Revision.make(upgraded.value.revision),
        command: GrantBotProjectCommand,
        payload: { botId, projectId: projectA, access: "read", reason: "downgrade to read" },
      });
      assert.strictEqual(downgraded.value.access, "read");
      assert.strictEqual(
        downgraded.changes.some(
          (change) => change.kind === "upsert" && change.entity.entity === "binding",
        ),
        false,
      );

      const bindingsAfterDowngrade = yield* sql<{
        readonly bindingId: string;
        readonly status: string;
        readonly invalidationReason: string | null;
      }>`
        SELECT binding_id AS bindingId, status, invalidation_reason AS invalidationReason
        FROM exodus_execution_bindings
        WHERE binding_id IN (${mainCaller.bindingId}, ${workerCaller.bindingId})
        ORDER BY binding_id
      `;
      assert.deepEqual(
        bindingsAfterDowngrade.map((row) => ({
          status: row.status,
          reason: row.invalidationReason,
        })),
        [
          { status: "valid", reason: null },
          { status: "valid", reason: null },
        ],
      );

      // Live admission still allows read/grep while blocking write/edit/bash.
      const downgradedTools = yield* auth.readAuthorizedToolIds(workerCredential);
      assert.deepEqual(downgradedTools, [ToolId.make("read"), ToolId.make("grep")]);

      // Revoking the grant must still invalidate existing bindings.
      const revoked = yield* revokeProject("req-revoke-after-downgrade", {
        expectedVersion: downgraded.value.revision,
      });
      assert.strictEqual(revoked.outcome.kind, "success");
      const [afterRevoke] = yield* sql<{
        readonly status: string;
        readonly invalidationReason: string | null;
      }>`
        SELECT status, invalidation_reason AS invalidationReason
        FROM exodus_execution_bindings
        WHERE binding_id = ${workerCaller.bindingId}
      `;
      assert.strictEqual(afterRevoke?.status, "invalidated");
      assert.strictEqual(afterRevoke?.invalidationReason, "grant_revoked");
      assert.strictEqual(yield* auth.readAuthorizedToolIds(workerCredential), undefined);
    }).pipe(Effect.provide(personaLayer)),
);
