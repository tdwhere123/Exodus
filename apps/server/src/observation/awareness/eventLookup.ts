import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { ObservationInstant, ObservationSourceKind } from "@exodus/contracts/observation";
import {
  ObservationRuleId,
  Revision,
  SourceId,
  TrimmedNonEmptyString,
} from "@exodus/contracts/protocol/identity";
import { SourcePageCursor } from "@exodus/contracts/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { readAutomationEventScopeInTx } from "../../access/disclosure/automationEventScope.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { openObservationSourceReader } from "../truth/observationSourceReader.ts";

const term = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const cursor = Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(4096)));
export const EventSearchInput = Schema.Struct({
  query: Schema.optionalKey(term),
  sourceKind: Schema.optionalKey(ObservationSourceKind),
  subscriptionId: Schema.optionalKey(term),
  eventType: Schema.optionalKey(term),
  from: Schema.optionalKey(ObservationInstant),
  through: Schema.optionalKey(ObservationInstant),
  cursor,
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 }))),
});
export const EventReadInput = Schema.Struct({
  eventId: term,
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
  cursor,
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65536 }))),
});
const status = Schema.Literals(["ok", "unavailable"]);
const hit = Schema.Struct({
  eventId: Schema.String,
  subscriptionId: Schema.String,
  sourceKind: Schema.String,
  eventType: Schema.NullOr(Schema.String),
  summaryTitle: Schema.String,
  occurredAt: Schema.String,
  revision: Schema.Int,
  sourceRef: Schema.Struct({ sourceId: Schema.String, revision: Schema.Int }),
});
export const EventSearchResult = Schema.Struct({
  status,
  items: Schema.Array(hit),
  nextCursor: Schema.NullOr(Schema.String),
});
export const EventReadResult = Schema.Struct({
  status,
  text: Schema.NullOr(Schema.String),
  nextCursor: Schema.NullOr(Schema.String),
});
const missing = { status: "unavailable", text: null, nextCursor: null } as const;
const unavailable = { status: "unavailable", items: [], nextCursor: null } as const;
type Scope = { readonly deliveryId: string; readonly attemptId: string; readonly ruleId: string };
type Candidate = Omit<typeof hit.Type, "sourceRef"> & {
  readonly sourceId: string;
  readonly position: number;
  readonly mode: string | null;
};

const candidates = Effect.fn("EventLookup.candidates")(function* (
  caller: ExecutionCallerContext,
  scope: Scope | undefined,
  filters: typeof EventSearchInput.Type,
  after: number | null,
  eventId?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const position = scope ? sql`m.key` : sql`-c.sequence`;
  const kind = sql`coalesce(json_extract(e.payload_json,'$.change'),json_extract(e.payload_json,'$.eventType'),
     json_extract(e.payload_json,'$.type'),json_extract(e.payload_json,'$.kind'))`;
  return yield* sql<Candidate>`
    SELECT e.event_id AS eventId,e.subscription_id AS subscriptionId,s.source_kind AS sourceKind,
      CASE WHEN typeof(${kind})='text' THEN ${kind} END AS eventType,
      e.summary_title AS summaryTitle,e.occurred_at AS occurredAt,e.source_id AS sourceId,
      e.source_revision AS revision,${position} AS position,
      ${scope ? sql`json_extract(d.sealed_action_json,'$.action.eventHandling')` : sql`NULL`} AS mode
    FROM exodus_observation_changes c
    JOIN exodus_observation_events e ON e.event_id=c.event_id AND e.subscription_id=c.subscription_id
    JOIN exodus_observation_subscriptions s ON s.subscription_id=e.subscription_id AND s.collection_generation=e.collection_generation
    JOIN exodus_source_refs r ON r.source_id=e.source_id AND r.revision=e.source_revision
    ${
      scope
        ? sql`JOIN exodus_observation_deliveries d ON d.delivery_id=${scope.deliveryId} AND d.subscription_id=e.subscription_id
      JOIN json_each(d.sealed_action_json,'$.members') m ON json_extract(m.value,'$.eventId')=e.event_id
        AND json_extract(m.value,'$.sourceRef.sourceId')=e.source_id
        AND json_extract(m.value,'$.sourceRef.revision')=e.source_revision
        AND coalesce(json_extract(m.value,'$.expiresAt')>${now},1)`
        : sql``
    }
    WHERE s.status IN ('active','paused') AND e.is_baseline=0
      AND (s.exclusive_bot_id IS NULL OR s.exclusive_bot_id=${caller.botId})
      AND r.deleted_at IS NULL AND r.publication_status='committed'
      AND r.native_kind='environment_event' AND r.native_scope_id=e.subscription_id AND r.native_id=e.event_id
      AND r.owner_kind=s.owner_kind AND r.owner_id=s.owner_id
      ${caller.kind === "room_member" ? sql`AND s.owner_kind='room'` : sql``}
      ${caller.kind === "bot_fork" ? sql`AND (s.owner_kind<>'project' OR s.owner_id=${caller.projectId})` : sql``}
      ${eventId === undefined ? sql`` : sql`AND e.event_id=${eventId}`}
      ${after === null ? sql`` : scope ? sql`AND m.key>${after}` : sql`AND c.sequence<${-after}`}
      ${filters.query ? sql`AND instr(lower(e.summary_title),lower(${filters.query}))>0` : sql``}
      ${filters.sourceKind ? sql`AND s.source_kind=${filters.sourceKind}` : sql``}
      ${filters.subscriptionId ? sql`AND e.subscription_id=${filters.subscriptionId}` : sql``}
      ${filters.eventType ? sql`AND ${kind}=${filters.eventType}` : sql``}
      ${filters.from ? sql`AND e.occurred_at>=${filters.from}` : sql``}
      ${filters.through ? sql`AND e.occurred_at<=${filters.through}` : sql``}
    ORDER BY ${scope ? sql`m.key` : sql`c.sequence DESC`} LIMIT 64
  `;
});

