import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { UsageDay, type UsageSummary, type UsageSummaryInput } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import { layerSettingsDriverMetadata } from "../../../src/composition/drivers/driverMetadata.ts";
import { layerProviderDrivers } from "../../../src/composition/drivers/providerBuiltInDrivers.ts";
import * as UsageService from "../../../src/execution/usage/UsageService.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";

const NOW = Date.parse("2026-04-09T12:00:00Z");
const TODAY = "2026-04-09T01:00:00Z";
const YESTERDAY = "2026-04-08T01:00:00Z";

const host = () =>
  Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "exodus-usage-quality-" })).pipe(
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );

const usageLayer = UsageService.layer.pipe(
  Layer.provide(layerProviderDrivers),
  Layer.provideMerge(
    ServerSettings.layer.pipe(
      Layer.provide(layerSettingsDriverMetadata),
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(Layer.fresh(SqlitePersistence.layerMemory)),
    ),
  ),
  Layer.provide(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("No network in usage test")),
    ),
  ),
);

interface Entry {
  readonly id: string;
  readonly timestamp: string;
  readonly model?: string;
  readonly input?: number;
  readonly output?: number;
}

const line = ({ id, timestamp, model = "a", input = 10, output = 5 }: Entry) =>
  JSON.stringify({
    type: "usage",
    id,
    timestamp,
    provider: "demo",
    model,
    usage: {
      ...(input === undefined ? {} : { input }),
      ...(output === undefined ? {} : { output }),
    },
  }) + "\n";

// Omitting the input counter makes the Pi record incomplete.
const incompleteLine = (entry: Omit<Entry, "input">) =>
  JSON.stringify({
    type: "usage",
    id: entry.id,
    timestamp: entry.timestamp,
    provider: "demo",
    model: entry.model ?? "a",
    usage: { output: entry.output ?? 5 },
  }) + "\n";

const today: UsageSummaryInput = {
  sinceDay: UsageDay.make("2026-04-09"),
  untilDay: UsageDay.make("2026-04-09"),
  timeZone: "UTC",
};

const setup = Effect.gen(function* () {
  yield* TestClock.setTime(NOW);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const dir = path.join(config.baseDir, "pi", "agent", "sessions");
  const write = (name: string, contents: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(dir, { recursive: true });
      const file = path.join(dir, name);
      yield* fs.writeFileString(file, contents);
      const mtime = DateTime.toDateUtc(DateTime.makeUnsafe(NOW));
      yield* fs.utimes(file, mtime, mtime);
    });
  return { fs, path, dir, write };
});

const piSources = (summary: UsageSummary) =>
  summary.sources.filter((source) => source.fingerprint.provider === "pi");

const countedTokens = (summary: UsageSummary) =>
  summary.buckets.reduce(
    (sum, bucket) => sum + bucket.totals.uncachedInputTokens + bucket.totals.outputTokens,
    0,
  );

const withUsage = <A, E, R>(effect: Effect.Effect<A, E, R | UsageService.UsageService>) =>
  effect.pipe(Effect.provide(usageLayer.pipe(Layer.provideMerge(host()))));

it.effect("H3: reports a transcript directory that does not exist as missing", () =>
  withUsage(
    Effect.gen(function* () {
      yield* setup;
      const usage = yield* UsageService.UsageService;
      const summary = yield* usage.readSummary(today);
      const statuses = piSources(summary).map((source) => source.status);
      assert.isAbove(statuses.length, 0);
      assert.isTrue(statuses.every((status) => status === "missing"));
    }),
  ),
);

it.effect(
  "H3: reports an unreadable transcript directory as partial, keeps known usage, and rescans once readable",
  () =>
    withUsage(
      Effect.gen(function* () {
        const { dir, path, fs, write } = yield* setup;
        const usage = yield* UsageService.UsageService;

        // Unreadable without any saved records.
        yield* write("session.jsonl", line({ id: "one", timestamp: TODAY }));
        yield* fs.chmod(path.dirname(dir), 0o000);
        const cold = yield* usage.readSummary(today);
        yield* fs.chmod(path.dirname(dir), 0o755);
        assert.deepEqual(
          piSources(cold).map((source) => source.status),
          piSources(cold).map(() => "partial"),
        );

        // Readable scan saves the records.
        const warm = yield* usage.readSummary(today);
        assert.deepEqual(
          piSources(warm).map((source) => source.status),
          piSources(warm).map(() => "ok"),
        );
        assert.equal(countedTokens(warm), 15);

        // Unreadable with saved records: partial, and the known records are kept.
        yield* fs.chmod(path.dirname(dir), 0o000);
        const blocked = yield* usage.readSummary(today);
        yield* fs.chmod(path.dirname(dir), 0o755);
        assert.deepEqual(
          piSources(blocked).map((source) => source.status),
          piSources(blocked).map(() => "partial"),
        );
        assert.equal(countedTokens(blocked), 15);
      }),
    ),
);

const statuses = (summary: UsageSummary) => piSources(summary).map((source) => source.status);

it.effect(
  "H4: an incomplete record outside the window does not make today's complete usage partial",
  () =>
    withUsage(
      Effect.gen(function* () {
        const { write } = yield* setup;
        yield* write(
          "session.jsonl",
          incompleteLine({ id: "old", timestamp: YESTERDAY }) +
            line({ id: "new", timestamp: TODAY }),
        );
        const usage = yield* UsageService.UsageService;
        const summary = yield* usage.readSummary(today);
        assert.equal(countedTokens(summary), 15);
        assert.deepEqual(
          statuses(summary),
          statuses(summary).map(() => "ok"),
        );
      }),
    ),
);

