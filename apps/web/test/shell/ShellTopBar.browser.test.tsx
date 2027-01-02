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

it("keeps the preset profile portrait the same centered size as an uploaded avatar", async () => {
  await page.viewport(1440, 900);
  const store = createSpaceStore({ storage: null });
  const container = document.createElement("div");
  container.style.cssText = "height:100vh;width:100vw";
  const view = (avatarUrl: string) => (
    <ExodusShell
      store={store}
      avatarUrl={avatarUrl}
      onOpenProfile={() => {}}
      onSettingsOpenChange={() => {}}
      onOpenCapabilities={() => {}}
    />
  );
  const assertCentered = (button: Element, image: Element) => {
    const control = button.getBoundingClientRect();
    const portrait = image.getBoundingClientRect();
    expect([portrait.width, portrait.height]).toEqual([26, 26]);
    expect(portrait.left + portrait.width / 2).toBeCloseTo(control.left + control.width / 2);
    expect(portrait.top + portrait.height / 2).toBeCloseTo(control.top + control.height / 2);
  };
  try {
    await using screen = await render(view("preset:marble-1"), { container });
    const profile = screen.getByTestId("shell-cluster-profile");
    await expect.element(profile).toBeVisible();
    const preset = () => profile.element().querySelector('[data-slot="shell-user-avatar"] > svg')!;
    assertCentered(profile.element(), preset());
    await screen.getByRole("button", { name: "Collapse navigation", exact: true }).click();
    await expect.element(profile).toBeVisible();
    assertCentered(profile.element(), preset());
    await screen.rerender(
      view(
        "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2026%2026'%3E%3Ccircle%20cx='13'%20cy='13'%20r='13'%20fill='orange'/%3E%3C/svg%3E",
      ),
    );
    assertCentered(profile.element(), profile.element().querySelector("img")!);
  } finally {
    store.dispose();
  }
});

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

