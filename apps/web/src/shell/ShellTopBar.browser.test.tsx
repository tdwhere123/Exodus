import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { InboxAnchor } from "../domains/work/inbox/InboxAnchor";
import { createSpaceStore } from "../space/spaceStore";
import { DesktopWindowControls } from "./DesktopWindowControls";
import { ExodusShell } from "./ExodusShell";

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

it("covers the workspace stage with Settings and leaves the navigation rail interactive", async () => {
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
    const stage = screen.container.querySelector("[data-ex-workspace-stage]")!;
    const rail = screen.container.querySelector("[data-ex-nav-rail]")!;
    const stageBounds = stage.getBoundingClientRect();

    expect(overlay.parentElement).toBe(stage);
    expect(overlay.getBoundingClientRect().toJSON()).toEqual(stageBounds.toJSON());
    expect(rail.getBoundingClientRect().right).toBeLessThanOrEqual(stageBounds.left);
    await expect.element(screen.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();

    await screen.getByTestId("shell-cluster-settings").click();
    expect(onSettingsOpenChange).toHaveBeenCalledWith(false);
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

it("keeps the expanded inbox left of the desktop controls and dispatches window actions", async () => {
  const actions = { onMinimize: vi.fn(), onToggleMaximize: vi.fn(), onClose: vi.fn() };
  const store = createSpaceStore({ storage: null });
  const shell = (maximized: boolean) => (
    <ExodusShell
      store={store}
      topBarTrailingSlot={
        <InboxAnchor
          pendingCount={3}
          runningCount={0}
          open={false}
          onToggle={() => {}}
          previewExpanded
        />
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
    const inbox = bar.getByRole("button", { name: "Inbox, 3 waiting for you" });
    const face = inbox.element().querySelector("[data-slot=inbox-anchor-face]")!;
    expect(face.getBoundingClientRect().right).toBeLessThan(
      controls.element().getBoundingClientRect().left,
    );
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
