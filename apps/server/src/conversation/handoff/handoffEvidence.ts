import type { RunId, BindingId, ConversationId } from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId, type ExecutionSnapshot } from "@exodus/contracts/execution";
import {
  HandoffExcludedSource,
  HandoffId,
  type HandoffEvidence,
  type HandoffReason,
} from "@exodus/contracts/conversation";
import { SourceRef, SourceRevisionRef } from "@exodus/contracts/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { readHandoffEvidenceByBinding } from "../chapter/chapterStore.ts";
import { readContextEvidence } from "../../execution/context/contextEvidence.ts";
import type { HandoffSelection } from "./handoffSelection.ts";

const pinnedFields = { ...SourceRevisionRef.fields, digest: SourceRef.fields.digest };
const StoredPlan = Schema.Struct({
  constituentSources: Schema.Array(Schema.Struct(pinnedFields)),
  references: Schema.Array(
    Schema.Struct({
      ...pinnedFields,
      category: Schema.Literals(["handoff_exchange", "explicit_reference"]),
    }),
  ),
  initialExclusions: Schema.Array(HandoffExcludedSource),
  initialSummaryDroppedReason: Schema.NullOr(Schema.String),
  priorAdmissions: Schema.Array(ExecutionSnapshotId),
});
type StoredPlan = typeof StoredPlan.Type;

const decodePlan = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ plan: Schema.optionalKey(StoredPlan) }))),
);

const MAX_EMPTY_HANDOFF_PLANS = 512;
const emptyHandoffPlans = new Map<HandoffId, StoredPlan>();

function rememberEmptyHandoffPlan(handoffId: HandoffId, plan: StoredPlan): void {
  emptyHandoffPlans.delete(handoffId);
  emptyHandoffPlans.set(handoffId, plan);
  while (emptyHandoffPlans.size > MAX_EMPTY_HANDOFF_PLANS) {
    const oldest = emptyHandoffPlans.keys().next().value;
    if (oldest === undefined) break;
    emptyHandoffPlans.delete(oldest);
  }
}

export const readHandoffConstituentsById = Effect.fn("SegmentHandoff.readConstituentsById")(
  function* (handoffId: HandoffId) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      readonly included: string;
      readonly excluded: string;
      readonly droppedMixedSummary: number;
    }>`
      SELECT included_sources_json AS included, excluded_sources_json AS excluded,
             dropped_mixed_summary AS droppedMixedSummary
      FROM exodus_handoff_evidence
      WHERE handoff_id = ${handoffId}
      LIMIT 1
    `;
    if (row === undefined) return undefined;
    const plan =
      Option.getOrUndefined(decodePlan(row.included))?.[0]?.plan ??
      Option.getOrUndefined(decodePlan(row.excluded))?.[0]?.plan ??
      emptyHandoffPlans.get(handoffId);
    return {
      droppedMixedSummary: row.droppedMixedSummary !== 0,
      constituentSources: plan?.constituentSources ?? [],
    };
  },
);

// Public evidence decodes the source fields. The retained plan pins what a retry must recheck.
function encodeEvidence<T extends SourceRevisionRef | HandoffExcludedSource>(
  sources: ReadonlyArray<T>,
  plan?: StoredPlan,
): string {
  return JSON.stringify(
    sources.map((source, index) =>
      index === 0 && plan !== undefined ? { ...source, plan } : source,
    ),
  );
}

