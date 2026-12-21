import { prepareDispatchSession } from "../../kernel/queue/providerStart.ts";
import type {
  ModelSelection,
  ExecutionAppThread,
  ExecutionContextTransfer,
  ExecutionContextTransferResolution,
  ExecutionProviderThread,
  ExecutionRun,
  ExecutionThreadProjection,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { type CommandPolicyV2 } from "../../policy/CommandPolicy.ts";
import { isActiveRun } from "../../kernel/queue/queueOrder.ts";
import {
  type ContextHandoffServiceV2,
  readForkHistoryItems,
  visibleConversationItems,
  visibleDeltaRunOrdinals,
} from "../../continuity/ContextHandoffService.ts";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import type { ExecutionPolicy } from "../../binding/executionStart.ts";
import { emitCommandEvent } from "../router/context.ts";
import type { CommandDispatchContext } from "../../kernel/commandPlan.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  type OrchestratorProjectionError,
} from "../../kernel/commandErrors.ts";
import {
  forkSourceForTransfer,
  isHandoffSourceRun,
  isStrictForkDispatch,
  lastDeliveredRunForProviderThread,
  rootProviderThreadsForProvider,
} from "../thread/contextTransferState.ts";
import { makePrepareMergeBackHandoff } from "./messageMergeBack.ts";
import { prepareHandoffEvents } from "./messageHandoffEvents.ts";
import type { MessageDispatchCommand } from "./messageDispatchPlanning.ts";

type MessageHandoffDependencies = {
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  readonly contextHandoffService: Pick<
    ContextHandoffServiceV2["Service"],
    "prepareForkDelta" | "prepareProviderHandoff" | "prepareSideChatContext"
  >;
  readonly providerAdapters: Pick<ProviderAdapterRegistryV2["Service"], "get">;
  readonly runtimePolicy: Pick<ExecutionPolicy["Service"], "resolve">;
  readonly commandPolicy: Pick<
    CommandPolicyV2["Service"],
    "ensureContextHandoff" | "decideForkExecution" | "ensureNativeFork" | "readForkBindings"
  >;
  readonly readInheritedItems: (
    thread: ExecutionAppThread,
  ) => Effect.Effect<ReadonlyArray<ExecutionTurnItem>, OrchestratorProjectionError>;

  readonly readHandoffItems: (
    threadId: ThreadId,
    runIds?: ReadonlyArray<RunId | null>,
  ) => Effect.Effect<ReadonlyArray<ExecutionTurnItem>, OrchestratorProjectionError>;
};

type MessageHandoffInput = Pick<CommandDispatchContext, "events"> & {
  readonly command: MessageDispatchCommand;
  readonly projection: ExecutionThreadProjection;
  readonly modelSelection: ModelSelection;
  readonly now: DateTime.Utc;
  readonly ordinal: number;
  readonly runId: RunId;
  readonly contextBoundary: number;
  readonly activeProviderThread: ExecutionProviderThread | undefined;
  readonly pendingForkTransfer: ExecutionContextTransfer | undefined;
  readonly pendingMergeBackTransfer: ExecutionContextTransfer | undefined;
  readonly supersededMergeBackTransfers: ReadonlyArray<ExecutionContextTransfer>;
  readonly latestHandoffRun: ExecutionRun | undefined;
  readonly isProviderSwitch: boolean;
  readonly canResumeAcrossInstances: boolean;
};

type ResolveForkSourceInput = Pick<
  MessageHandoffInput,
  "command" | "projection" | "pendingForkTransfer"
> &
  Pick<MessageHandoffDependencies, "projectionStore" | "commandPolicy">;

type PrepareForkDispatchInput = Pick<
  MessageHandoffInput,
  | "command"
  | "projection"
  | "modelSelection"
  | "now"
  | "ordinal"
  | "runId"
  | "activeProviderThread"
  | "pendingForkTransfer"
  | "isProviderSwitch"
  | "canResumeAcrossInstances"