it("saves the visible layer and manages saved spaces from the narrow switcher", async () => {
  await page.viewport(420, 680);
  const store = createSpaceStore({ storage: null });
  registerExodusViewManifests(store);
  try {
    const original = store.getSnapshot().activeSpace.saved;
    store.openResourceInTemporaryLayer({ kind: "attention" });
    const visible = store.getSnapshot().effectiveLayout;
    expect(visible).not.toEqual(original);
    await using screen = await render(
      <ExodusShell store={store}>
        <main />
      </ExodusShell>,
    );
    const trigger = screen.getByTestId("space-switcher-trigger");
    await trigger.click();
    await page.getByRole("menuitem", { name: "Save as new space" }).click();
    const saved = store.getSnapshot().activeSpace;
    expect(saved.saved).toEqual(visible);
    await trigger.click();
    await page.getByTestId("space-option-default").click();
    expect(store.getSnapshot().activeSpace.saved).toEqual(original);
    await trigger.click();
    await page.getByTestId("temp-layer-back").click();
    expect(store.getSnapshot().effectiveLayout).toEqual(original);
    await trigger.click();
    await page.getByTestId("space-option-" + saved.id).click();
    expect(store.getSnapshot().effectiveLayout).toEqual(visible);
    await trigger.click();
    // Wait for the outer menu's opening transition and initial focus to settle before
    // opening the portaled submenu, so onOpenChangeComplete cannot pull focus back out
    // of the submenu mid-test.
    await expect.element(page.getByTestId("space-option-" + saved.id)).toHaveFocus();
    const more = page.getByRole("menuitem", { name: "More actions for Space 2" });
    (more.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    const rename = page.getByRole("menuitem", { name: "Rename" });
    await expect.element(rename).toBeVisible();
    await expect.element(rename).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(rename).not.toBeInTheDocument();
    await expect.element(more).toHaveFocus();
    await more.click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const field = page.getByRole("textbox", { name: "Space name" });
    await expect.element(field).toHaveFocus();
    await field.fill("Reading");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByTestId("space-option-" + saved.id)).toHaveFocus();
    await page.getByRole("menuitem", { name: "More actions for Reading" }).click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    expect(store.getSnapshot().spaces).toHaveLength(3);
    await trigger.click();
    await page.getByRole("menuitem", { name: "More actions for Reading", exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    expect(store.getSnapshot().spaces).toHaveLength(3);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.element(trigger).toHaveFocus();
    expect(store.getSnapshot().spaces).toHaveLength(3);
    await trigger.click();
    await page.getByRole("menuitem", { name: "More actions for Reading", exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await page.getByRole("button", { name: "Delete Space" }).click();
    expect(store.getSnapshot().spaces).toHaveLength(2);
    await expect.element(trigger).toHaveFocus();
  } finally {
    store.dispose();
  }
});

it("interrupts space waves and keeps layout changes, reduced motion and API failures immediate", async () => {
  const store = createSpaceStore({ storage: null });
  const other = store.createSpace({ name: "Reading", mode: "blank", activate: false });
  const root = document.documentElement;
  const reduced = root.getAttribute("data-ex-reduced-motion");
  try {
    await using screen = await render(
      <ExodusShell store={store}>
        <main />
      </ExodusShell>,
    );
    const wave = screen.container.querySelector<HTMLElement>("[data-ex-space-wave]")!;
    const animate = vi.spyOn(wave, "animate");
    store.toggleNavigationExpanded();
    store.switchSpace("default");
    await new Promise(requestAnimationFrame);
    expect(animate).not.toHaveBeenCalled();
    store.switchSpace(other.id);
    await new Promise(requestAnimationFrame);
    const first = wave.getAnimations()[0]!;
    first.pause();
    first.currentTime = 95;
    expect(parseFloat(getComputedStyle(wave).getPropertyValue("--ex-wave-radius"))).toBeGreaterThan(
      0,
    );
    expect(getComputedStyle(wave).pointerEvents).toBe("none");
    store.switchSpace("default");
    await new Promise(requestAnimationFrame);
    expect(first.playState).toBe("idle");
    expect(animate).toHaveBeenCalledTimes(2);
    root.setAttribute("data-ex-reduced-motion", "true");
    await expect
      .element(screen.getByTestId("exodus-shell"))
      .toHaveAttribute("data-ex-reduced-motion", "true");
    store.switchSpace(other.id);
    await expect.element(screen.getByTestId("space-switcher-trigger")).toHaveTextContent("Reading");
    expect(animate).toHaveBeenCalledTimes(2);
    root.removeAttribute("data-ex-reduced-motion");
    await expect
      .element(screen.getByTestId("exodus-shell"))
      .not.toHaveAttribute("data-ex-reduced-motion");
    animate.mockImplementationOnce(() => {
      throw new Error("animation unavailable");
    });
    store.switchSpace("default");
    await expect.element(screen.getByTestId("space-switcher-trigger")).toHaveTextContent("Default");
    Object.defineProperty(wave, "animate", { value: undefined, configurable: true });
    store.switchSpace(other.id);
    await expect.element(screen.getByTestId("space-switcher-trigger")).toHaveTextContent("Reading");
    expect(wave.getAnimations()).toHaveLength(0);
    animate.mockRestore();
  } finally {
    if (reduced === null) root.removeAttribute("data-ex-reduced-motion");
    else root.setAttribute("data-ex-reduced-motion", reduced);
    store.dispose();
  }
});

it("clips the actual Linux floating shell without rounding a fullscreen shell", async () => {
  const html = document.documentElement;
  const original = html.getAttribute("data-ex-window-radius");
  const container = document.createElement("div");
  container.id = "root";
  try {
    html.dataset.exWindowRadius = "floating";
    await using screen = await render(<ExodusShell />, { container });
    const shell = screen.getByTestId("exodus-shell").element();
    expect(getComputedStyle(shell).borderTopLeftRadius).toBe("16px");
    expect(getComputedStyle(shell).overflow).toBe("hidden");
    for (const surface of [html, document.body, container]) {
      expect(getComputedStyle(surface).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    }
    html.removeAttribute("data-ex-window-radius");
    expect(getComputedStyle(shell).borderTopLeftRadius).toBe("0px");
  } finally {
    if (original === null) html.removeAttribute("data-ex-window-radius");
    else html.setAttribute("data-ex-window-radius", original);
  }
});
