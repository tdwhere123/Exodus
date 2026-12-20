import type {
  OrchestrationV2Command,
  OrchestrationV2ContextTransfer,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { ThreadId, RunId } from "@exodus/contracts/protocol/identity";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { orchestrationV2WorktreePending } from "@exodus/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import {
  type ContextHandoffServiceV2,
  readOwnHistoryItems,
  visibleDeltaRunOrdinals,
} from "../../continuity/ContextHandoffService.ts";
import { forkProviderTurns, type ThreadForkServiceV2 } from "../../continuity/ThreadForkService.ts";
import { emitCommandEvent, getProjectionWithPendingCommandEvents } from "../router/context.ts";
import { refuseAboveDispatchModeLimit } from "../../../kernel/commandScope.ts";
import {
  appendContextHandoffId,
  contextSourcePointForRun,
  mergeBackReservationHeld,
  providerThreadForRun,
  providerTurnForRun,
  runForSourcePoint,
  StrictNativeForkRequested,
} from "./contextTransferState.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  OrchestratorThreadAlreadyExistsError,
  type OrchestratorV2Error,
} from "../../../kernel/commandErrors.ts";

export interface ContextTransferCommandDeps {
  readonly workspaceIsHeld: (threadId: ThreadId) => Effect.Effect<boolean>;
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadForkService: ThreadForkServiceV2["Service"];
  readonly contextHandoffService: Pick<ContextHandoffServiceV2["Service"], "prepareForkDelta">;
  readonly acceptDelegatedCompletionDelivery: (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "messages" | "subagents"
    >;
    readonly messageId: OrchestrationV2ConversationMessage["id"];
    readonly now: DateTime.Utc;
  }) => Effect.Effect<RunId | undefined, OrchestratorV2Error>;
}

const isOrchestratorDispatchError = Schema.is(OrchestratorDispatchError);

type MergeBackCommand = Extract<OrchestrationV2Command, { readonly type: "thread.merge_back" }>;
type MergeBackSource = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "checkpoints"
  | "attempts"
  | "providerThreads"
  | "providerTurns"
  | "contextTransfers"
>;
type MergeBackTarget = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "runs" | "contextTransfers" | "contextHandoffs" | "providerThreads"
>;

function reservedQueuedRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "contextHandoffs">,
  transfer: OrchestrationV2ContextTransfer,
) {
  if (transfer.targetRunId === null) return undefined;
  const run = projection.runs.find((candidate) => candidate.id === transfer.targetRunId);
  if (run === undefined || !mergeBackReservationHeld(run.status)) return undefined;
  return {
    run,
    handoff: projection.contextHandoffs.find((candidate) => candidate.id === run.contextHandoffId),
  };
}

