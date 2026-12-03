import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2InternalCommand,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import {
  endOrphanedNativeSubagent,
  endRunlessRootTurns,
} from "@exodus/provider-core/server/subagentProjection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { mapDispatchError, OrchestratorProjectionError } from "../router/errors.ts";
import type { makeSettleBackgroundWork } from "./settleBackgroundWork.ts";
import type { makeSettleInterruptedRun } from "./settleInterruptedRun.ts";

const settleTargetedNativeSubagent = Effect.fnUntraced(function* (input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  readonly command: Extract<
    OrchestrationV2InternalCommand,
    { readonly type: "thread.background-work.settle" }
  >;
  readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
  readonly projection: Pick<
    OrchestrationV2ThreadProjection,
    "subagents" | "nodes" | "turnItems"
  >;
}) {
  const outcome = input.command.subagent?.outcome;
  const subagent = input.projection.subagents.find((task) => task.id === input.command.subagent?.id);
  if (
    outcome === undefined ||
    subagent?.origin !== "provider_native" ||
    !["pending", "running", "waiting"].includes(subagent.status) ||
    (subagent.startedAt !== null &&
      DateTime.toEpochMillis(subagent.startedAt) >
        DateTime.toEpochMillis(input.command.subagent!.stoppedAt))
  )
    return;
  const now = yield* DateTime.now;
  const allocateEventId = () =>
    input.idAllocator.allocate.event({
      threadId: input.command.threadId,
      commandId: input.command.commandId,
    });
  const ended = yield* endOrphanedNativeSubagent({
    projection: input.projection,
    subagentId: subagent.id,
    result: outcome.result,
    status: outcome.status,
    completedAt: outcome.completedAt,
    now,
    emitted: yield* Ref.get(input.events),
    allocateEventId,
  }).pipe(mapDispatchError(input.command));
  yield* Ref.update(input.events, (current) => [...current, ...ended]);
  if (subagent.childThreadId !== null) {
    const child = yield* input.projectionStore
      .getThreadRecords(subagent.childThreadId, ["nodes", "providerTurns", "turnItems"], {
        turnItemRunIds: [null],
        turnItemStatuses: ["pending", "running", "waiting"],
      })
      .pipe(
        Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
        mapDispatchError(input.command),
      );
    if (child !== null) {
      const childEnded = yield* endRunlessRootTurns({
        threadId: subagent.childThreadId,
        providerInstanceId: subagent.providerInstanceId,
        projection: child,
        status: outcome.status,
        completedAt: outcome.completedAt,
        now,
        emitted: yield* Ref.get(input.events),
        allocateEventId,
      }).pipe(mapDispatchError(input.command));
      yield* Ref.update(input.events, (current) => [...current, ...childEnded]);
    }
  }
});

export const makeDispatchBackgroundWorkSettle = ({
  idAllocator,
  projectionStore,
  settleInterruptedRun,
  settleBackgroundWork,
}: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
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
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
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
    if (command.subagent !== undefined) {
      yield* settleTargetedNativeSubagent({
        idAllocator,
        projectionStore,
        command,
        events,
        projection,
      });
      return;
    }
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
