import type { ServerProvider } from "@exodus/contracts/host";
import { enumerateDays } from "@exodus/shared/usageFormat";
import type {
  AttributedUsageQueryResponse,
  ServerProviderQuota,
  ServerProviderUsageLimits,
  UsagePeriodBudgetSettings,
  UsagePeriodSet,
  UsageSummary,
  UsageWindowBudget,
} from "@exodus/contracts/execution";
import { BotId, type Bot } from "@exodus/contracts/protocol/identity";
import {
  aggregateAttributedUsage,
  summarizeUsageEntries,
  type AttributedUsageEntry,
  type AttributedUsageSummary,
} from "@exodus/shared/exodusUsageAttribution";

import { quotaProviderName } from "../providers/providerAuthModel";
import type {
  AutomationCeilingDraft,
  UsageBotBudgetDraft,
  UsageBreakdownRow,
  UsageBudgetReminder,
  UsagePeriodDraft,
  UsagePeriodSetDraft,
  UsageProviderQuota,
  UsageSettingsData,
  UsageWindowDays,
} from "../settingsTypes";
import {
  resolveUsageTotalsAndCompleteness,
  sumUsageBucketTokens,
  type UsageProjectionResult,
} from "./personaProfileAdapter";

export interface UsageAttributionState {
  readonly environmentId: string | null;
  readonly status: UsageSettingsData["attributionStatus"];
  readonly response: AttributedUsageQueryResponse | null;
}

export const EMPTY_USAGE_ATTRIBUTION: UsageAttributionState = {
  environmentId: null,
  status: "idle",
  response: null,
};
export const loadingUsageAttribution = (environmentId: string): UsageAttributionState => ({
  environmentId,
  status: "loading",
  response: null,
});
export const usageAttributionFromCommand = (
  environmentId: string,
  result:
    | { readonly _tag: "Success"; readonly value: AttributedUsageQueryResponse }
    | { readonly _tag: "Failure" },
): UsageAttributionState =>
  result._tag === "Success"
    ? { environmentId, status: "ready", response: result.value }
    : { environmentId, status: "unavailable", response: null };

export const botNamesFromProjection = (
  bots:
    | Readonly<Record<string, { readonly botId: string; readonly name: string }>>
    | null
    | undefined,
): ReadonlyMap<string, string> =>
  new Map(bots ? Object.values(bots).map((b) => [b.botId, b.name]) : []);
export const runBotIdsFromAttribution = (
  res: AttributedUsageQueryResponse | null | undefined,
): ReadonlyMap<string, string> => new Map((res?.entries ?? []).map((e) => [e.runId, e.botId]));

type Acc = {
  label: string;
  detail?: string;
  tokens: number;
  incomplete: boolean;
  costUsd: number;
  unpriced: boolean;
  records: number;
};

const addBucket = (
  map: Map<string, Acc>,
  key: string,
  meta: Pick<Acc, "label" | "detail">,
  tokens: number,
  incomplete: boolean,
  unpriced: boolean,
  b: UsageSummary["buckets"][number],
) => {
  const cur = map.get(key);
  const cost = unpriced ? 0 : b.costUsd;
  if (cur) {
    cur.tokens += tokens;
    cur.incomplete ||= incomplete;
    cur.costUsd += cost;
    cur.unpriced ||= unpriced;
    cur.records += b.records;
  } else map.set(key, { ...meta, tokens, incomplete, costUsd: cost, unpriced, records: b.records });
};

const byTokensDesc = (rows: readonly UsageBreakdownRow[]) =>
  [...rows].sort((l, r) => (r.tokens ?? -1) - (l.tokens ?? -1));
const toRows = (map: Map<string, Acc>): UsageBreakdownRow[] =>
  byTokensDesc(
    [...map.entries()].map(([id, r]) => ({
      id,
      label: r.label,
      ...(r.detail !== undefined ? { detail: r.detail } : {}),
      tokens: r.incomplete ? null : r.tokens,
      costUsd: r.incomplete || r.unpriced ? null : r.costUsd,
      records: r.records,
    })),
  );

function attributedTokens({ exactTotals: t }: AttributedUsageSummary) {
  return t === null
    ? null
    : t.inputTokens + t.cachedInputTokens + t.cacheCreationTokens + t.outputTokens;
}

