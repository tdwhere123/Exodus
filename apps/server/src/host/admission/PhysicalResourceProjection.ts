import {
  PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT,
  PHYSICAL_RESOURCE_NOTICE_RETENTION_MS,
  type HostResourcesSnapshot,
  type PhysicalResourceContainmentLevel,
  type PhysicalResourceOperationPhase,
  type PhysicalResourceOperationProjection,
  type PhysicalResourceOperationWaitReason,
  type PhysicalResourceOperationalNotice,
  type PhysicalResourceOperationalNoticeKind,
} from "@exodus/contracts/host";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { HostResources } from "../perception/telemetry/HostResources.ts";
import { PhysicalResourceAdmission } from "./resourceAdmission.ts";

export interface PhysicalResourceAdmissionProjectionSnapshot {
  readonly hostResources: HostResourcesSnapshot;
  readonly epoch: string;
  readonly revision: number;
  readonly reservedBytes: number;
  readonly availableBytes: number | null;
  readonly operations: ReadonlyArray<PhysicalResourceOperationProjection>;
  readonly notices: ReadonlyArray<PhysicalResourceOperationalNotice>;
}

type AdmissionSnapshot =
  (typeof PhysicalResourceAdmission)["Service"]["snapshot"] extends SubscriptionRef.SubscriptionRef<
    infer Snapshot
  >
    ? Snapshot
    : never;

const internalFault: InternalFault = { _tag: "internal_fault" };

const PersistedNoticePayload = Schema.fromJsonString(
  Schema.Struct({
    sequence: Schema.Number,
    operationId: Schema.String,
    phase: Schema.String,
    reason: Schema.String,
  }),
);
const decodePersistedNotice = Schema.decodeUnknownOption(PersistedNoticePayload);

function mapOperationPhase(
  phase: AdmissionSnapshot["operations"][number]["phase"],
): PhysicalResourceOperationPhase {
  return phase === "terminal" ? "completed" : phase;
}

function mapWaitReason(
  phase: PhysicalResourceOperationPhase,
  waitReason: string | null,
): PhysicalResourceOperationWaitReason | null {
  if (phase !== "waiting") return null;
  switch (waitReason) {
    case "slot":
      return "slot_busy";
    case "pressure":
      return "memory_headroom";
    case "stale":
      return "fresh_sample_pending";
    case "workspace_conflict":
      return "workspace_conflict";
    case "containment":
    default:
      return "cgroup_unverified";
  }
}

function mapContainmentLevel(
  opContainment: "verified" | "unknown",
  hostContainment: HostResourcesSnapshot["measurementScope"]["containment"],
): PhysicalResourceContainmentLevel {
  if (opContainment === "verified") return "cgroup";
  if (hostContainment === "host_only") return "host_cooperative";
  return "unknown";
}

function mapOperationalNoticeKind(
  reason: string,
  phase: string,
): PhysicalResourceOperationalNoticeKind | null {
  if (phase === "cleanup_unknown") return "cleanup_unknown_quarantined";
  switch (reason) {
    case "pressure":
    case "pressure_threshold":
      return "pressure_threshold";
    case "confirmed_oom":
    case "oom_confirmed":
      return "oom_confirmed";
    case "wait_entry":
    case "wait_entered":
      return "wait_entered";
    case "wait_recovered":
      return "wait_recovered";
    case "workspace_conflict":
      return "workspace_conflict";
    default:
      return null;
  }
}

function buildAdmissionProjectionSnapshot(input: {
  readonly admission: AdmissionSnapshot;
  readonly hostResources: HostResourcesSnapshot;
  readonly updatedAtMs: number;
  readonly persistedNotices: ReadonlyArray<PhysicalResourceOperationalNotice>;
}): PhysicalResourceAdmissionProjectionSnapshot {
  const operations: Array<PhysicalResourceOperationProjection> = input.admission.operations.map(
    (op) => {
      const phase = mapOperationPhase(op.phase);
      return {
        operationId: op.operationId,
        phase,
        waitReason: mapWaitReason(phase, op.waitReason),
        requestedBytes: Math.max(0, Math.floor(op.requestedBytes)),
        availableBytes:
          input.admission.availableBytes === null
            ? null
            : Math.max(0, Math.floor(input.admission.availableBytes)),
        reservedBytes: Math.max(0, Math.floor(input.admission.reservedBytes)),
        queuePosition: phase === "waiting" ? op.queuePosition : null,
        epoch: input.admission.epoch,
        revision: Math.max(0, Math.floor(input.admission.revision)),
        containmentLevel: mapContainmentLevel(
          op.containment,
          input.hostResources.measurementScope.containment,
        ),
        executionRef: op.runId.trim().length > 0 ? { runId: op.runId } : null,
        updatedAt: Math.max(0, Math.floor(input.updatedAtMs)),
      };
    },
  );

  const liveNotices: Array<PhysicalResourceOperationalNotice> = [];
  const occurredAt = DateTime.makeUnsafe(Math.max(0, Math.floor(input.updatedAtMs)));
  for (const notice of input.admission.notices) {
    const kind = mapOperationalNoticeKind(notice.reason, notice.phase);
    if (kind === null) continue;
    liveNotices.push({
      noticeId: `${input.admission.epoch}:${notice.sequence}`,
      kind,
      epoch: input.admission.epoch,
      revision: Math.max(0, Math.floor(notice.sequence)),
      operationId: notice.operationId,
      summary: `${notice.phase}: ${notice.reason}`.slice(0, 256),
      occurredAt,
    });
  }

  const byId = new Map<string, PhysicalResourceOperationalNotice>();
  for (const notice of [...input.persistedNotices, ...liveNotices]) {
    byId.set(notice.noticeId, notice);
  }
  const cutoffMs = input.updatedAtMs - PHYSICAL_RESOURCE_NOTICE_RETENTION_MS;
  const boundedNotices = [...byId.values()]
    .filter((notice) => DateTime.toEpochMillis(notice.occurredAt) >= cutoffMs)
    .sort(
      (left, right) =>
        DateTime.toEpochMillis(right.occurredAt) - DateTime.toEpochMillis(left.occurredAt) ||
        right.revision - left.revision,
    )
    .slice(0, PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT);

  return {
    hostResources: input.hostResources,
    epoch: input.admission.epoch,
    revision: Math.max(0, Math.floor(input.admission.revision)),
    reservedBytes: Math.max(0, Math.floor(input.admission.reservedBytes)),
    availableBytes:
      input.admission.availableBytes === null
        ? null
        : Math.max(0, Math.floor(input.admission.availableBytes)),
    operations,
    notices: boundedNotices,
  };
}

