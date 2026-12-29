import {
  AutomationGrant,
  AutomationGrantCeiling,
  AutomationRuleAction,
  AutomationRuleProposal,
  SourceDisclosureGrant,
} from "@exodus/contracts/automation";
import type { BotId, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import {
  ObservationCorrelation,
  ObservationCoverageInterval,
  ObservationCursor,
  ObservationDelivery,
  ObservationEvent,
  ObservationInstant,
  ObservationRule,
  ObservationSubscription,
  SealedObservationAction,
  type ObservationProjectionSnapshot,
  type ObservationSnapshotRequest,
} from "@exodus/contracts/observation";
import type { ObservationSnapshotPaginatedRequest } from "@exodus/contracts/protocol/rpc";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { projectGrantAllows } from "../../access/project-grants/ProjectGrants.ts";

const OBSERVATION_SNAPSHOT_EVENT_LIMIT = 128;
const OBSERVATION_SNAPSHOT_DELIVERY_LIMIT = 128;
const OBSERVATION_SNAPSHOT_MAX_PAGINATED_LIMIT = 500;
const OBSERVATION_SNAPSHOT_COVERAGE_LIMIT = 256;
export const PRIVATE_SUMMARY_TITLE = "Private observation event";
const PRIVATE_REDACTED_PAYLOAD: Schema.Json = { redacted: true, ownerKind: "user_private" };

const SubscriptionRow = Schema.Struct({
  ...ObservationSubscription.fields,
  schedule: Schema.NullOr(Schema.fromJsonString(ObservationSubscription.fields.schedule)),
}).pipe(Schema.decodeTo(ObservationSubscription));

const decodeSubscriptionRow = Schema.decodeUnknownEffect(SubscriptionRow);

export interface CollectionStatusRow {
  readonly lastAttemptAt: ObservationInstant | null;
  readonly lastSuccessAt: ObservationInstant | null;
  readonly failure: NonNullable<ObservationSubscription["collection"]>["failure"];
  readonly notBeforeMs: number | null;
}

export function collectionStatusFields({
  lastAttemptAt,
  lastSuccessAt,
  failure,
  notBeforeMs,
}: CollectionStatusRow) {
  if (lastAttemptAt === null) return {};
  const retryAt =
    notBeforeMs !== null && notBeforeMs > 0
      ? DateTime.formatIso(DateTime.makeUnsafe(notBeforeMs))
      : null;
  return { collection: { lastAttemptAt, lastSuccessAt, failure, retryAt } };
}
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
const decodeGrantCeiling = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AutomationGrantCeiling),
);
const decodePayload = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
const decodeEventIds = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ObservationDelivery.fields.eventIds),
);
const decodeSourceRefs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ObservationDelivery.fields.sourceRefs),
);

