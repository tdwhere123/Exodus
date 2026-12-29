// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify the persisted body bytes synchronously inside SQLite transactions.
import * as NodeCrypto from "node:crypto";
import {
  BotId,
  EntityVersion,
  ObservationDeliveryId,
  ObservationEventId,
  Revision,
  RoomId,
  SourceId,
  NonNegativeInt,
  ProjectId,
  type ObservationSubscriptionId,
  type RequestId,
} from "@exodus/contracts/protocol/identity";
import { AutomationRuleAction, AutomationRuleProposal } from "@exodus/contracts/automation";
import {
  ObservationCorrelation,
  ObservationCursor,
  ObservationDelivery,
  ObservationEvent,
  ObservationProjectionChange,
  ObservationRule,
  ObservationSubscription,
  SealedObservationAction,
} from "@exodus/contracts/observation";
import type { SourceOwner } from "@exodus/contracts/source";
import { BUILTIN_OBSERVATION_SOURCE_KINDS as builtins } from "@exodus/observation-core/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { createFormalSource } from "../../source/reader/sourceStore.ts";
import * as DomainEvents from "../../platform/sqlite/DomainEvents.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { ObservationExecutionDueHint } from "../../platform/clock/SchedulerDueHints.ts";
import { sourceKindAliases } from "../subscription/sourceKindSupport.ts";

class ObservationWriteConflict extends Schema.TaggedError<ObservationWriteConflict>()(
  "ObservationWriteConflict",
  { subscriptionId: ObservationSubscription.fields.subscriptionId },
) {}

const SubscriptionRow = Schema.Struct({
  ...ObservationSubscription.fields,
  schedule: Schema.NullOr(Schema.fromJsonString(ObservationSubscription.fields.schedule)),
}).pipe(Schema.decodeTo(ObservationSubscription));
const decodeSubscriptionRow = Schema.decodeUnknownEffect(SubscriptionRow);
const decodeSubscription = Schema.decodeUnknownEffect(ObservationSubscription);
const decodeInstant = Schema.decodeUnknownEffect(ObservationSubscription.fields.updatedAt);
const decodeCursor = Schema.decodeUnknownEffect(ObservationCursor);
const decodeEvent = Schema.decodeUnknownEffect(ObservationEvent);
const decodeRule = Schema.decodeUnknownEffect(ObservationRule);
const decodeCorrelation = Schema.decodeUnknownEffect(ObservationCorrelation);
const decodeDelivery = Schema.decodeUnknownEffect(ObservationDelivery);
export const encodeSchedule = Schema.encodeEffect(
  Schema.fromJsonString(ObservationSubscription.fields.schedule),
);
const encodeEventIds = Schema.encodeEffect(
  Schema.fromJsonString(ObservationDelivery.fields.eventIds),
);
const encodeSourceRefs = Schema.encodeEffect(
  Schema.fromJsonString(ObservationDelivery.fields.sourceRefs),
);
const encodePayload = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const decodePayload = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
const RuleActionJson = Schema.fromJsonString(AutomationRuleAction);
const ProposalJson = Schema.fromJsonString(AutomationRuleProposal);
const SealedActionJson = Schema.fromJsonString(SealedObservationAction);
const encodeChange = Schema.encodeEffect(Schema.fromJsonString(ObservationProjectionChange));

export const workflowMilestoneSubscriptionPrefix = "workflow:";
export const workflowTriggerSubscriptionPrefixes = [
  "workflow-trigger:",
  // Trigger accounting serializes [serializedTriggerTarget, projectId].
  String.raw`["[\"`,
] as const;

const processGeneration = uuidV4Unsafe();
export class ObservationProcessGeneration extends Context.Reference<string>(
  "@exodus/server/observation/truth/observationStore/ObservationProcessGeneration",
  { defaultValue: () => processGeneration },
) {}

export const appendObservationChangeInTx = Effect.fn("ObservationStore.appendChange")(function* (
  change: ObservationProjectionChange,
  occurredAt: string,
  requestId: RequestId | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  if (change.kind === "upsert" && change.entity.entity === "event") {
    // Both fact writers publish here inside the fact transaction. Retain the producer after projection pruning.
    const generation = yield* ObservationProcessGeneration;
    yield* sql`
      UPDATE exodus_observation_events SET producer_generation = ${generation}
      WHERE event_id = ${change.entity.value.eventId} AND producer_generation IS NULL
    `;
  }
  const payload = yield* encodeChange(change);
  yield* DomainEvents.appendObservation(sql, [
    {
      eventId: uuidV4Unsafe(),
      requestId,
      occurredAt,
      payloadJson: payload,
    },
  ]);
});

