import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  type EnvironmentAuthorizationError,
} from "@exodus/contracts/access";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import {
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  type PhysicalResourceAdmissionProjectionSnapshotSchema,
} from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { RpcClientError } from "effect/rpc";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../../../src/host/connection/model/model.ts";
import * as EnvironmentSupervisor from "../../../src/host/connection/supervisor/supervisor.ts";
import * as RpcSession from "../../../src/transport/rpc/session.ts";
import type { WsRpcProtocolClient } from "../../../src/transport/rpc/protocol.ts";
import {
  EnvironmentRpcSubscriptionObserver,
  scopeRequiredError,
} from "../../../src/transport/rpc/client.ts";
import {
  followPhysicalResourceAdmission,
  subscribePhysicalResourceAdmission,
} from "../../../src/host/admission/subscription.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-physical-1"),
  label: "Physical resource test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const decodeNumber = Schema.decodeUnknownEffect(Schema.Number);

function makeSnapshot(
  epoch: string,
  revision: number,
): PhysicalResourceAdmissionProjectionSnapshotSchema {
  return {
    hostResources: {
      epoch,
      revision,
      sampledAt: 100 + revision,
      freshness: { status: "fresh", maxStalenessMs: 6_000 },
      measurementScope: {
        containment: "cgroup_and_host",
        cgroupPath: "/sys/fs/cgroup/exodus",
        memoryDomain: "cgroup_clamped_host",
      },
      provenance: {
        cpuUtilization: "cgroup_v2",
        cpuCount: "cgroup_v2",
        availableMemoryBytes: "cgroup_v2",
        totalMemoryBytes: "cgroup_v2",
        cgroupHeadroom: "cgroup_v2",
      },
      cpuUtilization: 0.25,
      cpuCount: 4,
      availableMemoryBytes: 8_000,
      totalMemoryBytes: 16_000,
      limitingHeadroomBytes: 8_000,
      swapFreeBytes: null,
      cpuQuotaPercent: 200,
    },
    epoch,
    revision,
    reservedBytes: 1024,
    availableBytes: 8_000,
    operations: [],
    notices: [],
  };
}

const socketClosed = new RpcClientError.RpcClientError({
  reason: new RpcClientError.RpcClientDefect({
    message: "Socket closed",
    cause: new Error("Connection reset"),
  }),
});

const transientServerError: InternalFault = { _tag: "internal_fault" };

function makeSession(client: WsRpcProtocolClient): RpcSession.RpcSession {
  return {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    closed: Effect.never,
  };
}

const makeHarness = Effect.fn("TestPhysicalResourceAdmission.makeHarness")(function* () {
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(AVAILABLE_CONNECTION_STATE);
  const activeSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
    Option.none(),
  );
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none());
  const retryCount = yield* Ref.make(0);
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state,
    session: activeSession,
    prepared,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Ref.update(retryCount, (count) => count + 1),
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  return { activeSession, supervisor };
});

