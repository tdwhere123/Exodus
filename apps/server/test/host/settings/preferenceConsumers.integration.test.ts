import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { UsageDay } from "@exodus/contracts/execution";
import { DEFAULT_SERVER_SETTINGS, ServerSettingsPatch } from "@exodus/contracts/host";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import {
  clearProjectSettingsOverrides,
  resolveProjectSettings,
  resolveWorktreeCleanup,
} from "@exodus/shared/projectSettings";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import { layerSettingsDriverMetadata } from "../../../src/composition/drivers/driverMetadata.ts";
import {
  layerProviderDrivers,
  resolveManagedProviderSessionDirectories,
} from "../../../src/composition/drivers/providerBuiltInDrivers.ts";
import * as UsageService from "../../../src/execution/usage/UsageService.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import * as GitInterval from "../../../src/workspace/source-control/git/status/VcsAutomaticFetchInterval.ts";

const decodePatch = Schema.decodeUnknownEffect(ServerSettingsPatch);
const host = () =>
  Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "exodus-host-preferences-" })).pipe(
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );
const preferences = ServerSettings.layer.pipe(
  Layer.provide(layerSettingsDriverMetadata),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(Layer.fresh(SqlitePersistence.layerMemory)),
);
const gitPreferences = GitInterval.layer.pipe(Layer.provideMerge(preferences));

it.effect("applies Git and project overrides to fresh Host readers and restores inheritance", () =>
  Effect.gen(function* () {
    const project = ProjectId.make("preferences-project");
    const other = ProjectId.make("other-project");
    yield* Effect.gen(function* () {
      const service = yield* ServerSettings.ServerSettingsService;
      const interval = yield* GitInterval.VcsAutomaticFetchInterval;
      yield* service.updateSettings(
        yield* decodePatch({
          backgroundActivity: {
            profile: "custom",
            baseProfile: "balanced",
            overrides: { automaticGitFetchInterval: 7_000, pauseWhenOnBattery: true },
          },
          worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 10 } },
          projectSettingsOverrides: {
            [project]: {
              worktreeCleanup: { mode: "off" },
              responseStreamingMode: "turn",
              defaultAutoPull: true,
            },
          },
        }),
      );
      assert.equal(Duration.toMillis(yield* interval), 7_000);
    }).pipe(Effect.provide(gitPreferences));
    yield* Effect.gen(function* () {
      const service = yield* ServerSettings.ServerSettingsService;
      const interval = yield* GitInterval.VcsAutomaticFetchInterval;
      const saved = yield* service.getSettings;
      assert.equal(Duration.toMillis(yield* interval), 7_000);
      assert.equal(resolveWorktreeCleanup(saved, project).worktreeAfterDays, null);
      assert.equal(resolveWorktreeCleanup(saved, other).worktreeAfterDays, 10);
      assert.equal(resolveProjectSettings(saved, project).settings.responseStreamingMode, "turn");
      assert.equal(
        resolveProjectSettings(saved, other).settings.responseStreamingMode,
        "continuous",
      );
      yield* service.updateSettings({
        projectSettingsOverrides: {
          [project]: clearProjectSettingsOverrides(saved, project, [
            "worktreeCleanup",
            "responseStreamingMode",
          ]),
        },
        backgroundActivity: { profile: "battery-saver" },
      });
      assert.isTrue(Duration.isZero(yield* interval));
      yield* service.updateSettings({ backgroundActivity: { profile: "balanced" } });
    }).pipe(Effect.provide(gitPreferences));
    yield* Effect.gen(function* () {
      const service = yield* ServerSettings.ServerSettingsService;
      const interval = yield* GitInterval.VcsAutomaticFetchInterval;
      const reset = yield* service.getSettings;
      assert.equal(
        Duration.toMillis(yield* interval),
        Duration.toMillis(DEFAULT_SERVER_SETTINGS.automaticGitFetchInterval),
      );
      assert.deepEqual(reset.backgroundActivity, DEFAULT_SERVER_SETTINGS.backgroundActivity);
      assert.deepEqual(reset.projectSettingsOverrides[project], { defaultAutoPull: true });
      assert.equal(resolveWorktreeCleanup(reset, project).worktreeAfterDays, 10);
      assert.equal(
        resolveProjectSettings(reset, project).settings.responseStreamingMode,
        "continuous",
      );
    }).pipe(Effect.provide(gitPreferences));
  }).pipe(Effect.provide(host())),
);

it.effect(
  "reprices a Pi transcript from saved aliases, resets it and expires only saved history",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const now = Date.parse("2026-04-09T12:00:00Z");
      yield* TestClock.setTime(now);
      const dir = resolveManagedProviderSessionDirectories(config.baseDir, path)[0]!;
      const transcript = path.join(dir, "session.jsonl");
      const archived = path.join(dir, "archived.jsonl");
      const timestamp = "2026-03-31T01:00:00Z";
      const mtime = DateTime.toDateUtc(DateTime.makeUnsafe(timestamp));
      yield* fs.makeDirectory(dir, { recursive: true });
      for (const file of [transcript, archived]) {
        yield* fs.writeFileString(
          file,
          JSON.stringify({
            type: "usage",
            id: path.basename(file),
            timestamp,
            provider: "demo",
            model: "original",
            usage: {
              input: 1_000_000,
              output: 1_000_000,
              cacheRead: 1_000_000,
              cost: { total: 49 },
            },
          }) + "\n",
        );
        yield* fs.utimes(file, mtime, mtime);
      }
      yield* Effect.gen(function* () {
        const service = yield* ServerSettings.ServerSettingsService;
        yield* service.updateSettings(
          yield* decodePatch({
            usageHistoryRetentionDays: "unlimited",
            usageModelAliases: { "demo/original": "renamed", renamed: "canonical" },
            usagePriceOverrides: {
              canonical: {
                inputCostPerMillionTokens: 2,
                outputCostPerMillionTokens: 7,
                cacheReadCostPerMillionTokens: 0,
              },
            },
          }),
        );
      }).pipe(Effect.provide(preferences));
      yield* Effect.gen(function* () {
        const service = yield* ServerSettings.ServerSettingsService;
        const usage = yield* UsageService.UsageService;
        const read = usage.readSummary({
          sinceDay: UsageDay.make("2026-03-30"),
          untilDay: UsageDay.make("2026-04-09"),
          timeZone: "UTC",
        });
        const priced = yield* read;
        assert.lengthOf(priced.buckets, 1);
        assert.include(priced.buckets[0]!, { model: "canonical", costUsd: 18 });
        yield* fs.remove(archived);
        yield* service.updateSettings({
          usageModelAliases: { "demo/original": null, renamed: null },
          usagePriceOverrides: { canonical: null },
        });
        assert.include((yield* read).buckets[0]!, { model: "demo/original", costUsd: 98 });
        yield* service.updateSettings({ usageHistoryRetentionDays: 1 });
        assert.include((yield* read).buckets[0]!, { model: "demo/original", costUsd: 49 });
        assert.isTrue(yield* fs.exists(transcript));
        yield* fs.remove(transcript);
        assert.deepEqual((yield* read).buckets, []);
      }).pipe(
        Effect.provide(
          UsageService.layer.pipe(
            Layer.provide(layerProviderDrivers),
            Layer.provideMerge(preferences),
            Layer.provide(
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make(() => Effect.die("No network in usage test")),
              ),
            ),
          ),
        ),
      );
    }).pipe(Effect.provide(host())),
);
