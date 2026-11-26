import { EventId, NonNegativeInt, PositiveInt } from "@exodus/contracts";
import {
  AutomationGrant,
  AutomationGrantCeiling,
  type BotId,
  type InternalFault,
  ObservationCorrelation,
  ObservationCoverageInterval,
  ObservationCursor,
  ObservationDelivery,
  ObservationEvent,
  ObservationInstant,
  ObservationProjectionChange,
  type ObservationProjectionEntity,
  type ObservationProjectionKey,
  type ObservationProjectionSnapshot,
  type ObservationProjectionStreamItem,
  type ObservationProjectionUpdate,
  ObservationRule,
  AutomationRuleAction,
  AutomationRuleProposal,
  type ObservationSnapshotRequest,
  type ObservationSubscribeRequest,
  ObservationSubscription,
  type ObservationSubscriptionId,
  ProjectionCursor,
  RequestId,
  SealedObservationAction,
  SourceDisclosureGrant,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import { OrchestrationEventStore } from "../../persistence/OrchestrationEventStore.ts";

export const OBSERVATION_PROJECTION_AGGREGATE_KIND = "exodus_observation" as const;
export const OBSERVATION_PROJECTION_STREAM_ID = "exodus_observation" as const;
export const OBSERVATION_PROJECTION_EVENT_TYPE = "exodus.observation.changed" as const;

export const OBSERVATION_REPLAY_PAGE_SIZE = 128;
export const OBSERVATION_SNAPSHOT_EVENT_LIMIT = 128;
export const OBSERVATION_SNAPSHOT_DELIVERY_LIMIT = 128;
export const OBSERVATION_SNAPSHOT_COVERAGE_LIMIT = 256;
export const OBSERVATION_HISTORY_DEFAULT_LIMIT = 50;
export const OBSERVATION_HISTORY_MAX_LIMIT = 200;

const PRIVATE_SUMMARY_TITLE = "Private observation event";
const PRIVATE_REDACTED_PAYLOAD: Schema.Json = { redacted: true, ownerKind: "user_private" };

export interface ObservationLiveSummary {
  readonly subscriptionsActive: number;
  readonly subscriptionsPaused: number;
  readonly rulesActive: number;
  readonly rulesPaused: number;
  readonly rulesAwaitingApproval: number;
  readonly deliveriesPending: number;
  readonly deliveriesWithheldRulePaused: number;
  readonly deliveriesSuppressedQuota: number;
  readonly deliveriesSuppressedOffline: number;
  readonly deliveriesDeniedAuth: number;
  readonly automationGrantsActive: number;
  readonly disclosureGrantsActive: number;
}

export interface ObservationHistoryQueryRequest {
  readonly kind: "events" | "deliveries";
  readonly subscriptionId?: ObservationSubscriptionId;
  readonly botId?: BotId;
  readonly after?: string | null;
  readonly limit?: number;
}

export type ObservationHistoryQueryPage =
  | {
      readonly kind: "events";
      readonly items: ReadonlyArray<ObservationEvent>;
      readonly nextCursor: string | null;
    }
  | {
      readonly kind: "deliveries";
      readonly items: ReadonlyArray<ObservationDelivery>;
      readonly nextCursor: string | null;
    };

export interface ObservationProjectionStoredEvent {
  readonly eventId: EventId;
  readonly requestId: RequestId | null;
  readonly occurredAt: ObservationInstant;
  readonly change: ObservationProjectionChange;
}

const HistoryKeysetSchema = Schema.fromJsonString(
  Schema.Struct({
    kind: Schema.Literals(["events", "deliveries"]),
    stamp: ObservationInstant,
    id: Schema.String,
  }),
);
const decodeHistoryCursor = Schema.decodeUnknownOption(HistoryKeysetSchema);
const encodeHistoryCursor = Schema.encodeSync(HistoryKeysetSchema);

const SubscriptionRow = Schema.Struct({
  ...ObservationSubscription.fields,
  schedule: Schema.NullOr(Schema.fromJsonString(ObservationSubscription.fields.schedule)),
}).pipe(Schema.decodeTo(ObservationSubscription));

const decodeSubscriptionRow = Schema.decodeUnknownEffect(SubscriptionRow);
const decodeCursor = Schema.decodeUnknownEffect(ObservationCursor);
const decodeCoverageInterval = Schema.decodeUnknownEffect(ObservationCoverageInterval);
const decodeEvent = Schema.decodeUnknownEffect(ObservationEvent);
const decodeCorrelation = Schema.decodeUnknownEffect(ObservationCorrelation);
const decodeRule = Schema.decodeUnknownEffect(ObservationRule);
const decodeDelivery = Schema.decodeUnknownEffect(ObservationDelivery);
const decodeAutomationGrant = Schema.decodeUnknownEffect(AutomationGrant);
const decodeDisclosureGrant = Schema.decodeUnknownEffect(SourceDisclosureGrant);
const decodeRuleAction = Schema.decodeUnknownEffect(Schema.fromJsonString(AutomationRuleAction));
const decodePendingProposal = Schema.decodeUnknownEffect(
  Schema.NullOr(Schema.fromJsonString(AutomationRuleProposal)),
);
const decodeSealedAction = Schema.decodeUnknownEffect(
  Schema.NullOr(Schema.fromJsonString(SealedObservationAction)),
);
const decodeGrantCeiling = Schema.decodeUnknownEffect(Schema.fromJsonString(AutomationGrantCeiling));
const decodePayload = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
const decodeEventIds = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ObservationDelivery.fields.eventIds),
);
const decodeSourceRefs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ObservationDelivery.fields.sourceRefs),
);

const StoredChangeJson = Schema.fromJsonString(ObservationProjectionChange);
const encodeStoredChange = Schema.encodeEffect(StoredChangeJson);
const decodeStoredChange = Schema.decodeUnknownEffect(
  Schema.Union([
    ObservationProjectionChange,
    Schema.Struct({ change: ObservationProjectionChange }),
  ]),
);

const decodeProjectionEventRow = Schema.decodeUnknownEffect(
  Schema.Struct({
    sequence: NonNegativeInt,
    eventType: Schema.Literal(OBSERVATION_PROJECTION_EVENT_TYPE),
    eventId: EventId,
    requestId: Schema.NullOr(RequestId),
    occurredAt: ObservationInstant,
    changeJson: Schema.fromJsonString(Schema.Json),
  }),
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
    readonly subscribeStream: (
      request?: ObservationSubscribeRequest,
    ) => Stream.Stream<ObservationProjectionStreamItem, InternalFault>;
    readonly summary: (
      request?: ObservationSnapshotRequest,
    ) => Effect.Effect<ObservationLiveSummary, InternalFault>;
    readonly queryHistory: (
      request: ObservationHistoryQueryRequest,
    ) => Effect.Effect<ObservationHistoryQueryPage, InternalFault>;
  }
>()("@exodus/server/exodus/observation/observationQuery") {}

