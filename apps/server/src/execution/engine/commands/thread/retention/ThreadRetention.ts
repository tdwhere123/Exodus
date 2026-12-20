import { CommandId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type { ThreadCommandExecutor } from "../../../../kernel/ThreadCommandExecutor.ts";
import type { PendingExecutionEffect } from "../../../../outbox/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../../../projection/ProjectionStore.ts";
import {
  emitCommandEvent,
  getProjectionWithPendingCommandEvents,
  loadCommandProjection,
} from "../../router/context.ts";
import {
  createCommandDispatchContext,
  finalizeCommandDispatchPlan,
  type CommandDispatchPlan,
  type OrchestratorV2DispatchResult,
} from "../../../../kernel/commandPlan.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  type OrchestratorV2Error,
} from "../../../../kernel/commandErrors.ts";
import { planThreadDeletion } from "../ThreadDeletion.ts";
import { mergeBackReleaseEvents } from "../contextTransferState.ts";
import { hasRunningDelegatedTasks, WORKSPACE_PREPARATION_INPUT } from "../threadLifecycle.ts";
import { emitProviderSessionDetaches, liveProviderSessionsForIds } from "../threadMetadata.ts";

const retentionKinds = ["thread.archive", "thread.unarchive", "thread.delete"] as const;
export type ThreadRetentionCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: (typeof retentionKinds)[number] }
>;
type ThreadLifecycleMutationCommand = Exclude<
  ThreadRetentionCommand,
  { readonly type: "thread.delete" }
>;
export const isThreadRetentionCommand = (
  command: OrchestrationV2ServerCommand,
): command is ThreadRetentionCommand =>
  command.type === "thread.archive" ||
  command.type === "thread.unarchive" ||
  command.type === "thread.delete";

export class ThreadRetentionWrites extends Context.Service<
  ThreadRetentionWrites,
  (
    command: ThreadRetentionCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>
>()(
  "@exodus/server/execution/engine/commands/thread/retention/ThreadRetention/ThreadRetentionWrites",
) {}

export interface ThreadRetentionParticipants {
  readonly closePendingLinkRequests: (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly threadId: ThreadId;
    readonly now: DateTime.Utc;
  }) => Effect.Effect<void, OrchestratorV2Error>;
  readonly disposeAllDelegatedCompletionCohorts: (input: {
    readonly command: OrchestrationV2Command;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts"
    >;
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery?: boolean;
  }) => Effect.Effect<void, OrchestratorV2Error>;
}

interface ThreadRetentionPlanDeps extends ThreadRetentionParticipants {
  readonly projectionStore: Pick<
    ProjectionStoreV2["Service"],
    | "findThread"
    | "getThread"
    | "getThreadRecords"
    | "getThreadAttachmentIds"
    | "getThreadProviderContext"
  >;
  readonly idAllocator: IdAllocatorV2["Service"];
}

