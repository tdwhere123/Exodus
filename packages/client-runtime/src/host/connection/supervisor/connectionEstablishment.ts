import { msg } from "gt-i18n";
import { translatableDetail } from "../../diagnostics/translatable.ts";
import { withRelayClientTracing } from "@exodus/shared/relayTracing";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Tracer from "effect/Tracer";

import type { ConnectionCatalogEntry, ConnectionRoute } from "../model/catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  type ConnectionAttemptError,
  type NetworkStatus,
  NO_REFUSED_ROUTES,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../model/model.ts";
import * as RpcSession from "../../../transport/rpc/session.ts";
import { safeErrorLogAttributes } from "../../diagnostics/safeLog.ts";
import { NETWORK_BLOCKING_HINT } from "../../diagnostics/network.ts";
import * as ConnectionWakeups from "./wakeups.ts";
import {
  connectionRouteId,
  connectionRouteKind,
  connectionRoutes,
  entryWithRoutes,
  insertRoute,
  type ReportedEndpoint,
} from "../model/routes.ts";
import {
  annotateTarget,
  availableState,
  backOffSilentRoute,
  type ConnectedLease,
  connectingState,
  mergeRefusedRoutes,
  offlineState,
  type PendingRetryTrace,
  type SilentRoute,
  type SupervisorIntent,
  type SupervisorSignal,
  type TracedAttemptFailure,
} from "./stateHelpers.ts";

export interface EnvironmentSupervisorOptions {
  readonly initiallyDesired?: boolean;
  readonly learnRoutes?: (input: {
    readonly activeRoute: ConnectionRoute;
    readonly reported: ReadonlyArray<ReportedEndpoint>;
  }) => Effect.Effect<Option.Option<ConnectionCatalogEntry>>;
}

// Keep setup in the parent span.
const createSupervisorState = Effect.fnUntraced(function* (
  entry: ConnectionCatalogEntry,
  options?: EnvironmentSupervisorOptions,
) {
  const target = entry.target;
  const usesRelay = connectionRoutes(entry).some(
    (route) => route.target._tag === "RelayConnectionTarget",
  );
  const setupTimeout = msg("{host} did not respond during connection setup.", {
    host: target.label,
  });
  const setupTimeoutDetail = usesRelay
    ? translatableDetail(setupTimeout, NETWORK_BLOCKING_HINT)
    : translatableDetail(setupTimeout);
  yield* annotateTarget(target);

  const connectivity = yield* Connectivity.Connectivity;
  const driver = yield* ConnectionDriver.ConnectionDriver;
  const wakeups = yield* ConnectionWakeups.ConnectionWakeups;
  // The primary environment served this client or runs beside it on loopback,
  // so the device reporting offline (often wrongly) never parks it. The report
  // still probes its live session, like any other network change.
  const targetNetwork = (network: NetworkStatus): NetworkStatus =>
    network === "offline" && target._tag === "PrimaryConnectionTarget" ? "unknown" : network;
  const initialIntent: SupervisorIntent = {
    desired: options?.initiallyDesired ?? false,
    network: targetNetwork(yield* connectivity.status),
  };
  const intent = yield* Ref.make(initialIntent);
  const signals = yield* Queue.unbounded<SupervisorSignal>();
  const resetRetryState = yield* Ref.make(false);
  const probeUnanswered = yield* Ref.make(false);
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(
    !initialIntent.desired
      ? availableState(initialIntent, 0)
      : initialIntent.network === "offline"
        ? offlineState(initialIntent, 0, 0, null)
        : connectingState(initialIntent, 0, 1, null),
  );
  const session = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(Option.none());
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none());
  // Learned routes arrive while a session is live, so the route list is read
  // fresh by each attempt and check instead of being fixed at creation.
  const currentEntry = yield* Ref.make(entry);
  const currentRoutes = Ref.get(currentEntry).pipe(Effect.map(connectionRoutes));
  const preferredRouteId = yield* Ref.make(Option.none<string>());
  const routeCooldowns = yield* Ref.make<ReadonlyMap<string, bigint>>(new Map());
  // Outlives sessions so a reconnect shows a refusal seen earlier; a route leaves once it connects.
  const refusedRoutes = yield* Ref.make(NO_REFUSED_ROUTES);
  // The generation keeps a check that started before a reset from recording
  // its stale failures after it.
  const silentRoutes = yield* Ref.make({
    generation: 0,
    routes: new Map<string, SilentRoute>() as ReadonlyMap<string, SilentRoute>,
  });
  const forgetSilentRoutes = Ref.update(silentRoutes, ({ generation }) => ({
    generation: generation + 1,
    routes: new Map(),
  }));

  const attemptEntry = Effect.gen(function* () {
    const latest = yield* Ref.get(currentEntry);
    const routes = connectionRoutes(latest);
    const preferred = yield* Ref.getAndSet(preferredRouteId, Option.none());
    if (Option.isNone(preferred)) return latest;
    const route = routes.find(
      (candidate) => connectionRouteId(candidate.target) === preferred.value,
    );
    return route === undefined
      ? latest
      : entryWithRoutes(latest, [route, ...routes.filter((candidate) => candidate !== route)]);
  });

  const signal = Effect.fn("EnvironmentSupervisor.signal")(function* (next: SupervisorSignal) {
    yield* Queue.offer(signals, next);
  });

  // Advanced as a session goes live and kept across loop restarts, so no two sessions share one.
  const activeSession = { generation: 0 };
  return {
    options,
    target,
    usesRelay,
    setupTimeoutDetail,
    connectivity,
    driver,
    wakeups,
    targetNetwork,
    intent,
    signals,
    resetRetryState,
    probeUnanswered,
    state,
    session,
    prepared,
    currentEntry,
    currentRoutes,
    preferredRouteId,
    routeCooldowns,
    refusedRoutes,
    silentRoutes,
    forgetSilentRoutes,
    attemptEntry,
    signal,
    activeSession,
  };
});

