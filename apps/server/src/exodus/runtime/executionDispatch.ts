import type { CommandId, OrchestrationV2ServerCommand, RunId } from "@exodus/contracts";
import { ExecutionSnapshotId } from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { DispatchExecutionSnapshot, readExecutionSnapshot } from "./executionSnapshots.ts";
import { executionDispatchSelection } from "./executionStart.ts";

export const ReturnUnreadSteer = Context.Reference<
  { readonly runId: RunId; readonly interruptCommandId: CommandId | undefined } | undefined
>("@exodus/server/exodus/runtime/ReturnUnreadSteer", { defaultValue: () => undefined });

const freezeReturnedSteer = Effect.fn("ExodusExecution.freezeReturnedSteer")(function* (
  sql: SqlClient.SqlClient,
  command: Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>,
  runId: RunId,
) {
  const snapshot = yield* readExecutionSnapshot({ runId }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  if (snapshot === undefined) return undefined;
  if (
    snapshot.t3ThreadId !== command.threadId ||
    command.steerFollowUpOfRunId !== runId ||
    command.dispatchMode.type !== "queue_after_active"
  ) {
    return yield* Effect.fail("The stopped execution cannot be used by this steer return.");
  }
  const snapshotId = ExecutionSnapshotId.make(`snapshot:${command.commandId}`);
  const rows = yield* sql`
    INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
    SELECT ${snapshotId}, json_set(source.snapshot_json, '$.snapshotId', ${snapshotId})
    FROM exodus_execution_snapshots AS source
    JOIN exodus_execution_bindings AS binding ON binding.binding_id = source.binding_id
      AND binding.generation = source.binding_generation
      AND binding.thread_id = source.thread_id AND binding.status = 'valid'
    WHERE source.run_id = ${runId}
    ON CONFLICT(snapshot_id) DO UPDATE SET snapshot_json = excluded.snapshot_json
      WHERE exodus_execution_snapshots.snapshot_json = excluded.snapshot_json
    RETURNING snapshot_id
  `;
  if (rows.length !== 1) {
    return yield* Effect.fail("The stopped execution is no longer valid for steer return.");
  }
  return snapshotId;
});

export const prepareExecutionDispatch = Effect.fn("ExodusExecution.prepareDispatch")(function* (
  command: OrchestrationV2ServerCommand,
  sql: SqlClient.SqlClient | undefined,
  authorization: SourceAuthorization["Service"] | undefined,
) {
  if (command.type !== "message.dispatch") return { command };

  const returnRunId = (yield* ReturnUnreadSteer)?.runId;
  const snapshotId =
    returnRunId === undefined
      ? yield* DispatchExecutionSnapshot
      : sql === undefined
        ? undefined
        : yield* freezeReturnedSteer(sql, command, returnRunId);
  if (snapshotId !== undefined) {
    const snapshot =
      sql === undefined
        ? undefined
        : yield* readExecutionSnapshot({ snapshotId }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          );
    if (snapshot?.t3ThreadId !== command.threadId || command.dispatchMode.type === "steer_active") {
      return yield* Effect.fail("The frozen execution cannot be used by this dispatch.");
    }
    return {
      snapshotId,
      command: { ...command, modelSelection: executionDispatchSelection(snapshot.modelSelection) },
    };
  }

  const disposition = yield* (
    authorization?.authorizeExecution({ threadId: command.threadId }) ?? Effect.undefined
  );
  if (disposition?.decision !== "deny") return { command };

  const rejection = "Protected execution requires a frozen snapshot or its live steering Run.";
  if (
    command.dispatchMode.type !== "steer_active" ||
    sql === undefined ||
    authorization === undefined
  ) {
    return yield* Effect.fail(rejection);
  }
  const runId = command.dispatchMode.targetRunId;
  const snapshot = yield* readExecutionSnapshot({ runId }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  if (snapshot === undefined) return yield* Effect.fail(rejection);
  const decision = yield* authorization.authorizeExecution({
    threadId: command.threadId,
    providerInstanceId: snapshot.modelSelection.instanceId,
    execution: {
      runId,
      bindingId: snapshot.bindingId,
      bindingGeneration: snapshot.bindingGeneration,
    },
  });
  if (decision.decision !== "allow") return yield* Effect.fail(rejection);
  return {
    protectedSteer: true,
    command: { ...command, modelSelection: executionDispatchSelection(snapshot.modelSelection) },
  };
});
