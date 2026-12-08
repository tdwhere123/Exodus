import "~/gallery/gallery.css";

import type {
  DesktopUpdateActionResult,
  DesktopUpdateCheckResult,
  DesktopUpdateState,
} from "@exodus/contracts/host";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import {
  AboutUpdatesSection,
  type AboutUpdatesSectionProps,
} from "~/domains/settings/sections/AboutUpdatesSection";

import { act, render } from "../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function ui(props: AboutUpdatesSectionProps) {
  return (
    <GTProvider locale="en" translations={{}}>
      <AboutUpdatesSection development={false} appVersion="8.0.0-web" {...props} />
    </GTProvider>
  );
}

function updateState(override: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  return {
    enabled: true,
    status: "idle",
    channel: "latest",
    currentVersion: "8.0.0-native",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
    ...override,
  };
}

type UpdateListener = (next: DesktopUpdateState) => void;

function fixture(initial = updateState()) {
  const listeners = new Set<UpdateListener>();
  const disconnected = vi.fn();
  const bridge = {
    getUpdateState: vi.fn<() => Promise<DesktopUpdateState>>(async () => initial),
    onUpdateState: vi.fn((listener: UpdateListener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        disconnected();
      };
    }),
    checkForUpdate: vi.fn<() => Promise<DesktopUpdateCheckResult>>(async () => ({
      checked: true,
      state: initial,
    })),
    downloadUpdate: vi.fn<() => Promise<DesktopUpdateActionResult>>(async () => ({
      accepted: true,
      completed: true,
      state: initial,
    })),
    installUpdate: vi.fn<(version?: string) => Promise<DesktopUpdateActionResult>>(async () => ({
      accepted: true,
      completed: true,
      state: initial,
    })),
  };
  return {
    bridge,
    disconnected,
    push: (state: DesktopUpdateState) =>
      act(() => {
        for (const listener of listeners) listener(state);
      }),
  };
}

