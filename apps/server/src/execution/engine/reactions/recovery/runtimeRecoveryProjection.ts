import { CommandId, type ProviderThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2RestartCancelledBackgroundWork,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as ProjectionStore from "../../projection/ProjectionStore.ts";
import { reconcileRuntimeRequests } from "../../../recovery/runtimeRequestRecovery.ts";
import {
  awaitingProviderThreadId,
  cancelledTurnItemWork,
} from "../../policy/messages/RestartBackgroundNote.ts";
import { ProviderRuntimeRecoveryError } from "./runtimeRecoveryError.ts";
import {
  nonterminalRuns,
  isBackgroundCapableTurnItemType,
  isAppOwnedDelegation,
} from "./runtimeRecoveryDecisions.ts";
import type { captureRuntimeRecoveryDependencies } from "./runtimeRecoveryDependencies.ts";
import type { makeRuntimeRecoveryShutdown } from "./runtimeRecoveryShutdown.ts";

export const prepareRecoveryProjection = Effect.fnUntraced(function* ({
  ids,
  outbox,
  restartBlocked,
  rewindUnacceptedRuns,
  stored,
  trigger,
  continuationEnabled,
}: Pick<Effect.Success<ReturnType<typeof captureRuntimeRecoveryDependencies>>, "ids" | "outbox"> &
  Pick<
    ReturnType<typeof makeRuntimeRecoveryShutdown>,
    "restartBlocked" | "rewindUnacceptedRuns"
  > & {
    readonly stored: ProjectionStore.ProjectionRuntimeRecoveryState;
    readonly trigger: "startup" | "shutdown";
    readonly continuationEnabled: boolean;
  }) {
  const now = yield* DateTime.now;
  const projection = yield* rewindUnacceptedRuns(stored);
  const blocked = yield* restartBlocked(projection.thread.id);
  const continueAfterRestart = continuationEnabled && !blocked;
  const runs = [] as Array<OrchestrationV2ThreadProjection["runs"][number]>;
  for (const run of nonterminalRuns(projection)) {
    if (run.status === "waiting") {
      const checkpointEffects = yield* outbox
        .listByCommandId(CommandId.make(`command:effect:checkpoint.capture:${run.id}`))
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderRuntimeRecoveryError({
                operation: "reconcile",
                threadId: projection.thread.id,
                cause,
              }),
          ),
        );
      const hasReplayableCheckpoint = checkpointEffects.some(
        (effect) =>
          effect.request.type === "checkpoint.capture" &&
          effect.request.runId === run.id &&
          (effect.status === "pending" || effect.status === "running"),
      );
      if (hasReplayableCheckpoint) continue;
    }
    runs.push(run);
  }
  const {
    messageNodeIds,
    expiredRequestIds,
    updates: requestUpdates,
  } = reconcileRuntimeRequests(projection, blocked);
  // Delegated task rows, items and nodes stay open: the child settles them.
  const delegatedTaskNodeIds = new Set<string>([
    ...(projection.subagents ?? []).filter(isAppOwnedDelegation).map((subagent) => subagent.id),
    ...(projection.turnItems ?? []).flatMap((item) =>
      item.type === "subagent" && isAppOwnedDelegation(item) ? [item.subagentId] : [],
    ),
  ]);
  const detail = `Cancelled because the server ${trigger === "startup" ? "restarted" : "shut down"} before the provider work completed.`;
  const commandId = CommandId.make(
    `command:runtime-reconcile:${trigger}:${projection.thread.id}:${DateTime.formatIso(now)}`,
  );
  const allocateEventId = () =>
    ids.allocate.event({ threadId: projection.thread.id, commandId }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderRuntimeRecoveryError({
            operation: "reconcile",
            threadId: projection.thread.id,
            cause,
          }),
      ),
    );
  const events: Array<OrchestrationV2DomainEvent> = [];
  const cancelledBackgroundWork = new Map<
    ProviderThreadId,
    Array<OrchestrationV2RestartCancelledBackgroundWork>
  >();
  const cancelledBackgroundNativeIds = new Set<string>();
  const recordCancelledBackgroundWork = (
    providerThreadId: ProviderThreadId | null | undefined,
    work: OrchestrationV2RestartCancelledBackgroundWork,
  ) => {
    if (providerThreadId == null) return;
    const existing = cancelledBackgroundWork.get(providerThreadId);
    if (existing === undefined) cancelledBackgroundWork.set(providerThreadId, [work]);
    else existing.push(work);
  };
  const recordCancelledBackgroundItem = (
    item: OrchestrationV2ThreadProjection["turnItems"][number],
  ) => {
    if (!isBackgroundCapableTurnItemType(item.type)) return;
    const awaitingId = awaitingProviderThreadId(item, projection.runs);
    const ownProviderThread =
      item.providerThreadId === awaitingId
        ? undefined
        : (projection.providerThreads ?? []).find(
            (candidate) => candidate.id === item.providerThreadId,
          );
    const work = cancelledTurnItemWork(
      item,
      ownProviderThread?.nativeThreadRef?.nativeId ?? undefined,
    );
    if (work === undefined) return;
    recordCancelledBackgroundWork(awaitingId, work);
    if (item.nativeItemRef?.nativeId != null) {
      cancelledBackgroundNativeIds.add(item.nativeItemRef.nativeId);
    }
  };
  return {
    now,
    projection,
    continueAfterRestart,
    runs,
    messageNodeIds,
    expiredRequestIds,
    requestUpdates,
    delegatedTaskNodeIds,
    detail,
    commandId,
    allocateEventId,
    events,
    cancelledBackgroundWork,
    cancelledBackgroundNativeIds,
    recordCancelledBackgroundWork,
    recordCancelledBackgroundItem,
  };
});
