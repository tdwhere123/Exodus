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
            { id: "empty", label: "Exhausted", usedPercent: 100, status: "measured" },
            { id: "full", label: "Unused", usedPercent: 0, status: "measured" },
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
  await userEvent.click(screen.getByRole("tab", { name: "Limits" }));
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
