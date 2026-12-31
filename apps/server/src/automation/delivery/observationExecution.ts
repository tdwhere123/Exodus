import {
  ConversationId,
  EventId,
  NonNegativeInt,
  ObservationDeliveryId,
  ObservationEventId,
  RequestId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import { PhysicalResourceOperationalNoticeKind } from "@exodus/contracts/host";
import { SourceRevisionRef } from "@exodus/contracts/source";
import {
  SealedObservationAction,
  ThinObservationWakeHeader,
  type ObservationDelivery,
} from "@exodus/contracts/observation";
import { StartWorkerResult } from "@exodus/contracts/work";
import type { CommandError } from "@exodus/contracts/protocol/command";
import type { ObservationFactRecord } from "@exodus/observation-core/feed";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  type ObservationCoverageInterval,
} from "@exodus/observation-core/source";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import * as DomainEvents from "../../platform/sqlite/DomainEvents.ts";
import type { DocumentExecutor } from "../../observation/documentExtensions.ts";
import { ObservationExecutionDueHint } from "../../platform/clock/SchedulerDueHints.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import type { WorkService } from "../../work/item/workService.ts";
import { reconcileDeterministicWorkflowReportsInTx } from "./automationReportDelivery.ts";
import {
  decodeBucket,
  encodeBucket,
  monotonicNow,
  readClaim,
  refused,
  type ObservationClaim,
  type ObservationClaimRefusal,
} from "./observationClaim.ts";
import {
  AuthorizedObservationWorkflow,
  WORKFLOW_ADMISSION_DENIED,
  type WorkflowStartPort,
} from "../../observation/fact-sink/workflowAdmissionPort.ts";
import {
  appendObservationDeliveryInTx,
  listObservationRulesInTx,
  notifyObservationCommitted,
  ObservationProcessGeneration,
  recordDeliveryInTx,
} from "../../observation/truth/observationStore.ts";

