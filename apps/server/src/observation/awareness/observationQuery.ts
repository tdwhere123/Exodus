import type {
  AutomationRuleGetRequest,
  AutomationRuleGetResponse,
  AutomationRuleListRequest,
  AutomationRuleListResponse,
  ObservationSubscriptionGetRequest,
  ObservationSubscriptionGetResponse,
  ObservationSubscriptionListRequest,
  ObservationSubscriptionListResponse,
  ObservationSnapshotPaginatedRequest,
} from "@exodus/contracts/protocol/rpc";
import type {
  BotId,
  ObservationRuleId,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import {
  ObservationInstant,
  type ObservationDelivery,
  type ObservationEvent,
  type ObservationProjectionSnapshot,
  type ObservationRule,
  type ObservationProjectionStreamItem,
  type ObservationSnapshotRequest,
  type ObservationSubscribeRequest,
} from "@exodus/contracts/observation";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Stream from "effect/Stream";
import { isSupportedObservationSourceKind } from "../subscription/sourceKindSupport.ts";
import {
  readSubscriptionsInTx,
  readHistoryEventsInTx,
  decodeEventRows,
  readHistoryDeliveriesInTx,
  decodeDeliveryRows,
  deliveryFilterClause,
  readSnapshotInTx,
} from "./observationProjectionRows.ts";
import {
  OBSERVATION_PROJECTION_STREAM_ID,
  makeObservationProjectionStream,
} from "./observationProjectionStream.ts";

import { readCursorInTx, readObservationRuleInTx } from "../truth/observationStore.ts";

export {
  OBSERVATION_PROJECTION_STREAM_ID,
  type ObservationProjectionStoredEvent,
  appendObservationEventsInTx,
} from "./observationProjectionStream.ts";

const OBSERVATION_HISTORY_DEFAULT_LIMIT = 50;
const OBSERVATION_HISTORY_MAX_LIMIT = 200;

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

const HistoryKeysetSchema = Schema.fromJsonString(
  Schema.Struct({
    kind: Schema.Literals(["events", "deliveries"]),
    stamp: ObservationInstant,
    id: Schema.String,
  }),
);
const decodeHistoryCursor = Schema.decodeUnknownOption(HistoryKeysetSchema);
const encodeHistoryCursor = Schema.encodeSync(HistoryKeysetSchema);

const logAndFailInternalFault = (cause: unknown) =>
  Effect.logError("Exodus observation query failed", cause).pipe(
    Effect.andThen(Effect.fail({ _tag: "internal_fault" } as const satisfies InternalFault)),
  );

export class ObservationQuery extends Context.Service<
  ObservationQuery,
  {
    readonly snapshot: (
      request?: ObservationSnapshotPaginatedRequest,
    ) => Effect.Effect<ObservationProjectionSnapshot, InternalFault>;
    readonly subscribeStream: (
      request?: ObservationSubscribeRequest,
      options?: { readonly snapshotPageSize?: number },
    ) => Stream.Stream<ObservationProjectionStreamItem, InternalFault>;
    readonly summary: (
      request?: ObservationSnapshotRequest,
    ) => Effect.Effect<ObservationLiveSummary, InternalFault>;
    readonly getSubscription: (
      request: typeof ObservationSubscriptionGetRequest.Type,
    ) => Effect.Effect<typeof ObservationSubscriptionGetResponse.Type, InternalFault>;
    readonly listSubscriptions: (
      request: typeof ObservationSubscriptionListRequest.Type,
    ) => Effect.Effect<typeof ObservationSubscriptionListResponse.Type, InternalFault>;
    readonly getRule: (
      request: typeof AutomationRuleGetRequest.Type,
    ) => Effect.Effect<typeof AutomationRuleGetResponse.Type, InternalFault>;
    readonly listRules: (
      request: typeof AutomationRuleListRequest.Type,
    ) => Effect.Effect<typeof AutomationRuleListResponse.Type, InternalFault>;
    readonly queryHistory: (
      request: ObservationHistoryQueryRequest,
    ) => Effect.Effect<ObservationHistoryQueryPage, InternalFault>;
  }
>()("@exodus/server/observation/awareness/observationQuery") {}

const makeCrudQueries = Effect.fn("ObservationQuery.makeCrudQueries")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const configuredRegistry = Option.getOrUndefined(
    yield* Effect.serviceOption(EnvironmentSourceRegistry),
  );
  const read = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    sql
      .withTransaction(effect)
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        NodeSqliteClient.readOnly,
        Effect.catch(logAndFailInternalFault),
      );

  const getSubscription: ObservationQuery["Service"]["getSubscription"] = Effect.fn(
    "ObservationQuery.getSubscription",
  )(function* ({ subscriptionId }) {
    const registry =
      Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry)) ??
      configuredRegistry;
    return yield* read(
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const [subscription] = yield* readSubscriptionsInTx(sql, { subscriptionId }, now, true);
        if (subscription === undefined)
          return { subscription: null, cursor: null, supported: false };
        return {
          subscription,
          cursor: (yield* readCursorInTx(subscriptionId)) ?? null,
          supported: isSupportedObservationSourceKind(subscription.sourceKind, registry),
        };
      }),
    );
  });

  const listSubscriptions: ObservationQuery["Service"]["listSubscriptions"] = Effect.fn(
    "ObservationQuery.listSubscriptions",
  )((request) =>
    read(
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const subscriptions = yield* readSubscriptionsInTx(sql, request, now, true);
        return {
          subscriptions: subscriptions.filter(
            (sub) =>
              (request.includeDeleted === true || sub.status !== "deleted") &&
              (request.status === undefined || sub.status === request.status) &&
              (request.sourceKind === undefined || sub.sourceKind === request.sourceKind),
          ),
        };
      }),
    ),
  );

  const getRule: ObservationQuery["Service"]["getRule"] = Effect.fn("ObservationQuery.getRule")(
    ({ ruleId }) =>
      read(readObservationRuleInTx(ruleId).pipe(Effect.map((rule) => ({ rule: rule ?? null })))),
  );

  const listRules: ObservationQuery["Service"]["listRules"] = Effect.fn(
    "ObservationQuery.listRules",
  )((request) =>
    read(
      Effect.gen(function* () {
        const rows = yield* sql<{ ruleId: ObservationRuleId }>`
      SELECT rule_id AS ruleId FROM exodus_observation_rules WHERE 1 = 1
        ${request.subscriptionId === undefined ? sql`` : sql`AND subscription_id = ${request.subscriptionId}`}
        ${request.botId === undefined ? sql`` : sql`AND responsible_bot_id = ${request.botId}`}
        ${request.status === undefined ? sql`` : sql`AND status = ${request.status}`}
      ORDER BY rule_id
    `;
        const rules = yield* Effect.forEach(rows, ({ ruleId }) =>
          readObservationRuleInTx(ruleId).pipe(
            Effect.filterOrFail(
              (rule): rule is ObservationRule => rule !== undefined,
              () => ({ _tag: "internal_fault" }) as const,
            ),
          ),
        );
        return { rules };
      }),
    ),
  );

  return { getSubscription, listSubscriptions, getRule, listRules };
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { subscribeStream, readObservationBoundsInTx } = yield* makeObservationProjectionStream;

  const snapshot: ObservationQuery["Service"]["snapshot"] = Effect.fn("ObservationQuery.snapshot")(
    (request?: ObservationSnapshotPaginatedRequest) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const { head } = yield* readObservationBoundsInTx();
            const cursor = ProjectionCursor.make({
              streamId: OBSERVATION_PROJECTION_STREAM_ID,
              sequence: head,
            });
            return yield* readSnapshotInTx(sql, request, cursor);
          }),
        )
        .pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          NodeSqliteClient.readOnly,
          Effect.catch(logAndFailInternalFault),
        ),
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
        .pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          NodeSqliteClient.readOnly,
          Effect.catch(logAndFailInternalFault),
        ),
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
          if (
            request.after !== undefined &&
            request.after !== null &&
            Option.isNone(parsedCursor)
          ) {
            return yield* Effect.fail({
              _tag: "invalid_history_cursor",
              reason: "malformed",
            } as const);
          }
          if (Option.isSome(parsedCursor) && parsedCursor.value.kind !== request.kind) {
            return yield* Effect.fail({
              _tag: "invalid_history_cursor",
              reason: "kind_mismatch",
            } as const);
          }

          const subscriptions = yield* readSubscriptionsInTx(sql, request, nowIso, true);
          const subIds = subscriptions.map((sub) => sub.subscriptionId);
          const hasFilter = request.subscriptionId !== undefined || request.botId !== undefined;
          if (hasFilter && subIds.length === 0) {
            return request.kind === "events"
              ? ({
                  kind: "events",
                  items: [],
                  nextCursor: null,
                } satisfies ObservationHistoryQueryPage)
              : ({
                  kind: "deliveries",
                  items: [],
                  nextCursor: null,
                } satisfies ObservationHistoryQueryPage);
          }

          const keyset = Option.getOrUndefined(parsedCursor);
          if (request.kind === "events") {
            const rows = yield* readHistoryEventsInTx(sql, subIds, hasFilter, keyset, limit);
            const hasMore = rows.length > limit;
            const sliced = hasMore ? rows.slice(0, limit) : rows;
            const items = yield* decodeEventRows(sliced);
            const tail = items.at(-1);
            return {
              kind: "events",
              items,
              nextCursor:
                hasMore && tail !== undefined
                  ? encodeHistoryCursor({
                      kind: "events",
                      stamp: tail.occurredAt,
                      id: tail.eventId,
                    })
                  : null,
            } satisfies ObservationHistoryQueryPage;
          }

          const rows = yield* readHistoryDeliveriesInTx(
            sql,
            subIds,
            hasFilter,
            keyset,
            limit,
            request.botId,
          );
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
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        NodeSqliteClient.readOnly,
        Effect.catch(logAndFailInternalFault),
      ),
  );

  return ObservationQuery.of({
    ...(yield* makeCrudQueries()),
    snapshot,
    subscribeStream,
    summary,
    queryHistory,
  });
});

export const layer = Layer.effect(ObservationQuery, make);
