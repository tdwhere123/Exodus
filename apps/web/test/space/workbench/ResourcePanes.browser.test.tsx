import { DEFAULT_CLIENT_SETTINGS } from "@exodus/contracts/host";
import { type ConversationId, type ProjectId } from "@exodus/contracts/protocol/identity";
import { __setClientSettingsForTests } from "~/environments/settings/clientSettings";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { flushSync } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { render } from "../../render";
import { ExodusShell } from "~/shell/ExodusShell";
import { File } from "~/ui/icons";
import { DragChip } from "~/space/dock/DragChip";
import { resourcePaneEdgeZone } from "~/space/dock/dockZones";
import { createViewRef, resourcePanes } from "~/space/spaceLayout";
import {
  createDisposableSpaceStore,
  testViewManifests,
  fullViewportContainer,
  TestLazyTerminalView,
} from "./spaceBrowserFixtures";

function captureBrowserErrors(): {
  readonly errors: string[];
  readonly [Symbol.dispose]: () => void;
} {
  const errors: string[] = [];
  const onError = (event: ErrorEvent) => {
    errors.push(event.message);
  };
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
    originalConsoleError(...args);
  };
  window.addEventListener("error", onError);
  return {
    errors,
    [Symbol.dispose]: () => {
      window.removeEventListener("error", onError);
      console.error = originalConsoleError;
    },
  };
}