// Keep setup in the parent span.
const createRouteChecks = Effect.fnUntraced(function* (
  ctx: Effect.Success<ReturnType<typeof createSupervisorState>>,
) {
  const {
    driver,
    state,
    session,
    currentEntry,
    currentRoutes,
    routeCooldowns,
    refusedRoutes,
    silentRoutes,
    signal,
  } = ctx;
  const routeIndex = (lease: ConnectedLease) =>
    currentRoutes.pipe(
      Effect.map((routes) => {
        const activeId = connectionRouteId(lease.prepared.target);
        const index = routes.findIndex((route) => connectionRouteId(route.target) === activeId);
        return index === -1 && lease.activeRoute !== undefined
          ? insertRoute(routes, lease.activeRoute).findIndex(
              (route) => connectionRouteId(route.target) === activeId,
            )
          : index;
      }),
    );

  // Repeated route checks and config observations share the supervisor lifetime.
  const checkBetterRoutes = Effect.fnUntraced(function* (lease: ConnectedLease) {
    const latest = yield* Ref.get(currentEntry);
    const current = yield* routeIndex(lease);
    if (current <= 0) return;
    const now = yield* Clock.monotonicTimeNanos;
    const cooldowns = yield* Ref.get(routeCooldowns);
    const silent = yield* Ref.get(silentRoutes);
    const better = connectionRoutes(latest)
      .slice(0, current)
      .filter((route) => {
        const id = connectionRouteId(route.target);
        return (cooldowns.get(id) ?? 0n) <= now && (silent.routes.get(id)?.until ?? 0n) <= now;
      });
    const results = yield* Effect.forEach(
      better,
      (route: ConnectionRoute) => driver.preflight(latest, route),
      { concurrency: "unbounded" },
    );
    yield* Ref.update(silentRoutes, (previous) => {
      if (previous.generation !== silent.generation) return previous;
      const routes = new Map(previous.routes);
      for (const [position, route] of better.entries()) {
        const id = connectionRouteId(route.target);
        if (results[position] !== "silent") routes.delete(id);
        else routes.set(id, backOffSilentRoute(previous.routes.get(id), now));
      }
      return { generation: previous.generation, routes };
    });
    const live = yield* SubscriptionRef.get(session);
    if (Option.isNone(live) || live.value !== lease.session) return;
    const refused = better
      .filter((_route, position) => results[position] === "refused")
      .map((route) => connectionRouteId(route.target));
    if (refused.length > 0) {
      const known = yield* Ref.updateAndGet(refusedRoutes, (current) =>
        mergeRefusedRoutes(current, refused, () => true),
      );
      yield* SubscriptionRef.updateSome(state, (current) =>
        current.phase === "connected" &&
        current.generation === lease.generation &&
        current.refusedRouteIds !== known
          ? Option.some({ ...current, refusedRouteIds: known })
          : Option.none(),
      );
    }
    const index = results.indexOf("ready");
    if (index === -1) return;
    yield* signal({
      _tag: "BetterRouteAvailable",
      routeId: connectionRouteId(better[index]!.target),
    });
  });

  const betterRouteChecks = yield* Queue.dropping<ConnectedLease>(1);
  const requestBetterRouteCheck = (lease: ConnectedLease) =>
    routeIndex(lease).pipe(
      Effect.flatMap((index) =>
        index > 0 ? Queue.offer(betterRouteChecks, lease).pipe(Effect.asVoid) : Effect.void,
      ),
    );

  const learnRoutesFrom = Effect.fnUntraced(function* (
    learn: NonNullable<EnvironmentSupervisorOptions["learnRoutes"]>,
    lease: ConnectedLease,
  ) {
    const activeRoute = lease.activeRoute;
    if (activeRoute === undefined) return;
    yield* lease.session.subscribeServerConfig().pipe(
      Stream.filter((event) => event.type === "snapshot"),
      Stream.map((event) => event.config.directEndpoints),
      Stream.filter((reported) => reported !== undefined),
      Stream.changesWith((previous, next) => JSON.stringify(previous) === JSON.stringify(next)),
      Stream.runForEach((reported) =>
        Effect.gen(function* () {
          const updated = yield* learn({ activeRoute, reported });
          if (Option.isSome(updated)) {
            yield* Ref.set(currentEntry, updated.value);
            yield* requestBetterRouteCheck(lease);
          }
        }),
      ),
      Effect.ignoreCause({ log: true }),
    );
  });

  return { ...ctx, checkBetterRoutes, betterRouteChecks, requestBetterRouteCheck, learnRoutesFrom };
});

