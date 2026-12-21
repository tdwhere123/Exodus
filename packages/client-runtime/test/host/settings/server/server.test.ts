import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import {
  ServerSelfUpdateError,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerLifecycleStreamEvent,
  type ServerSelfUpdateOutcome,
} from "@exodus/contracts/host";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scheduler from "effect/Scheduler";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { RpcClientError } from "effect/rpc";
import * as Socket from "effect/socket/Socket";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../../../../src/host/connection/model/model.ts";
import * as EnvironmentRegistry from "../../../../src/host/connection/supervisor/registry.ts";
import * as EnvironmentSupervisor from "../../../../src/host/connection/supervisor/supervisor.ts";
import { RpcPermissionGuard } from "../../../../src/transport/rpc/client.ts";
import * as Persistence from "../../../../src/host/connection/storage/persistence.ts";
import type { WsRpcProtocolClient } from "../../../../src/transport/rpc/protocol.ts";
import type { RpcSession } from "../../../../src/transport/rpc/session.ts";
import {
  createServerEnvironmentAtoms,
  makeEnvironmentServerConfigState,
  isLegacyUpdateHandoffLoss,
  matchesServerUpdateReadyEvent,
  matchesServerUpdateResumeEvent,
  nudgeReconnectDuringUpdateRestart,
  resolveServerUpdateProgressResult,
  serverUpdateStateForProgressEvent,
  serverUpdateStateAtom,
  serverUpdateFailureText,
  serverUpdateStateForServerVersion,
  validateServerUpdateReadyEvent,
  waitForNextEnvironmentReconnect,
  waitForDesktopUpdateTarget,
  runDesktopCommitWithReconnectObserver,
} from "../../../../src/host/settings/server/server.ts";
import {
  errorDisplayMessage,
  errorI18nMessage,
} from "../../../../src/host/diagnostics/translatable.ts";
import { runAtomCommand } from "../../../../src/transport/rpc/runtime.ts";

const CONFIG = {
  availableEditors: [],
  issues: [],
  keybindings: {},
  keybindingsConfigPath: null,
  observability: null,
  providers: [],
  settings: {},
  environment: { capabilities: { environmentThemes: true } },
} as unknown as ServerConfig;

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

function session(client: WsRpcProtocolClient): RpcSession {
  return {
    client,
    initialConfig: Effect.succeed(CONFIG),
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    closed: Effect.never,
  };
}

