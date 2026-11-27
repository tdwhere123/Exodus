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
        INSERT INTO orchestration_events (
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
            containment: "unknown",
            waitReason: "slot",
            queuePosition: 1,
          },
        ],
        notices: [
          {
            sequence: 1,
            runId: "run-wait",
            operationId: "op-wait",
            phase: "waiting",
            reason: "workspace_conflict",
          },
        ],
        reservedBytes: 0,
        availableBytes: 1024,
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
