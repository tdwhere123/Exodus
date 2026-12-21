import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Tracer from "effect/Tracer";

import type { ConnectionCatalogEntry } from "../model/catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  type ConnectionAttemptError,
  type ConnectionTarget,
  type NetworkStatus,
  NO_REFUSED_ROUTES,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../model/model.ts";
import * as RpcSession from "../../../transport/rpc/session.ts";
import { safeErrorLogAttributes } from "../../diagnostics/safeLog.ts";
import * as ConnectionWakeups from "./wakeups.ts";
import { credentialConnectionId, connectionRouteId } from "../model/routes.ts";
import {
  type AttemptOutcome,
  availableState,
  type ConnectedLease,
  connectingState,
  failureFromCause,
  mergeRefusedRoutes,
  offlineState,
  type PendingRetryTrace,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
  retryDelayMs,
  type TracedAttemptFailure,
  unexpectedFailure,
} from "./stateHelpers.ts";
import { createLeaseLifecycle } from "./leaseMonitor.ts";
import {
  type EnvironmentSupervisorOptions,
  createSupervisorState,
  createRouteChecks,
  createConnectionDriver,
  createTracedConnection,
} from "./connectionEstablishment.ts";

export { type EnvironmentSupervisorOptions } from "./connectionEstablishment.ts";

const SESSION_LOSS_RETRY_DELAY_MS = 250;
// Someone is approving this device on the host; check back soon rather than climbing the ladder.
const APPROVAL_PENDING_RETRY_DELAY_MS = 4_000;
// A request lives 10 minutes; past that nobody is approving, so a forgotten device backs off.
const APPROVAL_PENDING_FAST_RETRIES = 150;

const BACKOFF_RESET_AFTER_MS = 30_000;
// A better route that answered the check but then failed to connect is not
// tried again for this long, so a flaky LAN cannot bounce the connection.
const BETTER_ROUTE_COOLDOWN_MS = 300_000;

export class EnvironmentSupervisor extends Context.Service<
  EnvironmentSupervisor,
  {
    readonly target: ConnectionTarget;
    readonly state: SubscriptionRef.SubscriptionRef<SupervisorConnectionState>;
    readonly session: SubscriptionRef.SubscriptionRef<Option.Option<RpcSession.RpcSession>>;
    readonly prepared: SubscriptionRef.SubscriptionRef<Option.Option<PreparedConnection>>;
    readonly connect: Effect.Effect<void>;
    readonly disconnect: Effect.Effect<void>;
    readonly retryNow: Effect.Effect<void>;
  }
>()("@exodus/client-runtime/host/connection/supervisor/supervisor/EnvironmentSupervisor") {}

function createRetryLadder() {
  return {
    failureCount: 0,
    backoffFailures: 0,
    approvalWaits: 0,
    latestFailure: null as ConnectionAttemptError | null,
    pendingRetry: Option.none<PendingRetryTrace>(),
    resetRetryLadder() {
      this.failureCount = 0;
      this.backoffFailures = 0;
      this.approvalWaits = 0;
      this.pendingRetry = Option.none<PendingRetryTrace>();
    },
  };
}