const denied = WORKFLOW_ADMISSION_DENIED;
const decodeWorkerStart = Schema.decodeUnknownOption(StartWorkerResult);
const encodeWindowKeys = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.String, Schema.Number, Schema.Number]))),
);
const validTitle = Schema.is(ThinObservationWakeHeader.fields.summaryTitle);
const encodeObservationWake = Schema.encodeEffect(Schema.fromJsonString(ThinObservationWakeHeader));
const encodeSourceRef = Schema.encodeEffect(Schema.fromJsonString(SourceRevisionRef));
const encodeSourceRefs = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(SourceRevisionRef)),
);
const encodeEventIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(ObservationEventId)));
const SealedDeliveryAction = Schema.StructWithRest(
  Schema.Struct({
    ...SealedObservationAction.fields,
    reportTargetConversationId: Schema.NullOr(ConversationId),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
const encodeSealedAction = Schema.encodeEffect(Schema.fromJsonString(SealedDeliveryAction));

function admissionRefusal(error: CommandError): ObservationClaimRefusal {
  switch (error._tag) {
    case "permission_denied":
    case "target_invalidated":
    case "version_conflict":
      return refused("denied_auth", "Worker authorization changed before admission");
    case "internal_fault":
    case "unknown_outcome":
      return refused("unknown", "Worker admission outcome is unsettled");
    default:
      return refused("failed", `Worker admission failed (${error._tag})`);
  }
}

const isHostNotice = Schema.is(Schema.Struct({ kind: PhysicalResourceOperationalNoticeKind }));

export const queueObservationExecutionInTx = Effect.fn("ObservationExecution.queue")(function* (
  event: ObservationFactRecord,
  factSequence: number,
  group: string,
  factOfflineBatch?: string,
  expiresAt?: number,
  defaultWindowMs = 0,
  awaitingCoverage = false,
) {
  const sql = yield* SqlClient.SqlClient;
  const generation = yield* ObservationProcessGeneration;
  const rules = yield* listObservationRulesInTx(event.subscriptionId);
  const now = monotonicNow();
  const retainedNotice =
    event.sourceKind === BUILTIN_OBSERVATION_SOURCE_KINDS.hostPerception &&
    isHostNotice(event.payload);
  let queued = false;
  for (const rule of rules) {
    if (rule.status !== "active" && rule.status !== "paused") continue;
    if (rule.createdAt > event.receivedAt) continue;
    if (rule.resumeAfterSequence !== null && factSequence <= rule.resumeAfterSequence) continue;
    const channel =
      rule.executorKind === "deterministic_workflow"
        ? "deterministic_execution"
        : "worker_execution";
    // A shared host snapshot can span one rule's pause. Its commit sequence
    // cannot distinguish retained notices from live ones in the same poll.
    const offlineBatch =
      factOfflineBatch ??
      (retainedNotice && event.occurredAt <= rule.updatedAt ? `host:${rule.updatedAt}` : undefined);
    const offline = offlineBatch !== undefined;
    const bucketGroup = offlineBatch ?? (rule.coalesceWindowMs > 0 ? "rule" : group);
    const status =
      rule.status === "paused"
        ? "withheld_rule_paused"
        : offline && !rule.offlineCatchupEnabled
          ? "suppressed_offline"
          : "pending";
    // An admission delay changes eligibility, not the reviewed collection window.
    const [existing] =
      status !== "pending"
        ? []
        : yield* sql<{
            deliveryId: string;
            coalesceKey: string;
          }>`
      SELECT delivery_id AS deliveryId, coalesce_key AS coalesceKey FROM exodus_observation_deliveries
      WHERE rule_id = ${rule.ruleId} AND rule_version = ${rule.version} AND channel = ${channel}
        AND status = 'pending'
        AND (${Number(awaitingCoverage)} = 1 OR (timing_generation = ${generation} AND due_mono_ms > ${now}))
        AND CASE WHEN json_valid(coalesce_key) THEN
          json_extract(coalesce_key, '$.group') = ${bucketGroup}
          AND json_extract(coalesce_key, '$.admissionDelayed') IS NOT 1
          AND json_extract(coalesce_key, '$.offline') = ${Number(offline)}
          AND COALESCE(json_extract(coalesce_key, '$.awaitingCoverage'), 0) = ${Number(awaitingCoverage)}
        END
      ORDER BY due_mono_ms, delivery_id LIMIT 1
    `;
    const found = existing === undefined ? Option.none() : decodeBucket(existing.coalesceKey);
    if (Option.isSome(found) && existing !== undefined) {
      const bucket = found.value;
      if (Object.hasOwn(bucket.expiries, event.eventId)) continue;
      const coalesceKey = yield* encodeBucket({
        ...bucket,
        expiries: { ...bucket.expiries, [event.eventId]: expiresAt ?? null },
      });
      const sourceRef = yield* encodeSourceRef(event.sourceRef);
      yield* sql`
        UPDATE exodus_observation_deliveries
        SET event_ids_json = json_insert(event_ids_json, '$[#]', ${event.eventId}),
            source_refs_json = json_insert(source_refs_json, '$[#]', json(${sourceRef})),
            coalesce_key = ${coalesceKey}, updated_at = ${event.receivedAt}
        WHERE delivery_id = ${existing.deliveryId} AND status = 'pending'
      `;
      yield* appendObservationDeliveryInTx(existing.deliveryId);
      queued = true;
      continue;
    }
    const deliveryId = ObservationDeliveryId.make(uuidV4Unsafe());
    const window = rule.coalesceWindowMs || defaultWindowMs;
    const inserted = yield* recordDeliveryInTx({
      deliveryId,
      subscriptionId: event.subscriptionId,
      ruleId: rule.ruleId,
      ruleVersion: rule.version,
      grantId: rule.grantId,
      grantRevision: rule.grantRevision,
      channel,
      coalesceKey: yield* encodeBucket({
        id: deliveryId,
        group: bucketGroup,
        offline,
        ...(awaitingCoverage && status === "pending" ? { awaitingCoverage: true } : {}),
        expiries: { [event.eventId]: expiresAt ?? null },
      }),
      eventIds: [event.eventId],
      sourceRefs: [event.sourceRef],
      timingGeneration: generation,
      dueMonoMs: NonNegativeInt.make(
        now + (offlineBatch === undefined ? window : Math.max(5_000, window)),
      ),
      claimGeneration: null,
      claimedMonoMs: null,
      sealedAction: null,
      status,
      executionRef: null,
      reason:
        status === "withheld_rule_paused"
          ? "The Automation rule is paused"
          : status === "suppressed_offline"
            ? "Offline catch-up is disabled"
            : null,
      createdAt: event.receivedAt,
      updatedAt: event.receivedAt,
    });
    if (inserted) queued = true;
  }
  return queued;
});

// The terminal interval follows all facts, including when the last IMAP page
// is empty. A newer collector cursor alone cannot prove the feed consumed them.
export const finishOfflineWindowsInTx = Effect.fn("ObservationExecution.finishOfflineWindows")(
  function* (intervals: ReadonlyArray<ObservationCoverageInterval>) {
    if (intervals.length === 0) return false;
    const sql = yield* SqlClient.SqlClient;
    const keys = intervals.map(
      ({ subscriptionId, cursorVersion, intervalOrdinal }) =>
        [subscriptionId, cursorVersion, intervalOrdinal] as const,
    );
    const changed = yield* sql<{ deliveryId: string }>`
    WITH ends AS (
      SELECT i.subscription_id, i.created_at,
        json_extract(i.coverage_details_json, '$.offlineWindowEnd.batch') AS batch,
        json_extract(i.coverage_details_json, '$.offlineWindowEnd.state') AS state
      FROM json_each(${yield* encodeWindowKeys(keys).pipe(Effect.orDie)}) k
      JOIN exodus_observation_coverage_intervals i
        ON i.subscription_id = k.value ->> 0 AND i.cursor_version = k.value ->> 1
          AND i.interval_ordinal = k.value ->> 2
      WHERE json_type(i.coverage_details_json, '$.offlineWindowEnd') = 'object'
    )
    UPDATE exodus_observation_deliveries AS d
    SET coalesce_key = json_remove(d.coalesce_key, '$.awaitingCoverage'),
        updated_at = ends.created_at,
        status = CASE WHEN ends.state = 'invalidated' THEN 'suppressed_offline' ELSE d.status END,
        reason = CASE WHEN ends.state = 'invalidated' THEN 'Offline window invalidated' ELSE d.reason END
    FROM ends
    WHERE d.subscription_id = ends.subscription_id AND d.status = 'pending'
      AND ends.state IN ('closed', 'invalidated')
      AND CASE WHEN json_valid(d.coalesce_key) THEN
        json_extract(d.coalesce_key, '$.awaitingCoverage') = 1
        AND json_extract(d.coalesce_key, '$.group') = ends.batch
      END
    RETURNING delivery_id AS deliveryId
  `;
    if (!changed.length) return false;
    for (const row of changed) yield* appendObservationDeliveryInTx(row.deliveryId);
    const hint = yield* ObservationExecutionDueHint;
    if (hint !== undefined) yield* sql.afterCommit(hint.invalidate);
    return true;
  },
);

const sameClaim = (prepared: ObservationClaim, live: ObservationClaim) =>
  canonicalJsonDigest(live.sealedAction) === canonicalJsonDigest(prepared.sealedAction);

// Like the WorkService preparation-race sentinel, this aborts admission
// before any effect is accepted. It is never a stored business error.
const workerAdmissionDeferred = Symbol("ObservationWorkerAdmissionDeferred");

const claimInTx = Effect.fn("ObservationExecution.claim")(function* (
  prepared: ObservationClaim,
  executionRef: string,
  unwindDeferredWorker = false,
) {
  const sql = yield* SqlClient.SqlClient;
  const generation = yield* ObservationProcessGeneration;
  const live = yield* readClaim(prepared.delivery.deliveryId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(denied) }),
  );
  if (unwindDeferredWorker && live?.kind === "refused" && live.status === "pending")
    return yield* Effect.die(workerAdmissionDeferred);
  if (live?.kind !== "ready" || !sameClaim(prepared, live)) return yield* Effect.fail(denied);
  const fields = live.sealedAction;
  const [sealed, eventIds, sourceRefs] = yield* Effect.all([
    encodeSealedAction(fields),
    encodeEventIds(fields.members.map((member) => member.eventId)),
    encodeSourceRefs(fields.members.map((member) => member.sourceRef)),
  ]).pipe(Effect.mapError(() => denied));
  const now = DateTime.formatIso(yield* DateTime.now);
  const [claimed] = yield* sql`
    UPDATE exodus_observation_deliveries
    SET status = 'admitted', execution_ref = ${executionRef}, reason = NULL,
      claim_generation = ${generation}, claimed_mono_ms = ${monotonicNow()}, claimed_at = ${now},
      sealed_action_json = ${sealed},
      event_ids_json = ${eventIds},
      source_refs_json = ${sourceRefs},
      updated_at = ${now}
    WHERE delivery_id = ${prepared.delivery.deliveryId} AND status = 'pending'
    RETURNING delivery_id
  `;
  if (claimed === undefined) return yield* Effect.fail(denied);
  yield* appendObservationDeliveryInTx(prepared.delivery.deliveryId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(denied) }),
  );
  return {
    automationGrant: {
      grantId: live.target.grant.grantId,
      grantRevision: live.target.grant.revision,
      actionVersion: live.rule.version,
      causalRootId: fields.causalRootId,
      causalParentId: fields.causalParentId,
      causalDepth: fields.causalDepth,
      runtimeCeiling: live.target.grant.ceiling.runtimeCeiling,
    },
    runtimeCeiling: live.target.grant.ceiling.runtimeCeiling,
    disclosures: fields.disclosures,
  };
});

