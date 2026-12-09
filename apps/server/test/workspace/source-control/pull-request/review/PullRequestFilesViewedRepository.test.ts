import { SourceControlProviderKind } from "@exodus/contracts/workspace";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as Sqlite from "../../../../../src/platform/sqlite/Sqlite.ts";
import * as Marks from "../../../../../src/workspace/source-control/pull-request/review/PullRequestFilesViewed.ts";

it.effect(
  "batches local changes without losing repeated presses, scope or transaction rollback",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const db = Sqlite.layerFromPath(dir + "/viewed.sqlite");
      const session = Marks.layer.pipe(Layer.provideMerge(db));
      const scope = {
        provider: SourceControlProviderKind.make("gitlab"),
        host: "example.test",
        number: 7,
        repository: "group/app",
        viewer: "reader",
      };
      const file = (path: string, viewed: boolean, revision: string | null = null) => ({
        path,
        viewed,
        revision,
      });
      const files = Array.from({ length: 160 }, (_, i) =>
        file("file " + i, i % 2 === 0, String(i)),
      );
      files.push(file("file 0", false), file("file 0", true, ""), file("café 文件", true));
      const batch = { ...scope, viewedAt: "first", files };
      yield* Effect.gen(function* () {
        const repo = yield* Marks.PullRequestFilesViewedRepository;
        const sql = yield* SqlClient.SqlClient;
        yield* repo.set({
          ...scope,
          viewer: "other",
          viewedAt: "other",
          files: [file("file 0", true, "keep")],
        });
        // Normal installed write error after the first batch: none of the transaction may leak.
        yield* sql`CREATE TEMP TRIGGER test_write_failure BEFORE INSERT ON pull_request_files_viewed
        WHEN NEW.path = 'file 126' BEGIN SELECT RAISE(ABORT,'fixture write failure'); END`;
        expect((yield* repo.set(batch).pipe(Effect.flip))._tag).toBe("PersistenceSqlError");
        expect((yield* repo.list(scope)).files).toEqual([]);
        yield* sql`DROP TRIGGER test_write_failure`;
        let statements = 0;
        yield* repo.set(batch).pipe(
          Effect.provideService(Statement.CurrentTransformer, (q) => {
            if (/INSERT INTO|DELETE FROM/.test(q.compile()[0])) statements++;
            return Effect.succeed(q);
          }),
        );
        expect(statements).toBeLessThan(10);
        yield* repo.set({ ...batch, viewedAt: "retried" });
      }).pipe(Effect.provide(session));
      // A fresh repository and a separately reopened database see the successfully retried state.
      yield* Effect.gen(function* () {
        const repo = yield* Marks.PullRequestFilesViewedRepository;
        const marks = (yield* repo.list(scope)).files;
        expect(marks).toHaveLength(81);
        expect(marks).toContainEqual({ path: "file 0", revision: "" });
        expect(marks).toContainEqual({ path: "café 文件", revision: null });
        expect(marks).not.toContainEqual({ path: "file 1", revision: "1" });
        expect((yield* repo.list({ ...scope, viewer: "other" })).files).toEqual([
          { path: "file 0", revision: "keep" },
        ]);
        const sql = yield* SqlClient.SqlClient;
        expect(
          yield* sql`SELECT DISTINCT viewed_at FROM pull_request_files_viewed WHERE viewer='reader'`,
        ).toEqual([{ viewed_at: "retried" }]);
      }).pipe(
        Effect.provide(
          Marks.layer.pipe(Layer.provideMerge(Sqlite.layerFromPath(dir + "/viewed.sqlite"))),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
