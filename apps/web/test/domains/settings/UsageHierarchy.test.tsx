import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { UsageSettingsSection } from "~/domains/settings/UsageSettingsSection";
import { periodSetDraft } from "~/domains/settings/connected/usageProjection";
import type { UsageSettingsData } from "~/domains/settings/settingsTypes";
initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
const base: UsageSettingsData = {
  windowDays: 30,
  completeness: "partial",
  totalTokens: null,
  estimatedCostUsd: null,
  totalRecords: null,
  totalSessions: null,
  byModel: [],
  byProvider: [],
  byBot: [],
  byRun: [],
  byAttempt: [],
  trend: [],
  providerQuotas: [],
  pricing: { status: "unknown", source: null, fetchedAt: null, knownModels: null },
  botAttributionAvailable: false,
  attributionStatus: "loading",
};
const markup = (usage: UsageSettingsData = base) =>
  renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <UsageSettingsSection usage={usage} />
    </GTProvider>,
  );
describe("Usage information hierarchy", () => {
  it("keeps overview, missing budgets, pricing, trend and pending data outside five closed native disclosures", () => {
    const html = markup();
    expect(html.match(/<details /g)).toHaveLength(5);
    expect(html.match(/<summary>/g)).toHaveLength(5);
    expect(html).not.toMatch(/<details[^>]* open/);
    const first = html.indexOf("<details");
    for (const label of [
      "Summary",
      "Budget settings are not available",
      "Pricing catalog",
      "Trend",
      "Usage details are loading",
      "Usage data is incomplete",
    ]) {
      expect(html.indexOf(label)).toBeGreaterThan(-1);
      expect(html.indexOf(label)).toBeLessThan(first);
    }
    expect(html).not.toContain("Bot, run, and attempt attribution is unavailable");
  });
  it("keeps unavailable attribution explicit without treating absent rows as measured zero", () => {
    const html = markup({ ...base, attributionStatus: "unavailable" });
    expect(html).toContain("Missing records are not zero usage");
    expect(html).toContain("Counts are records, not a measure of completeness");
    expect(html).toContain("No model usage recorded");
    expect(html).toContain("Run attribution unavailable");
    expect(html).toContain("Attempt attribution unavailable");
    expect(html).toContain("Export CSV");
    expect(html).toContain("Export JSON");
  });
});

it("retains a recorded budget stop even before settings finish loading", () => {
  const html = markup({
    ...base,
    budgets: {
      savedKey: "host-unread",
      settingsRead: false,
      global: periodSetDraft(null),
      bots: [],
      automations: [],
      canSave: false,
      reminders: [
        {
          id: "stop",
          scope: "global",
          period: "day",
          limit: "cost",
          kind: "exceeded",
          ceiling: 1,
          measured: null,
          detail: "Recorded stop remains active",
        },
      ],
    },
  });
  expect(html).toContain("Recorded stop remains active");
  expect(html.indexOf("Recorded stop remains active")).toBeLessThan(html.indexOf("<details"));
  expect(html).toContain("Budget settings are not loaded");
  expect(html.match(/Budget settings are not loaded/g)).toHaveLength(1);
});
