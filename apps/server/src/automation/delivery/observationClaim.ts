import {
  ConversationId,
  NonNegativeInt,
  ObservationDeliveryId,
  ObservationEventId,
  PositiveInt,
  type BotId,
  type Revision,
  type SourceDisclosureId,
} from "@exodus/contracts/protocol/identity";
import { SourceRevisionRef } from "@exodus/contracts/source";
import { getAuthorizedDocumentPackage } from "../../observation/documentRegistry.ts";
import type { AutomationGrant } from "@exodus/contracts/automation";
import {
  SealedObservationAction,
  THIN_OBSERVATION_WAKE_MAX_REFS,
  ThinObservationWakeHeader,
  type ObservationDelivery,
  type ObservationEvent,
  type ObservationRule,
  type ObservationSubscription,
  type SealedObservationDisclosure,
} from "@exodus/contracts/observation";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS as builtins,
  EnvironmentSourceRegistry,
} from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { verifyLiveSourceDisclosureInTx } from "../../access/disclosure/sourceDisclosureStore.ts";
import { ObservationExecutionDueHint } from "../../platform/clock/SchedulerDueHints.ts";
import {
  enforceUsageBudgetsInTx,
  type UsageBudgetBlock,
} from "../../execution/usage/usageBudget.ts";
import { acceptsMatterWorkInTx } from "../../work/matter/matterWork.ts";
import { isCurrentEventTargetInTx } from "../../work/result/workerEventEvidence.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import {
  automationScopeInTx,
  evaluateAutomationGrant,
  listAutomationGrantsInTx,
} from "../grant/automationGrants.ts";
import {
  canonicalObservationSourceKind,
  isSupportedObservationSourceKind,
  unsupportedSourceKindReason,
} from "../../observation/subscription/sourceKindSupport.ts";
import {
  appendObservationDeliveryInTx,
  listObservationRulesInTx,
  ObservationProcessGeneration,
  readCursorInTx,
  readObservationDeliveryInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";

export const monotonicNow = () => NonNegativeInt.make(Math.floor(performance.now()));

const decodeMember = Schema.decodeUnknownEffect(
  Schema.Struct({
    eventId: ObservationEventId,
    sourceRef: SourceRevisionRef,
    summaryTitle: ThinObservationWakeHeader.fields.summaryTitle,
    occurredAt: ThinObservationWakeHeader.fields.occurredAt,
  }),
);
const BucketJson = Schema.fromJsonString(
  Schema.Struct({
    id: ObservationDeliveryId,
    group: Schema.String,
    offline: Schema.Boolean,
    awaitingCoverage: Schema.optionalKey(Schema.Boolean),
    admissionDelayed: Schema.optionalKey(Schema.Boolean),
    waitForSettlement: Schema.optionalKey(Schema.Boolean),
    expiries: Schema.Record(Schema.String, Schema.NullOr(Schema.Finite)),
  }),
);
export type ObservationBucket = typeof BucketJson.Type;
export const decodeBucket = Schema.decodeUnknownOption(BucketJson);
export const encodeBucket = Schema.encodeEffect(BucketJson);

export type ObservationClaimRefusal = {
  readonly kind: "refused";
  readonly status: ObservationDelivery["status"];
  readonly reason: string;
};

export const refused = (
  status: ObservationClaimRefusal["status"],
  reason: string,
): ObservationClaimRefusal => ({ kind: "refused", status, reason });

export function matchesDeliveryGrant(
  rule: ObservationRule,
  delivery: Pick<ObservationDelivery, "ruleId" | "subscriptionId" | "grantId" | "grantRevision">,
) {
  return (
    delivery.ruleId === rule.ruleId &&
    delivery.subscriptionId === rule.subscriptionId &&
    delivery.grantId === rule.grantId &&
    delivery.grantRevision === rule.grantRevision
  );
}

export const resolveRuleGrantInTx = Effect.fn("ObservationExecution.resolveRuleGrant")(function* (
  rule: ObservationRule,
) {
  if (rule.responsibleBotId === null || rule.grantId === null) return;
  const grants = yield* listAutomationGrantsInTx(rule.responsibleBotId, rule.targetProjectId);
  return grants.find(
    (item) =>
      item.grantId === rule.grantId &&
      item.revision === rule.grantRevision &&
      item.revokedAt === null,
  );
});

export const authorizeObservationRuleTarget = Effect.fn("ObservationExecution.authorizeTarget")(
  function* (subscription: ObservationSubscription, rule: ObservationRule) {
    const botId = rule.responsibleBotId;
    const projectId = rule.targetProjectId;
    if (botId === null || subscription.status !== "active") return;
    const grant = yield* resolveRuleGrantInTx(rule);
    if (grant === undefined) return;
    const scope = yield* automationScopeInTx(
      subscription,
      botId,
      projectId,
      rule.ruleId,
      "source_or_subscription",
      rule.action.externalMcp,
    );
    if (
      !Object.values(evaluateAutomationGrant({ ...scope, subscription, rule, grant })).every(
        Boolean,
      )
    )
      return;
    return { botId, projectId, grant };
  },
);

const readClaimMembers = Effect.fn("ObservationExecution.readClaimMembers")(function* (
  delivery: ObservationDelivery,
  subscription: ObservationSubscription,
  rule: ObservationRule,
  botId: BotId,
  expiries: Readonly<Record<string, number | null>>,
  now: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const disclosures = new Map<
    SourceDisclosureId,
    SealedObservationDisclosure & { readonly revision: Revision }
  >();
  const wakeDisclosures = new Set<SourceDisclosureId>();
  const members = [];
  let sourceUnavailable = false;
  let pausedBacklog = false;
  for (const eventId of delivery.eventIds) {
    if (!Object.hasOwn(expiries, eventId))
      return refused("failed", "The occurrence has incomplete member expiry data");
    const expiry = expiries[eventId];
    if (expiry === undefined)
      return refused("failed", "The occurrence has invalid member expiry data");
    if (expiry !== null && expiry <= now) continue;
    const [member] = yield* sql`
      SELECT event.event_id AS eventId, event.source_id AS sourceId,
        event.source_revision AS revision, event.summary_title AS summaryTitle,
        event.occurred_at AS occurredAt,
        json_extract(event.fact_details_json, '$.automationTiming.observedAfterSequence') AS observedAfterSequence
      FROM exodus_observation_events AS event
      JOIN exodus_observation_changes AS change
        ON change.event_id = event.event_id AND change.subscription_id = event.subscription_id
      JOIN exodus_observation_subscriptions AS current_subscription
        ON current_subscription.subscription_id = event.subscription_id
        AND current_subscription.collection_generation = event.collection_generation
      JOIN exodus_source_refs AS source ON source.source_id = event.source_id
      WHERE event.event_id = ${eventId} AND event.subscription_id = ${delivery.subscriptionId}
        AND source.revision = event.source_revision AND source.deleted_at IS NULL
        AND source.owner_kind = ${subscription.ownerKind} AND source.owner_id = ${subscription.ownerId}
        AND source.native_kind = 'environment_event' AND source.native_id = event.event_id
        AND source.native_scope_id = event.subscription_id AND source.publication_status = 'committed'
        AND (${rule.resumeAfterSequence} IS NULL OR change.sequence > ${rule.resumeAfterSequence})
    `;
    if (member === undefined) {
      if (subscription.ownerKind === "user_private")
        return refused("denied_auth", "The occurrence contains an unavailable private source");
      sourceUnavailable = true;
      continue;
    }
    // A shared subscription can keep collecting while just one rule is
    // paused. A later page of the same poll still belongs to its opening window.
    if (
      !rule.offlineCatchupEnabled &&
      rule.resumeAfterSequence !== null &&
      typeof member.observedAfterSequence === "number" &&
      member.observedAfterSequence <= rule.resumeAfterSequence
    ) {
      pausedBacklog = true;
      continue;
    }
    const decoded = yield* decodeMember({
      ...member,
      sourceRef: { sourceId: member.sourceId, revision: member.revision },
    });
    if (subscription.ownerKind === "user_private") {
      const source = yield* lookupFormalSource(decoded.sourceRef.sourceId);
      if (
        source?.revision !== decoded.sourceRef.revision ||
        source.locator.kind !== "environment_event" ||
        source.locator.subscriptionId !== subscription.subscriptionId ||
        source.locator.eventId !== eventId
      )
        return refused("denied_auth", "The occurrence private source has changed");
      const verified = yield* verifyLiveSourceDisclosureInTx({
        source,
        targetBotId: botId,
        ruleId: rule.ruleId,
      });
      if (verified.decision !== "allow")
        return refused("denied_auth", "The occurrence lacks a live disclosure for its target");
      const { disclosureId, revision, sourceId, sourceRevision, subscriptionId, expiresAt } =
        verified.disclosure;
      disclosures.set(disclosureId, {
        disclosureId,
        revision,
        sourceId,
        sourceRevision,
        subscriptionId,
        expiresAt,
      });
      if (members.length < THIN_OBSERVATION_WAKE_MAX_REFS) wakeDisclosures.add(disclosureId);
    }
    members.push({ ...decoded, expiresAt: expiry });
  }
  const last = members.at(-1);
  if (last === undefined && pausedBacklog)
    return refused("suppressed_offline", "The collection window predates rule resume");
  if (last === undefined)
    return sourceUnavailable
      ? refused("denied_auth", "The occurrence has no live authorized source revision")
      : refused("expired", "No unexpired occurrence members remain");
  return {
    kind: "authorized",
    members,
    last,
    disclosures: [...disclosures.values()],
    wakeDisclosures: [...wakeDisclosures],
  } as const;
});

const readCausalFanOut = Effect.fn("ObservationExecution.readCausalFanOut")(function* (
  causalRootId: string,
) {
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

// Anchor wall time once per database/process generation. Subsequent clock corrections
// cannot make a rolling quota expire early; current-generation claims use only monotonic time.
const quotaClocks = new WeakMap<object, { generation: string; originMs: number }>();

const readDeliveryQuotaInTx = Effect.fn("ObservationExecution.readQuota")(function* (
  grant: AutomationGrant,
  rule: ObservationRule,
  generation: string,
  ms: number,
  originMs: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const { ceiling } = grant;
  const [quota] = yield* sql<{
    grantRuns: number;
    ruleRuns: number;
    recent: number;
    inFlight: number;
    grantDelay: number | null;
    ruleDelay: number | null;
    recentDelay: number | null;
  }>`
    WITH claims AS (
      SELECT delivery.*,
        CASE WHEN claim_generation = ${generation}
          THEN max(0, ${ms} - claimed_mono_ms)
          ELSE ${ms} + max(0, ${originMs} - COALESCE(
            unixepoch(CASE WHEN claimed_at IS NULL THEN updated_at ELSE claimed_at END, 'subsec') * 1000,
            ${originMs}
          )) END AS age_ms
      FROM exodus_observation_deliveries AS delivery
      WHERE grant_id = ${grant.grantId} AND claim_generation IS NOT NULL
    )
    SELECT
      count(*) FILTER (WHERE age_ms < ${ceiling.quotaWindowMs}) AS grantRuns,
      count(*) FILTER (WHERE rule_id = ${rule.ruleId} AND age_ms < ${rule.quotaWindowMs}) AS ruleRuns,
      count(*) FILTER (WHERE age_ms < ${ceiling.minIntervalMs}) AS recent,
      min(${ceiling.quotaWindowMs} - age_ms) FILTER (WHERE age_ms < ${ceiling.quotaWindowMs}) AS grantDelay,
      min(${rule.quotaWindowMs} - age_ms) FILTER (WHERE rule_id = ${rule.ruleId} AND age_ms < ${rule.quotaWindowMs}) AS ruleDelay,
      max(${ceiling.minIntervalMs} - age_ms) FILTER (WHERE age_ms < ${ceiling.minIntervalMs}) AS recentDelay,
      count(*) FILTER (WHERE status = 'unknown'
        OR EXISTS (SELECT 1 FROM exodus_work_items AS work
          WHERE work.origin_delivery_id = claims.delivery_id AND (
            work.status IN ('open', 'running', 'waiting')
            OR EXISTS (SELECT 1 FROM exodus_work_attempts attempt
              WHERE attempt.attempt_id = work.current_attempt_id
                AND (attempt.phase <> 'result_committed' OR attempt.terminal_outcome = 'unknown'))
          ))
        OR EXISTS (SELECT 1 FROM workflow_runs AS run
          WHERE run.run_id = claims.execution_ref AND run.ended_at IS NULL)) AS inFlight
    FROM claims
  `;
  return quota;
});

const checkDeliveryQuotaInTx = Effect.fn("ObservationExecution.checkQuota")(function* (
  deliveryId: string,
  grant: AutomationGrant,
  rule: ObservationRule,
  generation: string,
  ms: number,
  bucket: ObservationBucket,
  maxDelayMs: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const { ceiling } = grant;
  let clock = quotaClocks.get(sql);
  if (clock?.generation !== generation) {
    clock = { generation, originMs: DateTime.toEpochMillis(yield* DateTime.now) - ms };
    quotaClocks.set(sql, clock);
  }
  // A blocked admission has performed no effect. Keep its existing delivery pending,
  // and let the existing due-work sweep recheck authority, expiry and quota. This never
  // retries an admitted/unknown execution or overrides offline catch-up permission.
  const defer = Effect.fn("ObservationExecution.deferQuota")(function* (
    reason: string,
    delayMs: number,
    waitForSettlement = false,
  ) {
    const dueMonoMs = Math.min(
      Number.MAX_SAFE_INTEGER,
      ms + Math.max(1, Math.ceil(Math.min(delayMs, maxDelayMs))),
    );
    const coalesceKey = yield* encodeBucket({
      ...bucket,
      admissionDelayed: true,
      waitForSettlement,
    });
    const [changed] = yield* sql`
      UPDATE exodus_observation_deliveries
      SET timing_generation = ${generation}, due_mono_ms = ${dueMonoMs},
        coalesce_key = ${coalesceKey},
        reason = ${reason}, updated_at = ${DateTime.formatIso(yield* DateTime.now)}
      WHERE delivery_id = ${deliveryId} AND status = 'pending' AND claim_generation IS NULL
        AND (timing_generation IS NOT ${generation} OR due_mono_ms <= ${ms}
          OR coalesce_key IS NOT ${coalesceKey} OR reason IS NOT ${reason})
      RETURNING delivery_id
    `;
    if (changed !== undefined) {
      yield* appendObservationDeliveryInTx(deliveryId);
      const hint = yield* ObservationExecutionDueHint;
      if (hint !== undefined) yield* sql.afterCommit(hint.invalidate);
    }
    return refused("pending", reason);
  });
  const block: UsageBudgetBlock | undefined = yield* enforceUsageBudgetsInTx({
    botId: grant.botId,
    maxCostUnitsPerWindow: ceiling.maxCostUnitsPerWindow,
    quotaWindowMs: ceiling.quotaWindowMs,
  });
  if (block !== undefined) {
    // Unreadable settings/ledger and permanent zero ceilings have no proved
    // next eligibility. Only a counted window or a real settlement can recheck.
    const retry = block.retry;
    if (retry === undefined) return refused("suppressed_quota", block.reason);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    return yield* defer(
      block.reason,
      retry.atMs === undefined ? Infinity : Math.max(1, retry.atMs - now),
      retry.kind === "settlement",
    );
  }
  const quota = yield* readDeliveryQuotaInTx(grant, rule, generation, ms, clock.originMs);
  // Pre-migration rows have no exact claim timestamp. updated_at is only a conservative
  // upper bound, never backfilled as a claim fact. Missing/future clock evidence reserves
  // the full window from process start, not every historical claim forever.
  if (quota !== undefined) {
    const delays = [
      ...(quota.grantRuns >= ceiling.maxRunsPerWindow
        ? [quota.grantDelay ?? ceiling.quotaWindowMs]
        : []),
      ...(quota.ruleRuns >= rule.maxWakesPerWindow ? [quota.ruleDelay ?? rule.quotaWindowMs] : []),
      ...(quota.recent > 0 ? [quota.recentDelay ?? ceiling.minIntervalMs] : []),
    ];
    if (delays.length > 0)
      return yield* defer(
        "The Automation cadence or run quota is exhausted; waiting for its window",
        Math.max(...delays),
      );
    if (quota.inFlight >= ceiling.maxConcurrency)
      return yield* defer("The Automation concurrency limit is occupied", Infinity, true);
  }
  return undefined;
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

const prepareAuthorizedClaim = Effect.fn("ObservationExecution.prepareAuthorizedClaim")(function* (
  delivery: ObservationDelivery,
  rule: ObservationRule,
  target: NonNullable<Effect.Success<ReturnType<typeof authorizeObservationRuleTarget>>>,
  authorized: Extract<Effect.Success<ReturnType<typeof readClaimMembers>>, { kind: "authorized" }>,
) {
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
  if ((yield* readCausalFanOut(sealedAction.causalRootId)) >= target.grant.ceiling.maxFanOut)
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
  // This check also runs in the final admission transaction after the worker thread exits.
  const transform = target.grant.ceiling.summaryTransform;
  const program = transform
    ? yield* getAuthorizedDocumentPackage({
        ...transform,
        botId: target.botId,
        summary: true,
      }).pipe(Effect.catchTags({ DocumentRegistryError: () => Effect.undefined }))
    : undefined;
  if (transform && !program)
    return refused("denied_auth", "The authorized summary extension is unavailable");
  return { kind: "ready", delivery, rule, target, sealedAction, header, program, refs } as const;
});

export const readClaim = Effect.fn("ObservationExecution.readClaim")(function* (
  deliveryId: string,
) {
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
  const bucket = decodeBucket(delivery.coalesceKey);
  if (
    delivery.timingGeneration === generation &&
    (delivery.dueMonoMs ?? 0) > ms &&
    !(Option.isSome(bucket) && bucket.value.waitForSettlement)
  )
    return;
  const rule = (yield* listObservationRulesInTx(delivery.subscriptionId)).find(
    (candidate) => candidate.ruleId === delivery.ruleId,
  );
  if (rule?.status === "paused")
    return refused("withheld_rule_paused", "The Automation rule is paused");
  if (
    subscription?.status !== "active" ||
    rule?.status !== "active" ||
    rule.version !== delivery.ruleVersion ||
    !matchesDeliveryGrant(rule, delivery)
  )
    return refused("denied_auth", "The subscription, rule, or grant has changed");
  if (Option.isNone(bucket))
    return refused("suppressed_offline", "Pre-existing delivery has no valid timing provenance");
  if (bucket.value.awaitingCoverage) return;
  if (
    (bucket.value.offline || delivery.timingGeneration !== generation) &&
    !rule.offlineCatchupEnabled
  )
    return refused("suppressed_offline", "Offline catch-up is disabled");
  if (rule.executorKind === "bot_worker" && rule.action.audience.kind === "restricted_work")
    return refused("denied_auth", "Worker automation does not support restricted_work audience");
  const target = yield* authorizeObservationRuleTarget(subscription, rule);
  if (target === undefined) return refused("denied_auth", "Execution authority is unavailable");
  if (rule.action.matterId !== undefined && !(yield* acceptsMatterWorkInTx(rule.action.matterId)))
    return refused("denied_auth", "The selected matter is unavailable for work");
  if (canonicalObservationSourceKind(subscription.sourceKind) === builtins.workflow)
    return refused("denied_auth", "The workflow fact has no trusted causal ancestry");
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const authorized = yield* readClaimMembers(
    delivery,
    subscription,
    rule,
    target.botId,
    bucket.value.expiries,
    now,
  );
  if (authorized.kind === "refused") return authorized;
  // The reviewed latest-state policy may supersede an obsolete scheduled
  // occurrence. Keep other source/each/lookup policies unchanged; neither a
  // snapshot coverage mode nor a newer unrelated entity implies permission.
  if (
    rule.action.eventHandling === "latest" &&
    canonicalObservationSourceKind(subscription.sourceKind) === builtins.schedule &&
    rule.offlineCatchupEnabled &&
    target.grant.ceiling.allowOfflineCatchup &&
    !(yield* isCurrentEventTargetInTx(authorized.last.eventId))
  )
    return refused("expired", "A newer scheduled event supersedes this latest-state delivery");
  const quotaRefusal = yield* checkDeliveryQuotaInTx(
    deliveryId,
    target.grant,
    rule,
    generation,
    ms,
    bucket.value,
    Math.min(
      ...authorized.members.map((member) => bucket.value.expiries[member.eventId] ?? Infinity),
    ) - now,
  );
  if (quotaRefusal !== undefined) return quotaRefusal;
  return yield* prepareAuthorizedClaim(delivery, rule, target, authorized);
});

export type ObservationClaim = Extract<
  Effect.Success<ReturnType<typeof readClaim>>,
  { kind: "ready" }
>;
