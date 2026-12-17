import type { ServerProviderQuota, ServerProviderUsageWindow } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { resolvePiLaunchArgs } from "../protocol/mcpInjection.ts";
import { readPiAuthFile, readPiModelsProviderIds } from "./authStorage.ts";

const failed = { windows: [], unavailable: { reason: "probeFailed" } } as const;
const unsupported = { windows: [], unavailable: { reason: "unsupported" } } as const;
type Reading = Omit<ServerProviderQuota["limits"], "checkedAt">;

// https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key
const decodeKeyLimit = Schema.decodeUnknownOption(
  Schema.Struct({
    data: Schema.Struct({
      limit: Schema.NullOr(Schema.Finite),
      limit_remaining: Schema.NullOr(Schema.Finite),
      limit_reset: Schema.NullOr(Schema.Literals(["daily", "weekly", "monthly"])),
    }),
  }),
);

function openRouterLimit(value: unknown, now: number): Reading {
  const result = decodeKeyLimit(value);
  if (Option.isNone(result)) return failed;
  const { limit, limit_remaining: remaining, limit_reset: period } = result.value.data;
  if (limit === null) return { windows: [], noSpendCap: true };
  if (limit === 0) return { windows: [], zeroSpendCap: true };
  if (limit < 0 || remaining === null || remaining > limit) return failed;
  // OpenRouter's daily, Monday-weekly and monthly key caps reset at UTC midnight.
  const reset = DateTime.makeUnsafe(now).pipe(
    DateTime.startOf(period === "monthly" ? "month" : period === "weekly" ? "week" : "day", {
      weekStartsOn: 1,
    }),
    DateTime.add(
      period === "monthly" ? { months: 1 } : period === "weekly" ? { weeks: 1 } : { days: 1 },
    ),
    DateTime.formatIso,
  );
  return {
    windows: [
      {
        id: "openrouter:key",
        kind: period === "daily" || period === null ? "other" : period,
        label: period ? `API key · ${period}` : "API key",
        providerIds: ["openrouter"],
        usedPercent: 100 - (Math.max(0, remaining) / limit) * 100,
        ...(period ? { resetsAt: reset } : {}),
      },
    ],
  };
}

// https://github.com/MiniMax-AI/cli/blob/95de8fee916b1f1ae1d96069b31b9d7be05ed391/src/types/api.ts#L415-L438
// MiniMax-AI/cli QuotaModelRemain. *_usage_count has changed
// direction between releases; only explicit remaining percentages are unambiguous.
const percent = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 }));
const percentage = Schema.optional(percent);
function windowLabel(minutes: number) {
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}
const status = Schema.optional(Schema.Literals([1, 2, 3]));
const decodePlan = Schema.decodeUnknownOption(
  Schema.Struct({
    base_resp: Schema.optional(Schema.Struct({ status_code: Schema.Literal(0) })),
    model_remains: Schema.Array(
      Schema.Struct({
        model_name: Schema.NonEmptyString,
        start_time: Schema.optional(Schema.Finite),
        end_time: Schema.optional(Schema.Finite),
        weekly_start_time: Schema.optional(Schema.Finite),
        weekly_end_time: Schema.optional(Schema.Finite),
        current_interval_remaining_percent: percentage,
        current_weekly_remaining_percent: percentage,
        current_interval_status: status,
        current_weekly_status: status,
        weekly_boost_permille: Schema.optional(Schema.Finite),
      }),
    ),
  }),
);