export function redactPrivateEvent(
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

function sqlSubFilterForBot(sql: SqlClient.SqlClient, botId: BotId, nowIso: ObservationInstant) {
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
        ${projectGrantAllows(sql, sql`${botId}`, sql`s.project_id`, "read")}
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

export const readSubscriptionsInTx = Effect.fn("ObservationQuery.readSubscriptions")(function* (
  sql: SqlClient.SqlClient,
  request: ObservationSnapshotRequest,
  nowIso: ObservationInstant,
  includeRemoved = false,
) {
  const rows = yield* sql<CollectionStatusRow>`
    SELECT s.subscription_id AS subscriptionId, s.source_kind AS sourceKind, s.target_key AS targetKey,
           s.credential_scope_key AS credentialScopeKey, s.filter_digest AS filterDigest,
           s.owner_kind AS ownerKind, s.owner_id AS ownerId, s.project_id AS projectId,
           s.exclusive_bot_id AS exclusiveBotId, s.schedule_json AS schedule,
           s.next_due_at AS nextDueAt, s.status, s.version, s.created_at AS createdAt,
           s.updated_at AS updatedAt,
           b.last_attempt_at AS lastAttemptAt, b.last_success_at AS lastSuccessAt,
           b.failure, b.not_before_ms AS notBeforeMs
    FROM exodus_observation_subscriptions AS s
    LEFT JOIN exodus_observation_collector_backoff AS b
      ON b.subscription_id = s.subscription_id AND b.subscription_version = s.version
      AND b.account_generation IS NULL
    WHERE 1 = 1
      ${includeRemoved ? sql`` : sql`AND s.status NOT IN ('revoked', 'deleted')`}
      ${request.subscriptionId === undefined ? sql`` : sql`AND s.subscription_id = ${request.subscriptionId}`}
      ${request.botId === undefined ? sql`` : sqlSubFilterForBot(sql, request.botId, nowIso)}
    ORDER BY s.created_at ASC, s.subscription_id ASC
  `;
  return yield* Effect.forEach(rows, (row) =>
    decodeSubscriptionRow({ ...row, ...collectionStatusFields(row) }),
  );
});

const readSnapshotCursorsAndCoverageInTx = Effect.fn(
  "ObservationQuery.readSnapshotCursorsAndCoverage",
)(function* (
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
  const coverageIntervals = yield* Effect.forEach(intervalRows, (row) =>
    decodeCoverageInterval(row),
  );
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

export const decodeEventRows = (rows: ReadonlyArray<EventQueryRow>) =>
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

interface SnapshotPagination {
  readonly cursor: string | null;
  readonly limit: number | undefined;
  readonly active: boolean;
}

function normalizeSnapshotPagination(
  request: Pick<ObservationSnapshotPaginatedRequest, "cursor" | "limit">,
): SnapshotPagination {
  const cursor = request.cursor ?? null;
  const limit =
    request.limit === undefined
      ? undefined
      : Math.min(OBSERVATION_SNAPSHOT_MAX_PAGINATED_LIMIT, Math.max(1, Math.floor(request.limit)));
  return {
    cursor,
    limit,
    active: limit !== undefined || cursor !== null,
  };
}

const readSnapshotEventsAndCorrelationsInTx = Effect.fn(
  "ObservationQuery.readSnapshotEventsAndCorrelations",
)(function* (
  sql: SqlClient.SqlClient,
  subIds: ReadonlyArray<ObservationSubscriptionId>,
  hasFilter: boolean,
  pagination: SnapshotPagination,
) {
  const eventRows = pagination.active
    ? yield* sql<EventQueryRow>`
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
        WHERE 1 = 1
          ${hasFilter ? sql`AND e.subscription_id IN ${sql.in(subIds)}` : sql``}
          ${pagination.cursor === null ? sql`` : sql`AND e.event_id > ${pagination.cursor}`}
        ORDER BY e.event_id ASC
        ${pagination.limit === undefined ? sql`` : sql`LIMIT ${pagination.limit}`}
      `
    : yield* sql<EventQueryRow>`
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
  if (!pagination.active) {
    events.sort(
      (left, right) =>
        left.occurredAt.localeCompare(right.occurredAt) ||
        left.eventId.localeCompare(right.eventId),
    );
  }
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
});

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

export const decodeDeliveryRows = (rows: ReadonlyArray<DeliveryQueryRow>) =>
  Effect.forEach(rows, ({ eventIdsJson, sourceRefsJson, sealedActionJson, ...row }) =>
    Effect.all({
      eventIds: decodeEventIds(eventIdsJson),
      sourceRefs: decodeSourceRefs(sourceRefsJson),
      sealedAction: decodeSealedAction(sealedActionJson),
    }).pipe(Effect.flatMap((decoded) => decodeDelivery({ ...row, ...decoded }))),
  );

export function deliveryFilterClause(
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

const readSnapshotRulesAndDeliveriesInTx = Effect.fn(
  "ObservationQuery.readSnapshotRulesAndDeliveries",
)(function* (
  sql: SqlClient.SqlClient,
  subIds: ReadonlyArray<ObservationSubscriptionId>,
  hasFilter: boolean,
  request: ObservationSnapshotRequest,
  pagination: SnapshotPagination,
) {
  const ruleRows = yield* sql<{
    readonly ruleId: string;
    readonly subscriptionId: string;
    readonly executorKind: string;
    readonly responsibleBotId: string | null;
    readonly targetProjectId: string | null;
    readonly reportTargetConversationId: string | null;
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
           report_target_conversation_id AS reportTargetConversationId,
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
  const rules = yield* Effect.forEach(
    ruleRows,
    ({ actionJson, pendingProposalJson, reportTargetConversationId, ...row }) =>
      Effect.all({
        action: decodeRuleAction(actionJson),
        pendingProposal: decodePendingProposal(pendingProposalJson),
      }).pipe(
        Effect.flatMap((decoded) =>
          decodeRule({
            ...row,
            ...(reportTargetConversationId === null ? {} : { reportTargetConversationId }),
            ...decoded,
            offlineCatchupEnabled: row.offlineCatchupEnabled === 1,
          }),
        ),
      ),
  );

  const deliveryRows = pagination.active
    ? yield* sql<DeliveryQueryRow>`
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
          ${pagination.cursor === null ? sql`` : sql`AND d.delivery_id > ${pagination.cursor}`}
        ORDER BY d.delivery_id ASC
        ${pagination.limit === undefined ? sql`` : sql`LIMIT ${pagination.limit}`}
      `
    : yield* sql<DeliveryQueryRow>`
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
  if (!pagination.active) {
    deliveries.sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.deliveryId.localeCompare(right.deliveryId),
    );
  }
  return { rules, deliveries } as const;
});

const readSnapshotGrantsInTx = Effect.fn("ObservationQuery.readSnapshotGrants")(function* (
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

export const readSnapshotInTx = Effect.fn("ObservationQuery.readSnapshot")(function* (
  sql: SqlClient.SqlClient,
  request: ObservationSnapshotPaginatedRequest = {},
  cursor: ProjectionCursor,
) {
  const nowIso = DateTime.formatIso(yield* DateTime.now) as ObservationInstant;
  const scopeFilter: ObservationSnapshotRequest = {
    ...(request.subscriptionId === undefined ? {} : { subscriptionId: request.subscriptionId }),
    ...(request.botId === undefined ? {} : { botId: request.botId }),
  };
  const pagination = normalizeSnapshotPagination(request);
  const subscriptions = yield* readSubscriptionsInTx(sql, scopeFilter, nowIso);
  const subIds = subscriptions.map((sub) => sub.subscriptionId);
  const hasFilter = scopeFilter.subscriptionId !== undefined || scopeFilter.botId !== undefined;
  if (hasFilter && subIds.length === 0) {
    const emptyGrants = yield* readSnapshotGrantsInTx(
      sql,
      [],
      false,
      scopeFilter.botId === undefined ? {} : { botId: scopeFilter.botId },
      nowIso,
    );
    return {
      cursor,
      subscriptions: [],
      cursors: [],
      coverageIntervals: [],
      events: [],
      correlations: [],
      rules: [],
      deliveries: [],
      automationGrants:
        scopeFilter.subscriptionId !== undefined ? [] : emptyGrants.automationGrants,
      disclosureGrants: emptyGrants.disclosureGrants,
    } satisfies ObservationProjectionSnapshot;
  }

  const { cursors, coverageIntervals } = yield* readSnapshotCursorsAndCoverageInTx(
    sql,
    subIds,
    hasFilter,
  );
  const { events, correlations } = yield* readSnapshotEventsAndCorrelationsInTx(
    sql,
    subIds,
    hasFilter,
    pagination,
  );
  const { rules, deliveries } = yield* readSnapshotRulesAndDeliveriesInTx(
    sql,
    subIds,
    hasFilter,
    scopeFilter,
    pagination,
  );
  const { automationGrants, disclosureGrants } = yield* readSnapshotGrantsInTx(
    sql,
    subIds,
    hasFilter,
    scopeFilter,
    nowIso,
  );

  return {
    cursor,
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

export const readHistoryEventsInTx = Effect.fn("ObservationQuery.readHistoryEvents")(function* (
  sql: SqlClient.SqlClient,
  subIds: ReadonlyArray<ObservationSubscriptionId>,
  hasFilter: boolean,
  keyset: { readonly stamp: ObservationInstant; readonly id: string } | undefined,
  limit: number,
) {
  return yield* sql<EventQueryRow>`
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
});

export const readHistoryDeliveriesInTx = Effect.fn("ObservationQuery.readHistoryDeliveries")(
  function* (
    sql: SqlClient.SqlClient,
    subIds: ReadonlyArray<ObservationSubscriptionId>,
    hasFilter: boolean,
    keyset: { readonly stamp: ObservationInstant; readonly id: string } | undefined,
    limit: number,
    botId: BotId | undefined,
  ) {
    return yield* sql<DeliveryQueryRow>`
    SELECT d.delivery_id AS deliveryId, d.subscription_id AS subscriptionId, d.rule_id AS ruleId,
           d.rule_version AS ruleVersion, d.channel, d.grant_id AS grantId,
           d.grant_revision AS grantRevision, d.coalesce_key AS coalesceKey,
           d.event_ids_json AS eventIdsJson, d.source_refs_json AS sourceRefsJson,
           d.sealed_action_json AS sealedActionJson, d.timing_generation AS timingGeneration,
           d.due_mono_ms AS dueMonoMs, d.claim_generation AS claimGeneration,
           d.claimed_mono_ms AS claimedMonoMs, d.status, d.execution_ref AS executionRef,
           d.reason, d.created_at AS createdAt, d.updated_at AS updatedAt
    FROM exodus_observation_deliveries AS d
    ${deliveryFilterClause(sql, subIds, hasFilter, botId)}
    ${
      keyset === undefined
        ? sql``
        : sql`AND (d.created_at < ${keyset.stamp} OR (d.created_at = ${keyset.stamp} AND d.delivery_id < ${keyset.id}))`
    }
    ORDER BY d.created_at DESC, d.delivery_id DESC
    LIMIT ${limit + 1}
  `;
  },
);
