import { GTProvider, initializeGT } from "gt-react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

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

const layout = (width: number, profileData: UserProfileData = profile) => (
  <GTProvider locale="en" translations={{ en: {} }}>
    <div data-exodus-shell="" data-exodus-theme="ember" style={{ inlineSize: width }}>
      <PersonalCenterSection profile={profileData} />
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

it("keeps vertical heatmap navigation in-column and leaves vertical scrolling alone in weekly view", async () => {
  const activityDays = Array.from({ length: 210 }, (_, index) => ({
    date: new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
    count: 1,
    level: 1 as const,
  }));
  await using screen = await render(layout(284, { ...profile, activityDays }));
  const scroll = screen.container.querySelector<HTMLElement>('[data-slot="heatmap-scroll"]');
  if (!scroll) throw new Error("Missing activity heatmap");
  expect(scroll.scrollWidth).toBeGreaterThan(scroll.clientWidth);

  const mark = (slot: "heatmap-dot" | "heatmap-week-trigger", column: number, row: number) => {
    const button = scroll.querySelector<HTMLButtonElement>(
      `button[data-slot="${slot}"][data-column="${column}"][data-row="${row}"]`,
    );
    if (!button) throw new Error(`Missing heatmap mark at ${column}, ${row}`);
    return button;
  };

  const lastRow = mark("heatmap-dot", 24, 7);
  lastRow.focus();
  const firstOffset = scroll.scrollLeft;
  await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(lastRow);
  expect(scroll.scrollLeft).toBe(firstOffset);
  await userEvent.keyboard("{ArrowUp}");
  expect(document.activeElement).toBe(mark("heatmap-dot", 24, 6));
  await userEvent.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(mark("heatmap-dot", 25, 6));

  const firstRow = mark("heatmap-dot", 25, 1);
  firstRow.focus();
  const laterOffset = scroll.scrollLeft;
  await userEvent.keyboard("{ArrowUp}");
  expect(document.activeElement).toBe(firstRow);
  expect(scroll.scrollLeft).toBe(laterOffset);

  const weekly =
    screen.container.querySelector<HTMLButtonElement>('[aria-label="Weekly"]') ??
    Array.from(screen.container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Weekly",
    );
  if (!weekly) throw new Error("Missing weekly view button");
  weekly.focus();
  await userEvent.keyboard("{Enter}");
  const chosenWeek = mark("heatmap-week-trigger", 25, 1);
  chosenWeek.focus();
  const weeklyOffset = scroll.scrollLeft;
  const verticalKeys: KeyboardEvent[] = [];
  scroll.addEventListener("keydown", (event) => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") verticalKeys.push(event);
  });
  for (const key of ["ArrowDown", "ArrowUp"]) {
    await userEvent.keyboard(`{${key}}`);
    expect(document.activeElement).toBe(chosenWeek);
    expect(scroll.scrollLeft).toBe(weeklyOffset);
  }
  expect(verticalKeys.map((event) => [event.key, event.defaultPrevented])).toEqual([
    ["ArrowDown", false],
    ["ArrowUp", false],
  ]);

  await userEvent.keyboard("{ArrowLeft}");
  expect(document.activeElement).toBe(mark("heatmap-week-trigger", 24, 1));
  await userEvent.keyboard("{Home}");
  expect(document.activeElement).toBe(mark("heatmap-week-trigger", 1, 1));
  await userEvent.keyboard("{End}");
  expect(document.activeElement).toBe(mark("heatmap-week-trigger", 30, 1));
});