function miniMaxLimits(
  value: unknown,
  now: number,
  models: ServerProvider["models"],
  providerId: string,
): Reading {
  const result = decodePlan(value);
  if (Option.isNone(result)) return failed;
  const windows: ServerProviderUsageWindow[] = [];
  const scope = models.filter((m) => m.subProvider === providerId).map((m) => m.slug);
  for (const m of result.value.model_remains) {
    const pattern = providerId + "/" + m.model_name;
    const modelIds = scope.filter((id) =>
      pattern.endsWith("*") ? id.startsWith(pattern.slice(0, -1)) : id === pattern,
    );
    if (!modelIds.length) continue;
    for (const weekly of [false, true]) {
      const start = weekly ? m.weekly_start_time : m.start_time;
      const end = weekly ? m.weekly_end_time : m.end_time;
      const state = weekly ? m.current_weekly_status : m.current_interval_status;
      const remaining = weekly
        ? m.current_weekly_remaining_percent
        : m.current_interval_remaining_percent;
      if (state === 3 || (remaining === undefined && state !== 2)) continue;
      if (state === 2 && remaining !== undefined && remaining !== 0) return failed;
      if (end !== undefined && (end <= now || Option.isNone(DateTime.make(end)))) return failed;
      if (start !== undefined && (start < 0 || start > now || (end !== undefined && start >= end)))
        return failed;
      const minutes =
        start !== undefined && end !== undefined ? Math.round((end - start) / 60000) : undefined;
      const duration = weekly ? "7d" : minutes ? windowLabel(minutes) : "";
      const boost =
        weekly && m.weekly_boost_permille && m.weekly_boost_permille > 1000
          ? ` ×${m.weekly_boost_permille / 1000}`
          : "";
      const id = `${pattern}:${weekly ? "week" : "interval"}`;
      if (windows.some((w) => w.id === id)) return failed;
      windows.push({
        id,
        label: duration ? `${m.model_name} · ${duration}${boost}` : m.model_name,
        providerIds: [providerId],
        modelIds,
        kind: weekly ? "weekly" : "session",
        usedPercent: 100 - (remaining ?? 0),
        ...(minutes ? { windowDurationMins: minutes } : {}),
        ...(end !== undefined ? { resetsAt: DateTime.formatIso(DateTime.makeUnsafe(end)) } : {}),
      });
    }
  }
  return windows.length ? { windows } : unsupported;
}

const endpoints = new Map([
  ["openrouter", "https://openrouter.ai/api/v1/key"],
  ["minimax", "https://api.minimax.io/v1/token_plan/remains"],
  ["minimax-cn", "https://api.minimaxi.com/v1/token_plan/remains"],
  ["openai-codex", "https://chatgpt.com/backend-api/wham/usage"],
  ["kimi-coding", "https://api.kimi.com/coding/v1/usages"],
  ["opencode-go", "https://opencode.ai/inference/go/v1/usage"],
  ["mistral", "https://api.mistral.ai/v1/billing/budget"],
  ["zai", "https://api.z.ai/api/monitor/usage/quota/limit"],
  ["zai-coding-cn", "https://open.bigmodel.cn/api/monitor/usage/quota/limit"],
  ["moonshotai", "https://api.moonshot.ai/v1/users/me/balance"],
  ["moonshotai-cn", "https://api.moonshot.cn/v1/users/me/balance"],
  ["deepseek", "https://api.deepseek.com/user/balance"],
]);