function createConnectionAttempt(ctx: ReturnType<typeof createLeaseLifecycle>) {
  // Attempt spans stop at establishment. The live lease can run indefinitely.
  const runAttempt = Effect.fnUntraced(function* (
    attempt: number,
    nextGeneration: number,
    lastFailure: ConnectionAttemptError | null,
    pendingRetry: Option.Option<PendingRetryTrace>,
    ignoreOffline: boolean,
  ) {
    const result = yield* ctx.establishAttempt(
      attempt,
      nextGeneration,
      lastFailure,
      pendingRetry,
      ignoreOffline,
    );
    if (result._tag !== "Ready") return result;
    const { switchingTo, active } = result;
    if (Option.isSome(switchingTo)) {
      const landed = connectionRouteId(active.lease.prepared.target);
      if (landed !== switchingTo.value) {
        const until =
          (yield* Clock.monotonicTimeNanos) + BigInt(BETTER_ROUTE_COOLDOWN_MS) * 1_000_000n;
        yield* Ref.update(ctx.routeCooldowns, (current) =>
          new Map(current).set(switchingTo.value, until),
        );
      }
    }
    const currentIntent = yield* Ref.get(ctx.intent);
    if (!currentIntent.desired || (currentIntent.network === "offline" && !ignoreOffline)) {
      return {
        _tag: "Interrupted",
        established: false,
        stable: false,
        resetRetry: false,
      } satisfies AttemptOutcome;
    }

    const routes = yield* ctx.currentRoutes;
    const activeRouteId = connectionRouteId(active.lease.prepared.target);
    const connectedLease: ConnectedLease = {
      ...active.lease,
      activeRoute: routes.find((route) => connectionRouteId(route.target) === activeRouteId),
      generation: nextGeneration,
    };
    const refusedRouteIds = yield* Ref.updateAndGet(ctx.refusedRoutes, (known) =>
      mergeRefusedRoutes(
        known,
        active.lease.refusedRouteIds,
        (id) =>
          id !== activeRouteId && routes.some((route) => connectionRouteId(route.target) === id),
      ),
    );
    const connectedAt = yield* Clock.currentTimeMillis;
    ctx.activeSession.generation = nextGeneration;
    yield* SubscriptionRef.set(ctx.prepared, Option.some(connectedLease.prepared));
    yield* SubscriptionRef.set(ctx.session, Option.some(connectedLease.session));
    if (ctx.options?.learnRoutes !== undefined) {
      yield* ctx.learnRoutesFrom(ctx.options.learnRoutes, connectedLease).pipe(Effect.forkScoped);
    }
    yield* ctx.setState({
      desired: true,
      network: currentIntent.network,
      phase: "connected",
      stage: null,
      attempt,
      generation: nextGeneration,
      lastFailure: null,
      retryAt: null,
      refusedRouteIds,
    });

    const connectedExit = yield* Effect.raceFirst(
      connectedLease.session.closed.pipe(
        Effect.mapError((error): TracedAttemptFailure => ({
          error,
          attemptSpan: active.attemptSpan,
        })),
      ),
      ctx.monitorConnectedLease(connectedLease).pipe(
        Effect.mapError((error): TracedAttemptFailure => ({
          error,
          attemptSpan: active.attemptSpan,
        })),
      ),
    ).pipe(Effect.exit);
    const connectedForMs = (yield* Clock.currentTimeMillis) - connectedAt;
    if (Exit.isSuccess(connectedExit)) {
      return {
        _tag: "Interrupted",
        established: true,
        stable: connectedForMs >= BACKOFF_RESET_AFTER_MS,
        resetRetry: connectedExit.value,
      } satisfies AttemptOutcome;
    }
    yield* ctx.logUnexpectedFailure("attempt", connectedExit.cause);
    const outcome = failureFromCause(
      ctx.target,
      connectedExit.cause,
      true,
      connectedForMs >= BACKOFF_RESET_AFTER_MS,
    );
    yield* Effect.void.pipe(
      Effect.withSpan("EnvironmentSupervisor.connectionLost", {
        root: true,
        attributes: {
          "environment.id": ctx.target.environmentId,
          "environment.label": ctx.target.label,
          "environment.target.kind": ctx.target._tag,
          "connection.connected_ms": connectedForMs,
          "connection.failure.reason": outcome.failure.error.reason,
          "connection.failure.detail": outcome.failure.error.detail,
        },
      }),
    );
    return outcome;
  }, Effect.ensuring(ctx.clearLease));

  return { ...ctx, runAttempt };
}

