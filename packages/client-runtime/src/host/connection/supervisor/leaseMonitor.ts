import { flow } from "effect/Function";
import { msg } from "gt-i18n";
import { translatableDetail } from "../../diagnostics/translatable.ts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  answersQuickly,
  isForegroundProbe,
  isLongResume,
  probeTimeoutFor,
  QUICK_CONNECTION_PROBE_TIMEOUT,
} from "./connectionProbePolicy.ts";
import * as ConnectionDriver from "./driver.ts";
import { type ConnectionAttemptError, ConnectionTransientError } from "../model/model.ts";
import * as ConnectionWakeups from "./wakeups.ts";
import {
  connectionRouteId,
  connectionRouteKind,
  connectionRoutes,
  type ConnectionRouteKind,
} from "../model/routes.ts";
import {
  type AttemptOutcome,
  BETTER_ROUTE_CHECK_INTERVAL_MS,
  type ConnectedLease,
  type EstablishmentEvent,
  failureFromCause,
  type PendingRetryTrace,
  type SupervisorSignal,
} from "./stateHelpers.ts";
import { createTracedConnection } from "./connectionEstablishment.ts";

// A cold server with a large database can take longer than 15 seconds to
// answer, and that is not a reason to drop a working connection.
const CONNECTION_ESTABLISHMENT_TIMEOUT = "15 seconds";
const establishmentTimeout = Duration.fromInputUnsafe(CONNECTION_ESTABLISHMENT_TIMEOUT);
const synchronizationTimeout = Duration.fromInputUnsafe("75 seconds");
// A probe still unanswered this long checks the host with a fresh request. If
// the host answers while the socket stays silent, the socket is dead.
const SILENT_SOCKET_CHECK_AFTER = "500 millis";
const SILENT_SOCKET_RECHECK_EVERY = "1 second";
const FRAME_CHECK_EVERY = "100 millis";
// Off the LAN one lost packet can stall a live socket for a second, so a remote
// socket must stay silent this long, except after a long resume. It must end
// before QUICK_CONNECTION_PROBE_TIMEOUT so a resume replaces a silent socket
// instead of timing out.
const REMOTE_SILENT_SOCKET_AFTER = "2500 millis";

function raceProbe<A, E>(
  probe: Fiber.Fiber<A, E>,
  takeSignal: Effect.Effect<SupervisorSignal>,
  silentSocket: Fiber.Fiber<"silent" | "alive"> | undefined,
  remaining: bigint,
) {
  return Effect.raceAllFirst([
    Fiber.await(probe).pipe(Effect.map((exit) => ({ _tag: "ProbeCompleted" as const, exit }))),
    takeSignal.pipe(Effect.map((signal) => ({ _tag: "Signal" as const, signal }))),
    Effect.sleep(Duration.nanos(remaining > 0n ? remaining : 0n)).pipe(
      Effect.as({ _tag: "TimedOut" as const }),
    ),
    (silentSocket ? Fiber.join(silentSocket) : Effect.never).pipe(
      Effect.map((check) =>
        check === "silent" ? { _tag: "SocketSilent" as const } : { _tag: "SocketAlive" as const },
      ),
    ),
  ]);
}