it("shows web and optional version information without suggesting local update controls", async () => {
  await using screen = await render(ui({ bridge: null, serverVersion: "8.0.1-server" }));
  await expect.element(screen.getByText("8.0.0-web")).toBeVisible();
  await expect.element(screen.getByText("8.0.1-server")).toBeVisible();
  await expect.element(screen.getByText("Web", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Open the desktop app to check for updates.");
  await expect
    .element(screen.getByRole("button", { name: "Check for updates" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
});

it("keeps the development build read-only even when an injected bridge reports an offer", async () => {
  const host = fixture(updateState({ status: "available", availableVersion: "8.1.0" }));
  await using screen = await render(ui({ bridge: host.bridge, development: true }));
  await expect.element(screen.getByText("8.0.0-native")).toBeVisible();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Updates are disabled in development builds.");
  await expect
    .element(screen.getByRole("button", { name: /check for updates|download update|restart/i }))
    .not.toBeInTheDocument();
  expect(host.bridge.checkForUpdate).not.toHaveBeenCalled();
  expect(host.bridge.downloadUpdate).not.toHaveBeenCalled();
  expect(host.bridge.installUpdate).not.toHaveBeenCalled();
  await screen.unmount();
  expect(host.disconnected).toHaveBeenCalledOnce();
});

it("shows the native disabled reason without an unimplemented automatic-update switch", async () => {
  const host = fixture(
    updateState({
      enabled: false,
      status: "disabled",
      message: "This fixture has no configured feed.",
    }),
  );
  await using screen = await render(ui({ bridge: host.bridge }));
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("This fixture has no configured feed.");
  await expect
    .element(screen.getByRole("button", { name: "Check for updates" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
});

it("checks through the native bridge and passively observes externally initiated downloads", async () => {
  const host = fixture();
  const check = Promise.withResolvers<DesktopUpdateCheckResult>();
  host.bridge.checkForUpdate.mockReturnValueOnce(check.promise);
  await using screen = await render(ui({ bridge: host.bridge }));
  await expect.element(screen.getByText("Desktop · arm64", { exact: true })).toBeVisible();
  expect(host.bridge.checkForUpdate).not.toHaveBeenCalled();
  const button = screen.getByRole("button", { name: "Check for updates" });
  await button.click();
  await expect.element(button).toHaveFocus();
  await expect.element(button).toHaveAttribute("aria-disabled", "true");
  await expect.element(screen.getByRole("status")).toHaveTextContent("Checking for updates…");

  const offered = updateState({
    status: "available",
    availableVersion: "8.1.0",
  });
  await act(() => check.resolve({ checked: true, state: offered }));
  await expect.element(screen.getByRole("status")).toHaveTextContent("Version 8.1.0 is available.");
  await expect
    .element(screen.getByRole("button", { name: "Download update" }))
    .not.toBeInTheDocument();
  await host.push({ ...offered, status: "downloading", downloadPercent: 37.6 });
  await expect.element(screen.getByRole("status")).toHaveTextContent("Downloading update…");
  await expect
    .element(screen.getByRole("button", { name: "Check for updates" }))
    .toHaveAttribute("aria-disabled", "true");
  await host.push({ ...offered, status: "downloaded", downloadedVersion: "8.1.0" });
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Version 8.1.0 has been downloaded.");
  await expect
    .element(screen.getByRole("button", { name: "Restart and install" }))
    .not.toBeInTheDocument();
  expect(host.bridge.checkForUpdate).toHaveBeenCalledOnce();
  expect(host.bridge.downloadUpdate).not.toHaveBeenCalled();
  expect(host.bridge.installUpdate).not.toHaveBeenCalled();
});

it("keeps newer native state when initial read or action completion resolves late", async () => {
  const host = fixture();
  const initial = Promise.withResolvers<DesktopUpdateState>();
  const check = Promise.withResolvers<DesktopUpdateCheckResult>();
  host.bridge.getUpdateState.mockReturnValueOnce(initial.promise);
  host.bridge.checkForUpdate.mockReturnValueOnce(check.promise);
  await using screen = await render(ui({ bridge: host.bridge }));
  await host.push(updateState({ status: "up-to-date" }));
  await act(() => initial.resolve(updateState({ status: "disabled", enabled: false })));
  await screen.getByRole("button", { name: "Check for updates" }).click();
  await host.push(updateState({ status: "downloaded", downloadedVersion: "8.3.0" }));
  await act(() =>
    check.resolve({
      checked: true,
      state: updateState({ status: "available", availableVersion: "8.1.0" }),
    }),
  );
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Version 8.3.0 has been downloaded.");
  expect(host.bridge.installUpdate).not.toHaveBeenCalled();
  await expect
    .element(screen.getByRole("button", { name: "Download update" }))
    .not.toBeInTheDocument();
});

it("retries a failed local read, surfaces rejected actions, and never installs an unknown version", async () => {
  const host = fixture();
  host.bridge.getUpdateState.mockRejectedValueOnce(new Error("Local IPC error"));
  host.bridge.checkForUpdate.mockRejectedValueOnce(new Error("Transport error"));
  await using screen = await render(ui({ bridge: host.bridge }));
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Could not read the desktop update status.");
  await screen.getByRole("button", { name: "Retry" }).click();
  await screen.getByRole("button", { name: "Check for updates" }).click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Could not check for updates. Try again.");
  await host.push(updateState({ status: "downloaded", downloadedVersion: null }));
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("An update has been downloaded.");
  await expect
    .element(screen.getByRole("button", { name: "Restart and install" }))
    .not.toBeInTheDocument();
  expect(host.bridge.installUpdate).not.toHaveBeenCalled();
});

it("does not announce success when native declines the check, and permits an explicit retry", async () => {
  const host = fixture();
  host.bridge.checkForUpdate
    .mockResolvedValueOnce({ checked: false, state: updateState() })
    .mockResolvedValueOnce({ checked: true, state: updateState({ status: "up-to-date" }) });
  await using screen = await render(ui({ bridge: host.bridge }));
  const button = screen.getByRole("button", { name: "Check for updates" });
  await button.click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("The update check did not start. Try again.");
  await button.click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("You’re up to date.");
  expect(host.bridge.checkForUpdate).toHaveBeenCalledTimes(2);
});