function createRetrySignals(ctx: ReturnType<typeof createConnectionAttempt>) {
  const { intent, signals, activeSession, setState } = ctx;
  // Waiting between attempts must not keep an attempt span open.
  const waitForRetrySignal = Effect.fnUntraced(function* (delayMs: number) {
    // @effect-diagnostics-next-line raceFirstWithSleepToTimeout:off - the sleep is the retry delay (false), not a timeout around the signal loop
    return yield* Effect.raceFirst(
      Effect.sleep(delayMs).pipe(Effect.as(false)),
      Effect.gen(function* () {
        for (;;) {
          const next = yield* Queue.take(signals);
          switch (next._tag) {
            case "Wakeup":
              return ConnectionWakeups.resetsRetryBackoff(next.reason);
            case "ConnectRequested":
            case "DisconnectRequested":
            case "RetryRequested":
            case "NetworkChanged":
              return false;
            case "BetterRouteAvailable":
              break;
          }
        }
      }),
    );
  });

  const waitForSignal = Queue.take(signals).pipe(
    Effect.repeat({ while: (next) => next._tag === "BetterRouteAvailable" }),
    Effect.map(
      (next) => next._tag === "Wakeup" && ConnectionWakeups.resetsRetryBackoff(next.reason),
    ),
  );

  // The attempt span ends before the backoff starts.
  const waitAfterFailure = Effect.fnUntraced(function* (
    ladder: ReturnType<typeof createRetryLadder>,
    attempt: number,
    attemptSpan: Option.Option<Tracer.Span>,
    error: ConnectionAttemptError,
    established: boolean,
  ) {
    // The first loss of a live session retries almost at once; the ladder
    // still counts it, so a host that keeps dropping sessions backs off.
    const firstLoss = established && ladder.failureCount === 0;
    ladder.failureCount += 1;
    if (error.reason === "approval-pending") ladder.approvalWaits += 1;
    const awaitingApproval =
      error.reason === "approval-pending" && ladder.approvalWaits <= APPROVAL_PENDING_FAST_RETRIES;
    if (!awaitingApproval) ladder.backoffFailures += 1;
    const delayMs = awaitingApproval
      ? APPROVAL_PENDING_RETRY_DELAY_MS
      : firstLoss
        ? Math.round(SESSION_LOSS_RETRY_DELAY_MS * (0.5 + (yield* Random.next) / 2))
        : error.reason === "approval-pending"
          ? Math.max(
              APPROVAL_PENDING_RETRY_DELAY_MS,
              retryDelayMs(ladder.backoffFailures - 1, yield* Random.next),
            )
          : retryDelayMs(ladder.backoffFailures - 1, yield* Random.next);
    ladder.pendingRetry = Option.map(attemptSpan, (previousAttempt) => ({
      previousAttempt,
      failureCount: ladder.failureCount,
      delayMs,
      reason: error.reason,
    }));
    const failedIntent = yield* Ref.get(intent);
    yield* setState({
      desired: failedIntent.desired,
      network: failedIntent.network,
      phase: "backoff",
      stage: null,
      attempt,
      generation: activeSession.generation,
      lastFailure: ladder.latestFailure,
      retryAt: (yield* Clock.currentTimeMillis) + delayMs,
      refusedRouteIds: NO_REFUSED_ROUTES,
    });
    const applicationActivated = yield* waitForRetrySignal(delayMs);
    if (applicationActivated) {
      ladder.resetRetryLadder();
    }
  });
  return { ...ctx, waitForRetrySignal, waitForSignal, waitAfterFailure };
}

