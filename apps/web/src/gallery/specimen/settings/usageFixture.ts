import { BotId } from "@exodus/contracts/protocol/identity";
import { periodSetDraft, type UsageSettingsData } from "~/domains/settings/settingsTypes";
import type { SpecimenContext } from "../specimenData";
import { sampleTokensPerTurn } from "./settingsData";

// Illustrative prices and limits only. Split each sample day into whole turns so totals agree.
const google = "Google";
const models = [
  { model: "GPT-5.4", provider: "OpenAI", cents: 8 },
  { model: "Claude Sonnet 4.6", provider: "Anthropic", cents: 6 },
  { model: "Gemini 3 Pro", provider: google, cents: 3 },
  { model: "GPT-5.4 mini", provider: "OpenAI", cents: 2 },
];
export function usageFixture({
  fixtures,
  directory,
}: Pick<SpecimenContext, "fixtures" | "directory">): UsageSettingsData {
  const { profile, windowDays, budgets, setBudgets } = fixtures;
  const days = profile.activityDays.slice(-windowDays);
  const byModel = models.map(({ model: label, provider }) => ({
    id: label,
    label,
    detail: provider,
    records: 0,
    tokens: 0,
    costUsd: 0,
  }));
  const trend = days.map((day) => {
    let cents = 0;
    for (let turn = 0; turn < day.count; turn++) {
      const index = (Number(day.date.slice(-2)) + turn) % models.length;
      const model = byModel[index]!;
      const rate = models[index]!.cents;
      model.records++;
      model.tokens += sampleTokensPerTurn;
      model.costUsd += rate / 100;
      cents += rate;
    }
    return {
      id: day.date,
      label: day.date,
      tokens: day.count * sampleTokensPerTurn,
      costUsd: cents / 100,
    };
  });
  const byProvider = [...new Set(models.map((m) => m.provider))].map((label) => {
    const rows = byModel.filter((row) => row.detail === label);
    return {
      id: label,
      label,
      records: rows.reduce((n, r) => n + r.records, 0),
      tokens: rows.reduce((n, r) => n + r.tokens, 0),
      costUsd: rows.reduce((n, r) => n + r.costUsd, 0),
    };
  });
  const totalRecords = days.reduce((n, day) => n + day.count, 0);
  const totalTokens = byProvider.reduce((n, row) => n + row.tokens, 0);
  return {
    windowDays,
    totalTokens,
    totalRecords,
    tokenParts: {
      input: totalRecords * 420,
      cached: totalRecords * 900,
      cacheWrite: totalRecords * 112,
      output: totalRecords * 400,
    },
    completeness: "complete",
    totalSessions: null,
    estimatedCostUsd: trend.reduce((n, day) => n + day.costUsd, 0),
    trend,
    byProvider,
    byModel,
    byBot: [],
    byRun: [],
    byAttempt: [],
    botAttributionAvailable: false,
    attributionStatus: "unavailable",
    providerQuotas: [
      {
        id: "codex-short",
        label: "Codex · 5 h",
        status: "measured",
        usedPercent: 18,
        resetsAt: "2026-12-12T17:25:00Z",
      },
      {
        id: "codex-week",
        label: "Codex · 7 d",
        status: "measured",
        usedPercent: 80,
        resetsAt: "2026-12-17T08:00:00Z",
      },
      {
        id: "anthropic",
        label: "Claude · 5 h",
        status: "measured",
        usedPercent: 47,
        resetsAt: "2026-12-12T18:30:00Z",
      },
      { id: "google", label: google, status: "unknown", usedPercent: null },
    ],
    pricing: { status: "cached", source: null, fetchedAt: null, knownModels: models.length },
    budgets: {
      savedKey: JSON.stringify(budgets ?? null),
      global: periodSetDraft(budgets?.global),
      bots: directory.bots.map((bot) => ({
        botId: bot.id,
        label: bot.displayName,
        periods: periodSetDraft(budgets?.byBot[BotId.make(bot.id)]),
      })),
      reminders: [],
      automations: [],
      canSave: true,
      onSavePeriods: setBudgets,
    },
  };
}
