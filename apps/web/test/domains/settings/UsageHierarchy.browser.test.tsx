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
