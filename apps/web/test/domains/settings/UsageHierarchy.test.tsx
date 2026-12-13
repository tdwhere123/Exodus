import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { UsageSettingsSection } from "~/domains/settings/UsageSettingsSection";
import { periodSetDraft } from "~/domains/settings/settingsTypes";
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
  it("puts visible metrics above the closed budget and pricing disclosures", () => {
    const html = markup();
    expect(html.match(/<details /g)).toHaveLength(2);
    expect(html).not.toMatch(/<details[^>]* open/);
    const first = html.indexOf("<details");
    for (const label of [
      "Usage summary",
      "Trend",
      "Usage details are loading",
      "Usage data is incomplete",
      "By model",
      "Export CSV",
      "Export JSON",
    ]) {
      expect(html.indexOf(label)).toBeGreaterThan(-1);
      expect(html.indexOf(label)).toBeLessThan(first);
    }
    expect(html.indexOf("Budget settings are not available")).toBeGreaterThan(first);
    expect(html.indexOf("Pricing catalog")).toBeGreaterThan(first);
    expect(html).not.toContain("Bot, run, and attempt attribution is unavailable");
  });
  it("does not convert missing model usage into measured zero", () => {
    const html = markup({ ...base, attributionStatus: "unavailable" });
    expect(html).toContain("No model usage recorded");
    expect(html).not.toContain("$0.00");
    expect(html).toContain("By run");
    expect(html).toContain("By attempt");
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