const settleDelivery = Effect.fn("ObservationExecution.settle")(function* (
  deliveryId: string,
  status: ObservationDelivery["status"],
  reason: string | null,
  executionRef: string | null = null,
) {
  // Quota deferral already persisted its due time and pending projection atomically.
  if (status === "pending") return;
  const sql = yield* SqlClient.SqlClient;
  const updated = yield* sql.withTransaction(
    Effect.gen(function* () {
      const [row] = yield* sql`
      UPDATE exodus_observation_deliveries
      SET status = ${status}, reason = ${reason}, execution_ref = ${executionRef},
        updated_at = ${DateTime.formatIso(yield* DateTime.now)}
      WHERE delivery_id = ${deliveryId}
        AND (status = 'pending' OR (status = 'unknown' AND ${status} = 'admitted'))
      RETURNING delivery_id
    `;
      if (row !== undefined) yield* appendObservationDeliveryInTx(deliveryId);
      return row !== undefined;
    }),
  );
  if (updated) yield* notifyObservationCommitted;
});

export class ObservationExecutionAdmission extends Context.Reference<{
  readonly documents?: DocumentExecutor["Service"];
  readonly work?: Pick<WorkService["Service"], "startWorker">;
  readonly workflows?: WorkflowStartPort;
}>("@exodus/server/automation/delivery/observationExecution/ObservationExecutionAdmission", {
  defaultValue: () => ({}),
}) {}

