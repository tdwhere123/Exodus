import {
  EnvironmentId,
} from "@exodus/contracts/protocol/identity";
import {
  type ServerConfig,
  type ServerLifecycleWelcomePayload,
} from "@exodus/contracts/host";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "../../../../src/host/connection/model/model.ts";
import * as EnvironmentSupervisor from "../../../../src/host/connection/supervisor/supervisor.ts";
import type { WsRpcProtocolClient } from "../../../../src/transport/rpc/protocol.ts";
import type { RpcSession } from "../../../../src/transport/rpc/session.ts";
import {
  applyServerWelcomeEvent,
  makeEnvironmentServerWelcomeState,
  resolveServerWelcomeState,
} from "../../../../src/host/settings/server/welcomeSync.ts";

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

it("keeps a current welcome on ready and rejects a buffered welcome from the old session", () => {
  const firstSession = session({} as WsRpcProtocolClient);
  const secondSession = session({} as WsRpcProtocolClient);
  const welcome = {
    environment: {} as ServerLifecycleWelcomePayload["environment"],
    cwd: "/repo",
    projectName: "repo",
  } as ServerLifecycleWelcomePayload;
  const initial = {
    currentSession: firstSession,
    welcomeSession: firstSession,
    welcome: null,
  };
  const afterWelcome = applyServerWelcomeEvent(initial, firstSession, {
    type: "welcome",
    payload: welcome,
  });
  const afterReady = applyServerWelcomeEvent(afterWelcome, firstSession, {
    type: "ready",
    payload: {},
  });
  const afterSwitch = { ...afterReady, currentSession: secondSession };
  const afterBufferedOldWelcome = applyServerWelcomeEvent(afterSwitch, firstSession, {
    type: "welcome",
    payload: { ...welcome, cwd: "/stale" },
  });

  expect(afterReady).toBe(afterWelcome);
  expect(resolveServerWelcomeState(afterReady)).toBe(welcome);
  expect(afterBufferedOldWelcome).toBe(afterSwitch);
  expect(resolveServerWelcomeState(afterBufferedOldWelcome)).toBeNull();
});

it.effect("checks the authoritative session before accepting a buffered welcome", () =>
  Effect.gen(function* () {
    const firstEvents = yield* Queue.unbounded<{
      readonly type: "welcome" | "ready";
      readonly payload: unknown;
    }>();
    const firstSubscribed = yield* Deferred.make<void>();
    const firstClient = {
      [WS_METHODS.subscribeServerLifecycle]: () =>
        Stream.fromEffect(Deferred.succeed(firstSubscribed, undefined)).pipe(
          Stream.drain,
          Stream.concat(Stream.fromQueue(firstEvents)),
        ),
    } as unknown as WsRpcProtocolClient;
    const firstSession = session(firstClient);
    const secondSession = session({} as WsRpcProtocolClient);
    const supervisorSession = yield* SubscriptionRef.make(Option.some(firstSession));
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: TARGET,
      state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
      session: supervisorSession,
      prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
    const staleWelcome = {
      environment: {} as ServerLifecycleWelcomePayload["environment"],
      cwd: "/stale",
      projectName: "stale",
    } as ServerLifecycleWelcomePayload;

    yield* Effect.scoped(
      Effect.gen(function* () {
        const state = yield* makeEnvironmentServerWelcomeState().pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );
        yield* Deferred.await(firstSubscribed);

        supervisorSession.value = Option.some(secondSession);
        const handled = yield* SubscriptionRef.changes(state).pipe(
          Stream.filter(
            (value) => value.currentSession === secondSession || value.welcome === staleWelcome,
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.forkChild,
        );
        yield* Queue.offer(firstEvents, { type: "welcome", payload: staleWelcome });

        const next = yield* Fiber.join(handled);
        expect(next.currentSession).toBe(secondSession);
        expect(resolveServerWelcomeState(next)).toBeNull();
      }),
    );
  }),
);