describe("physical resource admission subscriptions", () => {
  it.effect(
    "routes subscribePhysicalResourceAdmission through subscribeDynamicMapped with observer, decode/transient retries, monotonic filtering, and auth stop",
    () =>
      Effect.gen(function* () {
        const { activeSession, supervisor } = yield* makeHarness();
        const observedStarts: Array<string> = [];
        const observedCompletions = yield* Ref.make(0);
        const completedAttempts = yield* Queue.unbounded<void>();
        const attempts =
          yield* Queue.unbounded<
            Stream.Stream<
              PhysicalResourceAdmissionProjectionSnapshotSchema,
              RpcClientError.RpcClientError | InternalFault | EnvironmentAuthorizationError
            >
          >();

        const client = {
          [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe]: () =>
            Stream.unwrap(Queue.take(attempts)),
        } as unknown as WsRpcProtocolClient;

        yield* SubscriptionRef.set(activeSession, Option.some(makeSession(client)));

        const emitted = yield* Queue.unbounded<PhysicalResourceAdmissionProjectionSnapshotSchema>();
        const subscriptionFiber = yield* subscribePhysicalResourceAdmission().pipe(
          Stream.tap((snapshot) => Queue.offer(emitted, snapshot)),
          Stream.runDrain,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.provideService(EnvironmentRpcSubscriptionObserver, {
            observe: ({ environmentId, method }) =>
              Effect.sync(() => {
                observedStarts.push(`${environmentId}:${method}`);
                return Ref.update(observedCompletions, (count) => count + 1).pipe(
                  Effect.andThen(Queue.offer(completedAttempts, undefined)),
                  Effect.asVoid,
                );
              }),
          }),
          Effect.forkChild,
        );

        // An idle admission stream can carry many independent host samples.
        const initial = makeSnapshot("epoch-1", 1);
        const sampled = { ...initial, hostResources: makeSnapshot("epoch-1", 5).hostResources };
        const nextSample = { ...initial, hostResources: makeSnapshot("epoch-1", 6).hostResources };
        const stale = {
          ...nextSample,
          hostResources: {
            ...nextSample.hostResources,
            freshness: { status: "stale" as const, maxStalenessMs: 6000 },
          },
        };
        yield* Queue.offer(
          attempts,
          Stream.fromIterable([
            initial,
            initial,
            sampled,
            nextSample,
            nextSample,
            sampled,
            stale,
            stale,
            nextSample,
            {
              ...makeSnapshot("epoch-1", 0),
              hostResources: makeSnapshot("epoch-1", 7).hostResources,
            },
          ]).pipe(
            Stream.concat(
              Stream.fromEffect(decodeNumber("bad").pipe(Effect.orDie)).pipe(Stream.drain),
            ),
          ),
        );
        yield* Queue.take(completedAttempts);
        expect(yield* Queue.takeAll(emitted)).toEqual([initial, sampled, nextSample, stale]);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("250 millis");

        // Attempt 2: fails with transient server InternalFault -> retries after backoff.
        yield* Queue.offer(attempts, Stream.fail(transientServerError));
        yield* Queue.take(completedAttempts);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("250 millis");

        // Attempt 3: stale revision (epoch-1, 1) filtered, newer (epoch-1, 2) emitted, then transport failure.
        yield* Queue.offer(
          attempts,
          Stream.fromIterable([makeSnapshot("epoch-1", 1), makeSnapshot("epoch-1", 2)]).pipe(
            Stream.concat(Stream.fail(socketClosed)),
          ),
        );
        expect(yield* Queue.take(emitted)).toMatchObject({ epoch: "epoch-1", revision: 2 });
        yield* Queue.take(completedAttempts);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("500 millis");

        // Attempt 4: new epoch (epoch-2, 1) emitted, then authorization error terminates permanently.
        const denied = scopeRequiredError(AuthOrchestrationReadScope);
        yield* Queue.offer(
          attempts,
          Stream.succeed(makeSnapshot("epoch-2", 1)).pipe(Stream.concat(Stream.fail(denied))),
        );
        expect(yield* Queue.take(emitted)).toMatchObject({ epoch: "epoch-2", revision: 1 });

        const failure = yield* Fiber.join(subscriptionFiber).pipe(Effect.flip);
        expect(failure).toEqual(denied);

        expect(observedStarts).toEqual([
          `${TARGET.environmentId}:${EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe}`,
          `${TARGET.environmentId}:${EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe}`,
          `${TARGET.environmentId}:${EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe}`,
          `${TARGET.environmentId}:${EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe}`,
        ]);
        expect(yield* Ref.get(observedCompletions)).toBe(4);
        expect(yield* Queue.size(emitted)).toBe(0);
      }),
  );

  it.effect(
    "retries transient server and decode failures in followPhysicalResourceAdmission while stopping on authorization failure",
    () =>
      Effect.gen(function* () {
        const attempts =
          yield* Queue.unbounded<
            Stream.Stream<
              PhysicalResourceAdmissionProjectionSnapshotSchema,
              InternalFault | EnvironmentAuthorizationError
            >
          >();
        const attemptEnded = yield* Queue.unbounded<void>();

        const emitted: Array<string> = [];
        const fiber = yield* followPhysicalResourceAdmission(() =>
          Stream.unwrap(Queue.take(attempts)).pipe(
            Stream.ensuring(Queue.offer(attemptEnded, undefined).pipe(Effect.asVoid)),
          ),
        ).pipe(
          Stream.tap((snapshot) =>
            Effect.sync(() => {
              emitted.push(`${snapshot.epoch}:${snapshot.revision}`);
            }),
          ),
          Stream.runCollect,
          Effect.forkChild,
        );

        yield* Queue.offer(
          attempts,
          Stream.succeed(makeSnapshot("epoch-1", 1)).pipe(
            Stream.concat(Stream.fail(transientServerError)),
          ),
        );
        yield* Queue.take(attemptEnded);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("250 millis");

        yield* Queue.offer(
          attempts,
          Stream.fromEffect(decodeNumber("invalid").pipe(Effect.orDie)).pipe(Stream.drain),
        );
        yield* Queue.take(attemptEnded);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("500 millis");

        const denied = scopeRequiredError(AuthOrchestrationReadScope);
        yield* Queue.offer(
          attempts,
          Stream.succeed(makeSnapshot("epoch-1", 2)).pipe(Stream.concat(Stream.fail(denied))),
        );

        const failure = yield* Fiber.join(fiber).pipe(Effect.flip);
        expect(failure).toEqual(denied);
        expect(emitted).toEqual(["epoch-1:1", "epoch-1:2"]);
      }),
  );
});