export const notifyObservationCommitted = Effect.gen(function* () {
  const events = yield* Effect.serviceOption(OrchestrationEventStore);
  if (Option.isSome(events)) yield* events.value.notifyExodusCommitted;
});

function subscriptionColumns(sql: SqlClient.SqlClient) {
  return sql`subscription_id AS subscriptionId, source_kind AS sourceKind, target_key AS targetKey,
    credential_scope_key AS credentialScopeKey, filter_digest AS filterDigest, owner_kind AS ownerKind,
    owner_id AS ownerId, project_id AS projectId, exclusive_bot_id AS exclusiveBotId,
    schedule_json AS schedule, next_due_at AS nextDueAt, status, version,
    created_at AS createdAt, updated_at AS updatedAt`;
}

function sourceOwner(subscription: ObservationSubscription): SourceOwner {
  switch (subscription.ownerKind) {
    case "user_private":
      return { kind: "user_private" };
    case "project":
      return { kind: "project", projectId: ProjectId.make(subscription.ownerId) };
    case "room":
      return { kind: "room", roomId: RoomId.make(subscription.ownerId) };
    case "bot_private":
      return { kind: "bot_private", botId: BotId.make(subscription.ownerId) };
  }
}

export const createSubscriptionInTx = Effect.fn("ObservationStore.createSubscription")(function* (
  input: Omit<ObservationSubscription, "version">,
) {
  const sql = yield* SqlClient.SqlClient;
  const sub = yield* decodeSubscription({ ...input, version: 1 });
  const scheduleJson = sub.schedule === null ? null : yield* encodeSchedule(sub.schedule);
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest, owner_kind,
      owner_id, project_id, exclusive_bot_id, schedule_json, next_due_at, status, version,
      created_at, updated_at
    ) VALUES (
      ${sub.subscriptionId}, ${sub.sourceKind}, ${sub.targetKey}, ${sub.credentialScopeKey},
      ${sub.filterDigest}, ${sub.ownerKind}, ${sub.ownerId}, ${sub.projectId}, ${sub.exclusiveBotId},
      ${scheduleJson}, ${sub.nextDueAt}, ${sub.status},
      ${sub.version}, ${sub.createdAt}, ${sub.updatedAt}
    )
  `;
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "subscription", value: sub } },
    sub.updatedAt,
  );
  return sub;
});

export const readSubscriptionInTx = Effect.fn("ObservationStore.readSubscription")(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    SELECT ${subscriptionColumns(sql)} FROM exodus_observation_subscriptions
    WHERE subscription_id = ${subscriptionId}
  `.pipe(NodeSqliteClient.readOnly);
  return row === undefined ? undefined : yield* decodeSubscriptionRow(row);
});

export const updateSubscriptionStatusInTx = Effect.fn("ObservationStore.updateSubscriptionStatus")(
  function* (
    input: Pick<ObservationSubscription, "subscriptionId" | "status" | "updatedAt"> & {
      readonly expectedVersion: EntityVersion;
    },
  ) {
    const sql = yield* SqlClient.SqlClient;
    const updatedAt = yield* decodeInstant(input.updatedAt);
    const [updated] = yield* sql<{ version: number }>`
      UPDATE exodus_observation_subscriptions
      SET status = ${input.status}, updated_at = ${updatedAt}, version = version + 1
      WHERE subscription_id = ${input.subscriptionId} AND version = ${input.expectedVersion}
        AND status <> 'deleted'
      RETURNING version
    `;
    if (updated === undefined) return;
    const sub = yield* readSubscriptionInTx(input.subscriptionId);
    if (sub !== undefined)
      yield* appendObservationChangeInTx(
        { kind: "upsert", entity: { entity: "subscription", value: sub } },
        updatedAt,
      );
    return EntityVersion.make(updated.version);
  },
);

