import * as NodeSqlite from "node:sqlite";
import * as NodeV8 from "node:v8";

import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PullRequestOperationError } from "@exodus/contracts/workspace";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ForgeMemoryCache from "../../../../../src/workspace/source-control/pull-request/core/ForgeMemoryCache.ts";
import * as PullRequestReadCache from "../../../../../src/workspace/source-control/pull-request/core/PullRequestReadCache.ts";

const cacheLayer = (directory: string) => PullRequestReadCache.makeForDirectory(directory);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "PR SQLite cache (ForgeReadCache)",
  (it) => {
    it.effect("clears in-flight reads before a new service instance can reuse them", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-cache-" });
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const cache = yield* cacheLayer(directory);
        const read = yield* cache
          .get(
            "summary",
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as("old"),
            ),
            ["pr"],
          )
          .pipe(Effect.forkChild);
        yield* Deferred.await(started);
        const invalidate = yield* cache
          .invalidate("pr")
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* cache.invalidate("other-pr");
        assert.isUndefined(invalidate.pollUnsafe());
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(read);
        yield* Fiber.join(invalidate);
        yield* cache.close;

        const restarted = yield* cacheLayer(directory);
        assert.strictEqual(yield* restarted.get("summary", Effect.succeed("new"), ["pr"]), "new");
        yield* restarted.close;
      }),
    );

    it.effect("prunes expired SQLite cache rows under TestClock", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-cache-" });
        const cache = yield* cacheLayer(directory);
        yield* cache.get("summary", Effect.succeed("value"));
        assert.strictEqual(yield* cache.pruneExpired(), 0);
        yield* TestClock.adjust(Duration.minutes(2));
        assert.isAtLeast(yield* cache.pruneExpired(), 1);
        assert.strictEqual(yield* cache.get("summary", Effect.succeed("refreshed")), "refreshed");
        yield* cache.close;
      }),
    );

    it.effect(
      "invalidates only the changed scope across SQLite restarts and coalesces its next reads",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-cache-" });
          let reads = 0;
          const lookup = Effect.sync(() => String(++reads));
          const cache = yield* cacheLayer(directory);
          yield* cache.get("first", lookup, ["project", "pr-1"]);
          yield* cache.get("second", lookup, ["project", "pr-2"]);
          yield* cache.get("third", lookup, ["other-project", "pr-3"]);
          yield* cache.invalidate("pr-1");
          yield* cache.close;

          const restarted = yield* cacheLayer(directory);
          const answers = yield* Effect.all(
            Array.from({ length: 10 }, () => restarted.get("first", lookup, ["project", "pr-1"])),
            { concurrency: 10 },
          );
          assert.deepStrictEqual(answers, Array(10).fill("4"));
          assert.strictEqual(yield* restarted.get("second", lookup, ["project", "pr-2"]), "2");
          yield* restarted.invalidate("project");
          yield* restarted.close;

          const again = yield* cacheLayer(directory);
          assert.strictEqual(yield* again.get("second", lookup, ["project", "pr-2"]), "5");
          assert.strictEqual(yield* again.get("third", lookup, ["other-project", "pr-3"]), "3");
          assert.strictEqual(reads, 5);
          for (let index = 0; index < 3; index++) {
            yield* again.invalidate("pr-1");
            yield* again.get("first", lookup, ["project", "pr-1"]);
          }
          yield* again.close;

          const db = new NodeSqlite.DatabaseSync(path.join(directory, "forge-read-cache.sqlite"));
          const countRow = db.prepare("SELECT COUNT(*) as total FROM forge_read_entries").get() as {
            readonly total: number;
          };
          db.close();
          assert.strictEqual(countRow.total, 3);
        }),
    );

    it.effect("shares a pending refresh without blocking an unrelated cached PR", () =>
      Effect.gen(function* () {
        const cache = yield* PullRequestReadCache.make;
        yield* cache.get("first", Effect.succeed("old"), ["pr-1"]);
        yield* cache.get("second", Effect.succeed("warm"), ["pr-2"]);
        yield* cache.invalidate("pr-1");
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let reads = 0;
        const refresh = cache.get(
          "first",
          Effect.gen(function* () {
            reads++;
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            return "fresh";
          }),
          ["pr-1"],
        );
        const pending = yield* Effect.all(
          Array.from({ length: 10 }, () => refresh),
          { concurrency: 10 },
        ).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        assert.strictEqual(yield* cache.get("second", Effect.die("cache miss"), ["pr-2"]), "warm");
        yield* Deferred.succeed(release, undefined);
        assert.deepStrictEqual(yield* Fiber.join(pending), Array(10).fill("fresh"));
        assert.strictEqual(reads, 1);
      }),
    );

    it.effect("does not persist failed provider reads in SQLite", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-cache-" });
        const cache = yield* cacheLayer(directory);
        const error = new PullRequestOperationError({
          operation: "summary",
          detail: "unavailable",
        });
        yield* cache.get("summary", Effect.fail(error)).pipe(Effect.flip);
        yield* cache.close;
        const restarted = yield* cacheLayer(directory);
        assert.strictEqual(
          yield* restarted.get("summary", Effect.succeed("recovered")),
          "recovered",
        );
        yield* restarted.close;
      }),
    );

    it.effect("recovers from corrupt SQLite scope rows without reusing stale entries", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-cache-" });
        const original = yield* cacheLayer(directory);
        yield* original.get("summary", Effect.succeed("stale"), ["pr"]);
        yield* original.close;

        const db = new NodeSqlite.DatabaseSync(path.join(directory, "forge-read-cache.sqlite"));
        db.exec("DROP TABLE forge_read_scopes");
        db.close();

        const recovered = yield* cacheLayer(directory);
        let reads = 0;
        const lookup = Effect.sync(() => String(++reads));
        assert.strictEqual(yield* recovered.get("summary", lookup, ["pr"]), "1");
        assert.strictEqual(yield* recovered.get("summary", lookup, ["pr"]), "1");
        yield* recovered.close;
      }),
    );

    it.effect("does not keep a caller's data alive after its reads and invalidations", () =>
      Effect.gen(function* () {
        const cache = yield* PullRequestReadCache.make;
        class SweepData extends Map<string, number> {}
        const sweep = Effect.fn("sweep")(function* (index: number) {
          const groups = new SweepData(
            Array.from({ length: 1_000 }, (_, id) => [`group-${id}`, id]),
          );
          const read = Effect.fn("read")(function* (pr: string) {
            const size = groups.size;
            yield* cache.invalidate(pr);
            const answer = yield* cache.get(`${pr}-${index}`, Effect.succeed("answer"), [pr]);
            return size + answer.length;
          });
          yield* Effect.forEach(["pr-1", "pr-2"], read, { discard: true });
        });
        for (let index = 0; index < 5; index++) yield* sweep(index);
        assert.strictEqual(NodeV8.queryObjects(SweepData, { format: "count" }), 0);
      }),
    );

    it.effect("cancels abandoned reads without blocking invalidation", () =>
      Effect.gen(function* () {
        const cache = yield* PullRequestReadCache.make;
        const started = yield* Deferred.make<void>();
        const read = yield* cache
          .get("summary", Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)), [
            "pr",
          ])
          .pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(read);
        yield* cache.invalidate("pr");
        assert.strictEqual(yield* cache.get("summary", Effect.succeed("fresh"), ["pr"]), "fresh");
      }),
    );

    it.effect("bounds persisted SQLite revision rows on repeated invalidations", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-cache-" });
        const cache = yield* cacheLayer(directory);
        for (let i = 0; i < 2_060; i++) {
          yield* cache.invalidate(`owner/repo#${i}`);
        }
        yield* cache.close;
        const db = new NodeSqlite.DatabaseSync(path.join(directory, "forge-read-cache.sqlite"));
        const row = db.prepare("SELECT COUNT(*) as total FROM forge_read_scopes").get() as {
          readonly total: number;
        };
        db.close();
        assert.isAtMost(row.total, 2_048);
      }),
    );

    it.effect(
      "serves stale snapshot while revalidating and enforces expiry under StaleWhileRevalidate",
      () =>
        Effect.gen(function* () {
          let count = 0;
          const pending = yield* Deferred.make<string>();
          const backgroundRefreshes: Array<Effect.Effect<void>> = [];
          const swr = ForgeMemoryCache.createStaleWhileRevalidateCache<
            string,
            PullRequestOperationError
          >({
            capacity: 16,
            staleWindowMs: 60_000,
            enforceStaleWindowOnServe: true,
            runFork: (eff) => {
              backgroundRefreshes.push(eff);
            },
          });

          assert.strictEqual(
            yield* swr.serveHeld(
              "k",
              Effect.sync(() => {
                count += 1;
                return `v${count}`;
              }),
            ),
            "v1",
          );
          yield* TestClock.adjust(Duration.seconds(10));
          assert.strictEqual(yield* swr.serveHeld("k", Deferred.await(pending)), "v1");
          assert.strictEqual(backgroundRefreshes.length, 1);
          const refreshFiber = yield* Effect.forkChild(backgroundRefreshes.shift()!);
          yield* Deferred.succeed(pending, "v2");
          yield* Fiber.join(refreshFiber);
          assert.strictEqual(swr.peek("k"), "v2");

          yield* TestClock.adjust(Duration.minutes(2));
          assert.strictEqual(yield* swr.serveHeld("k", Effect.succeed("v3")), "v3");
        }),
    );
  },
);