const resetTime = Schema.String.check(
  Schema.makeFilter((s) => /^\d{4}-\d{2}-\d{2}T/.test(s) && Number.isFinite(Date.parse(s))),
);
// https://opencode.ai/docs/console/go/#usage
const goMeter = Schema.Struct({ percent, resetsAt: resetTime });
const decodeGo = Schema.decodeUnknownOption(
  Schema.Struct({
    usage: Schema.Struct({ rolling: goMeter, weekly: goMeter, monthly: goMeter }),
  }),
);
// https://docs.mistral.ai/api/endpoint/beta/billing — requires see_org_inference_usage.
const budget = Schema.Struct({
  initial_budget: Schema.Finite,
  usage_percentage: percent,
  reset_at: resetTime,
});
const decodeMistral = Schema.decodeUnknownOption(
  Schema.Struct({ api_budget: budget, vibe_budget: budget }),
);
// MoonshotAI/kimi-cli, ui/shell/usage.py. Use explicit counts, never infer zero from absent data.
const count = Schema.Union([Schema.Int, Schema.NumberFromString]).check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);
const kimiMeter = Schema.Struct({
  limit: count,
  used: Schema.optional(count),
  remaining: Schema.optional(count),
  resetTime: Schema.optional(resetTime),
});
const decodeKimi = Schema.decodeUnknownOption(
  Schema.Struct({
    usage: Schema.optional(kimiMeter),
    limits: Schema.optional(
      Schema.Array(
        Schema.Struct({
          window: Schema.Struct({ duration: count, timeUnit: Schema.String }),
          detail: kimiMeter,
        }),
      ),
    ),
  }),
);
const codexWindow = Schema.optional(
  Schema.NullOr(
    Schema.Struct({
      used_percent: percent,
      limit_window_seconds: Schema.Int.check(Schema.isGreaterThan(0)),
      reset_at: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 253402300799 })),
    }),
  ),
);
// OpenAI Codex backend-client, client/rate_limit_resets.rs. Durations vary by plan.
const decodeCodex = Schema.decodeUnknownOption(
  Schema.Struct({
    rate_limit: Schema.Struct({ primary_window: codexWindow, secondary_window: codexWindow }),
  }),
);
const decodeGlm = Schema.decodeUnknownOption(
  Schema.Struct({
    success: Schema.Literal(true),
    data: Schema.Struct({
      limits: Schema.Array(
        Schema.Struct({
          type: Schema.String,
          unit: Schema.Int,
          number: Schema.optional(Schema.Int),
          percentage: percent,
          nextResetTime: Schema.optional(
            Schema.NullOr(
              Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 253402300799999 })),
            ),
          ),
        }),
      ),
    }),
  }),
);
const decodeDeepSeek = Schema.decodeUnknownOption(
  Schema.Struct({
    balance_infos: Schema.Array(
      Schema.Struct({
        currency: Schema.Literals(["CNY", "USD"]),
        total_balance: Schema.NumberFromString.check(Schema.isFinite()),
      }),
    ),
  }),
);
const decodeMoonshot = Schema.decodeUnknownOption(
  Schema.Struct({
    data: Schema.Struct({ available_balance: Schema.Finite }),
  }),
);

function kimiLimits(value: unknown): Reading {
  const windows: ServerProviderUsageWindow[] = [];
  const result = decodeKimi(value);
  if (Option.isNone(result)) return failed;
  const { usage, limits } = result.value;
  const meters = new Map<number, typeof kimiMeter.Type>();
  for (const { window, detail } of limits ?? []) {
    if (window.timeUnit !== "TIME_UNIT_MINUTE" || !window.duration) continue;
    meters.set(window.duration, detail);
  }
  if (usage) meters.set(10080, usage);
  for (const [minutes, meter] of meters) {
    const { limit, remaining, resetTime } = meter;
    const used = meter.used ?? (remaining === undefined ? undefined : limit - remaining);
    if (
      !limit ||
      used === undefined ||
      used < 0 ||
      used > limit ||
      (remaining !== undefined && used + remaining !== limit)
    )
      return failed;
    windows.push({
      id: windowLabel(minutes),
      label: windowLabel(minutes),
      kind: minutes === 10080 ? "weekly" : "session",
      providerIds: ["kimi-coding"],
      windowDurationMins: minutes,
      usedPercent: (used / limit) * 100,
      ...(resetTime ? { resetsAt: resetTime } : {}),
    });
  }
  return windows.length ? { windows } : unsupported;
}