it.effect("reads the authoritative session after waiting for the welcome state lock", () =>
  Effect.gen(function* () {
    const firstSubscribed = yield* Deferred.make<void>();
    const firstClient = {
      [WS_METHODS.subscribeServerLifecycle]: () =>
        Stream.fromEffect(Deferred.succeed(firstSubscribed, undefined)).pipe(Stream.drain),
    } as unknown as WsRpcProtocolClient;
    const secondClient = {
      [WS_METHODS.subscribeServerLifecycle]: () => Stream.never,
    } as unknown as WsRpcProtocolClient;
    const firstSession = session(firstClient);
    const secondSession = session(secondClient);
    const thirdSession = session({} as WsRpcProtocolClient);
    const supervisorSession = yield* SubscriptionRef.make(Option.some(firstSession));
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: TARGET,
      state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
      session: supervisorSession,
      prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

    yield* Effect.scoped(
      Effect.gen(function* () {
        const state = yield* makeEnvironmentServerWelcomeState().pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );
        yield* Deferred.await(firstSubscribed);
        const changed = yield* SubscriptionRef.changes(state).pipe(
          Stream.filter((value) => value.currentSession !== firstSession),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.forkChild,
        );

        yield* state.semaphore.withPermit(
          Effect.gen(function* () {
            yield* SubscriptionRef.set(supervisorSession, Option.some(secondSession));
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            supervisorSession.value = Option.some(thirdSession);
          }),
        );

        expect((yield* Fiber.join(changed)).currentSession).toBe(thirdSession);
      }),
    );
  }),
);

it.effect("clears a welcome until the reconnected session sends its own", () =>
  Effect.gen(function* () {
    const firstEvents = yield* Queue.unbounded<{
      readonly type: "welcome" | "ready";
      readonly payload: unknown;
    }>();
    const secondEvents = yield* Queue.unbounded<{
      readonly type: "welcome" | "ready";
      readonly payload: unknown;
    }>();
    const firstClient = {
      [WS_METHODS.subscribeServerLifecycle]: () => Stream.fromQueue(firstEvents),
    } as unknown as WsRpcProtocolClient;
    const secondClient = {
      [WS_METHODS.subscribeServerLifecycle]: () => Stream.fromQueue(secondEvents),
    } as unknown as WsRpcProtocolClient;
    const firstSession = session(firstClient);
    const secondSession = session(secondClient);
    const supervisorSession = yield* SubscriptionRef.make(Option.some(firstSession));
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: TARGET,
      state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
      session: supervisorSession,
      prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
    const firstWelcome = {
      environment: {} as ServerLifecycleWelcomePayload["environment"],
      cwd: "/first",
      projectName: "first",
    } as ServerLifecycleWelcomePayload;
    const secondWelcome = {
      environment: {} as ServerLifecycleWelcomePayload["environment"],
      cwd: "/second",
      projectName: "second",
    } as ServerLifecycleWelcomePayload;

    yield* Effect.scoped(
      Effect.gen(function* () {
        const state = yield* makeEnvironmentServerWelcomeState().pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );
        const nextResolved = (
          predicate: (value: ServerLifecycleWelcomePayload | null) => boolean,
        ) =>
          SubscriptionRef.changes(state).pipe(
            Stream.map(resolveServerWelcomeState),
            Stream.filter(predicate),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );

        const first = yield* nextResolved((value) => value === firstWelcome).pipe(
          Effect.forkChild,
        );
        yield* Queue.offer(firstEvents, { type: "welcome", payload: firstWelcome });
        expect(yield* Fiber.join(first)).toBe(firstWelcome);

        const cleared = yield* nextResolved((value) => value === null).pipe(Effect.forkChild);
        yield* SubscriptionRef.set(supervisorSession, Option.some(secondSession));
        expect(yield* Fiber.join(cleared)).toBeNull();
        expect(resolveServerWelcomeState(yield* SubscriptionRef.get(state))).toBeNull();

        const second = yield* nextResolved((value) => value === secondWelcome).pipe(
          Effect.forkChild,
        );
        yield* Queue.offer(secondEvents, { type: "welcome", payload: secondWelcome });
        expect(yield* Fiber.join(second)).toBe(secondWelcome);
      }),
    );
  }),
);
