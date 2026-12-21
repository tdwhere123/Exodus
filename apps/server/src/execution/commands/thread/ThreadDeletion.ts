import { planSessionRelease } from "../../kernel/queue/sessionRelease.ts";
import type {
  ExecutionCommand,
  ExecutionDomainEvent,
  ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import { CommandId, type ProjectId, type ThreadId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { EventSinkV2 } from "../../commit/EventSink.ts";
import type { ThreadCommandExecutor } from "../../kernel/ThreadCommandExecutor.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { PendingExecutionEffect } from "../../outbox/EffectOutbox.ts";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";

export interface ThreadDeletionPlan {
  readonly events: ReadonlyArray<ExecutionDomainEvent>;
  readonly effects: ReadonlyArray<PendingExecutionEffect>;
}

interface DeletionInput {
  readonly command: Extract<ExecutionCommand, { readonly type: "thread.delete" }>;
  readonly projection: Pick<
    ExecutionThreadProjection,
    "thread" | "runs" | "attempts" | "nodes" | "runtimeRequests" | "subagents" | "providerSessions"
  >;
  readonly attachmentIds: ReadonlyArray<string>;
  readonly now: DateTime.Utc;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
}

function deletionEvents({ projection, command, idAllocator }: DeletionInput) {
  const events: Array<ExecutionDomainEvent> = [];
  let current = projection;
  const emitEvent = Effect.fn("ThreadDeletion.emitEvent")(function* <
    Event extends ExecutionDomainEvent,
  >(event: Omit<Event, "id">) {
    const id = yield* idAllocator.allocate.event({
      threadId: event.threadId,
      commandId: command.commandId,
    });
    const withId = { ...event, id } as Event;
    events.push(withId);
    if (withId.type === "run.updated") {
      current = {
        ...current,
        runs: current.runs.map((run) => (run.id === withId.payload.id ? withId.payload : run)),
      };
    }
    if (withId.type === "subagent.updated") {
      current = {
        ...current,
        subagents: current.subagents.map((task) =>
          task.id === withId.payload.id ? withId.payload : task,
        ),
      };
    }
  });
  return { events, emitEvent, current: () => current };
}

type DeletionEvents = ReturnType<typeof deletionEvents>;

// Both phases append to the same projected deletion under the planning span.
const cancelThreadWork = Effect.fnUntraced(function* (
  { projection, command, now }: DeletionInput,
  { emitEvent }: DeletionEvents,
) {
  const activeRuns = projection.runs.filter((run) =>
    ["preparing", "queued", "starting", "running", "waiting"].includes(run.status),
  );
  const activeRunById = new Map(activeRuns.map((run) => [run.id, run]));
  for (const run of activeRuns) {
    yield* emitEvent({
      type: "run.updated",
      threadId: command.threadId,
      runId: run.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...run, status: "cancelled", queuePosition: null, completedAt: now },
    });
  }
  for (const attempt of projection.attempts) {
    const run = activeRunById.get(attempt.runId);
    if (run === undefined || (attempt.status !== "pending" && attempt.status !== "running")) {
      continue;
    }
    yield* emitEvent({
      type: "run-attempt.updated",
      threadId: command.threadId,
      runId: attempt.runId,
      nodeId: attempt.rootNodeId,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...attempt, status: "cancelled", completedAt: now },
    });
  }
  for (const node of projection.nodes) {
    const run = node.runId === null ? undefined : activeRunById.get(node.runId);
    if (run === undefined || !["pending", "running", "waiting"].includes(node.status)) {
      continue;
    }
    yield* emitEvent({
      type: "node.updated",
      threadId: command.threadId,
      runId: run.id,
      nodeId: node.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...node, status: "cancelled", completedAt: now },
    });
  }
  for (const request of projection.runtimeRequests.filter(
    (request) => request.status === "pending",
  )) {
    yield* emitEvent({
      type: "runtime-request.updated",
      threadId: command.threadId,
      nodeId: request.nodeId,
      occurredAt: now,
      payload: {
        ...request,
        status: "cancelled",
        responseCapability: { type: "not_resumable", reason: "The thread was deleted." },
        resolvedAt: now,
      },
    });
  }
});

const disposeCohorts = Effect.fnUntraced(function* (
  { current, emitEvent }: DeletionEvents,
  now: DateTime.Utc,
) {
  const cohortRunIds = new Set([
    ...current()
      .runs.filter((run) => run.delegatedCompletion !== undefined)
      .map((run) => run.id),
    ...current()
      .subagents.filter((task) => task.origin === "app_owned" && task.runId !== null)
      .map((task) => task.runId!),
  ]);
  for (const parentRunId of cohortRunIds) {
    // Use the projected cancellation so disposing a cohort cannot revive its run.
    const parentRun = current().runs.find((run) => run.id === parentRunId);
    if (parentRun === undefined) continue;
    const cohort = parentRun.delegatedCompletion;
    const tasks = current().subagents.filter(
      (task) => task.origin === "app_owned" && task.runId === parentRunId,
    );
    yield* emitEvent({
      type: "run.updated",
      threadId: parentRun.threadId,
      runId: parentRun.id,
      ...(parentRun.rootNodeId === null ? {} : { nodeId: parentRun.rootNodeId }),
      providerInstanceId: parentRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...parentRun,
        delegatedCompletion: {
          disposition: "disposed",
          nextGeneration: cohort?.nextGeneration ?? 1,
          delivery: null,
        },
      },
    });
    for (const task of tasks) {
      if (
        task.completionDelivery?.state === "acknowledged" ||
        task.completionDelivery?.state === "delivered" ||
        task.completionDelivery?.state === "disposed"
      ) {
        continue;
      }
      yield* emitEvent({
        type: "subagent.updated",
        threadId: parentRun.threadId,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
        payload: {
          ...task,
          completionDelivery: { state: "disposed", observedByRunId: null },
          updatedAt: now,
        },
      });
    }
  }
});

