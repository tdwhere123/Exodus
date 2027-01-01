import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";

import {
  WindowsBackendSettings,
  WindowsBackendSettingsConnection,
  type WindowsBackendSettingsState,
} from "~/domains/settings/sections/WindowsBackendSettings";
import "~/index.css";
import zh from "~/i18n/translations/zh.json";
import { render } from "../../render";

initializeGT({ defaultLocale: "en", locales: ["en", "zh"], loadTranslations: async () => ({}) });

const state = {
  platformSupported: true,
  nativeOnlyPackage: false,
  mode: "auto",
  distro: null,
  effectiveBackend: "wsl2",
  effectiveDistro: "Ubuntu",
  legacyDual: false,
  preflightError: null,
  distros: [
    { name: "Ubuntu", version: 2, isDefault: true },
    { name: "Legacy", version: 1, isDefault: false },
  ],
} satisfies WindowsBackendSettingsState;

function layout(
  preferences: WindowsBackendSettingsState,
  onApply: ComponentProps<typeof WindowsBackendSettings>["onApply"],
) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="">
        <WindowsBackendSettings state={preferences} onApply={onApply} />
      </div>
    </GTProvider>
  );
}

it("keeps a Windows choice local until Apply and restarts only after confirmation", async () => {
  const pending = Promise.withResolvers<{ restartScheduled: boolean }>();
  const onApply = vi.fn().mockReturnValueOnce(pending.promise);
  await using screen = await render(layout(state, onApply), { router: false });
  const apply = screen.getByRole("button", { name: "Apply and restart" });
  await expect.element(apply).toBeDisabled();
  await screen.getByRole("tab", { name: "Windows" }).click();
  expect(onApply).not.toHaveBeenCalled();
  await expect.element(screen.getByText("WSL2 (Ubuntu)")).toBeVisible();
  await expect
    .element(screen.getByText(/On supported native Windows hosts/))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText(/without moving your data/)).toBeVisible();

  await apply.click();
  expect(onApply).toHaveBeenCalledExactlyOnceWith({ mode: "windows", distro: null });
  await expect.element(apply).toBeDisabled();
  pending.resolve({ restartScheduled: true });
  await expect.element(screen.getByRole("status")).toHaveTextContent("Exodus is restarting.");
});

it("distinguishes a WSL1-only machine and a WSL startup failure from the selected policy", async () => {
  const onApply = vi.fn().mockRejectedValueOnce(new Error("stale distro"));
  await using screen = await render(
    layout(
      {
        ...state,
        mode: "wsl2",
        distro: "Ubuntu",
        effectiveBackend: null,
        effectiveDistro: null,
        preflightError: "The selected WSL2 distribution could not start.",
        distros: [{ name: "Legacy", version: 1, isDefault: false }],
      },
      onApply,
    ),
    { router: false },
  );
  await expect.element(screen.getByText("WSL2 availability could not be confirmed.")).toBeVisible();
  await expect.element(screen.getByText("Not confirmed")).toBeVisible();
  await expect
    .element(screen.getByText(/On supported native Windows hosts/))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByText("The selected WSL2 distribution could not start."))
    .toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "WSL2" })).toBeDisabled();

  await screen.getByRole("tab", { name: "Windows" }).click();
  const apply = screen.getByRole("button", { name: "Apply and restart" });
  await apply.click();
  await expect.element(screen.getByText(/Could not change the backend/)).toBeVisible();
  await expect.element(apply).toBeEnabled();
  expect(onApply).toHaveBeenCalledTimes(1);
});

it("distinguishes a native-only package from a missing distribution", async () => {
  await using screen = await render(
    layout(
      { ...state, nativeOnlyPackage: true, effectiveBackend: "windows", effectiveDistro: null },
      vi.fn(),
    ),
    { router: false },
  );
  await expect
    .element(
      screen.getByText(
        "This build runs on Windows only. Install the Windows + WSL2 build to use WSL2.",
      ),
    )
    .toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "WSL2" })).toBeDisabled();
  await expect.element(screen.getByRole("tab", { name: "Windows" })).toBeEnabled();
});