export const readCursorInTx = Effect.fn("ObservationStore.readCursor")(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    SELECT subscription_id AS subscriptionId, cursor_value AS cursorValue, coverage_mode AS coverageMode,
           covered_from_at AS coveredFromAt, covered_through_at AS coveredThroughAt,
           gap_reason AS gapReason, last_sync_at AS lastSyncAt, version
    FROM exodus_observation_cursors WHERE subscription_id = ${subscriptionId}
  `.pipe(NodeSqliteClient.readOnly);
  return row === undefined ? undefined : yield* decodeCursor(row);
});

const writeCursor = Effect.fn("ObservationStore.writeCursor")(function* (
  input: Omit<ObservationCursor, "version"> & {
    readonly expectedVersion: EntityVersion | null;
    readonly expectedSubscriptionVersion: EntityVersion;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const cursor = yield* decodeCursor({ ...input, version: (input.expectedVersion ?? 0) + 1 });
  const {
    subscriptionId,
    cursorValue,
    coverageMode,
    coveredFromAt,
    coveredThroughAt,
    gapReason,
    lastSyncAt,
  } = cursor;
  const subscriptionIsCurrent = sql`EXISTS (
    SELECT 1 FROM exodus_observation_subscriptions WHERE subscription_id = ${subscriptionId}
      AND version = ${input.expectedSubscriptionVersion} AND status = 'active'
  )`;
  const rows = yield* input.expectedVersion === null
    ? sql`
        INSERT INTO exodus_observation_cursors (
          subscription_id, cursor_value, coverage_mode, covered_from_at, covered_through_at,
          gap_reason, last_sync_at, version
        ) SELECT
          ${subscriptionId}, ${cursorValue}, ${coverageMode}, ${coveredFromAt}, ${coveredThroughAt},
          ${gapReason}, ${lastSyncAt}, ${cursor.version}
        WHERE ${subscriptionIsCurrent}
        ON CONFLICT(subscription_id) DO NOTHING RETURNING version
      `
    : sql`
        UPDATE exodus_observation_cursors SET
          cursor_value = ${cursorValue}, coverage_mode = ${coverageMode}, covered_from_at = ${coveredFromAt},
          covered_through_at = ${coveredThroughAt}, gap_reason = ${gapReason}, last_sync_at = ${lastSyncAt},
          version = ${cursor.version}
        WHERE subscription_id = ${subscriptionId} AND version = ${input.expectedVersion}
          AND ${subscriptionIsCurrent}
        RETURNING version
      `;
  if (rows.length === 0) return yield* new ObservationWriteConflict({ subscriptionId });
  const interval = {
    subscriptionId,
    cursorVersion: Revision.make(cursor.version),
    intervalOrdinal: NonNegativeInt.make(0),
    coverageMode,
    coveredFromAt,
    coveredThroughAt,
    gapReason,
    createdAt: lastSyncAt,
  };
  yield* sql`
    INSERT INTO exodus_observation_coverage_intervals (
      subscription_id, cursor_version, interval_ordinal, coverage_mode,
      covered_from_at, covered_through_at, gap_reason, created_at
    )
    VALUES (
      ${subscriptionId}, ${cursor.version}, 0, ${coverageMode},
      ${coveredFromAt}, ${coveredThroughAt}, ${gapReason}, ${lastSyncAt}
    )
  `;
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "cursor", value: cursor } },
    lastSyncAt,
  );
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "coverage_interval", value: interval } },
    lastSyncAt,
  );
  return cursor;
});

export const upsertCursorInTx = Effect.fn("ObservationStore.upsertCursor")(function* (
  input: Parameters<typeof writeCursor>[0],
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(writeCursor(input));
});

interface DueKey {
  readonly nextDueAt: string;
  readonly subscriptionId: ObservationSubscriptionId;
}

const scheduleKinds = sourceKindAliases(builtins.schedule);
const independentScheduleMatches = (sql: SqlClient.SqlClient) =>
  sql`source_kind IN ${sql.in(scheduleKinds)}
  AND instr(subscription_id, '["scheduled-task",') <> 1`;
export const activeCollectionOwnerFilter = (sql: SqlClient.SqlClient) => sql`
  (
    exodus_observation_subscriptions.exclusive_bot_id IS NULL
    OR EXISTS (
      SELECT 1 FROM exodus_bots AS bot
      WHERE bot.bot_id = exodus_observation_subscriptions.exclusive_bot_id
        AND bot.lifecycle = 'active'
        AND bot.deletion_barrier_at IS NULL
    )
  )
  AND (
    exodus_observation_subscriptions.owner_kind <> 'bot_private'
    OR EXISTS (
      SELECT 1 FROM exodus_bots AS bot
      WHERE bot.bot_id = exodus_observation_subscriptions.owner_id
        AND bot.lifecycle = 'active'
        AND bot.deletion_barrier_at IS NULL
    )
  )
  AND (exodus_observation_subscriptions.project_id IS NULL OR EXISTS (
    SELECT 1 FROM exodus_projects p
    WHERE p.project_id = exodus_observation_subscriptions.project_id AND p.deleted_at IS NULL
  ))
`;

export const hasActiveSubscriptionOwnerInTx = Effect.fn(
  "ObservationStore.hasActiveSubscriptionOwner",
)(function* (
  sub: Pick<ObservationSubscription, "projectId" | "exclusiveBotId" | "ownerKind" | "ownerId">,
) {
  if (sub.projectId === null && sub.exclusiveBotId === null && sub.ownerKind !== "bot_private")
    return true;
  const sql = yield* SqlClient.SqlClient;
  // Apply the scan predicate to the candidate owner even before a subscription row exists.
  const [active] = yield* sql`
    SELECT 1 FROM (
      SELECT ${sub.projectId} AS project_id, ${sub.exclusiveBotId} AS exclusive_bot_id,
        ${sub.ownerKind} AS owner_kind, ${sub.ownerId} AS owner_id
    ) AS exodus_observation_subscriptions
    WHERE ${activeCollectionOwnerFilter(sql)}
  `.pipe(NodeSqliteClient.readOnly);
  return active !== undefined;
});

export const readActiveSubscriptionInTx = Effect.fn("ObservationStore.readActiveSubscription")(
  function* (subscriptionId: ObservationSubscriptionId, expectedVersion?: EntityVersion) {
    const sub = yield* readSubscriptionInTx(subscriptionId);
    if (
      sub?.status !== "active" ||
      (expectedVersion !== undefined && sub.version !== expectedVersion)
    )
      return;
    return (yield* hasActiveSubscriptionOwnerInTx(sub)) ? sub : undefined;
  },
);

export const listDueSubscriptionsInTx = Effect.fn("ObservationStore.listDueSubscriptions")(
  function* (
    now: string,
    options: {
      readonly limit: number;
      readonly after?: DueKey;
      readonly botlessScheduleOnly?: boolean;
    },
  ) {
    const sql = yield* SqlClient.SqlClient;
    const { after, botlessScheduleOnly } = options;
    const limit = Math.min(256, Math.max(1, Math.trunc(options.limit) || 1));
    const rows = yield* sql`
    SELECT ${subscriptionColumns(sql)} FROM exodus_observation_subscriptions
    WHERE status = 'active' AND next_due_at IS NOT NULL AND next_due_at <= ${now}
      AND ${activeCollectionOwnerFilter(sql)}
      ${botlessScheduleOnly ? sql`AND ${independentScheduleMatches(sql)}` : sql``}
      ${after === undefined ? sql`` : sql`AND (next_due_at, subscription_id) > (${after.nextDueAt}, ${after.subscriptionId})`}
    ORDER BY next_due_at, subscription_id LIMIT ${limit}
  `.pipe(NodeSqliteClient.readOnly);
    return yield* Effect.forEach(rows, (row) =>
      decodeSubscriptionRow(row).pipe(Effect.map((sub) => ({ ...sub, nextDueAt: sub.nextDueAt! }))),
    );
  },
);

export const nextBotlessScheduleDueAt = Effect.fn("ObservationStore.nextBotlessScheduleDueAt")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ nextDueAt: string | null }>`
      SELECT MIN(next_due_at) AS nextDueAt FROM exodus_observation_subscriptions
      WHERE status = 'active' AND next_due_at IS NOT NULL
        AND ${activeCollectionOwnerFilter(sql)} AND ${independentScheduleMatches(sql)}
    `.pipe(NodeSqliteClient.readOnly);
    return row?.nextDueAt ?? null;
  },
);

export const findSharedSubscriptionsInTx = Effect.fn("ObservationStore.findSharedSubscriptions")(
  function* (
    key: Pick<
      ObservationSubscription,
      "sourceKind" | "targetKey" | "credentialScopeKey" | "filterDigest"
    >,
    options?: {
      readonly includePaused?: boolean;
      readonly matchesTarget?: (sub: ObservationSubscription) => boolean;
    },
  ) {
    const sql = yield* SqlClient.SqlClient;
    const matchesTarget = options?.matchesTarget;
    const matchTarget = matchesTarget
      ? sql`source_kind IN ${sql.in(sourceKindAliases(key.sourceKind))}`
      : sql`source_kind = ${key.sourceKind} AND target_key = ${key.targetKey}`;
    const rows = yield* sql`
      SELECT ${subscriptionColumns(sql)} FROM exodus_observation_subscriptions
      WHERE (status = 'active' OR (${options?.includePaused === true ? 1 : 0} = 1 AND status = 'paused'))
        AND ${matchTarget}
        AND credential_scope_key = ${key.credentialScopeKey} AND filter_digest = ${key.filterDigest}
      ORDER BY subscription_id
    `.pipe(NodeSqliteClient.readOnly);
    const subscriptions = yield* Effect.forEach(rows, (row) => decodeSubscriptionRow(row));
    return matchesTarget ? subscriptions.filter(matchesTarget) : subscriptions;
  },
);

export const observationPayloadDigest = (payloadJson: string) =>
  NodeCrypto.createHash("sha256").update(payloadJson).digest("hex");

const readFactInTx = Effect.fn("ObservationStore.readFact")(function* (
  subscriptionId: ObservationSubscriptionId,
  dedupeKey: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ payloadJson: string; sourceId: string; revision: number }>`
    SELECT event_id AS eventId, e.subscription_id AS subscriptionId, dedupe_key AS dedupeKey,
           source_id AS sourceId, source_revision AS revision, occurred_at AS occurredAt,
           received_at AS receivedAt, relay_received_at AS relayReceivedAt, summary_title AS summaryTitle,
           payload_json AS payloadJson, e.created_at AS createdAt
    FROM exodus_observation_events e
    JOIN exodus_observation_subscriptions s USING (subscription_id, collection_generation)
    WHERE e.subscription_id = ${subscriptionId} AND dedupe_key = ${dedupeKey}
  `.pipe(NodeSqliteClient.readOnly);
  if (row === undefined) return undefined;
  const { payloadJson, sourceId, revision, ...event } = row;
  return yield* decodeEvent({
    ...event,
    sourceRef: { sourceId, revision },
    payload: yield* decodePayload(payloadJson),
  });
});

const insertFactInTx = Effect.fn("ObservationStore.insertFact")(function* (
  event: ObservationEvent,
  owner: SourceOwner,
) {
  const sql = yield* SqlClient.SqlClient;
  const { subscriptionId, eventId, sourceRef, createdAt } = event;
  const payload = yield* encodePayload(event.payload);
  yield* createFormalSource({
    ...sourceRef,
    owner,
    author: { kind: "system" },
    locator: { kind: "environment_event", subscriptionId, eventId },
    digest: observationPayloadDigest(payload),
    publicationStatus: "committed",
    createdAt,
    metadata: {
      resourceKind: "event",
      mimeType: "application/json",
      byteSize: Buffer.byteLength(payload),
      location: { kind: "inline_data" },
    },
  });
  yield* sql`
    INSERT INTO exodus_observation_events (
      event_id, subscription_id, dedupe_key, source_id, source_revision, occurred_at,
      received_at, relay_received_at, summary_title, payload_json, created_at, collection_generation
    )
    SELECT ${eventId}, subscription_id, ${event.dedupeKey}, ${sourceRef.sourceId}, ${sourceRef.revision},
      ${event.occurredAt}, ${event.receivedAt}, ${event.relayReceivedAt}, ${event.summaryTitle},
      ${payload}, ${createdAt}, collection_generation
    FROM exodus_observation_subscriptions WHERE subscription_id = ${subscriptionId}
  `;
});

type ObservationFactInput = Omit<ObservationEvent, "eventId" | "sourceRef"> & {
  readonly expectedSubscriptionVersion: EntityVersion;
  readonly cursor: Omit<
    Parameters<typeof upsertCursorInTx>[0],
    "subscriptionId" | "expectedSubscriptionVersion"
  >;
  readonly notificationView?: boolean;
};

const writeObservationFact = Effect.fn("ObservationStore.writeFact")(function* (
  input: ObservationFactInput,
) {
  const { subscriptionId, dedupeKey } = input;
  const subscription = yield* readSubscriptionInTx(subscriptionId);
  if (
    subscription?.status !== "active" ||
    subscription.version !== input.expectedSubscriptionVersion
  ) {
    return yield* new ObservationWriteConflict({ subscriptionId });
  }
  const existing = yield* readFactInTx(subscriptionId, dedupeKey);
  if (existing !== undefined) return { kind: "duplicate", event: existing } as const;

  const event = yield* decodeEvent({
    ...input,
    eventId: ObservationEventId.make(uuidV4Unsafe()),
    sourceRef: { sourceId: SourceId.make(uuidV4Unsafe()), revision: Revision.make(1) },
  });
  yield* insertFactInTx(event, sourceOwner(subscription));
  const cursor = yield* writeCursor({
    ...input.cursor,
    subscriptionId,
    expectedSubscriptionVersion: subscription.version,
  });
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "event", value: event } },
    event.createdAt,
  );
  if (input.notificationView) yield* recordNotificationViewInTx(event);
  return { kind: "recorded", event, cursor } as const;
});

export const recordObservationFactsInTx = Effect.fn("ObservationStore.recordFacts")(function* (
  inputs: ReadonlyArray<ObservationFactInput>,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.forEach(inputs, writeObservationFact, { concurrency: 1 }),
  );
});

export const recordObservationFactInTx = Effect.fn("ObservationStore.recordFact")(function* (
  input: ObservationFactInput,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(writeObservationFact(input));
});

export const recordCorrelationInTx = Effect.fn("ObservationStore.recordCorrelation")(function* (
  input: ObservationCorrelation,
) {
  const sql = yield* SqlClient.SqlClient;
  const edge = yield* decodeCorrelation(input);
  const rows = yield* sql`
    INSERT INTO exodus_observation_correlations (correlation_id, event_id, target_kind, target_id, created_at)
    VALUES (${edge.correlationId}, ${edge.eventId}, ${edge.targetKind}, ${edge.targetId}, ${edge.createdAt})
    ON CONFLICT(event_id, target_kind, target_id) DO NOTHING RETURNING correlation_id
  `;
  if (rows.length > 0)
    yield* appendObservationChangeInTx(
      { kind: "upsert", entity: { entity: "correlation", value: edge } },
      edge.createdAt,
    );
  return rows.length > 0;
});

const encodeRuleAction = Schema.encodeEffect(RuleActionJson);
const decodeRuleAction = Schema.decodeUnknownEffect(RuleActionJson);
const NullableProposalJson = Schema.NullOr(ProposalJson);
const encodeNullableProposal = Schema.encodeEffect(NullableProposalJson);
const decodeNullableProposal = Schema.decodeUnknownEffect(NullableProposalJson);
const encodeNullableSealedAction = Schema.encodeEffect(Schema.NullOr(SealedActionJson));

export const createRuleInTx = Effect.fn("ObservationStore.createRule")(function* (
  input: Omit<ObservationRule, "version">,
) {
  const sql = yield* SqlClient.SqlClient;
  const rule = yield* decodeRule({ ...input, version: 1 });
  const action = yield* encodeRuleAction(rule.action);
  const proposal = yield* encodeNullableProposal(rule.pendingProposal);
  const reportTargetConversationId =
    rule.reportTargetConversationId ?? rule.action.reportTargetConversationId ?? null;
  yield* sql`
    INSERT INTO exodus_observation_rules (
      rule_id, subscription_id, executor_kind, responsible_bot_id, creator_kind, grant_id,
      grant_revision, action_json, pending_proposal_json, resume_after_sequence,
      target_project_id, report_target_conversation_id, workflow_name, coalesce_window_ms,
      offline_catchup_enabled, max_wakes_per_window, quota_window_ms, status, version, created_at, updated_at
    ) VALUES (
      ${rule.ruleId}, ${rule.subscriptionId}, ${rule.executorKind}, ${rule.responsibleBotId},
      ${rule.creatorKind}, ${rule.grantId}, ${rule.grantRevision}, ${action}, ${proposal}, ${rule.resumeAfterSequence},
      ${rule.targetProjectId}, ${reportTargetConversationId}, ${rule.workflowName}, ${rule.coalesceWindowMs},
      ${Number(rule.offlineCatchupEnabled)}, ${rule.maxWakesPerWindow}, ${rule.quotaWindowMs},
      ${rule.status}, ${rule.version}, ${rule.createdAt}, ${rule.updatedAt}
    )
  `;
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "rule", value: rule } },
    rule.updatedAt,
  );
  return rule;
});

export const readObservationRuleInTx = Effect.fn("ObservationStore.readRule")(function* (
  ruleId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    SELECT rule_id AS ruleId, subscription_id AS subscriptionId, executor_kind AS executorKind,
      responsible_bot_id AS responsibleBotId, creator_kind AS creatorKind,
      grant_id AS grantId, grant_revision AS grantRevision, action_json AS actionJson,
      pending_proposal_json AS pendingProposalJson, resume_after_sequence AS resumeAfterSequence,
      target_project_id AS targetProjectId,
      report_target_conversation_id AS reportTargetConversationId,
      workflow_name AS workflowName,
      coalesce_window_ms AS coalesceWindowMs, offline_catchup_enabled AS offlineCatchupEnabled,
      max_wakes_per_window AS maxWakesPerWindow, quota_window_ms AS quotaWindowMs,
      status, version, created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_observation_rules WHERE rule_id = ${ruleId}
  `;
  if (row === undefined) return undefined;
  const { actionJson, pendingProposalJson, reportTargetConversationId, ...rest } = row;
  return yield* decodeRule({
    ...rest,
    ...(reportTargetConversationId === null ? {} : { reportTargetConversationId }),
    action: yield* decodeRuleAction(actionJson),
    pendingProposal: yield* decodeNullableProposal(pendingProposalJson),
    offlineCatchupEnabled: rest.offlineCatchupEnabled === 1,
  });
});

