import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  type EnvironmentAuthorizationError,
} from "@exodus/contracts/access";
import {
  EnvironmentId,
  EventId,
  BotId,
  EntityVersion,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import type { HostResourcesSnapshot, ResourceTelemetrySnapshot } from "@exodus/contracts/host";
import {
  ObservationCursor,
  ObservationProjectionSnapshot,
  ObservationProjectionStreamItem,
  ObservationSubscription,
  type ObservationSubscribeRequest,
} from "@exodus/contracts/observation";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { Atom, AtomRegistry } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { scopeRequiredError } from "../../../src/transport/rpc/client.ts";
import { followObservationProjection } from "../../../src/observation/feed/subscription.ts";
import {
  followPhysicalResourceAdmission,
  selectPhysicalResourceWaitSummary,
} from "../../../src/host/admission/subscription.ts";
import {
  createExodusEnvironmentStreams,
  getExodusEnvironmentStreams,
} from "../../../src/protocol/projection/subscriptions.ts";
import {
  createExodusAutomationRuleGetCommand,
  createExodusAutomationRuleListCommand,
  createExodusObservationSubscriptionGetCommand,
  createExodusObservationSubscriptionListCommand,
} from "../../../src/protocol/command/queries.ts";

const t0 = "2026-11-26T00:00:00.000Z";
const t1 = "2026-11-26T00:01:00.000Z";

const decodeItem = Schema.decodeUnknownSync(ObservationProjectionStreamItem);
const decodeSnapshot = Schema.decodeUnknownSync(ObservationProjectionSnapshot);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeSub = Schema.decodeUnknownSync(ObservationSubscription);
const decodeObsCursor = Schema.decodeUnknownSync(ObservationCursor);

function makeFullSnapshot(
  sequence: number,
  overrides: Partial<ObservationProjectionSnapshot> = {},
): ObservationProjectionSnapshot {
  return decodeSnapshot({
    cursor: decodeCursor({ streamId: "obs", sequence }),
    subscriptions: [],
    cursors: [],
    coverageIntervals: [],
    events: [],
    correlations: [],
    rules: [],
    deliveries: [],
    automationGrants: [],
    disclosureGrants: [],
    ...overrides,
  });
}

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
        Stream.take(5),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* Queue.offer(
        attempts,
        Stream.fromIterable([
          decodeItem({
            kind: "snapshot",
            snapshot: makeFullSnapshot(2, { subscriptions: [sub] }),
          }),
          decodeItem({
            kind: "synchronized",
            cursor: decodeCursor({ streamId: "obs", sequence: 2 }),
          }),
        ]).pipe(Stream.concat(Stream.fail(socketClosed))),
      );

      yield* TestClock.adjust("500 millis");
      yield* Queue.offer(
        attempts,
        Stream.fromIterable([
          decodeItem({
            kind: "delta",
            delta: {
              cursor: { streamId: "obs", sequence: 3 },
              eventId: EventId.make("cursor-advanced"),
              requestId: null,
              occurredAt: t1,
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
            kind: "snapshot",
            snapshot: makeFullSnapshot(5),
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
      expect(states[1]?.cursor?.sequence).toBe(2);
      expect(states[1]?.replaying).toBe(true);
      expect(states[2]?.cursor?.sequence).toBe(3);
      expect(states[2]?.cursors[sub.subscriptionId]?.coverageMode).toBe("latest_snapshot");
      expect(states[3]?.resync).toEqual({ reason: "cursor_expired" });
      expect(states[4]?.resync).toBeNull();
      expect(states[4]?.cursor?.sequence).toBe(5);
    }),
  );

  it.effect(
    "publishes snapshotPage sequence only when the final page for the same cursor arrives",
    () =>
      Effect.gen(function* () {
        const sub = decodeSub({
          subscriptionId: ObservationSubscriptionId.make("sub:paged-1"),
          sourceKind: "webhook",
          targetKey: "hook:deploy",
          credentialScopeKey: "cred:deploy",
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
          cursorValue: "c-page",
          coverageMode: "latest_snapshot",
          coveredFromAt: null,
          coveredThroughAt: t1,
          gapReason: null,
          lastSyncAt: t1,
          version: EntityVersion.make(1),
        });

        const emitted = yield* followObservationProjection(() =>
          Stream.fromIterable([
            decodeItem({
              kind: "snapshotPage",
              cursor: decodeCursor({ streamId: "obs", sequence: 9 }),
              pageIndex: 0,
              totalPages: 2,
              isLastPage: false,
              subscriptions: [sub],
            }),
            decodeItem({
              kind: "snapshotPage",
              cursor: decodeCursor({ streamId: "obs", sequence: 9 }),
              pageIndex: 1,
              totalPages: 2,
              isLastPage: true,
              cursors: [obsCursor],
            }),
          ]),
        ).pipe(Stream.take(1), Stream.runCollect);

        const states = Array.from(emitted);
        expect(states).toHaveLength(1);
        expect(states[0]?.pendingSnapshot).toBeNull();
        expect(states[0]?.cursor?.sequence).toBe(9);
        expect(states[0]?.subscriptions[sub.subscriptionId]?.targetKey).toBe("hook:deploy");
        expect(states[0]?.cursors[sub.subscriptionId]?.cursorValue).toBe("c-page");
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

  it.effect(
    "deduplicates stale revisions and retries transient failures in followPhysicalResourceAdmission",
    () =>
      Effect.gen(function* () {
        const makeSnapshot = (
          epoch: string,
          revision: number,
        ): PhysicalResourceAdmissionProjectionSnapshotSchema => ({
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
        });

        const attempts =
          yield* Queue.unbounded<
            Stream.Stream<
              PhysicalResourceAdmissionProjectionSnapshotSchema,
              RpcClientError.RpcClientError | EnvironmentAuthorizationError
            >
          >();

        const fiber = yield* followPhysicalResourceAdmission(() =>
          Stream.unwrap(Queue.take(attempts)),
        ).pipe(Stream.take(3), Stream.runCollect, Effect.forkChild);

        yield* Queue.offer(
          attempts,
          Stream.fromIterable([
            makeSnapshot("epoch-1", 1),
            makeSnapshot("epoch-1", 1),
            makeSnapshot("epoch-1", 2),
          ]).pipe(Stream.concat(Stream.fail(socketClosed))),
        );
        yield* TestClock.adjust("500 millis");
        yield* Queue.offer(attempts, Stream.succeed(makeSnapshot("epoch-2", 1)));

        const collected = Array.from(yield* Fiber.join(fiber));
        expect(collected.map((entry) => `${entry.epoch}:${entry.revision}`)).toEqual([
          "epoch-1:1",
          "epoch-1:2",
          "epoch-2:1",
        ]);

        const denied = yield* followPhysicalResourceAdmission(() =>
          Stream.fail(scopeRequiredError(AuthOrchestrationReadScope)),
        ).pipe(Stream.runDrain, Effect.exit);
        expect(denied._tag).toBe("Failure");
      }),
  );

  it("shares one environment stream composition per AtomRuntime with all read and projection RPC bindings", () => {
    const registryLayer = Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
      list: Effect.succeed([]),
      get: () => Effect.die("unused"),
      upsert: () => Effect.die("unused"),
      remove: () => Effect.die("unused"),
      changes: Stream.empty,
    } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
    const runtime = Atom.runtime(registryLayer);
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
    expect(first.physicalResource({ environmentId: envId, input: {} })).toBe(
      second.physicalResource({ environmentId: envId, input: {} }),
    );

    expect(first.physicalResourceSnapshot).toBeDefined();
    expect(first.observationSummary).toBeDefined();
    expect(first.observationHistory).toBeDefined();
    expect(first.richContentList).toBeDefined();
    expect(first.richContentReplay).toBeDefined();
    expect(first.richContentListSaved).toBeDefined();
    expect(first.richContentSave).toBeDefined();
    expect(first.richContentReuse).toBeDefined();
    expect(first.usageQuery).toBeDefined();
    expect(first.lifecycleArchiveImpact).toBeDefined();
    expect(first.lifecycleDeletionJob).toBeDefined();
    expect(first.openDeepLink).toBeDefined();
    expect(createExodusObservationSubscriptionGetCommand(runtime)).toBe(
      createExodusObservationSubscriptionGetCommand(runtime),
    );
    expect(createExodusObservationSubscriptionListCommand(runtime)).toBe(
      createExodusObservationSubscriptionListCommand(runtime),
    );
    expect(createExodusAutomationRuleGetCommand(runtime)).toBe(
      createExodusAutomationRuleGetCommand(runtime),
    );
    expect(createExodusAutomationRuleListCommand(runtime)).toBe(
      createExodusAutomationRuleListCommand(runtime),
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
      selectPhysicalResourceWaitSummary({ ...baseSnapshot, limitingHeadroomBytes: 500 }, telemetry)
        .status,
    ).toBe("constrained");
    expect(
      selectPhysicalResourceWaitSummary(
        { ...baseSnapshot, freshness: { status: "stale", maxStalenessMs: 6_000 } },
        telemetry,
      ).status,
    ).toBe("stale");
  });
});
