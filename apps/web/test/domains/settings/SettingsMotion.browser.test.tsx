import "~/index.css";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it } from "vite-plus/test";

import { SettingsSurface } from "~/domains/settings/SettingsSurface";
import type { SettingsSurfaceProps } from "~/domains/settings/settingsTypes";
import { act, render } from "../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const settings = {
  profile: {
    displayName: "Lin",
    handle: "lin",
    bio: "",
    googleAccount: { signedIn: false },
    stats: {
      joinedAt: null,
      daysTogether: null,
      currentStreakDays: null,
      conversationCount: null,
      totalTokens: null,
    },
    preferences: { language: "English", replyStyle: "balanced", workingHours: "" },
    activityDays: [],
  },
  appearance: { theme: "ember", typographyScale: "default", reducedMotion: false },
  models: {
    runtime: { version: "1.8.0", status: "healthy" },
    providers: [],
    availableModels: [],
    defaultModelId: "",
    reasoningEffort: "medium",
  },
  spaces: { spaces: [] },
  projects: { folders: [] },
  devices: {
    hostName: "Test",
    hostAddress: "127.0.0.1",
    hostStatus: "online",
    pairedDevices: [],
    speechEnabled: false,
  },
  diagnostics: {
    sqlitePath: "/tmp/fixture.sqlite",
    sqliteSizeLabel: "0 B",
    cacheSizeLabel: "0 B",
    logsSizeLabel: "0 B",
  },
} satisfies SettingsSurfaceProps;

function layout() {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" data-exodus-theme="ember" style={{ width: 980, height: 760 }}>
        <SettingsSurface {...settings} activeSection="appearance" />
      </div>
    </GTProvider>
  );
}

it("keeps the scroll owner mounted while the outgoing settings page exits and accepts a newer selection", async () => {
  await using screen = await render(layout(), { router: false });
  const scroll = screen.container.querySelector('[data-slot="settings-scroll"]');
  const outgoing = screen.container.querySelector('[data-slot="settings-page"]');
  expect(outgoing).not.toBeNull();
  await act(() =>
    (screen.getByRole("button", { name: "Models & Usage" }).element() as HTMLElement).click(),
  );
  expect(screen.container.querySelector('[data-slot="settings-scroll"]')).toBe(scroll);
  expect(outgoing?.isConnected).toBe(true);
  await act(() =>
    (screen.getByRole("button", { name: "Projects & Access" }).element() as HTMLElement).click(),
  );
  await expect
    .element(screen.getByRole("heading", { name: "Projects & Access", exact: true }))
    .toBeVisible();
  await expect.poll(() => outgoing?.isConnected).toBe(false);
  expect(screen.container.querySelectorAll('[data-slot="settings-page"]')).toHaveLength(1);
  expect(screen.container.querySelector('[data-slot="settings-scroll"]')).toBe(scroll);
});

it("switches pages directly when the app requests reduced motion", async () => {
  const previous = document.documentElement.getAttribute("data-ex-reduced-motion");
  document.documentElement.setAttribute("data-ex-reduced-motion", "true");
  try {
    await using screen = await render(layout(), { router: false });
    await screen.getByRole("button", { name: "Projects & Access" }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Projects & Access", exact: true }))
      .toBeVisible();
    await expect
      .poll(() => screen.container.querySelectorAll('[data-slot="settings-page"]').length)
      .toBe(1);
    const node = screen.container.querySelector<HTMLElement>('[data-slot="settings-page"]')!;
    expect(getComputedStyle(node).transform).toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
    expect(getComputedStyle(node).opacity).toBe("1");
  } finally {
    if (previous === null) document.documentElement.removeAttribute("data-ex-reduced-motion");
    else document.documentElement.setAttribute("data-ex-reduced-motion", previous);
  }
});
