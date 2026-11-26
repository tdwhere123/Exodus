import {
  type InternalFault,
  ObservationCorrelation,
  ObservationCursor,
  ObservationDelivery,
  ObservationEvent,
  type ObservationProjectionSnapshot,
  type ObservationProjectionUpdate,
  ObservationRule,
  type ObservationSnapshotRequest,
  type ObservationSubscribeRequest,
  ObservationSubscription,
  type ObservationSubscriptionId,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { OrchestrationEventStore } from "../../persistence/OrchestrationEventStore.ts";

const SubscriptionRow = Schema.Struct({
  ...ObservationSubscription.fields,
  schedule: Schema.NullOr(Schema.fromJsonString(ObservationSubscription.fields.schedule)),
}).pipe(Schema.decodeTo(ObservationSubscription));

const decodeSubscriptionRow = Schema.decodeUnknownEffect(SubscriptionRow);
const decodeCursor = Schema.decodeUnknownEffect(ObservationCursor);
const decodeEvent = Schema.decodeUnknownEffect(ObservationEvent);
const decodeCorrelation = Schema.decodeUnknownEffect(ObservationCorrelation);
const decodeRule = Schema.decodeUnknownEffect(ObservationRule);
const decodeDelivery = Schema.decodeUnknownEffect(ObservationDelivery);
const decodePayload = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
const decodeEventIds = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ObservationDelivery.fields.eventIds),
);
const decodeSourceRefs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ObservationDelivery.fields.sourceRefs),
);

const asFault = (cause: unknown) =>
  Effect.logError("Exodus observation query failed", cause).pipe(
    Effect.andThen(Effect.fail({ _tag: "internal_fault" } as const satisfies InternalFault)),
  );

export class ObservationQuery extends Context.Service<
  ObservationQuery,
  {
    readonly snapshot: (
      request?: ObservationSnapshotRequest,
    ) => Effect.Effect<ObservationProjectionSnapshot, InternalFault>;
    readonly subscribe: (
      request?: ObservationSubscribeRequest,
    ) => Stream.Stream<ObservationProjectionUpdate, InternalFault>;
  }
>()("@exodus/server/exodus/observation/observationQuery") {}

function diffEntityList<T extends object>(
  prevItems: ReadonlyArray<T>,
  nextItems: ReadonlyArray<T>,
  keyOf: (item: T) => string,
  onUpsert: (item: T) => ObservationProjectionUpdate,
  onRemove?: (item: T) => ObservationProjectionUpdate,
): Array<ObservationProjectionUpdate> {
  const updates: Array<ObservationProjectionUpdate> = [];
  const prevByKey = new Map(prevItems.map((item) => [keyOf(item), item]));
  const nextKeys = new Set(nextItems.map(keyOf));
  for (const item of nextItems) {
    const prior = prevByKey.get(keyOf(item));
    if (prior === undefined || !Equal.equals(prior, item)) {
      updates.push(onUpsert(item));
    }
  }
  if (onRemove !== undefined) {
    for (const [key, prior] of prevByKey) {
      if (!nextKeys.has(key)) updates.push(onRemove(prior));
    }
  }
  return updates;
}

function diffObservationSnapshots(
  previous: ObservationProjectionSnapshot,
  next: ObservationProjectionSnapshot,
): ReadonlyArray<ObservationProjectionUpdate> {
  return [
    ...diffEntityList(
      previous.subscriptions ?? [],
      next.subscriptions ?? [],
      (item) => item.subscriptionId,
      (subscription) => ({ kind: "upsert_subscription", subscription }),
      (prior) => ({
        kind: "remove_subscription",
        subscriptionId: prior.subscriptionId,
        version: prior.version + 1,
      }),
    ),
    ...diffEntityList(
      previous.cursors ?? [],
      next.cursors ?? [],
      (item) => item.subscriptionId,
      (cursor) => ({ kind: "upsert_cursor", cursor }),
    ),
    ...diffEntityList(
      previous.events ?? [],
      next.events ?? [],
      (item) => item.eventId,
      (event) => ({ kind: "upsert_event", event }),
    ),
    ...diffEntityList(
      previous.correlations ?? [],
      next.correlations ?? [],
      (item) => item.correlationId,
      (correlation) => ({ kind: "upsert_correlation", correlation }),
      (prior) => ({ kind: "remove_correlation", correlationId: prior.correlationId }),
    ),
    ...diffEntityList(
      previous.rules ?? [],
      next.rules ?? [],
      (item) => item.ruleId,
      (rule) => ({ kind: "upsert_rule", rule }),
      (prior) => ({ kind: "remove_rule", ruleId: prior.ruleId, version: prior.version + 1 }),
    ),
    ...diffEntityList(
      previous.deliveries ?? [],
      next.deliveries ?? [],
      (item) => item.deliveryId,
      (delivery) => ({ kind: "upsert_delivery", delivery }),
    ),
  ];
}