const reconcileWorkflowReports = Effect.fn("ObservationExecution.reconcileWorkflowReports")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const result = yield* sql.withTransaction(
      Effect.gen(function* () {
        const result = yield* reconcileDeterministicWorkflowReportsInTx();
        const { changes } = result;
        if (changes.length === 0) return result;
        const occurredAt = DateTime.formatIso(yield* DateTime.now);
        yield* DomainEvents.append(
          sql,
          changes.map((change) => ({
            eventId: EventId.make(uuidV4Unsafe()),
            requestId: null,
            occurredAt,
            change,
          })),
        );
        return result;
      }),
    );
    if (result.changes.length > 0) yield* notifyObservationCommitted;
    return result.needsFollowUp;
  },
);

const dispatchWorkflow = Effect.fn("ObservationExecution.dispatchWorkflow")(function* (
  workflows: WorkflowStartPort,
  deliveryId: string,
  prepared: ObservationClaim,
) {
  const { rule } = prepared;
  const version = rule.action.workflowVersion;
  if (rule.workflowName === null || version === undefined) return;
  const sql = yield* SqlClient.SqlClient;
  const key = `observation:${deliveryId}`;
  yield* workflows
    .start(rule.workflowName, rule.action.params, {
      version,
      idempotencyKey: key,
    })
    .pipe(
      Effect.provideService(AuthorizedObservationWorkflow, {
        subscriptionId: rule.subscriptionId,
        scheduledAt: prepared.header.occurredAt,
        name: rule.workflowName,
        version,
        assigned: { botId: prepared.target.botId, projectId: prepared.target.projectId },
        ...(rule.action.workflowPlanDigest === undefined
          ? {}
          : { workflowPlanDigest: rule.action.workflowPlanDigest }),
        ...(rule.action.remoteReadPin === undefined
          ? {}
          : {
              remoteReadAdmission: {
                pin: rule.action.remoteReadPin,
                deliveryId: prepared.delivery.deliveryId,
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                subscriptionId: rule.subscriptionId,
                grantId: prepared.target.grant.grantId,
                grantRevision: prepared.target.grant.revision,
              },
            }),
        key,
        claimInTx: (runId) => claimInTx(prepared, runId).pipe(Effect.asVoid),
      }),
      Effect.tap(() => notifyObservationCommitted),
      Effect.tap(() => reconcileWorkflowReports()),
      Effect.catch((error) =>
        Effect.gen(function* () {
          const current = yield* sql.withTransaction(readClaim(deliveryId));
          if (current?.kind === "refused")
            yield* settleDelivery(deliveryId, current.status, current.reason);
          else if (current?.kind === "ready" && !sameClaim(prepared, current))
            yield* settleDelivery(
              deliveryId,
              "denied_auth",
              "The authorized action changed before admission",
            );
          else if (current?.kind === "ready")
            yield* settleDelivery(
              deliveryId,
              "failed",
              "The configured workflow did not accept the occurrence",
            );
          yield* Effect.logWarning("Observation workflow start was not confirmed", error);
        }),
      ),
    );
});

