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
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { HostResources } from "../perception/telemetry/HostResources.ts";
import { PhysicalResourceAdmission, type AdmissionSnapshot } from "./resourceAdmission.ts";
import { decodePersistedNotice, mapOperationalNoticeKind } from "./resourceNotices.ts";

export interface PhysicalResourceAdmissionProjectionSnapshot {
  readonly hostResources: HostResourcesSnapshot;
  readonly epoch: string;
  readonly revision: number;
  readonly reservedBytes: number;
  readonly availableBytes: number | null;
  readonly operations: ReadonlyArray<PhysicalResourceOperationProjection>;
  readonly notices: ReadonlyArray<PhysicalResourceOperationalNotice>;
}

const internalFault: InternalFault = { _tag: "internal_fault" };

type OperationExecutionRef = NonNullable<PhysicalResourceOperationProjection["executionRef"]>;

interface AttemptExecutionRefRow {
  readonly runId: string;
  readonly workItemId: string;
  readonly attemptId: string;
  readonly threadId: string;
  readonly isLocal: number;
}

// A physical observation is Host-local. Keep an ambiguous run unresolved even
// when its conflicting attempts name the same Work item.
export function collectLocalAttemptExecutionRefs(
  rows: ReadonlyArray<AttemptExecutionRefRow>,
): Map<string, OperationExecutionRef> {
  const candidates = new Map<string, AttemptExecutionRefRow | null>();
  for (const row of rows) {
    const existing = candidates.get(row.runId);
    if (existing === undefined) {
      candidates.set(row.runId, row);
    } else if (
      existing === null ||
      existing.attemptId !== row.attemptId ||
      existing.workItemId !== row.workItemId ||
      existing.threadId !== row.threadId ||
      existing.isLocal !== row.isLocal
    ) {
      candidates.set(row.runId, null);
    }
  }
  const refs = new Map<string, OperationExecutionRef>();
  for (const candidate of candidates.values()) {
    if (candidate?.isLocal !== 1) continue;
    const { runId, workItemId, attemptId, threadId } = candidate;
    refs.set(runId, { runId, workItemId, attemptId, threadId });
  }
  return refs;
}

