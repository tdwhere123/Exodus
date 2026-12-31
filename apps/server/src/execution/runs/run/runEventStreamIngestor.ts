import type { ExecutionProviderFailure, ExecutionProviderTurn } from "@exodus/contracts/execution";
import type { ProviderTurnId } from "@exodus/contracts/protocol/identity";
import type { ProviderEventRoutingState } from "../providerEventRouting.ts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { ProviderAdapterEventStreamError } from "../../policy/runtime/providerRuntimeErrors.ts";
import {
  knownProviderFailureMessage,
  makeProviderFailure,
} from "@exodus/provider-core/server/failure";
import { userFacingDatabaseErrorMessage } from "../../policy/messages/UserFacingErrors.ts";
import { type ProviderSettledEvent, isTerminalProviderTurnStatus } from "./runSettlement.ts";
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

type RunEventStreamParams = Pick<
  Effect.Success<ReturnType<typeof captureRunExecutionDependencies>>,
  "scope"
> &
  Pick<ReturnType<typeof makeRunTerminalEvents>, "writeFinalRunEvents"> &
  Pick<
    Effect.Success<ReturnType<typeof initializeRunStream>>,
    | "streamState"
    | "terminalEvent"
    | "latestTurnItemOrdinal"
    | "latestProviderThread"
    | "latestRootProviderTurn"
    | "eventSubscription"
    | "eventRouting"
    | "rootRunFinalized"
    | "workspaceHandedOff"
    | "finalizeRootRun"
    | "loadLostRootToolCalls"
    | "endWorkLostAfterRootRun"
    | "shouldStopProviderEventIngestion"
  > &
  Pick<
    Effect.Success<ReturnType<typeof makeRunStreamRouting>>,
    | "endPreviewActivity"
    | "routeEvent"
    | "idleFlushTicks"
    | "closeIdleFlush"
    | "flushIdleAssistantText"
    | "flushContinuousTail"
    | "ingestEvent"
  > & {
    readonly input: RunExecutionServiceV2StartRootRunInput;
    readonly refreshAfterTurn: Effect.Effect<void>;
    readonly failedProviderTurnId: ProviderTurnId;
    readonly makeFailedTerminalEvent: (
      failure: ExecutionProviderFailure,
      itemOrdinal: number,
    ) => ProviderSettledEvent;
  };

// Shares the enclosing run-stream lifecycle without per-failure span overhead.
const ensureStreamEndedWithTerminal = Effect.fnUntraced(function* (
  params: Pick<RunEventStreamParams, "terminalEvent" | "finalizeRootRun" | "input">,
) {
  const terminal = yield* Ref.get(params.terminalEvent);
  if (terminal === null) {
    // A session release interrupts or fails the stream; a clean
    // end without a terminal means the run would never settle.
    return yield* new RunExecutionIngestError({
      runId: params.input.run.id,
      cause: new ProviderAdapterEventStreamError({
        driver: params.input.providerThread.driver,
        providerSessionId: params.input.providerSessionId,
        raisedByT3: true,
        cause: "Provider event stream ended without a root terminal.",
      }),
    });
  }
  yield* params.finalizeRootRun(terminal);
});

// An exclusive session closes when its thread detaches, and no terminal follows.
// The process is gone, so a handoff settles here with no interrupt.
const trySettleWorkspaceHandoff = Effect.fnUntraced(function* (
  params: Pick<
    RunEventStreamParams,
    | "input"
    | "workspaceHandedOff"
    | "finalizeRootRun"
    | "endWorkLostAfterRootRun"
    | "failedProviderTurnId"
  >,
  squashed: unknown,
  routing: ProviderEventRoutingState,
  rootProviderTurn: ExecutionProviderTurn | null,
  completedAt: DateTime.Utc,
) {
  if (
    !isRunExecutionIngestError(squashed) ||
    !isProviderEventStreamError(squashed.cause) ||
    squashed.cause.detachedThreadId !== params.input.run.threadId ||
    !(yield* params.workspaceHandedOff)
  ) {
    return false;
  }
  const handedOff = yield* params
    .finalizeRootRun(
      {
        type: "turn.settled",
        origin: "host",
        driver: params.input.providerThread.driver,
        providerThreadId: params.input.providerThread.id,
        providerTurnId: routing.rootProviderTurnId ?? params.failedProviderTurnId,
        runOrdinal: params.input.run.ordinal,
        outcome: "interrupted",
        failure: null,
        threadDisposition: "reusable",
      },
      rootProviderTurn === null || isTerminalProviderTurnStatus(rootProviderTurn.status)
        ? undefined
        : { ...rootProviderTurn, status: "interrupted", completedAt },
    )
    .pipe(
      Effect.as(true),
      Effect.catchCauseIf(
        (settleCause) => !Cause.hasInterruptsOnly(settleCause),
        (settleCause) =>
          Effect.logWarning("orchestration V2 failed to settle a run after its workspace handoff", {
            runId: params.input.run.id,
            cause: settleCause,
          }).pipe(Effect.as(false)),
      ),
    );
  if (handedOff) {
    // Its tool calls, the handoff's own among them, died with that process.
    yield* params.endWorkLostAfterRootRun(completedAt);
    return true;
  }
  return false;
});