describe("update restart reconnect nudges", () => {
  it.effect("retries a desktop commit that was lost before delivery", () =>
    Effect.gen(function* () {
      const readyEvents =
        yield* Queue.unbounded<Parameters<typeof matchesServerUpdateReadyEvent>[1]>();
      const ready = (serverVersion: string) =>
        ({
          version: 1 as const,
          sequence: 1,
          type: "ready" as const,
          payload: {
            at: "2026-09-01T00:00:00.000Z",
            environment: { serverVersion },
          },
        }) as Parameters<typeof matchesServerUpdateReadyEvent>[1];
      yield* Queue.offerAll(readyEvents, [ready("0.0.30"), ready("0.0.31")]);
      const retries = yield* Ref.make(0);
      const disconnect = new RpcClientError.RpcClientError({
        reason: new Socket.SocketCloseError({ code: 1006 }),
      });

      const result = yield* waitForDesktopUpdateTarget(
        "0.0.31",
        Queue.take(readyEvents),
        Ref.update(retries, (count) => count + 1).pipe(Effect.andThen(Effect.fail(disconnect))),
      );

      expect(result.payload.environment.serverVersion).toBe("0.0.31");
      expect(yield* Ref.get(retries)).toBe(1);
    }),
  );
  it.effect("observes a fast reconnect even when the caller awaits it later", () =>
    Effect.gen(function* () {
      const states = yield* Queue.unbounded<{ readonly phase: string }>();
      const reconnected = yield* waitForNextEnvironmentReconnect(Stream.fromQueue(states)).pipe(
        Effect.forkChild,
      );
      yield* Queue.offerAll(states, [
        { phase: "connected" },
        { phase: "backoff" },
        { phase: "connected" },
      ]);

      yield* Fiber.join(reconnected);
    }),
  );
  it.effect("arms the retry observer before a commit can disconnect", () =>
    Effect.gen(function* () {
      const allowSubscription = yield* Deferred.make<void>();
      const subscriptionStarted = yield* Deferred.make<void>();
      const states = yield* Queue.unbounded<{ readonly phase: string }>();
      const commits = yield* Ref.make(0);
      const disconnect = new RpcClientError.RpcClientError({
        reason: new Socket.SocketCloseError({ code: 1006 }),
      });
      const stateChanges = Stream.unwrap(
        Deferred.succeed(subscriptionStarted, undefined).pipe(
          Effect.andThen(Deferred.await(allowSubscription)),
          Effect.as(Stream.fromQueue(states)),
        ),
      );
      const retry = yield* runDesktopCommitWithReconnectObserver(
        stateChanges,
        Ref.update(commits, (count) => count + 1).pipe(
          Effect.andThen(Queue.offerAll(states, [{ phase: "backoff" }, { phase: "connected" }])),
          Effect.andThen(Effect.fail(disconnect)),
        ),
      ).pipe(Effect.flip, Effect.forkChild);

      yield* Deferred.await(subscriptionStarted);
      expect(yield* Ref.get(commits)).toBe(0);
      yield* Deferred.succeed(allowSubscription, undefined);
      yield* Queue.offer(states, { phase: "connected" });

      expect(yield* Fiber.join(retry)).toBe(disconnect);
      expect(yield* Ref.get(commits)).toBe(1);
    }),
  );
  it.effect("retries once per backoff entry instead of only the first", () =>
    Effect.gen(function* () {
      const retries = yield* Ref.make(0);
      const states = [
        { phase: "backoff" },
        { phase: "connecting" },
        { phase: "backoff" },
        { phase: "backoff" },
      ];

      yield* nudgeReconnectDuringUpdateRestart({
        stateChanges: Stream.fromIterable(states),
        retryNow: Ref.update(retries, (count) => count + 1),
        interval: Duration.zero,
      });

      expect(yield* Ref.get(retries)).toBe(3);
    }),
  );

  it.effect("retries rejected credentials only while the update restart is in progress", () =>
    Effect.gen(function* () {
      const retries = yield* Ref.make(0);

      yield* nudgeReconnectDuringUpdateRestart({
        stateChanges: Stream.fromIterable([
          { phase: "blocked", lastFailure: { reason: "permission" } },
          {
            phase: "blocked",
            lastFailure: {
              reason: "authentication",
              detail: "The environment credential is invalid.",
            },
          },
          { phase: "blocked", lastFailure: { reason: "configuration" } },
        ]),
        retryNow: Ref.update(retries, (count) => count + 1),
        interval: Duration.zero,
      });

      expect(yield* Ref.get(retries)).toBe(1);
    }),
  );
});