function fromAttribution(
  id: string,
  label: string,
  sum: AttributedUsageSummary,
  detail?: string,
  workerAttempt?: boolean,
): UsageBreakdownRow {
  return {
    id,
    label,
    ...(detail ? { detail } : {}),
    tokens: attributedTokens(sum),
    costUsd: null,
    records: sum.completeness === "complete" ? sum.knownRunCount : null,
    completeness: sum.completeness,
    ...(workerAttempt ? { workerAttempt: true } : {}),
  };
}

function mapAttributionRows(
  attr: UsageAttributionState | undefined,
  botNames: ReadonlyMap<string, string> | undefined,
  bots: Readonly<Record<string, Bot>> | undefined,
) {
  if (!attr || attr.status !== "ready" || attr.response === null) return null;
  const proj = aggregateAttributedUsage(attr.response.entries);
  const window = attr.response.window;
  const days =
    window && proj.botEntries.every((entry) => entry.day !== undefined)
      ? enumerateDays(window.sinceDay, window.untilDay)
      : [];
  const nameOf = (botId: string) => botNames?.get(botId) ?? botId;
  const runs = new Map<string, AttributedUsageEntry[]>();
  const channels = new Map<string, Map<string, AttributedUsageEntry[]>>();
  const daily = new Map<string, Map<string, AttributedUsageEntry[]>>();
  for (const e of proj.botEntries) {
    const arr = runs.get(e.runId) ?? [];
    arr.push(e);
    runs.set(e.runId, arr);
    const perBot = channels.get(e.botId) ?? new Map<string, AttributedUsageEntry[]>();
    const perKind = perBot.get(e.bindingKind) ?? [];
    perKind.push(e);
    perBot.set(e.bindingKind, perKind);
    channels.set(e.botId, perBot);
    if (e.day) {
      const history = daily.get(e.botId) ?? new Map<string, AttributedUsageEntry[]>();
      const sameDay = history.get(e.day) ?? [];
      sameDay.push(e);
      history.set(e.day, sameDay);
      daily.set(e.botId, history);
    }
  }
  const messages = new Map(
    attr.response.mainMessageCounts?.map(({ botId, count }) => [String(botId), count]),
  );
  const botDetails = new Map(
    [...new Set([...channels.keys(), ...messages.keys()])].map((id) => {
      const bot = bots?.[id];
      const history = daily.get(id);
      const count = bot?.lifecycle === "active" ? messages.get(id) : undefined;
      return [
        id,
        {
          avatar: bot?.avatar ?? null,
          ...(history && days.length
            ? {
                daily: days.map((day) => {
                  const entries = history.get(day);
                  return {
                    day,
                    tokens: entries ? attributedTokens(summarizeUsageEntries(entries)) : 0,
                  };
                }),
              }
            : {}),
          name: bot?.name ?? nameOf(id),
          ...(count !== undefined && count > 0 ? { messages: count } : {}),
          channels: Array.from(channels.get(id) ?? [], ([kind, entries]) =>
            fromAttribution(kind, kind, summarizeUsageEntries(entries)),
          ),
        },
      ] as const;
    }),
  );
  return {
    botDetails,
    byBot: byTokensDesc(proj.byBot.map((g) => fromAttribution(g.botId, nameOf(g.botId), g))),
    byRun: byTokensDesc(
      [...runs.entries()].map(([id, es]) =>
        fromAttribution(id, id, summarizeUsageEntries(es), nameOf(es[0]?.botId ?? id)),
      ),
    ),
    byAttempt: byTokensDesc(
      proj.byAttempt.map((g) => {
        const es = proj.botEntries.filter(
          (e) => e.botId === g.botId && e.attemptId === g.attemptId,
        );
        return fromAttribution(
          `${g.botId}:${g.attemptId}`,
          g.attemptId,
          g,
          nameOf(g.botId),
          es.length > 0 && es.every((e) => e.bindingKind === "ephemeral_worker"),
        );
      }),
    ),
  };
}

type ProviderQuotaInput = ReadonlyArray<
  Pick<ServerProvider, "instanceId" | "displayName" | "driver" | "usageLimits" | "subProviders"> &
    Partial<Pick<ServerProvider, "enabled">>