export const listObservationRulesInTx = Effect.fn("ObservationStore.listRules")(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT rule_id AS ruleId, subscription_id AS subscriptionId, executor_kind AS executorKind,
      responsible_bot_id AS responsibleBotId, creator_kind AS creatorKind,
      grant_id AS grantId, grant_revision AS grantRevision, action_json AS actionJson,
      pending_proposal_json AS pendingProposalJson, resume_after_sequence AS resumeAfterSequence,
      target_project_id AS targetProjectId,
      report_target_conversation_id AS reportTargetConversationId,
      workflow_name AS workflowName,
      coalesce_window_ms AS coalesceWindowMs, offline_catchup_enabled AS offlineCatchupEnabled,
      max_wakes_per_window AS maxWakesPerWindow, quota_window_ms AS quotaWindowMs,
      status, version, created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_observation_rules WHERE subscription_id = ${subscriptionId}
    ORDER BY rule_id
  `.pipe(NodeSqliteClient.readOnly);
  return yield* Effect.forEach(
    rows,
    ({ actionJson, pendingProposalJson, reportTargetConversationId, ...row }) =>
      Effect.gen(function* () {
        return yield* decodeRule({
          ...row,
          ...(reportTargetConversationId === null ? {} : { reportTargetConversationId }),
          action: yield* decodeRuleAction(actionJson),
          pendingProposal: yield* decodeNullableProposal(pendingProposalJson),
          offlineCatchupEnabled: row.offlineCatchupEnabled === 1,
        });
      }),
  );
});

export const recordDeliveryInTx = Effect.fn("ObservationStore.recordDelivery")(function* (
  input: ObservationDelivery,
) {
  const sql = yield* SqlClient.SqlClient;
  const [eventId] = input.eventIds;
  const delivery = yield* decodeDelivery(
    input.channel === "notification_view" && input.eventIds.length === 1 && eventId !== undefined
      ? { ...input, coalesceKey: eventId }
      : input,
  );
  const eventIds = yield* encodeEventIds(delivery.eventIds);
  const sourceRefs = yield* encodeSourceRefs(delivery.sourceRefs);
  const sealedAction = yield* encodeNullableSealedAction(delivery.sealedAction);
  const rows = yield* sql`
    INSERT INTO exodus_observation_deliveries (
      delivery_id, subscription_id, rule_id, rule_version, channel, grant_id, grant_revision,
      coalesce_key, event_ids_json, sealed_action_json, timing_generation, due_mono_ms,
      claim_generation, claimed_mono_ms,
      source_refs_json, status, execution_ref, reason, created_at, updated_at
    ) VALUES (
      ${delivery.deliveryId}, ${delivery.subscriptionId}, ${delivery.ruleId}, ${delivery.ruleVersion},
      ${delivery.channel}, ${delivery.grantId}, ${delivery.grantRevision}, ${delivery.coalesceKey},
      ${eventIds}, ${sealedAction}, ${delivery.timingGeneration}, ${delivery.dueMonoMs},
      ${delivery.claimGeneration}, ${delivery.claimedMonoMs}, ${sourceRefs},
      ${delivery.status}, ${delivery.executionRef}, ${delivery.reason}, ${delivery.createdAt}, ${delivery.updatedAt}
    ) ON CONFLICT(subscription_id, channel, coalesce_key) DO NOTHING RETURNING delivery_id
  `;
  if (rows.length > 0) {
    yield* appendObservationChangeInTx(
      { kind: "upsert", entity: { entity: "delivery", value: delivery } },
      delivery.updatedAt,
    );
    const hint = yield* ObservationExecutionDueHint;
    if (hint !== undefined) yield* sql.afterCommit(hint.invalidate);
  }
  return rows.length > 0;
});

const DeliveryRow = Schema.Struct({
  ...ObservationDelivery.fields,
  eventIds: Schema.fromJsonString(ObservationDelivery.fields.eventIds),
  sourceRefs: Schema.fromJsonString(ObservationDelivery.fields.sourceRefs),
  sealedAction: Schema.NullOr(SealedActionJson),
}).pipe(Schema.decodeTo(ObservationDelivery));

const decodeDeliveryRow = Schema.decodeUnknownEffect(DeliveryRow);

export const readObservationDeliveryInTx = Effect.fn("ObservationStore.readDelivery")(function* (
  deliveryId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    SELECT delivery_id AS deliveryId, subscription_id AS subscriptionId, rule_id AS ruleId,
      rule_version AS ruleVersion, channel, grant_id AS grantId, grant_revision AS grantRevision,
      coalesce_key AS coalesceKey, event_ids_json AS eventIds, source_refs_json AS sourceRefs,
      sealed_action_json AS sealedAction, timing_generation AS timingGeneration,
      due_mono_ms AS dueMonoMs, claim_generation AS claimGeneration, claimed_mono_ms AS claimedMonoMs,
      status, execution_ref AS executionRef, reason, created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_observation_deliveries WHERE delivery_id = ${deliveryId}
  `;
  return row === undefined ? undefined : yield* decodeDeliveryRow(row);
});

