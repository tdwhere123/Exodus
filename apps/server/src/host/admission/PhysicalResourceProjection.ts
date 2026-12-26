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
    runId: Schema.optionalKey(Schema.String),
    operationId: Schema.String,
    phase: Schema.String,
    reason: Schema.String,
  }),
);
const decodePersistedNotice = Schema.decodeUnknownOption(PersistedNoticePayload);

type OperationExecutionRef = NonNullable<PhysicalResourceOperationProjection["executionRef"]>;

interface PersistedNoticeRow {
  readonly noticeId: string;
  readonly kind: PhysicalResourceOperationalNoticeKind;
  readonly epoch: string;
  readonly revision: number;
  readonly operationId: string | null;
  readonly runId: string | null;
  readonly summary: string;
  readonly occurredAt: DateTime.Utc;
}

function normalizeOptionalId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveExecutionRef(
  runId: string | null,
  executionRefsByRunId: ReadonlyMap<string, OperationExecutionRef>,
): OperationExecutionRef | null {
  if (runId === null) return null;
  return executionRefsByRunId.get(runId) ?? { runId };
}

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
  readonly persistedNotices: ReadonlyArray<PersistedNoticeRow>;
  readonly executionRefsByRunId: ReadonlyMap<string, OperationExecutionRef>;
}): PhysicalResourceAdmissionProjectionSnapshot {
  const operations: Array<PhysicalResourceOperationProjection> = input.admission.operations.map(
    (op) => {
      const phase = mapOperationPhase(op.phase);
      const runId = normalizeOptionalId(op.runId);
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
        executionRef: resolveExecutionRef(runId, input.executionRefsByRunId),
        updatedAt: Math.max(0, Math.floor(input.updatedAtMs)),
      };
    },
  );

  const byId = new Map<string, PhysicalResourceOperationalNotice>();
  for (const notice of input.persistedNotices) {
    const executionRef = resolveExecutionRef(notice.runId, input.executionRefsByRunId);
    byId.set(notice.noticeId, {
      noticeId: notice.noticeId,
      kind: notice.kind,
      epoch: notice.epoch,
      revision: notice.revision,
      operationId: notice.operationId,
      ...(executionRef !== null ? { executionRef } : {}),
      summary: notice.summary,
      occurredAt: notice.occurredAt,
    });
  }

  for (const notice of input.admission.notices) {
    const kind = mapOperationalNoticeKind(notice.reason, notice.phase);
    if (kind === null) continue;
    const noticeId = `${input.admission.epoch}:${notice.sequence}`;
    const runId = normalizeOptionalId(notice.runId);
    const executionRef = resolveExecutionRef(runId, input.executionRefsByRunId);
    const existing = byId.get(noticeId);
    if (existing !== undefined) {
      if (existing.executionRef === undefined && executionRef !== null) {
        byId.set(noticeId, { ...existing, executionRef });
      }
      continue;
    }

    byId.set(noticeId, {
      noticeId,
      kind,
      epoch: input.admission.epoch,
      revision: Math.max(0, Math.floor(notice.sequence)),
      operationId: normalizeOptionalId(notice.operationId),
      ...(executionRef !== null ? { executionRef } : {}),
      summary: `${notice.phase}: ${notice.reason}`.slice(0, 256),
      occurredAt: DateTime.makeUnsafe(notice.occurredAt),
    });
  }

  const cutoffMs = input.updatedAtMs - PHYSICAL_RESOURCE_NOTICE_RETENTION_MS;
  const boundedNotices = [...byId.values()]
    .filter((notice) => DateTime.toEpochMillis(notice.occurredAt) >= cutoffMs)
    .sort(
      (left, right) =>
        DateTime.toEpochMillis(right.occurredAt) - DateTime.toEpochMillis(left.occurredAt) ||
        right.revision - left.revision ||
        left.noticeId.localeCompare(right.noticeId),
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

const readProjectionFactsInTx = Effect.fn("PhysicalResourceProjection.readProjectionFacts")(
  function* (input: { readonly nowMs: number; readonly liveRunIds: ReadonlyArray<string> }) {
    const sql = yield* SqlClient.SqlClient;
    const cutoffIso = DateTime.formatIso(
      DateTime.makeUnsafe(Math.max(0, input.nowMs - PHYSICAL_RESOURCE_NOTICE_RETENTION_MS)),
    );
    const rows = yield* sql<{
      readonly eventId: string;
      readonly streamId: string;
      readonly occurredAt: string;
      readonly payloadJson: string;
    }>`
      SELECT event_id AS eventId, stream_id AS streamId, occurred_at AS occurredAt, payload_json AS payloadJson
      FROM exodus_domain_events INDEXED BY idx_exodus_domain_events_stream_sequence
      WHERE aggregate_kind = 'host_resource'
        AND occurred_at >= ${cutoffIso}
      ORDER BY sequence DESC
      LIMIT ${PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT}
    `;
    const persistedNotices: Array<PersistedNoticeRow> = [];
    const runIds = new Set<string>(input.liveRunIds);
    for (const row of rows) {
      const parsed = decodePersistedNotice(row.payloadJson);
      const parsedAt = DateTime.make(row.occurredAt);
      if (Option.isNone(parsed) || Option.isNone(parsedAt)) continue;
      const kind = mapOperationalNoticeKind(parsed.value.reason, parsed.value.phase);
      if (kind === null) continue;
      const runId = normalizeOptionalId(parsed.value.runId);
      if (runId !== null) runIds.add(runId);
      persistedNotices.push({
        noticeId: row.eventId,
        kind,
        epoch: row.streamId,
        revision: Math.max(0, Math.floor(parsed.value.sequence)),
        operationId: normalizeOptionalId(parsed.value.operationId),
        runId,
        summary: `${parsed.value.phase}: ${parsed.value.reason}`.slice(0, 256),
        occurredAt: parsedAt.value,
      });
    }

    const executionRefsByRunId = new Map<string, OperationExecutionRef>();
    const distinctRunIds = [...runIds];
    if (distinctRunIds.length > 0) {
      const attemptRows = yield* sql<{
        readonly runId: string;
        readonly workItemId: string;
        readonly attemptId: string;
        readonly threadId: string;
      }>`
        SELECT
          run_id AS runId,
          work_item_id AS workItemId,
          attempt_id AS attemptId,
          child_thread_id AS threadId
        FROM exodus_work_attempts
        WHERE run_id IN ${sql.in(distinctRunIds)}
      `;
      for (const row of attemptRows) {
        executionRefsByRunId.set(row.runId, {
          runId: row.runId,
          workItemId: row.workItemId,
          attemptId: row.attemptId,
          threadId: row.threadId,
        });
      }

      const remainingRunIds = distinctRunIds.filter((runId) => !executionRefsByRunId.has(runId));
      if (remainingRunIds.length > 0) {
        const runRows = yield* sql<{
          readonly runId: string;
          readonly threadId: string;
        }>`
          SELECT run_id AS runId, thread_id AS threadId
          FROM exodus_runs
          WHERE run_id IN ${sql.in(remainingRunIds)}
        `;
        for (const row of runRows) {
          executionRefsByRunId.set(row.runId, {
            runId: row.runId,
            threadId: row.threadId,
          });
        }
      }
    }

    return {
      persistedNotices,
      executionRefsByRunId,
    };
  },
);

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
    const liveRunIds = new Set<string>();
    for (const op of admissionSnap.operations) {
      const runId = normalizeOptionalId(op.runId);
      if (runId !== null) liveRunIds.add(runId);
    }
    for (const notice of admissionSnap.notices) {
      const runId = normalizeOptionalId(notice.runId);
      if (runId !== null) liveRunIds.add(runId);
    }

    const facts = yield* sql
      .withTransaction(
        readProjectionFactsInTx({
          nowMs,
          liveRunIds: [...liveRunIds],
        }),
      )
      .pipe(Effect.provideService(SqlClient.SqlClient, sql), NodeSqliteClient.readOnly);

    return buildAdmissionProjectionSnapshot({
      admission: admissionSnap,
      hostResources: hostSnap,
      updatedAtMs: nowMs,
      persistedNotices: facts.persistedNotices,
      executionRefsByRunId: facts.executionRefsByRunId,
    });
  }, Effect.catch(asFault));

  const readSnapshot = () =>
    SubscriptionRef.get(admission.snapshot).pipe(Effect.flatMap(projectSnapshot));

  const subscribeSnapshot = () => {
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
  };

  return PhysicalResourceProjection.of({ readSnapshot, subscribeSnapshot });
});

export const layer = Layer.effect(PhysicalResourceProjection, make);