>;

export type ProviderQuotaProbe =
  | { readonly status: "checking" | "failed" }
  | { readonly status: "ready"; readonly rows: readonly ServerProviderQuota[] };

/** In-memory identity only; raw provider auth and credentials never enter exports. */
export function providerQuotaScope(
  environmentId: string | null,
  providers: ReadonlyArray<
    Pick<ServerProvider, "instanceId" | "enabled" | "auth" | "checkedAt" | "subProviders">
  >,
) {
  return JSON.stringify([
    environmentId,
    providers.map((p) => [
      p.instanceId,
      p.enabled,
      p.auth.status,
      p.auth.profileId,
      p.auth.workspaceId,
      p.checkedAt,
      p.subProviders?.map((sub) => sub.name),
    ]),
  ]);
}

function quotaRows(
  id: string,
  label: string,
  limits: ServerProviderUsageLimits & Pick<ServerProviderQuota["limits"], "balances">,
): UsageProviderQuota[] {
  const common = { id, label, usedPercent: null, checkedAt: limits.checkedAt };
  if (limits.unavailable)
    return [
      {
        ...common,
        status: limits.unavailable.reason === "unsupported" ? "unsupported" : "unavailable",
        detail: limits.unavailable.message,
      },
    ];
  if (limits.balances?.length)
    return limits.balances.map((balance) => ({
      ...common,
      id: `${id}:${balance.currency}`,
      status: "measured",
      balance,
    }));
  if (!limits.windows.length)
    return [
      {
        ...common,
        status: limits.zeroSpendCap ? "zero-cap" : limits.noSpendCap ? "no-cap" : "unknown",
      },
    ];
  return limits.windows.map((w) => ({
    account: { id, name: label, period: w.label },
    id: `${id}:${w.id}`,
    label: `${label} · ${w.label}`,
    modelIds: w.modelIds,
    usedPercent: w.usedPercent,
    checkedAt: limits.checkedAt,
    ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}),
    status: "measured",
  }));
}

function mapQuotas(
  providers: ProviderQuotaInput | null | undefined,
  probe: ProviderQuotaProbe | undefined,
): readonly UsageProviderQuota[] {
  return (providers ?? []).flatMap((p): UsageProviderQuota[] => {
    if (p.enabled === false) return [];
    const label = p.displayName ?? p.driver;
    if (!probe && p.usageLimits) return quotaRows(p.instanceId, label, p.usageLimits);
    if (p.subProviders?.length) {
      return p.subProviders.flatMap(({ name }): UsageProviderQuota[] => {
        const id = JSON.stringify([p.instanceId, name]);
        const provider = quotaProviderName(name);
        const title =
          String(p.instanceId) !== p.driver
            ? `${p.displayName ?? p.instanceId} · ${provider}`
            : provider;
        if (probe?.status !== "ready") {
          return [
            {
              id,
              label: title,
              usedPercent: null,
              status: probe?.status === "failed" ? "unavailable" : "not-queried",
            },
          ];
        }
        const row = probe.rows.find((r) => r.instanceId === p.instanceId && r.providerId === name);
        return row
          ? quotaRows(id, title, row.limits)
          : [{ id, label: title, usedPercent: null, status: "unsupported" }];
      });
    }
    return [
      {
        id: p.instanceId,
        label,
        usedPercent: null,
        status:
          probe?.status === "failed"
            ? "unavailable"
            : probe?.status === "ready"
              ? "unsupported"
              : "not-queried",
      },
    ];
  });
}

