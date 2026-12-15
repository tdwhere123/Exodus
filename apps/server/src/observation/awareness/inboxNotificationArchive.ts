import {
  InboxNotificationArchiveEntry,
  type InboxNotificationArchiveListRequest,
  type InboxNotificationArchiveListResponse,
  InboxNotificationReference,
  type InboxNotificationSetArchivedRequest,
  type InboxNotificationSetArchivedResponse,
  ObservationInstant,
} from "@exodus/contracts/observation";
import { EntityVersion, ObservationDeliveryId } from "@exodus/contracts/protocol/identity";
import { BUILTIN_OBSERVATION_SOURCE_KINDS as builtins } from "@exodus/observation-core/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import {
  isLiveLocalDesktopOwnerSession,
  type LocalDesktopOwnerEnvironment,
} from "../../access/session/localDesktopOwner.ts";
import type { AuthenticatedSession } from "../../protocol/auth/EnvironmentAuthTag.ts";
import { PRIVATE_SUMMARY_TITLE } from "./observationProjectionRows.ts";
import { sourceKindAliases } from "../subscription/sourceKindSupport.ts";

const hostOwnerScope = "local-desktop-owner";
const redactablePrivateKinds = [builtins.schedule, builtins.webhook, builtins.workflow].flatMap(
  sourceKindAliases,
);
const forgeKinds = [builtins.issue, builtins.pullRequest].flatMap(sourceKindAliases);
const unavailable = { kind: "unavailable" } as const;

const EntryColumns = Schema.Struct({
  deliveryId: InboxNotificationArchiveEntry.fields.target.fields.deliveryId,
  eventId: InboxNotificationArchiveEntry.fields.target.fields.eventId,
  sourceId: InboxNotificationArchiveEntry.fields.target.fields.sourceRef.fields.sourceId,
  sourceRevision: InboxNotificationArchiveEntry.fields.target.fields.sourceRef.fields.revision,
  collectionGeneration: InboxNotificationArchiveEntry.fields.target.fields.collectionGeneration,
  version: InboxNotificationArchiveEntry.fields.version,
  archivedAt: InboxNotificationArchiveEntry.fields.archivedAt,
  summaryTitle: InboxNotificationArchiveEntry.fields.summaryTitle,
  occurredAt: InboxNotificationArchiveEntry.fields.occurredAt,
  subscriptionId: InboxNotificationArchiveEntry.fields.subscriptionId,
});
const decodeEntryColumns = Schema.decodeUnknownEffect(EntryColumns);

const decodeEntry = Effect.fn("InboxArchive.decodeEntry")(function* (input: unknown) {
  const { deliveryId, eventId, sourceId, sourceRevision, collectionGeneration, ...entry } =
    yield* decodeEntryColumns(input);
  return {
    ...entry,
    target: {
      deliveryId,
      eventId,
      sourceRef: { sourceId, revision: sourceRevision },
      collectionGeneration,
    },
  } satisfies InboxNotificationArchiveEntry;
});

/** The same canonical eligibility check is used for visible, archived, and mutations. */
const readEntries = (
  sql: SqlClient.SqlClient,
  filter: Statement.Fragment,
  tail: Statement.Fragment = sql``,
) =>
  sql`
    SELECT d.delivery_id AS deliveryId, e.event_id AS eventId,
      e.source_id AS sourceId, e.source_revision AS sourceRevision,
      e.collection_generation AS collectionGeneration,
      a.revision AS version, a.archived_at AS archivedAt,
      CASE WHEN s.owner_kind = 'user_private' THEN ${PRIVATE_SUMMARY_TITLE}
        WHEN s.source_kind LIKE 'external.%' OR s.source_kind IN ${sql.in(forgeKinds)}
          THEN 'Observation update'
        ELSE e.summary_title END AS summaryTitle,
      e.occurred_at AS occurredAt, s.subscription_id AS subscriptionId
    FROM exodus_observation_deliveries d
    JOIN exodus_observation_events e
      ON e.event_id = d.coalesce_key AND e.subscription_id = d.subscription_id
    JOIN exodus_observation_subscriptions s
      ON s.subscription_id = e.subscription_id AND s.collection_generation = e.collection_generation
    JOIN exodus_source_refs r ON r.source_id = e.source_id AND r.revision = e.source_revision
      AND r.native_kind = 'environment_event'
      AND r.native_scope_id = e.subscription_id AND r.native_id = e.event_id
      AND r.owner_kind = s.owner_kind AND r.owner_id = s.owner_id
      AND r.deleted_at IS NULL AND r.publication_status = 'committed'
    LEFT JOIN exodus_inbox_notification_archive a
      ON a.owner_scope = ${hostOwnerScope} AND a.delivery_id = d.delivery_id
      AND a.event_id = e.event_id AND a.source_id = e.source_id
      AND a.source_revision = e.source_revision AND a.collection_generation = e.collection_generation
    WHERE d.channel = 'notification_view' AND d.status = 'delivered' AND d.rule_id IS NULL
      AND json_array_length(d.event_ids_json) = 1
      AND d.event_ids_json ->> '$[0]' = e.event_id
      AND json_array_length(d.source_refs_json) = 1
      AND d.source_refs_json ->> '$[0].sourceId' = e.source_id
      AND d.source_refs_json ->> '$[0].revision' = e.source_revision
      AND e.is_baseline = 0 AND s.exclusive_bot_id IS NULL
      AND s.status IN ('active', 'paused')
      AND (
        (s.owner_kind = 'project' AND EXISTS (
          SELECT 1 FROM projection_projects p WHERE p.project_id = s.owner_id AND p.deleted_at IS NULL
        ))
        OR (s.owner_kind = 'room' AND EXISTS (
          SELECT 1 FROM exodus_rooms room WHERE room.room_id = s.owner_id
        ))
        -- Private external accounts have a separate, live connector authority.
        -- Allow only the ordinary private scheduler / webhook / workflow notices here, redacted.
        OR (s.owner_kind = 'user_private' AND s.owner_id = 'user'
          AND s.source_kind IN ${sql.in(redactablePrivateKinds)})
      )
      AND ${filter}
    ${tail}
  `.pipe(Effect.flatMap((entries) => Effect.forEach(entries, decodeEntry)));