it("can explicitly replace dual mode with Windows and re-reads a no-op change", async () => {
  const windows = {
    ...state,
    mode: "windows",
    effectiveBackend: "windows",
    effectiveDistro: null,
    available: true,
  } as const;
  const port = {
    getWslState: vi
      .fn()
      .mockResolvedValueOnce({ ...windows, legacyDual: true })
      .mockResolvedValue(windows),
    setWindowsBackendMode: vi.fn(async () => ({ restartScheduled: false })),
  };
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <WindowsBackendSettingsConnection port={port} />
    </GTProvider>,
    { router: false },
  );
  const apply = screen.getByRole("button", { name: "Apply and restart" });
  await expect.element(screen.getByText("Additional WSL backend")).toBeVisible();
  await apply.click();
  expect(port.setWindowsBackendMode).toHaveBeenCalledExactlyOnceWith({
    mode: "windows",
    distro: null,
  });
  await expect.poll(() => port.getWslState.mock.calls.length).toBe(2);
  await expect.element(screen.getByText("Additional WSL backend")).not.toBeInTheDocument();
  await expect.element(apply).toBeDisabled();
});

it("does not offer a Windows backend selector on unrelated platforms", async () => {
  const onApply = vi.fn();
  await using screen = await render(layout({ ...state, platformSupported: false }, onApply), {
    router: false,
  });
  await expect
    .element(screen.getByRole("heading", { name: "Windows backend" }))
    .not.toBeInTheDocument();
});

it("does not reuse a settings snapshot received from an earlier desktop bridge", async () => {
  const nativeState = { ...state, available: true };
  const first = Promise.withResolvers<typeof nativeState>();
  const stale = { getWslState: vi.fn(() => first.promise), setWindowsBackendMode: vi.fn() };
  const current = {
    getWslState: vi.fn(async () => ({ ...nativeState, platformSupported: false })),
    setWindowsBackendMode: vi.fn(),
  };
  const view = (port: ComponentProps<typeof WindowsBackendSettingsConnection>["port"]) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <WindowsBackendSettingsConnection port={port} />
    </GTProvider>
  );
  await using screen = await render(view(stale), { router: false });
  await screen.rerender(view(current));
  await expect.poll(() => current.getWslState.mock.calls.length).toBe(1);
  first.resolve(nativeState);
  await first.promise;
  await expect
    .element(screen.getByRole("heading", { name: "Windows backend" }))
    .not.toBeInTheDocument();
});

it("shows native Windows in Automatic on a confirmed WSL1-only host without saving a preference", async () => {
  const onApply = vi.fn();
  await using screen = await render(
    layout(
      {
        ...state,
        effectiveBackend: "windows",
        effectiveDistro: null,
        distros: [{ name: "Legacy", version: 1, isDefault: true }],
      },
      onApply,
    ),
    { router: false },
  );
  await expect
    .element(screen.getByRole("tab", { name: "Automatic" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(screen.getByText("No WSL2 distribution is registered. Automatic uses Windows."))
    .toBeVisible();
  await expect
    .element(screen.getByText(/Bots can use authorized file tools and text skills/))
    .toBeVisible();
  await expect
    .element(screen.getByText(/Executable Pi packages and custom Pi extensions are unavailable/))
    .toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "WSL2" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Apply and restart" })).toBeDisabled();
  expect(onApply).not.toHaveBeenCalled();
});

it("uses the bundled Chinese labels and retains the selected distro name", async () => {
  const apply = vi.fn();
  await using screen = await render(
    <GTProvider locale="zh" translations={{ en: {}, zh }}>
      <WindowsBackendSettings state={state} onApply={apply} />
    </GTProvider>,
    { router: false },
  );
  await expect.element(screen.getByRole("heading", { name: "Windows 后端" })).toBeVisible();
  await expect.element(screen.getByText("WSL2（Ubuntu）")).toBeVisible();
  await expect.element(screen.getByText(/不会迁移数据/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "应用并重启" })).toBeDisabled();
  expect(apply).not.toHaveBeenCalled();
});
