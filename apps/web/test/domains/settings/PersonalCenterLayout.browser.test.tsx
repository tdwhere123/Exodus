import { formatBotLook, parseBotLook } from "@exodus/contracts/bot";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { PersonalCenterSection } from "~/domains/settings/PersonalCenterSection";
import { ProfileShareDialog } from "~/domains/settings/profile-share/ProfileShareDialog";
import type { UserProfileData } from "~/domains/settings/settingsTypes";
import "~/ui/tokens.css";

import { render } from "../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const profile = {
  displayName: "Riley",
  handle: "riley",
  bio: "",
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
    "First record",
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

it("keeps a shorter history square without inventing older days", async () => {
  const activityDays = Array.from({ length: 90 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
    count: 1,
    level: 1 as const,
  }));
  await using screen = await render(layout(768, { ...profile, activityDays }));
  const grid = screen.container.querySelector<HTMLElement>('[data-slot="heatmap-daily-grid"]')!;
  const cell = grid.querySelector("button")!.getBoundingClientRect();
  expect(cell.width).toBeGreaterThan(9);
  expect(Math.abs(cell.width - cell.height)).toBeLessThan(1);
  expect(grid.querySelectorAll("button")).toHaveLength(90);
});

it("spreads a year of daily messages over the reading lane and ranks only direct correspondents", async () => {
  const activityDays = Array.from({ length: 365 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
    count: 1,
    level: 1 as const,
  }));
  const partners = Array.from(
    { length: 7 },
    (_, i) =>
      [
        String(i),
        { name: "Partner " + i, avatar: null, channels: [], ...(i > 0 ? { messages: i } : {}) },
      ] as const,
  );
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" data-exodus-theme="ember" style={{ width: 768 }}>
        <PersonalCenterSection
          profile={{ ...profile, activityDays }}
          usage={{
            windowDays: 90,
            completeness: "complete",
            totalTokens: null,
            totalRecords: null,
            totalSessions: null,
            estimatedCostUsd: null,
            byModel: [],
            byProvider: [],
            byBot: [],
            byRun: [],
            byAttempt: [],
            trend: [],
            providerQuotas: [],
            botAttributionAvailable: true,
            attributionStatus: "ready",
            botDetails: new Map(partners),
            pricing: { status: "unknown", source: null, knownModels: null, fetchedAt: null },
          }}
        />
      </div>
    </GTProvider>,
  );
  const rows = screen.container.querySelectorAll('[data-slot="frequent-partners"] li');
  expect(rows).toHaveLength(5);
  expect(rows[0]?.textContent).toContain("Partner 6");
  expect(rows[4]?.textContent).toContain("Partner 2");
  const days = screen.container.querySelectorAll<HTMLButtonElement>(
    'button[data-slot="heatmap-dot"]',
  );
  expect(days).toHaveLength(365);
  expect(
    days[364]!.getBoundingClientRect().right - days[0]!.getBoundingClientRect().left,
  ).toBeGreaterThan(680);
  const cell = days[30]!.getBoundingClientRect();
  expect(Math.abs(cell.height - cell.width)).toBeLessThan(1);
  days[31]!.focus();
  await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(days[32]);
  await userEvent.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(days[39]);
  await userEvent.hover(days[39]!);
  await expect
    .poll(() => document.querySelector('[data-slot="heatmap-tooltip-detail"]')?.textContent)
    .toBe("1 message sent");
  await screen.getByRole("button", { name: "Cumulative" }).click();
  expect(days[39]!.getAttribute("aria-label")).toContain("40 messages sent");
  await screen.getByRole("button", { name: "Share profile" }).click();
  const preview = page.getByRole("dialog").getByRole("img");
  await expect.element(preview).toHaveAccessibleName(/Messages sent 365/);
  expect(preview.element().getAttribute("aria-label")).not.toMatch(/Riley|Partner|4\.8M/);
  await page.getByRole("checkbox", { name: "Most frequent companion" }).click();
  await expect.element(preview).toHaveAccessibleName(/90d.*Partner 6.*6 messages sent/);
  await page.getByRole("checkbox", { name: "Daily activity" }).click();
  expect(preview.element().getAttribute("aria-label")).not.toMatch(
    /Messages sent|Active days|Current streak/,
  );
});