export const appendObservationDeliveryInTx = Effect.fn("ObservationStore.appendDelivery")(
  function* (deliveryId: string) {
    const value = yield* readObservationDeliveryInTx(deliveryId);
    if (value !== undefined)
      yield* appendObservationChangeInTx(
        { kind: "upsert", entity: { entity: "delivery", value } },
        value.updatedAt,
      );
  },
);

export const advanceScheduledSubscriptionInTx = Effect.fn("ObservationStore.advanceSchedule")(
  function* (
    current: DueKey & { readonly version: EntityVersion },
    nextDueAt: string | null,
    now: string,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const dueAt = nextDueAt === null ? null : yield* decodeInstant(nextDueAt);
    const updatedAt = yield* decodeInstant(now);
    const rows = yield* sql`
      UPDATE exodus_observation_subscriptions
      SET next_due_at = ${dueAt}, updated_at = ${updatedAt}, version = version + 1
      WHERE subscription_id = ${current.subscriptionId} AND version = ${current.version}
        AND next_due_at = ${current.nextDueAt} AND status = 'active'
        AND ${activeCollectionOwnerFilter(sql)} AND ${independentScheduleMatches(sql)}
      RETURNING version
    `;
    if (rows.length === 0)
      return yield* new ObservationWriteConflict({ subscriptionId: current.subscriptionId });
    const sub = yield* readSubscriptionInTx(current.subscriptionId);
    if (sub !== undefined)
      yield* appendObservationChangeInTx(
        { kind: "upsert", entity: { entity: "subscription", value: sub } },
        updatedAt,
      );
  },
);

export const recordNotificationViewInTx = Effect.fn("ObservationStore.recordNotificationView")(
  function* (
    event: Pick<ObservationEvent, "subscriptionId" | "eventId" | "sourceRef" | "createdAt">,
  ) {
    const inserted = yield* recordDeliveryInTx({
      deliveryId: ObservationDeliveryId.make(NodeCrypto.randomUUID()),
      subscriptionId: event.subscriptionId,
      ruleId: null,
      ruleVersion: null,
      grantId: null,
      grantRevision: null,
      sealedAction: null,
      timingGeneration: null,
      dueMonoMs: null,
      claimGeneration: null,
      claimedMonoMs: null,
      channel: "notification_view",
      coalesceKey: event.eventId,
      eventIds: [event.eventId],
      sourceRefs: [event.sourceRef],
      status: "delivered",
      executionRef: null,
      reason: null,
      createdAt: event.createdAt,
      updatedAt: event.createdAt,
    });
    if (!inserted)
      return yield* new ObservationWriteConflict({ subscriptionId: event.subscriptionId });
  },
);