> &
  Pick<
    MessageHandoffDependencies,
    "idAllocator" | "projectionStore" | "providerAdapters" | "runtimePolicy" | "commandPolicy"
  >;

type PrepareForkContextsInput = Pick<
  MessageHandoffInput,
  "command" | "modelSelection" | "now" | "runId" | "pendingForkTransfer"
> &
  Pick<
    MessageHandoffDependencies,
    "projectionStore" | "contextHandoffService" | "readHandoffItems" | "readInheritedItems"
  > & {
    sourceProjection: Effect.Success<ReturnType<typeof prepareForkDispatch>>["sourceProjection"];
    sourceRun: Effect.Success<ReturnType<typeof prepareForkDispatch>>["sourceRun"];
    sourceProviderThread: ExecutionProviderThread | undefined;
    sourceRunsAfterFork: ReadonlyArray<ExecutionRun>;
    sideChatFork: boolean;
    sideChatWithoutSource: boolean;
    requiresPortableFork: boolean;
    ensuredProviderThread: ExecutionProviderThread;
  };

type PrepareProviderSwitchContextInput = Pick<
  MessageHandoffInput,
  | "command"
  | "projection"
  | "modelSelection"
  | "now"
  | "runId"
  | "contextBoundary"
  | "pendingMergeBackTransfer"
  | "latestHandoffRun"
  | "isProviderSwitch"
  | "canResumeAcrossInstances"
> &
  Pick<
    MessageHandoffDependencies,
    | "idAllocator"
    | "contextHandoffService"
    | "commandPolicy"
    | "readHandoffItems"
    | "readInheritedItems"
  > & {
    targetProviderThread: ExecutionProviderThread | undefined;
    capabilities: Effect.Success<ReturnType<typeof prepareForkDispatch>>["capabilities"];
    ensuredProviderThread: ExecutionProviderThread;
  };

const resolveForkSource = Effect.fnUntraced(function* (input: ResolveForkSourceInput) {
  const { command, projection, pendingForkTransfer, projectionStore, commandPolicy } = input;
  const sourceProjection =
    pendingForkTransfer === undefined
      ? null
      : yield* readTransferSource(projectionStore, pendingForkTransfer);
  const { sourceRun, sourceProviderThread, sourceProviderTurn, sourceProviderTurnId } =
    forkSourceForTransfer(sourceProjection, pendingForkTransfer);
  const strict = yield* isStrictForkDispatch(
    command,
    projection.thread,
    pendingForkTransfer,
    sourceProjection,
    sourceRun,
    sourceProviderThread,
    commandPolicy,
  );
  const sideChatFork =
    !strict && pendingForkTransfer !== undefined && projection.thread.lineage.sideChat === true;
  // Opened during the parent's first turn: the digest is the whole context.
  const sideChatWithoutSource = sideChatFork && pendingForkTransfer.sourcePoint.runId === undefined;
  if (pendingForkTransfer !== undefined) {
    if (!sideChatWithoutSource && (sourceRun === null || sourceProviderThread === undefined)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Pending fork transfer ${pendingForkTransfer.id} has no resolvable source provider thread.`,
      });
    }
    if (pendingForkTransfer.sourceProviderInstanceId === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Pending fork transfer ${pendingForkTransfer.id} has no source provider.`,
      });
    }
  }

  return {
    sourceProjection,
    sourceRun,
    sourceProviderThread,
    sourceProviderTurn,
    sourceProviderTurnId,
    strict,
    sideChatFork,
    sideChatWithoutSource,
  };
});

function withForkedFrom(
  reserved: ExecutionProviderThread,
  sourceProviderThread: ExecutionProviderThread | undefined,
  sourceProviderTurnId: ExecutionProviderThread["forkedFrom"] extends infer T
    ? T extends { readonly providerTurnId?: infer P }
      ? P
      : never
    : never,
): ExecutionProviderThread {
  if (sourceProviderThread === undefined) return reserved;
  return {
    ...reserved,
    forkedFrom: {
      providerThreadId: sourceProviderThread.id,
      ...(sourceProviderTurnId === undefined ? {} : { providerTurnId: sourceProviderTurnId }),
    },
  };
}