export const appendObservationEventsInTx = Effect.fn("ObservationQuery.appendEvents")(function* (
  sql: SqlClient.SqlClient,
  events: ReadonlyArray<ObservationProjectionStoredEvent>,
) {
  for (const event of events) {
    const payload = yield* encodeStoredChange(event.change);
    yield* sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
        command_id, actor_kind, payload_json, metadata_json, application_event_version
      )
      VALUES (
        ${event.eventId}, ${OBSERVATION_PROJECTION_AGGREGATE_KIND}, ${OBSERVATION_PROJECTION_STREAM_ID},
        COALESCE((
          SELECT MAX(stream_version) + 1 FROM orchestration_events
          WHERE aggregate_kind = ${OBSERVATION_PROJECTION_AGGREGATE_KIND}
            AND stream_id = ${OBSERVATION_PROJECTION_STREAM_ID}
        ), 0),
        ${OBSERVATION_PROJECTION_EVENT_TYPE}, ${event.occurredAt}, ${event.requestId},
        'server', ${payload}, '{}', 2
      )
    `;
  }
});

function redactPrivateEvent(
  event: ObservationEvent,
  ownerKind: ObservationSubscription["ownerKind"] | undefined,
): ObservationEvent {
  if (ownerKind !== "user_private") return event;
  return {
    ...event,
    summaryTitle: PRIVATE_SUMMARY_TITLE,
    payload: PRIVATE_REDACTED_PAYLOAD,
  };
}

function sqlSubFilterForBot(
  sql: SqlClient.SqlClient,
  botId: BotId,
  nowIso: ObservationInstant,
) {
  return sql`AND (
    s.exclusive_bot_id = ${botId}
    OR (s.owner_kind = 'bot_private' AND s.owner_id = ${botId})
    OR EXISTS (
      SELECT 1 FROM exodus_observation_rules AS r
      WHERE r.subscription_id = s.subscription_id
        AND r.responsible_bot_id = ${botId}
    )
    OR (
      s.owner_kind = 'project'
      AND s.project_id IS NOT NULL
      AND (
        EXISTS (
          SELECT 1 FROM exodus_bot_project_grants AS bpg
          WHERE bpg.bot_id = ${botId}
            AND bpg.project_id = s.project_id
            AND bpg.status = 'active'
        )
        OR EXISTS (
          SELECT 1 FROM exodus_automation_grants AS ag
          WHERE ag.bot_id = ${botId}
            AND ag.revoked_at IS NULL
            AND (ag.project_id IS NULL OR ag.project_id = s.project_id)
        )
      )
    )
    OR (
      s.owner_kind = 'room'
      AND EXISTS (
        SELECT 1 FROM exodus_room_members AS rm
        WHERE rm.room_id = s.owner_id
          AND rm.bot_id = ${botId}
          AND rm.status = 'active'
      )
    )
    OR EXISTS (
      SELECT 1 FROM exodus_source_disclosure_grants AS dg
      LEFT JOIN exodus_observation_events AS ev
        ON ev.source_id = dg.source_id AND ev.source_revision = dg.source_revision
      WHERE dg.target_bot_id = ${botId}
        AND dg.revoked_at IS NULL
        AND (dg.expires_at IS NULL OR dg.expires_at > ${nowIso})
        AND (dg.subscription_id = s.subscription_id OR ev.subscription_id = s.subscription_id)
    )
    OR EXISTS (
      SELECT 1
      FROM exodus_observation_events AS ev
      JOIN exodus_observation_correlations AS c ON c.event_id = ev.event_id
      WHERE ev.subscription_id = s.subscription_id
        AND (
          (c.target_kind = 'conversation' AND EXISTS (
            SELECT 1 FROM exodus_conversations AS conv
            WHERE conv.conversation_id = c.target_id AND conv.bot_id = ${botId}
          ))
          OR (c.target_kind = 'room' AND EXISTS (
            SELECT 1 FROM exodus_room_members AS rm
            WHERE rm.room_id = c.target_id AND rm.bot_id = ${botId} AND rm.status = 'active'
          ))
          OR (c.target_kind = 'work_item' AND EXISTS (
            SELECT 1 FROM exodus_work_items AS wi
            WHERE wi.work_item_id = c.target_id AND wi.responsible_bot_id = ${botId}
          ))
        )
    )
  )`;
}

const readSubscriptionsInTx = Effect.fn("ObservationQuery.readSubscriptions")(function* (
  sql: SqlClient.SqlClient,
  request: ObservationSnapshotRequest,
  nowIso: ObservationInstant,
  includeRemoved = false,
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
      ${includeRemoved ? sql`` : sql`AND s.status NOT IN ('revoked', 'deleted')`}
      ${request.subscriptionId === undefined ? sql`` : sql`AND s.subscription_id = ${request.subscriptionId}`}
      ${request.botId === undefined ? sql`` : sqlSubFilterForBot(sql, request.botId, nowIso)}
    ORDER BY s.created_at ASC, s.subscription_id ASC
  `;
  return yield* Effect.forEach(rows, (row) => decodeSubscriptionRow(row));
});

const readCursorsAndCoverageInTx = Effect.fn("ObservationQuery.readCursorsAndCoverage")(function* (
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

  const intervalRows = yield* sql`
    SELECT subscription_id AS subscriptionId, cursor_version AS cursorVersion,
           interval_ordinal AS intervalOrdinal, coverage_mode AS coverageMode,
           covered_from_at AS coveredFromAt, covered_through_at AS coveredThroughAt,
           gap_reason AS gapReason, created_at AS createdAt
    FROM exodus_observation_coverage_intervals
    ${hasFilter ? sql`WHERE subscription_id IN ${sql.in(subIds)}` : sql``}
    ORDER BY
      CASE WHEN coverage_mode = 'history_gap' THEN 0 ELSE 1 END ASC,
      cursor_version DESC,
      interval_ordinal DESC
    LIMIT ${OBSERVATION_SNAPSHOT_COVERAGE_LIMIT}
  `;
  const coverageIntervals = yield* Effect.forEach(intervalRows, (row) => decodeCoverageInterval(row));
  coverageIntervals.sort(
    (left, right) =>
      left.subscriptionId.localeCompare(right.subscriptionId) ||
      left.cursorVersion - right.cursorVersion ||
      left.intervalOrdinal - right.intervalOrdinal,
  );
  return { cursors, coverageIntervals } as const;
});

type EventQueryRow = {
  readonly eventId: string;
  readonly subscriptionId: string;
  readonly ownerKind: ObservationSubscription["ownerKind"];
  readonly dedupeKey: string;
  readonly sourceId: string;
  readonly revision: number;
  readonly occurredAt: string;
  readonly receivedAt: string;
  readonly relayReceivedAt: string | null;
  readonly summaryTitle: string;
  readonly payloadJson: string | null;
  readonly createdAt: string;
};

const decodeEventRows = (rows: ReadonlyArray<EventQueryRow>) =>
  Effect.forEach(rows, ({ sourceId, revision, payloadJson, ownerKind, summaryTitle, ...row }) =>
    (ownerKind === "user_private" || payloadJson === null
      ? Effect.succeed(PRIVATE_REDACTED_PAYLOAD)
      : decodePayload(payloadJson)
    ).pipe(
      Effect.flatMap((payload) =>
        decodeEvent({
          ...row,
          summaryTitle: ownerKind === "user_private" ? PRIVATE_SUMMARY_TITLE : summaryTitle,
          sourceRef: { sourceId, revision },
          payload,
        }),
      ),
    ),
  );

const readBoundedEventsAndCorrelationsInTx = Effect.fn("ObservationQuery.readBoundedEvents")(
  function* (
    sql: SqlClient.SqlClient,
    subIds: ReadonlyArray<ObservationSubscriptionId>,
    hasFilter: boolean,
  ) {
    const eventRows = yield* sql<EventQueryRow>`
      SELECT e.event_id AS eventId, e.subscription_id AS subscriptionId, s.owner_kind AS ownerKind,
             e.dedupe_key AS dedupeKey, e.source_id AS sourceId, e.source_revision AS revision,
             e.occurred_at AS occurredAt, e.received_at AS receivedAt,
             e.relay_received_at AS relayReceivedAt,
             CASE
               WHEN s.owner_kind = 'user_private' THEN ${PRIVATE_SUMMARY_TITLE}
               ELSE e.summary_title
             END AS summaryTitle,
             CASE
               WHEN s.owner_kind = 'user_private' THEN NULL
               ELSE e.payload_json
             END AS payloadJson,
             e.created_at AS createdAt
      FROM exodus_observation_events AS e
      JOIN exodus_observation_subscriptions AS s ON s.subscription_id = e.subscription_id
      ${hasFilter ? sql`WHERE e.subscription_id IN ${sql.in(subIds)}` : sql``}
      ORDER BY e.occurred_at DESC, e.event_id DESC
      LIMIT ${OBSERVATION_SNAPSHOT_EVENT_LIMIT}
    `;
    const events = yield* decodeEventRows(eventRows);
    events.sort(
      (left, right) =>
        left.occurredAt.localeCompare(right.occurredAt) || left.eventId.localeCompare(right.eventId),
    );
    const eventIds = events.map((event) => event.eventId);
    const correlationRows =
      eventIds.length === 0
        ? []
        : yield* sql`
            SELECT correlation_id AS correlationId, event_id AS eventId, target_kind AS targetKind,
                   target_id AS targetId, created_at AS createdAt
            FROM exodus_observation_correlations
            WHERE event_id IN ${sql.in(eventIds)}
            ORDER BY created_at ASC, correlation_id ASC
          `;
    const correlations = yield* Effect.forEach(correlationRows, (row) => decodeCorrelation(row));
    return { events, correlations } as const;
  },
);