function eventCompletionCondition(mode: ObservationClaim["rule"]["action"]["eventHandling"]) {
  const tools =
    "Use exodus_events_search without filters to page through this claim in order and exodus_events_read for revision-bound bodies.";
  const requirement =
    mode === "each"
      ? "Read every page of every claimed event and account for each in your report. A search hit's resumeCursor is absent before reading, a continuation string while reading, or null when read. Report omissions as unfinished."
      : mode === "latest"
        ? "Read all pages of the final claimed event and report its state in work-result. The host rechecks the target against the local ledger at completion."
        : "Report the relevant observation results. Read events as needed. The wake header may omit references.";
  return `${requirement} ${tools}`;
}

const prepareWorkerSummary = Effect.fn("ObservationExecution.prepareWorkerSummary")(function* (
  deliveryId: string,
  header: ObservationClaim["header"],
  program: ObservationClaim["program"],
  documents: DocumentExecutor["Service"] | undefined,
) {
  let summaryTitle = header.summaryTitle;
  if (program) {
    const reply = documents
      ? yield* documents
          .execute({ operation: "run", json: program, text: summaryTitle })
          .pipe(
            Effect.catch((error) =>
              Effect.succeed(error.reason === "busy" ? ("busy" as const) : null),
            ),
          )
      : null;
    // A concurrent drain may already be processing this pending delivery.
    if (reply === "busy") return;
    if (reply?._tag !== "run" || !validTitle(reply.text)) {
      yield* settleDelivery(
        deliveryId,
        "failed",
        "The document extension could not produce a valid event title",
      );
      return;
    }
    summaryTitle = reply.text;
  }
  return summaryTitle;
});

