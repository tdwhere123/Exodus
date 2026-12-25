import { type ConversationId, type ProjectId, Revision } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { render } from "../render";
import {
  botId,
  mainId,
  makeWorkspaceDomainState,
  roomConversationId,
  roomId,
} from "../domains/conversation/conversationWorkspace.test-fixtures";
import { m } from "~/i18n/messages";
import { ExodusShell } from "~/shell/ExodusShell";
import { WorkbenchToggle } from "~/shell/ShellTopBar";
import {
  buildWorkspaceDocking,
  openWorkspaceResource,
  toggleWorkspaceResources,
} from "~/shell/workspace/workspaceViewPool";
import { TerminalWindow } from "~/ui/icons";
import { createViewRef, type LayoutEngine, resourcePanes } from "~/space/spaceLayout";
import { SpaceWorkspace } from "~/space/SpaceWorkspace";
import {
  createDisposableSpaceStore,
  testViewManifests,
  fullViewportContainer,
  TestLazyTerminalView,
} from "./workbench/spaceBrowserFixtures";
describe("SpaceWorkspace & ExodusShell browser verification", () => {
  it("keeps one outlet registration across workspace updates and releases it on unmount", async () => {
    using handle = createDisposableSpaceStore();
    const { store } = handle;
    const mounted = vi.fn();
    const released = vi.fn();
    const engine: LayoutEngine = {
      mount(host, bind) {
        mounted();
        const activity = document.createElement("div");
        host.append(activity);
        bind("activity", activity);
        return () => {
          released();
          bind("activity", null, activity);
          activity.remove();
        };
      },
      read: () => store.getSnapshot().effectiveLayout,
      apply: () => {},
      onChange: () => () => {},
    };
    await using screen = await render(<SpaceWorkspace store={store} layoutEngine={engine} />);
    const nav = screen.container.querySelector('[data-ex-outlet="navigation"]');
    expect(nav).not.toBeNull();
    await screen.rerender(
      <SpaceWorkspace store={store} layoutEngine={engine} suppressLayoutAnimation />,
    );
    expect(screen.container.querySelector('[data-ex-outlet="navigation"]')).toBe(nav);
    expect(mounted).toHaveBeenCalledTimes(1);
    expect(released).not.toHaveBeenCalled();
    await screen.unmount();
    expect(released).toHaveBeenCalledTimes(1);
  });

  it("moves the runtime conversation once, splits and merges a Room, and restores the anchor draft on close", async () => {
    await page.viewport(1600, 900);
    using fixture = createDisposableSpaceStore(
      testViewManifests().map((manifest) =>
        manifest.kind === "conversation"
          ? { ...manifest, containers: ["activity", "resources"] as const }
          : manifest,
      ),
    );
    const { store } = fixture;
    const state = makeWorkspaceDomainState();
    const now = state.bots[botId]!.createdAt;
    const docking = buildWorkspaceDocking(
      {
        ...state,
        rooms: {
          [roomId]: {
            roomId,
            conversationId: roomConversationId,
            name: "Study",
            projectId: null,
            coordinatorBotId: botId,
            nextSeq: 1,
            revision: Revision.make(1),
            createdAt: now,
            updatedAt: now,
          },
        },
      },
      store.registry,
      m,
    );
    expect(docking.views.map(({ label }) => label)).toEqual(["Mira", "Study"]);
    await using screen = await render(
      <ExodusShell store={store} activeConversationId={mainId} freeformDocking={docking} />,
      { container: fullViewportContainer() },
    );
    const draft = screen.getByRole("textbox", { name: `Draft ${mainId}` });
    await draft.fill("main draft");
    const editor = draft.element();
    const tab = screen.getByRole("tab", { name: "Mira" });
    const strip = tab.element().closest("[data-ex-activity-tabs]")!;
    expect(getComputedStyle(strip).position).toBe("absolute");
    const header = screen.container.querySelector<HTMLElement>("[data-companion-island]")!;
    header.removeAttribute("data-companion-island");
    expect(getComputedStyle(strip).position).not.toBe("absolute");
    header.setAttribute("data-companion-island", "");
    tab.element().focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await expect.element(page.getByRole("menu", { name: "Tab layout actions" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(tab).toHaveFocus();
    await commands.dragDockTab("Mira", '[data-dock="collapsed-resources-zone"]');
    await expect.poll(() => editor.closest('[data-ex-outlet="resources"]')).not.toBeNull();
    expect(screen.getByRole("tab", { name: "Mira" }).elements()).toHaveLength(1);
    expect(store.getSnapshot().viewConversationId).toBe(mainId);

    await screen.getByTestId("connected-tab-add").first().click();
    await page.getByRole("menuitem", { name: "Study", exact: true }).click();
    const room = screen.getByRole("textbox", { name: `Draft ${roomConversationId}` });
    await room.fill("room draft");
    expect(
      getComputedStyle(
        screen.getByRole("tab", { name: "Study" }).element().closest("[data-ex-activity-tabs]")!,
      ).position,
    ).toBe("relative");
    expect(store.getSnapshot().viewConversationId).toBe(roomConversationId);
    await commands.dragDockTab("Study", '[data-dock="split-zone"][data-side="bottom"]');
    await expect
      .poll(() => resourcePanes(store.getSnapshot().effectiveLayout.resources))
      .toHaveLength(2);
    await draft.click();
    expect(store.getSnapshot().viewConversationId).toBe(mainId);
    const split = store.getSnapshot().effectiveLayout;
    await page.viewport(700, 900);
    await expect.poll(() => store.getSnapshot().viewConversationId).toBeNull();
    await page.viewport(1600, 900);
    await expect.element(draft).toBeVisible();
    expect(store.getSnapshot().effectiveLayout).toBe(split);
    await expect.element(room).toHaveValue("room draft");
    await draft.click();
    await room.click();
    expect(store.getSnapshot().viewConversationId).toBe(roomConversationId);
    await commands.dragDockTab(
      "Study",
      '[data-pane-id="pane-0"] [data-connected="tabbar-scroller"]',
    );
    await expect
      .poll(() => resourcePanes(store.getSnapshot().effectiveLayout.resources))
      .toHaveLength(1);
    await expect.element(room).toHaveValue("room draft");
    await screen.getByRole("button", { name: "Close Study" }).click();
    expect(store.getSnapshot().viewConversationId).toBe(mainId);
    await screen.getByRole("button", { name: "More actions for Mira" }).click();
    await page.getByRole("menuitem", { name: "Close Mira" }).click();
    await expect.poll(() => editor.closest('[data-ex-outlet="activity"]')).not.toBeNull();
    expect(draft.element()).toBe(editor);
    await expect.element(draft).toHaveValue("main draft");
    expect(store.getSnapshot().viewConversationId).toBeNull();
    expect(store.getSnapshot().effectiveLayout.activity.extras.views).toHaveLength(0);
  });

  it("keeps the anchor and floating drafts separate while focus follows the visible editor", async () => {
    await page.viewport(1280, 800);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    const conversationId = "fork" as ConversationId;
    const view = createViewRef({ kind: "conversation", conversationId, presentation: "timeline" });
    store.openResourceInTemporaryLayer(view.resource, { container: "activity" });
    expect(store.applyDockCommand({ kind: "float-view", identityKey: view.identityKey })).toBe(
      true,
    );
    const floating = store.getSnapshot().effectiveLayout.floating[0]!;
    const saved = store.getSnapshot().activeSpace.saved;
    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });
    const anchor = screen.getByRole("textbox", { name: "Draft main" });
    const fork = screen.getByRole("textbox", { name: "Draft fork" });
    await expect.element(fork).toBeVisible();
    await userEvent.fill(fork, "local draft");
    expect(store.getSnapshot().viewConversationId).toBe(conversationId);
    anchor.element().focus();
    expect(store.getSnapshot().viewConversationId).toBeNull();
    await fork.click();
    expect(store.getSnapshot().viewConversationId).toBe(conversationId);
    store.setFloatingMinimized(floating.paneId, true);
    expect(store.getSnapshot().viewConversationId).toBeNull();
    store.focusConversationView(view.identityKey);
    expect(store.getSnapshot().viewConversationId).toBeNull();
    store.focusFloating(floating.paneId);
    expect(store.getSnapshot().viewConversationId).toBe(conversationId);
    const current = store.getSnapshot();
    store.focusFloating(floating.paneId);
    expect(store.getSnapshot()).toBe(current);
    await expect.element(fork).toHaveValue("local draft");
    expect(store.getSnapshot().activeSpace.saved).toBe(saved);
    expect(store.popTemporaryLayer()).toBe(true);
    expect(store.getSnapshot().viewConversationId).toBeNull();
  });

  it.each([
    { width: 1400, presentation: "dock" },
    { width: 660, presentation: "sheet" },
  ])(
    "opens an empty projectless Workbench in $presentation and leaves the draft intact",
    async ({ width, presentation }) => {
      await page.viewport(width, 800);
      const terminalLoad = vi.fn(async () => ({ default: TestLazyTerminalView }));
      using fixture = createDisposableSpaceStore(testViewManifests(terminalLoad));
      const { store } = fixture;
      expect(store.setViewKindEnabled("terminal", true)).toBe(true);
      const resource = { kind: "terminal", terminalId: "projectless" } as const;
      const resources = () =>
        resourcePanes(store.getSnapshot().effectiveLayout.resources)[0]?.views;

      function Workspace() {
        const snapshot = useSyncExternalStore(
          store.subscribe,
          store.getSnapshot,
          store.getSnapshot,
        );
        return (
          <ExodusShell
            store={store}
            activeConversationId={"test" as ConversationId}
            addableViews={[
              {
                id: "terminal",
                label: "Terminal",
                icon: TerminalWindow,
                onSelect: () => openWorkspaceResource(store, resource, true),
              },
            ]}
            topBarTrailingSlot={
              <WorkbenchToggle
                open={!snapshot.effectiveLayout.resources.collapsed}
                onToggle={() => toggleWorkspaceResources(store, [{ resource }])}
              />
            }
          />
        );
      }

      await using screen = await render(<Workspace />, { container: fullViewportContainer() });
      const draft = screen.getByRole("textbox", { name: "Draft test" });
      await userEvent.fill(draft, "Do not lose me");
      const originalComposer = draft.element();
      const toggle = screen.getByRole("button", { name: "Workbench" });
      await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
      await toggle.click();
      await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
      const empty = screen.getByRole("button", { name: "Add view" });
      await expect.element(empty).toBeVisible();
      expect(
        screen.container
          .querySelector("[data-ex-space-workspace]")
          ?.getAttribute("data-ex-presentation"),
      ).toBe(presentation);
      await expect
        .element(screen.getByText("Files and Git need a project. You can chat without one."))
        .not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: "Focus mode" }))
        .not.toBeInTheDocument();
      expect(resources()).toEqual([]);
      expect(terminalLoad).not.toHaveBeenCalled();
      expect(draft.element()).toBe(originalComposer);
      await expect.element(draft).toHaveValue("Do not lose me");

      if (presentation === "dock") {
        const activity = originalComposer.closest("[data-ex-activity-column]");
        expect(activity?.getBoundingClientRect().width).toBeGreaterThanOrEqual(420);
      }
      empty.element().focus();
      const terminal = page.getByRole("menuitem", { name: "Terminal" });
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(terminal).toHaveFocus();
      await userEvent.keyboard("{Escape}");
      await expect.element(terminal).not.toBeInTheDocument();
      await expect.element(empty).toHaveFocus();
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(terminal).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await expect.element(screen.getByRole("textbox", { name: "Terminal input" })).toBeVisible();
      expect(resources()?.map(({ resource: value }) => value)).toEqual([resource]);
      expect(terminalLoad).toHaveBeenCalledOnce();

      if (presentation === "sheet") {
        await screen.getByRole("button", { name: "Collapse panel" }).click();
      } else {
        await toggle.click();
      }
      await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
      await toggle.click();
      await expect.element(screen.getByRole("textbox", { name: "Terminal input" })).toBeVisible();
      expect(terminalLoad).toHaveBeenCalledOnce();
      expect(draft.element()).toBe(originalComposer);
      await expect.element(draft).toHaveValue("Do not lose me");
    },
  );

  it("keeps the current editor attached but inactive only until the closing dock is parked", async () => {
    await page.viewport(1500, 900);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    store.openResourceInTemporaryLayer({
      kind: "file",
      projectId: "proj" as ProjectId,
      path: "edge.md",
    });
    await using screen = await render(
      <ExodusShell store={store} activeConversationId={"test" as ConversationId} />,
      {
        container: fullViewportContainer(),
      },
    );
    const file = screen.getByTestId("file-scroll-edge.md");
    const draft = screen.getByRole("textbox", { name: "Draft test" });
    await expect.element(file).toBeVisible();
    await userEvent.fill(draft, "keep this");
    const fileNode = file.element() as HTMLElement;
    const originalOutlet = fileNode.closest("[data-ex-outlet]");
    fileNode.scrollTop = 120;
    const preferred = () => store.getSnapshot().effectiveLayout.resources.preferredWidthPx;
    const saved = preferred();
    flushSync(() => store.setResourcesCollapsed(true));
    const panel = fileNode.closest<HTMLElement>("[data-ex-dock-exiting][inert]");
    expect(panel).not.toBeNull();
    expect(fileNode.closest("[data-ex-outlet]")).toBe(originalOutlet);
    const closing = panel!.getAnimations()[0]!;
    closing.pause();
    closing.currentTime = Number(closing.effect!.getTiming().duration) / 2;
    expect(fileNode.scrollTop).toBe(120);
    expect(preferred()).toBe(saved);
    expect(document.activeElement).toBe(draft.element());
    closing.finish();
    await expect.poll(() => fileNode.closest("[data-ex-keepalive-parking]")).not.toBeNull();
    flushSync(() => store.setResourcesCollapsed(false));
    await expect.element(file).toBeVisible();
    await expect.poll(() => fileNode.scrollTop).toBe(120);
    expect(file.element()).toBe(fileNode);
    expect(preferred()).toBe(saved);
    await expect.element(draft).toHaveValue("keep this");
  });

  it("keeps a non-default live target and its draft when switching and restoring Spaces", async () => {
    await page.viewport(1280, 800);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    const target = "live-target" as ConversationId;
    const other = store.createSpace({ name: "Other", mode: "blank", activate: false });
    await using screen = await render(<ExodusShell store={store} activeConversationId={target} />, {
      container: fullViewportContainer(),
    });
    expect(screen.container.querySelector("[data-ex-activity-tabs]")).toBeNull();
    const input = screen.getByRole("textbox", { name: "Draft live-target" });
    await userEvent.fill(input, "unsent");
    const node = input.element();
    store.switchSpace(other.id);
    await expect.element(input).toHaveValue("unsent");
    store.restoreDefaultSpace();
    await expect.element(input).toHaveValue("unsent");
    expect(input.element()).toBe(node);
  });

  it("preserves keep-alive DOM identity and scroll position across tab switch, temporary layer, and Space switch", async () => {
    await page.viewport(1280, 800);
    using storeHandle = createDisposableSpaceStore();
    const { store } = storeHandle;

    const secondaryConvRef = {
      kind: "conversation" as const,
      conversationId: "second" as ConversationId,
      presentation: "timeline" as const,
    };
    const secondaryView = createViewRef(secondaryConvRef);
    store.updateSavedLayout((layout) => ({
      ...layout,
      activity: {
        ...layout.activity,
        extras: {
          views: [secondaryView],
          activeKey: null,
        },
      },
    }));

    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });

    const mainScroll = screen.getByTestId("conv-scroll-main");
    await expect.element(mainScroll).toBeVisible();
    const originalNode = mainScroll.element();

    const draftInput = screen.getByRole("textbox", { name: "Draft main" });
    await userEvent.fill(draftInput, "keep-alive state");

    (originalNode as HTMLElement).scrollTop = 240;
    expect((originalNode as HTMLElement).scrollTop).toBe(240);

    await userEvent.click(screen.getByRole("tab", { name: "Conv second" }));
    await expect.element(screen.getByTestId("conv-view-second")).toBeVisible();

    await userEvent.click(screen.getByRole("tab", { name: "Conv main" }));
    await expect.element(screen.getByTestId("conv-view-main")).toBeVisible();
    await vi.waitFor(() => {
      expect(screen.getByTestId("conv-scroll-main").element()).toBe(originalNode);
      expect((screen.getByTestId("conv-scroll-main").element() as HTMLElement).scrollTop).toBe(240);
      expect(
        (screen.getByRole("textbox", { name: "Draft main" }).element() as HTMLInputElement).value,
      ).toBe("keep-alive state");
    });

    store.openFocusMode({
      kind: "file",
      projectId: "proj-1" as ProjectId,
      path: "src/space/spaceLayout.ts",
    });
    await expect.element(screen.getByTestId("shell-temporary-layer-bar")).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("file-scroll-src/space/spaceLayout.ts")).toBeVisible();

    await userEvent.click(screen.getByTestId("space-switcher-trigger"));
    await userEvent.click(page.getByRole("menuitem", { name: "Back to previous layout" }));
    await expect.element(screen.getByTestId("conv-view-main")).toBeVisible();
    await vi.waitFor(() => {
      expect(screen.getByTestId("conv-scroll-main").element()).toBe(originalNode);
      expect((screen.getByTestId("conv-scroll-main").element() as HTMLElement).scrollTop).toBe(240);
    });

    const otherSpace = store.createSpace({ name: "Other Space", mode: "blank" });
    expect(store.getSnapshot().activeSpaceId).toBe(otherSpace.id);
    // Switching Spaces keeps the active interaction target live without resetting it.
    await expect.element(screen.getByTestId("conv-view-main")).toBeVisible();
    expect(screen.getByTestId("conv-scroll-main").element()).toBe(originalNode);

    store.switchSpace("default");
    await expect.element(screen.getByTestId("conv-view-main")).toBeVisible();
    await vi.waitFor(() => {
      expect(screen.getByTestId("conv-scroll-main").element()).toBe(originalNode);
      expect((screen.getByTestId("conv-scroll-main").element() as HTMLElement).scrollTop).toBe(240);
    });
  });

  it("reserves net reading space, returns the rail and resets a manual width without changing the draft", async () => {
    await page.viewport(1200, 820);
    const manifests = testViewManifests().map((manifest) =>
      manifest.kind === "file"
        ? { ...manifest, widthHint: { preferredPx: 640, minPx: 520 } }
        : manifest,
    );
    using fixture = createDisposableSpaceStore(manifests);
    const { store } = fixture;
    const file = { kind: "file", projectId: "proj" as ProjectId, path: "reading.md" } as const;
    const terminal = { kind: "terminal", terminalId: "standard" } as const;
    await using screen = await render(
      <ExodusShell store={store} activeConversationId={"paper" as ConversationId} />,
      { container: fullViewportContainer() },
    );
    const draft = screen.getByRole("textbox", { name: "Draft paper" });
    await userEvent.fill(draft, "还在输入");
    const original = draft.element();
    const width = (selector: string) =>
      screen.container.querySelector(selector)?.getBoundingClientRect().width;
    const activity = () => width("[data-ex-activity-column]");
    const dock = () => width("[data-ex-resources-column]");
    const navigation = () => width("[data-ex-nav-rail]");
    store.addViewToResources(file);
    await expect.poll(navigation).toBe(54);
    await expect.poll(dock).toBeCloseTo(640, 0);
    expect(activity()).toBeGreaterThanOrEqual(420);
    expect(store.getSnapshot().effectiveLayout.navigation.expanded).toBe(true);
    await screen.getByRole("button", { name: "Expand navigation" }).click();
    await expect.poll(navigation).toBe(248);
    await userEvent.keyboard("{Escape}");
    await expect.poll(navigation).toBe(54);

    store.addViewToResources(terminal);
    await expect.poll(navigation).toBe(248);
    await expect.poll(dock).toBeCloseTo(360, 0);
    store.activateView("resources", resourceRefIdentityKey(file));
    await expect.poll(dock).toBeCloseTo(640, 0);
    store.commitResourcesWidth(store.getSnapshot().revision, 395);
    await expect.poll(dock).toBeCloseTo(520, 0);
    const separator = screen.getByRole("separator", { name: "Resize resource panel" });
    (separator.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(dock).toBeCloseTo(640, 0);

    for (const viewport of [1120, 1040, 1005]) {
      await page.viewport(viewport, 820);
      await expect.poll(activity).toBeCloseTo(420, 0);
      expect(activity()).toBeGreaterThanOrEqual(420);
      expect(dock()).toBeGreaterThanOrEqual(520);
      expect(store.getSnapshot().effectiveLayout.resources.preferredWidthPx).toBe(640);
    }
    for (const viewport of [1004, 1005, 1036, 764]) {
      await page.viewport(viewport, 820);
      await expect.poll(dock).toBeUndefined();
      await expect
        .element(screen.getByRole("dialog", { name: "Resource panel" }))
        .not.toBeInTheDocument();
      expect(store.getSnapshot().effectiveLayout.resources.collapsed).toBe(false);
    }
    await page.viewport(1037, 820);
    await expect.poll(dock).toBeGreaterThanOrEqual(520);
    await page.viewport(720, 820);
    await expect.poll(dock).toBeUndefined();
    const layer = store.getSnapshot().effectiveLayout;
    expect(store.openFocusMode()).toBe(true);
    await expect.poll(() => screen.container.querySelector("[data-ex-focus-stage]")).not.toBeNull();
    store.popTemporaryLayer();
    await expect.poll(() => screen.container.querySelector("[data-ex-focus-stage]")).toBeNull();
    expect(screen.container.querySelector("[data-ex-sheet-panel]")).toBeNull();
    expect(openWorkspaceResource(store, file, true)).toBe(true);
    await expect.element(screen.getByRole("dialog", { name: "Resource panel" })).toBeVisible();
    expect(store.getSnapshot().effectiveLayout).toEqual(layer);
    await page.viewport(1440, 820);
    await expect.poll(navigation).toBe(248);
    await expect.poll(dock).toBeCloseTo(640, 0);
    expect(draft.element()).toBe(original);
    await expect.element(draft).toHaveValue("还在输入");
  });

  it("lets the portal handle Escape first and restores the editor, selection and scroll after the sheet", async () => {
    await page.viewport(680, 720);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    await using screen = await render(
      <ExodusShell store={store} activeConversationId={"paper" as ConversationId} />,
      { container: fullViewportContainer() },
    );
    const draft = screen.getByRole("textbox", { name: "Draft paper" });
    await userEvent.fill(draft, "unfinished paragraph");
    const original = draft.element() as HTMLInputElement;
    original.setSelectionRange(2, 7);
    const scroller = screen.getByTestId("conv-scroll-paper").element();
    scroller.scrollTop = 170;
    const saved = store.getSnapshot().activeSpace.saved;
    store.openResourceInTemporaryLayer({
      kind: "file",
      projectId: "proj" as ProjectId,
      path: "note.md",
    });
    const panel = screen.getByRole("dialog", { name: "Resource panel" });
    await expect.element(panel).toBeVisible();
    expect(original.closest("[inert]")).not.toBeNull();
    const inner = screen.getByRole("button", { name: "Browse details" });
    await userEvent.click(inner);
    await userEvent.keyboard("{Escape}");
    await expect.element(inner).toBeVisible();
    for (const option of [{ isComposing: true }, { repeat: true }]) {
      inner
        .element()
        .dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape", ...option }));
      expect(store.getSnapshot().temporaryStack).toHaveLength(1);
    }
    await userEvent.keyboard("{Escape}");
    await expect.element(panel).not.toBeInTheDocument();
    expect(store.getSnapshot().effectiveLayout).toBe(saved);
    expect(draft.element()).toBe(original);
    await expect.element(draft).toHaveFocus();
    expect([original.selectionStart, original.selectionEnd]).toEqual([2, 7]);
    await expect.element(draft).toHaveValue("unfinished paragraph");
    expect(scroller.scrollTop).toBe(170);
  });

  it("switches navigation across left, right, top island, and bottom island while keeping the navigation view alive", async () => {
    await page.viewport(1280, 800);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    await using screen = await render(
      <ExodusShell
        store={store}
        renderNavigationIslandSummary={({ expanded, toggle }) => (
          <button type="button" data-testid="island-summary-trigger" onClick={toggle}>
            {expanded ? "Island open" : "Island summary"}
          </button>
        )}
      />,
      { container: fullViewportContainer() },
    );

    const workspace = screen.container.querySelector("[data-ex-space-workspace]")!;
    expect(workspace.getAttribute("data-ex-nav-edge")).toBe("left");
    const navView = screen.getByTestId("nav-contacts");
    await expect.element(navView).toBeVisible();
    const navNode = navView.element();

    // Open the rail's 4-edge quick menu and dock right.
    await screen
      .getByRole("button", { name: "Drag to move navigation, or click to choose edge" })
      .click();
    await page.getByRole("menuitemradio", { name: "Dock right" }).click();
    await expect.poll(() => workspace.getAttribute("data-ex-nav-edge")).toBe("right");
    expect(getComputedStyle(workspace).flexDirection).toBe("row-reverse");
    expect(screen.getByTestId("nav-contacts").element()).toBe(navNode);

    // Switch to Top Paper Dynamic Island.
    store.setNavigationEdge("top");
    await expect.poll(() => workspace.getAttribute("data-ex-nav-edge")).toBe("top");
    const islandHost = screen.container.querySelector("[data-ex-nav-island-host]")!;
    expect(islandHost.getAttribute("data-edge")).toBe("top");
    expect(islandHost.getAttribute("data-open")).toBe("false");
    await expect.element(screen.getByTestId("island-summary-trigger")).toBeVisible();

    // Expand the island sheet and confirm the live navigation portal is mounted inside.
    await screen.getByTestId("island-summary-trigger").click();
    await expect.poll(() => islandHost.getAttribute("data-open")).toBe("true");
    expect(screen.getByTestId("nav-contacts").element()).toBe(navNode);
    expect(navNode.closest("[data-ex-nav-island-sheet]")).not.toBeNull();

    // Switch to Bottom island and confirm it collapses cleanly on edge switch.
    store.setNavigationEdge("bottom");
    await expect.poll(() => workspace.getAttribute("data-ex-nav-edge")).toBe("bottom");
    expect(
      screen.container.querySelector("[data-ex-nav-island-host]")?.getAttribute("data-open"),
    ).toBe("false");

    // Return to Left rail.
    store.setNavigationEdge("left");
    await expect.poll(() => workspace.getAttribute("data-ex-nav-edge")).toBe("left");
    expect(screen.container.querySelector("[data-ex-nav-island-host]")).toBeNull();
    expect(screen.getByTestId("nav-contacts").element()).toBe(navNode);
  });

  it("hides navigation chrome when workspace fullscreen mode is active", async () => {
    await page.viewport(1280, 800);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    store.setNavigationEdge("top");
    await using screen = await render(<ExodusShell store={store} fullscreenMode="activity" />, {
      container: fullViewportContainer(),
    });
    const workspace = screen.container.querySelector("[data-ex-space-workspace]")!;
    expect(workspace.getAttribute("data-ex-fullscreen")).toBe("activity");
    const islandHost = screen.container.querySelector<HTMLElement>("[data-ex-nav-island-host]");
    expect(islandHost && getComputedStyle(islandHost).display).toBe("none");
  });
});