export const planThreadDeletion = Effect.fn("ThreadDeletion.planThreadDeletion")(function* (
  input: DeletionInput,
): Effect.fn.Return<ThreadDeletionPlan, IdAllocator.IdAllocatorV2Error> {
  const { command, projection, now } = input;
  const plan = deletionEvents(input);
  const { events, emitEvent } = plan;
  const effects: Array<PendingExecutionEffect> = [];
  yield* emitEvent({
    type: "thread.deleted",
    threadId: command.threadId,
    providerInstanceId: projection.thread.providerInstanceId,
    occurredAt: now,
    payload: {
      ...projection.thread,
      deletedAt: projection.thread.deletedAt ?? now,
      titleRegeneration: null,
      updatedAt: now,
    },
  });

  yield* cancelThreadWork(input, plan);
  yield* disposeCohorts(plan, now);
  const release = planSessionRelease({
    commandId: command.commandId,
    threadId: command.threadId,
    sessions: projection.providerSessions,
    now,
    release: { kind: command.type },
  });
  for (const event of release.events) yield* emitEvent(event);
  effects.push(...release.effects);
  effects.push({
    id: `effect:${command.commandId}:scheduled-tasks.cleanup`,
    commandId: command.commandId,
    threadId: command.threadId,
    request: { type: "scheduled-tasks.cleanup" },
  });
  effects.push({
    id: `effect:${command.commandId}:terminal.cleanup`,
    commandId: command.commandId,
    threadId: command.threadId,
    request: { type: "terminal.cleanup" },
  });
  effects.push({
    id: `effect:${command.commandId}:preview.cleanup`,
    commandId: command.commandId,
    threadId: command.threadId,
    request: { type: "preview.cleanup" },
  });
  const attachmentIds = Array.from(new Set(input.attachmentIds));
  if (attachmentIds.length > 0) {
    effects.push({
      id: `effect:${command.commandId}:attachment.cleanup`,
      commandId: command.commandId,
      threadId: command.threadId,
      request: { type: "attachment.cleanup", attachmentIds },
    });
  }
  return { events, effects };
});

export function makeDeleteProjectThread(deps: {
  readonly threadProjections: Pick<
    ProjectionStoreV2["Service"],
    "getThreadRecords" | "getThreadAttachmentIds"
  >;
  readonly eventSink: Pick<EventSinkV2["Service"], "commitCommand">;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadCommands: Pick<ThreadCommandExecutor["Service"], "withDeletionLock" | "withLock">;
}) {
  const { threadProjections, eventSink, idAllocator, threadCommands } = deps;
  const deleteChildThread = Effect.fn("ThreadDeletion.deleteProjectThread")(function* (input: {
    readonly projectId: ProjectId;
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
  }) {
    const { threadId } = input;
    const projection = yield* threadProjections.getThreadRecords(threadId, [
      "runs",
      "attempts",
      "nodes",
      "runtimeRequests",
      "subagents",
      "providerSessions",
    ]);
    if (projection.thread.deletedAt !== null || projection.thread.projectId !== input.projectId) {
      return;
    }
    const command = {
      type: "thread.delete" as const,
      commandId: CommandId.make(`${input.commandId}:delete-thread:${threadId}`),
      threadId,
    };
    const now = yield* DateTime.now;
    const plan = yield* planThreadDeletion({
      command,
      projection,
      attachmentIds: yield* threadProjections.getThreadAttachmentIds(threadId),
      now,
      idAllocator,
    });
    const committed = yield* eventSink.commitCommand({
      commandId: command.commandId,
      commandType: command.type,
      threadId,
      acceptedAt: now,
      events: plan.events,
      effects: plan.effects,
    });
    if (
      committed.receipt.threadId !== command.threadId ||
      committed.receipt.commandType !== command.type
    ) {
      return yield* Effect.fail("The thread deletion command ID belongs to a different command.");
    }
    if (committed.receipt.status === "rejected") {
      return yield* Effect.fail(
        committed.receipt.error ?? "Thread deletion was previously rejected.",
      );
    }
  });

  return Effect.fn("ThreadDeletion.lockedDeleteProjectThread")(
    (input: Parameters<typeof deleteChildThread>[0]) =>
      threadCommands.withDeletionLock(
        threadCommands.withLock(input.threadId, deleteChildThread(input)),
      ),
  );
}
