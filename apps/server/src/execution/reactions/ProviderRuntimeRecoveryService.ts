import { restartContinuationEffectId } from "../outbox/effectRequests.ts";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as EffectOutbox from "../outbox/EffectOutbox.ts";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";
import { restartContinuationRun } from "./RestartContinuation.ts";
import { sessionsLiveAtStart, type RecoverySession } from "./recovery/runtimeRecoveryDecisions.ts";
import {
  ProviderRuntimeRecoveryError,
  isProviderRuntimeRecoveryError,
} from "./recovery/runtimeRecoveryError.ts";
import { captureRuntimeRecoveryDependencies } from "./recovery/runtimeRecoveryDependencies.ts";
import { makeRuntimeRecoveryShutdown } from "./recovery/runtimeRecoveryShutdown.ts";
import { prepareRecoveryProjection } from "./recovery/runtimeRecoveryProjection.ts";
import { reconcileRecoveryQueue } from "./recovery/runtimeRecoveryQueue.ts";
import { recordRecoveryTerminalEvents } from "./recovery/runtimeRecoveryTerminalEvents.ts";
export { ProviderRuntimeRecoveryError } from "./recovery/runtimeRecoveryError.ts";

export interface ProviderRuntimeRecoverySummary {
  readonly terminalizedRuns: number;
  readonly stoppedSessions: number;
  readonly closedRequests: number;
  readonly retiredEffects: number;
  readonly requeuedEffects: number;
}

export interface ProviderRuntimeReconciliationSummary {
  readonly terminalizedRuns: number;
  readonly stoppedSessions: number;
  readonly closedRequests: number;
  readonly retiredEffects: number;
  readonly requeuedEffects: number;
}

export class ProviderRuntimeRecoveryService extends Context.Service<
  ProviderRuntimeRecoveryService,
  {
    readonly reconcile: (
      trigger: "startup" | "shutdown",
    ) => Effect.Effect<ProviderRuntimeReconciliationSummary, ProviderRuntimeRecoveryError>;
    readonly prepareForShutdown: Effect.Effect<void, ProviderRuntimeRecoveryError>;
    readonly recover: Effect.Effect<ProviderRuntimeRecoverySummary, ProviderRuntimeRecoveryError>;
  }
>()("@exodus/server/execution/reactions/ProviderRuntimeRecoveryService") {}

type RecoveryDependencies = Effect.Success<ReturnType<typeof captureRuntimeRecoveryDependencies>>;

// Continuation effects are prepared within the reconcileProjection span.
const planContinuation = Effect.fnUntraced(function* (
  outbox: RecoveryDependencies["outbox"],
  {
    now,
    projection,
    continueAfterRestart,
    commandId,
  }: Effect.Success<ReturnType<typeof prepareRecoveryProjection>>,
  trigger: "startup" | "shutdown",
  stoppedThisPass: ReadonlyMap<string, RecoverySession>,
) {
  const continuationRun =
    continueAfterRestart && trigger === "startup"
      ? restartContinuationRun(
          { ...projection, providerSessions: sessionsLiveAtStart(projection, stoppedThisPass) },
          now,
        )
      : undefined;
  let processLossCount = 1;
  // Normal upgrades must not exhaust an unfinished turn's crash allowance.
  if (
    continuationRun?.restartContinuationOfRunId !== undefined &&
    continuationRun.status !== "completed" &&
    continuationRun.status !== "waiting"
  ) {
    const previous = yield* outbox
      .get(restartContinuationEffectId(continuationRun.restartContinuationOfRunId))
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
    if (Option.isSome(previous) && previous.value.request.type === "provider-runtime.continue")
      processLossCount += previous.value.request.processLossCount ?? 0;
  }
  const effects: Array<EffectOutbox.PendingExecutionEffect> = continuationRun
    ? [
        {
          id: restartContinuationEffectId(continuationRun.id),
          commandId,
          threadId: projection.thread.id,
          request: {
            type: "provider-runtime.continue",
            sourceRunId: continuationRun.id,
            processLossCount,
          },
        },
      ]
    : [];
  return effects;
});

function makeProjectionReconciler(
  dependencies: RecoveryDependencies,
  shutdown: ReturnType<typeof makeRuntimeRecoveryShutdown>,
) {
  const { eventSink, outbox } = dependencies;
  return Effect.fn("ProviderRuntimeRecoveryService.reconcileProjection")(function* (
    stored: ProjectionStore.ProjectionRuntimeRecoveryState,
    trigger: "startup" | "shutdown",
    continuationEnabled: boolean,
    stoppedThisPass: ReadonlyMap<string, RecoverySession> = new Map(),
  ) {
    const prepared = yield* prepareRecoveryProjection({
      ...dependencies,
      ...shutdown,
      stored,
      trigger,
      continuationEnabled,
    });
    const queue = yield* reconcileRecoveryQueue({ ...dependencies, ...prepared });
    yield* recordRecoveryTerminalEvents({
      ...dependencies,
      ...prepared,
      ...queue,
      runs: queue.remainingRuns,
      trigger,
    });
    const { now, projection, expiredRequestIds, detail, commandId, events } = prepared;
    const { resends, remainingRuns } = queue;

    const effects = yield* planContinuation(outbox, prepared, trigger, stoppedThisPass);
    const stoppedSessions = projection.providerSessions.filter(
      (candidate) => candidate.status !== "stopped" && candidate.status !== "error",
    ).length;
    let retiredEffects: number;
    let cancelledEffectIds: ReadonlyArray<string> = [];
    if (events.length === 0) {
      const retiredEffectIds = yield* outbox
        .cancelUnsettled({
          threadId: projection.thread.id,
          effectTypes: EffectOutbox.PROCESS_BOUND_EFFECT_TYPES,
          reason: detail,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderRuntimeRecoveryError({
                operation: "reconcile",
                threadId: projection.thread.id,
                cause: { detail, cause },
              }),
          ),
        );
      cancelledEffectIds = retiredEffectIds;
      retiredEffects = retiredEffectIds.length;
    } else {
      const result = yield* eventSink
        .commitCommand({
          commandId,
          threadId: projection.thread.id,
          commandType: "provider-runtime.reconcile",
          acceptedAt: now,
          events,
          effects,
          cancelUnsettledEffects: {
            effectTypes: EffectOutbox.PROCESS_BOUND_EFFECT_TYPES,
            reason: detail,
          },
        })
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
      retiredEffects = result.cancelledEffectCount;
    }
    return {
      terminalizedRuns: remainingRuns.length,
      stoppedSessions,
      closedRequests: expiredRequestIds.size,
      retiredEffects,
      cancelledEffectIds,
      resends,
    };
  });
}