const prepareForkDispatch = Effect.fnUntraced(function* (input: PrepareForkDispatchInput) {
  const {
    command,
    projection,
    modelSelection,
    now,
    ordinal,
    runId,
    activeProviderThread,
    pendingForkTransfer,
    isProviderSwitch,
    canResumeAcrossInstances,
    idAllocator,
    providerAdapters,
    runtimePolicy,
    commandPolicy,
  } = input;
  const {
    sourceProjection,
    sourceRun,
    sourceProviderThread,
    sourceProviderTurn,
    sourceProviderTurnId,
    strict,
    sideChatFork,
    sideChatWithoutSource,
  } = yield* resolveForkSource(input);
  const targetProviderThread = strict
    ? undefined
    : isProviderSwitch && !canResumeAcrossInstances
      ? rootProviderThreadsForProvider(projection, modelSelection.instanceId)[0]
      : activeProviderThread;
  const {
    providerThread: reserved,
    checkpointCwd,
    adapter,
    adapterError,
  } = yield* prepareDispatchSession(
    { idAllocator, providerAdapters, runtimePolicy },
    {
      command,
      projection,
      modelSelection,
      now,
      ordinal,
      runId,
      target: targetProviderThread,
      mode: "handoff",
    },
  );
  const capabilities = yield* adapter.getCapabilities().pipe(adapterError);
  const sourceRunsAfterFork =
    sourceProjection === null
      ? []
      : sourceProjection.runs.filter(
          (candidate) => sourceRun === null || candidate.ordinal > sourceRun.ordinal,
        );
  const forkExecution =
    pendingForkTransfer === undefined || sourceRun === null
      ? null
      : yield* mapDispatchError(command)(
          commandPolicy.decideForkExecution({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities,
            sameProvider:
              pendingForkTransfer.sourceProviderInstanceId === modelSelection.instanceId,
            hasStrongNativeSource: sourceProviderThread?.nativeThreadRef?.strength === "strong",
            hasNativeTurnBoundary: strict
              ? sourceProviderTurn?.nativeTurnRef?.strength === "strong"
              : sourceProviderTurn?.nativeTurnRef != null,
            sourceRunStatus: sourceRun.status,
            fromSpecificTurn: true,
            sourceBusy: sourceRunsAfterFork.some(isActiveRun),
            strictNativeFork: strict,
          }),
        );
  const canResolveForkNatively = forkExecution === "native_fork";
  const requiresPortableFork = forkExecution === "portable_context";

  if (canResolveForkNatively) {
    yield* mapDispatchError(command)(
      commandPolicy.ensureNativeFork({
        commandId: command.commandId,
        threadId: command.threadId,
        providerInstanceId: modelSelection.instanceId,
        capabilities,
        fromSpecificTurn: sourceRun !== null,
      }),
    );
  }

  const ensuredProviderThread = withForkedFrom(
    reserved,
    targetProviderThread === undefined && canResolveForkNatively ? sourceProviderThread : undefined,
    sourceProviderTurnId,
  );

  return {
    sourceProjection,
    sourceRun,
    sourceProviderThread,
    sourceRunsAfterFork,
    sideChatFork,
    sideChatWithoutSource,
    strict,
    targetProviderThread,
    checkpointCwd,
    capabilities,
    canResolveForkNatively,
    requiresPortableFork,
    ensuredProviderThread,
  };
});

