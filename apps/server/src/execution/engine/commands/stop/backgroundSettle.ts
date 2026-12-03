import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2InternalCommand,
} from "@exodus/contracts/execution";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import { emitCommandEvent } from "../router/context.ts";
import { mapDispatchError } from "../router/errors.ts";
import { makeDispatchBackgroundWorkSettle } from "./backgroundWorkSettle.ts";
import { makeEndNativeSubagentTrees } from "./nativeSubagentTrees.ts";
import { makeSettleBackgroundWork } from "./settleBackgroundWork.ts";
import { makeSettleInterruptedRun } from "./settleInterruptedRun.ts";

export { nativeSubagentRef } from "./nativeSubagentTrees.ts";

export function makeBackgroundSettle({
  idAllocator,
  projectionStore,
  providerSessions,
}: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projectionStore: Pick<
    ProjectionStoreV2["Service"],
    "getThreadRecords" | "getProviderControlContext"
  >;
  readonly providerSessions: Pick<ProviderSessionManagerV2["Service"], "get">;
}) {
  const endNativeSubagentTrees = makeEndNativeSubagentTrees({ idAllocator, projectionStore });
  const settleBackgroundWork = makeSettleBackgroundWork({
    idAllocator,
    providerSessions,
    endNativeSubagentTrees,
  });
  const settleInterruptedRun = makeSettleInterruptedRun({ idAllocator, projectionStore });
  const dispatchBackgroundWorkSettle = makeDispatchBackgroundWorkSettle({
    idAllocator,
    projectionStore,
    settleInterruptedRun,
    settleBackgroundWork,
  });
  const dispatchInterruptUnresponsive = Effect.fn("Orchestrator.dispatchInterruptUnresponsive")(
    function* (
      command: Extract<
        OrchestrationV2InternalCommand,
        { readonly type: "thread.interrupt.unresponsive" }
      >,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const { providerTurn } = yield* projectionStore
        .getProviderControlContext(command.threadId, {
          providerThreadId: command.providerThreadId,
          providerTurnId: command.providerTurnId,
        })
        .pipe(mapDispatchError(command));
      const { runs } = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"])
        .pipe(mapDispatchError(command));
      const run = runs.find(
        (candidate) =>
          providerTurn !== undefined && candidate.activeAttemptId === providerTurn.runAttemptId,
      );
      // A settled run still counts: Stop may have targeted its background work.
      if (run === undefined) return;
      const { turnItems } = yield* projectionStore
        .getThreadRecords(command.threadId, ["turnItems"], {
          turnItemTypes: ["run_interrupt_request", "run_interrupt_result"],
          turnItemRunIds: [run.id],
        })
        .pipe(mapDispatchError(command));
      // A provider that stopped late already wrote the result; it needs no Force stop.
      if (turnItems.some((item) => item.type === "run_interrupt_result")) return;
      const request = turnItems.find((item) => item.type === "run_interrupt_request");
      if (request?.type !== "run_interrupt_request" || request.unresponsiveAt !== undefined) return;
      const now = yield* DateTime.now;
      yield* emitCommandEvent(
        idAllocator,
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: run.id,
        ...(request.nodeId === null ? {} : { nodeId: request.nodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...request, unresponsiveAt: now, updatedAt: now },
      });
    },
  );

  return {
    endNativeSubagentTrees,
    settleBackgroundWork,
    settleInterruptedRun,
    dispatchInterruptUnresponsive,
    dispatchBackgroundWorkSettle,
  };
}