const readSubscriptionsInTx = Effect.fn("ObservationQuery.readSubscriptions")(function* (
  sql: SqlClient.SqlClient,
  request: ObservationSnapshotRequest,
) {
  const rows = yield* sql`
    SELECT s.subscription_id AS subscriptionId, s.source_kind AS sourceKind, s.target_key AS targetKey,
           s.credential_scope_key AS credentialScopeKey, s.filter_digest AS filterDigest,
           s.owner_kind AS ownerKind, s.owner_id AS ownerId, s.project_id AS projectId,
           s.exclusive_bot_id AS exclusiveBotId, s.schedule_json AS schedule,
           s.next_due_at AS nextDueAt, s.status, s.version, s.created_at AS createdAt,
           s.updated_at AS updatedAt
    FROM exodus_observation_subscriptions AS s
    WHERE 1 = 1
      ${request.subscriptionId === undefined ? sql`` : sql`AND s.subscription_id = ${request.subscriptionId}`}
      ${
        request.botId === undefined
          ? sql``
          : sql`AND (
              s.exclusive_bot_id = ${request.botId}
              OR (s.owner_kind = 'bot_private' AND s.owner_id = ${request.botId})
              OR EXISTS (
                SELECT 1 FROM exodus_observation_rules AS r
                WHERE r.subscription_id = s.subscription_id
                  AND r.responsible_bot_id = ${request.botId}
              )
            )`
      }
    ORDER BY s.created_at ASC, s.subscription_id ASC
  `;
  return yield* Effect.forEach(rows, (row) => decodeSubscriptionRow(row));
});

const readCursorsAndEventsInTx = Effect.fn("ObservationQuery.readCursorsAndEvents")(function* (
  sql: SqlClient.SqlClient,
  subIds: ReadonlyArray<ObservationSubscriptionId>,
  hasFilter: boolean,
) {
  const cursorRows = yield* sql`
    SELECT subscription_id AS subscriptionId, cursor_value AS cursorValue,
           coverage_mode AS coverageMode, covered_from_at AS coveredFromAt,
           covered_through_at AS coveredThroughAt, gap_reason AS gapReason,
           last_sync_at AS lastSyncAt, version
    FROM exodus_observation_cursors
    ${hasFilter ? sql`WHERE subscription_id IN ${sql.in(subIds)}` : sql``}
    ORDER BY subscription_id ASC
  `;
  const cursors = yield* Effect.forEach(cursorRows, (row) => decodeCursor(row));

  const eventRows = yield* sql<{
    readonly eventId: string;
    readonly subscriptionId: string;
    readonly dedupeKey: string;
    readonly sourceId: string;
    readonly revision: number;
    readonly occurredAt: string;
    readonly receivedAt: string;
    readonly relayReceivedAt: string | null;
    readonly summaryTitle: string;
    readonly payloadJson: string;
    readonly createdAt: string;
  }>`
    SELECT event_id AS eventId, subscription_id AS subscriptionId, dedupe_key AS dedupeKey,
           source_id AS sourceId, source_revision AS revision, occurred_at AS occurredAt,
           received_at AS receivedAt, relay_received_at AS relayReceivedAt,
           summary_title AS summaryTitle, payload_json AS payloadJson, created_at AS createdAt
    FROM exodus_observation_events
    ${hasFilter ? sql`WHERE subscription_id IN ${sql.in(subIds)}` : sql``}
    ORDER BY occurred_at ASC, event_id ASC
  `;
  const events = yield* Effect.forEach(eventRows, ({ sourceId, revision, payloadJson, ...row }) =>
    Effect.flatMap(decodePayload(payloadJson), (payload) =>
      decodeEvent({ ...row, sourceRef: { sourceId, revision }, payload }),
    ),
  );
  return { cursors, events } as const;
});