it("draws only the selected companion portrait and falls back without fetching remote photos", async () => {
  const share = (avatar: string | null) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <ProfileShareDialog
        profile={profile}
        partner={{ name: "Mira", messages: 8, avatar }}
        windowDays={30}
        onClose={() => {}}
      />
    </GTProvider>
  );
  await using screen = await render(share(null));
  const dialog = page.getByRole("dialog");
  const canvas = dialog.getByRole("img").element() as HTMLCanvasElement;
  const images = () => Array.from(dialog.element().querySelectorAll("img"));
  await images()[0]!.decode();
  await document.fonts.ready;
  const toggle = dialog.getByRole("checkbox", { name: "Most frequent companion" });
  await toggle.click();
  const initial = canvas.toDataURL();
  // The new authored portrait reaches beyond the old 64px circular crop.
  const portraitTop = () =>
    Array.from(canvas.getContext("2d")!.getImageData(60, canvas.height - 252, 192, 32).data);
  const topBefore = portraitTop();
  await screen.rerender(share("mira"));
  await expect.element(dialog.getByRole("button", { name: "Save image" })).toBeEnabled();
  await expect.poll(() => canvas.toDataURL() !== initial).toBe(true);
  expect(portraitTop()).not.toEqual(topBefore);
  expect(images()).toHaveLength(2);
  const original = canvas.toDataURL();
  const previewLook = async (hairColor: number) => {
    const token = formatBotLook({ ...parseBotLook("mira")!, outfit: 18, hairColor });
    await screen.rerender(share(token));
    await expect.element(dialog.getByRole("button", { name: "Save image" })).toBeEnabled();
    const preview = canvas.toDataURL();
    expect(preview).not.toEqual(initial);
    expect(preview).not.toEqual(original);
    return preview;
  };
  const copper = await previewLook(1);
  expect(await previewLook(3)).not.toEqual(copper);
  expect(await previewLook(1)).toEqual(copper);
  await screen.rerender(share("data:image/png;base64,AA=="));
  await expect.poll(() => images()[1]?.complete).toBe(true);
  await expect.poll(() => canvas.toDataURL() === initial).toBe(true);
  await screen.rerender(share("https://example.invalid/private.jpg"));
  expect(images()).toHaveLength(1);
  expect(canvas.toDataURL() === initial).toBe(true);
  await screen.rerender(share("mira"));
  await expect.poll(() => canvas.toDataURL() !== initial).toBe(true);
  await toggle.click();
  expect(images()).toHaveLength(1);
  expect(canvas.getAttribute("aria-label")).not.toContain("Mira");
});

it("exports the preview as PNG, omits unknown totals and resets disclosure on close", async () => {
  await using screen = await render(
    layout(360, {
      ...profile,
      bio: "private notes",
      stats: { ...profile.stats, totalTokens: null, conversationCount: 0 },
    }),
  );
  const share = screen.getByRole("button", { name: "Share profile" });
  await share.click();
  const dialog = page.getByRole("dialog");
  const preview = dialog.getByRole("img");
  await expect.element(preview).toHaveAccessibleName(/Conversations 0/);
  expect(dialog.getByRole("checkbox", { name: "Token usage" }).all()).toHaveLength(0);
  await dialog.getByRole("checkbox", { name: "Display name" }).click();
  await dialog.getByRole("textbox").fill("An afternoon");
  await expect.element(preview).toHaveAccessibleName("An afternoon · Riley · Conversations 0");
  const canvas = preview.element() as HTMLCanvasElement;
  // Use a fully loaded local preview so a late asset cannot change the expected pixels.
  await dialog.element().querySelector("img")!.decode();
  await document.fonts.ready;
  const shortHeight = canvas.height;
  await dialog
    .getByRole("textbox")
    .fill("山川湖海，一年写下的每一天、每个念头，和好朋友一起慢慢读完的一本书");
  expect(canvas.height).toBeGreaterThan(shortHeight);
  await dialog.getByRole("textbox").fill("An afternoon");
  expect(canvas.height).toBe(shortHeight);
  const expected = canvas.toDataURL();
  const downloaded = Promise.withResolvers<HTMLAnchorElement>();
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloaded.resolve(this);
  });
  try {
    await dialog.getByRole("button", { name: "Save image" }).click();
    // Chromium can encode toBlob at idle. Wait for the real download handoff
    // within the browser test deadline rather than a short expect.poll window.
    const download = await downloaded.promise;
    expect(download.download).toBe("exodus.png");
    const png = await (await fetch(download.href)).blob();
    expect(png.type).toBe("image/png");
    const encoded = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(png);
    });
    expect(encoded).toBe(expected);
  } finally {
    click.mockRestore();
  }
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await share.click();
  await expect.element(preview).toHaveAccessibleName("My days with Exodus · Conversations 0");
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
  expect(document.activeElement).toBe(mark("heatmap-week-trigger", 31, 1));
});

it("keeps editing and account details off the profile and distinguishes unknown activity from zero", async () => {
  let opened = false;
  let usageOpened = false;
  const privateProfile = {
    ...profile,
    stats: { ...profile.stats, totalTokens: null, conversationCount: 0 },
  };
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <PersonalCenterSection
        profile={privateProfile}
        defaultEditing
        onUpdateProfile={() => {}}
        onUploadAvatar={() => {}}
        onOpenUsage={() => {
          usageOpened = true;
        }}
        onOpenAccount={() => {
          opened = true;
        }}
      />
    </GTProvider>,
  );
  expect(
    screen.container.querySelector("input, textarea, select, [data-slot=personal-avatar-upload]"),
  ).toBeNull();
  expect(screen.container.textContent).toContain("Activity data unavailable");
  expect(screen.container.textContent).not.toContain("No activity yet");
  const values = screen.container.querySelectorAll("dd");
  expect(values[3]?.textContent).toBe("0");
  expect(values[4]?.textContent).toBe("—");
  await userEvent.click(screen.getByRole("button", { name: "View usage" }));
  expect(usageOpened).toBe(true);
  expect(opened).toBe(false);
  await userEvent.click(screen.getByRole("button", { name: "Edit profile" }));
  expect(opened).toBe(true);
});
