import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ServerProviderQuota } from "@exodus/contracts/execution";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { readPiProviderQuotas } from "../../../src/server/auth/providerQuotas.ts";

const quotaList = Schema.Array(ServerProviderQuota);
const decodeRows = Schema.decodeEffect(quotaList);
const encodeRows = Schema.encodeEffect(quotaList);
const instanceId = ProviderInstanceId.make("local");
const catalog = {
  instanceId,
  enabled: true,
  models: [
    {
      slug: "minimax/MiniMax-M3",
      subProvider: "minimax",
      name: "M3",
      isCustom: false,
      capabilities: null,
    },
  ],
  subProviders: [{ name: "minimax" }, { name: "openrouter" }, { name: "other" }],
};
const at = Date.parse("2026-12-13T10:00:00Z");
const auth = {
  minimax: { type: "api_key", key: "sk-cp-test" },
  openrouter: { type: "api_key", key: "sk-or-fixture" },
};
const fixture = Effect.fn("QuotaTest.fixture")(function* (credentials: unknown = auth) {
  yield* TestClock.setTime(at);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const agentDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-quota-" });
  const update = (data: unknown) =>
    fs.writeFileString(path.join(agentDir, "auth.json"), JSON.stringify(data));
  yield* update(credentials);
  const read = (fetcher: typeof fetch, launchArgs = "") =>
    readPiProviderQuotas(agentDir, catalog, launchArgs).pipe(
      Effect.provideService(FetchHttpClient.Fetch, fetcher),
    );
  return { read, update, agentDir };
});
describe("explicit provider quota diagnostics", () => {
  it.effect(
    "returns scoped 5h/weekly percentages and key allowance without copying auth or account details",
    () =>
      Effect.gen(function* () {
        const { read } = yield* fixture();
        const calls: string[] = [];
        const rows = yield* read(async (url, init) => {
          assert.strictEqual(init?.redirect, "error");
          assert.strictEqual(init?.method, "GET");
          calls.push(String(url));
          const key = new Headers(init?.headers).get("authorization");
          if (String(url) === "https://openrouter.ai/api/v1/key") {
            assert.strictEqual(key, "Bearer sk-or-fixture");
            return Response.json({
              data: {
                limit: 50,
                limit_remaining: 5,
                limit_reset: "weekly",
                label: "private-label",
                creator_user_id: "private-owner",
              },
            });
          }
          assert.strictEqual(key, "Bearer sk-cp-test");
          return Response.json({
            base_resp: { status_code: 0 },
            model_remains: [
              {
                model_name: "MiniMax-M*",
                start_time: at,
                end_time: at + 18_000_000,
                current_interval_remaining_percent: 100,
                current_interval_usage_count: 765,
                weekly_start_time: at,
                weekly_end_time: at + 604_800_000,
                current_weekly_status: 2,
              },
              { model_name: "speech-hd", current_interval_remaining_percent: 50 },
            ],
          });
        });
        assert.deepEqual(calls.sort(), [
          "https://api.minimax.io/v1/token_plan/remains",
          "https://openrouter.ai/api/v1/key",
        ]);
        assert.deepEqual(yield* decodeRows(rows), rows);
        const unsafeRows = rows.map((row) => ({
          ...row,
          limits: {
            ...row.limits,
            credentialFingerprint: "private",
            externalUsage: { label: "private", url: "https://private.invalid" },
          },
        }));
        assert.deepEqual(yield* encodeRows(unsafeRows), rows);
        assert.deepEqual(
          rows.map((r) => r.providerId),
          ["minimax", "openrouter", "other"],
        );
        assert.deepEqual(
          rows[0]?.limits.windows.map((w) => [
            w.usedPercent,
            w.windowDurationMins,
            w.modelIds,
            w.resetsAt,
          ]),
          [
            [0, 300, ["minimax/MiniMax-M3"], "2026-12-13T15:00:00.000Z"],
            [100, 10080, ["minimax/MiniMax-M3"], "2026-12-20T10:00:00.000Z"],
          ],
        );
        assert.strictEqual(rows[1]?.limits.windows[0]?.usedPercent, 90);
        assert.strictEqual(rows[1]?.limits.windows[0]?.resetsAt, "2026-12-14T00:00:00.000Z");
        assert.strictEqual(rows[2]?.limits.unavailable?.reason, "unsupported");
        assert.notMatch(JSON.stringify(rows), /private|sk-|Bearer|credential/);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps $0, exhaustion, missing limits, HTTP errors and malformed replies distinct",
    () =>
      Effect.gen(function* () {
        const { read } = yield* fixture({ openrouter: auth.openrouter });
        const quota = (data: unknown) =>
          read(async () => Response.json({ data })).pipe(Effect.map((r) => r[1]?.limits));
        const zero = yield* quota({ limit: 0, limit_remaining: 0, limit_reset: null });
        assert.strictEqual(zero?.zeroSpendCap, true);
        assert.deepEqual(zero?.windows, []);
        assert.strictEqual(
          (yield* quota({ limit: 50, limit_remaining: 0, limit_reset: "daily" }))?.windows[0]
            ?.usedPercent,
          100,
        );
        assert.strictEqual(
          (yield* quota({ limit: null, limit_remaining: null, limit_reset: null }))?.noSpendCap,
          true,
        );
        assert.strictEqual(
          (yield* quota({ limit: 10, usage: 8 }))?.unavailable?.reason,
          "probeFailed",
        );
        const failed = yield* read(async () => new Response("private failure", { status: 401 }));
        assert.strictEqual(failed[1]?.limits.unavailable?.reason, "probeFailed");
        assert.notMatch(JSON.stringify(failed), /private/);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "does not send credentials of a custom endpoint, command, OAuth flow, override or balance-only key",
    () =>
      Effect.gen(function* () {
        const { read, update, agentDir } = yield* fixture();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        let calls = 0;
        const reject = async () => {
          calls++;
          return Response.json({});
        };
        yield* read(reject, "--api-key different-key");
        yield* update({
          openrouter: { type: "oauth", access: "private" },
          minimax: { type: "api_key", key: "!placeholder" },
        });
        yield* read(reject);
        yield* update({
          openrouter: auth.openrouter,
          minimax: { type: "api_key", key: "sk-api-test" },
        });
        yield* fs.writeFileString(
          path.join(agentDir, "models.json"),
          JSON.stringify({ providers: { openrouter: { baseUrl: "https://proxy.invalid" } } }),
        );
        const rows = yield* read(reject);
        assert.isTrue(rows.every((r) => r.limits.unavailable?.reason === "unsupported"));
        assert.strictEqual(calls, 0);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("cancels a stalled request and never guesses percentages from usage counters", () =>
    Effect.gen(function* () {
      const { read } = yield* fixture();
      const started = yield* Deferred.make<void>();
      const stalled = Promise.withResolvers<Response>();
      let cancelled = false;
      const pending = yield* read((url, init) => {
        if (String(url).includes("minimax"))
          return Promise.resolve(
            Response.json({
              model_remains: [
                {
                  model_name: "MiniMax-M3",
                  current_interval_usage_count: 10,
                  current_interval_total_count: 100,
                },
              ],
            }),
          );
        init?.signal?.addEventListener("abort", () => {
          cancelled = true;
          stalled.resolve(Response.json({}));
        });
        Deferred.doneUnsafe(started, Effect.void);
        return stalled.promise;
      }).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* TestClock.adjust("6 seconds");
      const rows = yield* Fiber.join(pending);
      assert.isTrue(cancelled);
      assert.strictEqual(rows[0]?.limits.unavailable?.reason, "unsupported");
      assert.strictEqual(rows[1]?.limits.unavailable?.reason, "probeFailed");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "discards a pending measurement on account replacement and recovers on explicit recheck",
    () =>
      Effect.gen(function* () {
        const { read, update } = yield* fixture({ openrouter: auth.openrouter });
        const response = () =>
          Response.json({ data: { limit: 100, limit_remaining: 64, limit_reset: "monthly" } });
        const started = yield* Deferred.make<void>();
        const next = Promise.withResolvers<Response>();
        const pending = yield* read(() => {
          Deferred.doneUnsafe(started, Effect.void);
          return next.promise;
        }).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* update({ openrouter: { type: "api_key", key: "sk-or-changed" } });
        next.resolve(response());
        const rows = yield* Fiber.join(pending);
        assert.strictEqual(rows[1]?.limits.unavailable?.reason, "probeFailed");
        assert.deepEqual(rows[1]?.limits.windows, []);
        const current = yield* read(async () => response());
        assert.strictEqual(current[1]?.limits.windows[0]?.usedPercent, 36);
        assert.strictEqual(current[1]?.limits.windows[0]?.resetsAt, "2027-01-01T00:00:00.000Z");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
