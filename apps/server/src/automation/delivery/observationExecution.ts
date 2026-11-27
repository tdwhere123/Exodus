import {
  ConversationId,
  EventId,
  NonNegativeInt,
  ObservationDeliveryId,
  ObservationEventId,
  PositiveInt,
  RequestId,
  type BotId,
  type Revision,
  type SourceDisclosureId,
} from "@exodus/contracts/protocol/identity";
import { SourceRevisionRef } from "@exodus/contracts/source";
import {
  SealedObservationAction,
  THIN_OBSERVATION_WAKE_MAX_REFS,
  ThinObservationWakeHeader,
  type SealedObservationDisclosure,
  type ObservationDelivery,
  type ObservationEvent,
  type ObservationRule,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import { StartWorkerResult } from "@exodus/contracts/work";
import type { CommandError } from "@exodus/contracts/protocol/command";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS as builtins,
  EnvironmentSourceRegistry,
} from "@exodus/observation-core/source";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import { verifyLiveSourceDisclosureInTx } from "../../access/disclosure/sourceDisclosureStore.ts";
import * as DomainEvents from "../../platform/sqlite/DomainEvents.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { canonicalJsonDigest } from "../../protocol/command/CommandReceipts.ts";
import type { WorkService } from "../../work/item/workService.ts";
import { reconcileDeterministicWorkflowReportsInTx } from "./automationReportDelivery.ts";
import { automationScopeInTx, evaluateAutomationGrant, listAutomationGrantsInTx } from "../grant/automationGrants.ts";
import {
  AuthorizedObservationWorkflow,
  WORKFLOW_ADMISSION_DENIED,
  type WorkflowStartPort,
} from "../../observation/fact-sink/workflowAdmissionPort.ts";
import {
  canonicalObservationSourceKind,
  isSupportedObservationSourceKind,
  unsupportedSourceKindReason,
} from "../../observation/subscription/sourceKindSupport.ts";
import {
  appendObservationDeliveryInTx,
  listObservationRulesInTx,
  notifyObservationCommitted,
  ObservationProcessGeneration,
  readCursorInTx,
  readObservationDeliveryInTx,
  readSubscriptionInTx,
  recordDeliveryInTx,
} from "../../observation/truth/observationStore.ts";

