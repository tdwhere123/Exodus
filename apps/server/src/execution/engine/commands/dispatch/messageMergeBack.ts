import type {
  ModelSelection,
  OrchestrationV2ContextHandoff,
  OrchestrationV2ContextTransfer,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderThread,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { CommandPolicyV2 } from "../../policy/CommandPolicy.ts";
import type { ContextHandoffServiceV2 } from "../../continuity/ContextHandoffService.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { emitCommandEvent } from "../router/context.ts";
import type { CommandDispatchContext } from "../../../kernel/commandPlan.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  type OrchestratorProjectionError,
} from "../../../kernel/commandErrors.ts";
import {
  latestContextTransfer,
  mergeBackSourceThreadIds,
  providerThreadForRun,
} from "../thread/contextTransferState.ts";
import {
  visibleConversationItems,
  visibleDeltaRunOrdinals,
} from "../../continuity/ContextHandoffService.ts";
import type { MessageDispatchCommand } from "./messageDispatchPlanning.ts";

export function refuseMultipleMergeBackSources(
  command: MessageDispatchCommand,
  pendingMergeBackTransfers: ReadonlyArray<OrchestrationV2ContextTransfer>,
): Effect.Effect<void, OrchestratorDispatchError> {
  if (mergeBackSourceThreadIds(pendingMergeBackTransfers).size <= 1) {
    return Effect.void;
  }
  return new OrchestratorDispatchError({
    commandId: command.commandId,
    commandType: command.type,
    cause: `Thread ${command.threadId} has pending merge-back transfers from multiple forks.`,
  });
}

export function selectedMergeBackTransfers(
  pendingMergeBackTransfers: ReadonlyArray<OrchestrationV2ContextTransfer>,
): {
  readonly pendingMergeBackTransfer: OrchestrationV2ContextTransfer | undefined;
  readonly supersededMergeBackTransfers: ReadonlyArray<OrchestrationV2ContextTransfer>;
} {
  const pendingMergeBackTransfer = latestContextTransfer(pendingMergeBackTransfers);
  return {
    pendingMergeBackTransfer,
    supersededMergeBackTransfers: pendingMergeBackTransfers.filter(
      (transfer) => transfer.id !== pendingMergeBackTransfer?.id,
    ),
  };
}

export const admitQueuedMergeBack = (
  prepareMergeBackHandoff: ReturnType<typeof makePrepareMergeBackHandoff>,
) =>
  Effect.fnUntraced(function* ({
    command,
    pendingMergeBackTransfers,
    freshContext,
    modelSelection,
    now,
    runId,
    toProviderThreadId,
    capabilities,
  }: {
    readonly command: MessageDispatchCommand;
    readonly pendingMergeBackTransfers: ReadonlyArray<OrchestrationV2ContextTransfer>;
    readonly freshContext: boolean | undefined;
    readonly modelSelection: ModelSelection;
    readonly now: DateTime.Utc;
    readonly runId: RunId;
    readonly toProviderThreadId: OrchestrationV2ProviderThread["id"];
    readonly capabilities: OrchestrationV2ProviderCapabilities;
  }) {
    yield* refuseMultipleMergeBackSources(command, pendingMergeBackTransfers);
    if (pendingMergeBackTransfers.length > 0 && freshContext) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Send a message without /clear to apply the merged context first.",
      });
    }
    const selected = selectedMergeBackTransfers(pendingMergeBackTransfers);
    const prepared = yield* prepareMergeBackHandoff({
      command,
      pendingMergeBackTransfer: selected.pendingMergeBackTransfer,
      modelSelection,
      now,
      runId,
      toProviderThreadId,
      capabilities,
    });
    return { ...selected, ...prepared };
  });