export const persistHandoffIntentInTx = Effect.fn("SegmentHandoff.persistIntent")(
  function* (input: {
    readonly conversationId: ConversationId;
    readonly sourceBindingId: BindingId | null;
    readonly targetBindingId: BindingId;
    readonly reason: HandoffReason;
    readonly selection: HandoffSelection;
    readonly now: string;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const handoffId = HandoffId.make(`handoff-${uuidV4Unsafe()}`);
    const { selection } = input;
    const admissions = yield* sql<{ readonly snapshotId: ExecutionSnapshotId }>`
      SELECT s.snapshot_id AS snapshotId FROM exodus_execution_snapshots AS s
      LEFT JOIN exodus_runs AS r ON r.run_id = s.run_id
      WHERE s.binding_id = ${input.targetBindingId}
        AND (r.status IS NULL OR r.status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
          OR json_extract(s.snapshot_json, '$.createdAt') >= ${input.now})
    `;
    const plannedSources = [...selection.plan.constituentSources, ...selection.plan.references].map(
      ({ sourceId, revision }) => ({ sourceId, revision }),
    );
    const storedPlan: StoredPlan = {
      ...selection.plan,
      initialExclusions: selection.excluded,
      initialSummaryDroppedReason: selection.summaryDroppedReason,
      priorAdmissions: admissions.map(({ snapshotId }) => snapshotId),
    };
    yield* sql`
    INSERT INTO exodus_handoff_evidence (
      handoff_id, conversation_id, source_binding_id, target_binding_id, reason, compaction_id,
      included_sources_json, excluded_sources_json, dropped_mixed_summary, summary_dropped_reason,
      created_at
    ) VALUES (
      ${handoffId}, ${input.conversationId}, ${input.sourceBindingId}, ${input.targetBindingId},
      ${input.reason}, ${selection.compaction?.compactionId ?? null},
      ${encodeEvidence(plannedSources, storedPlan)},
      ${encodeEvidence(selection.excluded, plannedSources.length === 0 ? storedPlan : undefined)},
      ${selection.summaryDroppedReason === null ? 0 : 1}, ${selection.summaryDroppedReason},
      ${input.now}
    )
  `;
    if (plannedSources.length === 0 && selection.excluded.length === 0) {
      rememberEmptyHandoffPlan(handoffId, storedPlan);
    }
    return handoffId;
  },
);

export const readHandoffIntents = Effect.fn("SegmentHandoff.readIntents")(function* (
  bindingId: BindingId,
  runId: RunId,
  admission: Pick<ExecutionSnapshot, "snapshotId" | "createdAt">,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly handoffId: HandoffId;
    readonly included: string;
    readonly excluded: string;
  }>`
    SELECT handoff_id AS handoffId, included_sources_json AS included, excluded_sources_json AS excluded
    FROM exodus_handoff_evidence WHERE target_binding_id = ${bindingId}
      AND (target_run_id IS NULL OR target_run_id = ${runId})
  `;
  if (rows.length === 0) return [];
  const evidence = yield* readHandoffEvidenceByBinding(sql, bindingId);
  const plans = new Map(
    rows.map(({ handoffId, included, excluded }) => [
      handoffId,
      Option.getOrUndefined(decodePlan(included))?.[0]?.plan ??
        Option.getOrUndefined(decodePlan(excluded))?.[0]?.plan ??
        emptyHandoffPlans.get(handoffId),
    ]),
  );
  return evidence
    .flatMap((record) => {
      if (!plans.has(record.handoffId)) return [];
      const plan = plans.get(record.handoffId);
      // Native queue creation can lag Main admission. Work already admitted at the switch
      // must stay on its original input even when it begins after the switch.
      const admittedAfterSwitch =
        admission.createdAt >= record.createdAt &&
        !plan?.priorAdmissions.includes(admission.snapshotId);
      return admittedAfterSwitch || record.targetRunId === runId ? [{ record, plan }] : [];
    })
    .reverse();
});

export interface PreparedHandoff {
  readonly record: HandoffEvidence;
  readonly plan: StoredPlan | undefined;
  readonly excluded: ReadonlyArray<HandoffExcludedSource>;
  readonly summaryDroppedReason: string | null;
}

export const hasUnsafeHandoffReplay = Effect.fn("SegmentHandoff.hasUnsafeReplay")(function* (
  bindingId: BindingId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [unsafe] = yield* sql`
    SELECT 1 FROM exodus_handoff_evidence AS h
    LEFT JOIN exodus_compaction_records AS c ON c.compaction_id = h.compaction_id
    LEFT JOIN exodus_execution_bindings AS compaction_origin ON compaction_origin.binding_id = c.binding_id
    LEFT JOIN exodus_execution_bindings AS source_origin ON source_origin.binding_id = h.source_binding_id
    WHERE h.target_binding_id = ${bindingId} AND h.target_run_id IS NOT NULL
      AND (
        (h.compaction_id IS NOT NULL AND h.dropped_mixed_summary = 0 AND (
          compaction_origin.binding_id IS NULL OR compaction_origin.status = 'invalidated'
        ))
        OR (h.source_binding_id IS NOT NULL AND h.included_sources_json <> '[]' AND source_origin.status = 'invalidated')
        OR EXISTS (
          SELECT 1 FROM json_each(h.included_sources_json) AS included
          LEFT JOIN exodus_source_refs AS s ON s.source_id = json_extract(included.value, '$.sourceId')
          LEFT JOIN exodus_execution_bindings AS origin
            ON s.native_kind = 'thread_message'
            AND (s.author_kind = 'bot' OR (h.compaction_id IS NOT NULL AND h.dropped_mixed_summary = 0))
            AND origin.thread_id = s.native_scope_id
          WHERE s.source_id IS NULL OR s.deleted_at IS NOT NULL
            OR s.revision <> json_extract(included.value, '$.revision')
            OR origin.status = 'invalidated'
        )
      )
    LIMIT 1
  `;
  return unsafe !== undefined;
});

