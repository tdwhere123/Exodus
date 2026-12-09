import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { runMigrations } from "../src/composition/startup/migrations/Migrations.ts";
import { runSqliteState } from "./exodus-sqlite-state.ts";
import * as HostProcess from "@exodus/shared/HostProcess";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";

const createFixtureDatabase = Effect.fn("createSqliteStateFixtureDatabase")(function* (
  baseDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stateDir = path.join(baseDir, "userdata");
  const databasePath = path.join(stateDir, "statev2.sqlite");
  yield* fs.makeDirectory(stateDir, { recursive: true });
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    yield* sql`CREATE TABLE fixtures (id INTEGER PRIMARY KEY, label TEXT NOT NULL)`;
    yield* sql`INSERT INTO fixtures (id, label) VALUES (1, 'existing')`;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));
});

it.layer(NodeServices.layer)("exodus-sqlite-state", (it) => {
  it.effect.skipIf(!symlinksSupported)(
    "denies upstream state through home, userdata, and database aliases",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const upstreamRoot = path.join(home, "upstream");
        const upstream = path.join(upstreamRoot, "nested");
        const stateDir = path.join(upstream, "userdata");
        yield* createFixtureDatabase(upstream);
        yield* fs.symlink(upstreamRoot, path.join(home, ".t3"));
        const baseAlias = path.join(home, "base-alias");
        const stateAlias = path.join(home, "state-alias");
        const databaseAlias = path.join(home, "database-alias");
        yield* fs.symlink(upstream, baseAlias);
        yield* fs.makeDirectory(stateAlias);
        yield* fs.symlink(stateDir, path.join(stateAlias, "userdata"));
        yield* fs.makeDirectory(path.join(databaseAlias, "userdata"), { recursive: true });
        yield* fs.symlink(
          path.join(stateDir, "statev2.sqlite"),
          path.join(databaseAlias, "userdata", "statev2.sqlite"),
        );

        for (const baseDir of [
          path.join(home, ".t3", "nested"),
          upstream,
          baseAlias,
          stateAlias,
          databaseAlias,
        ]) {
          for (const operation of ["query", "exec"] as const) {
            const result = yield* runSqliteState({
              operation,
              baseDir,
              sql: "SELECT * FROM fixtures",
            }).pipe(Effect.provideService(HostProcess.HomeDirectory, home), Effect.flip);
            assert.equal(result._tag, "SqliteStateUpstreamHomeError");
          }
        }
        assert.deepEqual(yield* fs.readDirectory(stateDir), ["statev2.sqlite"]);
      }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "allows reading shared Exodus state and rejects writes through descendants and aliases",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const sharedHome = path.join(home, "custom-shared");
        const exodus = path.join(home, ".exodus", "nested");
        const custom = path.join(sharedHome, "nested");
        yield* createFixtureDatabase(exodus);
        yield* createFixtureDatabase(custom);
        const alias = path.join(home, "exodus-alias");
        yield* fs.symlink(exodus, alias);
        const dangling = path.join(home, "dangling");
        yield* fs.symlink(path.join(exodus, "missing"), dangling);

        for (const baseDir of [exodus, custom, alias]) {
          const result = yield* runSqliteState(
            { operation: "query", baseDir, sql: "SELECT label FROM fixtures" },
            { sharedHome },
          ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
          assert.equal(result.operation, "query");
          if (result.operation === "query") assert.deepEqual(result.rows, [{ label: "existing" }]);
          const denied = yield* runSqliteState(
            { operation: "exec", baseDir, sql: "DELETE FROM fixtures" },
            { sharedHome },
          ).pipe(Effect.provideService(HostProcess.HomeDirectory, home), Effect.flip);
          assert.equal(denied._tag, "SqliteStateSharedHomeMutationError");
        }
        const denied = yield* runSqliteState({
          operation: "exec",
          baseDir: path.join(dangling, "child"),
          sql: "DELETE FROM fixtures",
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, home), Effect.flip);
        assert.equal(denied._tag, "PlatformError");
        assert.isFalse(yield* fs.exists(path.join(exodus, "missing")));
      }),
  );

  it.effect("refuses preview files before running SQL or creating an exec backup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped();
      const dir = path.join(baseDir, "userdata");
      const file = path.join(dir, "statev2.sqlite");
      yield* fs.makeDirectory(dir);
      const old = new Uint8Array([0, 3, 1, 9]);
      yield* fs.writeFile(file, old);
      for (const operation of ["query", "exec"] as const) {
        const rejected = yield* runSqliteState({ operation, baseDir, sql: "SELECT 1" }).pipe(
          Effect.flip,
        );
        assert.equal(rejected._tag, "SqliteStateDatabaseError");
        assert.match(rejected.message, /new Exodus profile/i);
      }
      assert.deepStrictEqual(yield* fs.readFile(file), old);
      assert.deepStrictEqual(yield* fs.readDirectory(dir), ["statev2.sqlite"]);
    }),
  );

  it.effect("enables checkpoint_fullfsync on its direct connection", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-sqlite-state-fsync-" });
      yield* createFixtureDatabase(baseDir);

      const result = yield* runSqliteState({
        operation: "query",
        baseDir,
        sql: "PRAGMA checkpoint_fullfsync",
      });

      assert.equal(result.operation, "query");
      if (result.operation === "query") {
        assert.deepStrictEqual(result.rows, [{ checkpoint_fullfsync: 1 }]);
      }
    }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "backs up isolated state before writes and refuses the shared home",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-sqlite-state-exec-" });
        yield* createFixtureDatabase(baseDir);

        const mutation = yield* runSqliteState({
          operation: "exec",
          baseDir,
          sql: "INSERT INTO fixtures (id, label) VALUES (2, 'seeded')",
        });
        assert.equal(mutation.operation, "exec");
        if (mutation.operation === "exec" && (yield* HostProcess.Platform) !== "win32") {
          assert.equal((yield* fs.stat(mutation.backup)).mode & 0o777, 0o600);
        }

        const error = yield* runSqliteState(
          {
            operation: "exec",
            baseDir,
            sql: "DELETE FROM fixtures",
          },
          { sharedHome: baseDir },
        ).pipe(Effect.flip);
        assert.equal(error._tag, "SqliteStateSharedHomeMutationError");

        const aliasParent = yield* fs.makeTempDirectoryScoped({
          prefix: "exodus-sqlite-state-alias-",
        });
        const aliasBaseDir = path.join(aliasParent, "shared-home-alias");
        yield* fs.symlink(baseDir, aliasBaseDir);
        const aliasError = yield* runSqliteState(
          {
            operation: "exec",
            baseDir: aliasBaseDir,
            sql: "DELETE FROM fixtures",
          },
          { sharedHome: baseDir },
        ).pipe(Effect.flip);
        assert.equal(aliasError._tag, "SqliteStateSharedHomeMutationError");
      }),
  );
});
