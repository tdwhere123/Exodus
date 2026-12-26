import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import migrate from "../../../../src/composition/startup/migrations/NativeThreadWorkspace.ts";

it.effect(
  "preserves ambiguous Scratch projects and mixed bindings while converting proven placeholders",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const seed = `
      CREATE TABLE exodus_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT);
      CREATE TABLE exodus_threads (thread_id TEXT PRIMARY KEY, payload_json TEXT);
      CREATE TABLE exodus_execution_bindings (thread_id TEXT, project_id TEXT);
      INSERT INTO exodus_projects VALUES
        ('real', 'Scratch', '/work/scratch'),
        ('empty', 'No project', '/work/no-project/empty'),
        ('proven', 'Scratch', '/work/scratch'),
        ('mixed', 'Scratch', '/work/.exodus-scratch/mixed');
      INSERT INTO exodus_execution_bindings VALUES ('proven', NULL), ('mixed', NULL), ('mixed-real', 'mixed');
    `;
      for (const statement of seed.split(";").filter((part) => part.trim()))
        yield* sql.unsafe(statement);
      for (const id of ["real", "proven", "mixed", "mixed-real"]) {
        yield* sql`INSERT INTO exodus_threads VALUES (${id}, ${JSON.stringify({
          id,
          projectId: id === "mixed-real" ? "mixed" : id,
          title: id,
          interactionMode: "default",
          createdAt: "2026-12-26",
          updatedAt: "2026-12-26",
        })})`;
      }
      yield* migrate;
      assert.deepStrictEqual(
        yield* sql`SELECT project_id FROM exodus_projects ORDER BY project_id`,
        [{ project_id: "empty" }, { project_id: "mixed" }, { project_id: "real" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT project_id, workspace_kind FROM exodus_threads WHERE thread_id = 'proven'`,
        [{ project_id: null, workspace_kind: "scratch" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT project_id FROM exodus_threads WHERE thread_id = 'real'`,
        [{ project_id: "real" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT project_id FROM exodus_threads WHERE thread_id = 'mixed'`,
        [{ project_id: "mixed" }],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