const readPersistedOperationalNoticesInTx = Effect.fn(
  "PhysicalResourceProjection.readPersistedOperationalNotices",
)(function* (nowMs: number) {
  const sql = yield* SqlClient.SqlClient;
  const cutoffIso = DateTime.formatIso(
    DateTime.makeUnsafe(Math.max(0, nowMs - PHYSICAL_RESOURCE_NOTICE_RETENTION_MS)),
  );
  const rows = yield* sql<{
    readonly eventId: string;
    readonly streamId: string;
    readonly occurredAt: string;
    readonly payloadJson: string;
  }>`
    SELECT event_id AS eventId, stream_id AS streamId, occurred_at AS occurredAt, payload_json AS payloadJson
    FROM orchestration_events INDEXED BY idx_orch_events_stream_sequence
    WHERE aggregate_kind = 'host_resource'
      AND occurred_at >= ${cutoffIso}
    ORDER BY sequence DESC
    LIMIT ${PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT}
  `;
  const notices: Array<PhysicalResourceOperationalNotice> = [];
  for (const row of rows) {
    const parsed = decodePersistedNotice(row.payloadJson);
    const parsedAt = DateTime.make(row.occurredAt);
    if (Option.isNone(parsed) || Option.isNone(parsedAt)) continue;
    const kind = mapOperationalNoticeKind(parsed.value.reason, parsed.value.phase);
    if (kind === null) continue;
    notices.push({
      noticeId: row.eventId,
      kind,
      epoch: row.streamId,
      revision: Math.max(0, Math.floor(parsed.value.sequence)),
      operationId: parsed.value.operationId,
      summary: `${parsed.value.phase}: ${parsed.value.reason}`.slice(0, 256),
      occurredAt: parsedAt.value,
    });
  }
  return notices;
});

const asFault = (cause: unknown) =>
  Effect.logError("Physical resource projection read failed", cause).pipe(
    Effect.andThen(Effect.fail(internalFault)),
  );

export class PhysicalResourceProjection extends Context.Service<
  PhysicalResourceProjection,
  {
    readonly readSnapshot: () => Effect.Effect<
      PhysicalResourceAdmissionProjectionSnapshot,
      InternalFault
    >;
    readonly subscribeSnapshot: () => Stream.Stream<
      PhysicalResourceAdmissionProjectionSnapshot,
      InternalFault
    >;
  }
>()("@exodus/server/host/admission/PhysicalResourceProjection") {}

const make = Effect.gen(function* () {
  const admission = yield* PhysicalResourceAdmission;
  const hostResources = yield* HostResources;
  const sql = yield* SqlClient.SqlClient;

  const projectSnapshot = Effect.fn("PhysicalResourceProjection.readSnapshot")(function* (
    admissionSnap: AdmissionSnapshot,
  ) {
    const [hostSnap, nowDate] = yield* Effect.all([hostResources.read, DateTime.now]);
    const nowMs = DateTime.toEpochMillis(nowDate);
    const persistedNotices = yield* sql
      .withTransaction(readPersistedOperationalNoticesInTx(nowMs))
      .pipe(Effect.provideService(SqlClient.SqlClient, sql), NodeSqliteClient.readOnly);
    return buildAdmissionProjectionSnapshot({
      admission: admissionSnap,
      hostResources: hostSnap,
      updatedAtMs: nowMs,
      persistedNotices,
    });
  }, Effect.catch(asFault));

  const readSnapshot = () =>
    SubscriptionRef.get(admission.snapshot).pipe(Effect.flatMap(projectSnapshot));

  const subscribeSnapshot = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // A projection consumer observes existing samples; only real admission work
        // or an explicit diagnostics action should increase the collection rate.
        const snapshotChanges = SubscriptionRef.changes(admission.snapshot);
        const updates =
          hostResources.perception?.changes === undefined
            ? snapshotChanges
            : Stream.merge(
                snapshotChanges,
                hostResources.perception.changes.pipe(
                  Stream.flatMap(() => Stream.fromEffect(SubscriptionRef.get(admission.snapshot))),
                ),
              );
        return updates.pipe(
          Stream.mapEffect(projectSnapshot),
          Stream.catch(() => Stream.fail(internalFault)),
        );
      }),
    );

  return PhysicalResourceProjection.of({ readSnapshot, subscribeSnapshot });
});

export const layer = Layer.effect(PhysicalResourceProjection, make);
