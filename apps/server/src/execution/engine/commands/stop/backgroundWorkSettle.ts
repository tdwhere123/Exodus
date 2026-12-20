import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2InternalCommand,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type { PendingExecutionEffect } from "../../../outbox/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { mapDispatchError, OrchestratorProjectionError } from "../../../kernel/commandErrors.ts";
import type { makeSettleBackgroundWork } from "./settleBackgroundWork.ts";
import type { makeSettleInterruptedRun } from "./settleInterruptedRun.ts";

export const makeDispatchBackgroundWorkSettle = ({
  projectionStore,
  settleInterruptedRun,
  settleBackgroundWork,
}: {
  readonly projectionStore: Pick<
    ProjectionStoreV2["Service"],
    "getThreadRecords" | "getProviderControlContext"
  >;
  readonly settleInterruptedRun: ReturnType<typeof makeSettleInterruptedRun>;
  readonly settleBackgroundWork: ReturnType<typeof makeSettleBackgroundWork>;
}) =>
  Effect.fn("Orchestrator.dispatchBackgroundWorkSettle")(function* (
    command: Extract<
      OrchestrationV2InternalCommand,
      { readonly type: "thread.background-work.settle" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
  ) {
    const [projection, stopped] = yield* Effect.all([
      projectionStore.getThreadRecords(
        command.threadId,
        [
          "runs",
          "attempts",
          "nodes",
          "subagents",
          "runtimeRequests",
          "turnItems",
          "providerThreads",
        ],
        {
          turnItemTypes: [
            "command_execution",
            "dynamic_tool",
            "subagent",
            "assistant_message",
            "reasoning",
          ],
          turnItemStatuses: ["pending", "running", "waiting"],
        },
      ),
      projectionStore.getProviderControlContext(command.threadId, {
        providerThreadId: command.providerThreadId,
        providerTurnId: command.providerTurnId,
      }),
    ]).pipe(
      Effect.mapError(
        (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
      ),
    );
    const stoppedRunId = projection.attempts.find(
      (attempt) => attempt.id === stopped.providerTurn?.runAttemptId,
    )?.runId;
    const stoppedRun = projection.runs.find((run) => run.id === stoppedRunId);
    if (
      stoppedRun === undefined ||
      (["preparing", "starting", "running"].includes(stoppedRun.status) &&
        stoppedRun.activeAttemptId !== stopped.providerTurn?.runAttemptId)
    )
      return;
    const now = yield* DateTime.now;
    if (stopped.providerTurn !== undefined && stoppedRun.status === "running") {
      const output = yield* projectionStore
        .getThreadRecords(command.threadId, ["messages"], {
          messageRunIds: [stoppedRun.id],
          messageRoles: ["assistant"],
        })
        .pipe(mapDispatchError(command));
      yield* settleInterruptedRun({
        command,
        projection: { ...projection, messages: output.messages },
        providerTurn: stopped.providerTurn,
        events,
        effects,
        now,
      });
    }
    // A new turn may have started since Stop; its work is not this Stop's.
    if (
      projection.runs.some(
        (run) =>
          run.id !== stoppedRun.id &&
          (run.status === "preparing" || run.status === "starting" || run.status === "running"),
      )
    ) {
      return;
    }
    yield* settleBackgroundWork({
      command,
      events,
      projection,
      stoppedProviderThreadId: command.providerThreadId,
      throughRunOrdinal: stoppedRun.ordinal,
      now,
    });
  });
