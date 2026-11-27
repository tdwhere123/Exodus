import {
  isDelegatedAppThread,
  type OrchestrationV2ProviderFailure,
} from "@exodus/contracts/execution";
import type { ProviderTurnId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import {
  knownProviderFailureMessage,
  makeProviderFailure,
} from "@exodus/provider-core/server/failure";
import { userFacingDatabaseErrorMessage } from "../../policy/messages/UserFacingErrors.ts";
import { type ProviderTerminalEvent, isTerminalProviderTurnStatus } from "../childRunLifecycle.ts";
import {
  isProviderEventStreamError,
  RunExecutionIngestError,
  isRunExecutionIngestError,
} from "./runExecutionTypes.ts";
import type { captureRunExecutionDependencies } from "./runExecutionDependencies.ts";
import type { makeRunTerminalEvents } from "./runTerminalEvents.ts";
import type { initializeRunStream } from "./runStreamLifecycle.ts";
import type { makeRunStreamRouting } from "./runStreamRouting.ts";
import type { RunExecutionServiceV2StartRootRunInput } from "./runExecutionTypes.ts";

export const startRunEventStream = Effect.fnUntraced(function* ({
  scope,
  eventSink,
  writeFinalRunEvents,
  terminalEvent,
  latestTurnItemOrdinal,
  latestProviderThread,
  latestRootProviderTurn,
  eventSubscription,
  eventRouting,
  rootTerminalSeen,
  rootRunFinalized,
  openRunOwnedSubagents,
  workspaceHandedOff,
  finalizeRootRun,
  loadLostRootToolCalls,
  endWorkLostAfterRootRun,
  agentTurnsSettled,
  shouldStopProviderEventIngestion,
  endPreviewActivity,
  routeEvent,
  idleFlushTicks,
  closeIdleFlush,
  flushIdleAssistantText,
  ingestEvent,
  input,
  refreshAfterTurn,
  failedProviderTurnId,
  makeFailedTerminalEvent,
}: Pick<Effect.Success<ReturnType<typeof captureRunExecutionDependencies>>, "scope" | "eventSink"> &
  Pick<ReturnType<typeof makeRunTerminalEvents>, "writeFinalRunEvents"> &
  Pick<
    Effect.Success<ReturnType<typeof initializeRunStream>>,
    | "terminalEvent"
    | "latestTurnItemOrdinal"
    | "latestProviderThread"
    | "latestRootProviderTurn"
    | "eventSubscription"
    | "eventRouting"
    | "rootTerminalSeen"
    | "rootRunFinalized"
    | "openRunOwnedSubagents"
    | "workspaceHandedOff"
    | "finalizeRootRun"
    | "loadLostRootToolCalls"
    | "endWorkLostAfterRootRun"
    | "agentTurnsSettled"
    | "shouldStopProviderEventIngestion"
  > &
  Pick<
    Effect.Success<ReturnType<typeof makeRunStreamRouting>>,
    | "endPreviewActivity"
    | "routeEvent"
    | "idleFlushTicks"
    | "closeIdleFlush"
    | "flushIdleAssistantText"
    | "ingestEvent"
  > & {
    readonly input: RunExecutionServiceV2StartRootRunInput;
    readonly refreshAfterTurn: Effect.Effect<void>;
    readonly failedProviderTurnId: ProviderTurnId;
    readonly makeFailedTerminalEvent: (
      failure: OrchestrationV2ProviderFailure,
      itemOrdinal: number,
    ) => ProviderTerminalEvent;
  }) {
  const providerEventFiber = yield* eventSink
    .consumeProviderEvents(
      eventSubscription.events.pipe(
        Stream.merge(Stream.fromQueue(idleFlushTicks), { haltStrategy: "left" }),
      ),
      (event) =>
        event.type === "idle_flush"
          ? flushIdleAssistantText(event.at)
          : Effect.gen(function* () {
              yield* ingestEvent(yield* routeEvent(event));
            }),
      Effect.gen(function* () {
        if (yield* agentTurnsSettled) yield* endPreviewActivity;
        return yield* shouldStopProviderEventIngestion;
      }),
      Ref.get(rootTerminalSeen).pipe(Effect.map((seen) => !seen)),
      { threadId: input.run.threadId, delegated: isDelegatedAppThread(input.appThread) },
    )
    .pipe(
      Effect.ensuring(closeIdleFlush),
      Effect.mapError((cause) => new RunExecutionIngestError({ runId: input.run.id, cause })),
      Effect.flatMap(() =>
        Effect.gen(function* () {
          const terminal = yield* Ref.get(terminalEvent);
          if (terminal === null) {
            // A session release interrupts or fails the stream; a clean
            // end without a terminal means the run would never settle.
            return yield* new RunExecutionIngestError({
              runId: input.run.id,
              cause: new ProviderAdapter.ProviderAdapterEventStreamError({
                driver: input.providerThread.driver,
                providerSessionId: input.providerSessionId,
                raisedByT3: true,
                cause: "Provider event stream ended without a root terminal.",
              }),
            });
          }
          yield* finalizeRootRun(terminal);
        }),
      ),
      // Server shutdown interrupts the subscription and leaves the run to
      // restart recovery; every other failure fails the run.
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.gen(function* () {
            const completedAt = yield* DateTime.now;
            const routing = yield* Ref.get(eventRouting);
            const rootProviderTurn = yield* Ref.get(latestRootProviderTurn);
            const squashed = Cause.squash(cause);
            // An exclusive session closes when its thread detaches, and no terminal
            // follows. The process is gone, so a handoff settles here with no interrupt.
            if (
              isRunExecutionIngestError(squashed) &&
              isProviderEventStreamError(squashed.cause) &&
              squashed.cause.detachedThreadId === input.run.threadId &&
              (yield* workspaceHandedOff)
            ) {
              const handedOff = yield* finalizeRootRun(
                {
                  type: "turn.terminal",
                  driver: input.providerThread.driver,
                  providerThreadId: input.providerThread.id,
                  providerTurnId: routing.rootProviderTurnId ?? failedProviderTurnId,
                  runOrdinal: input.run.ordinal,
                  status: "interrupted",
                  failure: null,
                  threadDisposition: "reusable",
                },
                rootProviderTurn === null || isTerminalProviderTurnStatus(rootProviderTurn.status)
                  ? undefined
                  : { ...rootProviderTurn, status: "interrupted", completedAt },
              ).pipe(
                Effect.as(true),
                Effect.catchCauseIf(
                  (settleCause) => !Cause.hasInterruptsOnly(settleCause),
                  (settleCause) =>
                    Effect.logWarning(
                      "orchestration V2 failed to settle a run after its workspace handoff",
                      { runId: input.run.id, cause: settleCause },
                    ).pipe(Effect.as(false)),
                ),
              );
              if (handedOff) {
                // Its tool calls, the handoff's own among them, died with that process.
                yield* endWorkLostAfterRootRun(completedAt);
                return;
              }
            }
            yield* Effect.logWarning("orchestration V2 provider event ingestion failed", {
              runId: input.run.id,
              cause,
            });
            // An adapter fails its stream when its runtime is gone. A failed write, or a session T3
            // released or saw end, leaves work that can still report or that the releaser settles.
            const runtimeLost =
              isRunExecutionIngestError(squashed) &&
              isProviderEventStreamError(squashed.cause) &&
              squashed.cause.raisedByT3 !== true;
            if (yield* Ref.get(rootRunFinalized)) {
              if (runtimeLost) yield* endWorkLostAfterRootRun(completedAt);
              return;
            }
            const providerThread = yield* Ref.get(latestProviderThread);
            // Stop background work too; the failed consumer cannot persist terminal events.
            const abandonedProviderTurn =
              routing.rootProviderTurnId !== null && !routing.rootTurnEnded
                ? yield* input.session
                    .interruptTurn({
                      providerThread,
                      providerTurnId: routing.rootProviderTurnId,
                      requestRuntimeRestart: true,
                    })
                    .pipe(
                      Effect.as(true),
                      // An adapter whose session scope is closing exits interrupted. That is
                      // its fiber, not this one: Effect never hands a fiber its own interrupt.
                      Effect.catchCause((interruptCause) =>
                        Effect.logWarning(
                          "orchestration V2 failed to interrupt turn after ingestion failure",
                          { runId: input.run.id, cause: interruptCause },
                        ).pipe(Effect.as(false)),
                      ),
                      // A failed interrupt leaves the stored turn running so the next start
                      // retries it. The snapshot is cached before it is published, so it may
                      // not be stored: replay a terminal one as-is.
                      Effect.map((interrupted) =>
                        !interrupted || rootProviderTurn === null
                          ? null
                          : isTerminalProviderTurnStatus(rootProviderTurn.status)
                            ? rootProviderTurn
                            : {
                                ...rootProviderTurn,
                                status: "interrupted" as const,
                                completedAt,
                              },
                      ),
                    )
                : null;
            const latestItemOrdinal = yield* Ref.get(latestTurnItemOrdinal);
            const openSubagents = yield* Ref.get(openRunOwnedSubagents);
            const droppedPrompt =
              (yield* Ref.get(terminalEvent))?.promptDropped === true ||
              rootProviderTurn?.promptDropped === true;
            const recoveredHandoffs =
              droppedPrompt && input.loadDroppedInlineHandoffs !== undefined
                ? yield* input.loadDroppedInlineHandoffs()
                : undefined;
            const lostToolCalls = runtimeLost
              ? yield* loadLostRootToolCalls.pipe(
                  Effect.catchCauseIf(
                    (loadCause) => !Cause.hasInterruptsOnly(loadCause),
                    (loadCause) =>
                      Effect.logWarning(
                        "orchestration V2 failed to read tool calls lost with the provider runtime",
                        { runId: input.run.id, cause: loadCause },
                      ).pipe(Effect.as([])),
                  ),
                )
              : [];
            let nextRetryWarningAt = completedAt;
            yield* writeFinalRunEvents({
              run: input.run,
              rootNode: input.rootNode,
              checkpointScope: input.checkpointScope,
              providerThread,
              attempt: input.attempt,
              writeIfRunCurrent: {
                activeAttemptId: input.attempt.id,
                expectedStatus: "running",
              },
              openRunOwnedSubagents: openSubagents,
              ...(abandonedProviderTurn === null ? {} : { abandonedProviderTurn }),
              ...(recoveredHandoffs === undefined ? {} : { restoredHandoffs: recoveredHandoffs }),
              lostToolCalls,
              completedAt,
              terminal: {
                ...makeFailedTerminalEvent(
                  makeProviderFailure({
                    cause: squashed,
                    message:
                      knownProviderFailureMessage(squashed) ??
                      userFacingDatabaseErrorMessage(squashed),
                    class: "unknown",
                  }),
                  latestItemOrdinal + 1,
                ),
                ...(droppedPrompt ? { promptDropped: true as const } : {}),
              },
              failureItemPersisted: false,
              refreshAfterTurn,
            }).pipe(
              // Storage failures can be defects; retry both failure channels.
              Effect.catchCause((writeCause) =>
                Effect.gen(function* () {
                  if (Cause.hasInterruptsOnly(writeCause)) {
                    return yield* Effect.failCause(writeCause);
                  }
                  const now = yield* DateTime.now;
                  if (DateTime.isGreaterThanOrEqualTo(now, nextRetryWarningAt)) {
                    yield* Effect.logWarning("orchestration V2 run failure finalization retry", {
                      runId: input.run.id,
                      attemptId: input.attempt.id,
                      cause: writeCause,
                    });
                    // Persistent storage failures must not flood the same disk.
                    nextRetryWarningAt = DateTime.add(now, { minutes: 10 });
                  }
                  return yield* Effect.fail(writeCause);
                }),
              ),
              Effect.retry({
                schedule: Schedule.exponential("1 second").pipe(
                  Schedule.modifyDelay(({ duration }) =>
                    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
                  ),
                ),
              }),
              // Startup may cancel the consumer and fail its own terminal
              // write. Only service shutdown or the atomic gate ends recovery.
              Effect.forkIn(scope),
              Effect.flatMap(Fiber.join),
            );
          }),
      ),
      Effect.ensuring(endPreviewActivity),
      Effect.ensuring(eventSubscription.close),
      Effect.forkDetach,
    );
  return { providerEventFiber };
});
