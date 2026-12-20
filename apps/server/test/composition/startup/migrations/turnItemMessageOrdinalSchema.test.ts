import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";

const ordinalsOf = (threadId: string) => `
  SELECT json_extract(payload_json, '$.messageId') AS message_id, MIN(ordinal) AS ordinal
  FROM exodus_timeline_items
  WHERE thread_id = '${threadId}' AND type IN ('user_message', 'assistant_message')
    AND json_valid(payload_json)
  GROUP BY json_extract(payload_json, '$.messageId')
  ORDER BY message_id
`;

it.effect("rejects malformed payloads and preserves the earliest message ordinal", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    const insertTurnItem = (id: string, payloadJson: string) => sql`
      INSERT INTO exodus_timeline_items (turn_item_id, thread_id, payload_json)
      VALUES (${id}, 'thread-a', ${payloadJson})
    `;
    const message = (id: string, ordinal: number, type: string) =>
      JSON.stringify({
        id,
        ordinal,
        type,
        status: "completed",
        updatedAt: "2026-11-01T00:00:00.000Z",
        messageId: "m1",
      });
    yield* Effect.flip(insertTurnItem("bad-1", "{not json"));
    yield* insertTurnItem("ok-1", message("ok-1", 2, "user_message"));
    yield* Effect.flip(insertTurnItem("bad-2", message("wrong-id", 3, "user_message")));
    yield* insertTurnItem("ok-2", message("ok-2", 4, "assistant_message"));
    yield* Effect.flip(sql`
      UPDATE exodus_timeline_items SET payload_json = '{still not json'
      WHERE turn_item_id = 'ok-1'
    `);

    assert.deepEqual(yield* sql.unsafe(ordinalsOf("thread-a")), [{ message_id: "m1", ordinal: 2 }]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