export const reserveHandoffDelivery = Effect.fn("SegmentHandoff.reserveDelivery")(function* (
  bindingId: BindingId,
  runId: RunId,
  assemblyId: string,
  handoffs: ReadonlyArray<PreparedHandoff>,
) {
  const sql = yield* SqlClient.SqlClient;
  const preflight = Effect.gen(function* () {
    const [binding] = yield* sql`
      SELECT 1 FROM exodus_execution_bindings WHERE binding_id = ${bindingId} AND status = 'valid'
    `;
    return binding !== undefined && !(yield* hasUnsafeHandoffReplay(bindingId));
  });
  if (handoffs.length === 0) return yield* preflight;
  const evidence = (yield* readContextEvidence(runId)).find(
    (item) => item.assemblyId === assemblyId,
  );
  if (evidence === undefined || evidence.status === "rejected") return false;
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        if (!(yield* preflight)) return false;
        for (const handoff of handoffs) {
          const { handoffId } = handoff.record;
          const included = evidence.selectedSources
            .filter((source) => source.handoffId === handoffId)
            .map(({ sourceId, revision }) => ({ sourceId, revision }));
          const excluded = evidence.excludedMaterials.filter(
            (item) => item.handoffId === handoffId,
          );
          const summaryDroppedReason =
            excluded.find((item) => item.mixedSummary)?.reason ?? handoff.summaryDroppedReason;
          const excludedSources = [
            ...handoff.excluded,
            ...excluded.flatMap((item) =>
              "sourceId" in item
                ? [
                    {
                      source: { sourceId: item.sourceId, revision: item.revision },
                      reason: item.reason,
                    },
                  ]
                : [],
            ),
          ];
          // The initial plan remains available to reauthorize when this same run is retried.
          const [reserved] = yield* sql`
      UPDATE exodus_handoff_evidence SET target_run_id = ${runId},
        included_sources_json = ${encodeEvidence(included, handoff.plan)},
        excluded_sources_json = ${encodeEvidence(excludedSources, included.length === 0 ? handoff.plan : undefined)},
        dropped_mixed_summary = ${summaryDroppedReason === null ? 0 : 1},
        summary_dropped_reason = ${summaryDroppedReason}
      WHERE handoff_id = ${handoffId} AND (target_run_id IS NULL OR target_run_id = ${runId})
      RETURNING handoff_id
    `;
          if (reserved === undefined) return yield* Effect.fail("reservation_conflict" as const);
          if (included.length === 0 && excludedSources.length === 0 && handoff.plan !== undefined) {
            rememberEmptyHandoffPlan(handoffId, handoff.plan);
          }
        }
        return (yield* preflight) ? true : yield* Effect.fail("reservation_conflict" as const);
      }),
    )
    .pipe(
      Effect.catchIf(
        (error) => error === "reservation_conflict",
        () => Effect.succeed(false),
      ),
    );
});

export const settleHandoffDelivery = Effect.fn("SegmentHandoff.settleDelivery")(function* (
  runId: RunId,
  handoffs: ReadonlyArray<PreparedHandoff>,
) {
  if (handoffs.length === 0) return;
  const sql = yield* SqlClient.SqlClient;
  const deliveredAt = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    UPDATE exodus_handoff_evidence SET delivered_at = COALESCE(delivered_at, ${deliveredAt})
    WHERE target_run_id = ${runId} AND handoff_id IN ${sql.in(handoffs.map(({ record }) => record.handoffId))}
  `;
  for (const { record } of handoffs) {
    emptyHandoffPlans.delete(record.handoffId);
  }
});
