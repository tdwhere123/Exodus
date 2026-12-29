import { assert, it } from "@effect/vitest";
import { mainControlState } from "./mainControlState.testkit.ts";
import {
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import {
  MainStopRunCommand,
  MainEditQueuedItemCommand,
  MainPromoteQueuedItemToSteerCommand,
  MainCancelQueuedItemCommand,
} from "@exodus/contracts/conversation";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";
import { layer as personaLayer } from "../../testkit/persona/personaRuntime.testkit.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { BindingExecution } from "../../../src/execution/kernel/BindingExecution.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import * as Fixture from "../../access/session/Authorization.testkit.ts";
import { readReceipt } from "../../../src/protocol/command/UnifiedCommandReceiptStore.ts";
import { makeMainControlHandlers } from "../../../src/conversation/main/mainControl.ts";

it.effect(
  "rejects edits and either end of a promotion with message-bound permissions but permits cancellation",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* Fixture.seedMainBot();
      yield* Fixture.grantProject("queue-grant");
      const targetRunId = RunId.make("active");
      const queuedRunId = RunId.make("queued");
      const { botId, threadId } = Fixture;
      for (const [i, runId] of [targetRunId, queuedRunId].entries()) {
        yield* seedExecutionRun({
          runId,
          ordinal: i + 1,
          cwd: "/workspace",
          modelSelection: {
            instanceId: ProviderInstanceId.make("pi-unit"),
            model: "local/model-a",
            effort: "off",
          },
        });
      }
      yield* sql`UPDATE exodus_runs SET status='queued' WHERE run_id=${queuedRunId}`;
      const calls: string[] = [];
      const binding = yield* BindingExecution.pipe(
        Effect.provide(
          Layer.mock(BindingExecution)({
            readControlState: () =>
              Effect.succeed(
                mainControlState(
                  threadId,
                  Fixture.projectA,
                  null,
                  targetRunId,
                  RunAttemptId.make("attempt"),
                  queuedRunId,
                ),
              ),
            dispatchBindingControl: (command) =>
              Effect.sync(() => {
                calls.push(command.type);
              }),
          }),
        ),
      );
      const controls = makeMainControlHandlers({
        sql: Option.some(sql),
        admission: yield* CommandAdmission,
        bindingExecution: Option.some(binding),
      });
      const promote = (id: string) =>
        controls.promoteMainQueuedItemToSteer({
          command: MainPromoteQueuedItemToSteerCommand,
          requestId: RequestId.make(id),
          payload: { botId, queuedRunId, targetRunId, expectedRevision: 0 },
        });
      const edit = (id: string) =>
        controls.editMainQueuedItem({
          command: MainEditQueuedItemCommand,
          requestId: RequestId.make(id),
          payload: { botId, runId: queuedRunId, expectedRevision: 0, text: "changed" },
        });
      const active = yield* readExecutionSnapshot({ runId: targetRunId });
      const queued = yield* readExecutionSnapshot({ runId: queuedRunId });
      const assignPermission = (runId: RunId, permission: object) => {
        const original = runId === targetRunId ? active : queued;
        return sql`UPDATE exodus_execution_snapshots SET snapshot_json=${JSON.stringify({ ...original, ...permission })} WHERE run_id=${runId}`;
      };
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
        yield* assignPermission(targetRunId, permission);
        yield* assignPermission(queuedRunId, {});
        assert.equal(
          (yield* Effect.flip(promote(`target-protected-${index}`))).commandError._tag,
          "target_invalidated",
        );
        yield* assignPermission(targetRunId, {});
        yield* assignPermission(queuedRunId, permission);
        assert.equal(
          (yield* Effect.flip(promote(`source-protected-${index}`))).commandError._tag,
          "target_invalidated",
        );
        assert.equal(
          (yield* Effect.flip(edit(`edit-protected-${index}`))).commandError._tag,
          "target_invalidated",
        );
      }
      yield* controls.cancelMainQueuedItem({
        command: MainCancelQueuedItemCommand,
        requestId: RequestId.make("cancel-protected"),
        payload: { botId, runId: queuedRunId, expectedRevision: 0 },
      });
      assert.deepEqual(calls, ["queued-run.cancel"]);
    }).pipe(Effect.provide(personaLayer)),
);