interface HostNotice {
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

function buildAdmissionProjectionSnapshot(input: {
  readonly admission: AdmissionSnapshot;
  readonly hostResources: HostResourcesSnapshot;
  readonly updatedAtMs: number;
  readonly notices: ReadonlyArray<HostNotice>;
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
        estimatedBytes: op.estimatedBytes,
        linuxHardLimitBytes: op.linuxHardLimitBytes,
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
    notices: input.notices.map(({ runId, ...notice }) => {
      const executionRef = resolveExecutionRef(runId, input.executionRefsByRunId);
      return executionRef === null ? notice : { ...notice, executionRef };
    }),
  };
}

const readHostNoticesInTx = Effect.fn("PhysicalResourceProjection.readHostNotices")(function* (
  admission: AdmissionSnapshot,
  nowMs: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const cutoffMs = Math.max(0, nowMs - PHYSICAL_RESOURCE_NOTICE_RETENTION_MS);
  const cutoffIso = DateTime.formatIso(DateTime.makeUnsafe(cutoffMs));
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
  const byId = new Map<string, HostNotice>();
  for (const row of rows) {
    const parsed = decodePersistedNotice(row.payloadJson);
    const parsedAt = DateTime.make(row.occurredAt);
    if (Option.isNone(parsed) || Option.isNone(parsedAt)) continue;
    const kind = mapOperationalNoticeKind(parsed.value.reason, parsed.value.phase);
    if (kind === null) continue;
    byId.set(row.eventId, {
      noticeId: row.eventId,
      kind,
      epoch: row.streamId,
      revision: Math.max(0, Math.floor(parsed.value.sequence)),
      operationId: normalizeOptionalId(parsed.value.operationId),
      runId: normalizeOptionalId(parsed.value.runId),
      summary: `${parsed.value.phase}: ${parsed.value.reason}`.slice(0, 256),
      occurredAt: parsedAt.value,
    });
  }

  for (const notice of admission.notices) {
    if (notice.occurredAt < cutoffMs) continue;
    const kind = mapOperationalNoticeKind(notice.reason, notice.phase);
    if (kind === null) continue;
    const noticeId = `${admission.epoch}:${notice.sequence}`;
    const runId = normalizeOptionalId(notice.runId);
    const existing = byId.get(noticeId);
    if (existing !== undefined) {
      if (existing.runId === null && runId !== null) byId.set(noticeId, { ...existing, runId });
      continue;
    }
    byId.set(noticeId, {
      noticeId,
      kind,
      epoch: admission.epoch,
      revision: Math.max(0, Math.floor(notice.sequence)),
      operationId: normalizeOptionalId(notice.operationId),
      runId,
      summary: `${notice.phase}: ${notice.reason}`.slice(0, 256),
      occurredAt: DateTime.makeUnsafe(notice.occurredAt),
    });
  }
  const notices = [...byId.values()]
    .sort(
      (left, right) =>
        DateTime.toEpochMillis(right.occurredAt) - DateTime.toEpochMillis(left.occurredAt) ||
        right.revision - left.revision ||
        left.noticeId.localeCompare(right.noticeId),
    )
    .slice(0, PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT);
  const retainedFromAt =
    notices.length === PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT
      ? notices.at(-1)!.occurredAt
      : DateTime.makeUnsafe(cutoffMs);
  return { notices, retainedFromAt };
});

const readProjectionFactsInTx = Effect.fn("PhysicalResourceProjection.readProjectionFacts")(
  function* (admission: AdmissionSnapshot, nowMs: number) {
    const sql = yield* SqlClient.SqlClient;
    const { notices } = yield* readHostNoticesInTx(admission, nowMs);
    const runIds = new Set<string>();
    for (const item of [...admission.operations, ...notices]) {
      const runId = normalizeOptionalId(item.runId);
      if (runId !== null) runIds.add(runId);
    }
    const distinctRunIds = [...runIds];
    const attemptRows =
      distinctRunIds.length === 0
        ? []
        : yield* sql<AttemptExecutionRefRow>`
        SELECT
          a.run_id AS runId,
          a.work_item_id AS workItemId,
          a.attempt_id AS attemptId,
          a.child_thread_id AS threadId,
          CASE WHEN a.target_environment_id = 'local'
              AND b.environment_id = 'local'
              AND b.kind = 'ephemeral_worker'
              AND b.thread_id = a.child_thread_id
              AND (r.run_id IS NULL OR r.thread_id = a.child_thread_id)
            THEN 1 ELSE 0 END AS isLocal
        FROM exodus_work_attempts a
        LEFT JOIN exodus_execution_bindings b ON b.binding_id = a.binding_id
        LEFT JOIN exodus_runs r ON r.run_id = a.run_id
        WHERE a.run_id IN ${sql.in(distinctRunIds)}
      `;
    const executionRefsByRunId = collectLocalAttemptExecutionRefs(attemptRows);
    if (distinctRunIds.length > 0) {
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
      notices,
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
    readonly readNotices: () => Effect.Effect<
      Pick<PhysicalResourceAdmissionProjectionSnapshot, "epoch" | "hostResources" | "notices"> & {
        readonly retainedFromAt?: DateTime.Utc;
      },
      InternalFault
    >;
    readonly readMemoryHistory: () => Effect.Effect<
      ReadonlyArray<HostResourcesSnapshot>,
      InternalFault
    >;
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

  const readNotices = Effect.fn("PhysicalResourceProjection.readNotices")(function* () {
    const admissionSnap = yield* SubscriptionRef.get(admission.snapshot);
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const { notices, retainedFromAt } = yield* readHostNoticesInTx(admissionSnap, nowMs).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      NodeSqliteClient.readOnly,
    );
    return {
      epoch: admissionSnap.epoch,
      hostResources: yield* hostResources.read,
      retainedFromAt,
      notices: notices.map(({ runId: _runId, ...notice }) => notice),
    };
  }, Effect.catch(asFault));
  const readMemoryHistory = () =>
    hostResources.perception?.observeMemory ?? Effect.fail(internalFault);

  const projectSnapshot = Effect.fn("PhysicalResourceProjection.readSnapshot")(function* (
    admissionSnap: AdmissionSnapshot,
  ) {
    const [hostSnap, nowDate] = yield* Effect.all([hostResources.read, DateTime.now]);
    const nowMs = DateTime.toEpochMillis(nowDate);
    const facts = yield* sql
      .withTransaction(readProjectionFactsInTx(admissionSnap, nowMs))
      .pipe(Effect.provideService(SqlClient.SqlClient, sql), NodeSqliteClient.readOnly);

    return buildAdmissionProjectionSnapshot({
      admission: admissionSnap,
      hostResources: hostSnap,
      updatedAtMs: nowMs,
      ...facts,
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

  return PhysicalResourceProjection.of({
    readNotices,
    readMemoryHistory,
    readSnapshot,
    subscribeSnapshot,
  });
});

export const layer = Layer.effect(PhysicalResourceProjection, make);