function runScopedAttempt(
  ctx: ReturnType<typeof createRetrySignals>,
  ladder: ReturnType<typeof createRetryLadder>,
  attempt: number,
  ignoreOffline: boolean,
) {
  const { activeSession, runAttempt, logUnexpectedFailure, target } = ctx;
  const nextGeneration = activeSession.generation + 1;
  return Effect.acquireUseRelease(
    Scope.make(),
    (scope) =>
      runAttempt(
        attempt,
        nextGeneration,
        ladder.latestFailure,
        ladder.pendingRetry,
        ignoreOffline,
      ).pipe(
        Scope.provide(scope),
        Effect.catchCause((cause) =>
          logUnexpectedFailure("attempt", cause).pipe(
            Effect.as(
              failureFromCause(target, cause, activeSession.generation === nextGeneration, false),
            ),
          ),
        ),
      ),
    (scope, exit) =>
      Scope.close(scope, exit).pipe(
        Effect.catchCause((cause) => logUnexpectedFailure("release", cause)),
      ),
  );
}

function createRetryLoop(ctx: ReturnType<typeof createRetrySignals>) {
  // The reconnect loop lives for the entire supervisor scope.
  const run = Effect.fnUntraced(function* () {
    const ladder = createRetryLadder();
    let replacing = false;

    for (;;) {
      const retryRequested = yield* Ref.getAndSet(ctx.resetRetryState, false);
      if (retryRequested) {
        ladder.resetRetryLadder();
        ladder.latestFailure = null;
      }
      const currentIntent = yield* Ref.get(ctx.intent);
      if (!currentIntent.desired) {
        ladder.resetRetryLadder();
        ladder.latestFailure = null;
        yield* ctx.clearLease;
        yield* ctx.setState(availableState(currentIntent, ctx.activeSession.generation));
        yield* ctx.waitForSignal;
        continue;
      }
      // The platform's offline report can stay wrong after the network is back,
      // so an explicit retry still tries instead of waiting for it to change.
      const ignoreOffline = replacing || retryRequested;
      if (currentIntent.network === "offline" && !ignoreOffline) {
        yield* ctx.clearLease;
        yield* ctx.setState(
          offlineState(
            currentIntent,
            ctx.activeSession.generation,
            ladder.failureCount + 1,
            ladder.latestFailure,
          ),
        );
        const applicationActivated = yield* ctx.waitForSignal;
        if (applicationActivated) {
          ladder.resetRetryLadder();
        }
        continue;
      }

      const attempt = ladder.failureCount + 1;
      const outcome: AttemptOutcome = yield* runScopedAttempt(ctx, ladder, attempt, ignoreOffline);
      replacing = false;
      const failedProbe = yield* Ref.getAndSet(ctx.probeUnanswered, false);
      if (outcome.established) {
        // A session came up, so no earlier failure describes the connection.
        // Losing a live session is not a failed connection either, for example
        // a socket the OS killed while the app was suspended: its replacement
        // reports no failure until it fails itself.
        ladder.latestFailure = null;
        if (outcome.stable) {
          ladder.resetRetryLadder();
        }
      }
      if (outcome._tag === "Interrupted") {
        if (outcome.resetRetry) {
          ladder.resetRetryLadder();
          replacing = true;
        }
        continue;
      }

      const attemptSpan: Option.Option<Tracer.Span> = outcome.failure.attemptSpan;
      const error: ConnectionAttemptError = outcome.failure.error;
      if (!outcome.established) {
        ladder.latestFailure = error;
      }
      if (error._tag === "ConnectionBlockedError") {
        const blockedIntent = yield* Ref.get(ctx.intent);
        yield* ctx.setState({
          desired: blockedIntent.desired,
          network: blockedIntent.network,
          phase: "blocked",
          stage: null,
          attempt,
          generation: ctx.activeSession.generation,
          lastFailure: error,
          retryAt: null,
          refusedRouteIds: NO_REFUSED_ROUTES,
        });
        const applicationActivated = yield* ctx.waitForSignal;
        if (applicationActivated) {
          ladder.resetRetryLadder();
        }
        continue;
      }

      if (failedProbe) {
        ladder.resetRetryLadder();
        yield* ctx.setState(
          connectingState(
            yield* Ref.get(ctx.intent),
            ctx.activeSession.generation,
            1,
            ladder.latestFailure,
          ),
        );
        continue;
      }

      yield* ctx.waitAfterFailure(ladder, attempt, attemptSpan, error, outcome.established);
    }
  });

  return { ...ctx, run };
}

