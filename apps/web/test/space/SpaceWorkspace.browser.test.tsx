import { DEFAULT_CLIENT_SETTINGS } from "@exodus/contracts/host";
import { type ConversationId, type ProjectId, Revision } from "@exodus/contracts/protocol/identity";
import { __setClientSettingsForTests } from "~/environments/settings/clientSettings";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { useState, useSyncExternalStore } from "react";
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
import { ChatCircle, File, TerminalWindow, UsersThree } from "~/ui/icons";
import { DragChip } from "~/space/dock/DragChip";
import { resourcePaneEdgeZone } from "~/space/dock/dockZones";
import { createViewRef, type LayoutEngine, resourcePanes } from "~/space/spaceLayout";
import { SpaceWorkspace } from "~/space/SpaceWorkspace";
import { createSpaceStore } from "~/space/spaceStore";
import { defineViewManifest, type ViewProps } from "~/space/viewRegistry";

function TestContactsView() {
  return <div data-testid="nav-contacts">Contacts list</div>;
}

function TestConversationView({ resource, visible }: ViewProps<"conversation">) {
  const [draft, setDraft] = useState("");
  return (
    <div
      data-testid={`conv-view-${resource.conversationId}`}
      data-visible={visible ? "true" : "false"}
      style={{ display: "flex", flexDirection: "column", height: "100%", padding: 12, gap: 8 }}
    >
      {resource.conversationId === mainId && (
        <header data-slot="conversation-header" data-subject-kind="bot" data-companion-island="">
          Mira
        </header>
      )}
      <input
        aria-label={`Draft ${resource.conversationId}`}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div
        data-testid={`conv-scroll-${resource.conversationId}`}
        style={{ height: 180, overflowY: "auto", border: "1px solid var(--ex-border)" }}
      >
        <div style={{ height: 1200 }}>{`Conversation ${resource.conversationId}`}</div>
      </div>
    </div>
  );
}

function TestFileView({ resource }: ViewProps<"file">) {
  const [reading, setReading] = useState(false);
  return (
    <div
      data-testid={`file-scroll-${resource.path}`}
      style={{ height: 180, overflowY: "auto", padding: 12 }}
    >
      <button
        type="button"
        onClick={() => setReading(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && reading) {
            event.preventDefault();
            setReading(false);
          }
        }}
      >
        {reading ? "Reading detail" : "Browse details"}
      </button>
      <div style={{ height: 1000 }}>{resource.path}</div>
    </div>
  );
}

function TestLazyTerminalView({ resource }: ViewProps<"terminal">) {
  return (
    <div data-testid={`loaded-terminal-${resource.terminalId}`}>
      <input aria-label="Terminal input" />
      <div data-testid="terminal-scroll" style={{ height: 100, overflowY: "auto" }}>
        <div style={{ height: 900 }}>{resource.terminalId}</div>
      </div>
    </div>
  );
}

function createDisposableSpaceStore(viewManifests = testViewManifests()) {
  const store = createSpaceStore({ storage: null, persistDebounceMs: 0, viewManifests });
  return {
    store,
    [Symbol.dispose]: () => {
      store.dispose();
    },
  };
}

function testViewManifests(
  terminalLoadSpy = vi.fn(async () => ({ default: TestLazyTerminalView })),
) {
  return [
    defineViewManifest({
      kind: "contacts",
      domain: "relations",
      title: () => "Contacts",
      icon: UsersThree,
      containers: ["navigation"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      singleton: true,
      keepAlive: true,
      load: () => Promise.resolve({ default: TestContactsView }),
      defaultEnabled: true,
      disableable: false,
    }),
    defineViewManifest({
      kind: "conversation",
      domain: "conversation",
      title: (ref) => `Conv ${ref.conversationId}`,
      icon: ChatCircle,
      containers: ["activity"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: () => Promise.resolve({ default: TestConversationView }),
      defaultEnabled: true,
      disableable: false,
    }),
    defineViewManifest({
      kind: "file",
      domain: "files",
      title: (ref) => ref.path,
      icon: File,
      containers: ["resources", "sheet", "focus"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: () => Promise.resolve({ default: TestFileView }),
      defaultEnabled: true,
      disableable: true,
    }),
    defineViewManifest({
      kind: "terminal",
      domain: "environment",
      title: (ref) => ref.terminalId,
      icon: TerminalWindow,
      containers: ["resources", "sheet", "focus"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: terminalLoadSpy,
      defaultEnabled: false,
      disableable: true,
    }),
  ];
}

function fullViewportContainer() {
  const container = document.createElement("div");
  container.style.width = "100vw";
  container.style.height = "100vh";
  return container;
}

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
      const empty = screen.getByRole("heading", { name: "No views open" });
      await expect.element(empty).toBeVisible();
      expect(
        screen.container
          .querySelector("[data-ex-space-workspace]")
          ?.getAttribute("data-ex-presentation"),
      ).toBe(presentation);
      await expect
        .element(screen.getByText("Files and Git need a project. You can chat without one."))
        .toBeVisible();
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
      await screen.getByRole("button", { name: "Add view" }).click();
      await screen.getByRole("menuitem", { name: "Terminal" }).click();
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