const prepareForkContexts = Effect.fnUntraced(function* (input: PrepareForkContextsInput) {
  const {
    command,
    modelSelection,
    now,
    runId,
    pendingForkTransfer,
    projectionStore,
    contextHandoffService,
    readHandoffItems,
    readInheritedItems,
    sourceProjection,
    sourceRun,
    sourceProviderThread,
    sourceRunsAfterFork,
    sideChatFork,
    sideChatWithoutSource,
    requiresPortableFork,
    ensuredProviderThread,
  } = input;
  const portableForkItems =
    !requiresPortableFork || sourceProjection === null || sourceRun === null
      ? []
      : yield* readForkHistoryItems(projectionStore, sourceProjection, sourceRun).pipe(
          mapProjectionError(sourceProjection.thread.id),
        );
  const portableForkHandoff =
    !requiresPortableFork ||
    pendingForkTransfer === undefined ||
    sourceProjection === null ||
    sourceRun === null
      ? null
      : yield* contextHandoffService
          .prepareProviderHandoff({
            threadId: command.threadId,
            sourceThreadId: sourceProjection.thread.id,
            targetRunId: runId,
            transferId: pendingForkTransfer.id,
            fromProviderThreadIds:
              sourceProviderThread === undefined ? [] : [sourceProviderThread.id],
            toProviderThreadId: ensuredProviderThread.id,
            fromProviderInstanceId: sourceRun.providerInstanceId,
            toProviderInstanceId: modelSelection.instanceId,
            coveredRunOrdinals: visibleDeltaRunOrdinals(sourceProjection, portableForkItems),
            strategy: "full_thread_summary",
            items: portableForkItems,
            runs: sourceProjection.runs,
            createdAt: now,
          })
          .pipe(mapDispatchError(command));
  // Queued messages have not reached the main thread yet.
  const sideChatParentRunIds = sourceRunsAfterFork
    .filter((run) => run.status !== "queued")
    .map((run) => run.id);
  const sideChatParentItems =
    !sideChatFork || sourceProjection === null
      ? []
      : [
          ...(sideChatWithoutSource ? yield* readInheritedItems(sourceProjection.thread) : []),
          ...(sideChatParentRunIds.length === 0
            ? []
            : visibleConversationItems(
                sourceProjection,
                yield* readHandoffItems(sourceProjection.thread.id, sideChatParentRunIds),
              )),
        ];
  // The framing note goes in even when the parent has no activity after the fork point.
  const sideChatContextHandoff =
    !sideChatFork || pendingForkTransfer === undefined || sourceProjection === null
      ? null
      : yield* contextHandoffService
          .prepareSideChatContext({
            threadId: command.threadId,
            parentThreadId: sourceProjection.thread.id,
            targetRunId: runId,
            transferId: pendingForkTransfer.id,
            toProviderThreadId: ensuredProviderThread.id,
            fromProviderInstanceId:
              pendingForkTransfer.sourceProviderInstanceId ?? modelSelection.instanceId,
            toProviderInstanceId: modelSelection.instanceId,
            coveredRunOrdinals: visibleDeltaRunOrdinals(sourceProjection, sideChatParentItems),
            parentItems: sideChatParentItems,
            createdAt: now,
          })
          .pipe(mapDispatchError(command));

  return { portableForkHandoff, sideChatContextHandoff };
});

