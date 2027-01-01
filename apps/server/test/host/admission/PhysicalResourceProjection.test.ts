import { expect, it } from "@effect/vitest";
import type { HostResourcesSnapshot } from "@exodus/contracts/host";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import {
  PhysicalResourceProjection,
  collectLocalAttemptExecutionRefs,
  layer as physicalResourceProjectionLayer,
} from "../../../src/host/admission/PhysicalResourceProjection.ts";
import { PhysicalResourceAdmission } from "../../../src/host/admission/resourceAdmission.ts";
import {
  HOST_RESOURCE_MAX_STALENESS_MS,
  HostResources,
} from "../../../src/host/perception/telemetry/HostResources.ts";
import { layer as personaRuntimeLayer } from "../../testkit/persona/personaRuntime.testkit.ts";

it.effect(
  "reads persisted SQLite notices, projects live operations, and streams SubscriptionRef changes",
  () =>
    Effect.gen(function* () {
      const nowMs = Date.parse("2026-11-26T12:00:00.000Z");
      yield* TestClock.setTime(nowMs);
      const sql = yield* SqlClient.SqlClient;
      const persistedAtIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs - 5_000));
      yield* sql`
        INSERT INTO exodus_domain_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          'evt-persisted-1', 'host_resource', 'epoch-res-persisted', 1, 'host_resource.notice',
          ${persistedAtIso}, NULL, 'server',
          ${JSON.stringify({
            sequence: 7,
            operationId: "op-persisted",
            phase: "cleanup_unknown",
            reason: "cleanup_unknown",
          })},
          '{}', 2
        )
      `;

      const admissionRef = yield* SubscriptionRef.make<
        PhysicalResourceAdmission["Service"]["snapshot"]["value"]
      >({
        epoch: "epoch-res-live",
        revision: 1,
        operations: [
          {
            operationId: "op-wait",
            runId: "run-wait",
            phase: "waiting",
            requestedBytes: 256,
            estimatedBytes: 256,
            linuxHardLimitBytes: 256,
            containment: "unknown",
            waitReason: "slot",
            queuePosition: 1,
          },
        ],
        notices: [
          {
            sequence: 1,
            occurredAt: nowMs,
            runId: "run-wait",
            operationId: "op-wait",
            phase: "waiting",
            reason: "workspace_conflict",
          },
        ],
        reservedBytes: 0,
        availableBytes: 1024,
        heavyAdmissionFreeSlots: 1,
      });

      const hostLayer = Layer.succeed(HostResources, {
        read: Effect.succeed<HostResourcesSnapshot>({
          epoch: "host-epoch-1",
          revision: 1,
          sampledAt: nowMs,
          freshness: { status: "fresh", maxStalenessMs: HOST_RESOURCE_MAX_STALENESS_MS },
          measurementScope: {
            containment: "host_only",
            cgroupPath: null,
            memoryDomain: "host_mem_available",
          },
          provenance: {
            cpuUtilization: "os_sysinfo",
            cpuCount: "os_sysinfo",
            availableMemoryBytes: "proc_meminfo",
            totalMemoryBytes: "proc_meminfo",
            cgroupHeadroom: "unknown",
          },
          cpuUtilization: 0.2,
          cpuCount: 4,
          availableMemoryBytes: 1024,
          totalMemoryBytes: 2048,
          limitingHeadroomBytes: 1024,
          swapFreeBytes: null,
          cpuQuotaPercent: null,
        }),
      });
      const admissionLayer = Layer.succeed(PhysicalResourceAdmission, {
        snapshot: admissionRef,
        handle: () => Effect.succeed({ status: 200, reason: "ok", epoch: "epoch-res-live" }),
        reconcileStartup: () => Effect.succeed(true),
      });

      const projection = yield* PhysicalResourceProjection.pipe(
        Effect.provide(
          physicalResourceProjectionLayer.pipe(
            Layer.provide(Layer.merge(hostLayer, admissionLayer)),
          ),
        ),
      );

      const initial = yield* projection.readSnapshot();
      expect(initial.epoch).toBe("epoch-res-live");
      expect(initial.operations).toEqual([
        expect.objectContaining({
          operationId: "op-wait",
          phase: "waiting",
          waitReason: "slot_busy",
          containmentLevel: "host_cooperative",
          executionRef: { runId: "run-wait" },
        }),
      ]);
      expect(initial.notices.map((n) => n.kind)).toEqual([
        "workspace_conflict",
        "cleanup_unknown_quarantined",
      ]);

      const firstReceived = yield* Deferred.make<void>();
      const fiber = yield* projection.subscribeSnapshot().pipe(
        Stream.tap(() => Deferred.succeed(firstReceived, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(firstReceived);
      yield* SubscriptionRef.update(admissionRef, (current) => ({
        ...current,
        revision: 2,
        operations: [],
      }));
      const updates = Array.from(yield* Fiber.join(fiber));
      expect(updates).toHaveLength(2);
      expect(updates[0]?.revision).toBe(1);
      expect(updates[1]?.revision).toBe(2);
      expect(updates[1]?.operations).toEqual([]);
    }).pipe(Effect.provide(personaRuntimeLayer)),
);

it.effect("projects PhysicalResourceAdmission operations, waits, and bounded notices cleanly", () =>
  Effect.gen(function* () {
    const admissionRef = yield* SubscriptionRef.make<
      PhysicalResourceAdmission["Service"]["snapshot"]["value"]
    >({
      epoch: "epoch-res-1",
      revision: 3,
      operations: [
        {
          operationId: "op-wait-1",
          runId: "run-wait-1",
          phase: "waiting" as const,
          requestedBytes: 1024 * 1024 * 1024,
          estimatedBytes: 1024 * 1024 * 1024,
          linuxHardLimitBytes: 1024 * 1024 * 1024,
          containment: "unknown" as const,
          waitReason: "pressure" as const,
          queuePosition: 1,
        },
        {
          operationId: "op-run-2",
          runId: "run-run-2",
          phase: "running" as const,
          requestedBytes: 512 * 1024 * 1024,
          estimatedBytes: 512 * 1024 * 1024,
          linuxHardLimitBytes: 512 * 1024 * 1024,
          containment: "verified" as const,
          waitReason: null,
          queuePosition: null,
        },
      ],
      notices: [
        {
          sequence: 1,
          occurredAt: 0,
          runId: "run-wait-1",
          operationId: "op-wait-1",
          phase: "waiting" as const,
          reason: "wait_entry",
        },
        {
          sequence: 2,
          occurredAt: 0,
          runId: "run-run-2",
          operationId: "op-run-2",
          phase: "running" as const,
          reason: "pressure",
        },
      ],
      reservedBytes: 512 * 1024 * 1024,
      availableBytes: 2 * 1024 * 1024 * 1024,
      heavyAdmissionFreeSlots: 1,
    });

    const hostLayer = Layer.succeed(HostResources, {
      read: Effect.succeed<HostResourcesSnapshot>({
        epoch: "host-epoch-1",
        revision: 1,
        sampledAt: 1_000,
        freshness: { status: "fresh", maxStalenessMs: HOST_RESOURCE_MAX_STALENESS_MS },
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
        availableMemoryBytes: 2 * 1024 * 1024 * 1024,
        totalMemoryBytes: 4 * 1024 * 1024 * 1024,
        limitingHeadroomBytes: 2 * 1024 * 1024 * 1024,
        swapFreeBytes: null,
        cpuQuotaPercent: null,
      }),
    });
    const admissionLayer = Layer.succeed(PhysicalResourceAdmission, {
      snapshot: admissionRef,
      handle: () => Effect.succeed({ status: 200, reason: "ok", epoch: "epoch-res-1" }),
      reconcileStartup: () => Effect.succeed(true),
    });

    const projection = yield* PhysicalResourceProjection.pipe(
      Effect.provide(
        physicalResourceProjectionLayer.pipe(Layer.provide(Layer.merge(hostLayer, admissionLayer))),
      ),
    );
    const snapshot = yield* projection.readSnapshot();
    expect(snapshot.epoch).toBe("epoch-res-1");
    expect(snapshot.operations).toEqual([
      expect.objectContaining({
        operationId: "op-wait-1",
        phase: "waiting",
        waitReason: "memory_headroom",
        queuePosition: 1,
        containmentLevel: "unknown",
        executionRef: { runId: "run-wait-1" },
      }),
      expect.objectContaining({
        operationId: "op-run-2",
        phase: "running",
        waitReason: null,
        queuePosition: null,
        containmentLevel: "cgroup",
        executionRef: { runId: "run-run-2" },
      }),
    ]);
    expect(snapshot.notices.map((n) => n.kind)).toEqual(["pressure_threshold", "wait_entered"]);
  }).pipe(Effect.provide(personaRuntimeLayer)),
);

it("keeps physical Work attribution exact when attempt identities disagree", () => {
  const local = {
    runId: "run-local",
    workItemId: "work-1",
    attemptId: "attempt-1",
    threadId: "thread-1",
    isLocal: 1,
  };
  const another = { ...local, attemptId: "attempt-2", threadId: "thread-2" };
  const remote = { ...another, isLocal: 0 };
  expect(collectLocalAttemptExecutionRefs([local, local]).get(local.runId)).toEqual({
    runId: local.runId,
    workItemId: local.workItemId,
    attemptId: local.attemptId,
    threadId: local.threadId,
  });
  expect(collectLocalAttemptExecutionRefs([local, another, local]).has(local.runId)).toBe(false);
  expect(collectLocalAttemptExecutionRefs([another, local]).has(local.runId)).toBe(false);
  expect(collectLocalAttemptExecutionRefs([local, remote]).has(local.runId)).toBe(false);
  expect(collectLocalAttemptExecutionRefs([remote]).has(local.runId)).toBe(false);
});

it.effect(
  "resolves workItemId for attributable operations and notices without guessing for non-worker, remote, or unknown runs",
  () =>
    Effect.gen(function* () {
      const nowMs = Date.parse("2026-11-26T12:00:00.000Z");
      const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
      yield* TestClock.setTime(nowMs);
      const sql = yield* SqlClient.SqlClient;

      yield* sql`
        INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
        VALUES ('bot-1', 'Ada', '#3b82f6', 'active', 1, ${nowIso}, ${nowIso})
      `;
      yield* sql`
        INSERT INTO exodus_conversations (conversation_id, kind, bot_id, room_id, version, created_at, updated_at)
        VALUES ('conv-main-1', 'main', 'bot-1', NULL, 1, ${nowIso}, ${nowIso})
      `;
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, bot_id, kind, conversation_id, thread_id, project_id, cwd, status,
          generation, version, created_at, updated_at
        ) VALUES (
          'bind-main-1', 'bot-1', 'bot_main', 'conv-main-1', 'thread-main-1', NULL, '/workspace',
          'valid', 1, 1, ${nowIso}, ${nowIso}
        ), (
          'bind-worker-1', 'bot-1', 'ephemeral_worker', NULL, 'thread-worker-1', NULL, '/workspace',
          'valid', 1, 1, ${nowIso}, ${nowIso}
        ), (
          'bind-remote-1', 'bot-1', 'ephemeral_worker', NULL, 'thread-remote-1', NULL, '/workspace',
          'valid', 1, 1, ${nowIso}, ${nowIso}
        )
      `;
      yield* sql`
        UPDATE exodus_execution_bindings SET environment_id = 'linked-peer'
        WHERE binding_id = 'bind-remote-1'
      `;
      yield* sql`
        INSERT INTO exodus_work_items (
          work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
          origin_initiator_kind, origin_initiator_bot_id, origin_audience_json,
          responsible_bot_id, status, waiting_reason, current_attempt_id, version, created_at, updated_at
        ) VALUES (
          'work-attr-1', 'Index codebase', 'Index written', 'conv-main-1', 'bind-main-1',
          'bot', 'bot-1', '{"kind":"user_private"}',
          'bot-1', 'open', NULL, NULL, 1, ${nowIso}, ${nowIso}
        )
      `;
      yield* sql`
        INSERT INTO exodus_work_attempts (
          attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id, launch_mode,
          run_id, phase, target_environment_id, version, created_at, updated_at
        ) VALUES (
          'attempt-attr-1', 'work-attr-1', 1, 'bind-worker-1', 'thread-worker-1', 'idle_standalone',
          'run-worker-1', 'result_pending', 'local', 1, ${nowIso}, ${nowIso}
        ), (
          'attempt-remote-1', 'work-attr-1', 2, 'bind-remote-1', 'thread-remote-1', 'idle_standalone',
          'run-remote-1', 'result_pending', 'linked-peer', 1, ${nowIso}, ${nowIso}
        )
      `;
      yield* sql`
        INSERT INTO exodus_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json
        ) VALUES (
          'run-main-1', 'thread-main-1', 1, 'pi', 'running', ${nowIso}, '{}'
        ), (
          'run-remote-1', 'thread-local-other', 1, 'pi', 'running', ${nowIso}, '{}'
        )
      `;
      // Persisted notice for a finished worker run (no longer in active operations).
      yield* sql`
        INSERT INTO exodus_domain_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          'epoch-past:9', 'host_resource', 'epoch-past', 9, 'host_resource.notice',
          ${DateTime.formatIso(DateTime.makeUnsafe(nowMs - 60_000))}, NULL, 'server',
          ${JSON.stringify({
            sequence: 9,
            runId: "run-worker-1",
            operationId: "op-finished",
            phase: "terminal",
            reason: "confirmed_oom",
          })},
          '{}', 2
        )
      `;

      const admissionRef = yield* SubscriptionRef.make<
        PhysicalResourceAdmission["Service"]["snapshot"]["value"]
      >({
        epoch: "epoch-attr",
        revision: 4,
        operations: [
          {
            operationId: "op-worker",
            runId: "run-worker-1",
            phase: "waiting",
            requestedBytes: 512,
            estimatedBytes: 512,
            linuxHardLimitBytes: 512,
            containment: "unknown",
            waitReason: "pressure",
            queuePosition: 1,
          },
          {
            operationId: "op-main",
            runId: "run-main-1",
            phase: "waiting",
            requestedBytes: 512,
            estimatedBytes: 512,
            linuxHardLimitBytes: 512,
            containment: "unknown",
            waitReason: "slot",
            queuePosition: 2,
          },
          {
            operationId: "op-unknown",
            runId: "run-untracked",
            phase: "waiting",
            requestedBytes: 512,
            estimatedBytes: 512,
            linuxHardLimitBytes: 512,
            containment: "unknown",
            waitReason: "slot",
            queuePosition: 3,
          },
          {
            operationId: "op-remote",
            runId: "run-remote-1",
            phase: "waiting",
            requestedBytes: 512,
            estimatedBytes: 512,
            linuxHardLimitBytes: 512,
            containment: "unknown",
            waitReason: "slot",
            queuePosition: 4,
          },
        ],
        notices: [
          {
            sequence: 1,
            occurredAt: nowMs,
            runId: "run-worker-1",
            operationId: "op-worker",
            phase: "waiting",
            reason: "wait_entry",
          },
          {
            sequence: 2,
            occurredAt: nowMs,
            runId: "run-main-1",
            operationId: "op-main",
            phase: "waiting",
            reason: "pressure",
          },
          {
            sequence: 3,
            occurredAt: nowMs,
            runId: "run-untracked",
            operationId: "op-unknown",
            phase: "waiting",
            reason: "workspace_conflict",
          },
          {
            sequence: 4,
            occurredAt: nowMs,
            runId: "run-remote-1",
            operationId: "op-remote",
            phase: "waiting",
            reason: "wait_entry",
          },
        ],
        reservedBytes: 0,
        availableBytes: 1024,
        heavyAdmissionFreeSlots: 0,
      });

      const hostLayer = Layer.succeed(HostResources, {
        read: Effect.succeed<HostResourcesSnapshot>({
          epoch: "host-epoch-1",
          revision: 1,
          sampledAt: nowMs,
          freshness: { status: "fresh", maxStalenessMs: HOST_RESOURCE_MAX_STALENESS_MS },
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
          cpuUtilization: 0.5,
          cpuCount: 4,
          availableMemoryBytes: 1024,
          totalMemoryBytes: 4096,
          limitingHeadroomBytes: 1024,
          swapFreeBytes: null,
          cpuQuotaPercent: null,
        }),
      });
      const admissionLayer = Layer.succeed(PhysicalResourceAdmission, {
        snapshot: admissionRef,
        handle: () => Effect.succeed({ status: 200, reason: "ok", epoch: "epoch-attr" }),
        reconcileStartup: () => Effect.succeed(true),
      });

      const projection = yield* PhysicalResourceProjection.pipe(
        Effect.provide(
          physicalResourceProjectionLayer.pipe(
            Layer.provide(Layer.merge(hostLayer, admissionLayer)),
          ),
        ),
      );

      const snapshot = yield* projection.readSnapshot();
      expect(
        snapshot.operations.find((op) => op.operationId === "op-worker")?.executionRef,
      ).toEqual({
        runId: "run-worker-1",
        workItemId: "work-attr-1",
        attemptId: "attempt-attr-1",
        threadId: "thread-worker-1",
      });
      expect(snapshot.operations.find((op) => op.operationId === "op-main")?.executionRef).toEqual({
        runId: "run-main-1",
        threadId: "thread-main-1",
      });
      expect(
        snapshot.operations.find((op) => op.operationId === "op-unknown")?.executionRef,
      ).toEqual({
        runId: "run-untracked",
      });

      expect(
        snapshot.operations.find((op) => op.operationId === "op-remote")?.executionRef,
      ).toEqual({ runId: "run-remote-1", threadId: "thread-local-other" });
      expect(snapshot.notices.find((n) => n.noticeId === "epoch-attr:4")?.executionRef).toEqual({
        runId: "run-remote-1",
        threadId: "thread-local-other",
      });

      const persistedOom = snapshot.notices.find((n) => n.noticeId === "epoch-past:9");
      expect(persistedOom?.executionRef).toEqual({
        runId: "run-worker-1",
        workItemId: "work-attr-1",
        attemptId: "attempt-attr-1",
        threadId: "thread-worker-1",
      });
      const mainNotice = snapshot.notices.find((n) => n.noticeId === "epoch-attr:2");
      expect(mainNotice?.executionRef).toEqual({
        runId: "run-main-1",
        threadId: "thread-main-1",
      });
      const unknownNotice = snapshot.notices.find((n) => n.noticeId === "epoch-attr:3");
      expect(unknownNotice?.executionRef).toEqual({
        runId: "run-untracked",
      });
      const raw = yield* projection.readNotices();
      expect(raw.epoch).toBe("epoch-attr");
      expect(raw.notices).toEqual(
        snapshot.notices.map(({ executionRef: _ref, ...notice }) => notice),
      );
    }).pipe(Effect.provide(personaRuntimeLayer)),
);

it.effect(
  "preserves persisted and live transition timestamps across repeated reads and expires notices past retention",
  () =>
    Effect.gen(function* () {
      const startMs = Date.parse("2026-11-26T12:00:00.000Z");
      const persistedOlderMs = startMs - 30 * 60 * 1000;
      const persistedNewerMs = startMs - 10 * 60 * 1000;
      const expiredMs = startMs - 49 * 60 * 60 * 1000;
      yield* TestClock.setTime(startMs);
      const sql = yield* SqlClient.SqlClient;

      // Notice epoch-live:1 already persisted 30 minutes ago; epoch-live:0 expired 49h ago; epoch-other:5 persisted 10m ago.
      yield* sql`
        INSERT INTO exodus_domain_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          'epoch-live:1', 'host_resource', 'epoch-live', 1, 'host_resource.notice',
          ${DateTime.formatIso(DateTime.makeUnsafe(persistedOlderMs))}, NULL, 'server',
          ${JSON.stringify({
            sequence: 1,
            runId: "run-old",
            operationId: "op-old",
            phase: "waiting",
            reason: "pressure",
          })},
          '{}', 2
        ), (
          'epoch-live:0', 'host_resource', 'epoch-live', 0, 'host_resource.notice',
          ${DateTime.formatIso(DateTime.makeUnsafe(expiredMs))}, NULL, 'server',
          ${JSON.stringify({
            sequence: 0,
            runId: "run-expired",
            operationId: "op-expired",
            phase: "waiting",
            reason: "pressure",
          })},
          '{}', 2
        ), (
          'epoch-other:5', 'host_resource', 'epoch-other', 5, 'host_resource.notice',
          ${DateTime.formatIso(DateTime.makeUnsafe(persistedNewerMs))}, NULL, 'server',
          ${JSON.stringify({
            sequence: 5,
            runId: "run-mid",
            operationId: "op-mid",
            phase: "terminal",
            reason: "confirmed_oom",
          })},
          '{}', 2
        )
      `;

      const admissionRef = yield* SubscriptionRef.make<
        PhysicalResourceAdmission["Service"]["snapshot"]["value"]
      >({
        epoch: "epoch-live",
        revision: 2,
        operations: [],
        notices: [
          {
            sequence: 0,
            occurredAt: expiredMs,
            runId: "run-expired",
            operationId: "op-expired",
            phase: "waiting",
            reason: "pressure",
          },
          {
            sequence: 1,
            occurredAt: persistedOlderMs,
            runId: "run-old",
            operationId: "op-old",
            phase: "waiting",
            reason: "pressure",
          },
          {
            sequence: 2,
            occurredAt: startMs,
            runId: "run-fresh",
            operationId: "op-fresh",
            phase: "waiting",
            reason: "workspace_conflict",
          },
        ],
        reservedBytes: 0,
        availableBytes: 2048,
        heavyAdmissionFreeSlots: 2,
      });

      const hostLayer = Layer.succeed(HostResources, {
        read: Effect.succeed<HostResourcesSnapshot>({
          epoch: "host-epoch-1",
          revision: 1,
          sampledAt: startMs,
          freshness: { status: "fresh", maxStalenessMs: HOST_RESOURCE_MAX_STALENESS_MS },
          measurementScope: {
            containment: "host_only",
            cgroupPath: null,
            memoryDomain: "host_mem_available",
          },
          provenance: {
            cpuUtilization: "os_sysinfo",
            cpuCount: "os_sysinfo",
            availableMemoryBytes: "proc_meminfo",
            totalMemoryBytes: "proc_meminfo",
            cgroupHeadroom: "unknown",
          },
          cpuUtilization: 0.2,
          cpuCount: 4,
          availableMemoryBytes: 2048,
          totalMemoryBytes: 4096,
          limitingHeadroomBytes: 2048,
          swapFreeBytes: null,
          cpuQuotaPercent: null,
        }),
      });
      const admissionLayer = Layer.succeed(PhysicalResourceAdmission, {
        snapshot: admissionRef,
        handle: () => Effect.succeed({ status: 200, reason: "ok", epoch: "epoch-live" }),
        reconcileStartup: () => Effect.succeed(true),
      });

      const projection = yield* PhysicalResourceProjection.pipe(
        Effect.provide(
          physicalResourceProjectionLayer.pipe(
            Layer.provide(Layer.merge(hostLayer, admissionLayer)),
          ),
        ),
      );

      const first = yield* projection.readSnapshot();
      // Expired notice epoch-live:0 must be filtered out, not re-stamped with startMs.
      expect(first.notices.map((n) => n.noticeId)).toEqual([
        "epoch-live:2",
        "epoch-other:5",
        "epoch-live:1",
      ]);
      expect(
        DateTime.toEpochMillis(
          first.notices.find((n) => n.noticeId === "epoch-live:1")!.occurredAt,
        ),
      ).toBe(persistedOlderMs);
      expect(
        DateTime.toEpochMillis(
          first.notices.find((n) => n.noticeId === "epoch-live:2")!.occurredAt,
        ),
      ).toBe(startMs);

      // Repeated read 20 minutes later must not re-stamp either persisted or live notices or alter order.
      yield* TestClock.adjust("20 minutes");
      const second = yield* projection.readSnapshot();
      expect(second.notices.map((n) => n.noticeId)).toEqual([
        "epoch-live:2",
        "epoch-other:5",
        "epoch-live:1",
      ]);
      expect(
        DateTime.toEpochMillis(
          second.notices.find((n) => n.noticeId === "epoch-live:1")!.occurredAt,
        ),
      ).toBe(persistedOlderMs);
      expect(
        DateTime.toEpochMillis(
          second.notices.find((n) => n.noticeId === "epoch-live:2")!.occurredAt,
        ),
      ).toBe(startMs);

      // Advance past the 48h retention window: old notices age out even if still in memory.
      yield* TestClock.adjust("48 hours");
      const expired = yield* projection.readSnapshot();
      expect(expired.notices).toEqual([]);
    }).pipe(Effect.provide(personaRuntimeLayer)),
);