// Shares the ingestion failure recovery path without allocating a separate span.
const interruptAbandonedRootTurn = Effect.fnUntraced(function* (
  params: Pick<RunEventStreamParams, "input" | "terminalEvent">,
  routing: { readonly rootProviderTurnId: ProviderTurnId | null },
  providerThread: RunExecutionServiceV2StartRootRunInput["providerThread"],
  rootProviderTurn: ExecutionProviderTurn | null,
  completedAt: DateTime.Utc,
) {
  // Routing sees a terminal before persistence. Until commit, the turn still needs recovery.
  if (routing.rootProviderTurnId === null || (yield* Ref.get(params.terminalEvent)) !== null) {
    return null;
  }
  return yield* params.input.session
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
        Effect.logWarning("orchestration V2 failed to interrupt turn after ingestion failure", {
          runId: params.input.run.id,
          cause: interruptCause,
        }).pipe(Effect.as(false)),
      ),
      // A failed interrupt leaves the stored turn running so the next start
      // retries it. Only committed records can supply the recovery snapshot.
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
    );
});

// Loads optional recovery data before retrying failure finalization.
const loadFailureRecoveryContext = Effect.fnUntraced(function* (
  params: Pick<
    RunEventStreamParams,
    "streamState" | "latestTurnItemOrdinal" | "loadLostRootToolCalls" | "input"
  >,
  rootProviderTurn: ExecutionProviderTurn | null,
  runtimeLost: boolean,
) {
  const latestItemOrdinal = yield* Ref.get(params.latestTurnItemOrdinal);
  const droppedPrompt =
    params.streamState.promptDropped || rootProviderTurn?.promptDropped === true;
  const recoveredHandoffs =
    droppedPrompt && params.input.loadDroppedInlineHandoffs !== undefined
      ? yield* params.input.loadDroppedInlineHandoffs()
      : undefined;
  const lostToolCalls = runtimeLost
    ? yield* params.loadLostRootToolCalls.pipe(
        Effect.catchCauseIf(
          (loadCause) => !Cause.hasInterruptsOnly(loadCause),
          (loadCause) =>
            Effect.logWarning(
              "orchestration V2 failed to read tool calls lost with the provider runtime",
              { runId: params.input.run.id, cause: loadCause },
            ).pipe(Effect.as([])),
        ),
      )
    : [];
  return { latestItemOrdinal, droppedPrompt, recoveredHandoffs, lostToolCalls };
});