const dispatchWorker = Effect.fn("ObservationExecution.dispatchWorker")(function* (
  work: Pick<WorkService["Service"], "startWorker">,
  deliveryId: string,
  prepared: ObservationClaim,
  documents: DocumentExecutor["Service"] | undefined,
) {
  const { rule, target, header, program, delivery } = prepared;
  if (rule.action.audience.kind === "restricted_work") {
    yield* settleDelivery(
      deliveryId,
      "denied_auth",
      "Worker automation does not support restricted_work audience",
    );
    return;
  }
  const ceiling = target.grant.ceiling.runtimeCeiling;
  if (
    ceiling.maxExecutionMs !== undefined ||
    ceiling.maxMemoryBytes !== undefined ||
    ceiling.allowNetwork === false
  ) {
    yield* settleDelivery(
      deliveryId,
      "denied_auth",
      "The Worker runtime cannot enforce the granted ceiling",
    );
    return;
  }
  const summaryTitle = yield* prepareWorkerSummary(deliveryId, header, program, documents);
  if (summaryTitle === undefined) return;
  const prompt = yield* encodeObservationWake({ ...header, summaryTitle });
  const initiator = { kind: "automation", deliveryId: delivery.deliveryId } as const;
  const instruction = rule.action.params["prompt"];
  const receipt = yield* work
    .startWorker(
      {
        requestId: RequestId.make(`observation:${deliveryId}`),
        payload: {
          origin: {
            conversationId: null,
            bindingId: null,
            messageId: null,
            initiator,
            audience: rule.action.audience,
          },
          responsibleBotId: target.botId,
          projectId: target.projectId,
          goal: rule.action.subject,
          completionCondition: eventCompletionCondition(rule.action.eventHandling),
          prompt:
            typeof instruction === "string" && instruction.trim() !== ""
              ? `${instruction}\n\n${prompt}`
              : prompt,
          explicitSources: prepared.refs.map((member) => member.sourceRef),
          allowedToolIds: rule.action.toolIds,
          allowedSkillIds: rule.action.allowedSkillIds ?? [],
          ...(rule.action.externalMcp ? { externalMcp: rule.action.externalMcp } : {}),
        },
      },
      {
        ...initiator,
        ...(rule.action.matterId === undefined ? {} : { matterId: rule.action.matterId }),
        authorize: (attemptId) => claimInTx(prepared, attemptId, true),
      },
    )
    .pipe(
      Effect.result,
      Effect.catchDefect((defect) =>
        defect === workerAdmissionDeferred
          ? Effect.succeed({ _tag: "AdmissionDeferred" as const })
          : Effect.die(defect),
      ),
    );
  if (receipt._tag === "AdmissionDeferred") {
    // The admission transaction (including its provisional wait update) was
    // rolled back, so there is no accepted Work, dispatch or terminal receipt.
    // Re-read in a separate transaction and persist a genuine wait if it is
    // still needed. A later wake uses the same immutable request identity.
    const sql = yield* SqlClient.SqlClient;
    const current = yield* sql.withTransaction(readClaim(deliveryId));
    if (current?.kind === "refused")
      yield* settleDelivery(deliveryId, current.status, current.reason);
    return;
  }
  if (receipt._tag === "Failure") {
    const refusal = admissionRefusal(receipt.failure);
    yield* settleDelivery(deliveryId, refusal.status, refusal.reason);
    return;
  }
  const { outcome } = receipt.success;
  const started = outcome.kind === "success" ? decodeWorkerStart(outcome.value) : Option.none();
  if (Option.isNone(started)) {
    // A returned Worker receipt is durable. An ordinary preflight delay before
    // requesting admission is retryable; a recorded rejection under this
    // delivery's immutable request key is not. Re-reading policy cannot turn
    // that receipt into a fresh request, particularly after an unknown outcome.
    const settled =
      outcome.kind === "error"
        ? admissionRefusal(outcome.error)
        : typeof outcome.value === "object" &&
            outcome.value !== null &&
            "kind" in outcome.value &&
            outcome.value.kind === "project_grant_required"
          ? refused("denied_auth", "The Worker project grant is unavailable")
          : refused("unknown", "The Worker admission receipt is unreadable");
    yield* settleDelivery(
      deliveryId,
      settled.status,
      settled.status === "unknown"
        ? settled.reason
        : settled.reason + "; the recorded admission refusal is final for this occurrence",
    );
    return;
  }
  yield* notifyObservationCommitted;
  return started.value.childThreadId;
});

