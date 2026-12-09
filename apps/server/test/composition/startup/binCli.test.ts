// @effect-diagnostics nodeBuiltinImport:off -- Exercises the CLI's real stdout and stderr through a subprocess and an HTTP fixture.
import * as NodeHttp from "node:http";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as SqlClient from "effect/sql/SqlClient";

import {
  migrationManifest,
  runMigrations,
} from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../../../src/platform/lifecycle/serverRuntimeState.ts";

it.live(
  "prints clean JSON for release data and rejects a future database before issuing a session",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cli-json-" });
      const stateDir = `${root}/userdata`;
      yield* fs.makeDirectory(stateDir);
      const database = NodeSqliteClient.layer({ filename: `${stateDir}/statev2.sqlite` });
      yield* runMigrations().pipe(Effect.provide(database));

      const server = yield* Effect.acquireRelease(
        Effect.promise(async () => {
          const server = NodeHttp.createServer(async (request, response) => {
            let body = "";
            for await (const chunk of request) body += String(chunk);
            if (request.method === "DELETE") {
              response.writeHead(204).end();
              return;
            }
            const message = JSON.parse(body) as {
              id?: string;
              method: string;
              params?: { name: string };
            };
            if (message.id === undefined) {
              response.writeHead(202).end();
              return;
            }
            const result =
              message.method === "initialize"
                ? { protocolVersion: "2025-06-18" }
                : {
                    structuredContent:
                      message.params?.name === "exodus_project_list"
                        ? {
                            projects: [{ id: "project-1", title: "Test", workspaceRoot: root }],
                            nextCursor: null,
                          }
                        : {
                            projectId: "project-1",
                            currentThreadId: null,
                            threads: [],
                            nextCursor: null,
                            total: 0,
                          },
                  };
            response.writeHead(200, {
              "content-type": "application/json",
              "mcp-session-id": "cli-json-test",
            });
            response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
          });
          await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
          return server;
        }),
        (server) =>
          Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
      );
      const address = server.address();
      assert(address !== null && typeof address !== "string");
      yield* persistServerRuntimeState({
        path: `${stateDir}/server-runtime.json`,
        state: yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: address.port,
        }),
      });

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const command = ChildProcess.make(
        process.execPath,
        [
          NodeURL.fileURLToPath(
            new URL("../../../src/composition/startup/bin.ts", import.meta.url),
          ),
          "thread",
          "list",
          "--project",
          "project-1",
          "--json",
          "--base-dir",
          root,
        ],
        { env: { EXODUS_HOME: root } },
      );
      const run = Effect.gen(function* () {
        const child = yield* spawner.spawn(command);
        return yield* Effect.all(
          {
            stdout: child.stdout.pipe(Stream.decodeText(), Stream.mkString),
            stderr: child.stderr.pipe(Stream.decodeText(), Stream.mkString),
            exitCode: child.exitCode,
          },
          { concurrency: "unbounded" },
        );
      });
      const { stdout, stderr, exitCode } = yield* run;
      assert.strictEqual(Number(exitCode), 0, stderr);
      assert.deepStrictEqual(JSON.parse(stdout), []);
      const futureId = Math.max(100, ...migrationManifest.map(([id]) => id)) + 1;
      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${futureId}, 'FutureMigration')`,
      ).pipe(Effect.provide(database));
      const before = yield* fs.readFile(`${stateDir}/statev2.sqlite`);
      const future = yield* run;
      assert.notEqual(Number(future.exitCode), 0);
      assert.match(future.stdout + future.stderr, /Unrecognized migration: 101_FutureMigration/);
      assert.deepStrictEqual(yield* fs.readFile(`${stateDir}/statev2.sqlite`), before);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