const prepareProviderSwitchContext = Effect.fnUntraced(function* (
  input: PrepareProviderSwitchContextInput,
) {
  const {
    command,
    projection,
    modelSelection,
    now,
    runId,
    contextBoundary,
    pendingMergeBackTransfer,
    latestHandoffRun,
    isProviderSwitch,
    canResumeAcrossInstances,
    idAllocator,
    contextHandoffService,
    commandPolicy,
    readHandoffItems,
    readInheritedItems,
    targetProviderThread,
    capabilities,
    ensuredProviderThread,
  } = input;
  const requiresFullProviderSwitchContext =
    isProviderSwitch && pendingMergeBackTransfer !== undefined;
  const targetLastCompletedRun =
    targetProviderThread === undefined
      ? undefined
      : lastDeliveredRunForProviderThread(projection, targetProviderThread.id);
  const providerSwitchCoveredRuns =
    !isProviderSwitch || canResumeAcrossInstances || latestHandoffRun === undefined
      ? []
      : projection.runs.filter(
          (run) =>
            isHandoffSourceRun(run) &&
            run.ordinal >= contextBoundary &&
            run.ordinal >
              (requiresFullProviderSwitchContext ? 0 : (targetLastCompletedRun?.ordinal ?? 0)) &&
            run.ordinal <= latestHandoffRun.ordinal,
        );
  const providerSwitchNeedsFullContext =
    targetProviderThread === undefined ||
    targetProviderThread.nativeThreadRef === null ||
    requiresFullProviderSwitchContext;
  const providerSwitchItems =
    providerSwitchCoveredRuns.length === 0
      ? []
      : [
          ...(providerSwitchNeedsFullContext && contextBoundary === 0
            ? yield* readInheritedItems(projection.thread)
            : []),
          ...(yield* readHandoffItems(
            command.threadId,
            providerSwitchCoveredRuns.map((run) => run.id),
          )),
        ];
  const providerSwitchTransferId =
    providerSwitchCoveredRuns.length === 0 || latestHandoffRun === undefined
      ? null
      : yield* mapDispatchError(command)(
          idAllocator.allocate.contextTransfer({
            sourceThreadId: command.threadId,
            targetThreadId: command.threadId,
            type: "provider_handoff",
          }),
        );
  if (providerSwitchTransferId !== null) {
    yield* mapDispatchError(command)(
      commandPolicy.ensureContextHandoff({
        commandId: command.commandId,
        threadId: command.threadId,
        providerInstanceId: modelSelection.instanceId,
        capabilities,
        strategy: providerSwitchNeedsFullContext ? "full_thread_summary" : "delta_context",
      }),
    );
  }
  const providerSwitchHandoff =
    providerSwitchTransferId === null || latestHandoffRun === undefined
      ? null
      : yield* contextHandoffService
          .prepareProviderHandoff({
            threadId: command.threadId,
            targetRunId: runId,
            transferId: providerSwitchTransferId,
            fromProviderThreadIds: Array.from(
              new Set(
                providerSwitchCoveredRuns.flatMap((run) =>
                  run.providerThreadId === null ? [] : [run.providerThreadId],
                ),
              ),
            ),
            toProviderThreadId: ensuredProviderThread.id,
            fromProviderInstanceId: latestHandoffRun.providerInstanceId,
            toProviderInstanceId: modelSelection.instanceId,
            coveredRunOrdinals: {
              from: providerSwitchCoveredRuns[0]!.ordinal,
              to: providerSwitchCoveredRuns.at(-1)!.ordinal,
            },
            strategy: providerSwitchNeedsFullContext
              ? "full_thread_summary"
              : "delta_since_target_last_seen",
            items: providerSwitchItems,
            runs: projection.runs,
            createdAt: now,
          })
          .pipe(mapDispatchError(command));

  return {
    requiresFullProviderSwitchContext,
    targetLastCompletedRun,
    providerSwitchCoveredRuns,
    providerSwitchTransferId,
    providerSwitchHandoff,
  };
});