const inFlightDeliveriesBySql = new WeakMap<
  object,
  Map<string, Deferred.Deferred<ThreadId | undefined>>
>();

function getInFlightDeliveries(
  sql: SqlClient.SqlClient,
): Map<string, Deferred.Deferred<ThreadId | undefined>> {
  let map = inFlightDeliveriesBySql.get(sql);
  if (map === undefined) {
    map = new Map<string, Deferred.Deferred<ThreadId | undefined>>();
    inFlightDeliveriesBySql.set(sql, map);
  }
  return map;
}

const drainSettlementWaiters = Effect.fn("ObservationExecution.drainSettlementWaiters")(function* <
  R,
>(
  sql: SqlClient.SqlClient,
  generation: string,
  readyWindow: Statement.Fragment,
  supported: Statement.Fragment,
  due: ReadonlyArray<{ deliveryId: string }>,
  dispatchPending: (row: { deliveryId: string }) => Effect.Effect<unknown, never, R>,
) {
  type WaitRow = { deliveryId: string; createdAt: string };
  let after: WaitRow | undefined;
  const alreadyChecked = new Set(due.map(({ deliveryId }) => deliveryId));
  while (true) {
    const page: ReadonlyArray<WaitRow> = yield* sql<WaitRow>`
      SELECT delivery_id AS deliveryId, created_at AS createdAt
      FROM exodus_observation_deliveries
      WHERE status = 'pending' AND claim_generation IS NULL AND ${readyWindow} AND ${supported}
        AND timing_generation = ${generation} AND due_mono_ms > ${monotonicNow()}
        AND CASE WHEN json_valid(coalesce_key)
          THEN json_extract(coalesce_key, '$.waitForSettlement') = 1 ELSE 0 END
        ${after === undefined ? sql`` : sql`AND (created_at, delivery_id) > (${after.createdAt}, ${after.deliveryId})`}
      ORDER BY created_at, delivery_id LIMIT 64
    `;
    yield* Effect.forEach(
      page.filter(({ deliveryId }) => !alreadyChecked.has(deliveryId)),
      dispatchPending,
      { discard: true },
    );
    if (page.length < 64) break;
    after = page.at(-1);
  }
});

