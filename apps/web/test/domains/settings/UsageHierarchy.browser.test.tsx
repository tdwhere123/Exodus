import { GTProvider, initializeGT } from "gt-react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { UsageSettingsSection } from "~/domains/settings/UsageSettingsSection";
import "~/index.css";
import { render } from "../../render";
initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
it.each([420, 980])(
  "keeps usage disclosure keyboard-accessible in a %ipx short container",
  async (width) => {
    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <div
          data-exodus-shell=""
          data-exodus-theme="ember"
          data-slot="usage-test-frame"
          style={{ width, height: 360, overflow: "auto", padding: 16, boxSizing: "border-box" }}
        >
          <UsageSettingsSection />
        </div>
      </GTProvider>,
      { router: false },
    );
    const frame = document.querySelector('[data-slot="usage-test-frame"]') as HTMLElement;
    const details = frame.querySelector(
      '[data-slot="usage-metric-category"]',
    ) as HTMLDetailsElement;
    const summary = details.querySelector("summary") as HTMLElement;
    expect(details.open).toBe(false);
    summary.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => details.open).toBe(true);
    await userEvent.keyboard(" ");
    await expect.poll(() => details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    expect(frame.scrollWidth).toBeLessThanOrEqual(frame.clientWidth + 1);
  },
);

