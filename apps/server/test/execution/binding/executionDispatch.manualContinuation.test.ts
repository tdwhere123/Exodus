import { assert, describe, it } from "@effect/vitest";
import { ExecutionSnapshot, ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  CommandId,
  MessageId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { prepareExecutionDispatch } from "../../../src/execution/binding/executionDispatch.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import {
  botId,
  projectA,
  roomCaller,
  roomId,
  seedMainBot,
  seedMountedRoomMember,
  threadId,
  otherThreadId,
} from "../../access/session/Authorization.testkit.ts";

const decodeSnapshot = Schema.decodeUnknownSync(ExecutionSnapshot);
const failedRunId = RunId.make("run:failed-500");

const denyProtectedAuthorization = {
  authorizeExecution: () =>
    Effect.succeed({ decision: "deny" as const, reason: "binding_invalidated" as const }),
} as unknown as Parameters<typeof prepareExecutionDispatch>[2];

const retryCommand = (overrides?: {
  readonly commandId?: CommandId;
  readonly threadId?: ThreadId;
  readonly manualContinuationOfRunId?: RunId | undefined;
}) => ({
  type: "message.dispatch" as const,
  createdBy: "user" as const,
  creationSource: "web" as const,
  commandId: overrides?.commandId ?? CommandId.make("cmd:retry-1"),
  threadId: overrides?.threadId ?? threadId,
  messageId: MessageId.make("msg:retry-1"),
  text: "",
  attachments: [] as const,
  ...(overrides && "manualContinuationOfRunId" in overrides
    ? overrides.manualContinuationOfRunId === undefined
      ? {}
      : { manualContinuationOfRunId: overrides.manualContinuationOfRunId }
    : { manualContinuationOfRunId: failedRunId }),
  dispatchMode: { type: "start_immediately" as const },
});

const seedFailedRun = Effect.fn("ManualContinuationTest.seedFailedRun")(function* (
  target: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* seedMainBot();
  if (target === roomCaller.threadId) yield* seedMountedRoomMember();
  yield* sql`
    INSERT INTO exodus_threads (thread_id, payload_json)
    VALUES (
      ${target},
      ${JSON.stringify({
        id: target,
        projectId: projectA,
        title: "Protected thread",
        providerInstanceId: "pi",
        modelSelection: { instanceId: "pi", model: "openai/gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        createdAt: "2026-12-23T00:00:00.000Z",
        updatedAt: "2026-12-23T00:00:00.000Z",
        archivedAt: null,
        deletedAt: null,
      })}
    )
  `;
  yield* sql`
    INSERT INTO exodus_bot_project_grants (
      bot_id, project_id, status, revision, created_at, updated_at, access
    ) VALUES (
      ${botId}, ${projectA}, 'active', 1,
      '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z', 'work'
    )
  `;
  const [binding] = yield* sql<{
    readonly bindingId: string;
    readonly conversationId: string;
    readonly projectId: string | null;
  }>`
    SELECT binding_id AS bindingId, conversation_id AS conversationId, project_id AS projectId
    FROM exodus_execution_bindings
    WHERE thread_id = ${target}
  `;
  assert.isDefined(binding);
  const sourceSnapshot = decodeSnapshot({
    snapshotId: "snapshot:source-failed-run",
    bindingId: binding!.bindingId,
    bindingGeneration: 1,
    conversationId: binding!.conversationId,
    projectId: binding!.projectId,
    t3ThreadId: target,
    modelSelection: {
      instanceId: ProviderInstanceId.make("pi"),
      model: "openai/gpt-5.4",
      effort: "high",
    },
    allowedToolIds: ["read"],
    toolPolicyRevision: 1,
    allowedSkillIds: [],
    workspaceIdentity: {
      cwd: "/tmp/projA",
      cwdSource: "projectRoot",
      trackedRoots: ["/tmp/projA"],
      extraRoots: [],
    },
    personaVersionRefs: {
      publicBaselineVersion: null,
      aboutMeVersion: null,
      selfAgreementVersion: null,
      selfHabitsVersion: null,
    },
    createdAt: "2026-12-23T00:00:00.000Z",
  });
  yield* sql`
    INSERT INTO exodus_execution_snapshots (snapshot_id, run_id, snapshot_json)
    VALUES (${sourceSnapshot.snapshotId}, ${failedRunId}, ${JSON.stringify(sourceSnapshot)})
  `;
  return sourceSnapshot;
});
const seedProtectedFailedRunSnapshot = seedFailedRun(threadId);

const runWithDb = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(SqlitePersistence.layerMemory));