export function mapUsageFromSummary(input: {
  readonly windowDays: UsageWindowDays;
  readonly usageSummary: UsageSummary | null | undefined;
  readonly usageResolution: UsageProjectionResult;
  readonly isLoading?: boolean | undefined;
  readonly byBot?: ReadonlyArray<UsageBreakdownRow> | undefined;
  readonly botAttributionAvailable?: boolean | undefined;
  readonly attribution?: UsageAttributionState | undefined;
  readonly botNames?: ReadonlyMap<string, string> | undefined;
  readonly bots?: Readonly<Record<string, Bot>>;
  readonly providers?: ProviderQuotaInput | null | undefined;
  readonly quotaProbe?: ProviderQuotaProbe | undefined;
}): UsageSettingsData {
  const { usageSummary: s, usageResolution: res } = input;
  const completeness = res.completeness;
  const complete = completeness === "complete";
  const attrRows = mapAttributionRows(input.attribution, input.botNames, input.bots);
  const pricing: UsageSettingsData["pricing"] = s
    ? {
        ...s.pricing,
        knownModels: s.pricing.status === "unavailable" ? null : s.pricing.knownModels,
      }
    : { status: "unknown", source: null, fetchedAt: null, knownModels: null };
  const [byModel, byProvider, byDay] = [
    new Map<string, Acc>(),
    new Map<string, Acc>(),
    new Map<string, { tokens: number; costUsd: number; wTok: boolean; wCost: boolean }>(),
  ];
  let totalCostUsd = 0,
    hasUnpriced = false,
    totalRecords = 0,
    totalSessions = 0;

  const parts = { input: 0, cached: 0, cacheWrite: 0, output: 0 };
  for (const b of s?.buckets ?? []) {
    parts.input += b.totals.uncachedInputTokens;
    parts.cached += b.totals.cachedInputTokens;
    parts.cacheWrite += b.totals.cacheCreationTokens;
    parts.output += b.totals.outputTokens;
    const tokens = sumUsageBucketTokens(b);
    const inc = !complete || (b.incompleteRecords ?? 0) > 0;
    const unp = b.unpricedRecords > 0 || b.costSource === "unpriced";
    totalRecords += b.records;
    totalSessions += b.sessions;
    if (unp) hasUnpriced = true;
    else totalCostUsd += b.costUsd;
    addBucket(
      byModel,
      `${b.provider}:${b.model}`,
      { label: b.model, detail: b.provider },
      tokens,
      inc,
      unp,
      b,
    );
    addBucket(byProvider, b.provider, { label: b.provider }, tokens, inc, unp, b);
    const d = byDay.get(b.day) ?? { tokens: 0, costUsd: 0, wTok: false, wCost: false };
    d.wTok ||= inc;
    d.tokens += inc ? 0 : tokens;
    d.wCost ||= inc || unp;
    d.costUsd += inc || unp ? 0 : b.costUsd;
    byDay.set(b.day, d);
  }

  return {
    windowDays: input.windowDays,
    completeness,
    totalTokens: s ? res.totalTokens : null,
    ...(s &&
    complete &&
    res.totalTokens === parts.input + parts.cached + parts.cacheWrite + parts.output &&
    !s.buckets.some((b) => b.incompleteRecords)
      ? { tokenParts: parts }
      : {}),
    estimatedCostUsd: s && complete && !hasUnpriced ? totalCostUsd : null,
    totalRecords: s && complete ? totalRecords : null,
    totalSessions: s && complete ? totalSessions : null,
    byModel: s ? toRows(byModel) : [],
    byProvider: s ? toRows(byProvider) : [],
    byBot: attrRows?.byBot ?? input.byBot ?? [],
    ...(attrRows ? { botDetails: attrRows.botDetails } : {}),
    byRun: attrRows?.byRun ?? [],
    byAttempt: attrRows?.byAttempt ?? [],
    trend: [...byDay.entries()]
      .sort(([l], [r]) => l.localeCompare(r))
      .map(([day, pt]) => ({
        id: day,
        label: day,
        tokens: pt.wTok ? null : pt.tokens,
        costUsd: pt.wCost ? null : pt.costUsd,
      })),
    providerQuotas: mapQuotas(input.providers, input.quotaProbe),
    checkingProviderQuotas: input.quotaProbe?.status === "checking",
    pricing,
    botAttributionAvailable: Boolean(attrRows || input.botAttributionAvailable),
    attributionStatus:
      input.attribution?.status ?? (input.botAttributionAvailable ? "ready" : "idle"),
    isLoading: input.isLoading,
  };
}