function createConnectionDriver(ctx: Effect.Success<ReturnType<typeof createRouteChecks>>) {
  const { target, driver, intent, state, session, prepared, currentRoutes, attemptEntry } = ctx;
  const clearLease = Effect.all(
    [SubscriptionRef.set(session, Option.none()), SubscriptionRef.set(prepared, Option.none())],
    { discard: true },
  );

  const setState = Effect.fn("EnvironmentSupervisor.setState")(function* (
    next: SupervisorConnectionState,
  ) {
    yield* SubscriptionRef.set(state, next);
  });

  const logManagedRelayAccountChange = Effect.logInfo(
    "Managed relay account changed; restarting the environment connection.",
  ).pipe(
    Effect.annotateLogs({
      "environment.id": target.environmentId,
      "environment.label": target.label,
    }),
  );

  const logUnexpectedFailure = (
    failed: "attempt" | "release" | "loop",
    cause: Cause.Cause<TracedAttemptFailure>,
  ) => {
    const died = cause.reasons.find(Cause.isDieReason);
    if (!died && cause.reasons.some(Cause.isFailReason)) return Effect.void;
    return Effect.logError(
      `Connection ${failed} failed with an unexpected ${died ? "defect" : "interruption"}.`,
    ).pipe(
      Effect.annotateLogs({
        "environment.id": target.environmentId,
        "environment.label": target.label,
        "cause.reason_count": cause.reasons.length,
        ...(died ? safeErrorLogAttributes(died.defect) : {}),
      }),
    );
  };

  const reportProgress = Effect.fn("EnvironmentSupervisor.reportProgress")(function* (
    attempt: number,
    nextGeneration: number,
    lastFailure: ConnectionAttemptError | null,
    progress: ConnectionDriver.ConnectionDriverProgress,
  ) {
    if ("prepared" in progress) {
      yield* SubscriptionRef.set(prepared, Option.some(progress.prepared));
    }
    yield* setState(
      connectingState(yield* Ref.get(intent), nextGeneration, attempt, lastFailure, progress.stage),
    );
  });

  // Connection setup and outcome annotations share the explicit attempt span.
  const establishConnection = Effect.fnUntraced(function* (
    attempt: number,
    nextGeneration: number,
    lastFailure: ConnectionAttemptError | null,
    synchronizedRoutes: Ref.Ref<number>,
  ) {
    return yield* driver.connect(yield* attemptEntry, (progress) =>
      (progress.stage === "synchronizing"
        ? Ref.update(synchronizedRoutes, (count) => count + 1)
        : Effect.void
      ).pipe(Effect.andThen(reportProgress(attempt, nextGeneration, lastFailure, progress))),
    );
  });

  // Low-cardinality dimensions for time-to-connected dashboards; the error
  // detail stays in the span status, never in an attribute.
  const annotateAttemptOutcome = Effect.fnUntraced(function* (
    exit: Exit.Exit<ConnectionDriver.EnvironmentConnectionLease, ConnectionAttemptError>,
  ) {
    if (Exit.isSuccess(exit)) {
      const leaseTarget = exit.value.prepared.target;
      const route = (yield* currentRoutes).find(
        (candidate) => connectionRouteId(candidate.target) === connectionRouteId(leaseTarget),
      );
      return yield* Effect.annotateCurrentSpan({
        "connection.outcome": "connected",
        "connection.route": connectionRouteKind(
          route ?? { target: leaseTarget, profile: Option.none() },
        ),
      });
    }
    if (Cause.hasInterruptsOnly(exit.cause)) {
      return yield* Effect.annotateCurrentSpan("connection.outcome", "interrupted");
    }
    const failure = exit.cause.reasons.find(Cause.isFailReason)?.error;
    yield* Effect.annotateCurrentSpan({
      "connection.outcome": "failed",
      "connection.failure.tag": failure?._tag ?? "defect",
      "connection.failure.reason": failure?.reason ?? "defect",
    });
  });

  return {
    ...ctx,
    clearLease,
    setState,
    logManagedRelayAccountChange,
    logUnexpectedFailure,
    establishConnection,
    annotateAttemptOutcome,
  };
}

