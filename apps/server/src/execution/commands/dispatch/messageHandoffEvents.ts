import type {
  ExecutionContextHandoff,
  ExecutionContextTransfer,
  ExecutionContextTransferResolution,
  ExecutionProviderThread,
  ExecutionRun,
  ExecutionThreadProjection,
  ModelSelection,
} from "@exodus/contracts/execution";
import type { ContextTransferId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type { CommandDispatchContext } from "../../kernel/commandPlan.ts";
import type { emitCommandEvent } from "../router/context.ts";
import { contextSourcePointForRun } from "../thread/contextTransferState.ts";
import { emitMergeBackConsumption } from "./messageMergeBack.ts";
import type { MessageDispatchCommand } from "./messageDispatchPlanning.ts";

export type PrepareHandoffEventsInput = Pick<CommandDispatchContext, "events"> & {
  readonly command: MessageDispatchCommand;
  readonly projection: ExecutionThreadProjection;
  readonly modelSelection: ModelSelection;
  readonly now: DateTime.Utc;
  readonly runId: RunId;
  readonly pendingForkTransfer: ExecutionContextTransfer | undefined;
  readonly pendingMergeBackTransfer: ExecutionContextTransfer | undefined;
  readonly supersededMergeBackTransfers: ReadonlyArray<ExecutionContextTransfer>;
  readonly latestHandoffRun: ExecutionRun | undefined;
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly canResolveForkNatively: boolean;
  readonly portableForkHandoff: ExecutionContextHandoff | null;
  readonly sideChatContextHandoff: ExecutionContextHandoff | null;
  readonly requiresFullProviderSwitchContext: boolean;
  readonly targetLastCompletedRun: ExecutionRun | undefined;
  readonly providerSwitchTransferId: ContextTransferId | null;
  readonly providerSwitchHandoff: ExecutionContextHandoff | null;
  readonly providerThread: ExecutionProviderThread;
  readonly emitEvent: ReturnType<typeof emitCommandEvent>;
  readonly mergeBackHandoff: ExecutionContextHandoff | null;
  readonly nativeForkResolution: ExecutionContextTransferResolution | null;
  readonly portableForkResolution: ExecutionContextTransferResolution | null;
};

type EmitHandoffBeforeRunInput = Omit<PrepareHandoffEventsInput, "nativeForkResolution"> & {
  readonly updateTransfer: (
    payload: ExecutionContextTransfer,
  ) => ReturnType<ReturnType<typeof emitCommandEvent>>;
  readonly publishHandoff: (
    payload: ExecutionContextHandoff,
  ) => ReturnType<ReturnType<typeof emitCommandEvent>>;
  readonly transferEvent: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly providerInstanceId: ModelSelection["instanceId"];
    readonly occurredAt: DateTime.Utc;
  };
};

// Runs inside the parent message dispatch span.
const emitHandoffBeforeRun = Effect.fnUntraced(function* (input: EmitHandoffBeforeRunInput) {
  const {
    command,
    events,
    projection,
    modelSelection,
    now,
    runId,
    pendingForkTransfer,
    pendingMergeBackTransfer,
    supersededMergeBackTransfers,
    latestHandoffRun,
    idAllocator,
    canResolveForkNatively,
    portableForkHandoff,
    sideChatContextHandoff,
    requiresFullProviderSwitchContext,
    targetLastCompletedRun,
    providerSwitchTransferId,
    providerSwitchHandoff,
    providerThread,
    emitEvent,
    mergeBackHandoff,
    portableForkResolution,
    updateTransfer,
    publishHandoff,
    transferEvent,
  } = input;
  if (pendingForkTransfer !== undefined && canResolveForkNatively) {
    yield* updateTransfer({
      ...pendingForkTransfer,
      targetProviderInstanceId: modelSelection.instanceId,
      targetRunId: runId,
      status: "pending",
      resolution: null,
      error: null,
      updatedAt: now,
    });
  }
  if (pendingForkTransfer !== undefined && portableForkResolution !== null) {
    yield* updateTransfer({
      ...pendingForkTransfer,
      targetProviderInstanceId: modelSelection.instanceId,
      targetRunId: runId,
      status: "resolved_portable",
      resolution: portableForkResolution,
      error: null,
      updatedAt: now,
    });
  }
  yield* emitEvent({
    type: "provider-thread.updated",
    threadId: command.threadId,
    providerInstanceId: modelSelection.instanceId,
    occurredAt: now,
    payload: providerThread,
  });
  for (const handoff of [portableForkHandoff, sideChatContextHandoff]) {
    if (handoff !== null) {
      yield* publishHandoff(handoff);
    }
  }
  if (
    providerSwitchTransferId !== null &&
    providerSwitchHandoff !== null &&
    latestHandoffRun !== undefined
  ) {
    const transfer: ExecutionContextTransfer = {
      id: providerSwitchTransferId,
      type: "provider_handoff",
      sourceThreadId: command.threadId,
      targetThreadId: command.threadId,
      sourcePoint: contextSourcePointForRun(projection, latestHandoffRun),
      basePoint:
        requiresFullProviderSwitchContext || targetLastCompletedRun === undefined
          ? null
          : contextSourcePointForRun(projection, targetLastCompletedRun),
      sourceProviderInstanceId: latestHandoffRun.providerInstanceId,
      targetProviderInstanceId: modelSelection.instanceId,
      targetRunId: runId,
      status: "consumed",
      resolution: {
        strategy:
          providerSwitchHandoff.strategy === "full_thread_summary"
            ? "portable_context"
            : "delta_context",
        contextHandoffId: providerSwitchHandoff.id,
      },
      createdBy: command.createdBy,
      error: null,
      createdAt: now,
      updatedAt: now,
      consumedAt: now,
    };
    yield* emitEvent({
      type: "context-transfer.created",
      ...transferEvent,
      payload: transfer,
    });
    yield* publishHandoff(providerSwitchHandoff);
  }
  yield* emitMergeBackConsumption({
    idAllocator,
    events,
    command,
    modelSelection,
    now,
    runId,
    pendingMergeBackTransfer,
    supersededMergeBackTransfers,
    mergeBackHandoff,
  });
});

export function prepareHandoffEvents(input: PrepareHandoffEventsInput) {
  const {
    command,
    modelSelection,
    now,
    runId,
    pendingForkTransfer,
    emitEvent,
    nativeForkResolution,
    portableForkResolution,
  } = input;
  const transferEvent = {
    threadId: command.threadId,
    runId,
    providerInstanceId: modelSelection.instanceId,
    occurredAt: now,
  };
  const publishHandoff = (payload: ExecutionContextHandoff) =>
    emitEvent({ type: "context-handoff.updated", ...transferEvent, payload });
  const updateTransfer = (payload: ExecutionContextTransfer) =>
    emitEvent({ type: "context-transfer.updated", ...transferEvent, payload });

  // Resolve transfers before publishing the run, then consume the fork after its prompt.
  const emitBeforeRun = () =>
    emitHandoffBeforeRun({ ...input, updateTransfer, publishHandoff, transferEvent });
  // Runs inside the parent message dispatch span.
  const consumeFork = Effect.fnUntraced(function* () {
    const forkResolution = nativeForkResolution ?? portableForkResolution;
    if (pendingForkTransfer !== undefined && forkResolution !== null) {
      yield* updateTransfer({
        ...pendingForkTransfer,
        targetProviderInstanceId: modelSelection.instanceId,
        targetRunId: runId,
        status: "consumed",
        resolution: forkResolution,
        error: null,
        updatedAt: now,
        consumedAt: now,
      });
    }
  });

  return { emitBeforeRun, consumeFork };
}
