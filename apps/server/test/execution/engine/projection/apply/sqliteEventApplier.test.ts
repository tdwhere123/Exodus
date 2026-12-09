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
      yield* sql`CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL
    )`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES
      ('one', '01', '{}'), ('two', '01', '{}'), ('three', '09', '{"updatedAt":"09"}')`;
      const touches = new Map<ThreadId, string>();
      recordThreadTouch(touches, ThreadId.make("one"), "05");
      recordThreadTouch(touches, ThreadId.make("two"), "07");
      recordThreadTouch(touches, ThreadId.make("one"), "03");
      recordThreadTouch(touches, ThreadId.make("three"), "02");
      expect(touches.size).toBe(3);
      yield* writeThreadTouches(sql, touches);
      expect(
        yield* sql`SELECT updated_at AS stamp, json_extract(payload_json, '$.updatedAt') AS payload
      FROM orchestration_v2_projection_threads ORDER BY thread_id`,
      ).toEqual([
        { stamp: "05", payload: "05" },
        { stamp: "09", payload: "09" },
        { stamp: "07", payload: "07" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