// Keep setup in the parent span.
const startListeners = Effect.fnUntraced(function* (ctx: ReturnType<typeof createRetryLoop>) {
  const {
    target,
    connectivity,
    wakeups,
    targetNetwork,
    intent,
    signals,
    forgetSilentRoutes,
    signal,
    activeSession,
    checkBetterRoutes,
    betterRouteChecks,
    clearLease,
    setState,
    logUnexpectedFailure,
    waitForRetrySignal,
    run,
  } = ctx;
  // Registered before the fibers below so closing the scope interrupts them first.
  // A loop still running when the queue shuts down would report that as a failure.
  yield* Effect.addFinalizer(() => Queue.shutdown(signals).pipe(Effect.andThen(clearLease)));
  // A defect in a background listener would otherwise end it for good, silently.
  // Untraced: a span here would stay open for the supervisor's whole lifetime.
  const keepRunning = Effect.fnUntraced(
    function* (task: string, effect: Effect.Effect<void>, onRestart?: Effect.Effect<void>) {
      let current = effect;
      while (true) {
        const exit = yield* Effect.exit(current);
        if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
        yield* Effect.logError("Connection supervisor task failed; restarting it.").pipe(
          Effect.annotateLogs({
            "environment.id": target.environmentId,
            "environment.label": target.label,
            task,
            ...safeErrorLogAttributes(exit.cause.reasons.find(Cause.isDieReason)?.defect),
          }),
        );
        yield* Effect.sleep(RETRY_BASE_DELAY_MS);
        current = onRestart ? onRestart.pipe(Effect.andThen(effect)) : effect;
      }
    },
    (self) => Effect.forkScoped(self),
  );

  const applyNetwork = (network: NetworkStatus) =>
    Ref.modify(intent, (current) => {
      const next = targetNetwork(network);
      return current.network === next
        ? [false, current]
        : ([true, { ...current, network: next }] as const);
    }).pipe(
      Effect.flatMap((changed) =>
        changed
          ? (network === "offline" ? Effect.void : forgetSilentRoutes).pipe(
              Effect.andThen(signal({ _tag: "NetworkChanged", network })),
            )
          : Effect.void,
      ),
    );
  // A restarted listener may have missed changes while it was down.
  yield* keepRunning(
    "network-listener",
    connectivity.changes.pipe(Stream.runForEach(applyNetwork)),
    connectivity.status.pipe(Effect.flatMap(applyNetwork)),
  );
  yield* keepRunning(
    "wakeup-listener",
    wakeups.changes.pipe(
      Stream.filter(ConnectionWakeups.reachesConnectionSupervisor),
      Stream.runForEach((reason) =>
        // A long suspension can hide a network change the platform never reported.
        (reason === "network-changed" || reason === "application-active-long"
          ? forgetSilentRoutes
          : Effect.void
        ).pipe(Effect.andThen(signal({ _tag: "Wakeup", reason }))),
      ),
    ),
  );
  yield* keepRunning(
    "better-route-checker",
    Queue.take(betterRouteChecks).pipe(Effect.flatMap(checkBetterRoutes), Effect.forever),
  );
  // A restarted loop has forgotten its retry ladder, so it waits out the
  // ladder's ceiling unless a signal cuts the wait short.
  yield* run().pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        yield* logUnexpectedFailure("loop", cause);
        const currentIntent = yield* Ref.get(intent);
        const lastFailure = unexpectedFailure(target).error;
        yield* setState(
          !currentIntent.desired
            ? availableState(currentIntent, activeSession.generation)
            : currentIntent.network === "offline"
              ? offlineState(currentIntent, activeSession.generation, 1, lastFailure)
              : {
                  desired: true,
                  network: currentIntent.network,
                  phase: "backoff",
                  stage: null,
                  attempt: 1,
                  generation: activeSession.generation,
                  lastFailure,
                  retryAt: (yield* Clock.currentTimeMillis) + RETRY_MAX_DELAY_MS,
                  refusedRouteIds: NO_REFUSED_ROUTES,
                },
        );
        yield* waitForRetrySignal(RETRY_MAX_DELAY_MS);
      }),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  return ctx;
});