type DeliveryQueryRow = {
  readonly deliveryId: string;
  readonly subscriptionId: string;
  readonly ruleId: string | null;
  readonly ruleVersion: number | null;
  readonly channel: string;
  readonly grantId: string | null;
  readonly grantRevision: number | null;
  readonly coalesceKey: string;
  readonly eventIdsJson: string;
  readonly sourceRefsJson: string;
  readonly sealedActionJson: string | null;
  readonly timingGeneration: string | null;
  readonly dueMonoMs: number | null;
  readonly claimGeneration: string | null;
  readonly claimedMonoMs: number | null;
  readonly status: string;
  readonly executionRef: string | null;
  readonly reason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

const decodeDeliveryRows = (rows: ReadonlyArray<DeliveryQueryRow>) =>
  Effect.forEach(rows, ({ eventIdsJson, sourceRefsJson, sealedActionJson, ...row }) =>
    Effect.all({
      eventIds: decodeEventIds(eventIdsJson),
      sourceRefs: decodeSourceRefs(sourceRefsJson),
      sealedAction: decodeSealedAction(sealedActionJson),
    }).pipe(Effect.flatMap((decoded) => decodeDelivery({ ...row, ...decoded }))),
  );

function deliveryFilterClause(
  sql: SqlClient.SqlClient,
  subIds: ReadonlyArray<ObservationSubscriptionId>,
  hasFilter: boolean,
  botId: BotId | undefined,
) {
  return sql`
    WHERE 1 = 1
      ${hasFilter ? sql`AND d.subscription_id IN ${sql.in(subIds)}` : sql``}
      ${
        botId === undefined
          ? sql``
          : sql`AND (
              (d.rule_id IS NOT NULL AND EXISTS (
                SELECT 1 FROM exodus_observation_rules AS r
                WHERE r.rule_id = d.rule_id AND r.responsible_bot_id = ${botId}
              ))
              OR (d.rule_id IS NULL AND d.channel = 'notification_view')
            )`
      }
  `;
}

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
    readonly targetProjectId: string | null;
    readonly workflowName: string | null;
    readonly creatorKind: string;
    readonly grantId: string | null;
    readonly grantRevision: number | null;
    readonly actionJson: string;
    readonly pendingProposalJson: string | null;
    readonly resumeAfterSequence: number | null;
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
           responsible_bot_id AS responsibleBotId, target_project_id AS targetProjectId,
           workflow_name AS workflowName, creator_kind AS creatorKind, grant_id AS grantId,
           grant_revision AS grantRevision, action_json AS actionJson,
           pending_proposal_json AS pendingProposalJson,
           resume_after_sequence AS resumeAfterSequence,
           coalesce_window_ms AS coalesceWindowMs,
           offline_catchup_enabled AS offlineCatchupEnabled,
           max_wakes_per_window AS maxWakesPerWindow, quota_window_ms AS quotaWindowMs,
           status, version, created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_observation_rules
    WHERE status <> 'revoked'
      ${hasFilter ? sql`AND subscription_id IN ${sql.in(subIds)}` : sql``}
      ${request.botId === undefined ? sql`` : sql`AND responsible_bot_id = ${request.botId}`}
    ORDER BY created_at ASC, rule_id ASC
  `;
  const rules = yield* Effect.forEach(ruleRows, ({ actionJson, pendingProposalJson, ...row }) =>
    Effect.all({
      action: decodeRuleAction(actionJson),
      pendingProposal: decodePendingProposal(pendingProposalJson),
    }).pipe(
      Effect.flatMap((decoded) =>
        decodeRule({
          ...row,
          ...decoded,
          offlineCatchupEnabled: row.offlineCatchupEnabled === 1,
        }),
      ),
    ),
  );

  const deliveryRows = yield* sql<DeliveryQueryRow>`
    SELECT d.delivery_id AS deliveryId, d.subscription_id AS subscriptionId, d.rule_id AS ruleId,
           d.rule_version AS ruleVersion, d.channel, d.grant_id AS grantId,
           d.grant_revision AS grantRevision, d.coalesce_key AS coalesceKey,
           d.event_ids_json AS eventIdsJson, d.source_refs_json AS sourceRefsJson,
           d.sealed_action_json AS sealedActionJson, d.timing_generation AS timingGeneration,
           d.due_mono_ms AS dueMonoMs, d.claim_generation AS claimGeneration,
           d.claimed_mono_ms AS claimedMonoMs, d.status, d.execution_ref AS executionRef,
           d.reason, d.created_at AS createdAt, d.updated_at AS updatedAt
    FROM exodus_observation_deliveries AS d
    ${deliveryFilterClause(sql, subIds, hasFilter, request.botId)}
    ORDER BY
      CASE WHEN d.status IN ('pending', 'withheld_rule_paused', 'admitted', 'unknown') THEN 0 ELSE 1 END ASC,
      d.created_at DESC,
      d.delivery_id DESC
    LIMIT ${OBSERVATION_SNAPSHOT_DELIVERY_LIMIT}
  `;
  const deliveries = yield* decodeDeliveryRows(deliveryRows);
  deliveries.sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) ||
      left.deliveryId.localeCompare(right.deliveryId),
  );
  return { rules, deliveries } as const;
});

const readGrantsInTx = Effect.fn("ObservationQuery.readGrants")(function* (
  sql: SqlClient.SqlClient,
  subIds: ReadonlyArray<ObservationSubscriptionId>,
  hasFilter: boolean,
  request: ObservationSnapshotRequest,
  nowIso: ObservationInstant,
) {
  const automationRows = yield* sql<{
    readonly grantId: string;
    readonly botId: string;
    readonly projectId: string | null;
    readonly ceilingJson: string;
    readonly revision: number;
    readonly revokedAt: string | null;
    readonly commandRequestId: string;
    readonly createdAt: string;
    readonly updatedAt: string;
  }>`
    SELECT ag.grant_id AS grantId, ag.bot_id AS botId, ag.project_id AS projectId,
           ag.ceiling_json AS ceilingJson, ag.revision, ag.revoked_at AS revokedAt,
           ag.command_request_id AS commandRequestId, ag.created_at AS createdAt,
           ag.updated_at AS updatedAt
    FROM exodus_automation_grants AS ag
    WHERE ag.revoked_at IS NULL
      ${request.botId === undefined ? sql`` : sql`AND ag.bot_id = ${request.botId}`}
      ${
        request.subscriptionId === undefined
          ? sql``
          : sql`AND (
              EXISTS (
                SELECT 1 FROM exodus_observation_rules AS r
                WHERE r.subscription_id = ${request.subscriptionId} AND r.grant_id = ag.grant_id
              )
              OR EXISTS (
                SELECT 1 FROM exodus_observation_subscriptions AS s
                WHERE s.subscription_id = ${request.subscriptionId}
                  AND (ag.project_id IS NULL OR ag.project_id = s.project_id)
              )
            )`
      }
    ORDER BY ag.created_at ASC, ag.grant_id ASC
  `;
  const automationGrants = yield* Effect.forEach(automationRows, ({ ceilingJson, ...row }) =>
    decodeGrantCeiling(ceilingJson).pipe(
      Effect.flatMap((ceiling) => decodeAutomationGrant({ ...row, ceiling })),
    ),
  );

  const disclosureRows = yield* sql<{
    readonly disclosureId: string;
    readonly targetBotId: string;
    readonly ruleId: string | null;
    readonly sourceId: string | null;
    readonly sourceRevision: number | null;
    readonly subscriptionId: string | null;
    readonly expiresAt: string | null;
    readonly revokedAt: string | null;
    readonly revision: number;
    readonly commandRequestId: string;
    readonly createdAt: string;
    readonly updatedAt: string;
  }>`
    SELECT dg.disclosure_id AS disclosureId, dg.target_bot_id AS targetBotId,
           dg.rule_id AS ruleId, dg.source_id AS sourceId,
           dg.source_revision AS sourceRevision, dg.subscription_id AS subscriptionId,
           dg.expires_at AS expiresAt, dg.revoked_at AS revokedAt,
           dg.revision, dg.command_request_id AS commandRequestId,
           dg.created_at AS createdAt, dg.updated_at AS updatedAt
    FROM exodus_source_disclosure_grants AS dg
    WHERE dg.revoked_at IS NULL
      AND (dg.expires_at IS NULL OR dg.expires_at > ${nowIso})
      ${request.botId === undefined ? sql`` : sql`AND dg.target_bot_id = ${request.botId}`}
      ${
        hasFilter
          ? sql`AND (
              dg.subscription_id IN ${sql.in(subIds)}
              OR EXISTS (
                SELECT 1 FROM exodus_observation_events AS ev
                WHERE ev.subscription_id IN ${sql.in(subIds)}
                  AND ev.source_id = dg.source_id
                  AND ev.source_revision = dg.source_revision
              )
            )`
          : sql``
      }
    ORDER BY dg.created_at ASC, dg.disclosure_id ASC
  `;
  const disclosureGrants = yield* Effect.forEach(disclosureRows, (row) =>
    decodeDisclosureGrant(row),
  );
  return { automationGrants, disclosureGrants } as const;
});

function entityKeyFromEntityOrKey(
  entity: ObservationProjectionEntity | ObservationProjectionKey,
): string {
  switch (entity.entity) {
    case "subscription":
    case "cursor": {
      const value = "value" in entity ? entity.value : entity;
      return `${entity.entity}:${value.subscriptionId}`;
    }
    case "coverage_interval": {
      const value = "value" in entity ? entity.value : entity;
      return `coverage_interval:${value.subscriptionId}:${value.cursorVersion}:${value.intervalOrdinal}`;
    }
    case "event": {
      const value = "value" in entity ? entity.value : entity;
      return `event:${value.eventId}`;
    }
    case "correlation": {
      const value = "value" in entity ? entity.value : entity;
      return `correlation:${value.correlationId}`;
    }
    case "rule": {
      const value = "value" in entity ? entity.value : entity;
      return `rule:${value.ruleId}`;
    }
    case "delivery": {
      const value = "value" in entity ? entity.value : entity;
      return `delivery:${value.deliveryId}`;
    }
    case "automation_grant": {
      const value = "value" in entity ? entity.value : entity;
      return `automation_grant:${value.grantId}`;
    }
    case "disclosure_grant": {
      const value = "value" in entity ? entity.value : entity;
      return `disclosure_grant:${value.disclosureId}`;
    }
  }
}

function keyForEntity(entity: ObservationProjectionEntity): ObservationProjectionKey {
  switch (entity.entity) {
    case "subscription":
      return { entity: "subscription", subscriptionId: entity.value.subscriptionId };
    case "cursor":
      return { entity: "cursor", subscriptionId: entity.value.subscriptionId };
    case "coverage_interval":
      return {
        entity: "coverage_interval",
        subscriptionId: entity.value.subscriptionId,
        cursorVersion: entity.value.cursorVersion,
        intervalOrdinal: entity.value.intervalOrdinal,
      };
    case "event":
      return { entity: "event", eventId: entity.value.eventId };
    case "correlation":
      return { entity: "correlation", correlationId: entity.value.correlationId };
    case "rule":
      return { entity: "rule", ruleId: entity.value.ruleId };
    case "delivery":
      return { entity: "delivery", deliveryId: entity.value.deliveryId };
    case "automation_grant":
      return { entity: "automation_grant", grantId: entity.value.grantId };
    case "disclosure_grant":
      return { entity: "disclosure_grant", disclosureId: entity.value.disclosureId };
  }
}

function versionForEntity(entity: ObservationProjectionEntity): PositiveInt {
  switch (entity.entity) {
    case "subscription":
    case "cursor":
    case "rule":
      return PositiveInt.make(entity.value.version);
    case "automation_grant":
    case "disclosure_grant":
      return PositiveInt.make(entity.value.revision);
    default:
      return PositiveInt.make(1);
  }
}

class ScopedStreamTracker {
  private readonly entities = new Map<
    string,
    { readonly key: ObservationProjectionKey; readonly version: number; readonly subscriptionId?: string }
  >();
  private readonly subOwnerKinds = new Map<string, ObservationSubscription["ownerKind"]>();
  private readonly eventSubIds = new Map<string, string>();
  private readonly activeSubIds = new Set<string>();
  private readonly ruleOwners = new Map<string, string | null>();
  private readonly disclosureTargets = new Map<string, { readonly botId: string; readonly subId: string | null }>();
  private readonly automationGrantBots = new Map<string, string>();

  seedSnapshot(snapshot: ObservationProjectionSnapshot): void {
    this.entities.clear();
    this.subOwnerKinds.clear();
    this.eventSubIds.clear();
    this.activeSubIds.clear();
    this.ruleOwners.clear();
    this.disclosureTargets.clear();
    this.automationGrantBots.clear();

    for (const value of snapshot.subscriptions ?? []) {
      this.record({ entity: "subscription", value });
    }
    for (const value of snapshot.cursors ?? []) this.record({ entity: "cursor", value });
    for (const value of snapshot.coverageIntervals ?? []) {
      this.record({ entity: "coverage_interval", value });
    }
    for (const value of snapshot.events ?? []) this.record({ entity: "event", value });
    for (const value of snapshot.correlations ?? []) this.record({ entity: "correlation", value });
    for (const value of snapshot.rules ?? []) this.record({ entity: "rule", value });
    for (const value of snapshot.deliveries ?? []) this.record({ entity: "delivery", value });
    for (const value of snapshot.automationGrants ?? []) {
      this.record({ entity: "automation_grant", value });
    }
    for (const value of snapshot.disclosureGrants ?? []) {
      this.record({ entity: "disclosure_grant", value });
    }
  }

  has(key: ObservationProjectionKey): boolean {
    return this.entities.has(entityKeyFromEntityOrKey(key));
  }

  ownerKindForEvent(event: ObservationEvent): ObservationSubscription["ownerKind"] | undefined {
    return this.subOwnerKinds.get(event.subscriptionId);
  }

  cacheOwnerKind(subscriptionId: string, ownerKind: ObservationSubscription["ownerKind"]): void {
    this.subOwnerKinds.set(subscriptionId, ownerKind);
  }

  private record(entity: ObservationProjectionEntity): void {
    const k = keyForEntity(entity);
    const mapKey = entityKeyFromEntityOrKey(k);
    const prev = this.entities.get(mapKey);
    const version = Math.max(prev?.version ?? 0, versionForEntity(entity));
    let subscriptionId: string | undefined;
    switch (entity.entity) {
      case "subscription":
        subscriptionId = entity.value.subscriptionId;
        this.activeSubIds.add(entity.value.subscriptionId);
        this.subOwnerKinds.set(entity.value.subscriptionId, entity.value.ownerKind);
        break;
      case "cursor":
      case "coverage_interval":
        subscriptionId = entity.value.subscriptionId;
        break;
      case "event":
        subscriptionId = entity.value.subscriptionId;
        this.eventSubIds.set(entity.value.eventId, entity.value.subscriptionId);
        break;
      case "correlation":
        subscriptionId = this.eventSubIds.get(entity.value.eventId);
        break;
      case "rule":
        subscriptionId = entity.value.subscriptionId;
        this.ruleOwners.set(entity.value.ruleId, entity.value.responsibleBotId);
        break;
      case "delivery":
        subscriptionId = entity.value.subscriptionId;
        break;
      case "automation_grant":
        this.automationGrantBots.set(entity.value.grantId, entity.value.botId);
        break;
      case "disclosure_grant":
        subscriptionId = entity.value.subscriptionId ?? undefined;
        this.disclosureTargets.set(entity.value.disclosureId, {
          botId: entity.value.targetBotId,
          subId: entity.value.subscriptionId,
        });
        break;
    }
    this.entities.set(mapKey, { key: k, version, ...(subscriptionId === undefined ? {} : { subscriptionId }) });
  }

  removeKey(
    key: ObservationProjectionKey,
    explicitVersion?: number,
  ): ReadonlyArray<{ readonly key: ObservationProjectionKey; readonly version: PositiveInt }> {
    const mapKey = entityKeyFromEntityOrKey(key);
    const existing = this.entities.get(mapKey);
    if (existing === undefined) return [];
    const removed: Array<{ readonly key: ObservationProjectionKey; readonly version: PositiveInt }> = [
      {
        key,
        version: PositiveInt.make(Math.max(existing.version + 1, explicitVersion ?? 1)),
      },
    ];
    this.entities.delete(mapKey);
    if (key.entity === "subscription") {
      this.activeSubIds.delete(key.subscriptionId);
      for (const [childMapKey, entry] of [...this.entities.entries()]) {
        if (entry.subscriptionId === key.subscriptionId) {
          this.entities.delete(childMapKey);
          removed.push({
            key: entry.key,
            version: PositiveInt.make(Math.max(entry.version + 1, 1)),
          });
        }
      }
    }
    if (key.entity === "rule") this.ruleOwners.delete(key.ruleId);
    if (key.entity === "automation_grant") this.automationGrantBots.delete(key.grantId);
    if (key.entity === "disclosure_grant") this.disclosureTargets.delete(key.disclosureId);
    return removed;
  }

  applyUpsert(
    entity: ObservationProjectionEntity,
    inScope: boolean,
  ):
    | { readonly action: "emit_upsert"; readonly entity: ObservationProjectionEntity }
    | {
        readonly action: "emit_removes";
        readonly removals: ReadonlyArray<{
          readonly key: ObservationProjectionKey;
          readonly version: PositiveInt;
        }>;
      }
    | { readonly action: "skip" } {
    const k = keyForEntity(entity);
    if (inScope) {
      const sanitized: ObservationProjectionEntity =
        entity.entity === "event"
          ? {
              entity: "event",
              value: redactPrivateEvent(entity.value, this.subOwnerKinds.get(entity.value.subscriptionId)),
            }
          : entity;
      this.record(sanitized);
      return { action: "emit_upsert", entity: sanitized };
    }
    const removals = this.removeKey(k, versionForEntity(entity));
    return removals.length > 0 ? { action: "emit_removes", removals } : { action: "skip" };
  }

  hasSubscription(subscriptionId: string): boolean {
    return this.activeSubIds.has(subscriptionId);
  }
}

function isEntityInSubscriberScope(
  entity: ObservationProjectionEntity,
  request: ObservationSubscribeRequest,
  tracker: ScopedStreamTracker,
  visibleSubIdsForBot: ReadonlySet<string>,
  nowIso: ObservationInstant,
): boolean {
  const { subscriptionId: filterSubId, botId: filterBotId } = request;
  switch (entity.entity) {
    case "subscription": {
      const sub = entity.value;
      if (sub.status === "deleted" || sub.status === "revoked") return false;
      if (filterSubId !== undefined && sub.subscriptionId !== filterSubId) return false;
      if (filterBotId === undefined) return true;
      return (
        sub.exclusiveBotId === filterBotId ||
        (sub.ownerKind === "bot_private" && sub.ownerId === filterBotId) ||
        visibleSubIdsForBot.has(sub.subscriptionId)
      );
    }
    case "cursor":
    case "coverage_interval":
    case "event": {
      const subId = entity.value.subscriptionId;
      if (filterSubId !== undefined && subId !== filterSubId) return false;
      return filterBotId === undefined
        ? tracker.hasSubscription(subId) || visibleSubIdsForBot.has(subId)
        : visibleSubIdsForBot.has(subId) || tracker.hasSubscription(subId);
    }
    case "correlation": {
      if (filterSubId === undefined && filterBotId === undefined) return true;
      const eventKey: ObservationProjectionKey = { entity: "event", eventId: entity.value.eventId };
      return tracker.has(eventKey);
    }
    case "rule": {
      const rule = entity.value;
      if (rule.status === "revoked") return false;
      if (filterSubId !== undefined && rule.subscriptionId !== filterSubId) return false;
      if (filterBotId !== undefined && rule.responsibleBotId !== filterBotId) return false;
      return true;
    }
    case "delivery": {
      const delivery = entity.value;
      if (filterSubId !== undefined && delivery.subscriptionId !== filterSubId) return false;
      if (filterBotId === undefined) return true;
      if (delivery.ruleId !== null) {
        return tracker.has({ entity: "rule", ruleId: delivery.ruleId });
      }
      return (
        delivery.channel === "notification_view" &&
        (visibleSubIdsForBot.has(delivery.subscriptionId) ||
          tracker.hasSubscription(delivery.subscriptionId))
      );
    }
    case "automation_grant": {
      const grant = entity.value;
      if (grant.revokedAt !== null) return false;
      if (filterBotId !== undefined && grant.botId !== filterBotId) return false;
      return true;
    }
    case "disclosure_grant": {
      const disclosure = entity.value;
      if (disclosure.revokedAt !== null) return false;
      if (disclosure.expiresAt !== null && disclosure.expiresAt <= nowIso) return false;
      if (filterBotId !== undefined && disclosure.targetBotId !== filterBotId) return false;
      if (filterSubId !== undefined && disclosure.subscriptionId !== filterSubId) {
        return false;
      }
      return true;
    }
  }
}

export function toObservationProjectionUpdates(
  item: ObservationProjectionStreamItem,
): ReadonlyArray<ObservationProjectionUpdate> {
  switch (item.kind) {
    case "snapshot":
      return [{ kind: "snapshot", snapshot: item.snapshot }];
    case "synchronized":
      return [{ kind: "synchronized", cursor: item.cursor }];
    case "snapshot_required":
      return [{ kind: "snapshot_required", reason: item.reason }];
    case "delta": {
      const { change } = item.delta;
      if (change.kind === "upsert") {
        switch (change.entity.entity) {
          case "subscription":
            return [{ kind: "upsert_subscription", subscription: change.entity.value }];
          case "cursor":
            return [{ kind: "upsert_cursor", cursor: change.entity.value }];
          case "coverage_interval":
            return [{ kind: "upsert_coverage_interval", interval: change.entity.value }];
          case "event":
            return [{ kind: "upsert_event", event: change.entity.value }];
          case "correlation":
            return [{ kind: "upsert_correlation", correlation: change.entity.value }];
          case "rule":
            return [{ kind: "upsert_rule", rule: change.entity.value }];
          case "delivery":
            return [{ kind: "upsert_delivery", delivery: change.entity.value }];
          case "automation_grant":
            return [{ kind: "upsert_automation_grant", grant: change.entity.value }];
          case "disclosure_grant":
            return [{ kind: "upsert_disclosure_grant", disclosure: change.entity.value }];
        }
      }
      switch (change.key.entity) {
        case "subscription":
          return [
            {
              kind: "remove_subscription",
              subscriptionId: change.key.subscriptionId,
              version: change.version,
            },
          ];
        case "correlation":
          return [{ kind: "remove_correlation", correlationId: change.key.correlationId }];
        case "rule":
          return [{ kind: "remove_rule", ruleId: change.key.ruleId, version: change.version }];
        case "delivery":
          return [
            {
              kind: "remove_delivery",
              deliveryId: change.key.deliveryId,
              version: change.version,
            },
          ];
        case "automation_grant":
          return [
            {
              kind: "remove_automation_grant",
              grantId: change.key.grantId,
              version: change.version,
            },
          ];
        case "disclosure_grant":
          return [
            {
              kind: "remove_disclosure_grant",
              disclosureId: change.key.disclosureId,
              version: change.version,
            },
          ];
        case "cursor":
        case "coverage_interval":
        case "event":
          return [{ kind: "snapshot_required", reason: "gap" }];
      }
    }
  }
}

type ReplayPageState = {
  readonly sequence: number;
  readonly replayHead: number | null;
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const eventStore = yield* OrchestrationEventStore;

  const readObservationBoundsInTx = Effect.gen(function* () {
    const watermark = yield* eventStore.prunedThroughSequence;
    const [row] = yield* sql<{ readonly sequence: number | null }>`
      SELECT MAX(sequence) AS sequence
      FROM orchestration_events INDEXED BY idx_orch_events_stream_sequence
      WHERE aggregate_kind = ${OBSERVATION_PROJECTION_AGGREGATE_KIND}
        AND stream_id = ${OBSERVATION_PROJECTION_STREAM_ID}
    `;
    const latest = row?.sequence ?? 0;
    return { watermark, head: Math.max(watermark, latest) } as const;
  });

  const readObservationEventsPageInTx = Effect.fn("ObservationQuery.readReplayPage")(function* (
    afterSequence: number,
    throughSequence: number,
  ) {
    const { watermark, head } = yield* readObservationBoundsInTx;
    if (afterSequence < watermark) return { expired: true } as const;
    const through = Math.min(head, throughSequence);
    const rows = yield* sql<{
      readonly sequence: number;
      readonly eventType: string;
      readonly eventId: string;
      readonly requestId: string | null;
      readonly occurredAt: string;
      readonly changeJson: string;
    }>`
      SELECT sequence, event_type AS eventType, event_id AS eventId,
             command_id AS requestId, occurred_at AS occurredAt, payload_json AS changeJson
      FROM orchestration_events INDEXED BY idx_orch_events_stream_sequence
      WHERE aggregate_kind = ${OBSERVATION_PROJECTION_AGGREGATE_KIND}
        AND stream_id = ${OBSERVATION_PROJECTION_STREAM_ID}
        AND sequence > ${afterSequence}
        AND sequence <= ${through}
      ORDER BY sequence ASC
      LIMIT ${OBSERVATION_REPLAY_PAGE_SIZE}
    `;
    const decodedRows = yield* Effect.forEach(rows, (row) =>
      decodeProjectionEventRow(row).pipe(
        Effect.flatMap((decoded) =>
          decodeStoredChange(decoded.changeJson).pipe(
            Effect.map((payload) => ({
              sequence: decoded.sequence,
              eventId: decoded.eventId,
              requestId: decoded.requestId,
              occurredAt: decoded.occurredAt,
              change: "change" in payload ? payload.change : payload,
            })),
          ),
        ),
      ),
    );
    return { expired: false, through, rows: decodedRows } as const;
  });

  const readSnapshotInTx = Effect.fn("ObservationQuery.readSnapshot")(function* (
    request: ObservationSnapshotRequest = {},
    cursor?: ProjectionCursor,
  ) {
    const nowIso = DateTime.formatIso(yield* DateTime.now) as ObservationInstant;
    const subscriptions = yield* readSubscriptionsInTx(sql, request, nowIso);
    const subIds = subscriptions.map((sub) => sub.subscriptionId);
    const hasFilter = request.subscriptionId !== undefined || request.botId !== undefined;
    if (hasFilter && subIds.length === 0) {
      const emptyGrants = yield* readGrantsInTx(
        sql,
        [],
        false,
        { ...(request.botId === undefined ? {} : { botId: request.botId }) },
        nowIso,
      );
      return {
        ...(cursor === undefined ? {} : { cursor }),
        subscriptions: [],
        cursors: [],
        coverageIntervals: [],
        events: [],
        correlations: [],
        rules: [],
        deliveries: [],
        automationGrants: request.subscriptionId !== undefined ? [] : emptyGrants.automationGrants,
        disclosureGrants: emptyGrants.disclosureGrants,
      } satisfies ObservationProjectionSnapshot;
    }

    const { cursors, coverageIntervals } = yield* readCursorsAndCoverageInTx(
      sql,
      subIds,
      hasFilter,
    );
    const { events, correlations } = yield* readBoundedEventsAndCorrelationsInTx(
      sql,
      subIds,
      hasFilter,
    );
    const { rules, deliveries } = yield* readRulesAndDeliveriesInTx(
      sql,
      subIds,
      hasFilter,
      request,
    );
    const { automationGrants, disclosureGrants } = yield* readGrantsInTx(
      sql,
      subIds,
      hasFilter,
      request,
      nowIso,
    );

    return {
      ...(cursor === undefined ? {} : { cursor }),
      subscriptions,
      cursors,
      coverageIntervals,
      events,
      correlations,
      rules,
      deliveries,
      automationGrants,
      disclosureGrants,
    } satisfies ObservationProjectionSnapshot;
  });

  const snapshot: ObservationQuery["Service"]["snapshot"] = Effect.fn("ObservationQuery.snapshot")(
    (request?: ObservationSnapshotRequest) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const { head } = yield* readObservationBoundsInTx;
            const cursor = ProjectionCursor.make({
              streamId: OBSERVATION_PROJECTION_STREAM_ID,
              sequence: head,
            });
            return yield* readSnapshotInTx(request, cursor);
          }),
        )
        .pipe(Effect.provideService(SqlClient.SqlClient, sql), NodeSqliteClient.readOnly, Effect.catch(asFault)),
  );

  const summary: ObservationQuery["Service"]["summary"] = Effect.fn("ObservationQuery.summary")(
    (request: ObservationSnapshotRequest = {}) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const nowIso = DateTime.formatIso(yield* DateTime.now) as ObservationInstant;
            const subs = yield* readSubscriptionsInTx(sql, request, nowIso, true);
            const subIds = subs.map((s) => s.subscriptionId);
            const hasFilter = request.subscriptionId !== undefined || request.botId !== undefined;
            const activeSubIds = subs.filter((s) => s.status === "active").length;
            const pausedSubIds = subs.filter((s) => s.status === "paused").length;

            if (hasFilter && subIds.length === 0) {
              const grantCountRow =
                request.botId === undefined || request.subscriptionId !== undefined
                  ? { cnt: 0 }
                  : (yield* sql<{ readonly cnt: number }>`
                      SELECT COUNT(*) AS cnt FROM exodus_automation_grants
                      WHERE bot_id = ${request.botId} AND revoked_at IS NULL
                    `)[0];
              return {
                subscriptionsActive: 0,
                subscriptionsPaused: 0,
                rulesActive: 0,
                rulesPaused: 0,
                rulesAwaitingApproval: 0,
                deliveriesPending: 0,
                deliveriesWithheldRulePaused: 0,
                deliveriesSuppressedQuota: 0,
                deliveriesSuppressedOffline: 0,
                deliveriesDeniedAuth: 0,
                automationGrantsActive: Number(grantCountRow?.cnt ?? 0),
                disclosureGrantsActive: 0,
              } satisfies ObservationLiveSummary;
            }

            const [ruleStats] = yield* sql<{
              readonly activeCount: number;
              readonly pausedCount: number;
              readonly approvalCount: number;
            }>`
              SELECT
                COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS activeCount,
                COALESCE(SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END), 0) AS pausedCount,
                COALESCE(SUM(CASE WHEN status = 'awaiting_approval' THEN 1 ELSE 0 END), 0) AS approvalCount
              FROM exodus_observation_rules
              WHERE 1 = 1
                ${hasFilter ? sql`AND subscription_id IN ${sql.in(subIds)}` : sql``}
                ${request.botId === undefined ? sql`` : sql`AND responsible_bot_id = ${request.botId}`}
            `;
            const [delivStats] = yield* sql<{
              readonly pendingCount: number;
              readonly withheldPausedCount: number;
              readonly quotaCount: number;
              readonly offlineCount: number;
              readonly authCount: number;
            }>`
              SELECT
                COALESCE(SUM(CASE WHEN d.status = 'pending' THEN 1 ELSE 0 END), 0) AS pendingCount,
                COALESCE(SUM(CASE WHEN d.status = 'withheld_rule_paused' THEN 1 ELSE 0 END), 0) AS withheldPausedCount,
                COALESCE(SUM(CASE WHEN d.status = 'suppressed_quota' THEN 1 ELSE 0 END), 0) AS quotaCount,
                COALESCE(SUM(CASE WHEN d.status = 'suppressed_offline' THEN 1 ELSE 0 END), 0) AS offlineCount,
                COALESCE(SUM(CASE WHEN d.status = 'denied_auth' THEN 1 ELSE 0 END), 0) AS authCount
              FROM exodus_observation_deliveries AS d
              ${deliveryFilterClause(sql, subIds, hasFilter, request.botId)}
            `;
            const [grantCount] = yield* sql<{ readonly cnt: number }>`
              SELECT COUNT(*) AS cnt FROM exodus_automation_grants
              WHERE revoked_at IS NULL
                ${request.botId === undefined ? sql`` : sql`AND bot_id = ${request.botId}`}
            `;
            const [disclosureCount] = yield* sql<{ readonly cnt: number }>`
              SELECT COUNT(*) AS cnt FROM exodus_source_disclosure_grants
              WHERE revoked_at IS NULL
                AND (expires_at IS NULL OR expires_at > ${nowIso})
                ${request.botId === undefined ? sql`` : sql`AND target_bot_id = ${request.botId}`}
                ${hasFilter ? sql`AND subscription_id IN ${sql.in(subIds)}` : sql``}
            `;
            return {
              subscriptionsActive: activeSubIds,
              subscriptionsPaused: pausedSubIds,
              rulesActive: Number(ruleStats?.activeCount ?? 0),
              rulesPaused: Number(ruleStats?.pausedCount ?? 0),
              rulesAwaitingApproval: Number(ruleStats?.approvalCount ?? 0),
              deliveriesPending: Number(delivStats?.pendingCount ?? 0),
              deliveriesWithheldRulePaused: Number(delivStats?.withheldPausedCount ?? 0),
              deliveriesSuppressedQuota: Number(delivStats?.quotaCount ?? 0),
              deliveriesSuppressedOffline: Number(delivStats?.offlineCount ?? 0),
              deliveriesDeniedAuth: Number(delivStats?.authCount ?? 0),
              automationGrantsActive: Number(grantCount?.cnt ?? 0),
              disclosureGrantsActive: Number(disclosureCount?.cnt ?? 0),
            } satisfies ObservationLiveSummary;
          }),
        )
        .pipe(Effect.provideService(SqlClient.SqlClient, sql), NodeSqliteClient.readOnly, Effect.catch(asFault)),
  );

  const queryHistory: ObservationQuery["Service"]["queryHistory"] = Effect.fn(
    "ObservationQuery.queryHistory",
  )((request: ObservationHistoryQueryRequest) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const nowIso = DateTime.formatIso(yield* DateTime.now) as ObservationInstant;
          const limit = Math.min(
            OBSERVATION_HISTORY_MAX_LIMIT,
            Math.max(1, Math.floor(request.limit ?? OBSERVATION_HISTORY_DEFAULT_LIMIT)),
          );
          const parsedCursor =
            request.after === undefined || request.after === null
              ? Option.none()
              : decodeHistoryCursor(request.after);
          if (request.after !== undefined && request.after !== null && Option.isNone(parsedCursor)) {
            return yield* Effect.fail(new Error("Invalid observation history cursor"));
          }
          if (Option.isSome(parsedCursor) && parsedCursor.value.kind !== request.kind) {
            return yield* Effect.fail(new Error("Mismatched observation history cursor kind"));
          }

          const subscriptions = yield* readSubscriptionsInTx(sql, request, nowIso, true);
          const subIds = subscriptions.map((sub) => sub.subscriptionId);
          const hasFilter = request.subscriptionId !== undefined || request.botId !== undefined;
          if (hasFilter && subIds.length === 0) {
            return request.kind === "events"
              ? ({ kind: "events", items: [], nextCursor: null } satisfies ObservationHistoryQueryPage)
              : ({ kind: "deliveries", items: [], nextCursor: null } satisfies ObservationHistoryQueryPage);
          }

          const keyset = Option.getOrUndefined(parsedCursor);
          if (request.kind === "events") {
            const rows = yield* sql<EventQueryRow>`
              SELECT e.event_id AS eventId, e.subscription_id AS subscriptionId,
                     s.owner_kind AS ownerKind, e.dedupe_key AS dedupeKey,
                     e.source_id AS sourceId, e.source_revision AS revision,
                     e.occurred_at AS occurredAt, e.received_at AS receivedAt,
                     e.relay_received_at AS relayReceivedAt,
                     CASE
                       WHEN s.owner_kind = 'user_private' THEN ${PRIVATE_SUMMARY_TITLE}
                       ELSE e.summary_title
                     END AS summaryTitle,
                     CASE
                       WHEN s.owner_kind = 'user_private' THEN NULL
                       ELSE e.payload_json
                     END AS payloadJson,
                     e.created_at AS createdAt
              FROM exodus_observation_events AS e
              JOIN exodus_observation_subscriptions AS s ON s.subscription_id = e.subscription_id
              WHERE 1 = 1
                ${hasFilter ? sql`AND e.subscription_id IN ${sql.in(subIds)}` : sql``}
                ${
                  keyset === undefined
                    ? sql``
                    : sql`AND (e.occurred_at < ${keyset.stamp} OR (e.occurred_at = ${keyset.stamp} AND e.event_id < ${keyset.id}))`
                }
              ORDER BY e.occurred_at DESC, e.event_id DESC
              LIMIT ${limit + 1}
            `;
            const hasMore = rows.length > limit;
            const sliced = hasMore ? rows.slice(0, limit) : rows;
            const items = yield* decodeEventRows(sliced);
            const tail = items.at(-1);
            return {
              kind: "events",
              items,
              nextCursor:
                hasMore && tail !== undefined
                  ? encodeHistoryCursor({ kind: "events", stamp: tail.occurredAt, id: tail.eventId })
                  : null,
            } satisfies ObservationHistoryQueryPage;
          }

          const rows = yield* sql<DeliveryQueryRow>`
            SELECT d.delivery_id AS deliveryId, d.subscription_id AS subscriptionId, d.rule_id AS ruleId,
                   d.rule_version AS ruleVersion, d.channel, d.grant_id AS grantId,
                   d.grant_revision AS grantRevision, d.coalesce_key AS coalesceKey,
                   d.event_ids_json AS eventIdsJson, d.source_refs_json AS sourceRefsJson,
                   d.sealed_action_json AS sealedActionJson, d.timing_generation AS timingGeneration,
                   d.due_mono_ms AS dueMonoMs, d.claim_generation AS claimGeneration,
                   d.claimed_mono_ms AS claimedMonoMs, d.status, d.execution_ref AS executionRef,
                   d.reason, d.created_at AS createdAt, d.updated_at AS updatedAt
            FROM exodus_observation_deliveries AS d
            ${deliveryFilterClause(sql, subIds, hasFilter, request.botId)}
            ${
              keyset === undefined
                ? sql``
                : sql`AND (d.created_at < ${keyset.stamp} OR (d.created_at = ${keyset.stamp} AND d.delivery_id < ${keyset.id}))`
            }
            ORDER BY d.created_at DESC, d.delivery_id DESC
            LIMIT ${limit + 1}
          `;
          const hasMore = rows.length > limit;
          const sliced = hasMore ? rows.slice(0, limit) : rows;
          const items = yield* decodeDeliveryRows(sliced);
          const tail = items.at(-1);
          return {
            kind: "deliveries",
            items,
            nextCursor:
              hasMore && tail !== undefined
                ? encodeHistoryCursor({
                    kind: "deliveries",
                    stamp: tail.createdAt,
                    id: tail.deliveryId,
                  })
                : null,
          } satisfies ObservationHistoryQueryPage;
        }),
      )
      .pipe(Effect.provideService(SqlClient.SqlClient, sql), NodeSqliteClient.readOnly, Effect.catch(asFault)),
  );

  const subscribeStream: ObservationQuery["Service"]["subscribeStream"] = (
    request: ObservationSubscribeRequest = {},
  ) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading SQLite bounds so no commit notification is missed across snapshot boundary.
        const { commits } = yield* eventStore.subscribeExodusCommits;
        const makeCursor = (sequence: number) =>
          ProjectionCursor.make({
            streamId: OBSERVATION_PROJECTION_STREAM_ID,
            sequence,
          });
        const tracker = new ScopedStreamTracker();
        const filterRequest: ObservationSnapshotRequest = {
          ...(request.subscriptionId === undefined ? {} : { subscriptionId: request.subscriptionId }),
          ...(request.botId === undefined ? {} : { botId: request.botId }),
        };

        const projectReplayedRow = Effect.fn("ObservationQuery.projectReplayRow")(function* (
          row: {
            readonly sequence: number;
            readonly eventId: EventId;
            readonly requestId: RequestId | null;
            readonly occurredAt: ObservationInstant;
            readonly change: ObservationProjectionChange;
          },
          visibleSubIdsForBot: ReadonlySet<string>,
          nowIso: ObservationInstant,
        ) {
          const cursor = makeCursor(row.sequence);
          const toDelta = (change: ObservationProjectionChange): ObservationProjectionStreamItem => ({
            kind: "delta",
            delta: {
              cursor,
              eventId: row.eventId,
              requestId: row.requestId,
              occurredAt: row.occurredAt,
              change,
            },
          });

          if (row.change.kind === "remove") {
            const removals =
              filterRequest.subscriptionId === undefined && filterRequest.botId === undefined
                ? tracker.has(row.change.key)
                  ? tracker.removeKey(row.change.key, row.change.version)
                  : [{ key: row.change.key, version: row.change.version }]
                : tracker.removeKey(row.change.key, row.change.version);
            return removals.map(({ key, version }) =>
              toDelta({ kind: "remove", key, version }),
            );
          }

          const entity = row.change.entity;
          if (entity.entity === "event" && tracker.ownerKindForEvent(entity.value) === undefined) {
            const [subRow] = yield* sql<{ readonly ownerKind: ObservationSubscription["ownerKind"] }>`
              SELECT owner_kind AS ownerKind
              FROM exodus_observation_subscriptions
              WHERE subscription_id = ${entity.value.subscriptionId}
            `;
            if (subRow !== undefined) {
              tracker.cacheOwnerKind(entity.value.subscriptionId, subRow.ownerKind);
            }
          }
          const inScope = isEntityInSubscriberScope(
            entity,
            request,
            tracker,
            visibleSubIdsForBot,
            nowIso,
          );
          const applied = tracker.applyUpsert(entity, inScope);
          if (applied.action === "skip") return [] as ReadonlyArray<ObservationProjectionStreamItem>;
          if (applied.action === "emit_upsert") {
            return [toDelta({ kind: "upsert", entity: applied.entity })];
          }
          return applied.removals.map(({ key, version }) =>
            toDelta({ kind: "remove", key, version }),
          );
        });

        const tail = (initial: ReplayPageState) =>
          Stream.paginate<
            ReplayPageState,
            ObservationProjectionStreamItem,
            SqlError | Schema.SchemaError | unknown
          >(initial, ({ sequence, replayHead }) =>
            Effect.gen(function* () {
              if (replayHead === sequence) {
                return [
                  [{ kind: "synchronized", cursor: makeCursor(sequence) }],
                  Option.some({ sequence, replayHead: null }),
                ] as const;
              }
              const step = yield* sql
                .withTransaction(
                  Effect.gen(function* () {
                    const nowIso = DateTime.formatIso(yield* DateTime.now) as ObservationInstant;
                    const page = yield* readObservationEventsPageInTx(
                      sequence,
                      replayHead ?? Number.MAX_SAFE_INTEGER,
                    );
                    if (page.expired) return page;
                    const visibleSubs =
                      filterRequest.botId === undefined
                        ? ([] as ReadonlyArray<ObservationSubscription>)
                        : yield* readSubscriptionsInTx(sql, filterRequest, nowIso);
                    const visibleSubIds = new Set(visibleSubs.map((s) => s.subscriptionId));
                    const items: Array<ObservationProjectionStreamItem> = [];
                    for (const row of page.rows) {
                      const projected = yield* projectReplayedRow(row, visibleSubIds, nowIso);
                      items.push(...projected);
                    }
                    return {
                      expired: false as const,
                      through: page.through,
                      rows: page.rows,
                      items,
                    };
                  }),
                )
                .pipe(NodeSqliteClient.readOnly);
              if (step.expired) {
                return [
                  [{ kind: "snapshot_required", reason: "cursor_expired" }],
                  Option.none(),
                ] as const;
              }
              const lastSequence = step.rows.at(-1)?.sequence ?? sequence;
              if (replayHead === null && lastSequence === sequence) {
                yield* PubSub.take(commits);
              }
              return [
                step.items,
                Option.some({
                  sequence:
                    step.rows.length < OBSERVATION_REPLAY_PAGE_SIZE ? step.through : lastSequence,
                  replayHead,
                }),
              ] as const;
            }),
          );

        const after = request.after ?? null;
        if (after === null) {
          const initialStream = Stream.callback<
            Extract<ObservationProjectionStreamItem, { kind: "snapshot" }>,
            unknown
          >(
            (queue) =>
              Effect.gen(function* () {
                const snap = yield* sql
                  .withTransaction(
                    Effect.gen(function* () {
                      const { head } = yield* readObservationBoundsInTx;
                      const cursor = makeCursor(head);
                      return yield* readSnapshotInTx(filterRequest, cursor);
                    }),
                  )
                  .pipe(NodeSqliteClient.readOnly);
                tracker.seedSnapshot(snap);
                yield* Queue.offer(queue, {
                  kind: "snapshot",
                  page: 0,
                  last: true,
                  snapshot: snap,
                });
                yield* Queue.end(queue);
              }),
            { bufferSize: 1 },
          );
          return initialStream.pipe(
            Stream.flatMap((item) => {
              const sequence = item.snapshot.cursor?.sequence ?? 0;
              return Stream.concat(
                Stream.succeed<ObservationProjectionStreamItem>(item),
                tail({ sequence, replayHead: sequence }),
              );
            }),
          );
        }

        const resumeState = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const bounds = yield* readObservationBoundsInTx;
              const nowIso = DateTime.formatIso(yield* DateTime.now) as ObservationInstant;
              const snap = yield* readSnapshotInTx(filterRequest, makeCursor(bounds.head));
              return { bounds, snap, nowIso } as const;
            }),
          )
          .pipe(NodeSqliteClient.readOnly);

        if (after.streamId !== OBSERVATION_PROJECTION_STREAM_ID) {
          return Stream.succeed<ObservationProjectionStreamItem>({
            kind: "snapshot_required",
            reason: "stream_changed",
          });
        }
        if (after.sequence < resumeState.bounds.watermark) {
          return Stream.succeed<ObservationProjectionStreamItem>({
            kind: "snapshot_required",
            reason: "cursor_expired",
          });
        }
        if (after.sequence > resumeState.bounds.head) {
          return Stream.succeed<ObservationProjectionStreamItem>({
            kind: "snapshot_required",
            reason: "gap",
          });
        }

        tracker.seedSnapshot(resumeState.snap);
        return tail({ sequence: after.sequence, replayHead: resumeState.bounds.head });
      }),
    ).pipe(
      Stream.tapError((cause) => Effect.logError("Exodus observation subscription failed", cause)),
      Stream.mapError(() => ({ _tag: "internal_fault" }) as const satisfies InternalFault),
    );

  const subscribe: ObservationQuery["Service"]["subscribe"] = (request) =>
    subscribeStream(request).pipe(
      Stream.mapConcat((item) => toObservationProjectionUpdates(item)),
    );

  return ObservationQuery.of({
    snapshot,
    subscribe,
    subscribeStream,
    summary,
    queryHistory,
  });
});

export const layer = Layer.effect(ObservationQuery, make);