describe("prepareExecutionDispatch manual continuation", () => {
  it.effect("refuses a Room retry after unmount even when the Bot keeps project access", () =>
    runWithDb(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedFailedRun(roomCaller.threadId);
        const retry = (id: string) =>
          prepareExecutionDispatch(
            retryCommand({ commandId: CommandId.make(id), threadId: roomCaller.threadId }),
            sql,
            denyProtectedAuthorization,
          );
        assert.isDefined((yield* retry("room-mounted")).snapshotId);
        yield* sql`UPDATE exodus_rooms SET project_id = NULL, revision = 2 WHERE room_id = ${roomId}`;
        assert.equal(
          yield* retry("room-unmounted").pipe(Effect.flip),
          "The failed execution is no longer valid for manual retry.",
        );
      }),
    ),
  );

  it.effect("does not clone a message-specific permission into a manual continuation", () =>
    runWithDb(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const source = yield* seedProtectedFailedRunSnapshot;
        for (const [index, permission] of [
          { documentDraft: true as const },
          {
            publicFeedRequest: {
              botId,
              messageId: "original",
              feedUrl: "https://example.org/feed",
              grantRevision: 2,
            },
          },
          {
            editorDisclosure: {
              botId,
              messageId: "original",
              grantRevision: null,
              target: {
                documentId: "private",
                ownerBotId: botId,
                selection: { from: 0, to: 2 },
                revision: { digest: "a".repeat(64), mtimeNs: "123", byteSize: 64 },
                includeName: false,
                diagnostics: false,
              },
            },
          },
        ].entries()) {
          const original = decodeSnapshot({ ...source, ...permission });
          yield* sql`UPDATE exodus_execution_snapshots SET snapshot_json=${JSON.stringify(original)} WHERE run_id=${failedRunId}`;
          const error = yield* Effect.flip(
            prepareExecutionDispatch(
              retryCommand({ commandId: CommandId.make(`cmd:retry-bound-${index}`) }),
              sql,
              denyProtectedAuthorization,
            ),
          );
          assert.equal(error, "The failed execution cannot be retried by this dispatch.");
          const still = yield* readExecutionSnapshot({ runId: failedRunId });
          assert.deepEqual(still, original);
          assert.lengthOf(yield* sql`SELECT snapshot_id FROM exodus_execution_snapshots`, 1);
        }
      }),
    ),
  );

  it.effect("freezes a fresh snapshot from the failed source run on a protected thread", () =>
    runWithDb(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const source = yield* seedProtectedFailedRunSnapshot;
        const result = yield* prepareExecutionDispatch(
          retryCommand(),
          sql,
          denyProtectedAuthorization,
        );
        assert.equal(result.snapshotId, ExecutionSnapshotId.make("snapshot:cmd:retry-1"));
        assert.equal(result.command.type, "message.dispatch");
        if (result.command.type === "message.dispatch") {
          assert.equal(result.command.modelSelection?.instanceId, source.modelSelection.instanceId);
          assert.equal(result.command.modelSelection?.model, source.modelSelection.model);
        }
        const persisted = yield* readExecutionSnapshot({ snapshotId: result.snapshotId! });
        assert.isDefined(persisted);
        assert.equal(persisted?.bindingId, source.bindingId);
        assert.equal(persisted?.t3ThreadId, threadId);
      }),
    ),
  );

  it.effect(
    "still rejects a protected dispatch without manualContinuationOfRunId or frozen snapshot",
    () =>
      runWithDb(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* seedProtectedFailedRunSnapshot;
          const error = yield* prepareExecutionDispatch(
            retryCommand({ manualContinuationOfRunId: undefined }),
            sql,
            denyProtectedAuthorization,
          ).pipe(Effect.flip);
          assert.equal(
            error,
            "Protected execution requires a frozen snapshot or its live steering Run.",
          );
        }),
      ),
  );

  it.effect("fails closed when the binding is invalidated or the project grant is revoked", () =>
    runWithDb(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedProtectedFailedRunSnapshot;

        yield* sql`
        UPDATE exodus_bot_project_grants
        SET status = 'revoked'
        WHERE bot_id = ${botId} AND project_id = ${projectA}
      `;
        const grantErr = yield* prepareExecutionDispatch(
          retryCommand({ commandId: CommandId.make("cmd:retry-revoked-grant") }),
          sql,
          denyProtectedAuthorization,
        ).pipe(Effect.flip);
        assert.equal(grantErr, "The failed execution is no longer valid for manual retry.");

        yield* sql`
        UPDATE exodus_bot_project_grants
        SET status = 'active'
        WHERE bot_id = ${botId} AND project_id = ${projectA}
      `;
        yield* sql`
        UPDATE exodus_execution_bindings
        SET status = 'invalidated', invalidation_reason = 'project_switched'
        WHERE thread_id = ${threadId}
      `;
        const bindingErr = yield* prepareExecutionDispatch(
          retryCommand({ commandId: CommandId.make("cmd:retry-invalid-binding") }),
          sql,
          denyProtectedAuthorization,
        ).pipe(Effect.flip);
        assert.equal(bindingErr, "The failed execution is no longer valid for manual retry.");
      }),
    ),
  );

  it.effect("fails closed when manualContinuationOfRunId belongs to another thread", () =>
    runWithDb(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedProtectedFailedRunSnapshot;
        const error = yield* prepareExecutionDispatch(
          retryCommand({
            commandId: CommandId.make("cmd:retry-other-thread"),
            threadId: otherThreadId,
          }),
          sql,
          denyProtectedAuthorization,
        ).pipe(Effect.flip);
        assert.equal(error, "The failed execution cannot be retried by this dispatch.");
      }),
    ),
  );
});
