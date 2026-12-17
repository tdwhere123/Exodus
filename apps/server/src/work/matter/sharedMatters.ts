import { EventId, type BotId } from "@exodus/contracts/protocol/identity";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Option from "effect/Option";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { MatterSuggestion, MatterText } from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const decodeText = Schema.decodeUnknownEffect(Schema.fromJsonString(MatterText));
const encodeSuggestion = Schema.encodeEffect(Schema.fromJsonString(MatterSuggestion));

// Called in the same transaction as the live Main binding check. Never query the private draft.
export const sharedMatters = Effect.fn("Matters.shared")(function* (
  botId: BotId,
  input: typeof MatterSuggestion.Type & { readonly snapshotId: string | null },
) {
  const sql = yield* SqlClient.SqlClient;
  const { snapshotId, progress, next } = input;
  const suggest = progress !== null || next !== null;
  if (suggest && !snapshotId) return null;
  const rows = yield* sql<{ key: string; text: string; pending: string | null }>`
    SELECT s.snapshot_id AS key,s.text_json AS text,s.suggestion_json AS pending
    FROM exodus_matter_shares s JOIN exodus_bots b ON s.bot_id=b.bot_id
    WHERE s.bot_id=${botId} AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL
      ${snapshotId === null ? sql`` : sql`AND s.snapshot_id=${snapshotId}`}
    ORDER BY s.snapshot_id`;
  if (snapshotId !== null && !rows.length) return null;
  const items = [];
  for (const row of rows) {
    const text = yield* decodeText(row.text);
    if (suggest) {
      const json = yield* encodeSuggestion({ progress, next });
      if (row.pending !== null && row.pending !== json) return null;
      if (row.pending === null) {
        yield* sql`UPDATE exodus_matter_shares SET suggestion_json=${json} WHERE snapshot_id=${snapshotId}`;
        const occurredAt = DateTime.formatIso(yield* DateTime.now);
        yield* sql`UPDATE exodus_matters SET version=version+1,updated_at=${occurredAt}
          WHERE matter_id=(SELECT matter_id FROM exodus_matter_shares WHERE snapshot_id=${snapshotId})`;
        const events = yield* Effect.serviceOption(OrchestrationEventStore);
        if (Option.isSome(events)) {
          yield* events.value.appendExodusEvents([
            {
              eventId: EventId.make(uuidV4Unsafe()),
              requestId: null,
              occurredAt,
              change: { kind: "invalidate", scope: "matters" },
            },
          ]);
        }
      }
    }
    items.push({
      snapshotId: row.key,
      title: text.title,
      text: snapshotId && !suggest ? text : null,
      pending: suggest || row.pending !== null,
    });
  }
  return items;
});