function createLeaseSignals(ctx: ReturnType<typeof createTracedConnection>) {
  const {
    target,
    usesRelay,
    connectivity,
    signals,
    resetRetryState,
    currentRoutes,
    preferredRouteId,
    logManagedRelayAccountChange,
  } = ctx;
  // Both signal handlers run on the hot path inside existing connection spans.
  const waitForEstablishmentInterrupt = Effect.fnUntraced(function* (ignoreOffline: boolean) {
    // A primary attempt keeps running through an offline report, so the
    // network returning restarts it in case it stalled meanwhile.
    let deviceOffline = (yield* connectivity.status) === "offline";
    for (;;) {
      const next = yield* Queue.take(signals);
      switch (next._tag) {
        case "DisconnectRequested":
          return false;
        case "RetryRequested":
          // Once the loop has taken this retry's flag, the running attempt is
          // the one the retry asked for.
          if (yield* Ref.get(resetRetryState)) {
            return false;
          }
          break;
        case "NetworkChanged":
          if (target._tag !== "PrimaryConnectionTarget") {
            if (next.network === "offline" && !ignoreOffline) {
              return false;
            }
          } else if (next.network === "offline") {
            deviceOffline = true;
          } else if (deviceOffline) {
            return true;
          }
          break;
        case "ConnectRequested":
        case "BetterRouteAvailable":
          break;
        case "Wakeup":
          // An attempt that ran into a long suspension is likely stuck.
          if (next.reason === "application-active-long") {
            return true;
          }
          if (next.reason === "credentials-changed" && usesRelay) {
            yield* logManagedRelayAccountChange;
            return false;
          }
          break;
      }
    }
  });

  const isRelayLease = (lease: ConnectionDriver.EnvironmentConnectionLease) =>
    lease.prepared.target._tag === "RelayConnectionTarget";

  const connectedLeaseEnd = Effect.fnUntraced(function* (
    next: SupervisorSignal,
    lease: ConnectionDriver.EnvironmentConnectionLease,
  ) {
    if (next._tag === "DisconnectRequested") {
      return "end" as const;
    }
    if (next._tag === "BetterRouteAvailable") {
      yield* Ref.set(preferredRouteId, Option.some(next.routeId));
      return "reset" as const;
    }
    // Only a session over T3 Connect holds the old account's credential.
    if (next._tag === "Wakeup" && next.reason === "credentials-changed" && isRelayLease(lease)) {
      yield* logManagedRelayAccountChange;
      return "end" as const;
    }
    return undefined;
  });

  const leaseRouteKind = (lease: ConnectionDriver.EnvironmentConnectionLease) =>
    currentRoutes.pipe(
      Effect.map((routes) => {
        const route = routes.find(
          (candidate) =>
            connectionRouteId(candidate.target) === connectionRouteId(lease.prepared.target),
        );
        return route === undefined ? undefined : connectionRouteKind(route);
      }),
    );

  return { ...ctx, waitForEstablishmentInterrupt, connectedLeaseEnd, leaseRouteKind };
}

function createSilenceCheck(ctx: ReturnType<typeof createLeaseSignals>) {
  const { driver, prepared, activeSession } = ctx;
  // Ends "silent" when the host answers a fresh request while the socket
  // delivers nothing, as when iOS kills a suspended socket without a close
  // event, and "alive" once the socket delivers a frame. A slow or
  // unreachable host never ends it.
  const awaitSilentSocket = Effect.fn("EnvironmentSupervisor.awaitSilentSocket")(function* (
    lease: ConnectedLease,
    routeKind: ConnectionRouteKind | undefined,
    longResume: boolean,
  ) {
    const startedAt = yield* Clock.monotonicTimeNanos;
    yield* Effect.sleep(SILENT_SOCKET_CHECK_AFTER);
    const configLoaded = yield* lease.session.initialConfig.pipe(
      Effect.as(true),
      Effect.catchCause(() => Effect.succeed(false)),
    );
    if (!configLoaded) return yield* Effect.never;
    // Frames that queued while the app was suspended have drained by now, so
    // a later frame shows the path still works.
    const framesBefore = yield* lease.session.inboundFrames;
    const socketSilent = lease.session.inboundFrames.pipe(
      Effect.map((frames) => frames === framesBefore),
    );
    // The session only counts frames, so a host check slower than the probe
    // deadline would otherwise hide a frame until after the socket is replaced.
    const frameArrives = Effect.sleep(FRAME_CHECK_EVERY).pipe(
      Effect.andThen(socketSilent),
      Effect.repeat({ while: (silent) => silent }),
      Effect.as("alive" as const),
    );
    const hostAnswersWhileSilent = Effect.gen(function* () {
      // A radio still waking up or a stale pooled connection can fail one check.
      while (true) {
        const current = yield* SubscriptionRef.get(prepared);
        if (
          activeSession.generation !== lease.generation ||
          Option.isNone(current) ||
          connectionRouteId(current.value.target) !== connectionRouteId(lease.prepared.target)
        )
          return "alive" as const;
        if ((yield* driver.checkHost(current.value)) === "answered") break;
        yield* Effect.sleep(SILENT_SOCKET_RECHECK_EVERY);
      }
      if (!answersQuickly(routeKind) && !longResume) {
        const silentFor = (yield* Clock.monotonicTimeNanos) - startedAt;
        const remaining = Duration.toNanosUnsafe(REMOTE_SILENT_SOCKET_AFTER) - silentFor;
        if (remaining > 0n) yield* Effect.sleep(Duration.nanos(remaining));
      }
      return (yield* socketSilent) ? ("silent" as const) : ("alive" as const);
    });
    return yield* Effect.race(hostAnswersWhileSilent, frameArrives);
  });

  return { ...ctx, awaitSilentSocket };
}