describe("accepted server update recovery", () => {
  it.effect.each([
    { loss: "interrupt", resumes: true },
    { loss: "socket", resumes: true },
    { loss: "server_error", resumes: false },
    { loss: "track_mismatch", method: "desktop-managed", resumes: false },
    { loss: "track_mismatch", method: "desktop-managed", unary: true, resumes: false },
    { loss: "no_progress", resumes: false },
    { loss: "cancel", resumes: false },
    { loss: "socket", method: "respawn", resumes: true },
    { loss: "socket", method: "desktop-managed", resumes: false },
  ] as const)("handles $loss with $method, unary=$unary and recovery=$resumes", (scenario) =>
    Effect.gen(function* () {
      const { loss, resumes } = scenario;
      const method = "method" in scenario ? scenario.method : "boot-service";
      const trackMismatch = new ServerSelfUpdateError({
        reason:
          "This build can't update from its saved update track on its own. Switch the update track back to Stable, or retry the update.",
        trackMismatch: { buildChannel: "latest", savedChannel: "latest" },
      });
      const observing = yield* Deferred.make<void>();
      const cancelFiber = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
      const oldReadyObserved = yield* Deferred.make<void>();
      const readyEvents =
        yield* Queue.unbounded<Parameters<typeof matchesServerUpdateReadyEvent>[1]>();
      const config = {
        ...CONFIG,
        environment: {
          ...CONFIG.environment,
          serverVersion: "0.0.30",
          capabilities: {
            serverSelfUpdate: method,
            serverSelfUpdateProgress: !("unary" in scenario),
          },
        },
      } as ServerConfig;
      const ready = (serverVersion: string) =>
        ({
          version: 1,
          sequence: 1,
          type: "ready",
          payload: { at: "2026-09-01T00:00:00.000Z", environment: { serverVersion } },
        }) as Parameters<typeof matchesServerUpdateReadyEvent>[1];
      let requested = false;
      const client = {
        [WS_METHODS.subscribeServerConfig]: () => Stream.never,
        // Before the request, a boot-service update reads the accepting server's ready.
        [WS_METHODS.subscribeServerLifecycle]: () =>
          requested
            ? Stream.fromEffect(Deferred.succeed(observing, undefined)).pipe(
                Stream.drain,
                Stream.concat(Stream.fromQueue(readyEvents)),
                Stream.tap((event) =>
                  event.payload.environment.serverVersion === "0.0.30"
                    ? Deferred.succeed(oldReadyObserved, undefined)
                    : Effect.void,
                ),
              )
            : Stream.make(ready("0.0.30")).pipe(Stream.concat(Stream.never)),
        [WS_METHODS.serverUpdateServer]: () => Effect.fail(trackMismatch),
        [WS_METHODS.serverUpdateServerWithProgress]: () =>
          Stream.unwrap(
            Effect.sync(() => {
              requested = true;
              return loss === "no_progress"
                ? Stream.empty
                : Stream.make({ type: "progress" as const, stage: "downloading" as const });
            }),
          ).pipe(
            Stream.concat(
              Stream.fromEffect(
                loss === "cancel"
                  ? Effect.fiber.pipe(
                      Effect.flatMap((fiber) => Deferred.succeed(cancelFiber, fiber)),
                      Effect.andThen(Effect.never),
                    )
                  : loss === "interrupt"
                    ? Effect.interrupt
                    : Effect.fail(
                        loss === "server_error"
                          ? new ServerSelfUpdateError({
                              reason: "Archive verification failed.",
                            })
                          : loss === "track_mismatch"
                            ? trackMismatch
                            : new RpcClientError.RpcClientError({
                                reason: new Socket.SocketCloseError({ code: 1006 }),
                              }),
                      ),
              ),
            ),
          ),
      } as unknown as WsRpcProtocolClient;
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(Option.some(session(client))),
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      });
      const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const runStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["runStream"] = (
        _id,
        stream,
      ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
        run,
        runStream,
        followStream: runStream,
        stateChanges: () => Stream.never,
        retryNow: () => Effect.void,
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      const runtime = Atom.runtime(
        Layer.mergeAll(
          Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
          Layer.succeed(RpcPermissionGuard, { authorize: () => Effect.void }),
          Layer.succeed(Persistence.EnvironmentCacheStore, {
            loadServerConfig: () => Effect.succeedNone,
          } as unknown as Persistence.EnvironmentCacheStore["Service"]),
        ),
      );
      const atoms = createServerEnvironmentAtoms(runtime, {
        initialConfigValueAtom: () => Atom.make(config),
      });
      const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
        Effect.sync(() => value.dispose()),
      );
      // The registry drops an unmounted atom's value while the update is still running.
      yield* AtomRegistry.mount(registry, serverUpdateStateAtom(TARGET.environmentId));
      const pending = runAtomCommand(
        registry,
        atoms.updateServer,
        { environmentId: TARGET.environmentId, input: { targetVersion: "0.0.31" } },
        { reportFailure: false, reportDefect: false },
      );
      if (loss === "cancel") {
        yield* Fiber.interrupt(yield* Deferred.await(cancelFiber));
        const cancelled = yield* Effect.promise(() => pending);
        expect(cancelled._tag).toBe("Failure");
        if (cancelled._tag === "Failure")
          expect(Cause.hasInterruptsOnly(cancelled.cause)).toBe(true);
        expect(registry.get(serverUpdateStateAtom(TARGET.environmentId))).toEqual({
          status: "idle",
        });
        expect(yield* Deferred.isDone(observing)).toBe(false);
        return;
      }
      const first = yield* Effect.raceFirst(
        Effect.promise(() => pending).pipe(Effect.as("settled")),
        Deferred.await(observing).pipe(Effect.as("observing")),
      );
      if (!resumes) {
        expect(first).toBe("settled");
        const failure = yield* Effect.promise(() => pending);
        expect(AsyncResult.isFailure(failure)).toBe(true);
        const failed = registry.get(serverUpdateStateAtom(TARGET.environmentId));
        expect(failed).toMatchObject({ status: "failed" });
        if (
          loss === "track_mismatch" &&
          AsyncResult.isFailure(failure) &&
          failed.status === "failed"
        ) {
          const cause = Cause.squash(failure.cause);
          const marked = errorI18nMessage(cause);
          expect(marked).toHaveLength(2);
          expect(failed.i18nMessage).toEqual(marked);
          expect(errorDisplayMessage(cause)).toBe(trackMismatch.message);
          expect(serverUpdateFailureText(failed)).toBe(trackMismatch.message);
        }
        return;
      }
      expect(first).toBe("observing");
      expect(registry.get(serverUpdateStateAtom(TARGET.environmentId))).toMatchObject({
        status: "running",
        stage: "resuming",
      });
      yield* Queue.offer(readyEvents, ready("0.0.30"));
      yield* Deferred.await(oldReadyObserved);
      expect(registry.get(serverUpdateStateAtom(TARGET.environmentId))).toMatchObject({
        status: "running",
      });
      yield* Queue.offer(readyEvents, ready("0.0.31"));
      expect(AsyncResult.isSuccess(yield* Effect.promise(() => pending))).toBe(true);
      expect(registry.get(serverUpdateStateAtom(TARGET.environmentId))).toEqual({
        status: "idle",
      });
    }),
  );
});

