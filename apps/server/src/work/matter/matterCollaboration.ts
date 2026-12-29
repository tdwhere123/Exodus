import type { BotId } from "@exodus/contracts/protocol/identity";
import {
  MatterDraft,
  MatterReadFields,
  MatterText,
  type MatterChange,
  type MatterQueryResult,
} from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

const invalid = { _tag: "target_invalidated" } as const;
const decodeDraft = Schema.decodeUnknownEffect(Schema.fromJsonString(MatterDraft));
const encodeDraft = Schema.encodeEffect(Schema.fromJsonString(MatterDraft));
const validText = Schema.is(MatterText);
const readFieldsJson = Schema.fromJsonString(MatterReadFields);
const encodeFields = Schema.encodeEffect(readFieldsJson);
const decodeFields = Schema.decodeEffect(readFieldsJson);
type GrantInput = Extract<MatterChange, { action: "collaborate" | "revokeCollaboration" }>;
type Open = Extract<MatterQueryResult, { kind: "open" }>;
type Grant = NonNullable<Open["collaborations"]>[number];
type Change = NonNullable<Open["collaborationChanges"]>[number];
type Row = {
  collaborationId: string;
  matterId: string;
  botId: BotId;
  readFields: string;
  appendProgress: number;
  replaceNext: number;
};

export const changeCollaborationInTx = Effect.fn("MatterCollaboration.change")(function* (
  input: GrantInput,
) {
  const sql = yield* SqlClient.SqlClient;
  if (input.action === "revokeCollaboration") {
    yield* sql`DELETE FROM exodus_matter_collaborations WHERE matter_id=${input.matterId} AND bot_id=${input.botId}`;
    return;
  }
  const fields = [...new Set(input.readFields)];
  if (
    !fields.length ||
    (input.appendProgress && !fields.includes("progress")) ||
    (input.replaceNext && !fields.includes("next"))
  )
    return yield* Effect.fail(invalid);
  const [available] = yield* sql`SELECT 1 FROM exodus_matters m, exodus_bots b
    WHERE m.matter_id=${input.matterId} AND m.status IN ('active','ongoing')
      AND b.bot_id=${input.botId} AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL`;
  if (!available) return yield* Effect.fail(invalid);
  yield* sql`INSERT INTO exodus_matter_collaborations
    (collaboration_id,matter_id,bot_id,read_fields_json,append_progress,replace_next)
    VALUES (${uuidV4Unsafe()},${input.matterId},${input.botId},${yield* encodeFields(fields)},${input.appendProgress ? 1 : 0},${input.replaceNext ? 1 : 0})
    ON CONFLICT(matter_id,bot_id) DO UPDATE SET collaboration_id=excluded.collaboration_id,
      read_fields_json=excluded.read_fields_json,append_progress=excluded.append_progress,replace_next=excluded.replace_next`;
});

export const readMatterCollaborations = Effect.fn("MatterCollaboration.readOwner")(function* (
  matterId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<Row>`SELECT collaboration_id AS collaborationId,matter_id AS matterId,
    bot_id AS botId,read_fields_json AS readFields,append_progress AS appendProgress,replace_next AS replaceNext
    FROM exodus_matter_collaborations WHERE matter_id=${matterId} ORDER BY bot_id`;
  const collaborations: Grant[] = [];
  for (const row of rows)
    collaborations.push({
      botId: row.botId,
      collaborationId: row.collaborationId,
      readFields: yield* decodeFields(row.readFields),
      appendProgress: !!row.appendProgress,
      replaceNext: !!row.replaceNext,
    });
  const collaborationChanges = yield* sql<Change>`SELECT change_id AS changeId,bot_id AS botId,
    collaboration_id AS collaborationId,based_on_version AS basedOnVersion,version,progress,next,
    before_progress AS beforeProgress,before_next AS beforeNext,occurred_at AS occurredAt
    FROM exodus_matter_collaboration_changes WHERE matter_id=${matterId} ORDER BY version DESC`;
  return {
    ...(collaborations.length ? { collaborations } : {}),
    ...(collaborationChanges.length ? { collaborationChanges: [...collaborationChanges] } : {}),
  };
});