function readQuotaResponse(
  providerId: string,
  value: unknown,
  now: number,
  models: ServerProvider["models"],
): Reading {
  if (providerId === "minimax" || providerId === "minimax-cn")
    return miniMaxLimits(value, now, models, providerId);
  if (providerId === "openrouter") return openRouterLimit(value, now);
  if (providerId === "kimi-coding") return kimiLimits(value);
  if (providerId === "deepseek") {
    const result = decodeDeepSeek(value);
    if (Option.isNone(result) || !result.value.balance_infos.length) return failed;
    return {
      windows: [],
      balances: result.value.balance_infos.map(({ currency, total_balance }) => ({
        currency,
        amount: total_balance,
      })),
    };
  }
  if (providerId === "moonshotai" || providerId === "moonshotai-cn") {
    const result = decodeMoonshot(value);
    if (Option.isNone(result)) return failed;
    return {
      windows: [],
      balances: [
        {
          currency: providerId === "moonshotai" ? "USD" : "CNY",
          amount: result.value.data.available_balance,
        },
      ],
    };
  }
  const windows: ServerProviderUsageWindow[] = [];
  if (providerId === "mistral") {
    const result = decodeMistral(value);
    if (Option.isNone(result)) return failed;
    for (const [key, label] of [
      ["api_budget", "API"],
      ["vibe_budget", "Vibe"],
    ] as const) {
      const meter = result.value[key];
      if (meter.initial_budget <= 0) continue;
      windows.push({
        id: key,
        label,
        kind: "other",
        providerIds: [providerId],
        usedPercent: meter.usage_percentage,
        resetsAt: meter.reset_at,
      });
    }
  } else if (providerId === "opencode-go") {
    const result = decodeGo(value);
    if (Option.isNone(result)) return failed;
    for (const [key, label, kind] of [
      ["rolling", "5h", "session"],
      ["weekly", "7d", "weekly"],
      ["monthly", "1mo", "monthly"],
    ] as const) {
      const meter = result.value.usage[key];
      windows.push({
        id: key,
        label,
        kind,
        providerIds: [providerId],
        usedPercent: meter.percent,
        resetsAt: meter.resetsAt,
      });
    }
  } else if (providerId === "openai-codex") {
    const result = decodeCodex(value);
    if (Option.isNone(result)) return failed;
    for (const key of ["primary_window", "secondary_window"] as const) {
      const w = result.value.rate_limit[key];
      if (!w) continue;
      const minutes = w.limit_window_seconds / 60;
      if (!Number.isInteger(minutes)) return failed;
      windows.push({
        id: key,
        providerIds: [providerId],
        kind: minutes === 10080 ? "weekly" : "session",
        label: windowLabel(minutes),
        windowDurationMins: minutes,
        usedPercent: w.used_percent,
        resetsAt: DateTime.formatIso(DateTime.makeUnsafe(w.reset_at * 1000)),
      });
    }
  } else if (providerId === "zai" || providerId === "zai-coding-cn") {
    // zai-org/ZCode docs/coding-plan-quota-remaining-api.md
    const result = decodeGlm(value);
    if (Option.isNone(result)) return failed;
    for (const w of result.value.data.limits) {
      const label =
        w.type === "TOKENS_LIMIT" && w.unit === 3 && w.number === 5
          ? "5h"
          : w.type === "TOKENS_LIMIT" && w.unit === 6
            ? "7d"
            : w.type === "TIME_LIMIT" && w.unit === 5 && w.number === 1
              ? "MCP"
              : null;
      if (!label) continue;
      if (windows.some((win) => win.id === label)) return failed;
      windows.push({
        id: label,
        label,
        providerIds: [providerId],
        kind: label === "5h" ? "session" : label === "7d" ? "weekly" : "monthly",
        usedPercent: w.percentage,
        ...(w.nextResetTime && w.nextResetTime > now
          ? { resetsAt: DateTime.formatIso(DateTime.makeUnsafe(w.nextResetTime)) }
          : {}),
      });
    }
  }
  return windows.length ? { windows } : unsupported;
}

