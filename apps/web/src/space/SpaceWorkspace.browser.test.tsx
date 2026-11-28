import type { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { GalleryPage } from "../gallery/GalleryPage";
import { ExodusShell } from "../shell/ExodusShell";
import { ChatCircle, File, TerminalWindow, UsersThree } from "../ui/icons";
import { EXODUS_THEME_IDS } from "../ui/theme";
import { createViewRef } from "./spaceLayout";
import { createSpaceStore } from "./spaceStore";
import { createViewRegistry, defineViewManifest, type ViewProps } from "./viewRegistry";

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
  return <div data-testid={`loaded-terminal-${resource.terminalId}`}>{resource.terminalId}</div>;
}

function createDisposableSpaceStore() {
  const store = createSpaceStore({ storage: null, persistDebounceMs: 0 });
  return {
    store,
    [Symbol.dispose]: () => {
      store.dispose();
    },
  };
}

function createTestFixtureRegistry(
  terminalLoadSpy = vi.fn(async () => ({ default: TestLazyTerminalView })),
) {
  return createViewRegistry([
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
  ]);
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
  it("preserves keep-alive DOM identity and scroll position across tab switch, temporary layer, and Space switch", async () => {
    await page.viewport(1280, 800);
    using storeHandle = createDisposableSpaceStore();
    const { store } = storeHandle;
    const registry = createTestFixtureRegistry();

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

    const wrapper = document.createElement("div");
    wrapper.style.width = "100vw";
    wrapper.style.height = "100vh";
    await using screen = await render(<ExodusShell store={store} registry={registry} />, {
      container: wrapper,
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
    using storeHandle = createDisposableSpaceStore();
    const { store } = storeHandle;
    const registry = createTestFixtureRegistry(terminalLoadSpy);

    const wrapper = document.createElement("div");
    wrapper.style.width = "100vw";
    wrapper.style.height = "100vh";
    await using screen = await render(
      <ExodusShell store={store} registry={registry} pendingCount={0} />,
      { container: wrapper },
    );

    const topRight = screen.getByTestId("shell-topbar-right").element();
    expect(topRight.children).toHaveLength(0);
    expect(screen.container.querySelector('[data-testid="shell-pending-indicator"]')).toBeNull();

    await screen.rerender(<ExodusShell store={store} registry={registry} pendingCount={4} />);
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

  it("renders GalleryPage across all four themes and five states with zero console errors", async () => {
    using errorCapture = captureBrowserErrors();
    await page.viewport(1440, 900);

    const wrapper = document.createElement("div");
    wrapper.style.width = "100vw";
    wrapper.style.height = "100vh";
    await using screen = await render(<GalleryPage />, { container: wrapper });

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