// This input is internal. The MCP boundary owns live bot_main authentication and
// wraps this operation with binding validation in the same transaction.
export type CollaborationInput = {
  readonly collaborationId?: string;
  readonly expectedVersion?: number;
  readonly progress: string | null;
  readonly next: string | null;
};

export const collaborateInTx = Effect.fn("MatterCollaboration.bot")(function* (
  botId: BotId,
  input: CollaborationInput,
) {
  const sql = yield* SqlClient.SqlClient;
  const writing = input.progress !== null || input.next !== null;
  if (writing && (!input.collaborationId || input.expectedVersion === undefined)) return null;
  const rows = yield* sql<Row & { version: number; draft: string }>`
    SELECT c.collaboration_id AS collaborationId,c.matter_id AS matterId,c.bot_id AS botId,
      c.read_fields_json AS readFields,c.append_progress AS appendProgress,c.replace_next AS replaceNext,
      m.version,m.draft_json AS draft
    FROM exodus_matter_collaborations c JOIN exodus_matters m ON m.matter_id=c.matter_id
      JOIN exodus_bots b ON b.bot_id=c.bot_id
    WHERE c.bot_id=${botId} AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL
      AND m.status IN ('active','ongoing')
      ${input.collaborationId === undefined ? sql`` : sql`AND c.collaboration_id=${input.collaborationId}`}
    ORDER BY c.collaboration_id`;
  if (input.collaborationId !== undefined && !rows.length) return null;
  const items = [];
  let changed = false;
  for (const row of rows) {
    const fields = yield* decodeFields(row.readFields);
    let draft = yield* decodeDraft(row.draft);
    let version = row.version;
    if (writing) {
      if (
        (input.progress !== null && (!row.appendProgress || !fields.includes("progress"))) ||
        (input.next !== null && (!row.replaceNext || !fields.includes("next")))
      )
        return null;
      const [prior] = yield* sql<{ progress: string | null; next: string | null }>`
        SELECT progress,next FROM exodus_matter_collaboration_changes
        WHERE collaboration_id=${row.collaborationId} AND based_on_version=${input.expectedVersion!}`;
      if (prior) {
        if (prior.progress !== input.progress || prior.next !== input.next) return null;
      } else {
        if (row.version !== input.expectedVersion) return null;
        // Progress is append-only. A stale writer never replaces a human correction.
        const text = {
          ...draft.text,
          progress:
            input.progress === null
              ? draft.text.progress
              : [draft.text.progress, input.progress].filter(Boolean).join("\n"),
          next: input.next ?? draft.text.next,
        };
        if (
          !validText(text) ||
          (input.progress !== null && !input.progress.trim()) ||
          (input.next !== null && !input.next.trim())
        )
          return null;
        const occurredAt = DateTime.formatIso(yield* DateTime.now);
        version++;
        yield* sql`INSERT INTO exodus_matter_collaboration_changes
          (change_id,matter_id,collaboration_id,bot_id,based_on_version,version,progress,next,before_progress,before_next,occurred_at)
          VALUES (${uuidV4Unsafe()},${row.matterId},${row.collaborationId},${botId},${row.version},${version},
            ${input.progress},${input.next},${draft.text.progress},${draft.text.next},${occurredAt})`;
        draft = { ...draft, text };
        yield* sql`UPDATE exodus_matters SET draft_json=${yield* encodeDraft(draft)},version=${version},updated_at=${occurredAt}
          WHERE matter_id=${row.matterId} AND version=${row.version}`;
        changed = true;
      }
    }
    const visible: Partial<MatterText> = Object.fromEntries(
      fields.map((field) => [field, draft.text[field]]),
    );
    items.push({
      collaborationId: row.collaborationId,
      version,
      fields: visible,
      permissions: { appendProgress: !!row.appendProgress, replaceNext: !!row.replaceNext },
    });
  }
  return { items, changed };
});
