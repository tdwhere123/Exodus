import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  EnvironmentId,
  type EnvironmentAuthorizationError,
  type HostResourcesSnapshot,
  type ResourceTelemetrySnapshot,
} from "@exodus/contracts";
import {
  BotId,
  EntityVersion,
  ObservationCursor,
  ObservationProjectionStreamItem,
  ObservationSubscription,
  ObservationSubscriptionId,
  ProjectionCursor,
  type ObservationSubscribeRequest,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { AtomRegistry } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";

import * as EnvironmentRegistry from "../../src/connection/registry.ts";
import { scopeRequiredError } from "../../src/rpc/client.ts";
import { makeConnectionAtomRuntime } from "../../src/state/runtime.ts";
import {
  createExodusEnvironmentStreams,
  followObservationProjection,
  getExodusEnvironmentStreams,
  selectPhysicalResourceWaitSummary,
} from "../../src/exodus/index.ts";

const t0 = "2026-11-26T00:00:00.000Z";
const t1 = "2026-11-26T00:01:00.000Z";

const decodeItem = Schema.decodeUnknownSync(ObservationProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeSub = Schema.decodeUnknownSync(ObservationSubscription);
const decodeObsCursor = Schema.decodeUnknownSync(ObservationCursor);

const socketClosed = new RpcClientError.RpcClientError({
  reason: new RpcClientError.RpcClientDefect({
    message: "Socket closed unexpectedly",
    cause: new Error("Connection reset"),
  }),
});

type ObsStream = Stream.Stream<
  ObservationProjectionStreamItem,
  RpcClientError.RpcClientError | EnvironmentAuthorizationError
>;

describe("shared Exodus client-runtime subscriptions", () => {
  it.effect("resumes observation follower from cursor and resets on snapshot_required", () =>
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<ObservationSubscribeRequest>();
      const attempts = yield* Queue.unbounded<ObsStream>();
      const open = (request: ObservationSubscribeRequest): ObsStream =>
        Stream.unwrap(
          Effect.gen(function* () {
            yield* Queue.offer(requests, request);
            return yield* Queue.take(attempts);
          }),
        );

      const sub = decodeSub({
        subscriptionId: ObservationSubscriptionId.make("sub:shared-1"),
        sourceKind: "webhook",
        targetKey: "hook:ci",
        credentialScopeKey: "cred:ci",
        filterDigest: "all",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        version: EntityVersion.make(1),
        createdAt: t0,
        updatedAt: t0,
      });

      const obsCursor = decodeObsCursor({
        subscriptionId: sub.subscriptionId,
        cursorValue: "c1",
        coverageMode: "latest_snapshot",
        coveredFromAt: null,
        coveredThroughAt: t1,
        gapReason: null,
        lastSyncAt: t1,
        version: EntityVersion.make(1),
      });

      const fiber = yield* followObservationProjection(open).pipe(
        Stream.take(4),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* Queue.offer(
        attempts,
        Stream.fromIterable([
          decodeItem({
            kind: "snapshot", page: 0, last: true,
            snapshot: { cursor: decodeCursor({ streamId: "obs", sequence: 2 }), subscriptions: [sub] },
          }),
          decodeItem({ kind: "synchronized", cursor: decodeCursor({ streamId: "obs", sequence: 2 }) }),
        ]).pipe(Stream.concat(Stream.fail(socketClosed))),
      );

      yield* TestClock.adjust("500 millis");
      yield* Queue.offer(
        attempts,
        Stream.fromIterable([
          decodeItem({
            kind: "delta",
            delta: {
              cursor: { streamId: "obs", sequence: 3 }, eventId: "cursor-advanced",
              requestId: null, occurredAt: t1,
              change: { kind: "upsert", entity: { entity: "cursor", value: obsCursor } },
            },
          }),
          decodeItem({ kind: "snapshot_required", reason: "cursor_expired" }),
        ]),
      );

      yield* TestClock.adjust("500 millis");
      yield* Queue.offer(
        attempts,
        Stream.fromIterable([
          decodeItem({
            kind: "snapshot", page: 0, last: true,
            snapshot: { cursor: decodeCursor({ streamId: "obs", sequence: 5 }), subscriptions: [] },
          }),
        ]),
      );

      const states = Array.from(yield* Fiber.join(fiber));
      const req0 = yield* Queue.take(requests);
      const req1 = yield* Queue.take(requests);
      const req2 = yield* Queue.take(requests);

      expect(req0.after).toBeNull();
      expect(req1.after).toEqual({ streamId: "obs", sequence: 2 });
      expect(req2.after).toBeNull();

      expect(states[0]?.subscriptions[sub.subscriptionId]).toBeDefined();
      expect(states[1]?.cursor?.sequence).toBe(3);
      expect(states[1]?.cursors[sub.subscriptionId]?.coverageMode).toBe("latest_snapshot");
      expect(states[2]?.resync).toEqual({ reason: "cursor_expired" });
      expect(states[3]?.resync).toBeNull();
      expect(states[3]?.cursor?.sequence).toBe(5);
    }),
  );

  it.effect("stops immediately when observation stream fails with authorization error", () =>
    Effect.gen(function* () {
      const error = scopeRequiredError(AuthOrchestrationReadScope);
      const exit = yield* followObservationProjection(() => Stream.fail(error)).pipe(
        Stream.runDrain,
        Effect.exit,
      );
      expect(exit._tag).toBe("Failure");
    }),
  );

  it("shares one environment stream composition per AtomRuntime with immediate idle cleanup", () => {
    const registryLayer = Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
      list: Effect.succeed([]),
      get: () => Effect.die("unused"),
      upsert: () => Effect.die("unused"),
      remove: () => Effect.die("unused"),
      changes: Stream.empty,
    } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
    const runtime = makeConnectionAtomRuntime(registryLayer);
    const first = getExodusEnvironmentStreams(runtime);
    const second = getExodusEnvironmentStreams(runtime);
    const custom = createExodusEnvironmentStreams(runtime, { idleTtlMs: 0 });
    const envId = EnvironmentId.make("env-shared-1");

    expect(first).toBe(second);
    expect(first.domainProjection({ environmentId: envId, input: {} })).toBe(
      second.domainProjection({ environmentId: envId, input: {} }),
    );
    expect(
      first.observationProjection({
        environmentId: envId,
        input: { botId: BotId.make("bot-shared") },
      }),
    ).toBe(
      second.observationProjection({
        environmentId: envId,
        input: { botId: BotId.make("bot-shared") },
      }),
    );

    const atomRegistry = AtomRegistry.make();
    const unmount = atomRegistry.mount(first.hostResources({ environmentId: envId, input: {} }));
    unmount();
    atomRegistry.dispose();
    expect(custom.hostResources).toBeDefined();
  });

  it("derives physical resource wait summaries from HostResourcesSnapshot and ResourceTelemetrySnapshot", () => {
    const baseSnapshot: HostResourcesSnapshot = {
      epoch: "epoch-1",
      revision: 1,
      sampledAt: 100,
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
    };
    const telemetry = {
      groups: { allT3: { processCount: 1 } },
    } as unknown as ResourceTelemetrySnapshot;

    expect(selectPhysicalResourceWaitSummary(null, null).status).toBe("unavailable");
    expect(selectPhysicalResourceWaitSummary(baseSnapshot, telemetry)).toMatchObject({
      status: "healthy",
      containment: "cgroup_and_host",
      limitingHeadroomBytes: 8_000,
      cpuQuotaPercent: 200,
      trackedProcessCount: 1,
    });
    expect(
      selectPhysicalResourceWaitSummary(
        { ...baseSnapshot, limitingHeadroomBytes: 500 },
        telemetry,
      ).status,
    ).toBe("constrained");
    expect(
      selectPhysicalResourceWaitSummary(
        { ...baseSnapshot, freshness: { status: "stale", maxStalenessMs: 6_000 } },
        telemetry,
      ).status,
    ).toBe("stale");
  });
});