// Retries failure finalization until service shutdown or the atomic gate settles it.
const writeFailureFinalizationWithRetry = Effect.fnUntraced(function* (
  params: Pick<
    RunEventStreamParams,
    | "scope"
    | "writeFinalRunEvents"
    | "streamState"
    | "latestTurnItemOrdinal"
    | "loadLostRootToolCalls"
    | "input"
    | "refreshAfterTurn"
    | "makeFailedTerminalEvent"
  >,
  options: {
    readonly providerThread: RunExecutionServiceV2StartRootRunInput["providerThread"];
    readonly rootProviderTurn: ExecutionProviderTurn | null;
    readonly abandonedProviderTurn: ExecutionProviderTurn | null;
    readonly runtimeLost: boolean;
    readonly squashed: unknown;
    readonly completedAt: DateTime.Utc;
  },
) {
  const { latestItemOrdinal, droppedPrompt, recoveredHandoffs, lostToolCalls } =
    yield* loadFailureRecoveryContext(params, options.rootProviderTurn, options.runtimeLost);
  let nextRetryWarningAt = options.completedAt;
  yield* params
    .writeFinalRunEvents({
      run: params.input.run,
      rootNode: params.input.rootNode,
      checkpointScope: params.input.checkpointScope,
      providerThread: options.providerThread,
      attempt: params.input.attempt,
      ...(options.abandonedProviderTurn === null
        ? {}
        : { abandonedProviderTurn: options.abandonedProviderTurn }),
      ...(recoveredHandoffs === undefined ? {} : { restoredHandoffs: recoveredHandoffs }),
      lostToolCalls,
      completedAt: options.completedAt,
      terminal: {
        ...params.makeFailedTerminalEvent(
          makeProviderFailure({
            cause: options.squashed,
            message:
              knownProviderFailureMessage(options.squashed) ??
              userFacingDatabaseErrorMessage(options.squashed),
            class: "unknown",
          }),
          latestItemOrdinal + 1,
        ),
        ...(droppedPrompt ? { promptDropped: true as const } : {}),
      },
      failureItemPersisted: false,
      refreshAfterTurn: params.refreshAfterTurn,
    })
    .pipe(
      // Storage failures can be defects; retry both failure channels.
      Effect.catchCause((writeCause) =>
        Effect.gen(function* () {
          if (Cause.hasInterruptsOnly(writeCause)) {
            return yield* Effect.failCause(writeCause);
          }
          const now = yield* DateTime.now;
          if (DateTime.isGreaterThanOrEqualTo(now, nextRetryWarningAt)) {
            yield* Effect.logWarning("orchestration V2 run failure finalization retry", {
              runId: params.input.run.id,
              attemptId: params.input.attempt.id,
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
      Effect.forkIn(params.scope),
      Effect.flatMap(Fiber.join),
    );
});

// Server shutdown interrupts the subscription and leaves the run to restart recovery.
const handleRunEventStreamFailure = Effect.fnUntraced(function* (
  params: RunEventStreamParams,
  cause: Cause.Cause<unknown>,
) {
  const completedAt = yield* DateTime.now;
  const routing = yield* Ref.get(params.eventRouting);
  const rootProviderTurn = yield* Ref.get(params.latestRootProviderTurn);
  const squashed = Cause.squash(cause);
  if (yield* trySettleWorkspaceHandoff(params, squashed, routing, rootProviderTurn, completedAt)) {
    return;
  }
  yield* Effect.logWarning("orchestration V2 provider event ingestion failed", {
    runId: params.input.run.id,
    cause,
  });
  // An adapter fails its stream when its runtime is gone. A failed write, or a session T3
  // released or saw end, leaves work that can still report or that the releaser settles.
  const runtimeLost =
    isRunExecutionIngestError(squashed) &&
    isProviderEventStreamError(squashed.cause) &&
    squashed.cause.raisedByT3 !== true;
  if (yield* Ref.get(params.rootRunFinalized)) {
    if (runtimeLost) yield* params.endWorkLostAfterRootRun(completedAt);
    return;
  }
  const providerThread = yield* Ref.get(params.latestProviderThread);
  const abandonedProviderTurn = yield* interruptAbandonedRootTurn(
    params,
    routing,
    providerThread,
    rootProviderTurn,
    completedAt,
  );
  yield* writeFailureFinalizationWithRetry(params, {
    providerThread,
    rootProviderTurn,
    abandonedProviderTurn,
    runtimeLost,
    squashed,
    completedAt,
  });
});

export const startRunEventStream = Effect.fnUntraced(function* (params: RunEventStreamParams) {
  const {
    eventSubscription,
    idleFlushTicks,
    flushIdleAssistantText,
    ingestEvent,
    routeEvent,
    shouldStopProviderEventIngestion,
    closeIdleFlush,
    endPreviewActivity,
    input,
  } = params;
  const providerEventFiber = yield* eventSubscription.events.pipe(
    Stream.merge(Stream.fromQueue(idleFlushTicks), { haltStrategy: "left" }),
    // Per-event consumption keeps writes ordered without allocating a tracing span per delta.
    Stream.runForEachWhile(
      Effect.fnUntraced(function* (event) {
        if (event.type === "idle_flush") yield* flushIdleAssistantText(event.at);
        else if (event.type !== "session.status" && event.type !== "steer.updated")
          yield* ingestEvent(yield* routeEvent(event));
        return !(yield* shouldStopProviderEventIngestion);
      }),
    ),
    // EOF/disconnect can arrive without a final content snapshot. Drain only already accepted
    // text, in the consumer, before recovery settles the run. A storage failure is not a
    // provider disconnect, and a failed last write must not hide the original runtime loss.
    Effect.tapError((error) =>
      isProviderEventStreamError(error)
        ? params.flushContinuousTail({ endedBy: error.raisedByT3 ? "interrupted" : "failed" }).pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                Effect.logWarning("Failed to publish assistant tail after disconnect", { cause }),
            ),
          )
        : Effect.void,
    ),
    Effect.tap(() => params.flushContinuousTail({ endedBy: "failed" })),
    Effect.ensuring(closeIdleFlush),
    Effect.mapError((cause) => new RunExecutionIngestError({ runId: input.run.id, cause })),
    Effect.flatMap(() => ensureStreamEndedWithTerminal(params)),
    // Server shutdown interrupts the subscription and leaves the run to
    // restart recovery; every other failure fails the run.
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => handleRunEventStreamFailure(params, cause),
    ),
    Effect.ensuring(endPreviewActivity),
    Effect.ensuring(eventSubscription.close),
    Effect.forkDetach,
  );
  return { providerEventFiber };
});
