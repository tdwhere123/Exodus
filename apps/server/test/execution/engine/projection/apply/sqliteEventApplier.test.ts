import { ThreadId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  recordThreadTouch,
  writeThreadTouches,
} from "../../../../../src/execution/engine/projection/apply/sqliteEventApplier.ts";

it.effect(
  "writes the latest timestamp for each touched thread and preserves a newer stored row",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE exodus_threads (
      thread_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL,
      updated_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.updatedAt')) VIRTUAL
    )`;
      for (const [id, updatedAt] of [
        ["one", "01"],
        ["two", "01"],
        ["three", "09"],
      ] as const) {
        yield* sql`INSERT INTO exodus_threads (thread_id, payload_json)
        VALUES (${id}, json_object(
          'id', ${id}, 'projectId', 'project', 'title', ${id},
          'interactionMode', 'default', 'createdAt', '01', 'updatedAt', ${updatedAt}
        ))`;
      }
      const touches = new Map<ThreadId, string>();
      recordThreadTouch(touches, ThreadId.make("one"), "05");
      recordThreadTouch(touches, ThreadId.make("two"), "07");
      recordThreadTouch(touches, ThreadId.make("one"), "03");
      recordThreadTouch(touches, ThreadId.make("three"), "02");
      expect(touches.size).toBe(3);
      yield* writeThreadTouches(sql, touches);
      expect(
        yield* sql`SELECT updated_at AS stamp, json_extract(payload_json, '$.updatedAt') AS payload
      FROM exodus_threads ORDER BY thread_id`,
      ).toEqual([
        { stamp: "05", payload: "05" },
        { stamp: "09", payload: "09" },
        { stamp: "07", payload: "07" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