function refuseMergeBack(
  command: MergeBackCommand,
  sourceProjection: MergeBackSource,
  targetProjection: MergeBackTarget,
) {
  if (
    sourceProjection.thread.lineage.relationshipToParent !== "fork" ||
    sourceProjection.thread.lineage.parentThreadId !== command.targetThreadId
  ) {
    return new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Thread ${command.sourceThreadId} is not a fork of ${command.targetThreadId}.`,
    });
  }
  if (
    targetProjection.contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.status === "pending" &&
        transfer.targetThreadId === command.targetThreadId &&
        transfer.sourceThreadId !== command.sourceThreadId,
    )
  ) {
    return new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Thread ${command.targetThreadId} already has pending context from another side chat or fork. Send a message there first.`,
    });
  }
  const sourceRun = runForSourcePoint(sourceProjection, command.sourcePoint);
  if (sourceRun === null) {
    return new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `No stable source run was found for merge-back source ${command.sourcePoint.type}.`,
    });
  }
  if (sourceRun.status !== "completed" && sourceRun.status !== "waiting") {
    return new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Merge-back source run ${sourceRun.id} is ${sourceRun.status}; only provider-finished runs are supported.`,
    });
  }
  const forkTransfer = sourceProjection.contextTransfers.findLast(
    (transfer) =>
      transfer.type === "fork" &&
      transfer.sourceThreadId === command.targetThreadId &&
      transfer.targetThreadId === command.sourceThreadId,
  );
  if (forkTransfer === undefined) {
    return new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `No fork transfer exists between ${command.targetThreadId} and ${command.sourceThreadId}.`,
    });
  }
  return { sourceRun, forkTransfer };
}

const prepareReboundMergeBackHandoff = Effect.fn("Orchestrator.prepareReboundMergeBackHandoff")(
  function* (
    projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
    contextHandoffService: Pick<ContextHandoffServiceV2["Service"], "prepareForkDelta">,
    command: MergeBackCommand,
    sourceProjection: MergeBackSource,
    sourceRun: MergeBackSource["runs"][number],
    reserved: NonNullable<ReturnType<typeof reservedQueuedRun>>,
    transferId: OrchestrationV2ContextTransfer["id"],
    now: DateTime.Utc,
  ) {
    const sourceProviderThread = providerThreadForRun(sourceProjection, sourceRun);
    if (sourceProviderThread === undefined || reserved.run.providerThreadId === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          sourceProviderThread === undefined
            ? `Cannot rebind queued merge-back: source run ${sourceRun.id} has no resolvable provider thread.`
            : `Cannot rebind queued merge-back: queued run ${reserved.run.id} has no provider thread.`,
      });
    }
    const mergeBackDeltaItems = yield* readOwnHistoryItems(
      projectionStore,
      sourceProjection,
      sourceRun,
    ).pipe(mapProjectionError(command.sourceThreadId));
    return yield* contextHandoffService
      .prepareForkDelta({
        sourceThreadId: command.sourceThreadId,
        targetThreadId: command.targetThreadId,
        targetRunId: reserved.run.id,
        transferId,
        fromProviderThreadIds: [sourceProviderThread.id],
        toProviderThreadId: reserved.run.providerThreadId,
        fromProviderInstanceId: sourceRun.providerInstanceId,
        toProviderInstanceId: reserved.run.modelSelection.instanceId,
        coveredRunOrdinals: visibleDeltaRunOrdinals(sourceProjection, mergeBackDeltaItems),
        deltaItems: mergeBackDeltaItems,
        createdAt: now,
      })
      .pipe(mapDispatchError(command));
  },
);

const emitPlannedMergeBack = Effect.fnUntraced(function* (input: {
  readonly command: MergeBackCommand;
  readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  readonly contextHandoffService: Pick<ContextHandoffServiceV2["Service"], "prepareForkDelta">;
  readonly sourceProjection: MergeBackSource;
  readonly targetProjection: MergeBackTarget;
  readonly sourceRun: MergeBackSource["runs"][number];
  readonly forkTransfer: OrchestrationV2ContextTransfer;
  readonly now: DateTime.Utc;
}) {
  const {
    command,
    events,
    idAllocator,
    projectionStore,
    contextHandoffService,
    sourceProjection,
    targetProjection,
    sourceRun,
    forkTransfer,
    now,
  } = input;
  const emitEvent = emitCommandEvent(idAllocator, events, command);
  const transferId = yield* mapDispatchError(command)(
    idAllocator.allocate.contextTransfer({
      sourceThreadId: command.sourceThreadId,
      targetThreadId: command.targetThreadId,
      type: "merge_back",
    }),
  );
  const pendingMergeBackTransfersForPair = targetProjection.contextTransfers.filter(
    (transfer) =>
      transfer.type === "merge_back" &&
      transfer.status === "pending" &&
      transfer.sourceThreadId === command.sourceThreadId &&
      transfer.targetThreadId === command.targetThreadId,
  );
  const reserved = pendingMergeBackTransfersForPair
    .map((transfer) => reservedQueuedRun(targetProjection, transfer))
    .find((candidate) => candidate !== undefined);
  const sourceProviderThread = providerThreadForRun(sourceProjection, sourceRun);
  const transfer: OrchestrationV2ContextTransfer = {
    id: transferId,
    type: "merge_back",
    sourceThreadId: command.sourceThreadId,
    targetThreadId: command.targetThreadId,
    sourcePoint: contextSourcePointForRun(sourceProjection, sourceRun),
    basePoint: forkTransfer.sourcePoint,
    sourceProviderInstanceId: sourceRun.providerInstanceId,
    targetProviderInstanceId: targetProjection.thread.modelSelection.instanceId,
    targetRunId: reserved?.run.id ?? null,
    status: "pending",
    resolution: null,
    createdBy: command.createdBy,
    error:
      sourceProviderThread === undefined ? "Source merge-back run has no provider thread." : null,
    createdAt: now,
    updatedAt: now,
    consumedAt: null,
  };
  const reboundHandoff =
    reserved === undefined
      ? null
      : yield* prepareReboundMergeBackHandoff(
          projectionStore,
          contextHandoffService,
          command,
          sourceProjection,
          sourceRun,
          reserved,
          transferId,
          now,
        );
  for (const pendingTransfer of pendingMergeBackTransfersForPair) {
    yield* emitEvent({
      type: "context-transfer.updated",
      threadId: command.targetThreadId,
      providerInstanceId: sourceRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...pendingTransfer,
        status: "superseded",
        error: `Superseded by merge-back transfer ${transferId}.`,
        updatedAt: now,
      },
    });
    const bound = reservedQueuedRun(targetProjection, pendingTransfer);
    if (bound?.handoff !== undefined && bound.handoff.status === "ready") {
      yield* emitEvent({
        type: "context-handoff.updated",
        threadId: command.targetThreadId,
        runId: bound.run.id,
        providerInstanceId: bound.run.providerInstanceId,
        occurredAt: now,
        payload: { ...bound.handoff, status: "superseded", updatedAt: now },
      });
    }
  }
  yield* emitEvent({
    type: "context-transfer.created",
    threadId: command.targetThreadId,
    providerInstanceId: sourceRun.providerInstanceId,
    occurredAt: now,
    payload: transfer,
  });
  if (reserved !== undefined && reboundHandoff !== null) {
    yield* emitReboundMergeBackReservation({
      emitEvent,
      targetProjection,
      reserved,
      reboundHandoff,
      now,
    });
  }
});

const emitReboundMergeBackReservation = Effect.fnUntraced(function* (input: {
  readonly emitEvent: ReturnType<typeof emitCommandEvent>;
  readonly targetProjection: MergeBackTarget;
  readonly reserved: NonNullable<ReturnType<typeof reservedQueuedRun>>;
  readonly reboundHandoff: NonNullable<
    Effect.Success<ReturnType<typeof prepareReboundMergeBackHandoff>>
  >;
  readonly now: DateTime.Utc;
}) {
  const { emitEvent, targetProjection, reserved, reboundHandoff, now } = input;
  const providerThread = targetProjection.providerThreads.find(
    (candidate) => candidate.id === reserved.run.providerThreadId,
  );
  yield* emitEvent({
    type: "context-handoff.updated",
    threadId: reserved.run.threadId,
    runId: reserved.run.id,
    providerInstanceId: reserved.run.providerInstanceId,
    occurredAt: now,
    payload: reboundHandoff,
  });
  if (providerThread !== undefined) {
    yield* emitEvent({
      type: "provider-thread.updated",
      threadId: reserved.run.threadId,
      providerInstanceId: reserved.run.providerInstanceId,
      occurredAt: now,
      payload: {
        ...providerThread,
        handoffIds: appendContextHandoffId(providerThread.handoffIds, reboundHandoff.id),
        updatedAt: now,
      },
    });
  }
  yield* emitEvent({
    type: "run.updated",
    threadId: reserved.run.threadId,
    runId: reserved.run.id,
    providerInstanceId: reserved.run.providerInstanceId,
    occurredAt: now,
    payload: { ...reserved.run, contextHandoffId: reboundHandoff.id },
  });
});

const unreadySideChatError = (
  command: Extract<OrchestrationV2Command, { readonly type: "thread.fork" }>,
  worktreePath: string | null,
) => {
  const status = worktreePath === null ? "has no worktree yet" : "is still preparing its worktree";
  return new OrchestratorDispatchError({
    commandId: command.commandId,
    commandType: command.type,
    cause: `Thread ${command.sourceThreadId} ${status}. Start the side chat once its worktree is set up.`,
  });
};

export function makeContextTransferCommands(deps: ContextTransferCommandDeps) {
  const { projectionStore, idAllocator, threadForkService, acceptDelegatedCompletionDelivery } =
    deps;

  const dispatchThreadFork = Effect.fn("orchestrationV2.dispatch.threadFork")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.fork" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.source_thread_id": command.sourceThreadId,
      "orchestration_v2.target_thread_id": command.targetThreadId,
      "orchestration_v2.source_point_type": command.sourcePoint.type,
    });

    const sourceProjection = yield* projectionStore
      .getThreadRecords(command.sourceThreadId, [
        "runs",
        ...(command.sourcePoint.type === "checkpoint" ? (["checkpoints"] as const) : []),
        "providerThreads",
        "providerTurns",
        "attempts",
      ])
      .pipe(mapProjectionError(command.sourceThreadId));
    // Read under the source's lock; validate the modes copied here, not an earlier read.
    yield* refuseAboveDispatchModeLimit(command, command.sourceThreadId, sourceProjection.thread);
    if (sourceProjection.thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.sourceThreadId} was deleted.`,
      });
    }
    // A recorded path can still be rolled back while blocking setup is in progress.
    if (
      command.sideChat === true &&
      (orchestrationV2WorktreePending(
        sourceProjection.thread.worktreePath,
        sourceProjection.runs,
      ) ||
        (yield* deps.workspaceIsHeld(command.sourceThreadId)))
    ) {
      return yield* unreadySideChatError(command, sourceProjection.thread.worktreePath);
    }
    if (
      (yield* projectionStore
        .findThread(command.targetThreadId)
        .pipe(mapProjectionError(command.targetThreadId))) !== null
    ) {
      return yield* new OrchestratorThreadAlreadyExistsError({
        commandId: command.commandId,
        threadId: command.targetThreadId,
      });
    }

    const sourceRun = runForSourcePoint(sourceProjection, command.sourcePoint);
    const strictNativeFork = yield* StrictNativeForkRequested;
    yield* Effect.annotateCurrentSpan("orchestration_v2.source_run_id", sourceRun?.id ?? null);
    yield* Effect.annotateCurrentSpan("orchestration_v2.strict_fork", strictNativeFork);

    const sourceProviderThread =
      sourceRun === null ? undefined : providerThreadForRun(sourceProjection, sourceRun);
    const sourceProviderTurn =
      sourceRun === null ? undefined : providerTurnForRun(sourceProjection, sourceRun);
    const now = command.createdAt ?? (yield* DateTime.now);
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    const transferId = yield* mapDispatchError(command)(
      idAllocator.allocate.contextTransfer({
        sourceThreadId: sourceProjection.thread.id,
        targetThreadId: command.targetThreadId,
        type: "fork",
      }),
    );
    const { targetThread, transfer } = yield* threadForkService
      .plan({
        sourceProjection,
        sourceRun,
        sourcePointType: command.sourcePoint.type,
        sourceProviderThread,
        sourceProviderTurn,
        sourceProviderTurns: forkProviderTurns(sourceProjection),
        sourceTokenUsage: sourceProviderTurn?.tokenUsage,
        canonicalSourcePoint:
          sourceRun === null
            ? { threadId: sourceProjection.thread.id }
            : contextSourcePointForRun(sourceProjection, sourceRun),
        transferId,
        targetThreadId: command.targetThreadId,
        strictNativeFork,
        ...(command.title === undefined ? {} : { title: command.title }),
        // A legacy side chat may open during the parent's first turn and start from a digest.
        ...(command.sideChat && (sourceRun !== null || command.sourcePoint.type === "latest_stable")
          ? { sideChat: true }
          : {}),
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        createdAt: now,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: cause._tag === "ThreadForkPlanError" ? (cause.cause ?? cause) : cause,
            }),
        ),
      );

    yield* emitEvent({
      type: "thread.created",
      threadId: command.targetThreadId,
      providerInstanceId: targetThread.providerInstanceId,
      occurredAt: now,
      payload: targetThread,
    });
    yield* emitEvent({
      type: "context-transfer.created",
      threadId: command.targetThreadId,
      providerInstanceId: transfer.sourceProviderInstanceId ?? targetThread.providerInstanceId,
      occurredAt: now,
      payload: transfer,
    });
  });

  const dispatchThreadMergeBack = Effect.fn("orchestrationV2.dispatch.threadMergeBack")(function* (
    command: MergeBackCommand,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.source_thread_id": command.sourceThreadId,
      "orchestration_v2.target_thread_id": command.targetThreadId,
      "orchestration_v2.source_point_type": command.sourcePoint.type,
    });
    const sourceProjection = yield* projectionStore
      .getThreadRecords(command.sourceThreadId, [
        "runs",
        "checkpoints",
        "providerThreads",
        "providerTurns",
        "attempts",
        "contextTransfers",
      ])
      .pipe(mapProjectionError(command.sourceThreadId));
    yield* refuseAboveDispatchModeLimit(command, command.sourceThreadId, sourceProjection.thread);
    const targetProjection = yield* projectionStore
      .getThreadRecords(command.targetThreadId, [
        "runs",
        "contextTransfers",
        "contextHandoffs",
        "providerThreads",
      ])
      .pipe(mapProjectionError(command.targetThreadId));
    const admitted = refuseMergeBack(command, sourceProjection, targetProjection);
    if (isOrchestratorDispatchError(admitted)) return yield* admitted;
    yield* emitPlannedMergeBack({
      command,
      events,
      idAllocator,
      projectionStore,
      contextHandoffService: deps.contextHandoffService,
      sourceProjection,
      targetProjection,
      sourceRun: admitted.sourceRun,
      forkTransfer: admitted.forkTransfer,
      now: command.createdAt ?? (yield* DateTime.now),
    });
  });

  const dispatchNotificationAccepted = Effect.fn("orchestrationV2.notificationAccepted")(function* (
    command: Extract<OrchestrationV2Command, { type: "notification.delivery.accept" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* getProjectionWithPendingCommandEvents(
      projectionStore,
      command.threadId,
      events,
    );
    const now = yield* DateTime.now;
    const parentRunId = yield* acceptDelegatedCompletionDelivery({
      command,
      events,
      projection,
      messageId: command.messageId,
      now,
    });
    if (parentRunId === undefined) {
      yield* emitCommandEvent(
        idAllocator,
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: projection.thread,
      });
    }
    return parentRunId;
  });

  return {
    dispatchThreadFork,
    dispatchThreadMergeBack,
    dispatchNotificationAccepted,
  };
}