export const buildUsageExportJson = (u: UsageSettingsData) =>
  JSON.stringify(
    {
      windowDays: u.windowDays,
      completeness: u.completeness,
      totalTokens: u.totalTokens,
      estimatedCostUsd: u.estimatedCostUsd,
      byModel: u.byModel,
      byProvider: u.byProvider,
      byBot: u.byBot,
      byRun: u.byRun,
      byAttempt: u.byAttempt,
      trend: u.trend,
      providerQuotas: u.providerQuotas.filter((quota) => !quota.balance),
      pricing: u.pricing,
    },
    null,
    2,
  );

const csvCell = (v: string | number | null) =>
  v === null
    ? "unknown"
    : /[",\n\r]/u.test(String(v))
      ? `"${String(v).replaceAll('"', '""')}"`
      : String(v);

export function buildUsageExportCsv(u: UsageSettingsData): string {
  const lines = ["section,id,label,detail,tokens,costUsd,records,completeness"];
  const add = (cols: ReadonlyArray<string | number | null>) =>
    lines.push(cols.map(csvCell).join(","));
  for (const [sec, rows] of [
    ["model", u.byModel],
    ["provider", u.byProvider],
    ["bot", u.byBot],
    ["run", u.byRun],
    ["attempt", u.byAttempt],
  ] as const)
    for (const r of rows)
      add([
        sec,
        r.id,
        r.label,
        r.detail ?? "",
        r.tokens,
        r.costUsd,
        r.records,
        r.completeness ?? "",
      ]);
  for (const p of u.trend) add(["trend", p.id, p.label, "", p.tokens, p.costUsd, null, ""]);
  for (const q of u.providerQuotas)
    if (!q.balance)
      add([
        "quota",
        q.id,
        q.label,
        q.detail ?? q.status,
        "unknown",
        "unknown",
        q.status === "measured" ? q.usedPercent : null,
        q.status,
      ]);
  return lines.join("\n");
}

export function resolveEnvironmentUsageSelection(input: {
  readonly environmentId: string | null;
  readonly selectedEnvironments: ReadonlyArray<{
    readonly environmentId: string;
    readonly error: string | null;
    readonly canReadDiagnostics: boolean;
    readonly summary: Parameters<typeof resolveUsageTotalsAndCompleteness>[0]["usageSummary"];
  }>;
  readonly isPending: boolean;
  readonly isPartial: boolean;
}) {
  const active = input.environmentId
    ? (input.selectedEnvironments.find((e) => e.environmentId === input.environmentId) ?? null)
    : null;
  const usageSummary = active?.summary ?? null;
  const comp =
    active !== null && (active.error !== null || !active.canReadDiagnostics || input.isPending)
      ? ("unknown" as const)
      : input.isPartial
        ? ("partial" as const)
        : undefined;
  return {
    usageSummary,
    usageResolution: resolveUsageTotalsAndCompleteness({
      usageSummary,
      ...(comp !== undefined ? { usageCompleteness: comp } : {}),
    }),
  };
}

function parseCeiling(text: string, pattern: RegExp, whole: boolean) {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true as const, value: null };
  if (!pattern.test(trimmed)) return { ok: false as const };
  const value = Number(trimmed);
  return (whole ? Number.isSafeInteger(value) : Number.isFinite(value)) && value >= 0
    ? { ok: true as const, value }
    : { ok: false as const };
}
export const commitCostCeiling = (text: string) => parseCeiling(text, /^\d+(?:\.\d+)?$/u, false);

function commitWin(
  d: UsagePeriodDraft,
  prefix: string,
  fields: string[],
): UsageWindowBudget | null {
  const cost = commitCostCeiling(d.maxCostUnits);
  const tokens = parseCeiling(d.maxTokens, /^\d+$/u, true);
  if (!cost.ok) fields.push(`${prefix}.cost`);
  if (!tokens.ok) fields.push(`${prefix}.tokens`);
  if (!cost.ok || !tokens.ok || (cost.value === null && tokens.value === null)) return null;
  return {
    maxCostUnits: cost.value,
    maxTokens: tokens.value,
    enforcement: d.enforcement === "hard" ? "hard" : "soft",
  };
}

const commitSet = (
  d: UsagePeriodSetDraft,
  prefix: string,
  fields: string[],
): UsagePeriodSet | null => {
  const day = commitWin(d.day, `${prefix}.day`, fields);
  const week = commitWin(d.week, `${prefix}.week`, fields);
  const month = commitWin(d.month, `${prefix}.month`, fields);
  return day === null && week === null && month === null ? null : { day, week, month };
};