it.effect("reserves a stop before native dispatch and recovers after a lost result", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const admission = yield* CommandAdmission;
    yield* Fixture.seedMainBot();
    yield* sql`
      INSERT INTO exodus_current_bindings
        (binding_id, conversation_id, bot_id, binding_kind, version, updated_at)
      SELECT binding_id, conversation_id, bot_id, kind, version, updated_at
      FROM exodus_execution_bindings WHERE thread_id = ${Fixture.threadId}
    `;
    const runId = RunId.make("main-stop-reservation-run");
    const expectedVersion = RunAttemptId.make("main-stop-reservation-attempt");
    const envelope = {
      requestId: RequestId.make("main-stop-reservation"),
      command: MainStopRunCommand,
      payload: { botId: Fixture.botId, runId, expectedVersion, reason: "Pause" },
    } as const;
    let nativeCalls = 0;
    const bindingExecution = yield* BindingExecution.pipe(
      Effect.provide(
        Layer.mock(BindingExecution)({
          readControlState: (threadId) =>
            Effect.succeed(
              mainControlState(threadId, Fixture.projectA, null, runId, expectedVersion),
            ),
          dispatchBindingControl: (command) =>
            Effect.gen(function* () {
              nativeCalls += 1;
              assert(command.type === "run.interrupt");
              assert.equal(command.threadId, Fixture.threadId);
              const pending = yield* readReceipt(sql, envelope.requestId);
              assert.deepEqual(pending?.receipt.outcome, {
                kind: "error",
                error: { _tag: "unknown_outcome", requestId: envelope.requestId },
              });
              const [reservation] = yield* sql<{ native: string; target: string }>`
                SELECT json_extract(native_commands_json, '$[0].commandId') AS native,
                  json_extract(outcome_json, '$.nativeControlIntent.command.runId') AS target
                FROM exodus_command_receipts WHERE request_id = ${envelope.requestId}
              `.pipe(Effect.orDie);
              assert.equal(reservation?.native, command.commandId);
              assert.equal(reservation?.target, runId);
              yield* sql`
                INSERT INTO exodus_command_receipts
                  (command_id, aggregate_kind, aggregate_id, command_type, accepted_at,
                    result_sequence, status)
                VALUES (${command.commandId}, 'thread', ${Fixture.threadId}, 'run.interrupt',
                  '2026-11-20T00:00:00.000Z', 1, 'accepted')
              `.pipe(Effect.orDie);
              return yield* Effect.die("response lost after native commit");
            }).pipe(Effect.orDie),
        }),
      ),
    );
    const controls = makeMainControlHandlers({
      sql: Option.some(sql),
      admission,
      bindingExecution: Option.some(bindingExecution),
    });
    const interrupted = yield* controls.stopMainRun(envelope).pipe(Effect.exit);
    assert.equal(interrupted._tag, "Failure");
    assert.equal(nativeCalls, 1);
    const pending = yield* readReceipt(sql, envelope.requestId);
    assert.equal(pending?.receipt.outcome.kind, "error");
    const conflict = yield* controls
      .stopMainRun({
        ...envelope,
        payload: { ...envelope.payload, reason: "Different request" },
      })
      .pipe(Effect.flip);
    assert.equal(conflict.commandError._tag, "request_conflict");
    const recovered = yield* controls.stopMainRun(envelope);
    assert.equal(recovered.receipt.receiptId, pending?.receipt.receiptId);
    assert.equal(recovered.result.runId, runId);
    assert.equal(recovered.result.threadId, Fixture.threadId);
    assert.deepEqual(yield* controls.stopMainRun(envelope), recovered);
    assert.equal(nativeCalls, 1);
  }).pipe(Effect.provide(Fixture.layer)),
);