const prepareHandoff = Effect.fnUntraced(function* (
  dependencies: MessageHandoffDependencies,
  prepareMergeBackHandoff: ReturnType<typeof makePrepareMergeBackHandoff>,
  input: MessageHandoffInput,
) {
  const {
    command,
    events,
    modelSelection,
    now,
    ordinal,
    runId,
    pendingForkTransfer,
    pendingMergeBackTransfer,
  } = input;
  const { idAllocator } = dependencies;

  const fork = yield* prepareForkDispatch({ ...dependencies, ...input });
  const {
    sourceRun,
    sideChatFork,
    sideChatWithoutSource,
    strict,
    checkpointCwd,
    capabilities,
    canResolveForkNatively,
    ensuredProviderThread,
  } = fork;
  const forkContexts = yield* prepareForkContexts({ ...dependencies, ...input, ...fork });
  const { portableForkHandoff, sideChatContextHandoff } = forkContexts;
  const providerSwitch = yield* prepareProviderSwitchContext({
    ...dependencies,
    ...input,
    ...fork,
  });
  const { providerSwitchCoveredRuns, providerSwitchHandoff } = providerSwitch;
  const providerThread: ExecutionProviderThread = {
    ...ensuredProviderThread,
    status: ensuredProviderThread.status === "error" ? "error" : "active",
    firstRunOrdinal: ensuredProviderThread.firstRunOrdinal ?? ordinal,
    lastRunOrdinal: ordinal,
    handoffIds: [
      ...ensuredProviderThread.handoffIds,
      ...[portableForkHandoff, sideChatContextHandoff, providerSwitchHandoff].flatMap((handoff) =>
        handoff === null ? [] : [handoff.id],
      ),
    ],
    updatedAt: now,
  };

  const emitEvent = emitCommandEvent(idAllocator, events, command);
  const { mergeBackHandoff, mergeBackSourceRun } = yield* prepareMergeBackHandoff({
    command,
    pendingMergeBackTransfer,
    modelSelection,
    now,
    runId,
    toProviderThreadId: providerThread.id,
    capabilities,
  });
  // A side chat's "Context from" divider already marks its copied context.
  const activeHandoff =
    (sideChatFork ? null : portableForkHandoff) ?? mergeBackHandoff ?? providerSwitchHandoff;
  const handoffSourceRuns =
    portableForkHandoff !== null
      ? sourceRun === null
        ? []
        : [sourceRun]
      : providerSwitchHandoff === null
        ? mergeBackSourceRun === null
          ? []
          : [mergeBackSourceRun]
        : providerSwitchCoveredRuns;
  const nativeForkResolution: ExecutionContextTransferResolution | null =
    strict || !canResolveForkNatively || providerThread.nativeThreadRef === null
      ? null
      : {
          strategy: "native_fork",
          providerThreadRef: providerThread.nativeThreadRef,
        };
  const portableForkContext =
    portableForkHandoff ?? (sideChatWithoutSource ? sideChatContextHandoff : null);
  const portableForkResolution: ExecutionContextTransferResolution | null =
    pendingForkTransfer === undefined || portableForkContext === null
      ? null
      : {
          strategy: "portable_context",
          contextHandoffId: portableForkContext.id,
        };

  const { emitBeforeRun, consumeFork } = prepareHandoffEvents({
    ...dependencies,
    ...input,
    ...fork,
    ...forkContexts,
    ...providerSwitch,
    providerThread,
    emitEvent,
    mergeBackHandoff,
    nativeForkResolution,
    portableForkResolution,
  });
  return {
    providerThread,
    checkpointCwd,
    contextHandoffId:
      portableForkHandoff?.id ?? providerSwitchHandoff?.id ?? mergeBackHandoff?.id ?? null,
    sourceModelSelection: sideChatFork ? undefined : sourceRun?.modelSelection,
    activeHandoff,
    handoffSourceRuns,
    handoffTitle:
      portableForkHandoff !== null
        ? "Fork context"
        : providerSwitchHandoff !== null
          ? "Provider handoff"
          : "Merge-back context",
    emitBeforeRun,
    consumeFork,
  };
});

const readTransferSource = (
  projectionStore: MessageHandoffDependencies["projectionStore"],
  transfer: ExecutionContextTransfer,
) =>
  projectionStore
    .getThreadRecords(transfer.sourceThreadId, [
      "runs",
      "attempts",
      "providerThreads",
      "providerTurns",
    ])
    .pipe(mapProjectionError(transfer.sourceThreadId));

export function makeMessageHandoffStart(dependencies: MessageHandoffDependencies) {
  const prepareMergeBackHandoff = makePrepareMergeBackHandoff(dependencies);

  // Handoff preparation and transfer events are part of the message dispatch span.
  return (input: MessageHandoffInput) =>
    prepareHandoff(dependencies, prepareMergeBackHandoff, input);
}