it.effect(
  "H4: an incomplete record of another model does not make the filtered model's usage partial",
  () =>
    withUsage(
      Effect.gen(function* () {
        const { write } = yield* setup;
        yield* write(
          "session.jsonl",
          incompleteLine({ id: "other", timestamp: TODAY, model: "b" }) +
            line({ id: "mine", timestamp: TODAY, model: "a" }),
        );
        const usage = yield* UsageService.UsageService;
        const summary = yield* usage.readSummary({
          ...today,
          modelFilter: { include: [{ model: "demo/a" }] },
        });
        assert.equal(countedTokens(summary), 15);
        assert.deepEqual(
          summary.buckets.map((bucket) => bucket.model),
          ["demo/a"],
        );
        assert.deepEqual(
          statuses(summary),
          statuses(summary).map(() => "ok"),
        );
      }),
    ),
);

it.effect("H4: an incomplete record inside the window and model still reports partial", () =>
  withUsage(
    Effect.gen(function* () {
      const { write } = yield* setup;
      yield* write(
        "session.jsonl",
        incompleteLine({ id: "gap", timestamp: TODAY }) + line({ id: "full", timestamp: TODAY }),
      );
      const usage = yield* UsageService.UsageService;
      const summary = yield* usage.readSummary(today);
      assert.deepEqual(
        statuses(summary),
        statuses(summary).map(() => "partial"),
      );
    }),
  ),
);

it.effect("H4: a duplicate copy that completes an incomplete record reports ok", () =>
  withUsage(
    Effect.gen(function* () {
      const { write } = yield* setup;
      yield* write("a.jsonl", incompleteLine({ id: "dup", timestamp: TODAY }));
      yield* write("b.jsonl", line({ id: "dup", timestamp: TODAY }));
      const usage = yield* UsageService.UsageService;
      const summary = yield* usage.readSummary(today);
      assert.equal(countedTokens(summary), 15);
      assert.deepEqual(
        statuses(summary),
        statuses(summary).map(() => "ok"),
      );
    }),
  ),
);

it.effect(
  "H4: a directory read failure stays partial even when the counted records are complete",
  () =>
    withUsage(
      Effect.gen(function* () {
        const { dir, path, fs, write } = yield* setup;
        yield* write(
          "session.jsonl",
          incompleteLine({ id: "old", timestamp: YESTERDAY }) +
            line({ id: "new", timestamp: TODAY }),
        );
        const usage = yield* UsageService.UsageService;
        const warm = yield* usage.readSummary(today);
        assert.deepEqual(
          statuses(warm),
          statuses(warm).map(() => "ok"),
        );
        yield* fs.chmod(path.dirname(dir), 0o000);
        const blocked = yield* usage.readSummary(today);
        yield* fs.chmod(path.dirname(dir), 0o755);
        assert.equal(countedTokens(blocked), 15);
        assert.deepEqual(
          statuses(blocked),
          statuses(blocked).map(() => "partial"),
        );
      }),
    ),
);

it.effect(
  "H3: an unreadable lookup does not mark the window covered, so the next saved answer scans again",
  () =>
    withUsage(
      Effect.gen(function* () {
        const { dir, path, fs, write } = yield* setup;
        const usage = yield* UsageService.UsageService;
        yield* write("session.jsonl", line({ id: "one", timestamp: TODAY }));
        yield* fs.chmod(path.dirname(dir), 0o000);
        const blocked = yield* usage.readSummary(today);
        yield* fs.chmod(path.dirname(dir), 0o755);
        assert.deepEqual(
          statuses(blocked),
          statuses(blocked).map(() => "partial"),
        );

        // No complete scan has covered this window, so a provisional answer must read the directory
        // instead of serving saved records that were never collected.
        const saved = yield* usage.readSummary({ ...today, provisional: true });
        assert.equal(countedTokens(saved), 15);
        assert.deepEqual(
          statuses(saved),
          statuses(saved).map(() => "ok"),
        );
      }),
    ),
);

it.effect(
  "H3: a transcript directory whose own mode denies reading is partial for saved answers and drops its coverage",
  () =>
    withUsage(
      Effect.gen(function* () {
        const { dir, fs, write } = yield* setup;
        const usage = yield* UsageService.UsageService;
        yield* write("session.jsonl", line({ id: "one", timestamp: TODAY }));

        // A complete scan establishes coverage, so a saved answer may serve the window.
        const warm = yield* usage.readSummary(today);
        assert.deepEqual(
          statuses(warm),
          statuses(warm).map(() => "ok"),
        );
        const warmSaved = yield* usage.readSummary({ ...today, provisional: true });
        assert.deepEqual(
          statuses(warmSaved),
          statuses(warmSaved).map(() => "ok"),
        );

        yield* fs.chmod(dir, 0o000);
        const outcome = yield* Effect.gen(function* () {
          const saved = yield* usage.readSummary({ ...today, provisional: true });
          const full = yield* usage.readSummary(today);
          return { saved, full };
        }).pipe(Effect.ensuring(fs.chmod(dir, 0o700).pipe(Effect.ignore)));

        assert.deepEqual(
          statuses(outcome.saved),
          statuses(outcome.saved).map(() => "partial"),
        );
        assert.equal(countedTokens(outcome.saved), 15);
        assert.deepEqual(
          statuses(outcome.full),
          statuses(outcome.full).map(() => "partial"),
        );
        assert.equal(countedTokens(outcome.full), 15);

        // Readable again. A transcript written meanwhile is only seen if the unreadable scans dropped
        // the old coverage, so a saved answer must scan instead of serving the stale records.
        yield* write("later.jsonl", line({ id: "two", timestamp: TODAY }));
        const restored = yield* usage.readSummary({ ...today, provisional: true });
        assert.equal(countedTokens(restored), 30);
        assert.deepEqual(
          statuses(restored),
          statuses(restored).map(() => "ok"),
        );
      }),
    ),
);