const monotonicNow = () => NonNegativeInt.make(Math.floor(performance.now()));
const denied = WORKFLOW_ADMISSION_DENIED;
const encodeObservationWake = Schema.encodeEffect(
  Schema.fromJsonString(ThinObservationWakeHeader),
);
const decodeWorkerStart = Schema.decodeUnknownOption(StartWorkerResult);
const decodeMember = Schema.decodeUnknownEffect(Schema.Struct({
  eventId: ObservationEventId,
  sourceRef: SourceRevisionRef,
  summaryTitle: ThinObservationWakeHeader.fields.summaryTitle,
  occurredAt: ThinObservationWakeHeader.fields.occurredAt,
}));
const BucketJson = Schema.fromJsonString(Schema.Struct({
  id: ObservationDeliveryId,
  group: Schema.String,
  offline: Schema.Boolean,
  expiries: Schema.Record(Schema.String, Schema.NullOr(Schema.Finite)),
}));
const decodeBucket = Schema.decodeUnknownOption(BucketJson);
const encodeBucket = Schema.encodeEffect(BucketJson);
const encodeSourceRef = Schema.encodeEffect(Schema.fromJsonString(SourceRevisionRef));
const encodeSourceRefs = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(SourceRevisionRef)));
const encodeEventIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(ObservationEventId)));
const SealedDeliveryAction = Schema.StructWithRest(
  Schema.Struct({
    ...SealedObservationAction.fields,
    reportTargetConversationId: Schema.NullOr(ConversationId),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
const encodeSealedAction = Schema.encodeEffect(Schema.fromJsonString(SealedDeliveryAction));

export const queueObservationExecutionInTx = Effect.fn("ObservationExecution.queue")(function* (
  event: ObservationEvent,
  projectionSequence: number | null,
  group: string,
  offlineBatch?: string,
  expiresAt?: number,
  defaultWindowMs = 0,
) {
  const sql = yield* SqlClient.SqlClient;
  const generation = yield* ObservationProcessGeneration;
  const rules = yield* listObservationRulesInTx(event.subscriptionId);
  const now = monotonicNow();
  let queued = false;
  for (const rule of rules) {
    if (rule.status !== "active" && rule.status !== "paused") continue;
    if (rule.createdAt > event.receivedAt) continue;
    if (
      rule.resumeAfterSequence !== null &&
      (projectionSequence === null || projectionSequence <= rule.resumeAfterSequence)
    ) {
      continue;
    }
    const channel =
      rule.executorKind === "deterministic_workflow" ? "deterministic_execution" : "worker_execution";
    const offline = offlineBatch !== undefined;
    const bucketGroup = offlineBatch ?? (rule.coalesceWindowMs > 0 ? "rule" : group);
    const status = rule.status === "paused" ? "withheld_rule_paused"
      : offline && !rule.offlineCatchupEnabled ? "suppressed_offline"
      : "pending";
    const [existing] = status !== "pending" ? [] : yield* sql<{
      deliveryId: string;
      coalesceKey: string;
    }>`
      SELECT delivery_id AS deliveryId, coalesce_key AS coalesceKey FROM exodus_observation_deliveries
      WHERE rule_id = ${rule.ruleId} AND rule_version = ${rule.version} AND channel = ${channel}
        AND status = 'pending' AND timing_generation = ${generation} AND due_mono_ms > ${now}
        AND CASE WHEN json_valid(coalesce_key) THEN
          json_extract(coalesce_key, '$.group') = ${bucketGroup}
          AND json_extract(coalesce_key, '$.offline') = ${Number(offline)}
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
        expiries: { [event.eventId]: expiresAt ?? null },
      }),
      eventIds: [event.eventId],
      sourceRefs: [event.sourceRef],
      timingGeneration: generation,
      dueMonoMs: NonNegativeInt.make(now + (offlineBatch === undefined ? window : Math.max(5_000, window))),
      claimGeneration: null,
      claimedMonoMs: null,
      sealedAction: null,
      status,
      executionRef: null,
      reason: status === "withheld_rule_paused" ? "The Automation rule is paused"
        : status === "suppressed_offline" ? "Offline catch-up is disabled" : null,
      createdAt: event.receivedAt,
      updatedAt: event.receivedAt,
    });
    if (inserted) queued = true;
  }
  return queued;
});

export const authorizeObservationRuleTarget = Effect.fn("ObservationExecution.authorizeTarget")(function* (
  subscription: ObservationSubscription,
  rule: ObservationRule,
) {
  const botId = rule.responsibleBotId;
  const projectId = rule.targetProjectId;
  if (botId === null || rule.grantId === null || subscription.status !== "active") return;
  const grants = yield* listAutomationGrantsInTx(botId, projectId);
  const grant = grants.find((item) =>
    item.grantId === rule.grantId && item.revision === rule.grantRevision,
  );
  if (grant === undefined) return;
  const scope = yield* automationScopeInTx(subscription, botId, projectId, rule.ruleId);
  if (!Object.values(evaluateAutomationGrant({ ...scope, subscription, rule, grant })).every(Boolean))
    return;
  return { botId, projectId, grant };
});

type Refusal = {
  readonly kind: "refused";
  readonly status: ObservationDelivery["status"];
  readonly reason: string;
};
const refused = (status: Refusal["status"], reason: string): Refusal => ({ kind: "refused", status, reason });

function admissionRefusal(error: CommandError): Refusal {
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

const readClaimMembers = Effect.fn("ObservationExecution.readClaimMembers")(function* (
  delivery: ObservationDelivery,
  subscription: ObservationSubscription,
  rule: ObservationRule,
  botId: BotId,
  expiries: Readonly<Record<string, number | null>>,
  now: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const disclosures = new Map<SourceDisclosureId, SealedObservationDisclosure & { readonly revision: Revision }>();
  const wakeDisclosures = new Set<SourceDisclosureId>();
  const members = [];
  let sourceUnavailable = false;
  for (const eventId of delivery.eventIds) {
    if (!Object.hasOwn(expiries, eventId))
      return refused("failed", "The occurrence has incomplete member expiry data");
    const expiry = expiries[eventId];
    if (expiry === undefined) return refused("failed", "The occurrence has invalid member expiry data");
    if (expiry !== null && expiry <= now) continue;
    const [member] = yield* sql`
      SELECT event.event_id AS eventId, event.source_id AS sourceId,
        event.source_revision AS revision, event.summary_title AS summaryTitle,
        event.occurred_at AS occurredAt
      FROM exodus_observation_events AS event
      JOIN exodus_source_refs AS source ON source.source_id = event.source_id
      WHERE event.event_id = ${eventId} AND event.subscription_id = ${delivery.subscriptionId}
        AND source.revision = event.source_revision AND source.deleted_at IS NULL
        AND source.owner_kind = ${subscription.ownerKind} AND source.owner_id = ${subscription.ownerId}
        AND (${rule.resumeAfterSequence} IS NULL OR EXISTS (
          SELECT 1 FROM orchestration_events
          WHERE aggregate_kind = 'exodus_observation' AND sequence > ${rule.resumeAfterSequence}
            AND json_extract(payload_json, '$.entity.entity') = 'event'
            AND json_extract(payload_json, '$.entity.value.eventId') = event.event_id
        ))
    `;
    if (member === undefined) {
      if (subscription.ownerKind === "user_private")
        return refused("denied_auth", "The occurrence contains an unavailable private source");
      sourceUnavailable = true;
      continue;
    }
    const decoded = yield* decodeMember({
      ...member, sourceRef: { sourceId: member.sourceId, revision: member.revision },
    });
    if (subscription.ownerKind === "user_private") {
      const source = yield* lookupFormalSource(decoded.sourceRef.sourceId);
      if (source?.revision !== decoded.sourceRef.revision ||
          source.locator.kind !== "environment_event" ||
          source.locator.subscriptionId !== subscription.subscriptionId || source.locator.eventId !== eventId)
        return refused("denied_auth", "The occurrence private source has changed");
      const verified = yield* verifyLiveSourceDisclosureInTx({
        source, targetBotId: botId, ruleId: rule.ruleId,
      });
      if (verified.decision !== "allow")
        return refused("denied_auth", "The occurrence lacks a live disclosure for its target");
      const { disclosureId, revision, sourceId, sourceRevision, subscriptionId, expiresAt } = verified.disclosure;
      disclosures.set(disclosureId, {
        disclosureId, revision, sourceId, sourceRevision, subscriptionId, expiresAt,
      });
      if (members.length < THIN_OBSERVATION_WAKE_MAX_REFS) wakeDisclosures.add(disclosureId);
    }
    members.push({ ...decoded, expiresAt: expiry });
  }
  const last = members.at(-1);
  if (last === undefined) return sourceUnavailable
    ? refused("denied_auth", "The occurrence has no live authorized source revision")
    : refused("expired", "No unexpired occurrence members remain");
  return { kind: "authorized", members, last, disclosures: [...disclosures.values()],
    wakeDisclosures: [...wakeDisclosures] } as const;
});

const readCausalFanOut = Effect.fn("ObservationExecution.readCausalFanOut")(function* (causalRootId: string) {
  const sql = yield* SqlClient.SqlClient;
  const broadcastEdgePrefix = "automation/broadcast/";
  const broadcastEdgeSuffix = "/parent";
  const broadcastEdgePattern = `${broadcastEdgePrefix}*${broadcastEdgeSuffix}`;
  const [workflowTables] = yield* sql<{ count: number }>`
    SELECT count(*) AS count FROM sqlite_schema
    WHERE type = 'table' AND name IN ('workflow_runs', 'workflow_marks')
  `;
  const [fanOut] =
    (workflowTables?.count ?? 0) === 2
      ? yield* sql<{ count: number }>`
          WITH RECURSIVE roots(execution_ref) AS (
            SELECT CASE WHEN channel = 'deterministic_execution' THEN execution_ref END
            FROM exodus_observation_deliveries
            WHERE claim_generation IS NOT NULL
              AND json_extract(sealed_action_json, '$.causalRootId') = ${causalRootId}
          ), edges(child_id, parent_id) AS (
            SELECT run_id, parent_run_id FROM workflow_runs WHERE parent_run_id IS NOT NULL
            UNION ALL
            SELECT run_id, substr(
              name,
              ${broadcastEdgePrefix.length + 1},
              length(name) - ${broadcastEdgePrefix.length + broadcastEdgeSuffix.length}
            )
            FROM workflow_marks WHERE name GLOB ${broadcastEdgePattern}
          ), descendants(run_id) AS (
            SELECT execution_ref FROM roots WHERE execution_ref IS NOT NULL
            UNION
            SELECT edges.child_id FROM edges JOIN descendants ON edges.parent_id = descendants.run_id
          )
          SELECT (
            (SELECT count(*) FROM roots) +
            (SELECT count(*) FROM descendants WHERE run_id NOT IN (
              SELECT execution_ref FROM roots WHERE execution_ref IS NOT NULL
            ))
          ) AS count
        `
      : yield* sql<{ count: number }>`
          SELECT count(*) AS count FROM exodus_observation_deliveries
          WHERE claim_generation IS NOT NULL
            AND json_extract(sealed_action_json, '$.causalRootId') = ${causalRootId}
        `;
  return fanOut?.count ?? 0;
});

const timestampMillis = (value: string) =>
  Option.match(DateTime.make(value), {
    onNone: () => Number.NaN,
    onSome: DateTime.toEpochMillis,
  });

const buildObservationWakeHeader = (input: {
  readonly subscriptionId: ObservationSubscription["subscriptionId"];
  readonly rule: ObservationRule;
  readonly causalRootId: string;
  readonly causalDepth: ThinObservationWakeHeader["causalDepth"];
  readonly members: ReadonlyArray<{
    readonly eventId: ObservationEvent["eventId"];
    readonly sourceRef: ObservationEvent["sourceRef"];
    readonly summaryTitle: string;
    readonly occurredAt: ThinObservationWakeHeader["occurredAt"];
  }>;
  readonly last: {
    readonly summaryTitle: string;
    readonly occurredAt: ThinObservationWakeHeader["occurredAt"];
  };
  readonly wakeDisclosures: ReadonlyArray<SourceDisclosureId>;
  readonly coverageMode: ThinObservationWakeHeader["coverageMode"];
}) => {
  const { members, last } = input;
  const refs = members.slice(0, THIN_OBSERVATION_WAKE_MAX_REFS);
  let windowStartAt = members[0]?.occurredAt ?? last.occurredAt;
  let windowEndAt = windowStartAt;
  let minMs = timestampMillis(windowStartAt);
  let maxMs = minMs;
  for (const member of members.slice(1)) {
    const ms = timestampMillis(member.occurredAt);
    if (Number.isNaN(ms)) continue;
    if (Number.isNaN(minMs) || ms < minMs) {
      minMs = ms;
      windowStartAt = member.occurredAt;
    }
    if (Number.isNaN(maxMs) || ms > maxMs) {
      maxMs = ms;
      windowEndAt = member.occurredAt;
    }
  }
  const header: ThinObservationWakeHeader = {
    subscriptionId: input.subscriptionId,
    ruleId: input.rule.ruleId,
    ruleVersion: input.rule.version,
    causalRootId: input.causalRootId,
    causalDepth: input.causalDepth,
    eventIds: refs.map((member) => member.eventId),
    sourceRefs: refs.map((member) => member.sourceRef),
    disclosureIds: input.wakeDisclosures,
    summaryTitle: last.summaryTitle,
    coverageMode: input.coverageMode,
    occurredAt: last.occurredAt,
    totalMemberCount: PositiveInt.make(members.length),
    windowStartAt,
    windowEndAt,
  };
  return { header, refs } as const;
};

const readClaim = Effect.fn("ObservationExecution.readClaim")(function* (deliveryId: string) {
  const sql = yield* SqlClient.SqlClient;
  const generation = yield* ObservationProcessGeneration;
  const delivery = yield* readObservationDeliveryInTx(deliveryId);
  if (delivery?.status !== "pending" || delivery.ruleId === null) return;
  const subscription = yield* readSubscriptionInTx(delivery.subscriptionId);
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry));
  if (
    subscription !== undefined &&
    !isSupportedObservationSourceKind(subscription.sourceKind, registry)
  ) {
    return refused("unsupported_source", unsupportedSourceKindReason(subscription.sourceKind));
  }
  const ms = monotonicNow();
  if (delivery.timingGeneration === generation && (delivery.dueMonoMs ?? 0) > ms) return;
  const rule = (yield* listObservationRulesInTx(delivery.subscriptionId)).find(
    (candidate) => candidate.ruleId === delivery.ruleId,
  );
  if (rule?.status === "paused")
    return refused("withheld_rule_paused", "The Automation rule is paused");
  if (subscription?.status !== "active" || rule?.status !== "active" ||
      rule.version !== delivery.ruleVersion || rule.grantId !== delivery.grantId ||
      rule.grantRevision !== delivery.grantRevision)
    return refused("denied_auth", "The subscription, rule, or grant has changed");
  if (subscription.credentialScopeKey === subscription.subscriptionId &&
      subscription.subscriptionId.startsWith('["scheduled-task",')) {
    const [activeTask] = yield* sql`
      SELECT 1 FROM scheduled_tasks
      WHERE task_id = ${subscription.targetKey} AND project_id IS ${subscription.projectId}
        AND json_array('scheduled-task', task_id, created_at) = ${subscription.subscriptionId}
        AND enabled = 1
    `;
    if (activeTask === undefined)
      return refused("denied_auth", "The scheduled task is no longer enabled for this occurrence");
  }
  const bucket = decodeBucket(delivery.coalesceKey);
  if (Option.isNone(bucket))
    return refused("suppressed_offline", "Pre-existing delivery has no valid timing provenance");
  if ((bucket.value.offline || delivery.timingGeneration !== generation) && !rule.offlineCatchupEnabled)
    return refused("suppressed_offline", "Offline catch-up is disabled");
  if (rule.executorKind === "bot_worker" && rule.action.audience.kind === "restricted_work")
    return refused("denied_auth", "Worker automation does not support restricted_work audience");
  const target = yield* authorizeObservationRuleTarget(subscription, rule);
  if (target === undefined) return refused("denied_auth", "Execution authority is unavailable");
  if (canonicalObservationSourceKind(subscription.sourceKind) === builtins.workflow)
    return refused("denied_auth", "The workflow fact has no trusted causal ancestry");
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const { ceiling } = target.grant;
  if (ceiling.maxCostUnitsPerWindow !== null)
    return refused("suppressed_quota", "The configured cost limit cannot be enforced");
  const [quota] = yield* sql<{ grantRuns: number; ruleRuns: number; recent: number; inFlight: number }>`
    SELECT
      count(*) FILTER (WHERE CASE WHEN claim_generation = ${generation}
        THEN claimed_mono_ms > ${ms - ceiling.quotaWindowMs}
        ELSE ${ms < ceiling.quotaWindowMs ? 1 : 0} END) AS grantRuns,
      count(*) FILTER (WHERE rule_id = ${rule.ruleId} AND CASE WHEN claim_generation = ${generation}
        THEN claimed_mono_ms > ${ms - rule.quotaWindowMs}
        ELSE ${ms < rule.quotaWindowMs ? 1 : 0} END) AS ruleRuns,
      count(*) FILTER (WHERE CASE WHEN claim_generation = ${generation}
        THEN claimed_mono_ms > ${ms - ceiling.minIntervalMs}
        ELSE ${ms < ceiling.minIntervalMs ? 1 : 0} END) AS recent,
      count(*) FILTER (WHERE status = 'unknown'
        OR EXISTS (SELECT 1 FROM exodus_work_items AS work
          WHERE work.origin_delivery_id = delivery.delivery_id AND work.status IN ('open', 'running', 'waiting'))
        OR EXISTS (SELECT 1 FROM workflow_runs AS run
          WHERE run.run_id = delivery.execution_ref AND run.ended_at IS NULL)) AS inFlight
    FROM exodus_observation_deliveries AS delivery
    WHERE grant_id = ${target.grant.grantId} AND claim_generation IS NOT NULL
  `;
  if (quota !== undefined && (quota.grantRuns >= ceiling.maxRunsPerWindow ||
      quota.ruleRuns >= rule.maxWakesPerWindow || quota.recent > 0 ||
      quota.inFlight >= ceiling.maxConcurrency))
    return refused("suppressed_quota", "The Automation cadence or run quota is exhausted");

  const authorized = yield* readClaimMembers(delivery, subscription, rule, target.botId, bucket.value.expiries, now);
  if (authorized.kind === "refused") return authorized;
  const { members, last, disclosures, wakeDisclosures } = authorized;
  const reportTargetConversationId =
    rule.reportTargetConversationId ?? rule.action.reportTargetConversationId ?? null;
  const sealedAction = {
    schemaVersion: 1,
    targetKind: rule.executorKind,
    causalRootId: members[0]?.eventId ?? delivery.deliveryId,
    causalParentId: null,
    causalDepth: NonNegativeInt.make(0),
    disclosures,
    reportTargetConversationId,
    members,
    action: rule.action,
    target: { botId: target.botId, projectId: target.projectId, workflowName: rule.workflowName },
  } satisfies SealedObservationAction & {
    readonly reportTargetConversationId: ConversationId | null;
  } & Record<string, unknown>;
  if ((yield* readCausalFanOut(sealedAction.causalRootId)) >= ceiling.maxFanOut)
    return refused("suppressed_quota", "The occurrence fan-out limit is exhausted");
  const cursor = yield* readCursorInTx(delivery.subscriptionId);
  const { header, refs } = buildObservationWakeHeader({
    subscriptionId: delivery.subscriptionId,
    rule,
    causalRootId: sealedAction.causalRootId,
    causalDepth: sealedAction.causalDepth,
    members,
    last,
    wakeDisclosures,
    coverageMode: cursor?.coverageMode ?? "history_gap",
  });
  const prompt = yield* encodeObservationWake(header);
  return { kind: "ready", delivery, rule, target, sealedAction, prompt, refs } as const;
});

type Claim = Extract<Effect.Success<ReturnType<typeof readClaim>>, { kind: "ready" }>;
const claimInTx = Effect.fn("ObservationExecution.claim")(function* (
  prepared: Claim,
  executionRef: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const generation = yield* ObservationProcessGeneration;
  const live = yield* readClaim(prepared.delivery.deliveryId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(denied) }),
  );
  if (live?.kind !== "ready" ||
      canonicalJsonDigest(live.sealedAction) !== canonicalJsonDigest(prepared.sealedAction))
    return yield* Effect.fail(denied);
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
      claim_generation = ${generation}, claimed_mono_ms = ${monotonicNow()},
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
  const sql = yield* SqlClient.SqlClient;
  const updated = yield* sql.withTransaction(Effect.gen(function* () {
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
  }));
  if (updated) yield* notifyObservationCommitted;
});

export class ObservationExecutionAdmission extends Context.Reference<{
  readonly work?: Pick<WorkService["Service"], "startWorker">;
  readonly workflows?: WorkflowStartPort;
}>("@exodus/server/automation/delivery/observationExecution/ObservationExecutionAdmission", {
  defaultValue: () => ({}),
}) {}

const reconcileWorkflowReports = Effect.fn("ObservationExecution.reconcileWorkflowReports")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const emitted = yield* sql.withTransaction(
      Effect.gen(function* () {
        const changes = yield* reconcileDeterministicWorkflowReportsInTx();
        if (changes.length === 0) return false;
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
        return true;
      }),
    );
    if (emitted) yield* notifyObservationCommitted;
  },
);

const dispatchWorkflow = Effect.fn("ObservationExecution.dispatchWorkflow")(function* (
  workflows: WorkflowStartPort,
  deliveryId: string,
  prepared: Claim,
) {
  const { rule } = prepared;
  const version = rule.action.workflowVersion;
  if (rule.workflowName === null || version === undefined) return;
  const sql = yield* SqlClient.SqlClient;
  const key = `observation:${deliveryId}`;
  yield* workflows.start(rule.workflowName, rule.action.params, {
    version,
    idempotencyKey: key,
  }).pipe(
    Effect.provideService(AuthorizedObservationWorkflow, {
      name: rule.workflowName,
      version,
      key,
      claimInTx: (runId) => claimInTx(prepared, runId).pipe(Effect.asVoid),
    }),
    Effect.tap(() => notifyObservationCommitted),
    Effect.tap(() => reconcileWorkflowReports()),
    Effect.catch((error) => Effect.gen(function* () {
      const current = yield* sql.withTransaction(readClaim(deliveryId));
      if (current?.kind === "refused")
        yield* settleDelivery(deliveryId, current.status, current.reason);
      else if (current?.kind === "ready")
        yield* settleDelivery(deliveryId, "failed", "The configured workflow did not accept the occurrence");
      yield* Effect.logWarning("Observation workflow start was not confirmed", error);
    })),
  );
});

export function makeObservationExecution(dependencies: typeof ObservationExecutionAdmission.Service) {
  const dispatch = Effect.fn("ObservationExecution.dispatch")(function* (deliveryId: string) {
    const sql = yield* SqlClient.SqlClient;
    const prepared = yield* sql.withTransaction(readClaim(deliveryId));
    if (prepared === undefined) return;
    if (prepared.kind === "refused") {
      yield* settleDelivery(deliveryId, prepared.status, prepared.reason);
      return;
    }
    const { rule, target, prompt, delivery } = prepared;
    if (rule.executorKind === "deterministic_workflow") {
      if (dependencies.workflows !== undefined) {
        yield* dispatchWorkflow(dependencies.workflows, deliveryId, prepared);
      }
      return;
    }
    if (dependencies.work === undefined) return;
    if (rule.action.audience.kind === "restricted_work") {
      yield* settleDelivery(
        deliveryId,
        "denied_auth",
        "Worker automation does not support restricted_work audience",
      );
      return;
    }
    const ceiling = target.grant.ceiling.runtimeCeiling;
    if (ceiling.maxExecutionMs !== undefined ||
        ceiling.maxMemoryBytes !== undefined || ceiling.allowNetwork === false) {
      yield* settleDelivery(deliveryId, "denied_auth", "The Worker runtime cannot enforce the granted ceiling");
      return;
    }
    const initiator = { kind: "automation", deliveryId: delivery.deliveryId } as const;
    const instruction = rule.action.params["prompt"];
    const receipt = yield* dependencies.work.startWorker({
      requestId: RequestId.make(`observation:${deliveryId}`),
      payload: {
        origin: { conversationId: null, bindingId: null, messageId: null, initiator, audience: rule.action.audience },
        responsibleBotId: target.botId,
        projectId: target.projectId,
        goal: rule.action.subject,
        completionCondition: "Report the relevant observation results",
        prompt: typeof instruction === "string" && instruction.trim() !== ""
          ? `${instruction}\n\n${prompt}`
          : prompt,
        explicitSources: prepared.refs.map((member) => member.sourceRef),
        allowedToolIds: rule.action.toolIds,
      },
    }, {
      ...initiator,
      authorize: (attemptId) => claimInTx(prepared, attemptId),
    }).pipe(Effect.result);
    if (receipt._tag === "Failure") {
      const refusal = admissionRefusal(receipt.failure);
      yield* settleDelivery(deliveryId, refusal.status, refusal.reason);
      return;
    }
    const { outcome } = receipt.success;
    const started = outcome.kind === "success" ? decodeWorkerStart(outcome.value) : Option.none();
    if (Option.isNone(started)) {
      const current = yield* sql.withTransaction(readClaim(deliveryId));
      const settled = current?.kind === "refused" ? current
        : outcome.kind === "error" ? admissionRefusal(outcome.error)
          : typeof outcome.value === "object" && outcome.value !== null &&
              "kind" in outcome.value && outcome.value.kind === "project_grant_required"
            ? refused("denied_auth", "The Worker project grant is unavailable")
            : refused("unknown", "The Worker admission receipt is unreadable");
      yield* settleDelivery(deliveryId, settled.status, settled.reason);
      return;
    }
    yield* notifyObservationCommitted;
    return started.value.childThreadId;
  });

  const drain = Effect.fn("ObservationExecution.drain")(function* () {
    if (dependencies.work === undefined && dependencies.workflows === undefined) return;
    const sql = yield* SqlClient.SqlClient;
    const generation = yield* ObservationProcessGeneration;
    const due = yield* sql<{ deliveryId: string }>`
      SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries
      WHERE status = 'pending' AND (
        (${dependencies.work !== undefined ? 1 : 0} = 1 AND channel = 'worker_execution')
        OR (${dependencies.workflows !== undefined ? 1 : 0} = 1 AND channel = 'deterministic_execution')
      ) AND (timing_generation IS NOT ${generation} OR due_mono_ms <= ${monotonicNow()})
      ORDER BY created_at, delivery_id LIMIT 64
    `;
    yield* Effect.forEach(due, ({ deliveryId }) => dispatch(deliveryId).pipe(
      Effect.catch((error) => Effect.logWarning("Observation delivery could not be drained", {
        deliveryId, error,
      })),
    ), { discard: true });
    if (dependencies.workflows !== undefined) {
      yield* reconcileWorkflowReports().pipe(
        Effect.catch((error) =>
          Effect.logWarning("Completed deterministic workflow reports could not be reconciled", {
            error,
          }),
        ),
      );
    }
  });
  return { dispatch, drain };
}