describe("server state projection", () => {
  it("only treats a legacy transport interruption as an unacknowledged handoff", () => {
    expect(isLegacyUpdateHandoffLoss(Cause.interrupt(1))).toBe(true);
    expect(
      isLegacyUpdateHandoffLoss(
        Cause.fail(
          new RpcClientError.RpcClientError({
            reason: new Socket.SocketCloseError({ code: 1006 }),
          }),
        ),
      ),
    ).toBe(true);
    expect(
      isLegacyUpdateHandoffLoss(
        Cause.fail(
          new RpcClientError.RpcClientError({
            reason: new Socket.SocketOpenError({
              kind: "Unknown",
              cause: new Error("connection refused"),
            }),
          }),
        ),
      ),
    ).toBe(false);
    expect(
      isLegacyUpdateHandoffLoss(
        Cause.fail(
          new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({
              message: "incompatible protocol",
              cause: new Error("invalid response"),
            }),
          }),
        ),
      ),
    ).toBe(false);
    expect(isLegacyUpdateHandoffLoss(Cause.fail(new Error("Install failed.")))).toBe(false);
  });

  it.effect("resumes after the progress stream disconnects following completion", () => {
    const result = {
      targetVersion: "0.0.31",
      method: "respawn" as const,
    };
    const disconnect = new RpcClientError.RpcClientError({
      reason: new Socket.SocketCloseError({ code: 1006 }),
    });

    return Effect.gen(function* () {
      const resumed = yield* resolveServerUpdateProgressResult(
        result.targetVersion,
        Option.some(result),
        Exit.fail(disconnect),
      );
      expect(resumed).toEqual(result);
    });
  });

  it("projects streamed update milestones into the shared operation state", () => {
    expect(
      serverUpdateStateForProgressEvent("0.0.30", "0.0.31", {
        type: "progress",
        stage: "installing",
      }),
    ).toEqual({
      status: "running",
      stage: "installing",
      fromVersion: "0.0.30",
      targetVersion: "0.0.31",
    });
    expect(
      serverUpdateStateForProgressEvent("0.0.30", "0.0.31", {
        type: "complete",
        result: { targetVersion: "0.0.31", method: "respawn" },
      }),
    ).toEqual({
      status: "running",
      stage: "resuming",
      fromVersion: "0.0.30",
      targetVersion: "0.0.31",
    });
    expect(
      serverUpdateStateForProgressEvent("0.0.30", "0.0.31", {
        type: "complete",
        result: { targetVersion: "0.0.31", method: "desktop-app", desktopUpdateToken: "token" },
      }).stage,
    ).toBe("installing");
  });

  it("keeps active update state and hides stale failures after a version change", () => {
    const running = {
      status: "running" as const,
      stage: "resuming" as const,
      fromVersion: "0.0.30",
      targetVersion: "0.0.31",
    };
    const failed = {
      status: "failed" as const,
      stage: "installing" as const,
      fromVersion: "0.0.30",
      targetVersion: "0.0.31",
      message: "Install failed.",
    };

    expect(serverUpdateStateForServerVersion(running, "0.0.31")).toBe(running);
    expect(serverUpdateStateForServerVersion(failed, "0.0.30")).toBe(failed);
    expect(serverUpdateStateForServerVersion(failed, null)).toBe(failed);
    expect(serverUpdateStateForServerVersion(failed, "0.0.31")).toEqual({ status: "idle" });
  });

  it.effect("correlates launcher outcomes and fails immediately after rollback", () =>
    Effect.gen(function* () {
      const result = {
        targetVersion: "0.0.31",
        method: "boot-service" as const,
        updateId: "update-1",
      };
      const ready = (status: "committed" | "rolled-back") =>
        ({
          version: 1 as const,
          sequence: 1,
          type: "ready" as const,
          payload: {
            at: "2026-08-01T00:00:00.000Z",
            environment: { serverVersion: status === "committed" ? "0.0.31" : "0.0.30" },
            updateOutcome: {
              id: "update-1",
              fromVersion: "0.0.30",
              targetVersion: "0.0.31",
              status,
              ...(status === "rolled-back" ? { reason: "prepared-timeout" } : {}),
            },
          },
        }) as Parameters<typeof matchesServerUpdateReadyEvent>[1];

      expect(matchesServerUpdateReadyEvent(result, ready("committed"))).toBe(true);
      yield* validateServerUpdateReadyEvent(result, ready("committed"));
      const rollback = yield* Effect.flip(
        validateServerUpdateReadyEvent(result, ready("rolled-back")),
      );
      expect(rollback.message).toBe("prepared-timeout");
      const foreign = ready("rolled-back");
      const foreignRollback = yield* Effect.flip(
        validateServerUpdateReadyEvent(result, {
          ...foreign,
          payload: {
            ...foreign.payload,
            updateOutcome: { ...foreign.payload.updateOutcome!, id: "manual-1" },
          },
        }),
      );
      expect(foreignRollback).toMatchObject({
        status: "failed",
        reason: "The service launcher resumed without committing the requested server version.",
      });
    }),
  );

  it("requires tokenless desktop updates to reach the target version", () => {
    const ready = (serverVersion: string) =>
      ({
        version: 1 as const,
        sequence: 1,
        type: "ready" as const,
        payload: {
          at: "2026-09-01T00:00:00.000Z",
          environment: { serverVersion },
        },
      }) as Parameters<typeof matchesServerUpdateResumeEvent>[1];

    expect(
      matchesServerUpdateResumeEvent(
        { targetVersion: "0.0.31", method: "desktop-app" },
        ready("0.0.30"),
      ),
    ).toBe(false);
    expect(
      matchesServerUpdateResumeEvent(
        {
          targetVersion: "0.0.31",
          method: "desktop-app",
          desktopUpdateToken: "update-1",
        },
        ready("0.0.30"),
      ),
    ).toBe(true);
  });

  it.effect("shows a reported stall but never caches it", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<ServerConfigStreamEvent>();
      const client = {
        [WS_METHODS.subscribeServerConfig]: () => Stream.fromQueue(events),
      } as unknown as WsRpcProtocolClient;
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(Option.some(session(client))),
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const savedConfigs = yield* Queue.unbounded<ServerConfig>();
      const cache = Persistence.EnvironmentCacheStore.of({
        loadShell: () => Effect.succeedNone,
        saveShell: () => Effect.void,
        loadThread: () => Effect.succeedNone,
        saveThread: () => Effect.void,
        removeThread: () => Effect.void,
        loadServerConfig: () => Effect.succeedSome(CONFIG),
        saveServerConfig: (_environmentId, config) => Queue.offer(savedConfigs, config),
        loadVcsRefs: () => Effect.succeedNone,
        saveVcsRefs: () => Effect.void,
        removeVcsRefs: () => Effect.void,
        clearVcsRefs: () => Effect.void,
        clear: () => Effect.void,
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const state = yield* makeEnvironmentServerConfigState({}).pipe(
            Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
            Effect.provideService(Persistence.EnvironmentCacheStore, cache),
          );
          expect(Option.getOrThrow(yield* SubscriptionRef.get(state)).config).toBe(CONFIG);

          const lastEventLoopStall = {
            detectedAt: "2026-10-20T07:50:37.633Z",
            durationMs: 12_422,
            loadAverage: 219.4,
            cpuCount: 18,
          };
          yield* Queue.offer(events, {
            version: 1,
            type: "snapshot",
            config: { ...CONFIG, lastEventLoopStall },
          });
          const projected = yield* SubscriptionRef.changes(state).pipe(
            Stream.filter((value) =>
              Option.match(value, {
                onNone: () => false,
                onSome: (projection) => projection.source === "live",
              }),
            ),
            Stream.runHead,
          );
          expect(Option.getOrThrow(Option.getOrThrow(projected)).config.lastEventLoopStall).toEqual(
            lastEventLoopStall,
          );
        }),
      );

      // Cached, it would read as a fresh freeze on the next launch.
      expect(yield* Queue.take(savedConfigs)).not.toHaveProperty("lastEventLoopStall");
    }),
  );
});

