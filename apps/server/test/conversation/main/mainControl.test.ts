import { assert, it } from "@effect/vitest";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import { RunAttemptId, RunId, RequestId } from "@exodus/contracts/protocol/identity";
import { MainStopRunCommand } from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { ThreadManagementService } from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import * as Fixture from "../../access/session/Authorization.testkit.ts";
import { readReceipt } from "../../../src/protocol/command/CommandReceipts.ts";
import { makeMainControlHandlers } from "../../../src/conversation/main/mainControl.ts";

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
    const threadManagement = yield* ThreadManagementService.pipe(
      Effect.provide(
        Layer.mock(ThreadManagementService)({
          getThreadProjection: () =>
            Effect.succeed({
              runs: [{ id: runId, activeAttemptId: expectedVersion }],
              attempts: [],
            } as unknown as OrchestrationV2ThreadProjection),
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
                INSERT INTO orchestration_command_receipts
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
      threadManagement: Option.some(threadManagement),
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
