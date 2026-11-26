import { EventId, NonNegativeInt } from "@exodus/contracts";
import {
  type InternalFault,
  ObservationInstant,
  ObservationProjectionChange,
  type ObservationProjectionStreamItem,
  type ObservationProjectionUpdate,
  type ObservationSnapshotRequest,
  type ObservationSubscribeRequest,
  ObservationSubscription,
  ProjectionCursor,
  RequestId,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import * as Stream from "effect/Stream";
import type { OrchestrationEventStoreError } from "../../persistence/Errors.ts";
import { OrchestrationEventStore } from "../../persistence/OrchestrationEventStore.ts";
import { readSubscriptionsInTx, readSnapshotInTx } from "./observationProjectionRows.ts";
import {
  ScopedStreamTracker,
  isEntityInSubscriberScope,
  isTerminalRemovalInCatchUpScope,
  keyForEntity,
  versionForEntity,
} from "./observationSubscriberScope.ts";

const OBSERVATION_PROJECTION_AGGREGATE_KIND = "exodus_observation" as const;
export const OBSERVATION_PROJECTION_STREAM_ID = "exodus_observation" as const;
const OBSERVATION_PROJECTION_EVENT_TYPE = "exodus.observation.changed" as const;

const OBSERVATION_REPLAY_PAGE_SIZE = 128;

export interface ObservationProjectionStoredEvent {
  readonly eventId: EventId;
  readonly requestId: RequestId | null;
  readonly occurredAt: ObservationInstant;
  readonly change: ObservationProjectionChange;
}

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

export const appendObservationEventsInTx = Effect.fn("ObservationQuery.appendEvents")(function* (
  sql: SqlClient.SqlClient,
  events: ReadonlyArray<ObservationProjectionStoredEvent>,
) {
  if (events.length === 0) return;
  const [current] = yield* sql<{ readonly maxVersion: number | null }>`
    SELECT MAX(stream_version) AS maxVersion
    FROM orchestration_events
    WHERE aggregate_kind = ${OBSERVATION_PROJECTION_AGGREGATE_KIND}
      AND stream_id = ${OBSERVATION_PROJECTION_STREAM_ID}
  `;
  let nextVersion = (current?.maxVersion ?? -1) + 1;
  for (const event of events) {
    const payload = yield* encodeStoredChange(event.change);
    const streamVersion = nextVersion++;
    yield* sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
        command_id, actor_kind, payload_json, metadata_json, application_event_version
      )
      VALUES (
        ${event.eventId}, ${OBSERVATION_PROJECTION_AGGREGATE_KIND}, ${OBSERVATION_PROJECTION_STREAM_ID},
        ${streamVersion},
        ${OBSERVATION_PROJECTION_EVENT_TYPE}, ${event.occurredAt}, ${event.requestId},
        'server', ${payload}, '{}', 2
      )
    `;
  }
});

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

const makeCursor = (sequence: number) =>
  ProjectionCursor.make({
    streamId: OBSERVATION_PROJECTION_STREAM_ID,
    sequence,
  });

export const makeProjectionStream = Effect.gen(function* () {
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
  const projectReplayedRow = Effect.fn("ObservationQuery.projectReplayRow")(function* (
    row: {
      readonly sequence: number;
      readonly eventId: EventId;
      readonly requestId: RequestId | null;
      readonly occurredAt: ObservationInstant;
      readonly change: ObservationProjectionChange;
    },
    request: ObservationSubscribeRequest,
    tracker: ScopedStreamTracker,
    visibleSubIdsForBot: ReadonlySet<string>,
    nowIso: ObservationInstant,
    isCatchUpReplay: boolean,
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
      const removed = tracker.removeKey(row.change.key, row.change.version);
      const removals =
        removed.length > 0
          ? removed
          : (request.subscriptionId === undefined && request.botId === undefined) ||
              (isCatchUpReplay &&
                (request.subscriptionId === undefined ||
                  ("subscriptionId" in row.change.key &&
                    row.change.key.subscriptionId === request.subscriptionId)))
            ? [{ key: row.change.key, version: row.change.version }]
            : [];
      return removals.map(({ key, version }) => toDelta({ kind: "remove", key, version }));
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
    if (applied.action === "skip") {
      if (isCatchUpReplay && isTerminalRemovalInCatchUpScope(entity, request, nowIso)) {
        return [
          toDelta({
            kind: "remove",
            key: keyForEntity(entity),
            version: versionForEntity(entity),
          }),
        ];
      }
      return [] as ReadonlyArray<ObservationProjectionStreamItem>;
    }
    if (applied.action === "emit_upsert") {
      return [toDelta({ kind: "upsert", entity: applied.entity })];
    }
    return applied.removals.map(({ key, version }) => toDelta({ kind: "remove", key, version }));
  });

  const makeReplayTail = (
    request: ObservationSubscribeRequest,
    filterRequest: ObservationSnapshotRequest,
    tracker: ScopedStreamTracker,
    commits: PubSub.Subscription<void>,
  ) => {
    return (initial: ReplayPageState) =>
      Stream.paginate<
        ReplayPageState,
        ObservationProjectionStreamItem,
        SqlError | Schema.SchemaError | OrchestrationEventStoreError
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
                  const projected = yield* projectReplayedRow(
                    row,
                    request,
                    tracker,
                    visibleSubIds,
                    nowIso,
                    replayHead !== null,
                  );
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
  };

  const subscribeStream = (request: ObservationSubscribeRequest = {}) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading SQLite bounds so no commit notification is missed across snapshot boundary.
        const { commits } = yield* eventStore.subscribeExodusCommits;
        const tracker = new ScopedStreamTracker();
        const filterRequest: ObservationSnapshotRequest = {
          ...(request.subscriptionId === undefined
            ? {}
            : { subscriptionId: request.subscriptionId }),
          ...(request.botId === undefined ? {} : { botId: request.botId }),
        };

        const tail = makeReplayTail(request, filterRequest, tracker, commits);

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
                      return yield* readSnapshotInTx(sql, filterRequest, cursor);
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
              const snap = yield* readSnapshotInTx(sql, filterRequest, makeCursor(bounds.head));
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
  return { subscribeStream, readObservationBoundsInTx };
});