export const make = Effect.gen(function* () {
  const dependencies = yield* captureRuntimeRecoveryDependencies();
  const { settings, projections, eventSink, outbox } = dependencies;
  const shutdown = makeRuntimeRecoveryShutdown(dependencies);
  const { prepareForShutdown } = shutdown;
  const reconcileProjection = makeProjectionReconciler(dependencies, shutdown);
  const reconcile = Effect.fn("ProviderRuntimeRecoveryService.reconcile")(function* (
    trigger: "startup" | "shutdown",
  ) {
    const continueAfterRestart = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    const threadIds = yield* projections
      .getRecoveryThreadIds("runtime")
      .pipe(
        Effect.mapError(
          (cause) => new ProviderRuntimeRecoveryError({ operation: "read-projections", cause }),
        ),
      );
    let terminalizedRuns = 0;
    let stoppedSessions = 0;
    let closedRequests = 0;
    let retiredEffects = 0;
    const resends: Array<EffectOutbox.PendingExecutionEffect> = [];
    const stoppedThisPass = new Map<string, RecoverySession>();
    const grouped = trigger === "shutdown" && threadIds.length > 1;
    const groupSize = grouped ? 32 : 1;
    for (let offset = 0; offset < threadIds.length; offset += groupSize) {
      const cancelledEffectIds: string[] = [];
      // Read and decide on the writer so shared sessions see earlier updates in this group.
      const reconcileGroup = Effect.gen(function* () {
        for (const threadId of threadIds.slice(offset, offset + groupSize)) {
          const projection = yield* projections.getRuntimeRecoveryProjection(threadId).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderRuntimeRecoveryError({
                  operation: "read-projections",
                  threadId,
                  cause,
                }),
            ),
          );
          const enabled =
            continueAfterRestart !== null &&
            resolveProjectSettings(continueAfterRestart, projection.thread.projectId).settings
              .continueThreadsAfterServerUpdate;
          const result = yield* reconcileProjection(projection, trigger, enabled, stoppedThisPass);
          for (const session of projection.providerSessions) {
            if (session.status !== "stopped" && session.status !== "error") {
              stoppedThisPass.set(session.id, session);
            }
          }
          cancelledEffectIds.push(...result.cancelledEffectIds);
          resends.push(...result.resends);
          terminalizedRuns += result.terminalizedRuns;
          stoppedSessions += result.stoppedSessions;
          closedRequests += result.closedRequests;
          retiredEffects += result.retiredEffects;
        }
      });
      yield* (grouped ? eventSink.withProviderBatch(reconcileGroup) : reconcileGroup).pipe(
        Effect.mapError((cause) =>
          isProviderRuntimeRecoveryError(cause)
            ? cause
            : new ProviderRuntimeRecoveryError({ operation: "reconcile", cause }),
        ),
      );
      // Eventless outbox cancellations also wait for the group's durable commit.
      if (cancelledEffectIds.length > 0) yield* outbox.signalCancellations(cancelledEffectIds);
    }
    const outboxReconciliation = yield* outbox.reconcileAfterProcessLoss.pipe(
      Effect.mapError(
        (cause) => new ProviderRuntimeRecoveryError({ operation: "drain-outbox", cause }),
      ),
    );
    // After the drain, which cancels every unsettled provider start. A crash before this write
    // leaves the run unstarted, so the next recovery sends it again.
    if (resends.length > 0) {
      yield* eventSink
        .writeWithEffects({ events: [], effects: resends })
        .pipe(
          Effect.mapError(
            (cause) => new ProviderRuntimeRecoveryError({ operation: "reconcile", cause }),
          ),
        );
    }
    return {
      terminalizedRuns,
      stoppedSessions,
      closedRequests,
      retiredEffects: retiredEffects + outboxReconciliation.cancelled,
      requeuedEffects: outboxReconciliation.requeued,
    } satisfies ProviderRuntimeReconciliationSummary;
  });

  const recover = Effect.gen(function* () {
    return (yield* reconcile("startup")) satisfies ProviderRuntimeRecoverySummary;
  });

  return ProviderRuntimeRecoveryService.of({ reconcile, prepareForShutdown, recover });
});

export const layer = Layer.effect(ProviderRuntimeRecoveryService, make);