export interface ThreadRetentionWriteDeps extends ThreadRetentionPlanDeps {
  readonly threadDispatch: Pick<ThreadCommandExecutor["Service"], "withLock" | "withDeletionLock">;
  readonly commit: (
    command: ThreadRetentionCommand,
    plan: Effect.Effect<CommandDispatchPlan, OrchestratorV2Error>,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
}

const rejectDispatch = (
  command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
  cause: string,
) =>
  new OrchestratorDispatchError({
    commandId: command.commandId,
    commandType: command.type,
    cause,
  });

const archivedPreparationCancellation = (
  threadId: ThreadId,
  run: OrchestrationV2Run,
  preparationItems: ReadonlyArray<OrchestrationV2TurnItem>,
  now: DateTime.Utc,
):
  | Omit<Extract<OrchestrationV2DomainEvent, { readonly type: "turn-item.updated" }>, "id">
  | undefined => {
  const preparationItem = preparationItems.find(
    (item) =>
      item.runId === run.id &&
      item.type === "command_execution" &&
      item.input === WORKSPACE_PREPARATION_INPUT &&
      item.status === "running",
  );
  if (preparationItem === undefined) return;
  return {
    type: "turn-item.updated",
    threadId,
    runId: run.id,
    nodeId: preparationItem.nodeId ?? undefined,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: {
      ...preparationItem,
      status: "cancelled",
      title: "Workspace preparation cancelled",
      completedAt: now,
      updatedAt: now,
    },
  };
};

const cancelArchivedThreadWork = Effect.fnUntraced(function* (
  { projectionStore, idAllocator, disposeAllDelegatedCompletionCohorts }: ThreadRetentionPlanDeps,
  command: Extract<ThreadLifecycleMutationCommand, { readonly type: "thread.archive" }>,
  now: DateTime.Utc,
  events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
) {
  const projection = yield* loadCommandProjection(
    projectionStore,
    command,
    ["runs", "attempts", "nodes", "subagents", "messages", "contextTransfers"],
    { turnItemTypes: [], messageRoles: ["user"], contextTransferStatuses: ["pending"] },
  );
  const emitEvent = emitCommandEvent(idAllocator, events, command);
  const activeRuns = projection.runs.filter(
    (run) => run.status === "queued" || run.status === "preparing",
  );
  const activeRunIds = new Set(activeRuns.map((run) => run.id));
  // Cancellation releases only the handoffs attached to queued runs, not archived history.
  const { contextHandoffs } = yield* loadCommandProjection(
    projectionStore,
    command,
    ["contextHandoffs"],
    {
      contextHandoffIds: activeRuns.flatMap((run) =>
        run.status === "queued" && run.contextHandoffId !== null ? [run.contextHandoffId] : [],
      ),
    },
  );
  const preparingRuns = activeRuns.filter((run) => run.status === "preparing");
  const preparationItems =
    preparingRuns.length === 0
      ? []
      : (yield* loadCommandProjection(projectionStore, command, ["turnItems"], {
          turnItemTypes: ["command_execution"],
          turnItemRunIds: preparingRuns.map((run) => run.id),
        })).turnItems;
  for (const run of activeRuns) {
    yield* emitEvent({
      type: "run.updated",
      threadId: command.threadId,
      runId: run.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...run, status: "cancelled", queuePosition: null, completedAt: now },
    });
    if (run.status === "queued") {
      for (const event of mergeBackReleaseEvents(
        { contextTransfers: projection.contextTransfers, contextHandoffs },
        run,
        now,
      )) {
        yield* emitEvent(event);
      }
    }
  }
  for (const run of preparingRuns) {
    const event = archivedPreparationCancellation(command.threadId, run, preparationItems, now);
    if (event !== undefined) yield* emitEvent(event);
  }
  for (const attempt of projection.attempts.filter(
    (candidate) =>
      activeRunIds.has(candidate.runId) &&
      (candidate.status === "pending" || candidate.status === "running"),
  )) {
    const run = projection.runs.find((candidate) => candidate.id === attempt.runId)!;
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
  for (const node of projection.nodes.filter(
    (candidate) =>
      candidate.runId !== null &&
      activeRunIds.has(candidate.runId) &&
      ["pending", "running", "waiting"].includes(candidate.status),
  )) {
    const run = projection.runs.find((candidate) => candidate.id === node.runId)!;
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
  yield* disposeAllDelegatedCompletionCohorts({
    command,
    events,
    projection: yield* getProjectionWithPendingCommandEvents(
      projectionStore,
      command.threadId,
      events,
    ),
    now,
    cancelQueuedDelivery: false,
  });
});

const dispatchArchiveMutation = Effect.fnUntraced(function* (
  deps: ThreadRetentionPlanDeps,
  command: ThreadLifecycleMutationCommand,
  events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  effects: Ref.Ref<Array<PendingExecutionEffect>>,
) {
  const { projectionStore, idAllocator, closePendingLinkRequests } = deps;
  const thread = yield* projectionStore
    .getThread(command.threadId)
    .pipe(mapProjectionError(command.threadId));
  if (thread.deletedAt !== null) {
    return yield* rejectDispatch(command, `Thread ${command.threadId} is deleted.`);
  }
  if (command.type === "thread.unarchive") {
    if (thread.archivedAt === null) {
      return yield* rejectDispatch(command, `Thread ${command.threadId} is not archived.`);
    }
    const now = yield* DateTime.now;
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: "thread.unarchived",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: now,
      payload: { ...thread, archivedAt: null, updatedAt: now },
    });
    return;
  }

  if (thread.archivedAt !== null) {
    return yield* rejectDispatch(command, `Thread ${command.threadId} is already archived.`);
  }
  const records = yield* projectionStore
    .getThreadRecords(command.threadId, ["subagents"])
    .pipe(mapDispatchError(command));
  if (hasRunningDelegatedTasks(records.subagents)) {
    return yield* rejectDispatch(
      command,
      `Thread ${command.threadId} has running delegated tasks. Wait for them or cancel them before archiving.`,
    );
  }

  // Archive stops idle background work; serialized commands prevent starts racing detach.
  const providerContext = yield* projectionStore
    .getThreadProviderContext(command.threadId, undefined)
    .pipe(mapDispatchError(command));
  const liveSessions = liveProviderSessionsForIds(
    providerContext.providerSessions,
    new Set(providerContext.providerSessions.map((session) => session.id)),
  );

  const now = yield* DateTime.now;
  const updatedThread: OrchestrationV2AppThread = {
    ...thread,
    archivedAt: now,
    titleRegeneration: null,
    updatedAt: now,
  };
  yield* emitCommandEvent(
    idAllocator,
    events,
    command,
  )({
    type: "thread.archived",
    threadId: command.threadId,
    providerInstanceId: updatedThread.providerInstanceId,
    occurredAt: now,
    payload: updatedThread,
  });
  yield* cancelArchivedThreadWork(deps, command, now, events);
  yield* closePendingLinkRequests({ command, events, threadId: command.threadId, now });
  if (liveSessions.length > 0) {
    yield* emitProviderSessionDetaches({
      idAllocator,
      command,
      liveSessions,
      reason: "Thread archived.",
      revokeMcpCredential: true,
      now,
      events,
      effects,
    });
  }
  yield* Ref.update(effects, (existing) => [
    ...existing,
    {
      id: `effect:${command.commandId}:terminal.cleanup`,
      commandId: command.commandId,
      threadId: command.threadId,
      request: { type: "terminal.cleanup" },
    } satisfies PendingExecutionEffect,
  ]);
});