function createTracedConnection(ctx: ReturnType<typeof createConnectionDriver>) {
  const { target, usesRelay, establishConnection, annotateAttemptOutcome } = ctx;
  const traceRelayEstablishment = (
    effect: Effect.Effect<
      ConnectionDriver.EnvironmentConnectionLease,
      ConnectionAttemptError,
      Scope.Scope
    >,
    attempt: number,
    nextGeneration: number,
    pendingRetry: Option.Option<PendingRetryTrace>,
  ) => {
    // The span must end with the ConnectionAttemptError itself: the exporter
    // can only describe an Error-like failure, and a TracedAttemptFailure
    // wrapper reached it as "[object Object]". The wrapper is added outside.
    let attemptSpan = Option.none<Tracer.Span>();
    const traced = Effect.gen(function* () {
      attemptSpan = Option.some(yield* Effect.currentSpan.pipe(Effect.orDie));
      yield* Effect.annotateCurrentSpan({
        "environment.id": target.environmentId,
        "environment.target.kind": target._tag,
        "connection.attempt": attempt,
        "connection.generation": nextGeneration,
        "connection.retry.failure_count": Option.match(pendingRetry, {
          onNone: () => 0,
          onSome: (retry) => retry.failureCount,
        }),
      });
      return yield* effect.pipe(Effect.onExit(annotateAttemptOutcome));
    }).pipe(Effect.withSpan("relay.connection.attempt", { root: true }));

    return Option.match(pendingRetry, {
      onNone: () => traced,
      onSome: (retry) =>
        traced.pipe(
          Effect.linkSpans(retry.previousAttempt, {
            "connection.retry.delay_ms": retry.delayMs,
            "connection.retry.reason": retry.reason,
          }),
        ),
    }).pipe(
      Effect.map((lease) => ({ attemptSpan, lease })),
      Effect.mapError((error): TracedAttemptFailure => ({ error, attemptSpan })),
      withRelayClientTracing,
    );
  };

  const establishTracedConnection = Effect.fnUntraced(function* (
    attempt: number,
    nextGeneration: number,
    lastFailure: ConnectionAttemptError | null,
    pendingRetry: Option.Option<PendingRetryTrace>,
    synchronizedRoutes: Ref.Ref<number>,
  ) {
    if (usesRelay) {
      return yield* traceRelayEstablishment(
        establishConnection(attempt, nextGeneration, lastFailure, synchronizedRoutes),
        attempt,
        nextGeneration,
        pendingRetry,
      );
    }
    return yield* establishConnection(
      attempt,
      nextGeneration,
      lastFailure,
      synchronizedRoutes,
    ).pipe(
      Effect.map((lease) => ({
        attemptSpan: Option.none<Tracer.Span>(),
        lease,
      })),
      Effect.mapError((error): TracedAttemptFailure => ({
        error,
        attemptSpan: Option.none(),
      })),
    );
  });

  return { ...ctx, establishTracedConnection };
}

export { createTracedConnection, createSupervisorState, createRouteChecks, createConnectionDriver };