function createLeaseProbe(ctx: ReturnType<typeof createSilenceCheck>) {
  const { target, probeUnanswered, connectedLeaseEnd, awaitSilentSocket } = ctx;
  // Probe events share the connected lease's lifetime.
  const probeLease = Effect.fnUntraced(function* (
    lease: ConnectedLease,
    routeKind: ConnectionRouteKind | undefined,
    next: SupervisorSignal,
    probeTimeout: Duration.Input,
    takeSignal: Effect.Effect<SupervisorSignal>,
  ) {
    yield* Ref.set(probeUnanswered, true);
    let probe = yield* Effect.forkChild(lease.session.probe);
    // A busy server can miss one foreground probe while the socket is still
    // healthy, so the first miss asks again and only the follow-up's miss
    // replaces the session.
    let toleratesMiss = isForegroundProbe(next);
    let silentSocket: Fiber.Fiber<"silent" | "alive"> | undefined;
    // A signal during a running check, such as a network change that kills
    // the socket, needs a fresh check only if the running one sees a frame.
    let recheck = false;
    let longResume = isLongResume(next);
    const startSilentSocketCheck = Effect.gen(function* () {
      silentSocket = yield* Effect.forkChild(awaitSilentSocket(lease, routeKind, longResume));
      recheck = false;
    });
    // The web and desktop foreground probe allows a busy host 15 seconds,
    // and a busy host can answer a fresh request before a queued probe.
    const armSilentSocketCheck = Effect.fnUntraced(function* (signal: SupervisorSignal) {
      if (isForegroundProbe(signal)) return;
      if (silentSocket !== undefined) {
        recheck = true;
        return;
      }
      yield* startSilentSocketCheck;
    });
    yield* armSilentSocketCheck(next);
    const stopProbe = Effect.suspend(() =>
      Effect.all(
        [Fiber.interrupt(probe), silentSocket ? Fiber.interrupt(silentSocket) : Effect.void],
        { discard: true },
      ),
    );
    let longResumeStartedAt = yield* Clock.monotonicTimeNanos;
    let deadline = longResumeStartedAt + Duration.toNanosUnsafe(probeTimeout);
    for (;;) {
      const remaining = deadline - (yield* Clock.monotonicTimeNanos);
      const probeEvent = yield* raceProbe(probe, takeSignal, silentSocket, remaining);
      if (probeEvent._tag === "SocketAlive") {
        silentSocket = undefined;
        // A frame shows the socket still works, so its probe gets the usual resume time.
        if (longResume) {
          const aliveDeadline =
            longResumeStartedAt + Duration.toNanosUnsafe(QUICK_CONNECTION_PROBE_TIMEOUT);
          if (aliveDeadline > deadline) deadline = aliveDeadline;
        }
        if (recheck) yield* startSilentSocketCheck;
        continue;
      }
      if (probeEvent._tag === "SocketSilent") {
        // The host is reachable, so replace the socket at once, even while
        // the network reports offline.
        yield* stopProbe;
        return true;
      }
      if (probeEvent._tag === "TimedOut") {
        if (toleratesMiss) {
          toleratesMiss = false;
          yield* Fiber.interrupt(probe);
          probe = yield* Effect.forkChild(lease.session.probe);
          deadline = (yield* Clock.monotonicTimeNanos) + Duration.toNanosUnsafe(probeTimeout);
          continue;
        }
        yield* stopProbe;
        // A long suspension leaves the socket suspect even when the network
        // reports offline, so it is replaced like a silent one.
        if (longResume) return true;
        return yield* new ConnectionTransientError({
          reason: "timeout",
          ...translatableDetail(
            msg("{host} did not respond to a connection health check.", {
              host: target.label,
            }),
          ),
        });
      }
      if (probeEvent._tag === "ProbeCompleted") {
        if (silentSocket) yield* Fiber.interrupt(silentSocket);
        if (Exit.isSuccess(probeEvent.exit)) {
          yield* Ref.set(probeUnanswered, false);
        }
        yield* probeEvent.exit;
        return undefined;
      }
      const endDuringProbe = yield* connectedLeaseEnd(probeEvent.signal, lease);
      if (endDuringProbe !== undefined) {
        yield* stopProbe;
        return endDuringProbe === "reset";
      }
      const signalTimeout = probeTimeoutFor(probeEvent.signal, routeKind);
      if (signalTimeout !== undefined) {
        // A retry or network signal wants a definite answer, even when its
        // own deadline lands after the foreground one.
        if (!isForegroundProbe(probeEvent.signal)) toleratesMiss = false;
        if (isLongResume(probeEvent.signal) && !longResume) {
          longResume = true;
          longResumeStartedAt = yield* Clock.monotonicTimeNanos;
        }
        yield* armSilentSocketCheck(probeEvent.signal);
        const signalDeadline =
          (yield* Clock.monotonicTimeNanos) + Duration.toNanosUnsafe(signalTimeout);
        if (signalDeadline < deadline) deadline = signalDeadline;
      }
    }
  });
  return { ...ctx, probeLease };
}