/** Side chats live inside their parent, so deleting or archiving the parent takes them too. */
const liveSideChatIds = Effect.fn("ThreadRetention.liveSideChatIds")(
  function* (projectionStore: ThreadRetentionPlanDeps["projectionStore"], threadId: ThreadId) {
    const { contextTransfers } = yield* projectionStore
      .getThreadRecords(threadId, ["contextTransfers"])
      .pipe(
        Effect.catchTags({
          ProjectionStoreThreadNotFoundError: () => Effect.succeed({ contextTransfers: [] }),
        }),
      );
    const sideChatIds: Array<ThreadId> = [];
    for (const transfer of contextTransfers) {
      if (transfer.type !== "fork" || transfer.sourceThreadId !== threadId) continue;
      const child = yield* projectionStore.findThread(transfer.targetThreadId);
      if (child?.lineage.sideChat === true && child.deletedAt === null) {
        sideChatIds.push(child.id);
      }
    }
    return sideChatIds;
  },
  (effect, _projectionStore, threadId) =>
    effect.pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
);

const planDeleteCascade = Effect.fn("ThreadRetention.planDelete")(function* (
  { projectionStore, idAllocator }: ThreadRetentionPlanDeps,
  command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.delete" }>,
  sideChatIds: ReadonlyArray<ThreadId>,
) {
  const now = yield* DateTime.now;
  const planDeletion = Effect.fn("ThreadRetention.planDeletion")(function* (
    deletion: typeof command,
  ) {
    const projection = yield* projectionStore
      .getThreadRecords(deletion.threadId, [
        "runs",
        "attempts",
        "nodes",
        "runtimeRequests",
        "subagents",
        "providerSessions",
      ])
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: deletion.threadId, cause }),
        ),
      );
    return yield* mapDispatchError(command)(
      planThreadDeletion({
        command: deletion,
        projection,
        attachmentIds: yield* projectionStore
          .getThreadAttachmentIds(deletion.threadId)
          .pipe(mapDispatchError(command)),
        now,
        idAllocator,
      }),
    );
  });
  // Checked under the thread lock: a message sent since the client looked keeps the thread.
  if (command.onlyIfUnused === true) {
    const usage = yield* projectionStore
      .getThreadRecords(command.threadId, ["runs", "messages"])
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
    if (usage.runs.length > 0 || usage.messages.length > 0) {
      return { events: [], effects: [] };
    }
  }
  // The dispatch wrapper holds each side chat's lock, so none can commit after this plan.
  const plans = [
    yield* planDeletion(command),
    ...(yield* Effect.forEach(sideChatIds, (threadId) =>
      planDeletion({
        ...command,
        commandId: CommandId.make(`${command.commandId}:side-chat:${threadId}`),
        threadId,
      }),
    )),
  ];
  return {
    events: plans.flatMap((plan) => plan.events),
    effects: plans.flatMap((plan) => plan.effects),
  };
});