export function makeObservationExecution(
  dependencies: typeof ObservationExecutionAdmission.Service,
) {
  const dispatch = Effect.fn("ObservationExecution.dispatch")(function* (deliveryId: string) {
    const sql = yield* SqlClient.SqlClient;
    const inFlight = getInFlightDeliveries(sql);
    const done = yield* Deferred.make<ThreadId | undefined>();
    const existing = inFlight.get(deliveryId);
    if (existing !== undefined) {
      return yield* Deferred.await(existing);
    }
    inFlight.set(deliveryId, done);
    let result: ThreadId | undefined;
    return yield* Effect.ensuring(
      Effect.gen(function* () {
        const prepared = yield* sql.withTransaction(readClaim(deliveryId));
        if (prepared === undefined) return;
        if (prepared.kind === "refused") {
          yield* settleDelivery(deliveryId, prepared.status, prepared.reason);
          return;
        }
        if (prepared.rule.executorKind === "deterministic_workflow") {
          if (dependencies.workflows !== undefined) {
            yield* dispatchWorkflow(dependencies.workflows, deliveryId, prepared);
          }
          return;
        }
        if (dependencies.work === undefined) return;
        result = yield* dispatchWorker(
          dependencies.work,
          deliveryId,
          prepared,
          dependencies.documents,
        );
        return result;
      }),
      Effect.sync(() => {
        inFlight.delete(deliveryId);
      }).pipe(Effect.andThen(Effect.suspend(() => Deferred.succeed(done, result)))),
    );
  });

  let checkedSettlementVersion: number | undefined;
  const drain = Effect.fn("ObservationExecution.drain")(function* () {
    if (dependencies.work === undefined && dependencies.workflows === undefined) return;
    const dueHint = yield* ObservationExecutionDueHint;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (dueHint !== undefined && (yield* dueHint.isIdle(nowMs))) return;
    const version = dueHint === undefined ? 0 : yield* dueHint.version;
    const sql = yield* SqlClient.SqlClient;
    const generation = yield* ObservationProcessGeneration;
    const readyWindow = sql`CASE WHEN json_valid(coalesce_key)
      THEN json_extract(coalesce_key, '$.awaitingCoverage') IS NOT 1 ELSE 1 END`;
    const supported = sql`(
        (${dependencies.work !== undefined ? 1 : 0} = 1 AND channel = 'worker_execution')
        OR (${dependencies.workflows !== undefined ? 1 : 0} = 1 AND channel = 'deterministic_execution')
      )`;
    const due = yield* sql<{ deliveryId: string }>`
      SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries
      WHERE status = 'pending' AND ${readyWindow} AND ${supported}
        AND (timing_generation IS NOT ${generation} OR due_mono_ms <= ${monotonicNow()})
      ORDER BY created_at, delivery_id LIMIT 64
    `;
    const dispatchPending = ({ deliveryId }: { deliveryId: string }) =>
      dispatch(deliveryId).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Observation delivery could not be drained", { deliveryId, error }),
        ),
      );
    yield* Effect.forEach(due, dispatchPending, { discard: true });
    // Real completion/ledger signals invalidate the existing scheduler hint.
    // Check each parked delivery once per changed hint, independently of future
    // due dates. A still-blocked admission does not create a new retry timer.
    if (dueHint === undefined || checkedSettlementVersion !== version) {
      yield* drainSettlementWaiters(sql, generation, readyWindow, supported, due, dispatchPending);
      checkedSettlementVersion = version;
    }
    const reportNeedsRetry =
      dependencies.workflows !== undefined &&
      (yield* reconcileWorkflowReports().pipe(
        Effect.catch((error) =>
          Effect.logWarning("Completed deterministic workflow reports could not be reconciled", {
            error,
          }).pipe(Effect.as(true)),
        ),
      ));
    if (dueHint !== undefined) {
      const nowMono = monotonicNow();
      const [next] = yield* sql<{ dueMonoMs: number | null }>`
        SELECT MIN(due_mono_ms) AS dueMonoMs FROM exodus_observation_deliveries
        WHERE status = 'pending' AND ${readyWindow} AND ${supported}
      `;
      const dueMonoMs = next?.dueMonoMs;
      const dueAtMs =
        dueMonoMs === null || dueMonoMs === undefined || dueMonoMs === Number.MAX_SAFE_INTEGER
          ? Number.POSITIVE_INFINITY
          : nowMs + Math.max(0, dueMonoMs - nowMono);
      const retryAtMs = reportNeedsRetry ? nowMs + 5_000 : Infinity;
      yield* dueHint.record(version, Math.min(dueAtMs, retryAtMs), nowMs);
    }
  });
  return { dispatch, drain };
}