function createLeaseMonitor(ctx: ReturnType<typeof createLeaseProbe>) {
  const {
    signals,
    resetRetryState,
    requestBetterRouteCheck,
    connectedLeaseEnd,
    leaseRouteKind,
    probeLease,
  } = ctx;
  // Returning to the app, an explicit retry, and the network reporting offline
  // all probe the live session instead of replacing it, so a healthy socket is
  // not torn down (the offline report is often wrong, for example for a
  // loopback server).
  const monitorConnectedLease = Effect.fnUntraced(function* (lease: ConnectedLease) {
    // A probe answers an explicit retry here, so the retry must not also reset
    // the backoff of a later, unrelated failure.
    const takeSignal = Queue.take(signals).pipe(
      Effect.tap((next) =>
        next._tag === "RetryRequested" ? Ref.set(resetRetryState, false) : Effect.void,
      ),
    );
    // Ticks always run: the check skips the preferred route itself, and the
    // route list can grow while connected (learned routes).
    yield* Stream.tick(Duration.millis(BETTER_ROUTE_CHECK_INTERVAL_MS)).pipe(
      Stream.drop(1),
      Stream.runForEach(() => requestBetterRouteCheck(lease)),
      Effect.forkScoped,
    );
    const routeKind = yield* leaseRouteKind(lease);
    for (;;) {
      const next = yield* takeSignal;
      const end = yield* connectedLeaseEnd(next, lease);
      if (end !== undefined) {
        return end === "reset";
      }
      if (
        (next._tag === "NetworkChanged" && next.network !== "offline") ||
        (next._tag === "Wakeup" && ConnectionWakeups.resetsRetryBackoff(next.reason))
      ) {
        yield* requestBetterRouteCheck(lease);
      }
      const probeTimeout = probeTimeoutFor(next, routeKind);
      if (probeTimeout === undefined) {
        continue;
      }
      const result = yield* probeLease(lease, routeKind, next, probeTimeout, takeSignal);
      if (result !== undefined) return result;
    }
  });

  return { ...ctx, monitorConnectedLease };
}

