import type { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { GalleryPage } from "../gallery/GalleryPage";
import { isGalleryBuildEnabled, isGalleryPathname } from "../gallery/galleryGate";
import { ExodusShell } from "../shell/ExodusShell";
import { ChatCircle, File, TerminalWindow, UsersThree } from "../ui/icons";
import { EXODUS_THEME_IDS } from "../ui/theme";
import { createViewRef } from "./spaceLayout";
import { createSpaceStore } from "./spaceStore";
import { defineViewManifest, type ViewProps } from "./viewRegistry";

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
  return (
    <div
      data-testid={`file-scroll-${resource.path}`}
      style={{ height: 180, overflowY: "auto", padding: 12 }}
    >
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
  it("preloads only offline Inter Latin and the primary Chinese slice on a cold gallery mount", async ({
    onTestFinished,
  }) => {
    await page.viewport(1440, 900);
    const fontRequests: URL[] = [];
    const observer = new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries()) {
        const url = new URL(entry.name);
        if (url.pathname.endsWith(".woff2")) fontRequests.push(url);
      }
    });
    observer.observe({ type: "resource" });
    onTestFinished(() => observer.disconnect());
    await using screen = await render(<GalleryPage />, { container: fullViewportContainer() });
    await expect.element(screen.getByText("中文正文，工作与生活。")).toBeVisible();
    await document.fonts.ready;
    const preloads = [
      ...document.querySelectorAll<HTMLLinkElement>('link[rel="preload"][as="font"]'),
    ];
    expect(preloads).toHaveLength(2);
    expect(preloads.map((link) => link.type)).toEqual(["font/woff2", "font/woff2"]);
    expect(
      preloads.every(
        (link) => link.hasAttribute("crossorigin") && link.crossOrigin !== "use-credentials",
      ),
    ).toBe(true);
    expect(preloads.map((link) => link.href)).toEqual([
      expect.stringContaining("inter-latin-wght-normal"),
      expect.stringContaining("noto-sans-sc-0"),
    ]);
    await expect
      .poll(() => fontRequests.map((url) => url.href))
      .toEqual(expect.arrayContaining(preloads.map((link) => link.href)));
    expect(fontRequests.filter((url) => url.origin !== location.origin)).toEqual([]);
    expect(new Set(fontRequests.map((url) => url.pathname.split("/").at(-1)))).toEqual(
      new Set([
        "inter-latin-wght-normal.woff2",
        "noto-sans-sc-0.woff2",
        "jetbrains-mono-latin-wght-normal.woff2",
      ]),
    );

    const extendedSample = screen.getByText(/^书房纸面保持克制/u);
    await expect.element(extendedSample).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Extended Chinese sample" }).click();
    await expect.element(extendedSample).toBeVisible();
    await expect
      .poll(() => fontRequests.some((url) => /\/noto-sans-sc-[1-9]\d*\.woff2$/u.test(url.pathname)))
      .toBe(true);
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
        views: [...layout.activity.views, secondaryView],
        activeKey: layout.activity.activeKey,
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

    await userEvent.click(screen.getByTestId(`space-tab-activity-${secondaryView.identityKey}`));
    await expect.element(screen.getByTestId("conv-view-second")).toBeVisible();

    await userEvent.click(screen.getByTestId("space-tab-activity-conversation:main:timeline"));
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
    await expect.element(screen.getByTestId("shell-temporary-layer-bar")).toBeVisible();
    await expect.element(screen.getByTestId("file-scroll-src/space/spaceLayout.ts")).toBeVisible();

    await userEvent.click(screen.getByTestId("temp-layer-back"));
    await expect.element(screen.getByTestId("conv-view-main")).toBeVisible();
    await vi.waitFor(() => {
      expect(screen.getByTestId("conv-scroll-main").element()).toBe(originalNode);
      expect((screen.getByTestId("conv-scroll-main").element() as HTMLElement).scrollTop).toBe(240);
    });

    const otherSpace = store.createSpace({ name: "Other Space", mode: "blank" });
    expect(store.getSnapshot().activeSpaceId).toBe(otherSpace.id);
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector(
          '[data-ex-outlet="activity"] [data-testid="conv-view-main"]',
        ),
      ).toBeNull();
      expect(
        screen.container
          .querySelector('[data-ex-keepalive-parking] [data-testid="conv-view-main"]')
          ?.getAttribute("data-visible"),
      ).toBe("false");
    });

    store.switchSpace("default");
    await expect.element(screen.getByTestId("conv-view-main")).toBeVisible();
    await vi.waitFor(() => {
      expect(screen.getByTestId("conv-scroll-main").element()).toBe(originalNode);
      expect((screen.getByTestId("conv-scroll-main").element() as HTMLElement).scrollTop).toBe(240);
    });
  });

  it("enforces center >= 420px floor, degrades to Sheet cleanly without ResizeObserver errors, and keeps disabled components unloaded until enabled", async () => {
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
    expect(terminalLoadSpy).toHaveBeenCalledTimes(1);

    const workspaceEl = screen.container.querySelector("[data-ex-space-workspace]") as HTMLElement;
    const activityEl = screen.container.querySelector("[data-ex-activity-column]") as HTMLElement;
    expect(workspaceEl.getAttribute("data-ex-presentation")).toBe("dock");
    expect(activityEl.getBoundingClientRect().width).toBeGreaterThanOrEqual(420);

    await page.viewport(800, 800);
    await vi.waitFor(() => {
      expect(workspaceEl.getAttribute("data-ex-presentation")).toBe("sheet");
      expect(activityEl.getBoundingClientRect().width).toBeGreaterThanOrEqual(420);
      expect(screen.getByRole("dialog", { name: "Resource panel" }).element()).toBeTruthy();
    });

    await page.viewport(1280, 800);
    await vi.waitFor(() => {
      expect(workspaceEl.getAttribute("data-ex-presentation")).toBe("dock");
      expect(activityEl.getBoundingClientRect().width).toBeGreaterThanOrEqual(420);
    });

    const resizeObserverErrors = errorCapture.errors.filter((message) =>
      message.includes("ResizeObserver"),
    );
    expect(resizeObserverErrors).toEqual([]);
  });

  it("enables a terminal in place and keeps it visible during Sheet-to-Sheet resize", async () => {
    await page.viewport(800, 800);
    const load = vi.fn(async () => ({ default: TestLazyTerminalView }));
    const terminalManifest = testViewManifests(load).find(
      (manifest) => manifest.kind === "terminal",
    )!;
    using fixture = createDisposableSpaceStore([terminalManifest]);
    const { store } = fixture;
    const subscribe = vi.spyOn(store.registry, "subscribe");
    store.openResourceInTemporaryLayer({ kind: "terminal", terminalId: "sheet-terminal" });
    await using screen = await render(<ExodusShell store={store} />, {
      container: fullViewportContainer(),
    });
    const sheet = screen.getByRole("dialog", { name: "Resource panel" });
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

    await page.viewport(840, 800);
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
    await expect.element(screen.getByText("No active conversation in this Space.")).toBeVisible();
    expect(node.closest("[data-ex-keepalive-parking]")).not.toBeNull();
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
    const activeConversation = store.getSnapshot().effectiveLayout.activity.views[0]!;
    expect(store.openResourceInTemporaryLayer(activeConversation.resource)).toBe(false);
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
      await commands.panelPointer("move", -35);
    } finally {
      await commands.panelPointer("up");
    }
    await expect
      .poll(() => workspace?.getAttribute("data-ex-layout-animation-suppressed"))
      .toBe("false");
    expect(store.getSnapshot().effectiveLayout.resources.preferredWidthPx).toBeGreaterThan(before);
  });

  it("limits the development gallery gate to the exact path segment", () => {
    expect(isGalleryBuildEnabled()).toBe(true);
    expect(isGalleryPathname("/_gallery")).toBe(true);
    expect(isGalleryPathname("/_gallery/specimen")).toBe(true);
    expect(isGalleryPathname("/_gallery-evil")).toBe(false);
  });

  it("renders exhibit titles, controls and shell chrome in the selected locale", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(<GalleryPage />, { container: fullViewportContainer() });
    await expect
      .element(screen.getByRole("heading", { name: "Space & Shell Skeleton" }))
      .toBeVisible();
    await screen.getByTestId("gallery-locale-zh").click();
    await expect.element(screen.getByRole("heading", { name: "Exodus 组件画廊" })).toBeVisible();
    for (const name of ["空间与外壳", "12 位邻居的透明 WebP 头像", "排版、图标与毛玻璃"]) {
      await expect.element(screen.getByRole("heading", { name })).toBeVisible();
    }
    await expect.element(screen.getByRole("button", { name: "打开文件临时层" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "折叠导航" })).toBeVisible();
    await expect.element(screen.getByText("会话 main", { exact: true }).first()).toBeVisible();
    await screen.getByTestId("gallery-locale-en").click();
    await expect
      .element(screen.getByRole("heading", { name: "Space & Shell Skeleton" }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Push file layer" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Collapse navigation" })).toBeVisible();
  });

  it("renders GalleryPage across all four themes and five states with zero console errors", async () => {
    using errorCapture = captureBrowserErrors();
    await page.viewport(1440, 900);

    await using screen = await render(<GalleryPage />, { container: fullViewportContainer() });

    const root = screen.container.querySelector("[data-exodus-shell]") as HTMLElement;
    expect(root.getAttribute("data-exodus-theme")).toBe("ember");

    for (const themeId of EXODUS_THEME_IDS) {
      await userEvent.click(screen.getByTestId(`gallery-theme-${themeId}`));
      await vi.waitFor(() => {
        expect(root.getAttribute("data-exodus-theme")).toBe(themeId);
      });
    }

    for (const stateId of ["normal", "loading", "empty", "error", "interactive"] as const) {
      await userEvent.click(screen.getByTestId(`gallery-state-${stateId}`));
      if (stateId === "normal" || stateId === "interactive") {
        await expect.element(screen.getByTestId("gallery-exhibit-neighbor-avatars")).toBeVisible();
        const tiles = screen.container.querySelectorAll("[data-ex-avatar-tile]");
        expect(tiles.length).toBe(12);
      }
    }

    expect(errorCapture.errors).toEqual([]);
  });
});
