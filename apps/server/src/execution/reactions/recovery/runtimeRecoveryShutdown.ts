import { restartContinuationEffectId } from "../../outbox/effectRequests.ts";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import { CommandId, type ThreadId, type RunAttemptId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as ProjectionStore from "../../projection/ProjectionStore.ts";
import { isRestartBlocked } from "../../recovery/startupBarriers.ts";
import { restartContinuationRun } from "../RestartContinuation.ts";
import { ProviderRuntimeRecoveryError } from "./runtimeRecoveryError.ts";
import type { captureRuntimeRecoveryDependencies } from "./runtimeRecoveryDependencies.ts";

type ShutdownDependencies = Pick<
  Effect.Success<ReturnType<typeof captureRuntimeRecoveryDependencies>>,
  "sql" | "projections" | "settings" | "eventSink"
>;

/**
 * A run is marked running before its provider accepts the prompt, so only a provider turn of
 * one of its attempts proves the prompt arrived. Recovery treats the others as never started.
 */
const makeRunRewind = (projections: ShutdownDependencies["projections"]) =>
  Effect.fn("ProviderRuntimeRecoveryService.rewindUnacceptedRuns")(function* (
    projection: ProjectionStore.ProjectionRuntimeRecoveryState,
  ) {
    const runIdByAttempt = new Map(
      projection.runs.flatMap((run) =>
        (run.status === "running" || (run.status === "starting" && run.startedAt !== null)) &&
        run.activeAttemptId !== null
          ? [[run.activeAttemptId, run.id] as const]
          : [],
      ),
    );
    if (runIdByAttempt.size === 0) return projection;
    const unaccepted = new Set(runIdByAttempt.values());
    const accept = (turns: ReadonlyArray<{ readonly runAttemptId: RunAttemptId | null }>) => {
      for (const turn of turns) {
        const runId =
          turn.runAttemptId === null ? undefined : runIdByAttempt.get(turn.runAttemptId);
        if (runId !== undefined) unaccepted.delete(runId);
      }
    };
    accept(projection.providerTurns);
    if (unaccepted.size === 0) return projection;
    for (const attempt of projection.attempts) {
      if (unaccepted.has(attempt.runId)) runIdByAttempt.set(attempt.id, attempt.runId);
    }
    // The recovery projection omits ended provider turns, such as one a steer replaced.
    accept(
      (yield* projections
        .getThreadRecords(projection.thread.id, ["providerTurns"], {
          providerTurnAttemptIds: [...runIdByAttempt].flatMap(([attemptId, runId]) =>
            unaccepted.has(runId) ? [attemptId] : [],
          ),
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderRuntimeRecoveryError({
                operation: "read-projections",
                threadId: projection.thread.id,
                cause,
              }),
          ),
        )).providerTurns,
    );
    return {
      ...projection,
      runs: projection.runs.map((run) =>
        unaccepted.has(run.id) ? { ...run, status: "starting" as const, startedAt: null } : run,
      ),
    };
  });

export const makeRuntimeRecoveryShutdown = ({
  sql,
  projections,
  settings,
  eventSink,
}: ShutdownDependencies) => {
  const restartBlocked = (threadId: ThreadId) =>
    sql === undefined
      ? Effect.succeed(false)
      : isRestartBlocked(threadId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(
            (cause) =>
              new ProviderRuntimeRecoveryError({ operation: "reconcile", threadId, cause }),
          ),
        );
  const rewindUnacceptedRuns = makeRunRewind(projections);
  const prepareForShutdown = Effect.gen(function* () {
    const enabled = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (!enabled) return;
    const enabledProjects = Object.entries(enabled.projectSettingsOverrides)
      .filter(([, overrides]) => overrides.continueThreadsAfterServerUpdate === true)
      .map(([id]) => id);
    if (!enabled.continueThreadsAfterServerUpdate && enabledProjects.length === 0) return;
    const disabledProjects = Object.entries(enabled.projectSettingsOverrides)
      .filter(([, overrides]) => overrides.continueThreadsAfterServerUpdate === false)
      .map(([id]) => id);
    const threadIds = yield* projections.getRecoveryThreadIds(
      "restart-continuations",
      enabled.continueThreadsAfterServerUpdate
        ? { exclude: disabledProjects }
        : { include: enabledProjects },
    );
    yield* Effect.forEach(
      threadIds,
      (threadId) =>
        Effect.gen(function* () {
          const projection = yield* projections.getRuntimeRecoveryProjection(threadId);
          if (
            !resolveProjectSettings(enabled, projection.thread.projectId).settings
              .continueThreadsAfterServerUpdate ||
            (yield* restartBlocked(threadId))
          )
            return;
          const run = restartContinuationRun(
            yield* rewindUnacceptedRuns(projection),
            yield* DateTime.now,
          );
          if (!run) return;
          const commandId = CommandId.make(`command:restart-prepare:${run.id}`);
          yield* eventSink.writeWithEffects({
            commandId,
            events: [],
            effects: [
              {
                id: restartContinuationEffectId(run.id),
                commandId,
                threadId,
                request: {
                  type: "provider-runtime.continue",
                  sourceRunId: run.id,
                  processLossCount: 0,
                },
              },
            ],
          });
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("Failed to prepare a restart continuation", { threadId, cause }),
          ),
        ),
      // Leave room in the four-reader pool for other shutdown reads.
      { concurrency: 2, discard: true },
    );
  }).pipe(
    Effect.withSpan("ProviderRuntimeRecoveryService.prepareForShutdown"),
    Effect.mapError((cause) => new ProviderRuntimeRecoveryError({ operation: "reconcile", cause })),
  );

  return { restartBlocked, rewindUnacceptedRuns, prepareForShutdown };
};
