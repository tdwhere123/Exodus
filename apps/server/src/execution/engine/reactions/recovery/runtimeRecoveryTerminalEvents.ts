import { isOrchestrationV2WorkActive } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import {
  endOrphanedNativeSubagent,
  endRunlessRootTurns,
} from "@exodus/provider-core/server/subagentProjection";
import {
  cancelledRosterTaskWork,
  mergeRestartCancelledBackgroundWork,
  latestStartedRun,
} from "../../policy/messages/RestartBackgroundNote.ts";
import {
  isBackgroundCapableTurnItemType,
  isNonterminalTurnItemStatus,
  isAppOwnedDelegationItem,
  providerThreadHasPendingBackgroundTasks,
  resolveStaleBackgroundItemProviderInstanceId,
  cancelledItem,
} from "./runtimeRecoveryDecisions.ts";
import type { captureRuntimeRecoveryDependencies } from "./runtimeRecoveryDependencies.ts";
import type { prepareRecoveryProjection } from "./runtimeRecoveryProjection.ts";
import type { reconcileRecoveryQueue } from "./runtimeRecoveryQueue.ts";

export const recordRecoveryTerminalEvents = Effect.fnUntraced(function* ({
  ids,
  now,
  projection,
  runs,
  messageNodeIds,
  expiredRequestIds,
  requestUpdates,
  delegatedTaskNodeIds,
  detail,
  allocateEventId,
  events,
  cancelledBackgroundWork,
  cancelledBackgroundNativeIds,
  recordCancelledBackgroundWork,
  recordCancelledBackgroundItem,
  unsentResumeRunIds,
  unsentResumePromptIds,
  trigger,
}: Pick<Effect.Success<ReturnType<typeof captureRuntimeRecoveryDependencies>>, "ids"> &
  Pick<
    Effect.Success<ReturnType<typeof prepareRecoveryProjection>>,
    | "now"
    | "projection"
    | "runs"
    | "messageNodeIds"
    | "expiredRequestIds"
    | "requestUpdates"
    | "delegatedTaskNodeIds"
    | "detail"
    | "allocateEventId"
    | "events"
    | "cancelledBackgroundWork"
    | "cancelledBackgroundNativeIds"
    | "recordCancelledBackgroundWork"
    | "recordCancelledBackgroundItem"
  > &
  Pick<
    Effect.Success<ReturnType<typeof reconcileRecoveryQueue>>,
    "unsentResumeRunIds" | "unsentResumePromptIds"
  > & { readonly trigger: "startup" | "shutdown" }) {
  for (const { request, resumeByMessage } of requestUpdates) {
    const requestNode = projection.nodes.find(({ id }) => id === request.nodeId);
    const requestRunId = requestNode?.runId;
    const requestRun = projection.runs.find(({ id }) => id === requestRunId);
    events.push({
      id: yield* allocateEventId(),
      type: "runtime-request.updated",
      threadId: projection.thread.id,
      nodeId: request.nodeId,
      ...(requestRunId == null ? {} : { runId: requestRunId }),
      ...(requestRun === undefined ? {} : { providerInstanceId: requestRun.providerInstanceId }),
      occurredAt: now,
      payload: resumeByMessage
        ? { ...request, responseCapability: { type: "message" } }
        : {
            ...request,
            status: "expired",
            responseCapability: {
              type: "not_resumable",
              reason: `The server ${trigger === "startup" ? "restarted" : "shut down"} before this runtime request was resolved.`,
            },
            resolvedAt: now,
          },
    });
  }
  // A callback can outlive its Run in the projection. Close its visible
  // card even when the run-terminalization loop has no owner to visit.
  const terminalizingRunIds = new Set(runs.map(({ id }) => id));
  for (const item of projection.turnItems ?? []) {
    if (item.type !== "approval_request" && item.type !== "user_input_request") continue;
    if (!expiredRequestIds.has(item.requestId) || !isNonterminalTurnItemStatus(item.status))
      continue;
    if (item.runId !== null && terminalizingRunIds.has(item.runId)) continue;
    events.push({
      id: yield* allocateEventId(),
      type: "turn-item.updated",
      threadId: projection.thread.id,
      ...(item.runId === null ? {} : { runId: item.runId }),
      ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
      occurredAt: now,
      payload: cancelledItem(item, now),
    });
  }
  for (const run of runs) {
    events.push({
      id: yield* allocateEventId(),
      type: "run.updated",
      threadId: projection.thread.id,
      runId: run.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...run, status: "cancelled", queuePosition: null, completedAt: now },
    });
    for (const attempt of projection.attempts.filter(
      (candidate) =>
        candidate.runId === run.id &&
        (candidate.status === "pending" || candidate.status === "running"),
    )) {
      events.push({
        id: yield* allocateEventId(),
        type: "run-attempt.updated",
        threadId: projection.thread.id,
        runId: run.id,
        nodeId: attempt.rootNodeId,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...attempt, status: "cancelled", completedAt: now },
      });
    }
    for (const node of projection.nodes.filter(
      (candidate) =>
        candidate.runId === run.id &&
        !messageNodeIds.has(candidate.id) &&
        !delegatedTaskNodeIds.has(candidate.id) &&
        (candidate.status === "pending" ||
          candidate.status === "running" ||
          candidate.status === "waiting"),
    )) {
      events.push({
        id: yield* allocateEventId(),
        type: "node.updated",
        threadId: projection.thread.id,
        runId: run.id,
        nodeId: node.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...node, status: "cancelled", completedAt: now },
      });
    }
    for (const providerTurn of projection.providerTurns.filter(
      (candidate) =>
        candidate.runAttemptId !== null &&
        projection.attempts.some(
          (attempt) => attempt.id === candidate.runAttemptId && attempt.runId === run.id,
        ) &&
        (candidate.status === "pending" || candidate.status === "running"),
    )) {
      events.push({
        id: yield* allocateEventId(),
        type: "provider-turn.updated",
        threadId: projection.thread.id,
        runId: run.id,
        nodeId: providerTurn.nodeId,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...providerTurn, status: "cancelled", completedAt: now },
      });
    }
    for (const message of projection.messages.filter(
      (candidate) => candidate.runId === run.id && candidate.streaming,
    )) {
      events.push({
        id: yield* allocateEventId(),
        type: "message.updated",
        threadId: projection.thread.id,
        runId: run.id,
        ...(message.nodeId === null ? {} : { nodeId: message.nodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...message, streaming: false, updatedAt: now },
      });
    }
    for (const item of projection.turnItems.filter(
      (candidate) =>
        candidate.runId === run.id &&
        !unsentResumePromptIds.has(candidate.id) &&
        (candidate.nodeId === null || !messageNodeIds.has(candidate.nodeId)) &&
        !isAppOwnedDelegationItem(candidate) &&
        // A link card waits on the user, not the run, and answers by message.
        candidate.type !== "link_request" &&
        // The orchestrator queues a steer the provider never reported reading.
        !(
          candidate.type === "user_message" &&
          candidate.status === "pending" &&
          (candidate.inputIntent === "steer" ||
            candidate.inputIntent === "promoted_queued_to_steer")
        ) &&
        (candidate.status === "pending" ||
          candidate.status === "running" ||
          candidate.status === "waiting"),
    )) {
      // Cut native subagents do not resume; record them for the continuation to restart.
      if (run.status === "waiting") recordCancelledBackgroundItem(item);
      else if (item.type === "subagent" && item.origin === "provider_native")
        recordCancelledBackgroundItem(item);
      events.push({
        id: yield* allocateEventId(),
        type: "turn-item.updated",
        threadId: projection.thread.id,
        runId: run.id,
        ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: cancelledItem(item, now),
      });
    }
    // Queued runs and unsent resumes leave no visible turn behind, so there is nothing to explain.
    if (run.status === "queued" || unsentResumeRunIds.includes(run.id)) continue;
    events.push({
      id: yield* allocateEventId(),
      type: "turn-item.updated",
      threadId: projection.thread.id,
      runId: run.id,
      ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: {
        id: ids.derive.runSignalTurnItem({ runId: run.id, signal: "server-recovery" }),
        threadId: projection.thread.id,
        runId: run.id,
        nodeId: run.rootNodeId,
        providerThreadId: run.providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        // EventSink allocates the real position, after the run's existing items.
        ordinal: 0,
        status: "completed",
        title: trigger === "startup" ? "Server restarted" : "Server shut down",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "system_notice",
        message: detail,
      },
    });
  }
  // Blocking waits die with their turn; let child results wake the parent continuation as async tasks.
  const cutRunIds = new Set(runs.map((run) => run.id));
  for (const task of projection.subagents ?? []) {
    if (
      task.origin !== "app_owned" ||
      task.runId === null ||
      !cutRunIds.has(task.runId) ||
      task.completionWake !== "settled_only" ||
      !isOrchestrationV2WorkActive(task.status)
    )
      continue;
    events.push({
      id: yield* allocateEventId(),
      type: "subagent.updated",
      threadId: projection.thread.id,
      runId: task.runId,
      nodeId: task.id,
      driver: task.driver,
      providerInstanceId: task.providerInstanceId,
      occurredAt: now,
      payload: { ...task, completionWake: "always", updatedAt: now },
    });
  }
  const recoveredNonterminalRunIds = new Set(runs.map((run) => run.id));
  const cancelledStaleNodeIds = new Set<string>();
  for (const item of projection.turnItems ?? []) {
    if (item.runId !== null && recoveredNonterminalRunIds.has(item.runId)) {
      continue;
    }
    if (!isBackgroundCapableTurnItemType(item.type)) {
      continue;
    }
    if (!isNonterminalTurnItemStatus(item.status) || isAppOwnedDelegationItem(item)) {
      continue;
    }
    const providerInstanceId = resolveStaleBackgroundItemProviderInstanceId(item, projection);
    recordCancelledBackgroundItem(item);
    events.push({
      id: yield* allocateEventId(),
      type: "turn-item.updated",
      threadId: projection.thread.id,
      ...(item.runId === null ? {} : { runId: item.runId }),
      ...(item.nodeId === null || item.nodeId === undefined ? {} : { nodeId: item.nodeId }),
      providerInstanceId,
      occurredAt: now,
      payload: cancelledItem(item, now),
    });
    if (item.nodeId !== null && item.nodeId !== undefined) {
      const staleItemNode = projection.nodes.find(
        (candidate) =>
          candidate.id === item.nodeId && isNonterminalTurnItemStatus(candidate.status),
      );
      if (staleItemNode !== undefined && !cancelledStaleNodeIds.has(staleItemNode.id)) {
        cancelledStaleNodeIds.add(staleItemNode.id);
        events.push({
          id: yield* allocateEventId(),
          type: "node.updated",
          threadId: projection.thread.id,
          ...(item.runId === null ? {} : { runId: item.runId }),
          nodeId: staleItemNode.id,
          providerInstanceId,
          occurredAt: now,
          payload: { ...staleItemNode, status: "cancelled", completedAt: now },
        });
      }
    }
  }
  // No provider process survives the server; open native subagents can never report completion.
  for (const subagent of projection.subagents ?? []) {
    events.push(
      ...(yield* endOrphanedNativeSubagent({
        projection,
        subagentId: subagent.id,
        status: "cancelled",
        now,
        emitted: events,
        allocateEventId,
      })),
    );
  }
  // Native subagent threads have no runs to settle their runless root turns.
  events.push(
    ...(yield* endRunlessRootTurns({
      threadId: projection.thread.id,
      providerInstanceId: projection.thread.providerInstanceId,
      projection,
      status: "cancelled",
      now,
      emitted: events,
      allocateEventId,
    })),
  );
  for (const providerThread of projection.providerThreads ?? []) {
    const needsIdle = providerThread.status === "active";
    const needsRosterClear = providerThreadHasPendingBackgroundTasks(providerThread);
    if (!needsIdle && !needsRosterClear) {
      continue;
    }
    if (providerThread.ownerNodeId === null) {
      for (const task of providerThread.pendingBackgroundTasks ?? []) {
        // A subagent already recorded covers the shells it started.
        if (
          cancelledBackgroundNativeIds.has(task.taskId) ||
          (task.parentTaskId !== undefined && cancelledBackgroundNativeIds.has(task.parentTaskId))
        )
          continue;
        cancelledBackgroundNativeIds.add(task.taskId);
        recordCancelledBackgroundWork(providerThread.id, cancelledRosterTaskWork(task));
      }
    }
    events.push({
      id: yield* allocateEventId(),
      type: "provider-thread.updated",
      threadId: projection.thread.id,
      driver: providerThread.driver,
      providerInstanceId: providerThread.providerInstanceId,
      occurredAt: now,
      payload: {
        ...providerThread,
        status: needsIdle ? "idle" : providerThread.status,
        pendingBackgroundTasks: [],
        updatedAt: now,
      },
    });
  }
  for (const session of projection.providerSessions.filter(
    (candidate) =>
      (candidate.status !== "stopped" && candidate.status !== "error") ||
      (candidate.status === "error" && (candidate.extensionStatuses?.length ?? 0) > 0),
  )) {
    events.push({
      id: yield* allocateEventId(),
      type: "provider-session.updated",
      threadId: projection.thread.id,
      driver: session.driver,
      providerInstanceId: session.providerInstanceId,
      occurredAt: now,
      payload: {
        ...session,
        status: session.status === "error" ? "error" : "stopped",
        ...(session.extensionStatuses === undefined ? {} : { extensionStatuses: [] }),
        updatedAt: now,
        lastError: session.status === "error" ? session.lastError : null,
      },
    });
  }
  for (const [providerThreadId, work] of cancelledBackgroundWork) {
    const noteRun = latestStartedRun(projection.runs, providerThreadId);
    if (noteRun === undefined) continue;
    // Use a separate event; stale run snapshots can overwrite intervening lifecycle changes.
    events.push({
      id: yield* allocateEventId(),
      type: "run.background-work-cancelled",
      threadId: projection.thread.id,
      runId: noteRun.id,
      providerInstanceId: noteRun.providerInstanceId,
      occurredAt: now,
      payload: {
        runId: noteRun.id,
        restartCancelledBackgroundWork: mergeRestartCancelledBackgroundWork(
          noteRun.restartCancelledBackgroundWork ?? [],
          work,
        ),
      },
    });
  }
});