export function commitUsagePeriodBudgets(input: {
  readonly global: UsagePeriodSetDraft;
  readonly bots: readonly Pick<UsageBotBudgetDraft, "botId" | "periods">[];
}):
  | { readonly ok: true; readonly value: UsagePeriodBudgetSettings }
  | { readonly ok: false; readonly fields: readonly string[] } {
  const fields: string[] = [];
  const global = commitSet(input.global, "global", fields) ?? {
    day: null,
    week: null,
    month: null,
  };
  const byBotEntries: Array<[BotId, UsagePeriodSet | null]> = [];
  for (const bot of input.bots) {
    const id = bot.botId.trim();
    if (!id) fields.push("bot");
    else byBotEntries.push([BotId.make(id), commitSet(bot.periods, `bot.${id}`, fields)]);
  }
  return fields.length > 0
    ? { ok: false, fields }
    : { ok: true, value: { global, byBot: Object.fromEntries(byBotEntries) } };
}

const BUDGET_STOPS = new Map<
  string,
  readonly [UsageBudgetReminder["kind"], UsageBudgetReminder["limit"]]
>([
  ["Recorded usage has an unknown cost, so the limit cannot be confirmed", ["unknown", "cost"]],
  [
    "Recorded usage has an unknown token total, so the limit cannot be confirmed",
    ["unknown", "tokens"],
  ],
  ["The configured cost limit is exhausted", ["exceeded", "cost"]],
  ["The configured token limit is exhausted", ["exceeded", "tokens"]],
  ["Usage budget settings could not be confirmed, so the task cannot start", ["unknown", "cost"]],
  ["The usage ledger is unavailable, so the cost limit cannot be confirmed", ["unknown", "cost"]],
  ["Usage could not be confirmed from recorded runs", ["unknown", "cost"]],
  ["The configured cost window cannot be confirmed", ["unknown", "cost"]],
]);

/** Server stop reasons only. A cadence quota is not a cost reminder, and no reason invents a spent total of 0. */
export function budgetStopReminders(
  deliveries: ReadonlyArray<{
    readonly id: string;
    readonly status: string;
    readonly reason: string | null;
    readonly updatedAt: string;
    readonly grantId: string | null;
  }>,
): readonly UsageBudgetReminder[] {
  return deliveries
    .flatMap((d) => {
      const stop =
        d.status === "suppressed_quota" && d.reason !== null
          ? BUDGET_STOPS.get(d.reason)
          : undefined;
      return stop
        ? [
            {
              updatedAt: d.updatedAt,
              reminder: {
                id: d.id,
                scope: "automation" as const,
                period: "sliding" as const,
                kind: stop[0],
                limit: stop[1],
                ceiling: null,
                measured: null,
                detail: d.grantId ? `${d.grantId}: ${d.reason}` : d.reason!,
              },
            },
          ]
        : [];
    })
    .sort((l, r) => r.updatedAt.localeCompare(l.updatedAt))
    .slice(0, 8)
    .map((e) => e.reminder);
}

/** Keep a row the user already changed. New ids take the host snapshot. */
export const mergeBotBudgetDrafts = (
  cur: readonly UsageBotBudgetDraft[],
  next: readonly UsageBotBudgetDraft[],
): readonly UsageBotBudgetDraft[] => {
  const edited = new Map(cur.map((b) => [b.botId, b]));
  return next.map((b) =>
    edited.has(b.botId) ? { ...b, periods: edited.get(b.botId)!.periods } : b,
  );
};

export const mergeAutomationDrafts = (
  cur: readonly AutomationCeilingDraft[],
  next: readonly AutomationCeilingDraft[],
): readonly AutomationCeilingDraft[] => {
  const edited = new Map(cur.map((g) => [g.grantId, g]));
  return next.map((g) => {
    const prev = edited.get(g.grantId);
    return prev === undefined || prev.maxCostUnits === prev.baseline
      ? g
      : { ...g, maxCostUnits: prev.maxCostUnits, baseline: prev.baseline, revision: prev.revision };
  });
};