function createEstablishmentRace(ctx: ReturnType<typeof createLeaseMonitor>) {
  const {
    target,
    setupTimeoutDetail,
    state,
    prepared,
    currentEntry,
    preferredRouteId,
    logUnexpectedFailure,
    establishTracedConnection,
    waitForEstablishmentInterrupt,
  } = ctx;
  // The connection driver owns the attempt span, including its timeout race.
  const establishAttempt = Effect.fnUntraced(function* (
    attempt: number,
    nextGeneration: number,
    lastFailure: ConnectionAttemptError | null,
    pendingRetry: Option.Option<PendingRetryTrace>,
    ignoreOffline: boolean,
  ) {
    const switchingTo = yield* Ref.get(preferredRouteId);
    yield* SubscriptionRef.set(prepared, Option.none());
    const synchronizedRoutes = yield* Ref.make(0);
    const establishment = yield* Effect.raceAllFirst([
      Effect.exit(
        establishTracedConnection(
          attempt,
          nextGeneration,
          lastFailure,
          pendingRetry,
          synchronizedRoutes,
        ),
      ).pipe(
        Effect.map((exit): EstablishmentEvent => ({
          _tag: "Completed",
          exit,
        })),
      ),
      waitForEstablishmentInterrupt(ignoreOffline).pipe(
        Effect.map((resetRetry): EstablishmentEvent => ({
          _tag: "Interrupted",
          resetRetry,
        })),
      ),
      // Each route may use the full setup time before the next is tried, and
      // each route that reaches synchronizing adds its own snapshot budget, so
      // a route that fails late does not eat the next route's time.
      Effect.gen(function* () {
        const routes = connectionRoutes(yield* Ref.get(currentEntry));
        const setup = Duration.toNanosUnsafe(Duration.times(establishmentTimeout, routes.length));
        // The desktop bounds SSH preparation, which may download a server
        // release, so for SSH-only entries the clock stops while preparing.
        const pausesWhilePreparing = routes.every((route) => connectionRouteKind(route) === "ssh");
        const preparing = (expected: boolean) =>
          SubscriptionRef.changes(state).pipe(
            Stream.filter((current) => (current.stage === "preparing") === expected),
            Stream.runHead,
          );
        let spent = 0n;
        while (true) {
          if (pausesWhilePreparing) yield* preparing(false);
          const synchronized = BigInt(yield* Ref.get(synchronizedRoutes));
          const remaining =
            setup + synchronized * Duration.toNanosUnsafe(synchronizationTimeout) - spent;
          if (remaining <= 0n) {
            return { _tag: "TimedOut" } as const satisfies EstablishmentEvent;
          }
          const resumedAt = yield* Clock.monotonicTimeNanos;
          const sleep = Effect.sleep(Duration.nanos(remaining));
          yield* pausesWhilePreparing ? Effect.raceFirst(sleep, preparing(true)) : sleep;
          spent += (yield* Clock.monotonicTimeNanos) - resumedAt;
        }
      }),
    ]);

    if (establishment._tag === "Interrupted") {
      return {
        _tag: "Interrupted",
        established: false,
        stable: false,
        resetRetry: establishment.resetRetry,
      } satisfies AttemptOutcome;
    }
    if (establishment._tag === "TimedOut") {
      return {
        _tag: "Failure",
        established: false,
        stable: false,
        failure: {
          error: new ConnectionTransientError({
            reason: "timeout",
            ...setupTimeoutDetail,
          }),
          attemptSpan: Option.none(),
        },
      } satisfies AttemptOutcome;
    }
    if (Exit.isFailure(establishment.exit)) {
      yield* logUnexpectedFailure("attempt", establishment.exit.cause);
      return failureFromCause(target, establishment.exit.cause, false, false);
    }

    return { _tag: "Ready" as const, switchingTo, active: establishment.exit.value };
  });
  return { ...ctx, establishAttempt };
}

export const createLeaseLifecycle = flow(
  createLeaseSignals,
  createSilenceCheck,
  createLeaseProbe,
  createLeaseMonitor,
  createEstablishmentRace,
);
