import type { NodeId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2Subagent } from "@exodus/contracts/execution";
import { delegatedTaskProgress } from "@exodus/provider-core/server/subagentProjection";
import * as Effect from "effect/Effect";

import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { type DelegatedChildControls, ranSince } from "../thread/contextTransferState.ts";

const DELEGATED_CHILD_RUN_WINDOW = 20;

// Online settlement and recovery share the same bounded reads and completeness fallback.
export function makeDelegationRecords(projectionStore: ProjectionStoreV2["Service"]) {
  /** The parent records `planDelegatedCompletionDelivery` reads for one task: its run, and the queued wake's message, run and tasks. */
  const readDelegatedCompletionPlanRecords =
    /* The delegated task operation that calls this owns the span. */
    Effect.fnUntraced(function* (parentThreadId: ThreadId, task: OrchestrationV2Subagent) {
      const { thread, runs } = yield* projectionStore.getThreadRecords(parentThreadId, ["runs"], {
        runIds: task.runId === null ? [] : [task.runId],
      });
      const parentRun = runs.find((run) => run.id === task.runId);
      const delivery =
        task.completionWake === "never" ? null : parentRun?.delegatedCompletion?.delivery;
      const openDeliveries = delivery == null ? [] : [delivery];
      if (openDeliveries.length === 0) {
        return { thread, parentRun, runs: [], messages: [], subagents: [] };
      }
      const { messages } = yield* projectionStore.getThreadRecords(parentThreadId, ["messages"], {
        messageIds: [...new Set(openDeliveries.map((open) => open.messageId))],
        messageRoles: ["user"],
      });
      const { runs: deliveryRuns, subagents } = yield* projectionStore.getThreadRecords(
        parentThreadId,
        ["runs", "subagents"],
        {
          runIds: messages.flatMap((message) => (message.runId === null ? [] : [message.runId])),
          subagentIds: [
            ...new Set([
              ...openDeliveries.flatMap((open) => open.taskIds),
              ...messages.flatMap((message) => message.delegatedCompletion?.taskIds ?? []),
              task.id,
            ]),
          ],
        },
      );
      return { thread, parentRun, runs: deliveryRuns, messages, subagents };
    });

  const readAllDelegatedChildControls = (childThreadId: ThreadId) =>
    projectionStore.getThreadRecords(
      childThreadId,
      ["runs", "messages", "subagents", "providerThreads"],
      { messageRoles: ["user"], delegatedTaskMessagesOnly: true },
    );

  const readDelegatedChildControls = Effect.fn("Orchestrator.readDelegatedChildControls")(
    function* (childThreadId: ThreadId, taskIds: ReadonlyArray<NodeId>) {
      // Progress tells a held wake from a held message the user wrote by the run's message.
      const withHeldMessages = Effect.fn("Orchestrator.readHeldRunMessages")(function* <
        A extends Omit<DelegatedChildControls, "runsFloor">,
      >(read: A) {
        const userStopHeld = read.thread.queuePause?.hold != null;
        const heldRunIds = read.runs.flatMap((run) =>
          run.status === "queued" && (run.queueHeld === true || userStopHeld) ? [run.id] : [],
        );
        if (heldRunIds.length === 0) return read;
        const { messages } = yield* projectionStore.getThreadRecords(childThreadId, ["messages"], {
          messageRoles: ["user"],
          messageRunIds: heldRunIds,
        });
        return { ...read, messages: [...read.messages, ...messages] };
      });
      const controls: DelegatedChildControls = yield* withHeldMessages(
        yield* projectionStore.getDelegatedChildControls(childThreadId, {
          taskIds,
          windowSize: DELEGATED_CHILD_RUN_WINDOW,
        }),
      );
      const progress = delegatedTaskProgress(controls);
      // The latest result may have ended before the runs read above; then read them all.
      if (
        controls.runsFloor !== undefined &&
        (progress.resultRun === undefined || !ranSince(progress.resultRun, controls.runsFloor))
      ) {
        const all = yield* withHeldMessages(yield* readAllDelegatedChildControls(childThreadId));
        return { controls: all, progress: delegatedTaskProgress(all) };
      }
      return { controls, progress };
    },
  );

  return {
    readDelegatedCompletionPlanRecords,
    readAllDelegatedChildControls,
    readDelegatedChildControls,
  };
}
