// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify the persisted body bytes synchronously inside SQLite transactions.
import * as NodeCrypto from "node:crypto";
import {
  BotId,
  EntityVersion,
  ObservationCorrelation,
  ObservationCursor,
  ObservationDelivery,
  ObservationDeliveryId,
  ObservationEvent,
  ObservationEventId,
  ObservationRule,
  ObservationSubscription,
  Revision,
  RoomId,
  SourceId,
  type ObservationRuleId,
  type ObservationSubscriptionId,
  type SourceOwner,
} from "@exodus/contracts/exodus";
import { ProjectId } from "@exodus/contracts";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { createFormalSource } from "../sources/sourceStore.ts";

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
const encodeSchedule = Schema.encodeEffect(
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
  return sub;
});

const readSubscriptionInTx = Effect.fn("ObservationStore.readSubscription")(function* (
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
    return updated === undefined ? undefined : EntityVersion.make(updated.version);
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

export const upsertCursorInTx = Effect.fn("ObservationStore.upsertCursor")(function* (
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
  return cursor;
});

interface DueKey {
  readonly nextDueAt: string;
  readonly subscriptionId: ObservationSubscriptionId;
}

const botlessScheduleMatches = (sql: SqlClient.SqlClient) =>
  sql`source_kind = 'schedule' AND exclusive_bot_id IS NULL AND owner_kind <> 'bot_private'`;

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
      ${botlessScheduleOnly ? sql`AND ${botlessScheduleMatches(sql)}` : sql``}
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
      WHERE status = 'active' AND next_due_at IS NOT NULL AND ${botlessScheduleMatches(sql)}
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
  ) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`
      SELECT ${subscriptionColumns(sql)} FROM exodus_observation_subscriptions
      WHERE status = 'active' AND source_kind = ${key.sourceKind} AND target_key = ${key.targetKey}
        AND credential_scope_key = ${key.credentialScopeKey} AND filter_digest = ${key.filterDigest}
      ORDER BY subscription_id
    `.pipe(NodeSqliteClient.readOnly);
    return yield* Effect.forEach(rows, (row) => decodeSubscriptionRow(row));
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
    SELECT event_id AS eventId, subscription_id AS subscriptionId, dedupe_key AS dedupeKey,
           source_id AS sourceId, source_revision AS revision, occurred_at AS occurredAt,
           received_at AS receivedAt, relay_received_at AS relayReceivedAt, summary_title AS summaryTitle,
           payload_json AS payloadJson, created_at AS createdAt
    FROM exodus_observation_events WHERE subscription_id = ${subscriptionId} AND dedupe_key = ${dedupeKey}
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
      received_at, relay_received_at, summary_title, payload_json, created_at
    ) VALUES (
      ${eventId}, ${subscriptionId}, ${event.dedupeKey}, ${sourceRef.sourceId}, ${sourceRef.revision},
      ${event.occurredAt}, ${event.receivedAt}, ${event.relayReceivedAt}, ${event.summaryTitle},
      ${payload}, ${createdAt}
    )
  `;
});

export const recordObservationFactInTx = Effect.fn("ObservationStore.recordFact")(function* (
  input: Omit<ObservationEvent, "eventId" | "sourceRef"> & {
    readonly expectedSubscriptionVersion: EntityVersion;
    readonly cursor: Omit<
      Parameters<typeof upsertCursorInTx>[0],
      "subscriptionId" | "expectedSubscriptionVersion"
    >;
    readonly notificationView?: boolean;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const { subscriptionId, dedupeKey } = input;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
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
      const cursor = yield* upsertCursorInTx({
        ...input.cursor,
        subscriptionId,
        expectedSubscriptionVersion: subscription.version,
      });
      if (input.notificationView) yield* recordNotificationViewInTx(event);
      return { kind: "recorded", event, cursor } as const;
    }),
  );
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
  return rows.length > 0;
});

export const createRuleInTx = Effect.fn("ObservationStore.createRule")(function* (
  input: Omit<ObservationRule, "version">,
) {
  const sql = yield* SqlClient.SqlClient;
  const rule = yield* decodeRule({ ...input, version: 1 });
  yield* sql`
    INSERT INTO exodus_observation_rules (
      rule_id, subscription_id, executor_kind, responsible_bot_id, target_conversation_id,
      target_project_id, workflow_name, coalesce_window_ms, offline_catchup_enabled,
      max_wakes_per_window, quota_window_ms, status, version, created_at, updated_at
    ) VALUES (
      ${rule.ruleId}, ${rule.subscriptionId}, ${rule.executorKind}, ${rule.responsibleBotId},
      ${rule.targetConversationId}, ${rule.targetProjectId}, ${rule.workflowName}, ${rule.coalesceWindowMs},
      ${Number(rule.offlineCatchupEnabled)}, ${rule.maxWakesPerWindow}, ${rule.quotaWindowMs},
      ${rule.status}, ${rule.version}, ${rule.createdAt}, ${rule.updatedAt}
    )
  `;
  return rule;
});

export const recordDeliveryInTx = Effect.fn("ObservationStore.recordDelivery")(function* (
  input: ObservationDelivery,
) {
  const sql = yield* SqlClient.SqlClient;
  const delivery = yield* decodeDelivery(input);
  const eventIds = yield* encodeEventIds(delivery.eventIds);
  const sourceRefs = yield* encodeSourceRefs(delivery.sourceRefs);
  const rows = yield* sql`
    INSERT INTO exodus_observation_deliveries (
      delivery_id, subscription_id, rule_id, channel, coalesce_key, event_ids_json,
      source_refs_json, status, execution_ref, reason, created_at, updated_at
    ) VALUES (
      ${delivery.deliveryId}, ${delivery.subscriptionId}, ${delivery.ruleId}, ${delivery.channel},
      ${delivery.coalesceKey}, ${eventIds}, ${sourceRefs},
      ${delivery.status}, ${delivery.executionRef}, ${delivery.reason}, ${delivery.createdAt}, ${delivery.updatedAt}
    ) ON CONFLICT(subscription_id, channel, coalesce_key) DO NOTHING RETURNING delivery_id
  `;
  return rows.length > 0;
});

export const listBotObservationOwnershipInTx = Effect.fn("ObservationStore.listBotOwnership")(
  function* (botId: BotId) {
    const sql = yield* SqlClient.SqlClient;
    const subscriptions = yield* sql<Pick<ObservationSubscription, "subscriptionId" | "status">>`
      SELECT subscription_id AS subscriptionId, status FROM exodus_observation_subscriptions
      WHERE exclusive_bot_id = ${botId} ORDER BY subscription_id
    `.pipe(NodeSqliteClient.readOnly);
    const rules = yield* sql<{ ruleId: ObservationRuleId; status: ObservationRule["status"] }>`
      SELECT rule_id AS ruleId, status FROM exodus_observation_rules
      WHERE responsible_bot_id = ${botId} ORDER BY rule_id
    `.pipe(NodeSqliteClient.readOnly);
    return { subscriptions, rules };
  },
);

export const settleBotObservationOwnershipInTx = Effect.fn("ObservationStore.settleBotOwnership")(
  function* (botId: BotId, action: "pause" | "unbind", now: string) {
    const sql = yield* SqlClient.SqlClient;
    const updatedAt = yield* decodeInstant(now);
    const pause = action === "pause";
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
        UPDATE exodus_observation_subscriptions
        SET status = ${pause ? "paused" : "deleted"}, updated_at = ${updatedAt}, version = version + 1
        WHERE exclusive_bot_id = ${botId}
          AND ${pause ? sql`status = 'active'` : sql`status <> 'deleted'`}
      `;
        yield* sql`
        UPDATE exodus_observation_rules
        SET status = ${pause ? "paused" : "unbound"}, updated_at = ${updatedAt}, version = version + 1
        WHERE responsible_bot_id = ${botId}
          AND ${pause ? sql`status = 'active'` : sql`status IN ('active', 'paused')`}
      `;
      }),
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
        AND next_due_at = ${current.nextDueAt} AND status = 'active' AND ${botlessScheduleMatches(sql)}
      RETURNING version
    `;
    if (rows.length === 0)
      return yield* new ObservationWriteConflict({ subscriptionId: current.subscriptionId });
  },
);

const recordNotificationViewInTx = Effect.fn("ObservationStore.recordNotificationView")(function* (
  event: ObservationEvent,
) {
  const inserted = yield* recordDeliveryInTx({
    deliveryId: ObservationDeliveryId.make(NodeCrypto.randomUUID()),
    subscriptionId: event.subscriptionId,
    ruleId: null,
    channel: "notification_view",
    coalesceKey: event.dedupeKey,
    eventIds: [event.eventId],
    sourceRefs: [event.sourceRef],
    status: "pending",
    executionRef: null,
    reason: null,
    createdAt: event.createdAt,
    updatedAt: event.createdAt,
  });
  if (!inserted)
    return yield* new ObservationWriteConflict({ subscriptionId: event.subscriptionId });
});