describe("launcher update resume", () => {
  const UPDATE_CONFIG = {
    ...CONFIG,
    environment: {
      serverVersion: "0.0.30",
      capabilities: { serverSelfUpdate: "boot-service", serverSelfUpdateProgress: true },
    },
  } as unknown as ServerConfig;

  const ready = (at: string, serverVersion: string, updateOutcome?: ServerSelfUpdateOutcome) =>
    ({
      version: 1,
      sequence: 1,
      type: "ready",
      payload: { at, environment: { serverVersion }, ...(updateOutcome ? { updateOutcome } : {}) },
    }) as ServerLifecycleStreamEvent;
  const after = (delay: Duration.Input, event: ServerLifecycleStreamEvent) =>
    Stream.fromEffect(Effect.as(Effect.sleep(delay), event));
  const committed = (id: string, fromVersion: string, targetVersion: string) => ({
    id,
    fromVersion,
    targetVersion,
    status: "committed" as const,
  });
  const ACCEPTING = ready("2026-08-01T00:00:00.000Z", "0.0.30");
  const REPLACEMENT = ready("2026-08-01T00:05:00.000Z", "0.0.31");

  // Lifecycle subscriptions opened before the update is acknowledged reach the accepting
  // process; later ones reach whatever the host has become.
  const launchUpdate = Effect.fn("ServerUpdateTest.launchUpdate")(function* (host: {
    readonly accepting: Stream.Stream<ServerLifecycleStreamEvent>;
    readonly resumed: Stream.Stream<ServerLifecycleStreamEvent>;
    readonly reconnectAfterBaseline?: boolean;
  }) {
    const started = yield* Deferred.make<void>();
    const resumeSubscribed = yield* Deferred.make<void>();
    let acknowledged = false;
    const client = {
      [WS_METHODS.subscribeServerConfig]: () => Stream.never,
      [WS_METHODS.serverUpdateServerWithProgress]: () =>
        Stream.fromEffect(
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(
              Effect.sync(() => {
                acknowledged = true;
                return {
                  type: "complete" as const,
                  result: {
                    targetVersion: "0.0.31",
                    method: "boot-service" as const,
                    updateId: "update-1",
                  },
                };
              }),
            ),
          ),
        ),
      [WS_METHODS.subscribeServerLifecycle]: () => {
        const events = acknowledged
          ? Deferred.succeed(resumeSubscribed, undefined).pipe(Effect.as(host.resumed))
          : Effect.succeed(host.accepting);
        const reconnect =
          !acknowledged && host.reconnectAfterBaseline === true
            ? SubscriptionRef.set(supervisor.session, Option.some(updateSession()))
            : Effect.void;
        return Stream.unwrap(
          Deferred.succeed(started, undefined).pipe(Effect.andThen(events)),
        ).pipe(Stream.concat(Stream.never), Stream.ensuring(reconnect));
      },
    } as unknown as WsRpcProtocolClient;
    const updateSession = (): RpcSession => ({
      ...session(client),
      initialConfig: Effect.succeed(UPDATE_CONFIG),
    });
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: TARGET,
      state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
      session: yield* SubscriptionRef.make(Option.some(updateSession())),
      prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
    type Environments = EnvironmentRegistry.EnvironmentRegistry["Service"];
    const run: Environments["run"] = (_environmentId, effect) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
    const runStream: Environments["runStream"] = (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
    const environments = EnvironmentRegistry.EnvironmentRegistry.of({
      run,
      runStream,
      followStream: runStream,
      stateChanges: () => Stream.never,
      retryNow: () => Effect.void,
    } as unknown as Environments);
    const cache = Persistence.EnvironmentCacheStore.of({
      loadShell: () => Effect.succeedNone,
      saveShell: () => Effect.void,
      loadThread: () => Effect.succeedNone,
      saveThread: () => Effect.void,
      removeThread: () => Effect.void,
      loadServerConfig: () => Effect.succeedNone,
      saveServerConfig: () => Effect.void,
      loadVcsRefs: () => Effect.succeedNone,
      saveVcsRefs: () => Effect.void,
      removeVcsRefs: () => Effect.void,
      clearVcsRefs: () => Effect.void,
      clear: () => Effect.void,
    });
    // Share the test clock so the command's timers and the host's restart run on TestClock.
    const runtime = Atom.runtime(
      Layer.mergeAll(
        Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
        Layer.succeed(Persistence.EnvironmentCacheStore, cache),
        Layer.succeed(Clock.Clock, yield* Clock.Clock),
        Layer.succeed(Scheduler.Scheduler, yield* Scheduler.Scheduler),
      ),
    );
    const initialConfigValueAtom = Atom.make(UPDATE_CONFIG);
    const atoms = createServerEnvironmentAtoms(runtime, {
      initialConfigValueAtom: () => initialConfigValueAtom,
    });
    const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
      Effect.sync(() => registry.dispose()),
    );
    const updateStateAtom = serverUpdateStateAtom(TARGET.environmentId);
    yield* AtomRegistry.mount(registry, updateStateAtom);

    yield* Effect.promise((signal) =>
      runAtomCommand(
        registry,
        atoms.updateServer,
        { environmentId: TARGET.environmentId, input: { targetVersion: "0.0.31" } },
        { reportFailure: false, reportDefect: false, signal },
      ),
    ).pipe(Effect.forkScoped);
    return {
      // The host saw its first call: the update request or a lifecycle subscription.
      started: Deferred.await(started),
      resumeSubscribed: Deferred.await(resumeSubscribed),
      state: () => registry.get(updateStateAtom),
    };
  });

  const UNCOMMITTED_RESUME = {
    status: "failed",
    stage: "resuming",
    fromVersion: "0.0.30",
    targetVersion: "0.0.31",
    message: "The service launcher resumed without committing the requested server version.",
  };

  it.effect("fails promptly when a server the launcher did not start comes back", () =>
    Effect.gen(function* () {
      const update = yield* launchUpdate({
        accepting: Stream.make(ACCEPTING),
        resumed: after("1 second", ACCEPTING).pipe(Stream.concat(after("1 minute", REPLACEMENT))),
      });
      yield* update.resumeSubscribed;

      yield* TestClock.adjust("1 second");
      expect(update.state()).toMatchObject({ status: "running", stage: "resuming" });
      yield* TestClock.adjust("1 minute");
      expect(update.state()).toEqual(UNCOMMITTED_RESUME);
    }),
  );

  it.effect(
    "fails promptly when the accepting server's replay arrives after a quick acknowledgement",
    () =>
      Effect.gen(function* () {
        const update = yield* launchUpdate({
          accepting: after("3 seconds", ACCEPTING),
          resumed: after("1 second", REPLACEMENT),
        });
        yield* update.started;
        yield* TestClock.adjust("3 seconds");
        yield* update.resumeSubscribed;

        yield* TestClock.adjust("1 minute");
        expect(update.state()).toEqual(UNCOMMITTED_RESUME);
      }),
  );

  it.effect(
    "waits for this update's outcome when a reconnect lands between the baseline and the request",
    () =>
      Effect.gen(function* () {
        const update = yield* launchUpdate({
          reconnectAfterBaseline: true,
          accepting: Stream.make(ACCEPTING),
          // The process that accepted the update over the new session replays its own ready first.
          resumed: after("1 second", ready("2026-08-01T00:01:00.000Z", "0.0.30")).pipe(
            Stream.concat(
              after(
                "1 minute",
                ready(
                  "2026-08-01T00:05:00.000Z",
                  "0.0.31",
                  committed("update-1", "0.0.30", "0.0.31"),
                ),
              ),
            ),
          ),
        });
        yield* update.resumeSubscribed;

        yield* TestClock.adjust("1 second");
        expect(update.state()).toMatchObject({ status: "running", stage: "resuming" });
        yield* TestClock.adjust("1 minute");
        expect(update.state()).toMatchObject({ status: "idle" });
      }),
  );

  it.effect(
    "sends the update without a baseline when the accepting server never replays ready",
    () =>
      Effect.gen(function* () {
        const update = yield* launchUpdate({
          accepting: Stream.never,
          resumed: after(
            "1 second",
            ready("2026-08-01T00:05:00.000Z", "0.0.31", committed("update-1", "0.0.30", "0.0.31")),
          ),
        });
        yield* update.started;

        yield* TestClock.adjust("5 seconds");
        yield* TestClock.adjust("1 second");
        expect(update.state()).toMatchObject({ status: "idle" });
      }),
  );
});

