import "../../src/index.css";

import { useState, useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../render";
import { InboxAnchor } from "~/domains/work/inbox/InboxAnchor";
import {
  syncDocumentElectronPlatformClasses,
  syncDocumentWindowControlsOverlayClass,
} from "~/host/desktop/windowControlsOverlay";
import { resourcePanes } from "~/space/spaceLayout";
import { createSpaceStore } from "~/space/spaceStore";
import { IdentificationCard } from "~/ui/icons";
import { DesktopWindowControls } from "~/shell/DesktopWindowControls";
import { ExodusShell } from "~/shell/ExodusShell";
import { WorkbenchToggle } from "~/shell/ShellTopBar";
import { useWorkspaceSettingsShortcut } from "~/shell/workspace/useExodusWorkspaceActions";
import { toggleWorkspaceResources } from "~/shell/workspace/workspaceViewPool";
import { registerExodusViewManifests } from "~/space/exodusViewManifests";

function SurfaceControls() {
  return (
    <>
      <button type="button" data-ex-topbar-btn="" aria-label="Companion" aria-pressed={false}>
        <IdentificationCard size={16} aria-hidden="true" />
      </button>
      <InboxAnchor pendingCount={3} runningCount={0} open={false} onToggle={() => {}} />
      <WorkbenchToggle open onToggle={() => {}} />
    </>
  );
}

it("toggles the active Space's desktop navigation from the titlebar", async () => {
  await page.viewport(1440, 900);
  const store = createSpaceStore({ storage: null });
  try {
    await using screen = await render(<ExodusShell store={store} />);
    const bar = screen.getByRole("banner");
    expect(bar.getByRole("img", { name: "Exodus" }).element().getAttribute("data-variant")).toBe(
      "l2",
    );
    const collapse = bar.getByRole("button", { name: "Collapse navigation" });
    await expect.element(collapse).toHaveAttribute("aria-expanded", "true");
    await collapse.click();
    const expand = bar.getByRole("button", { name: "Expand navigation" });
    await expect.element(expand).toHaveAttribute("aria-expanded", "false");
    expect(store.getSnapshot().effectiveLayout.navigation.expanded).toBe(false);
    await expand.click();
    expect(store.getSnapshot().effectiveLayout.navigation.expanded).toBe(true);
  } finally {
    store.dispose();
  }
});

it("recovers both hidden groups by keyboard while the rail stays collapsed", async () => {
  const store = createSpaceStore({ storage: null });
  try {
    store.toggleNavigationExpanded();
    await using screen = await render(<ExodusShell store={store} />);
    await screen.getByTestId("space-switcher-trigger").click();
    const customize = page.getByRole("menuitem", { name: "Customize navigation" });
    await customize.click();
    await page.getByRole("menuitem", { name: "Move Rooms up" }).click();
    for (const name of ["Rooms", "Neighbors"])
      await page.getByRole("menuitemcheckbox", { name }).click();
    expect(
      store.getSnapshot().effectiveLayout.navigation.sections?.map((s) => [s.id, s.visible]),
    ).toEqual([
      ["rooms", false],
      ["neighbors", false],
    ]);
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByTestId("space-switcher-trigger")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(customize).toBeVisible();
    await userEvent.keyboard("{End}{ArrowUp}{Enter}{ArrowDown} ");
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: "Rooms" }))
      .toHaveAttribute("aria-checked", "true");
    await page.getByRole("menuitem", { name: "Restore default navigation" }).click();
    expect(store.getSnapshot().effectiveLayout.navigation.sections).toBeUndefined();
    expect(store.getSnapshot().effectiveLayout.navigation.expanded).toBe(false);
  } finally {
    store.dispose();
  }
});

it("offers the temporary attention view only when no dock controls occupy the top bar", async () => {
  const store = createSpaceStore({ storage: null });
  registerExodusViewManifests(store);
  try {
    await using screen = await render(
      <ExodusShell store={store} pendingCount={3} topBarTrailingSlot={<SurfaceControls />}>
        <main />
      </ExodusShell>,
    );
    await expect
      .element(screen.getByRole("button", { name: "Inbox, 3 waiting for you" }))
      .toBeVisible();
    await expect.element(screen.getByTestId("shell-pending-indicator")).not.toBeInTheDocument();
    await screen.rerender(
      <ExodusShell store={store} pendingCount={3}>
        <main />
      </ExodusShell>,
    );
    await screen.getByTestId("shell-pending-indicator").click();
    expect(store.getSnapshot().temporaryStack).toHaveLength(1);
    expect(resourcePanes(store.getSnapshot().effectiveLayout.resources)[0]?.views).toContainEqual(
      expect.objectContaining({ resource: { kind: "attention" } }),
    );
  } finally {
    store.dispose();
  }
});

