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
  const read = (fetcher: typeof fetch, launchArgs = "", providers = catalog) =>
    readPiProviderQuotas(agentDir, providers, launchArgs).pipe(
      Effect.provideService(FetchHttpClient.Fetch, fetcher),
    );
  return { read, update, agentDir };
});
describe("explicit provider quota diagnostics", () => {
  it.effect("reads plan windows and regional balances only on the matching Pi origin", () =>
    Effect.gen(function* () {
      const ids = [
        "openai-codex",
        "zai",
        "zai-coding-cn",
        "moonshotai",
        "moonshotai-cn",
        "deepseek",
        "minimax-cn",
        "kimi-coding",
        "opencode-go",
        "mistral",
      ];
      const oauth = {
        type: "oauth",
        access: "fixture.token",
        accountId: "fixture-account",
        expires: at + 60000,
      };
      const { read, update } = yield* fixture({
        ...Object.fromEntries(
          ids.map((id) => [
            id,
            { type: "api_key", key: id.startsWith("zai") ? id + ".fixture" : "sk-" + id },
          ]),
        ),
        "openai-codex": oauth,
        mistral: { type: "api_key", key: "Test".repeat(8) },
      });
      const providers = {
        ...catalog,
        subProviders: ids.map((name) => ({ name })),
        models: [
          { ...catalog.models[0]!, slug: "minimax-cn/MiniMax-M3", subProvider: "minimax-cn" },
        ],
      };
      const calls = new Map<string, Headers>();
      const rows = yield* read(
        async (url, init) => {
          const host = new URL(String(url)).hostname;
          calls.set(host, new Headers(init?.headers));
          if (String(url) === "https://api.mistral.ai/v1/billing/budget") {
            const reset_at = "2027-01-01T00:00:00Z";
            return Response.json({
              api_budget: { initial_budget: 300, usage_percentage: 42.5, reset_at },
              vibe_budget: { initial_budget: 0, usage_percentage: 0, reset_at },
            });
          }
          if (String(url) === "https://api.kimi.com/coding/v1/usages")
            return Response.json({
              usage: { limit: "200", remaining: "50" },
              limits: [
                {
                  window: { timeUnit: "TIME_UNIT_MINUTE", duration: 300 },
                  detail: { limit: "100", used: "63", resetTime: "2026-12-13T11:30:00Z" },
                },
              ],
              usages: { limit_5h: { used_ratio: 0 } },
            });
          if (String(url) === "https://opencode.ai/inference/go/v1/usage") {
            const resetsAt = "2026-12-13T11:30:00Z";
            return Response.json({
              usage: {
                rolling: { percent: 0, resetsAt },
                weekly: { percent: 100, resetsAt },
                monthly: { percent: 74, resetsAt },
              },
            });
          }
          if (host === "chatgpt.com")
            return Response.json({
              rate_limit: {
                primary_window: {
                  used_percent: 35,
                  limit_window_seconds: 18000,
                  reset_at: at / 1000 + 120,
                },
                secondary_window: {
                  used_percent: 0,
                  limit_window_seconds: 604800,
                  reset_at: at / 1000 + 3600,
                },
              },
            });
          if (host === "api.z.ai" || host === "open.bigmodel.cn")
            return Response.json({
              success: true,
              data: {
                limits: [
                  { unit: 3, number: 5, type: "TOKENS_LIMIT", percentage: 18 },
                  { unit: 6, type: "TOKENS_LIMIT", percentage: 81 },
                  { unit: 5, number: 1, type: "TIME_LIMIT", percentage: 50 },
                ],
              },
            });
          if (host === "api.minimaxi.com")
            return Response.json({
              model_remains: [
                {
                  model_name: "MiniMax-M3",
                  current_interval_remaining_percent: 72,
                  start_time: at,
                  end_time: at + 18000000,
                  current_interval_status: 1,
                },
              ],
            });
          if (host === "api.deepseek.com")
            return Response.json({ balance_infos: [{ currency: "CNY", total_balance: "0.00" }] });
          return Response.json({ data: { available_balance: 12.5 } });
        },
        "",
        providers,
      );
      const verified = yield* decodeRows(yield* encodeRows(rows));
      assert.strictEqual(calls.get("chatgpt.com")?.get("chatgpt-account-id"), "fixture-account");
      assert.strictEqual(calls.get("api.z.ai")?.get("authorization"), "zai.fixture");
      assert.strictEqual(
        calls.get("open.bigmodel.cn")?.get("authorization"),
        "zai-coding-cn.fixture",
      );
      assert.strictEqual(
        calls.get("api.moonshot.cn")?.get("authorization"),
        "Bearer sk-moonshotai-cn",
      );
      assert.strictEqual(
        calls.get("api.moonshot.ai")?.get("authorization"),
        "Bearer sk-moonshotai",
      );
      assert.deepStrictEqual(
        verified[0]?.limits.windows.map((w) => w.label),
        ["5h", "7d"],
      );
      assert.deepStrictEqual(
        verified[1]?.limits.windows.map((w) => w.usedPercent),
        [18, 81, 50],
      );
      assert.deepStrictEqual(
        verified[2]?.limits.windows.map((w) => w.label),
        ["5h", "7d", "MCP"],
      );
      assert.deepStrictEqual(
        verified.slice(3, 6).map((r) => r.limits.balances?.[0]),
        [
          { amount: 12.5, currency: "USD" },
          { amount: 12.5, currency: "CNY" },
          { amount: 0, currency: "CNY" },
        ],
      );
      assert.strictEqual(verified[6]?.limits.windows[0]?.usedPercent, 28);
      assert.deepStrictEqual(
        verified[7]?.limits.windows.map((w) => [w.label, w.usedPercent]),
        [
          ["5h", 63],
          ["7d", 75],
        ],
      );
      assert.deepStrictEqual(
        verified[8]?.limits.windows.map((w) => [w.label, w.usedPercent]),
        [
          ["5h", 0],
          ["7d", 100],
          ["1mo", 74],
        ],
      );
      assert.strictEqual(calls.size, ids.length);
      assert.deepStrictEqual(
        verified[9]?.limits.windows.map((w) => [w.label, w.usedPercent]),
        [["API", 42.5]],
      );
      assert.isFalse(JSON.stringify(verified).includes("fixture"));
      const weekly = yield* read(
        async () =>
          Response.json({
            plan_type: "pro",
            rate_limit: {
              primary_window: {
                used_percent: 60,
                limit_window_seconds: 604800,
                reset_at: at / 1000 + 3600,
              },
              secondary_window: null,
            },
          }),
        "",
        { ...providers, subProviders: [{ name: "openai-codex" }] },
      );
      assert.deepStrictEqual(
        weekly[0]?.limits.windows.map((w) => w.label),
        ["7d"],
      );
      const invalid = yield* read(
        async () =>
          Response.json({
            usage: { limit: "100" },
            rate_limit: { primary_window: { used_percent: 101 } },
            balance_infos: [{ currency: "USD", total_balance: "missing" }],
          }),
        "",
        providers,
      );
      assert.isTrue(invalid.every((row) => row.limits.unavailable?.reason === "probeFailed"));
      yield* update({
        "openai-codex": { ...oauth, expires: at },
        deepseek: { type: "api_key", key: "DEEPSEEK_API_KEY" },
      });
      const attempted: string[] = [];
      const blocked = yield* read(
        async (url) => {
          attempted.push(String(url));
          return Response.json({});
        },
        "",
        providers,
      );
      assert.deepStrictEqual(attempted, []);
      assert.isTrue(blocked.every((row) => row.limits.unavailable?.reason === "unsupported"));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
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