type QuotaSource = { key: string; account?: string };
const readSources = Effect.fn("PiQuotas.readSources")(function* (agentDir: string) {
  const [auth, custom] = yield* Effect.all([
    readPiAuthFile(agentDir),
    readPiModelsProviderIds(agentDir),
  ]);
  const sources = new Map<string, QuotaSource>();
  const now = yield* Clock.currentTimeMillis;
  for (const id of endpoints.keys()) {
    const entry = auth[id];
    if (custom.has(id)) continue;
    if (id === "openai-codex") {
      if (
        entry?.type === "oauth" &&
        typeof entry.access === "string" &&
        /^[\w.-]+$/.test(entry.access) &&
        typeof entry.accountId === "string" &&
        /^[\w-]+$/.test(entry.accountId) &&
        typeof entry.expires === "number" &&
        entry.expires > now
      ) {
        sources.set(id, { key: entry.access, account: entry.accountId });
      }
      continue;
    }
    // Never evaluate command or environment references. Keep each key on its own fixed origin.
    if (entry?.type !== "api_key" || typeof entry.key !== "string") continue;
    const key = entry.key;
    if (id === "mistral") {
      if (/^[a-zA-Z0-9]{32}$/.test(key)) sources.set(id, { key });
      continue;
    }
    if (id === "zai" || id === "zai-coding-cn") {
      if (/^[\w-]+\.[\w-]+$/.test(key)) sources.set(id, { key });
      continue;
    }
    if (!/^sk-[A-Za-z0-9_.-]+$/.test(key) || key.startsWith("sk-api-")) continue;
    if ((id === "openrouter") !== key.startsWith("sk-or-")) continue;
    sources.set(id, { key });
  }
  return sources;
});

const readAllowance = Effect.fn("PiQuotas.readAllowance")(function* (
  providerId: string,
  { key, account }: QuotaSource,
  models: ServerProvider["models"],
) {
  const url = endpoints.get(providerId);
  if (!url) return unsupported;
  const response = yield* HttpClient.get(url, {
    headers: {
      authorization: providerId === "zai" || providerId === "zai-coding-cn" ? key : `Bearer ${key}`,
      "user-agent": "Exodus/1.0",
      ...(account ? { "chatgpt-account-id": account } : {}),
    },
  }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((res) => res.json),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error", cache: "no-store" }),
    Effect.withTracerEnabled(false),
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => undefined),
  );
  const now = yield* Clock.currentTimeMillis;
  return readQuotaResponse(providerId, response, now, models);
});

export const readPiProviderQuotas = Effect.fn("PiQuotas.read")(function* (
  agentDir: string,
  catalog: Pick<ServerProvider, "instanceId" | "enabled" | "models" | "subProviders">,
  launchArgs: string,
) {
  const ids = catalog.subProviders?.map((p) => p.name) ?? [];
  if (!catalog.enabled || !ids.length) return [];
  const args = resolvePiLaunchArgs(launchArgs);
  const override =
    !args.ok || args.args.some((a) => a === "--api-key" || a.startsWith("--api-key="));
  const getSources =
    override || !ids.some((id) => endpoints.has(id))
      ? Effect.succeed(new Map<string, QuotaSource>())
      : readSources(agentDir).pipe(Effect.orElseSucceed(() => undefined));
  const sources = yield* getSources;
  const rows = yield* Effect.forEach(
    ids,
    (id) => {
      const key = sources?.get(id);
      return key
        ? readAllowance(id, key, catalog.models)
        : Effect.succeed(sources ? unsupported : failed);
    },
    { concurrency: 2 },
  );
  // Never publish an old account's result when a sign-in changed during the request.
  const current = sources?.size ? yield* getSources : sources;
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  return ids.map((providerId, i): ServerProviderQuota => ({
    instanceId: catalog.instanceId,
    providerId,
    limits: {
      checkedAt,
      ...(current?.get(providerId)?.key === sources?.get(providerId)?.key &&
      current?.get(providerId)?.account === sources?.get(providerId)?.account
        ? (rows[i] ?? failed)
        : failed),
    },
  }));
});