const planArchiveCascade = Effect.fn("ThreadRetention.planArchive")(function* (
  deps: ThreadRetentionPlanDeps,
  command: ThreadLifecycleMutationCommand,
  sideChatIds: ReadonlyArray<ThreadId>,
) {
  const { projectionStore } = deps;
  const context = yield* createCommandDispatchContext();
  const { events, effects } = context;
  const findThread = (threadId: ThreadId) =>
    projectionStore.findThread(threadId).pipe(mapProjectionError(threadId));
  const parentArchivedAt = (yield* findThread(command.threadId))?.archivedAt ?? null;
  yield* dispatchArchiveMutation(deps, command, events, effects);
  // Unarchive restores the side chats this parent's archive took, not ones archived before it.
  for (const threadId of sideChatIds) {
    const sideChatArchivedAt = (yield* findThread(threadId))?.archivedAt ?? null;
    const follows =
      command.type === "thread.archive"
        ? sideChatArchivedAt === null
        : sideChatArchivedAt !== null &&
          parentArchivedAt !== null &&
          DateTime.toEpochMillis(sideChatArchivedAt) >= DateTime.toEpochMillis(parentArchivedAt);
    if (!follows) continue;
    // Archive refuses a side chat still waiting on delegated tasks, so it stays active.
    if (command.type === "thread.archive") {
      const { subagents } = yield* projectionStore
        .getThreadRecords(threadId, ["subagents"])
        .pipe(mapDispatchError(command));
      if (hasRunningDelegatedTasks(subagents)) continue;
    }
    yield* dispatchArchiveMutation(
      deps,
      {
        ...command,
        commandId: CommandId.make(`${command.commandId}:side-chat:${threadId}`),
        threadId,
      },
      events,
      effects,
    );
  }
  return yield* finalizeCommandDispatchPlan(context);
});

export function makeThreadRetentionWrites(deps: ThreadRetentionWriteDeps) {
  const { projectionStore, threadDispatch, commit } = deps;
  return ThreadRetentionWrites.of(
    Effect.fn("ThreadRetentionWrites.write")((command) => {
      // The parent lock excludes concurrent side-chat creation; keep lookup errors out of receipt planning.
      const cascade = threadDispatch.withLock(
        command.threadId,
        liveSideChatIds(projectionStore, command.threadId).pipe(
          Effect.flatMap((sideChatIds) =>
            sideChatIds.reduce(
              (locked, childId) => threadDispatch.withLock(childId, locked),
              commit(
                command,
                command.type === "thread.delete"
                  ? planDeleteCascade(deps, command, sideChatIds)
                  : planArchiveCascade(deps, command, sideChatIds),
              ),
            ),
          ),
        ),
      );
      return command.type === "thread.delete" ? threadDispatch.withDeletionLock(cascade) : cascade;
    }),
  );
}
