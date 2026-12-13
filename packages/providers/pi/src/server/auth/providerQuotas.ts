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
const percentage = Schema.optional(
  Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
);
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

function miniMaxLimits(value: unknown, now: number, models: ServerProvider["models"]): Reading {
  const result = decodePlan(value);
  if (Option.isNone(result)) return failed;
  const windows: ServerProviderUsageWindow[] = [];
  const scope = models.filter((m) => m.subProvider === "minimax").map((m) => m.slug);
  for (const m of result.value.model_remains) {
    const pattern = "minimax/" + m.model_name;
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
      const duration = weekly
        ? "7d"
        : minutes
          ? minutes % 60 === 0
            ? `${minutes / 60}h`
            : `${minutes}m`
          : "";
      const boost =
        weekly && m.weekly_boost_permille && m.weekly_boost_permille > 1000
          ? ` ×${m.weekly_boost_permille / 1000}`
          : "";
      const id = `${pattern}:${weekly ? "week" : "interval"}`;
      if (windows.some((w) => w.id === id)) return failed;
      windows.push({
        id,
        label: duration ? `${m.model_name} · ${duration}${boost}` : m.model_name,
        providerIds: ["minimax"],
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

const readSources = Effect.fn("PiQuotas.readSources")(function* (agentDir: string) {
  const [auth, custom] = yield* Effect.all([
    readPiAuthFile(agentDir),
    readPiModelsProviderIds(agentDir),
  ]);
  const sources = new Map<string, string>();
  for (const id of ["minimax", "openrouter"]) {
    const entry = auth[id];
    // Do not evaluate Pi's command/environment references, follow a custom
    // endpoint, or repurpose OAuth tokens or pay-as-you-go balance keys.
    if (custom.has(id) || entry?.type !== "api_key" || typeof entry.key !== "string") continue;
    const key = entry.key;
    if (!/^sk-[A-Za-z0-9_.-]+$/.test(key) || key.startsWith("sk-api-")) continue;
    if ((id === "openrouter") !== key.startsWith("sk-or-")) continue;
    sources.set(id, key);
  }
  return sources;
});

const readAllowance = Effect.fn("PiQuotas.readAllowance")(function* (
  providerId: string,
  key: string,
  models: ServerProvider["models"],
) {
  const url =
    providerId === "minimax"
      ? "https://api.minimax.io/v1/token_plan/remains"
      : "https://openrouter.ai/api/v1/key";
  const response = yield* HttpClient.get(url, {
    headers: { authorization: `Bearer ${key}` },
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
  return providerId === "minimax"
    ? miniMaxLimits(response, now, models)
    : openRouterLimit(response, now);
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
    override || !ids.some((id) => id === "openrouter" || id === "minimax")
      ? Effect.succeed(new Map<string, string>())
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
      ...(current?.get(providerId) === sources?.get(providerId) ? (rows[i] ?? failed) : failed),
    },
  }));
});