it("pages long usage lists and starts each breakdown on its first page", async () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    id: String(i),
    label: "Model " + i,
    tokens: 9 - i,
    costUsd: 9 - i,
    records: 1,
  }));
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <UsageSettingsSection
        usage={{
          windowDays: 7,
          totalTokens: 45,
          totalRecords: 9,
          totalSessions: 1,
          estimatedCostUsd: 45,
          completeness: "complete",
          trend: [],
          byModel: rows,
          byProvider: rows.map((row) => ({ ...row, label: "Provider " + row.id })),
          byBot: rows.map((row) => ({ ...row, label: "Partner " + row.id, costUsd: null })),
          botDetails: new Map(
            rows.map((row) => [
              row.id,
              {
                name: "Partner " + row.id,
                avatar: null,
                daily: Array.from({ length: 7 }, (_, i) => ({
                  day: "2026-01-0" + (i + 1),
                  tokens: i === 5 ? row.tokens : 0,
                })),
                channels: [{ ...row, id: "bot_main" }],
              },
            ]),
          ),
          byRun: [],
          byAttempt: [],
          botAttributionAvailable: true,
          attributionStatus: "ready",
          providerQuotas: [],
          pricing: { status: "unknown", source: null, knownModels: null, fetchedAt: null },
        }}
      />
    </GTProvider>,
  );
  const table = screen.getByRole("table");
  await expect.element(table.getByRole("cell", { name: "Model 0" })).toBeVisible();
  expect(table.element().querySelector("td[data-usage-rank]")?.textContent).toBe("1");
  await expect.element(table.getByText("20.0%")).toBeVisible();
  await expect.element(table.getByRole("cell", { name: "Model 8" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Next page" }).click();
  await expect.element(table.getByRole("cell", { name: "Model 8" })).toBeVisible();
  expect(table.element().querySelector("td[data-usage-rank]")?.textContent).toBe("7");
  await screen.getByRole("tab", { name: "By provider", exact: true }).click();
  await expect.element(table.getByRole("cell", { name: "Provider 0" })).toBeVisible();
  await expect.element(table.getByRole("cell", { name: "Provider 8" })).not.toBeInTheDocument();
  await screen.getByRole("tab", { name: "By Bot" }).click();
  await expect.element(screen.getByText("Direct chat 9")).toBeVisible();
  const chart = screen.container.querySelector("[data-bot-trend]")!;
  const heads = [...chart.querySelectorAll("[data-head]")];
  expect(heads).toHaveLength(6);
  const bounds = chart.getBoundingClientRect();
  const path = chart.querySelector("path")!;
  expect(path.getAttribute("d")).toContain(" C");
  expect(path.getBBox().height).toBeLessThanOrEqual(bounds.height);
  for (const head of heads) {
    const rect = head.getBoundingClientRect();
    expect(rect.left + rect.width / 2).toBeCloseTo(bounds.right, 0);
    expect(rect.top + rect.height / 2).toBeCloseTo(bounds.bottom, 0);
  }
  const top = screen.getByRole("button", { name: "Partner 5", exact: true });
  await userEvent.hover(top);
  expect(chart.querySelectorAll('path[stroke="var(--ex-text-muted)"]')).toHaveLength(5);
  await top.click();
  expect(chart.querySelectorAll("path")).toHaveLength(1);
  await top.click();
  expect(chart.querySelectorAll("path")).toHaveLength(6);
  // A fully covered endpoint can still be selected through its row.
  await screen.getByText("Partner 0", { exact: true }).click();
  const avatar = screen.getByRole("button", { name: "Partner 0", exact: true });
  await expect.element(avatar).toHaveAttribute("aria-pressed", "true");
  expect(chart.querySelectorAll("[data-head]")).toHaveLength(1);
  screen.container.querySelector<HTMLInputElement>("[data-bot-trend] input")!.focus();
  await userEvent.keyboard("{ArrowLeft}");
  const readout = screen.getByRole("status");
  await expect.element(readout.getByText("Partner 0")).toBeVisible();
  await expect.element(readout.getByText("9", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(chart.querySelectorAll("[data-head]")).toHaveLength(6);
  await userEvent.keyboard("{Tab}");
  await expect.element(screen.getByText("Partner 8")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Next page" }).click();
  await expect.element(screen.getByText("Partner 8")).toBeVisible();
});

it("shows reported remaining limits separately from zero caps, unsupported and unreported windows", async () => {
  let checks = 0;
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <UsageSettingsSection
        onRefreshProviderQuotas={() => {
          checks++;
        }}
        usage={{
          windowDays: 7,
          totalTokens: null,
          totalRecords: null,
          totalSessions: null,
          estimatedCostUsd: null,
          completeness: "unknown",
          trend: [],
          byModel: [],
          byProvider: [],
          byBot: [],
          byRun: [],
          byAttempt: [],
          botAttributionAvailable: false,
          attributionStatus: "unavailable",
          pricing: { status: "unknown", source: null, knownModels: null, fetchedAt: null },
          providerQuotas: [
            {
              id: "empty",
              label: "Exhausted",
              account: { id: "kimi", name: "Kimi", period: "5h" },
              usedPercent: 100,
              status: "measured",
            },
            {
              id: "balance",
              label: "DeepSeek",
              usedPercent: null,
              status: "measured",
              balance: { currency: "CNY", amount: 21.04 },
            },
            {
              id: "full",
              label: "Unused",
              account: { id: "kimi", name: "Kimi", period: "7d" },
              usedPercent: 0,
              status: "measured",
            },
            { id: "cap", label: "Blocked", usedPercent: null, status: "zero-cap" },
            { id: "unknown", label: "Pending", usedPercent: null, status: "unknown" },
            { id: "unsupported", label: "Unsupported", usedPercent: null, status: "unsupported" },
            { id: "unchecked", label: "Unqueried", usedPercent: null, status: "not-queried" },
            { id: "no-cap", label: "No cap", usedPercent: null, status: "no-cap" },
            {
              id: "failed",
              label: "Missing",
              usedPercent: null,
              status: "unavailable",
              checkedAt: "2026-12-13T12:00:00.000Z",
            },
          ],
        }}
      />
    </GTProvider>,
    { router: false },
  );
  await userEvent.click(screen.getByRole("tab", { name: "By Bot" }));
  await expect
    .element(screen.getByText("Missing records are not zero usage", { exact: false }))
    .toBeVisible();
  await userEvent.click(screen.getByRole("tab", { name: "Account quotas" }));
  await expect.element(screen.getByText("CNY 21.04")).toBeVisible();
  expect(
    screen
      .getByText("Kimi")
      .element()
      .closest("[data-quota-account]")
      ?.querySelectorAll('[role="meter"]'),
  ).toHaveLength(2);
  await expect
    .element(screen.getByRole("meter", { name: "Exhausted" }))
    .toHaveAttribute("aria-valuenow", "0");
  await expect
    .element(screen.getByRole("meter", { name: "Unused" }))
    .toHaveAttribute("aria-valuenow", "100");
  expect(screen.container.querySelectorAll('[role="meter"]')).toHaveLength(2);
  expect(checks).toBe(0);
  await userEvent.click(screen.getByRole("button", { name: "Check quotas" }));
  expect(checks).toBe(1);
  expect(
    screen.container.querySelector('[data-quota-status="unavailable"] [data-quota-times]')
      ?.textContent,
  ).toContain("Checked");
  for (const text of [
    "Spend cap is $0",
    "Not reported",
    "Quota check failed",
    "Quota checks not supported",
    "No spend cap",
    "Not checked yet",
    "exhausted",
  ])
    await expect.element(screen.getByText(text, { exact: true })).toBeVisible();
});