const Cursor = Schema.fromJsonString(
  Schema.Struct({
    archivedAt: ObservationInstant,
    deliveryId: ObservationDeliveryId,
  }).annotate({ parseOptions: { onExcessProperty: "error" } }),
);
const decodeCursor = Schema.decodeUnknownOption(Cursor);
const encodeCursor = Schema.encodeEffect(Cursor);
const encodeReferences = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(InboxNotificationReference)),
);

const observationNow = Effect.map(DateTime.now, (now) =>
  ObservationInstant.make(DateTime.formatIso(now)),
);

export const listInboxNotificationArchive = Effect.fn("InboxArchive.list")(function* (
  config: LocalDesktopOwnerEnvironment,
  session: AuthenticatedSession | undefined,
  input: InboxNotificationArchiveListRequest,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        if (!(yield* isLiveLocalDesktopOwnerSession(config, session, yield* observationNow)))
          return unavailable;
        if (input.kind === "visible") {
          if (input.targets.length === 0)
            return { kind: "visible", entries: [], nextCursor: null } as const;
          const targetsJson = yield* encodeReferences(input.targets);
          const entries = yield* readEntries(
            sql,
            sql`d.delivery_id IN ${sql.in([...new Set(input.targets.map(({ deliveryId }) => deliveryId))])}
            AND EXISTS (
              SELECT 1 FROM json_each(${targetsJson}) requested
              WHERE requested.value ->> '$.deliveryId' = d.delivery_id
                AND requested.value ->> '$.eventId' = e.event_id
                AND requested.value ->> '$.sourceRef.sourceId' = e.source_id
                AND requested.value ->> '$.sourceRef.revision' = e.source_revision
            )`,
          );
          return { kind: "visible", entries, nextCursor: null } as const;
        }

        const cursor = input.after === undefined ? null : decodeCursor(input.after);
        if (cursor?._tag === "None") return { kind: "invalid_cursor" } as const;
        const after = cursor?._tag === "Some" ? cursor.value : null;
        const limit = input.limit ?? 30;
        const rows = yield* readEntries(
          sql,
          sql`a.archived_at IS NOT NULL
          ${
            after === null
              ? sql``
              : sql`AND (
            a.archived_at < ${after.archivedAt}
            OR (a.archived_at = ${after.archivedAt} AND a.delivery_id < ${after.deliveryId})
          )`
          }`,
          sql`ORDER BY a.archived_at DESC, a.delivery_id DESC LIMIT ${limit + 1}`,
        );
        const entries = rows.slice(0, limit);
        const last = entries.at(-1);
        const nextCursor =
          rows.length > limit && last?.archivedAt != null
            ? yield* encodeCursor({
                archivedAt: last.archivedAt,
                deliveryId: last.target.deliveryId,
              })
            : null;
        return {
          kind: "archived",
          entries,
          nextCursor,
        } satisfies InboxNotificationArchiveListResponse;
      }),
    )
    .pipe(NodeSqliteClient.readOnly);
});

export const setInboxNotificationArchived = Effect.fn("InboxArchive.setArchived")(function* (
  config: LocalDesktopOwnerEnvironment,
  session: AuthenticatedSession | undefined,
  input: InboxNotificationSetArchivedRequest,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const now = yield* observationNow;
      if (!(yield* isLiveLocalDesktopOwnerSession(config, session, now))) return unavailable;
      const { target, archived, expectedVersion } = input;
      const [entry] = yield* readEntries(
        sql,
        sql`d.delivery_id = ${target.deliveryId} AND e.event_id = ${target.eventId}
          AND e.source_id = ${target.sourceRef.sourceId} AND e.source_revision = ${target.sourceRef.revision}
          AND e.collection_generation = ${target.collectionGeneration}`,
        sql`LIMIT 1`,
      );
      if (!entry) return { kind: "not_found" } as const;

      const sameState = (entry.archivedAt !== null) === archived;
      if (entry.version !== expectedVersion) {
        // Retrying the immediately preceding state transition never writes or moves its time.
        if (entry.version === (expectedVersion ?? 0) + 1 && sameState)
          return { kind: "ok", entry } as const;
        return { kind: "version_conflict", entry } as const;
      }
      if (sameState) return { kind: "ok", entry } as const;

      const version = EntityVersion.make((entry.version ?? 0) + 1);
      const archivedAt = archived ? now : null;
      yield* sql`
        INSERT INTO exodus_inbox_notification_archive (
          owner_scope, delivery_id, event_id, source_id, source_revision, collection_generation, revision, archived_at
        ) VALUES (
          ${hostOwnerScope}, ${target.deliveryId}, ${target.eventId}, ${target.sourceRef.sourceId},
          ${target.sourceRef.revision}, ${target.collectionGeneration}, ${version}, ${archivedAt}
        ) ON CONFLICT (owner_scope, delivery_id) DO UPDATE SET
          event_id = excluded.event_id,
          source_id = excluded.source_id,
          source_revision = excluded.source_revision,
          collection_generation = excluded.collection_generation,
          revision = excluded.revision,
          archived_at = excluded.archived_at
      `;
      return {
        kind: "ok",
        entry: { ...entry, version, archivedAt },
      } satisfies InboxNotificationSetArchivedResponse;
    }),
  );
});