describe("provider setup commands", () => {
  it.effect("toggles a provider while another provider's update is still running", () =>
    Effect.gen(function* () {
      const updateStarted = yield* Deferred.make<void>();
      const settingsSaved = yield* Deferred.make<void>();
      const client = {
        [WS_METHODS.serverUpdateProvider]: () =>
          Deferred.succeed(updateStarted, undefined).pipe(Effect.andThen(Effect.never)),
        [WS_METHODS.serverUpdateSettings]: () =>
          Deferred.succeed(settingsSaved, undefined).pipe(Effect.as(CONFIG.settings)),
      } as unknown as WsRpcProtocolClient;
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(Option.some(session(client))),
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const runtime = Atom.runtime(
        Layer.merge(
          Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
            run: (_environmentId, effect) =>
              Effect.provideService(
                effect,
                EnvironmentSupervisor.EnvironmentSupervisor,
                supervisor,
              ),
          } as EnvironmentRegistry.EnvironmentRegistry["Service"]),
          Layer.succeed(
            Persistence.EnvironmentCacheStore,
            {} as Persistence.EnvironmentCacheStore["Service"],
          ),
        ),
      );
      const atoms = createServerEnvironmentAtoms(runtime, {
        initialConfigValueAtom: () => Atom.make(CONFIG),
      });
      const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
        Effect.sync(() => registry.dispose()),
      );

      yield* Effect.forkChild(
        atoms.updateProvider.run(registry, {
          environmentId: TARGET.environmentId,
          input: { provider: ProviderDriverKind.make("opencode") },
        }),
        { startImmediately: true },
      );
      yield* Deferred.await(updateStarted);
      yield* Effect.forkChild(
        atoms.mutateProviderInstance.run(registry, {
          environmentId: TARGET.environmentId,
          input: {
            patch: {},
            providerInstanceMutation: {
              operation: "upsert",
              instanceId: ProviderInstanceId.make("codex"),
              instance: { driver: ProviderDriverKind.make("codex"), enabled: false },
            },
          },
        }),
        { startImmediately: true },
      );

      const saved = yield* Deferred.await(settingsSaved).pipe(
        Effect.as(true),
        Effect.timeoutOrElse({
          duration: Duration.seconds(1),
          orElse: () => Effect.succeed(false),
        }),
        Effect.forkChild,
      );
      yield* TestClock.adjust(Duration.seconds(1));
      expect(yield* Fiber.join(saved)).toBe(true);
    }),
  );
});