it("covers the full workspace body with Settings, hiding the navigation rail and workspace controls", async () => {
  const store = createSpaceStore({ storage: null });
  const onSettingsOpenChange = vi.fn();
  try {
    await using screen = await render(
      <ExodusShell
        store={store}
        settingsOpen
        onSettingsOpenChange={onSettingsOpenChange}
        renderSettingsOverlay={() => <h1>Settings</h1>}
      />,
    );
    const heading = screen.getByRole("heading", { name: "Settings" });
    const overlay = heading.element().parentElement!;
    const body = screen.container.querySelector("[data-ex-shell-body]")!;

    expect(overlay.parentElement).toBe(body);
    expect(overlay.getAttribute("data-ex-stage-overlay")).toBe("fullscreen");
    await expect
      .poll(() => overlay.getBoundingClientRect().toJSON())
      .toEqual(body.getBoundingClientRect().toJSON());
    await expect
      .element(screen.getByRole("button", { name: /Collapse navigation|Expand navigation/ }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByTestId("space-switcher-trigger")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
  } finally {
    store.dispose();
  }
});

it("opens Settings with the standard keyboard shortcut from inside an editor", async () => {
  function Workspace() {
    const [settingsOpen, setSettingsOpen] = useState(false);
    useWorkspaceSettingsShortcut(() => setSettingsOpen(true));
    return (
      <ExodusShell settingsOpen={settingsOpen} renderSettingsOverlay={() => <h1>Settings</h1>}>
        <textarea aria-label="Draft" />
      </ExodusShell>
    );
  }

  await using screen = await render(<Workspace />);
  await screen.getByRole("textbox", { name: "Draft" }).click();
  await userEvent.keyboard("{Control>},{/Control}");
  await expect.element(screen.getByRole("heading", { name: "Settings" })).toBeVisible();
});

it("toggles the projectless Workbench without silently creating an Activity tab", async () => {
  const store = createSpaceStore({ storage: null });
  registerExodusViewManifests(store);
  function Workspace() {
    const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
    return (
      <ExodusShell
        store={store}
        topBarTrailingSlot={
          <WorkbenchToggle
            open={!snapshot.effectiveLayout.resources.collapsed}
            onToggle={() =>
              toggleWorkspaceResources(store, [{ resource: { kind: "activity-feed", filter: {} } }])
            }
          />
        }
      >
        <main />
      </ExodusShell>
    );
  }

  try {
    await using screen = await render(<Workspace />);
    const button = screen.getByRole("button", { name: "Workbench" });
    await expect.element(button).toHaveAttribute("aria-pressed", "false");
    await button.click();
    await expect.element(button).toHaveAttribute("aria-pressed", "true");
    expect(resourcePanes(store.getSnapshot().effectiveLayout.resources)[0]?.views).toEqual([]);
    await button.click();
    await expect.element(button).toHaveAttribute("aria-pressed", "false");
    await button.click();
    expect(resourcePanes(store.getSnapshot().effectiveLayout.resources)[0]?.views).toEqual([]);
  } finally {
    store.dispose();
  }
});

it("saves the visible arrangement as a new independent space from the top bar", async () => {
  const store = createSpaceStore({ storage: null });
  try {
    store.setResourcesCollapsed(false);
    const { activeSpaceId, effectiveLayout } = store.getSnapshot();
    await using screen = await render(
      <ExodusShell store={store}>
        <main />
      </ExodusShell>,
    );
    await screen.getByTestId("space-switcher-trigger").click();
    await page.getByTestId("space-create-new").click();
    expect(store.getSnapshot().activeSpaceId).not.toBe(activeSpaceId);
    expect(store.getSnapshot().activeSpace.saved).toEqual(effectiveLayout);
    store.setResourcesCollapsed(true);
    store.switchSpace(activeSpaceId);
    expect(store.getSnapshot().effectiveLayout.resources.collapsed).toBe(false);
  } finally {
    store.dispose();
  }
});

it("renders Settings over custom shell content and preserves that content", async () => {
  const store = createSpaceStore({ storage: null });
  const shell = (settingsOpen: boolean) => (
    <ExodusShell store={store} settingsOpen={settingsOpen} renderSettingsOverlay={() => "Settings"}>
      <main>Custom workspace</main>
    </ExodusShell>
  );
  try {
    await using screen = await render(shell(false));
    const content = screen.getByRole("main").element();
    await screen.rerender(shell(true));
    const overlay = screen.container.querySelector("[data-ex-stage-overlay]")!;
    expect(overlay.parentElement).toBe(content.parentElement);
    expect(overlay.textContent).toBe("Settings");
    await screen.rerender(shell(false));
    expect(screen.getByRole("main").element()).toBe(content);
    await expect.poll(() => overlay.isConnected).toBe(false);
  } finally {
    store.dispose();
  }
});

it.each([1440, 760])("keeps the three surface controls clear at %ipx", async (width) => {
  await page.viewport(width, 800);
  const actions = { onMinimize: vi.fn(), onToggleMaximize: vi.fn(), onClose: vi.fn() };
  const store = createSpaceStore({ storage: null });
  const shell = (maximized: boolean) => (
    <ExodusShell
      store={store}
      topBarTrailingSlot={<SurfaceControls />}
      windowControlsSlot={<DesktopWindowControls {...actions} maximized={maximized} />}
    >
      <main />
    </ExodusShell>
  );
  try {
    const container = document.createElement("div");
    container.style.setProperty("--desktop-window-controls-trailing-inset", "138px");
    await using screen = await render(shell(false), { container });
    const bar = screen.getByRole("banner");
    const controls = bar.getByRole("group", { name: "Window controls" });
    const companion = bar.getByRole("button", { name: "Companion" }).element();
    const inbox = bar.getByRole("button", { name: "Inbox, 3 waiting for you" });
    const workbench = bar.getByRole("button", { name: "Workbench" }).element();
    const face = inbox.element().querySelector("[data-slot=inbox-anchor-face]")!;
    const cluster = companion.closest("[data-ex-shell-topbar-actions]");
    expect(cluster).not.toBeNull();
    expect(inbox.element().parentElement).toBe(cluster);
    expect(workbench.parentElement).toBe(cluster);

    for (const button of [companion, inbox.element(), workbench]) {
      const bounds = button.getBoundingClientRect();
      expect(bounds.width).toBe(28);
      expect(bounds.height).toBe(28);
    }

    const controlsLeft = controls.element().getBoundingClientRect().left;
    const workbenchLeft = workbench.getBoundingClientRect().left;
    const companionLeft = companion.getBoundingClientRect().left;
    await userEvent.hover(inbox);
    await expect.poll(() => face.getBoundingClientRect().width).toBeGreaterThan(48);
    const faceBounds = face.getBoundingClientRect();
    const companionBounds = companion.getBoundingClientRect();
    const workbenchBounds = workbench.getBoundingClientRect();
    expect(companionBounds.left).toBeLessThan(companionLeft);
    expect(faceBounds.left - companionBounds.right).toBeGreaterThanOrEqual(4);
    expect(workbenchBounds.left - faceBounds.right).toBeGreaterThanOrEqual(4);
    expect(controlsLeft - workbenchBounds.right).toBeGreaterThanOrEqual(4);
    expect(workbenchBounds.left).toBe(workbenchLeft);
    expect(controls.element().getBoundingClientRect().left).toBe(controlsLeft);

    const close = controls.getByRole("button", { name: "Close window" });
    const closeBounds = close.element().getBoundingClientRect();
    expect(closeBounds.right).toBe(bar.element().getBoundingClientRect().right);
    expect(closeBounds.width).toBe(36);
    expect(closeBounds.height).toBe(38);
    await controls.getByRole("button", { name: "Minimize window" }).click();
    await controls.getByRole("button", { name: "Maximize window" }).click();
    await screen.rerender(shell(true));
    await controls.getByRole("button", { name: "Restore window" }).click();
    await close.click();
    expect(actions.onMinimize).toHaveBeenCalledOnce();
    expect(actions.onToggleMaximize).toHaveBeenCalledTimes(2);
    expect(actions.onClose).toHaveBeenCalledOnce();
  } finally {
    store.dispose();
  }
});

it("clears only the physical right padding when custom window controls render in RTL", async () => {
  const container = document.createElement("div");
  container.dir = "rtl";
  container.style.setProperty("--desktop-window-controls-inset", "21px");
  container.style.setProperty("--desktop-window-controls-trailing-inset", "138px");
  await using screen = await render(<ExodusShell windowControlsSlot={<span />} />, { container });
  const barStyle = getComputedStyle(screen.getByRole("banner").element());
  expect(barStyle.paddingLeft).toBe("31px");
  expect(barStyle.paddingRight).toBe("0px");
});

it.each([
  { width: 460, platform: "Win32", direction: "ltr", nativeSide: "right" },
  { width: 360, platform: "Linux", direction: "rtl", nativeSide: "left" },
])("keeps the Inbox clear of the physical $nativeSide overlay in $direction", async (input) => {
  await page.viewport(input.width, 800);
  const viewportWidth = window.innerWidth;
  const available =
    input.nativeSide === "right"
      ? new DOMRect(0, 0, viewportWidth - 138, 40)
      : new DOMRect(124, 0, viewportWidth - 124, 40);
  const overlay = Object.assign(new EventTarget(), {
    visible: true,
    getTitlebarAreaRect: vi.fn(() => new DOMRect()),
  });
  const original = Object.getOwnPropertyDescriptor(navigator, "windowControlsOverlay");
  Object.defineProperty(navigator, "windowControlsOverlay", { configurable: true, value: overlay });
  const stopPlatform = syncDocumentElectronPlatformClasses(input.platform);
  const stopOverlay = syncDocumentWindowControlsOverlayClass();
  const container = document.createElement("div");
  container.id = "root";
  container.dir = input.direction;
  const shell = (settingsOpen: boolean) => (
    <ExodusShell
      settingsOpen={settingsOpen}
      renderSettingsOverlay={() => <h1>Settings</h1>}
      topBarTrailingSlot={<SurfaceControls />}
    >
      <main>Workspace</main>
    </ExodusShell>
  );

  try {
    await using screen = await render(shell(false), { container });
    const bar = screen.getByRole("banner").element();
    const cluster = screen.getByTestId("shell-topbar-right").element();
    const inbox = screen.getByRole("button", { name: "Inbox, 3 waiting for you" });
    const face = inbox.element().querySelector("[data-slot=inbox-anchor-face]")!;

    // An empty rectangle with missing CSS env values falls back to ordinary padding.
    const fallbackStyle = getComputedStyle(bar);
    expect(fallbackStyle.paddingLeft).toBe("10px");
    expect(fallbackStyle.paddingRight).toBe("10px");
    expect(inbox.element().getBoundingClientRect().width).toBe(28);

    overlay.getTitlebarAreaRect.mockReturnValue(available);
    overlay.dispatchEvent(new Event("geometrychange"));
    expect(bar.getBoundingClientRect().height).toBe(available.height);
    const assertClearance = () => {
      const clusterBounds = cluster.getBoundingClientRect();
      const clearance =
        input.nativeSide === "right"
          ? available.right - clusterBounds.right
          : clusterBounds.left - available.left;
      expect(clearance).toBe(10);
      for (const element of [inbox.element(), face]) {
        const bounds = element.getBoundingClientRect();
        expect(bounds.left).toBeGreaterThanOrEqual(available.left + 10);
        expect(bounds.right).toBeLessThanOrEqual(available.right - 10);
      }
    };

    expect(inbox.element().getBoundingClientRect().width).toBe(28);
    assertClearance();
    await userEvent.hover(inbox);
    await expect.poll(() => face.getBoundingClientRect().width).toBeGreaterThan(48);
    assertClearance();

    await screen.rerender(shell(true));
    await expect.element(inbox).not.toBeInTheDocument();
    const settings = screen.getByRole("heading", { name: "Settings" }).element().parentElement!;
    await expect
      .poll(() => settings.getBoundingClientRect().top)
      .toBe(bar.getBoundingClientRect().bottom);
  } finally {
    stopOverlay();
    stopPlatform();
    if (original) Object.defineProperty(navigator, "windowControlsOverlay", original);
    else Reflect.deleteProperty(navigator, "windowControlsOverlay");
  }
});