export const make = Effect.fn("EnvironmentSupervisor.make")(function* (
  entry: ConnectionCatalogEntry,
  options?: EnvironmentSupervisorOptions,
): Effect.fn.Return<
  EnvironmentSupervisor["Service"] & {
    readonly bearerStored: (connectionId: string, token: string) => Effect.Effect<void>;
  },
  never,
  | Connectivity.Connectivity
  | ConnectionDriver.ConnectionDriver
  | Scope.Scope
  | ConnectionWakeups.ConnectionWakeups
> {
  const supervisorStateContext = yield* createSupervisorState(entry, options);
  const routeChecksContext = yield* createRouteChecks(supervisorStateContext);
  const connectionDriverContext = createConnectionDriver(routeChecksContext);
  const tracedConnectionContext = createTracedConnection(connectionDriverContext);
  const establishmentRaceContext = createLeaseLifecycle(tracedConnectionContext);
  const connectionAttemptContext = createConnectionAttempt(establishmentRaceContext);
  const retrySignalsContext = createRetrySignals(connectionAttemptContext);
  const retryLoopContext = createRetryLoop(retrySignalsContext);
  const startListenersContext = yield* startListeners(retryLoopContext);
  const { target, intent, resetRetryState, state, session, prepared, signal, activeSession } =
    startListenersContext;
  const connect = Ref.update(intent, (current) => ({
    ...current,
    desired: true,
  })).pipe(
    Effect.andThen(signal({ _tag: "ConnectRequested" })),
    Effect.withSpan("EnvironmentSupervisor.connect"),
  );

  const disconnect = Ref.update(intent, (current) => ({
    ...current,
    desired: false,
  })).pipe(
    Effect.andThen(signal({ _tag: "DisconnectRequested" })),
    Effect.withSpan("EnvironmentSupervisor.disconnect"),
  );

  const retryNow = Ref.set(resetRetryState, true).pipe(
    Effect.andThen(signal({ _tag: "RetryRequested" })),
    Effect.withSpan("EnvironmentSupervisor.retryNow"),
  );

  const bearerStored = Effect.fn("EnvironmentSupervisor.bearerStored")(function* (
    connectionId: string,
    token: string,
  ) {
    const observed = yield* SubscriptionRef.get(state);
    if (
      observed.phase === "connecting" ||
      observed.phase === "backoff" ||
      (observed.phase === "blocked" && observed.lastFailure?.reason === "authentication")
    ) {
      yield* retryNow;
      return;
    }
    if (observed.phase !== "connected") return;
    const lease = yield* SubscriptionRef.get(prepared);
    if (
      Option.isNone(lease) ||
      lease.value.target._tag !== "BearerConnectionTarget" ||
      credentialConnectionId(lease.value.target.connectionId) !== connectionId ||
      lease.value.httpAuthorization?._tag !== "Bearer" ||
      lease.value.httpAuthorization.token === token
    )
      return;
    yield* SubscriptionRef.updateSome(prepared, (current) =>
      observed.generation === activeSession.generation &&
      Option.isSome(current) &&
      current.value === lease.value
        ? Option.some(
            Option.some({ ...lease.value, httpAuthorization: { _tag: "Bearer" as const, token } }),
          )
        : Option.none(),
    );
  });

  return {
    target,
    state,
    session,
    prepared,
    connect,
    disconnect,
    retryNow,
    bearerStored,
  };
});
