import { useState, useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../render";
import { InboxAnchor } from "~/domains/work/inbox/InboxAnchor";
import { createSpaceStore } from "~/space/spaceStore";
import { IdentificationCard } from "~/ui/icons";
import { DesktopWindowControls } from "~/shell/DesktopWindowControls";
import { ExodusShell } from "~/shell/ExodusShell";
import { WorkbenchToggle } from "~/shell/ShellTopBar";
import { useWorkspaceSettingsShortcut } from "~/shell/workspace/useExodusWorkspaceActions";
import { toggleWorkspaceResources } from "~/shell/workspace/workspaceViewPool";
import { registerExodusViewManifests } from "~/space/exodusViewManifests";

it("toggles the active Space's navigation from the titlebar", async () => {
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
    const bodyBounds = body.getBoundingClientRect();

    expect(overlay.parentElement).toBe(body);
    expect(overlay.getAttribute("data-ex-stage-overlay")).toBe("fullscreen");
    expect(overlay.getBoundingClientRect().toJSON()).toEqual(bodyBounds.toJSON());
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

it("opens the projectless Workbench and preserves the tab when toggled closed", async () => {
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
    const opened = store.getSnapshot().effectiveLayout.resources.panes[0]?.views[0];
    expect(opened?.resource.kind).toBe("activity-feed");
    await button.click();
    await expect.element(button).toHaveAttribute("aria-pressed", "false");
    await button.click();
    expect(store.getSnapshot().effectiveLayout.resources.panes[0]?.views[0]).toEqual(opened);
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
    expect(overlay.isConnected).toBe(false);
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
      topBarTrailingSlot={
        <>
          <button type="button" data-ex-topbar-btn="" aria-label="Companion" aria-pressed={false}>
            <IdentificationCard size={16} aria-hidden="true" />
          </button>
          <InboxAnchor pendingCount={3} runningCount={0} open={false} onToggle={() => {}} />
          <WorkbenchToggle open onToggle={() => {}} />
        </>
      }
      windowControlsSlot={<DesktopWindowControls {...actions} maximized={maximized} />}
    >
      <main />
    </ExodusShell>
  );
  try {
    await using screen = await render(shell(false));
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