export function makePrepareMergeBackHandoff({
  projectionStore,
  contextHandoffService,
  commandPolicy,
  readHandoffItems,
}: {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  readonly contextHandoffService: Pick<ContextHandoffServiceV2["Service"], "prepareForkDelta">;
  readonly commandPolicy: Pick<CommandPolicyV2["Service"], "ensureContextHandoff">;
  readonly readHandoffItems: (
    threadId: ThreadId,
    runIds?: ReadonlyArray<RunId | null>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2TurnItem>, OrchestratorProjectionError>;
}) {
  const readTransferSource = (transfer: OrchestrationV2ContextTransfer) =>
    projectionStore
      .getThreadRecords(transfer.sourceThreadId, [
        "runs",
        "attempts",
        "providerThreads",
        "providerTurns",
      ])
      .pipe(mapProjectionError(transfer.sourceThreadId));

  return Effect.fnUntraced(function* ({
    command,
    pendingMergeBackTransfer,
    modelSelection,
    now,
    runId,
    toProviderThreadId,
    capabilities,
  }: {
    readonly command: MessageDispatchCommand;
    readonly pendingMergeBackTransfer: OrchestrationV2ContextTransfer | undefined;
    readonly modelSelection: ModelSelection;
    readonly now: DateTime.Utc;
    readonly runId: RunId;
    readonly toProviderThreadId: OrchestrationV2ProviderThread["id"];
    readonly capabilities: OrchestrationV2ProviderCapabilities;
  }) {
    const mergeBackSourceProjection =
      pendingMergeBackTransfer === undefined
        ? null
        : yield* readTransferSource(pendingMergeBackTransfer);
    const mergeBackSourceRun =
      pendingMergeBackTransfer?.sourcePoint.runId === undefined ||
      mergeBackSourceProjection === null
        ? null
        : (mergeBackSourceProjection.runs.find(
            (candidate) => candidate.id === pendingMergeBackTransfer.sourcePoint.runId,
          ) ?? null);
    if (pendingMergeBackTransfer !== undefined && mergeBackSourceRun === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Pending merge-back transfer ${pendingMergeBackTransfer.id} has no resolvable source run.`,
      });
    }
    const mergeBackSourceProviderThread =
      mergeBackSourceProjection === null || mergeBackSourceRun === null
        ? undefined
        : providerThreadForRun(mergeBackSourceProjection, mergeBackSourceRun);
    if (pendingMergeBackTransfer !== undefined && mergeBackSourceProviderThread === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Pending merge-back transfer ${pendingMergeBackTransfer.id} has no resolvable source provider thread.`,
      });
    }
    if (pendingMergeBackTransfer !== undefined) {
      yield* mapDispatchError(command)(
        commandPolicy.ensureContextHandoff({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: modelSelection.instanceId,
          capabilities,
          strategy: "fork_delta_context",
        }),
      );
    }
    const mergeBackDeltaItems =
      mergeBackSourceProjection === null || mergeBackSourceRun === null
        ? []
        : visibleConversationItems(
            mergeBackSourceProjection,
            yield* readHandoffItems(
              mergeBackSourceProjection.thread.id,
              mergeBackSourceProjection.runs
                .filter((run) => run.ordinal <= mergeBackSourceRun.ordinal)
                .map((run) => run.id),
            ),
          );
    const mergeBackHandoff =
      pendingMergeBackTransfer === undefined ||
      mergeBackSourceProjection === null ||
      mergeBackSourceRun === null ||
      mergeBackSourceProviderThread === undefined
        ? null
        : yield* contextHandoffService
            .prepareForkDelta({
              sourceThreadId: pendingMergeBackTransfer.sourceThreadId,
              targetThreadId: command.threadId,
              targetRunId: runId,
              transferId: pendingMergeBackTransfer.id,
              fromProviderThreadIds: [mergeBackSourceProviderThread.id],
              toProviderThreadId,
              fromProviderInstanceId: mergeBackSourceRun.providerInstanceId,
              toProviderInstanceId: modelSelection.instanceId,
              coveredRunOrdinals: visibleDeltaRunOrdinals(
                mergeBackSourceProjection,
                mergeBackDeltaItems,
              ),
              deltaItems: mergeBackDeltaItems,
              createdAt: now,
            })
            .pipe(mapDispatchError(command));
    return { mergeBackHandoff, mergeBackSourceRun };
  });
}

export const emitMergeBackConsumption = Effect.fnUntraced(function* ({
  idAllocator,
  events,
  command,
  modelSelection,
  now,
  runId,
  pendingMergeBackTransfer,
  supersededMergeBackTransfers,
  mergeBackHandoff,
  consume = true,
}: Pick<CommandDispatchContext, "events"> & {
  readonly idAllocator: Parameters<typeof emitCommandEvent>[0];
  readonly command: MessageDispatchCommand;
  readonly modelSelection: ModelSelection;
  readonly now: DateTime.Utc;
  readonly runId: RunId;
  readonly pendingMergeBackTransfer: OrchestrationV2ContextTransfer | undefined;
  readonly supersededMergeBackTransfers: ReadonlyArray<OrchestrationV2ContextTransfer>;
  readonly mergeBackHandoff: OrchestrationV2ContextHandoff | null;
  readonly consume?: boolean;
}) {
  const emitEvent = emitCommandEvent(idAllocator, events, command);
  const transferEvent = {
    threadId: command.threadId,
    runId,
    providerInstanceId: modelSelection.instanceId,
    occurredAt: now,
  };
  if (mergeBackHandoff !== null) {
    yield* emitEvent({
      type: "context-handoff.updated",
      ...transferEvent,
      payload: mergeBackHandoff,
    });
  }
  for (const supersededTransfer of supersededMergeBackTransfers) {
    yield* emitEvent({
      type: "context-transfer.updated",
      ...transferEvent,
      payload: {
        ...supersededTransfer,
        status: "superseded",
        error:
          pendingMergeBackTransfer === undefined
            ? "Superseded while consuming merge-back transfer."
            : `Superseded by merge-back transfer ${pendingMergeBackTransfer.id}.`,
        updatedAt: now,
      },
    });
  }
  if (pendingMergeBackTransfer !== undefined && mergeBackHandoff !== null) {
    yield* emitEvent({
      type: "context-transfer.updated",
      ...transferEvent,
      payload: {
        ...pendingMergeBackTransfer,
        targetProviderInstanceId: modelSelection.instanceId,
        targetRunId: runId,
        ...(consume
          ? {
              status: "consumed" as const,
              resolution: {
                strategy: "fork_delta_context" as const,
                contextHandoffId: mergeBackHandoff.id,
              },
              consumedAt: now,
            }
          : { status: "pending" as const, resolution: null, consumedAt: null }),
        error: null,
        updatedAt: now,
      },
    });
  }
});

/** Queue admission binds the merge-back without consuming it until the queued run starts. */
export const emitMergeBackReservation = (
  input: Omit<Parameters<typeof emitMergeBackConsumption>[0], "consume">,
) => emitMergeBackConsumption({ ...input, consume: false });
