import { GTProvider, initializeGT } from "gt-react";
import { expect, it } from "vite-plus/test";

import { PersonalCenterSection } from "~/domains/settings/PersonalCenterSection";
import type { UserProfileData } from "~/domains/settings/settingsTypes";
import "~/ui/tokens.css";

import { render } from "../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const profile = {
  displayName: "Riley",
  handle: "riley",
  bio: "",
  googleAccount: { signedIn: false },
  stats: {
    joinedAt: "2026-07-23",
    daysTogether: 128,
    currentStreakDays: 62,
    conversationCount: 1_423_564,
    totalTokens: 4_820_000,
    tokensWindowLabel: "Tokens · last 365 days",
  },
  preferences: { language: "English", replyStyle: "balanced", workingHours: "" },
  activityDays: [],
} satisfies UserProfileData;

const layout = (width: number) => (
  <GTProvider locale="en" translations={{ en: {} }}>
    <div data-exodus-shell="" data-exodus-theme="ember" style={{ inlineSize: width }}>
      <PersonalCenterSection profile={profile} />
    </div>
  </GTProvider>
);

it("fits all five labels and actual values at both sides of the card-width breakpoint", async () => {
  await using screen = await render(layout(768));
  const strip = screen.container.querySelector<HTMLElement>('[data-slot="personal-stats-strip"]');
  if (!strip) throw new Error("Missing personal summary");
  expect(strip.getAttribute("aria-label")).toBe("Personal summary");
  const expectedLabels = [
    "Joined",
    "Days together",
    "Current streak",
    "Conversations",
    "Tokens · last 365 days",
  ];

  for (const [width, expectedRows] of [
    [768, [5]],
    [461, [5]],
    [460, [3, 2]],
    [394, [3, 2]],
    [284, [3, 2]],
  ] as const) {
    await screen.rerender(layout(width));
    const bounds = strip.getBoundingClientRect();
    expect(Math.round(bounds.width)).toBe(width);
    expect(strip.scrollWidth).toBeLessThanOrEqual(strip.clientWidth + 1);

    const rows = new Map<number, number>();
    const labels = [];
    for (const item of strip.querySelectorAll<HTMLElement>('[data-slot="personal-stat-item"]')) {
      const target = item.getBoundingClientRect();
      const top = Math.round(target.top);
      rows.set(top, (rows.get(top) ?? 0) + 1);
      expect(target.left).toBeGreaterThanOrEqual(bounds.left - 1);
      expect(target.right).toBeLessThanOrEqual(bounds.right + 1);

      const term = item.querySelector("dt");
      const value = item.querySelector("dd");
      if (!term || !value) throw new Error("Missing summary label or value");
      labels.push(term.textContent);
      for (const text of [term, value]) {
        const range = document.createRange();
        range.selectNodeContents(text);
        const rendered = range.getBoundingClientRect();
        expect(rendered.width).toBeGreaterThan(0);
        expect(rendered.left).toBeGreaterThanOrEqual(target.left - 1);
        expect(rendered.right).toBeLessThanOrEqual(target.right + 1);
      }
    }
    expect([...rows.values()]).toEqual(expectedRows);
    expect(labels).toEqual(expectedLabels);
    expect(strip.lastElementChild?.querySelector("dd")?.textContent).toBe("4.8M");
  }
});