describe("Workbench pane resizing, docking and closing", () => {
  it("enforces center >= 420px floor, auto-hides cleanly without ResizeObserver errors, and keeps disabled components unloaded until enabled", async () => {
    using errorCapture = captureBrowserErrors();
    await page.viewport(1280, 800);

    const terminalLoadSpy = vi.fn(async () => ({ default: TestLazyTerminalView }));
    using storeHandle = createDisposableSpaceStore(testViewManifests(terminalLoadSpy));
    const { store } = storeHandle;

    await using screen = await render(<ExodusShell store={store} pendingCount={0} />, {
      container: fullViewportContainer(),
    });

    const topRight = screen.getByTestId("shell-topbar-right").element();
    expect(topRight.children).toHaveLength(0);
    expect(screen.container.querySelector('[data-testid="shell-pending-indicator"]')).toBeNull();

    await screen.rerender(<ExodusShell store={store} pendingCount={4} />);
    await expect.element(screen.getByTestId("shell-pending-indicator")).toBeVisible();
    expect(screen.getByTestId("shell-pending-indicator").element().textContent).toContain("4");

    store.openResourceInTemporaryLayer({ kind: "terminal", terminalId: "term-7" });
    await expect.element(screen.getByTestId("generic-resource-enable")).toBeVisible();
    expect(terminalLoadSpy).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId("generic-resource-enable"));
    await expect.element(screen.getByTestId("loaded-terminal-term-7")).toBeVisible();
    const openLayout = store.getSnapshot().effectiveLayout;
    store.setViewKindEnabled("terminal", false);
    await expect.element(screen.getByTestId("generic-resource-enable")).toBeVisible();
    await expect.element(screen.getByTestId("loaded-terminal-term-7")).not.toBeInTheDocument();
    expect(store.getSnapshot().effectiveLayout).toEqual(openLayout);
    store.setViewKindEnabled("terminal", true);
    await expect.element(screen.getByTestId("loaded-terminal-term-7")).toBeVisible();
    expect(store.getSnapshot().effectiveLayout).toEqual(openLayout);
    expect(terminalLoadSpy).toHaveBeenCalledTimes(1);

    const workspaceEl = screen.container.querySelector("[data-ex-space-workspace]") as HTMLElement;
    const activityEl = screen.container.querySelector("[data-ex-activity-column]") as HTMLElement;
    expect(workspaceEl.getAttribute("data-ex-presentation")).toBe("dock");
    expect(activityEl.getBoundingClientRect().width).toBeGreaterThanOrEqual(420);

    await page.viewport(730, 800);
    await vi.waitFor(() => {
      expect(workspaceEl.getAttribute("data-ex-presentation")).toBe("dock");
      expect(activityEl.getBoundingClientRect().width).toBeGreaterThanOrEqual(420);
      expect(
        screen.container.querySelector("[data-ex-resources-panel], [data-ex-sheet-panel]"),
      ).toBeNull();
    });

    await page.viewport(1280, 800);
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-ex-resources-panel]")).toBeTruthy();
      expect(workspaceEl.getAttribute("data-ex-presentation")).toBe("dock");
      expect(activityEl.getBoundingClientRect().width).toBeGreaterThanOrEqual(420);
    });

    const resizeObserverErrors = errorCapture.errors.filter((message) =>
      message.includes("ResizeObserver"),
    );
    expect(resizeObserverErrors).toEqual([]);
  });

  it("enables a terminal in place and keeps it visible during Sheet-to-Sheet resize", async () => {
    await page.viewport(660, 800);
    const load = vi.fn(async () => ({ default: TestLazyTerminalView }));
    const terminalManifest = testViewManifests(load).find(
      (manifest) => manifest.kind === "terminal",
    )!;
    using fixture = createDisposableSpaceStore([terminalManifest]);
    const { store } = fixture;
    const subscribe = vi.spyOn(store.registry, "subscribe");
    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });
    const sheet = screen.getByRole("dialog", { name: "Resource panel" });
    store.openResourceInTemporaryLayer({ kind: "terminal", terminalId: "sheet-terminal" });
    await expect.element(sheet.getByTestId("generic-resource-enable")).toBeVisible();
    expect(subscribe).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();

    const outlet = sheet.element().querySelector('[data-ex-outlet="sheet"]');
    await sheet.getByTestId("generic-resource-enable").click();
    const terminal = sheet.getByTestId("loaded-terminal-sheet-terminal");
    await expect.element(terminal).toBeVisible();
    const node = terminal.element();
    expect(load).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);

    await page.viewport(700, 800);
    await expect.element(terminal).toBeVisible();
    expect(terminal.element()).toBe(node);
    expect(node.closest('[data-ex-outlet="sheet"]')).toBe(outlet);
  });

  it("keeps a temporary terminal's node, input, and scroll across Spaces", async () => {
    await page.viewport(1280, 800);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    const other = store.createSpace({ name: "Other", mode: "blank", activate: false });
    store.setViewKindEnabled("terminal", true);
    store.openResourceInTemporaryLayer({ kind: "terminal", terminalId: "temporary-terminal" });
    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });
    const terminal = screen.getByTestId("loaded-terminal-temporary-terminal");
    await expect.element(terminal).toBeVisible();
    const node = terminal.element();
    const input = screen.getByRole("textbox", { name: "Terminal input" });
    await userEvent.fill(input, "still here");
    const scroll = screen.getByTestId("terminal-scroll").element() as HTMLElement;
    scroll.scrollTop = 160;
    expect(scroll.scrollTop).toBe(160);

    store.switchSpace(other.id);
    await expect.poll(() => node.closest("[data-ex-keepalive-parking]")).not.toBeNull();
    store.switchSpace("default");
    await expect.element(terminal).toBeVisible();
    expect(terminal.element()).toBe(node);
    await expect.element(input).toHaveValue("still here");
    await expect.poll(() => scroll.scrollTop).toBe(160);
  });

  it("preserves the visible conversation when resource placement is refused and resources collapse", async () => {
    await page.viewport(1280, 800);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    store.openResourceInTemporaryLayer({
      kind: "file",
      projectId: "proj" as ProjectId,
      path: "README.md",
    });
    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });
    const conversation = screen.getByTestId("conv-view-main");
    await expect.element(conversation).toBeVisible();
    const node = conversation.element();
    expect(
      store.openResourceInTemporaryLayer({
        kind: "conversation",
        conversationId: "main" as ConversationId,
        presentation: "timeline",
      }),
    ).toBe(false);
    await screen.getByRole("button", { name: "Collapse resources" }).click();
    await expect.element(conversation).toBeVisible();
    expect(conversation.element()).toBe(node);
    expect(node.closest('[data-ex-outlet="activity"]')).not.toBeNull();
  });

  it("suppresses layout animation for a real drag beginning five pixels outside the separator", async () => {
    await page.viewport(1280, 800);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    store.openResourceInTemporaryLayer({
      kind: "file",
      projectId: "proj" as ProjectId,
      path: "README.md",
    });
    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });
    const separator = screen.getByRole("separator", { name: "Resize resource panel" });
    await expect.element(separator).toBeVisible();
    const rect = separator.element().getBoundingClientRect();
    const x = rect.left + 5;
    const y = rect.top + rect.height / 2;
    expect(document.elementFromPoint(x, y)).not.toBe(separator.element());
    const workspace = screen.container.querySelector("[data-ex-space-workspace]");
    const before = store.getSnapshot().effectiveLayout.resources.preferredWidthPx;

    await commands.panelPointer("down", 5);
    try {
      await expect
        .poll(() => workspace?.getAttribute("data-ex-layout-animation-suppressed"))
        .toBe("true");
      const panel = screen.container.querySelector<HTMLElement>("[data-ex-resources-panel]")!;
      expect(panel.getAnimations()).toHaveLength(0);
      await commands.panelPointer("move", -35);
      expect(panel.getAnimations()).toHaveLength(0);
    } finally {
      await commands.panelPointer("up");
    }
    await expect
      .poll(() => workspace?.getAttribute("data-ex-layout-animation-suppressed"))
      .toBe("false");
    expect(store.getSnapshot().effectiveLayout.resources.preferredWidthPx).toBeGreaterThan(before);
  });

  it("resists a short pull, collapses past the minimum, and retains the last usable width", async () => {
    await page.viewport(1280, 800);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    store.setResourcesCollapsed(false);
    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });
    const panel = screen.container.querySelector<HTMLElement>("[data-ex-resources-panel]")!;
    const before = store.getSnapshot().effectiveLayout.resources.preferredWidthPx;
    await commands.panelPointer("down");
    try {
      await commands.panelPointer("move", panel.clientWidth - 280 + 18);
      await expect.poll(() => panel.style.clipPath).toContain("inset");
      expect(store.getSnapshot().effectiveLayout.resources.collapsed).toBe(false);
      await commands.panelPointer("move", 64);
    } finally {
      await commands.panelPointer("up");
    }
    await expect.poll(() => store.getSnapshot().effectiveLayout.resources.collapsed).toBe(true);
    expect(store.getSnapshot().effectiveLayout.resources.preferredWidthPx).toBe(before);
    await page.viewport(1540, 800);
    await expect.poll(() => panel.isConnected).toBe(false);
    store.setResourcesCollapsed(false);
    await expect
      .poll(() => screen.container.querySelector("[data-ex-resources-panel]")?.clientWidth)
      .toBe(before);
  });

  it("closes only the focused nested file and hands focus to its surviving tab", async () => {
    await page.viewport(1500, 900);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    const file = (path: string) =>
      createViewRef({ kind: "file", projectId: "proj" as ProjectId, path });
    const a = file("a.txt");
    const b = file("b.txt");
    const c = file("c.txt");
    store.updateSavedLayout((layout) => ({
      ...layout,
      resources: {
        ...layout.resources,
        collapsed: false,
        root: { kind: "pane", id: "file-pane", views: [a, b, c], activeKey: a.identityKey },
      },
    }));
    await using screen = await render(
      <ExodusShell store={store} activeConversationId={"test" as ConversationId} />,
      {
        container: fullViewportContainer(),
      },
    );

    const draft = screen.getByRole("textbox", { name: "Draft test" });
    await userEvent.fill(draft, "ab");
    await userEvent.keyboard("{End}{Backspace}");
    await expect.element(draft).toHaveValue("a");
    await expect.element(screen.getByRole("tab", { name: "Files · 3" })).toBeVisible();

    const files = screen.getByRole("tablist", { name: "Open files" });
    await userEvent.click(files.getByRole("tab", { name: "b.txt" }));
    await userEvent.keyboard("{Delete}");
    await expect.element(files.getByRole("tab", { name: "c.txt", selected: true })).toHaveFocus();
    expect(store.getSnapshot().effectiveLayout.resources.root).toMatchObject({
      views: [a, c],
      activeKey: c.identityKey,
    });
    await userEvent.keyboard("{Backspace}");
    const upper = screen.getByRole("tablist", { name: "Resources", exact: true });
    await expect.element(upper.getByRole("tab", { name: "a.txt", selected: true })).toHaveFocus();
    await expect.element(screen.getByTestId("file-scroll-a.txt")).toBeVisible();
    expect(store.getSnapshot().effectiveLayout.resources.root).toMatchObject({
      views: [a],
      activeKey: a.identityKey,
    });
    // Exit animation may keep the old lower row mounted, but it must no longer accept focus.
    const exiting = screen.container.querySelector('[data-slot="tab-strip"]');
    expect(exiting === null || exiting.hasAttribute("inert")).toBe(true);
  });

  it("respects the pane's interleaved resource selection when closing a nested file", async () => {
    await page.viewport(1500, 900);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    store.setViewKindEnabled("terminal", true);
    const file = (path: string) =>
      createViewRef({ kind: "file", projectId: "proj" as ProjectId, path });
    const a = file("first.txt");
    const b = file("last.txt");
    const terminal = createViewRef({ kind: "terminal", terminalId: "term-interleaved" });
    store.updateSavedLayout((layout) => ({
      ...layout,
      resources: {
        ...layout.resources,
        collapsed: false,
        root: { kind: "pane", id: "mixed-pane", views: [a, terminal, b], activeKey: a.identityKey },
      },
    }));
    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });
    await userEvent.click(screen.getByRole("tab", { name: "first.txt" }));
    await userEvent.keyboard("{Delete}");
    await expect
      .element(screen.getByRole("tab", { name: "term-interleaved", selected: true }))
      .toHaveFocus();
    await expect.element(screen.getByRole("textbox", { name: "Terminal input" })).toBeVisible();
    expect(store.getSnapshot().effectiveLayout.resources.root).toMatchObject({
      views: [terminal, b],
      activeKey: terminal.identityKey,
    });
  });

  it.each([
    ["top", "vertical"],
    ["bottom", "vertical"],
    ["left", "horizontal"],
    ["right", "horizontal"],
  ] as const)(
    "shows the split orientation when dragging to the %s edge",
    async (edge, orientation) => {
      await using screen = await render(
        <DragChip
          title="report.txt"
          icon={File}
          pointer={{ x: 100, y: 100 }}
          targetKind={resourcePaneEdgeZone("pane:reports", edge)}
        />,
      );
      expect(
        screen.container
          .querySelector('[data-dock="drag-chip-split"]')
          ?.getAttribute("data-split-orientation"),
      ).toBe(orientation);
    },
  );

  it("splits the pane the pointer reaches, rather than the tab's source pane", async () => {
    await page.viewport(1800, 920);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    const file = (path: string) =>
      createViewRef({ kind: "file", projectId: "proj" as ProjectId, path });
    const a = file("left-a.txt");
    const dragged = file("left-b.txt");
    const b = file("right.txt");
    store.updateSavedLayout((layout) => ({
      ...layout,
      resources: {
        ...layout.resources,
        collapsed: false,
        preferredWidthPx: 850,
        root: {
          kind: "split",
          id: "cross-outer",
          orientation: "horizontal",
          ratio: 0.5,
          first: {
            kind: "pane",
            id: "cross-left",
            views: [a, dragged],
            activeKey: dragged.identityKey,
          },
          second: { kind: "pane", id: "cross-right", views: [b], activeKey: b.identityKey },
        },
      },
    }));
    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });
    await expect.element(screen.getByRole("tab", { name: "right.txt" })).toBeVisible();
    await expect.element(screen.getByRole("tab", { name: "Files · 2" })).toBeVisible();
    await commands.dragDockTab(
      "Files · 2",
      '[data-pane-id="cross-right"] [data-dock="split-zone"][data-side="bottom"]',
    );
    await expect
      .poll(() => store.getSnapshot().effectiveLayout.resources.root)
      .toMatchObject({
        kind: "split",
        orientation: "horizontal",
        first: { kind: "pane", id: "cross-left", views: [a] },
        second: {
          kind: "split",
          orientation: "vertical",
          first: { kind: "pane", id: "cross-right", views: [b] },
          second: { kind: "pane", views: [dragged] },
        },
      });
    await expect.element(screen.getByRole("tab", { name: "left-b.txt" })).toBeVisible();
  });

  it("gives nearby destination entries distinct identity and moves a file to the pane clicked", async () => {
    await page.viewport(1600, 950);
    using fixture = createDisposableSpaceStore();
    using errors = captureBrowserErrors();
    const { store } = fixture;
    const pane = (id: string, name: string) => {
      const view = createViewRef({ kind: "file", projectId: "proj" as ProjectId, path: name });
      return { kind: "pane" as const, id, views: [view], activeKey: view.identityKey };
    };
    store.updateSavedLayout((layout) => ({
      ...layout,
      resources: {
        ...layout.resources,
        collapsed: false,
        preferredWidthPx: 750,
        root: {
          kind: "split",
          id: "context-top",
          orientation: "vertical",
          ratio: 0.34,
          first: pane("move-from", "source.txt"),
          second: {
            kind: "split",
            id: "context-bottom",
            orientation: "vertical",
            ratio: 0.5,
            first: pane("move-middle", "middle.txt"),
            second: pane("move-last", "end.txt"),
          },
        },
      },
    }));
    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });
    const source = screen.getByRole("tab", { name: "source.txt", exact: true });
    await userEvent.click(source, { button: "right" });
    const middle = screen.getByRole("menuitem", { name: "Move to pane 2", exact: true });
    const last = screen.getByRole("menuitem", { name: "Move to pane 3", exact: true });
    await expect.element(middle).toBeVisible();
    await expect.element(last).toBeVisible();
    await userEvent.click(last);
    expect(
      resourcePanes(store.getSnapshot().effectiveLayout.resources)
        .filter((p) =>
          p.views.some((v) => v.resource.kind === "file" && v.resource.path === "source.txt"),
        )
        .map((p) => p.id),
    ).toEqual(["move-last"]);
    expect(errors.errors.filter((value) => /same key.*move-to-other-pane/i.test(value))).toEqual(
      [],
    );
  });

  it("keeps the same resource node and scroll when a view floats and docks back", async () => {
    await page.viewport(1280, 800);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    const resource = {
      kind: "file" as const,
      projectId: "proj" as ProjectId,
      path: "src/keep-alive.ts",
    };
    store.openResourceInTemporaryLayer(resource);
    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });
    const view = screen.getByTestId("file-scroll-src/keep-alive.ts");
    await expect.element(view).toBeVisible();
    const node = view.element() as HTMLElement;
    node.scrollTop = 180;
    expect(node.scrollTop).toBe(180);
    expect(node.closest('[data-ex-outlet="resources"]')).not.toBeNull();

    const dockedPaperShadow = () => {
      const panel = node.closest('[data-connected="panel"][data-pane-id]');
      if (!panel) throw new Error("Expected docked resource pane");
      const style = getComputedStyle(panel);
      expect(style.getPropertyValue("--ex-panel-strip-bg").trim()).toBe(
        style.getPropertyValue("--ex-canvas").trim(),
      );
      // A docked sheet has a sharp paper edge before the soft contact shadow.
      expect(style.boxShadow).toMatch(/ 0px [\d.]+px 0px 0px,/);
      return style.boxShadow;
    };
    const originalShadow = dockedPaperShadow();

    expect(
      store.applyDockCommand({ kind: "float-view", identityKey: resourceRefIdentityKey(resource) }),
    ).toBe(true);
    await expect.poll(() => node.closest("[data-ex-floating-pane]")).not.toBeNull();
    const floated = node.closest("[data-ex-floating-pane]");
    if (!floated) throw new Error("Expected floating resource pane");
    expect(getComputedStyle(floated).boxShadow).not.toBe("none");
    expect(getComputedStyle(floated).boxShadow).not.toBe(originalShadow);
    expect(view.element()).toBe(node);
    await expect.poll(() => node.scrollTop).toBe(180);

    expect(
      store.applyDockCommand({ kind: "dock-back", identityKey: resourceRefIdentityKey(resource) }),
    ).toBe(true);
    await expect.poll(() => node.closest('[data-ex-outlet="resources"]')).not.toBeNull();
    expect(view.element()).toBe(node);
    await expect.poll(() => node.scrollTop).toBe(180);
    expect(screen.container.querySelector("[data-ex-floating-pane]")).toBeNull();
    expect(dockedPaperShadow()).toBe(originalShadow);
  });

  it("confirms before closing the last active terminal tab via ×, middle-click, and Delete with zero side effects on cancel", async ({
    onTestFinished,
  }) => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmTerminalClose: true });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    await page.viewport(1400, 900);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    store.setViewKindEnabled("terminal", true);
    const termA = createViewRef({ kind: "terminal", terminalId: "term-confirm-x" });
    const termB = createViewRef({ kind: "terminal", terminalId: "term-confirm-mid" });
    const termC = createViewRef({ kind: "terminal", terminalId: "term-confirm-del" });
    store.updateSavedLayout((layout) => ({
      ...layout,
      resources: {
        ...layout.resources,
        collapsed: false,
        root: {
          kind: "pane",
          id: "term-confirm-pane",
          views: [termA, termB, termC],
          activeKey: termA.identityKey,
        },
      },
    }));

    const closedTerminals: string[] = [];
    const unsub = store.onViewsClosed((views) => {
      for (const v of views) {
        if (v.resource.kind === "terminal") closedTerminals.push(v.resource.terminalId);
      }
    });
    onTestFinished(unsub);

    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });

    // 1) × button: opens confirm dialog, cancel has zero side effects, confirm closes & emits onViewsClosed
    await screen.getByRole("button", { name: "Close term-confirm-x" }).click();
    await expect.element(screen.getByRole("alertdialog")).toBeVisible();
    expect(closedTerminals).toEqual([]);
    expect(store.getSnapshot().effectiveLayout.resources.root).toMatchObject({
      views: [termA, termB, termC],
    });
    await screen.getByRole("button", { name: "Cancel" }).click();
    await expect.element(screen.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(closedTerminals).toEqual([]);
    expect(store.getSnapshot().effectiveLayout.resources.root).toMatchObject({
      views: [termA, termB, termC],
    });

    await screen.getByRole("button", { name: "Close term-confirm-x" }).click();
    await screen.getByRole("button", { name: "Terminate session" }).click();
    await expect.element(screen.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(closedTerminals).toEqual(["term-confirm-x"]);
    expect(store.getSnapshot().effectiveLayout.resources.root).toMatchObject({
      views: [termB, termC],
    });

    // 2) Middle-click: opens confirm dialog, cancel keeps layout/PTY, confirm closes
    const midTab = screen.getByRole("tab", { name: "term-confirm-mid" });
    midTab
      .element()
      .dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
    await expect.element(screen.getByRole("alertdialog")).toBeVisible();
    await screen.getByRole("button", { name: "Cancel" }).click();
    expect(closedTerminals).toEqual(["term-confirm-x"]);
    expect(store.getSnapshot().effectiveLayout.resources.root).toMatchObject({
      views: [termB, termC],
    });

    midTab
      .element()
      .dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
    await screen.getByRole("button", { name: "Terminate session" }).click();
    expect(closedTerminals).toEqual(["term-confirm-x", "term-confirm-mid"]);
    expect(store.getSnapshot().effectiveLayout.resources.root).toMatchObject({
      views: [termC],
    });

    // 3) Delete key on the last remaining terminal tab: opens confirm dialog, cancel keeps tab & focus
    const delTab = screen.getByRole("tab", { name: "term-confirm-del" });
    await userEvent.click(delTab);
    await expect.element(delTab).toHaveFocus();
    await userEvent.keyboard("{Delete}");
    await expect.element(screen.getByRole("alertdialog")).toBeVisible();
    expect(closedTerminals).toEqual(["term-confirm-x", "term-confirm-mid"]);
    await screen.getByRole("button", { name: "Cancel" }).click();
    await expect.element(screen.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(closedTerminals).toEqual(["term-confirm-x", "term-confirm-mid"]);
    expect(store.getSnapshot().effectiveLayout.resources.root).toMatchObject({
      views: [termC],
    });

    await userEvent.click(delTab);
    await userEvent.keyboard("{Delete}");
    await screen.getByRole("button", { name: "Terminate session" }).click();
    expect(closedTerminals).toEqual(["term-confirm-x", "term-confirm-mid", "term-confirm-del"]);
  });

  it("preserves ordinary hide, sibling/underlying view semantics, and direct close when confirmTerminalClose is false", async ({
    onTestFinished,
  }) => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmTerminalClose: true });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    await page.viewport(1400, 900);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    store.setViewKindEnabled("terminal", true);
    const termRef = { kind: "terminal" as const, terminalId: "term-sibling" };
    const siblingFile = createViewRef({
      kind: "file",
      projectId: "proj" as ProjectId,
      path: "sibling.txt",
    });
    const termView = createViewRef(termRef);
    store.updateSavedLayout((layout) => ({
      ...layout,
      resources: {
        ...layout.resources,
        collapsed: false,
        root: {
          kind: "pane",
          id: "sib-pane",
          views: [termView, siblingFile],
          activeKey: termView.identityKey,
        },
      },
    }));

    const closedTerminals: string[] = [];
    const unsub = store.onViewsClosed((views) => {
      for (const v of views) {
        if (v.resource.kind === "terminal") closedTerminals.push(v.resource.terminalId);
      }
    });
    onTestFinished(unsub);

    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });

    // Ordinary collapse / tab switch does not confirm or close PTY.
    await screen.getByRole("tab", { name: "sibling.txt" }).click();
    await screen.getByRole("button", { name: "Collapse resources" }).click();
    expect(screen.getByRole("alertdialog").query()).toBeNull();
    expect(closedTerminals).toEqual([]);
    store.setResourcesCollapsed(false);

    // Closing a non-terminal sibling view closes immediately without confirmation.
    await screen.getByRole("button", { name: "Close sibling.txt" }).click();
    expect(screen.getByRole("alertdialog").query()).toBeNull();
    expect(closedTerminals).toEqual([]);

    // Closing a temporary focus layer when the same terminal remains in the saved layout underneath
    // pops the layer immediately without confirmation or PTY termination.
    store.openFocusMode(termRef);
    await screen.getByRole("button", { name: "Close term-sibling" }).click();
    expect(screen.getByRole("alertdialog").query()).toBeNull();
    expect(closedTerminals).toEqual([]);
    await expect.element(screen.getByRole("tab", { name: "term-sibling" })).toBeVisible();

    // Disabling confirmTerminalClose closes the last remaining terminal view immediately without dialog.
    flushSync(() => {
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmTerminalClose: false });
    });
    await screen.getByRole("button", { name: "Close term-sibling" }).click();
    expect(screen.getByRole("alertdialog").query()).toBeNull();
    expect(closedTerminals).toEqual(["term-sibling"]);
  });
});
