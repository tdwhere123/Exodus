import type { ThreadId, WorkAttemptId } from "@exodus/contracts/protocol/identity";
import { readLiveCallerByThreadInTx } from "../../access/disclosure/SourceAuthorization.ts";
import { readAutomationEventScopeInTx } from "../../access/disclosure/automationEventScope.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";

const state = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

// A replacement baseline writes its own source even when the entity did not change.
// Check fact order for this target separately from the current materialized state.
export const isCurrentEventTargetInTx = Effect.fn("WorkCompletion.isCurrentEventTarget")(function* (
  eventId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [target] = yield* sql<{ snapshot: string | null; current: string | null }>`
    SELECT e.fact_details_json -> '$.stateSnapshot' AS snapshot, live.state_json AS current
    FROM exodus_observation_events e
    JOIN exodus_observation_changes c ON c.event_id=e.event_id
    LEFT JOIN exodus_observation_entities live ON live.subscription_id=e.subscription_id
      AND live.entity_key=json_extract(e.fact_details_json,'$.entityKey')
    WHERE e.event_id=${eventId} AND NOT EXISTS (
      SELECT 1 FROM exodus_observation_changes next
      JOIN exodus_observation_events newer ON newer.event_id=next.event_id
      WHERE next.sequence>c.sequence AND next.subscription_id=e.subscription_id
        AND newer.collection_generation=e.collection_generation AND newer.is_baseline=0
        AND (json_extract(e.fact_details_json,'$.entityKey') IS NULL
          OR json_extract(newer.fact_details_json,'$.entityKey')=json_extract(e.fact_details_json,'$.entityKey'))
    )
  `;
  if (!target) return false;
  if (target.snapshot === null) return true;
  const frozen = state(target.snapshot);
  const current = state(target.current);
  return (
    Option.isSome(frozen) &&
    Option.isSome(current) &&
    canonicalJsonDigest(frozen.value) === canonicalJsonDigest(current.value)
  );
});

// A completed report describes the work. The host can independently prove only which
// frozen revisions were read, and whether a state target is still current in the ledger.
export const workerEventEvidenceInTx = Effect.fn("WorkCompletion.eventEvidence")(function* (
  deliveryId: string,
  attemptId: WorkAttemptId,
  threadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [claim] = yield* sql<{ mode: string | null; count: number }>`
    SELECT json_extract(sealed_action_json,'$.action.eventHandling') AS mode,
      json_array_length(sealed_action_json,'$.members') AS count
    FROM exodus_observation_deliveries WHERE delivery_id=${deliveryId}
  `;
  if (claim?.mode == null) return undefined;
  const caller = yield* readLiveCallerByThreadInTx(threadId);
  const scope = caller && (yield* readAutomationEventScopeInTx(caller));
  if (scope?.deliveryId !== deliveryId || scope.attemptId !== attemptId)
    return { complete: false, reason: "The event claim is no longer authorized." } as const;
  const latest = claim.mode === "latest";
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const [reads] = yield* sql<{ count: number; target: string | null }>`
    SELECT count(*) AS count, max(e.event_id) AS target
    FROM exodus_observation_deliveries d
    JOIN json_each(d.sealed_action_json,'$.members') m
    JOIN exodus_observation_event_reads p ON p.attempt_id=${attemptId}
      AND p.event_id=json_extract(m.value,'$.eventId') AND p.next_cursor IS NULL
      AND p.revision=json_extract(m.value,'$.sourceRef.revision')
    JOIN exodus_observation_events e ON e.event_id=p.event_id AND e.subscription_id=d.subscription_id
      AND e.source_id=json_extract(m.value,'$.sourceRef.sourceId') AND e.source_revision=p.revision
    JOIN exodus_observation_subscriptions s ON s.subscription_id=e.subscription_id
      AND s.collection_generation=e.collection_generation AND s.status IN ('active','paused')
    JOIN exodus_source_refs r ON r.source_id=e.source_id AND r.revision=p.revision
      AND r.deleted_at IS NULL AND r.publication_status='committed'
      AND r.owner_kind=s.owner_kind AND r.owner_id=s.owner_id
      AND r.native_kind='environment_event' AND r.native_scope_id=s.subscription_id AND r.native_id=e.event_id
    WHERE d.delivery_id=${deliveryId} AND coalesce(json_extract(m.value,'$.expiresAt')>${now},1)
    ${latest ? sql`AND m.key=${claim.count - 1}` : sql``}
  `;
  if (
    claim.count > 0 &&
    reads?.count === (latest ? 1 : claim.count) &&
    (!latest || (reads.target !== null && (yield* isCurrentEventTargetInTx(reads.target))))
  )
    return { complete: true } as const;
  return {
    complete: false,
    reason: latest
      ? "The target event was not fully read or is no longer current."
      : "Some claimed events are unavailable or have not been fully read.",
  } as const;
});
