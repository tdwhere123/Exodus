import type { OrchestrationV2ServerCommand } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { DispatchExecutionSnapshot, readExecutionSnapshot } from "./executionSnapshots.ts";
import { executionDispatchSelection } from "./executionStart.ts";

export const prepareExecutionDispatch = Effect.fn("ExodusExecution.prepareDispatch")(function* (
  command: OrchestrationV2ServerCommand,
  sql: SqlClient.SqlClient | undefined,
  authorization: SourceAuthorization["Service"] | undefined,
) {
  if (command.type !== "message.dispatch") return { command };

  const snapshotId = yield* DispatchExecutionSnapshot;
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