// Cursors carry an already visible anchor, never the global sequence or a count of hidden rows.
function pageKey(caller: ExecutionCallerContext, scope: Scope | undefined, filters: unknown) {
  return (
    canonicalJsonDigest([caller.bindingId, caller.generation, scope?.attemptId ?? null, filters]) +
    "."
  );
}
export const searchEvents = Effect.fn("EventLookup.search")(function* (
  caller: ExecutionCallerContext,
  input: typeof EventSearchInput.Type,
) {
  const scope =
    caller.kind === "ephemeral_worker" ? yield* readAutomationEventScopeInTx(caller) : undefined;
  if (caller.kind === "ephemeral_worker" && !scope) return unavailable;
  const { cursor, limit = 20, ...filters } = input;
  if (filters.from && filters.through && filters.from > filters.through) return unavailable;
  const key = pageKey(caller, scope, filters);
  const authorization = yield* SourceAuthorization;
  const readable = Effect.fn("EventLookup.readable")(function* (row:Candidate) {
    const source = yield* lookupFormalSource(SourceId.make(row.sourceId)).pipe(
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    );
    if (!source || source.revision !== row.revision) return false;
    const access = yield* authorization.authorizeSourceRead(
      caller,source,scope ? { ruleId: ObservationRuleId.make(scope.ruleId) } : undefined,
    );
    return access.decision==="allow";
  });
  let after: number | null = null;
  if (cursor !== undefined) {
    if (!cursor.startsWith(key)) return unavailable;
    const [anchor] = yield* candidates(caller, scope, filters, null, cursor.slice(key.length));
    if (!anchor || !(yield* readable(anchor))) return unavailable;
    after = anchor.position;
  }
  const items: Array<typeof hit.Type> = [];
  for (;;) {
    const rows: ReadonlyArray<Candidate> = yield* candidates(caller, scope, filters, after);
    for (const row of rows) {
      after = row.position;
      if (!(yield* readable(row))) continue;
      if (items.length === limit)
        return { status: "ok", items, nextCursor: key + items.at(-1)?.eventId } as const;
      const {
        eventId,
        subscriptionId,
        sourceKind,
        eventType,
        summaryTitle,
        occurredAt,
        revision,
        sourceId,
      } = row;
      items.push({
        eventId,
        subscriptionId,
        sourceKind,
        eventType,
        summaryTitle,
        occurredAt,
        revision,
        sourceRef: { sourceId, revision },
      });
    }
    if (rows.length < 64) return { status: "ok", items, nextCursor: null } as const;
  }
});

export const readEvent = Effect.fn("EventLookup.read")(function* (
  caller: ExecutionCallerContext,
  input: typeof EventReadInput.Type,
) {
  const scope =
    caller.kind === "ephemeral_worker" ? yield* readAutomationEventScopeInTx(caller) : undefined;
  if (caller.kind === "ephemeral_worker" && !scope) return missing;
  const { eventId, revision, cursor, limit = 8192 } = input;
  const [event] = yield* candidates(caller, scope, {}, null, eventId);
  if (!event || event.revision !== revision) return missing;
  const key = pageKey(caller, scope, [eventId, revision]);
  if (cursor !== undefined && (!cursor.startsWith(key) || cursor.length === key.length))
    return missing;
  const reader = yield* openObservationSourceReader(
    caller,
    scope ? ObservationRuleId.make(scope.ruleId) : undefined,
  );
  const page = yield* reader.read({
    sourceRef: SourceId.make(event.sourceId),
    revision: Revision.make(revision),
    cursor: cursor === undefined ? null : SourcePageCursor.make(cursor.slice(key.length)),
    limit,
  });
  if (page.kind !== "page") return missing;
  const nextCursor = page.nextCursor === null ? null : key + page.nextCursor;
  if (scope && event.mode !== null) {
    const sql = yield* SqlClient.SqlClient;
    // Only a contiguous traversal counts. Replaying a page never rolls back an attempt's progress.
    if (cursor === undefined) {
      yield* sql`INSERT INTO exodus_observation_event_reads (attempt_id,event_id,revision,next_cursor)
        VALUES (${scope.attemptId},${eventId},${revision},${nextCursor}) ON CONFLICT DO NOTHING`;
    } else {
      yield* sql`UPDATE exodus_observation_event_reads SET next_cursor=${nextCursor}
        WHERE attempt_id=${scope.attemptId} AND event_id=${eventId} AND revision=${revision} AND next_cursor=${cursor}`;
    }
  }
  return { status: "ok", text: page.text, nextCursor } as const;
});