const readRulesAndDeliveriesInTx = Effect.fn("ObservationQuery.readRulesAndDeliveries")(function* (
  sql: SqlClient.SqlClient,
  subIds: ReadonlyArray<ObservationSubscriptionId>,
  hasFilter: boolean,
  request: ObservationSnapshotRequest,
) {
  const ruleRows = yield* sql<{
    readonly ruleId: string;
    readonly subscriptionId: string;
    readonly executorKind: string;
    readonly responsibleBotId: string | null;
    readonly targetConversationId: string | null;
    readonly targetProjectId: string | null;
    readonly workflowName: string | null;
    readonly coalesceWindowMs: number;
    readonly offlineCatchupEnabled: number;
    readonly maxWakesPerWindow: number;
    readonly quotaWindowMs: number;
    readonly status: string;
    readonly version: number;
    readonly createdAt: string;
    readonly updatedAt: string;
  }>`
    SELECT rule_id AS ruleId, subscription_id AS subscriptionId, executor_kind AS executorKind,
           responsible_bot_id AS responsibleBotId, target_conversation_id AS targetConversationId,
           target_project_id AS targetProjectId, workflow_name AS workflowName,
           coalesce_window_ms AS coalesceWindowMs, offline_catchup_enabled AS offlineCatchupEnabled,
           max_wakes_per_window AS maxWakesPerWindow, quota_window_ms AS quotaWindowMs,
           status, version, created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_observation_rules
    WHERE 1 = 1
      ${hasFilter ? sql`AND subscription_id IN ${sql.in(subIds)}` : sql``}
      ${request.botId === undefined ? sql`` : sql`AND responsible_bot_id = ${request.botId}`}
    ORDER BY created_at ASC, rule_id ASC
  `;
  const rules = yield* Effect.forEach(ruleRows, (row) =>
    decodeRule({ ...row, offlineCatchupEnabled: row.offlineCatchupEnabled === 1 }),
  );

  const deliveryRows = yield* sql<{
    readonly deliveryId: string;
    readonly subscriptionId: string;
    readonly ruleId: string | null;
    readonly channel: string;
    readonly coalesceKey: string;
    readonly eventIdsJson: string;
    readonly sourceRefsJson: string;
    readonly status: string;
    readonly executionRef: string | null;
    readonly reason: string | null;
    readonly createdAt: string;
    readonly updatedAt: string;
  }>`
    SELECT delivery_id AS deliveryId, subscription_id AS subscriptionId, rule_id AS ruleId,
           channel, coalesce_key AS coalesceKey, event_ids_json AS eventIdsJson,
           source_refs_json AS sourceRefsJson, status, execution_ref AS executionRef,
           reason, created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_observation_deliveries
    ${hasFilter ? sql`WHERE subscription_id IN ${sql.in(subIds)}` : sql``}
    ORDER BY created_at ASC, delivery_id ASC
  `;
  const deliveries = yield* Effect.forEach(
    deliveryRows,
    ({ eventIdsJson, sourceRefsJson, ...row }) =>
      Effect.all({
        eventIds: decodeEventIds(eventIdsJson),
        sourceRefs: decodeSourceRefs(sourceRefsJson),
      }).pipe(Effect.flatMap((decoded) => decodeDelivery({ ...row, ...decoded }))),
  );
  return { rules, deliveries } as const;
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const eventStore = Option.getOrUndefined(yield* Effect.serviceOption(OrchestrationEventStore));

  const readSnapshotInTx = Effect.fn("ObservationQuery.readSnapshot")(function* (
    request: ObservationSnapshotRequest = {},
  ) {
    const subscriptions = yield* readSubscriptionsInTx(sql, request);
    const subIds = subscriptions.map((sub) => sub.subscriptionId);
    const hasFilter = request.subscriptionId !== undefined || request.botId !== undefined;
    if (hasFilter && subIds.length === 0) {
      return {
        subscriptions: [],
        cursors: [],
        events: [],
        correlations: [],
        rules: [],
        deliveries: [],
      } satisfies ObservationProjectionSnapshot;
    }

    const { cursors, events } = yield* readCursorsAndEventsInTx(sql, subIds, hasFilter);
    const eventIds = events.map((event) => event.eventId);
    const correlationRows =
      hasFilter && eventIds.length === 0
        ? []
        : yield* sql`
            SELECT correlation_id AS correlationId, event_id AS eventId, target_kind AS targetKind,
                   target_id AS targetId, created_at AS createdAt
            FROM exodus_observation_correlations
            ${hasFilter ? sql`WHERE event_id IN ${sql.in(eventIds)}` : sql``}
            ORDER BY created_at ASC, correlation_id ASC
          `;
    const correlations = yield* Effect.forEach(correlationRows, (row) => decodeCorrelation(row));
    const { rules, deliveries } = yield* readRulesAndDeliveriesInTx(
      sql,
      subIds,
      hasFilter,
      request,
    );

    return {
      subscriptions,
      cursors,
      events,
      correlations,
      rules,
      deliveries,
    } satisfies ObservationProjectionSnapshot;
  });

  const snapshot = Effect.fn("ObservationQuery.snapshot")((request?: ObservationSnapshotRequest) =>
    sql
      .withTransaction(readSnapshotInTx(request))
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        NodeSqliteClient.readOnly,
        Effect.catch(asFault),
      ),
  );

  const subscribe = (request?: ObservationSubscribeRequest) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const commits =
          eventStore === undefined ? undefined : (yield* eventStore.subscribeExodusCommits).commits;
        const initial = yield* snapshot(request);
        const initialUpdate: ObservationProjectionUpdate = {
          kind: "snapshot",
          snapshot: initial,
        };
        const tail = Stream.paginate(initial, (previous) =>
          Effect.gen(function* () {
            const waitForCommit =
              commits === undefined
                ? Effect.sleep("250 millis")
                : PubSub.take(commits).pipe(
                    Effect.asVoid,
                    Effect.timeoutOrElse({
                      duration: "250 millis",
                      orElse: () => Effect.void,
                    }),
                  );
            yield* waitForCommit;
            const next = yield* snapshot(request);
            return [diffObservationSnapshots(previous, next), Option.some(next)] as const;
          }),
        );
        return Stream.concat(Stream.make(initialUpdate), tail);
      }),
    );

  return ObservationQuery.of({ snapshot, subscribe });
});

export const layer = Layer.effect(ObservationQuery, make);