describe("resource telemetry history", () => {
  it.effect.each([
    ["resourceTelemetryHistory", WS_METHODS.serverGetResourceTelemetryHistory],
    ["processResourceHistory", WS_METHODS.serverGetProcessResourceHistory],
  ] as const)("%s reads on open and explicit refresh, never by elapsed time", ([atomKey, method]) =>
    Effect.gen(function* () {
      vi.useFakeTimers();
      try {
        yield* Effect.scoped(
          Effect.gen(function* () {
            let reads = 0;
            const client = {
              [method]: () =>
                Effect.sync(() => ({
                  retainedSampleCount: reads++,
                })),
            } as unknown as WsRpcProtocolClient;
            const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
              target: TARGET,
              state: yield* SubscriptionRef.make<SupervisorConnectionState>({
                ...AVAILABLE_CONNECTION_STATE,
                phase: "connected",
              }),
              session: yield* SubscriptionRef.make(Option.some(session(client))),
              prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
              connect: Effect.void,
              disconnect: Effect.void,
              retryNow: Effect.void,
            });
            const environments = EnvironmentRegistry.EnvironmentRegistry.of({
              run: (_id, effect) =>
                Effect.provideService(
                  effect,
                  EnvironmentSupervisor.EnvironmentSupervisor,
                  supervisor,
                ),
              followStream: (_id, stream) =>
                Stream.provideService(
                  stream,
                  EnvironmentSupervisor.EnvironmentSupervisor,
                  supervisor,
                ),
            } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
            const runtime = Atom.runtime(
              Layer.merge(
                Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
                Layer.succeed(Persistence.EnvironmentCacheStore, {
                  loadServerConfig: () => Effect.succeedNone,
                } as unknown as Persistence.EnvironmentCacheStore["Service"]),
              ),
            );
            const atoms = createServerEnvironmentAtoms(runtime, {
              initialConfigValueAtom: () => Atom.make(CONFIG),
            });
            const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
              Effect.sync(() => value.dispose()),
            );
            const history: Atom.Atom<
              AsyncResult.AsyncResult<{ readonly retainedSampleCount: number }, Error>
            > = atoms[atomKey]({
              environmentId: TARGET.environmentId,
              input: { windowMs: 900_000, bucketMs: 30_000 },
            });
            const unmount = registry.mount(history);
            const initial = yield* AtomRegistry.getResult(registry, history, {
              suspendOnWaiting: true,
            });
            expect(initial.retainedSampleCount).toBe(0);
            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(25_000));
            expect(reads).toBe(1);
            registry.refresh(history);
            const updated = yield* AtomRegistry.getResult(registry, history, {
              suspendOnWaiting: true,
            });
            expect(updated.retainedSampleCount).toBe(1);
            expect(reads).toBe(2);
            unmount();
            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(10_000));
            expect(reads).toBe(2);
          }),
        );
      } finally {
        vi.useRealTimers();
      }
    }),
  );
});

vi.mock("../../../../src/access/session/session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({
    sessionStateAtom: grantedSessions,
    verifiedSessionAtom: verifiedSessions,
  }),
}));
const verifiedSessions = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => {
    const result = get(grantedSessions(id));
    return result._tag === "Success" && !result.waiting ? result.value : null;
  }),
);
const grantedSessions = Atom.family((_id: EnvironmentId) =>
  Atom.make(
    AsyncResult.success({
      authenticated: true,
      localSubjectId: "server-owner",
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "exodus_session",
      },
      role: "owner",
      scopes: [
        "orchestration:read",
        "orchestration:operate",
        "settings:read",
        "settings:write",
        "workspace:read",
        "workspace:write",
      ],
    }),
  ),
);
