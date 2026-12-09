import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { useSyncExternalStore } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../render";
import { SpaceSwitcher } from "~/shell/SpaceSwitcher";
import { resourcePanes } from "~/space/spaceLayout";
import { SpaceLayoutConflictNotice } from "~/space/SpaceLayoutConflictNotice";
import {
  createSpaceStore,
  type LocalLayoutRecoveryCopy,
  type SpaceLayoutServerPort,
  type SpaceStore,
  type StorageLike,
} from "~/space/spaceStore";

const FILE_REF = { kind: "file" as const, projectId: "proj-1" as ProjectId, path: "README.md" };

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

function LayoutChrome({ store }: { readonly store: SpaceStore }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return (
    <div data-exodus-shell="">
      <SpaceSwitcher store={store} snapshot={snapshot} />
      <SpaceLayoutConflictNotice store={store} />
    </div>
  );
}

function hasPath(store: SpaceStore, path: string): boolean {
  return resourcePanes(store.getSnapshot().activeSpace.saved.resources).some((pane) =>
    pane.views.some((view) => view.resource.kind === "file" && view.resource.path === path),
  );
}

function documentHas(document: LocalLayoutRecoveryCopy["document"], path: string): boolean {
  return document.spaces.some((space) =>
    resourcePanes(space.saved.resources).some((pane) =>
      pane.views.some((view) => view.resource.kind === "file" && view.resource.path === path),
    ),
  );
}

async function openConflict(storage: StorageLike, path = "README.md") {
  const store = createSpaceStore({ storage, persistDebounceMs: 0 });
  const before = store.getSnapshot();
  const serverLayout = {
    version: 3,
    activeSpaceId: before.activeSpaceId,
    spaces: before.spaces,
  };
  expect(store.addViewToResources({ ...FILE_REF, path })).toBe(true);
  const port: SpaceLayoutServerPort = {
    read: async () => ({ revision: 2, layout: serverLayout, viewOverrides: {} }),
    subscribe: () => () => {},
    put: () => new Promise(() => undefined),
  };
  const detach = store.attachServer(port);
  await expect.poll(() => store.getSnapshot().layoutConflict !== null).toBe(true);
  return { store, detach };
}

describe("local layout recovery", () => {
  it("restores the local copy from Spaces after the saved layout and a reopen", async () => {
    const storage = memoryStorage();
    const first = await openConflict(storage);
    await using screen = await render(<LayoutChrome store={first.store} />, { router: false });
    await userEvent.click(screen.getByRole("button", { name: "Keep a local copy" }));
    await expect
      .element(screen.getByText("Local copy saved. Restore it from Spaces."))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Use the saved layout" }));
    await expect
      .element(screen.getByRole("button", { name: "Use the saved layout" }))
      .not.toBeInTheDocument();
    expect(hasPath(first.store, "README.md")).toBe(false);
    first.detach();
    first.store.dispose();

    const reopened = createSpaceStore({ storage, persistDebounceMs: 0 });
    await screen.rerender(<LayoutChrome store={reopened} />);
    await userEvent.click(screen.getByTestId("space-switcher-trigger"));
    await userEvent.click(page.getByTestId("space-restore-local-copy"));
    expect(hasPath(reopened, "README.md")).toBe(true);
    await expect.element(screen.getByRole("button", { name: "Keep a local copy" })).toBeVisible();
    reopened.dispose();
  });

  it("does not point at the saved layout when the local copy cannot be saved", async () => {
    const storage = memoryStorage();
    storage.setItem = () => {
      throw new Error("quota");
    };
    const first = await openConflict(storage);
    await using screen = await render(<LayoutChrome store={first.store} />, { router: false });
    await userEvent.click(screen.getByRole("button", { name: "Keep a local copy" }));
    await expect
      .poll(() =>
        screen.container
          .querySelector("[data-ex-layout-recovery-feedback]")
          ?.getAttribute("data-ex-layout-recovery-feedback"),
      )
      .toBe("failed");
    const feedback = screen.container.querySelector("[data-ex-layout-recovery-feedback]");
    expect(feedback?.textContent).toContain("was not saved");
    expect(feedback?.textContent?.toLowerCase()).not.toContain("saved layout");
    expect(feedback?.textContent?.toLowerCase()).not.toContain("discard");
    await expect
      .element(screen.getByRole("button", { name: "Use the saved layout" }))
      .not.toBeInTheDocument();
    expect(hasPath(first.store, "README.md")).toBe(true);
    await userEvent.click(screen.getByTestId("space-switcher-trigger"));
    await expect.element(page.getByTestId("space-restore-local-copy")).not.toBeInTheDocument();
    first.detach();
    first.store.dispose();
  });

  it("keeps an unsynced layout when an older local copy is opened", async () => {
    const storage = memoryStorage();
    const first = await openConflict(storage);
    await using screen = await render(<LayoutChrome store={first.store} />, { router: false });
    await userEvent.click(screen.getByRole("button", { name: "Keep a local copy" }));
    expect(first.store.addViewToResources({ ...FILE_REF, path: "NOTES.md" })).toBe(true);
    expect(first.store.getSnapshot().layoutSync).not.toBe("synced");
    await userEvent.click(screen.getByTestId("space-switcher-trigger"));
    await userEvent.click(page.getByTestId("space-restore-local-copy"));
    expect(hasPath(first.store, "NOTES.md")).toBe(true);
    expect(first.store.getSnapshot().localRecoveries).toHaveLength(2);
    await expect.element(page.getByTestId("space-confirm-open-local-copy")).toBeVisible();
    await userEvent.click(page.getByTestId("space-confirm-open-local-copy"));
    expect(hasPath(first.store, "README.md")).toBe(true);
    expect(hasPath(first.store, "NOTES.md")).toBe(false);
    const kept = first.store
      .getSnapshot()
      .localRecoveries.find((copy) => documentHas(copy.document, "NOTES.md"));
    expect(kept).toBeTruthy();
    first.store.flushPersistence();
    first.detach();
    first.store.dispose();

    const reopened = createSpaceStore({ storage, persistDebounceMs: 0 });
    await screen.rerender(<LayoutChrome store={reopened} />);
    const restored = reopened
      .getSnapshot()
      .localRecoveries.find((copy) => documentHas(copy.document, "NOTES.md"));
    expect(restored).toBeTruthy();
    expect(reopened.getSnapshot().layoutSync).not.toBe("synced");
    await userEvent.click(screen.getByTestId("space-switcher-trigger"));
    const restoredId = restored?.id ?? "";
    const restoredTestId =
      reopened.getSnapshot().localRecoveries[0]?.id === restoredId
        ? "space-restore-local-copy"
        : `space-restore-local-copy-${restoredId}`;
    await userEvent.click(page.getByTestId(restoredTestId));
    await userEvent.click(page.getByTestId("space-confirm-open-local-copy"));
    expect(hasPath(reopened, "NOTES.md")).toBe(true);
    reopened.dispose();
  });

  it("keeps both open windows' local copies on shared storage", async () => {
    const clearShared = () => {
      const keys: string[] = [];
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (
          key === "exodus:spaces:v1" ||
          key === "exodus:disabled-views:v1" ||
          key === "exodus:space-layout-conflict:v1" ||
          key === "exodus:space-layout-pending:v1" ||
          key?.startsWith("exodus:space-layout-recovery:v1")
        ) {
          keys.push(key);
        }
      }
      for (const key of keys) localStorage.removeItem(key);
    };
    clearShared();
    const first = await openConflict(localStorage, "README.md");
    const second = await openConflict(localStorage, "NOTES.md");
    try {
      await using screen = await render(
        <div>
          <div data-testid="window-a">
            <LayoutChrome store={first.store} />
          </div>
          <div data-testid="window-b">
            <LayoutChrome store={second.store} />
          </div>
        </div>,
        { router: false },
      );
      await userEvent.click(
        page.getByTestId("window-a").getByRole("button", { name: "Keep a local copy" }),
      );
      await userEvent.click(
        page.getByTestId("window-b").getByRole("button", { name: "Keep a local copy" }),
      );
      expect(first.store.getSnapshot().layoutRecoveryFeedback).toBe("saved");
      expect(second.store.getSnapshot().layoutRecoveryFeedback).toBe("saved");
      first.detach();
      second.detach();
      first.store.dispose();
      second.store.dispose();

      const reopened = createSpaceStore({ storage: localStorage, persistDebounceMs: 0 });
      const copies = reopened.getSnapshot().localRecoveries;
      expect(copies).toHaveLength(2);
      expect(copies.some((copy) => documentHas(copy.document, "README.md"))).toBe(true);
      expect(copies.some((copy) => documentHas(copy.document, "NOTES.md"))).toBe(true);
      await screen.rerender(<LayoutChrome store={reopened} />);
      await userEvent.click(screen.getByTestId("space-switcher-trigger"));
      const labels = [...document.querySelectorAll("[data-ex-space-local-copy]")].map((item) =>
        item.textContent?.trim(),
      );
      expect(labels).toHaveLength(2);
      expect(new Set(labels).size).toBe(2);
      expect(labels.every((label) => label !== undefined && label !== "Local copy")).toBe(true);
      reopened.dispose();
    } finally {
      first.detach();
      second.detach();
      first.store.dispose();
      second.store.dispose();
      clearShared();
    }
  });

  it("keeps both copies selectable after two windows save from the same generation", async () => {
    const clearShared = () => {
      const keys: string[] = [];
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (
          key === "exodus:spaces:v1" ||
          key === "exodus:disabled-views:v1" ||
          key === "exodus:space-layout-conflict:v1" ||
          key === "exodus:space-layout-pending:v1" ||
          key?.startsWith("exodus:space-layout-recovery:v1")
        ) {
          keys.push(key);
        }
      }
      for (const key of keys) localStorage.removeItem(key);
    };
    clearShared();
    let nested = false;
    let secondKeep: (() => boolean) | null = null;
    const shared = {
      getItem: (key: string) => localStorage.getItem(key),
      setItem: (key: string, value: string) => {
        if (key === "exodus:space-layout-recovery:v1" && !nested && secondKeep) {
          nested = true;
          expect(secondKeep()).toBe(true);
        }
        localStorage.setItem(key, value);
      },
      get length() {
        return localStorage.length;
      },
      key: (index: number) => localStorage.key(index),
    };
    const first = await openConflict(shared, "README.md");
    const second = await openConflict(shared, "NOTES.md");
    secondKeep = () => second.store.keepLocalLayout();
    try {
      expect(first.store.keepLocalLayout()).toBe(true);
      expect(nested).toBe(true);
      expect(first.store.getSnapshot().layoutRecoveryFeedback).toBe("saved");
      expect(second.store.getSnapshot().layoutRecoveryFeedback).toBe("saved");
      first.detach();
      second.detach();
      first.store.dispose();
      second.store.dispose();

      const left = createSpaceStore({ storage: localStorage, persistDebounceMs: 0 });
      const right = createSpaceStore({ storage: localStorage, persistDebounceMs: 0 });
      const copies = left.getSnapshot().localRecoveries;
      const savedIds = copies.map((copy) => copy.id);
      expect(copies).toHaveLength(2);
      expect(copies.some((copy) => documentHas(copy.document, "README.md"))).toBe(true);
      expect(copies.some((copy) => documentHas(copy.document, "NOTES.md"))).toBe(true);
      expect(right.getSnapshot().localRecoveries.map((copy) => copy.id)).toEqual(savedIds);
      await using _screen = await render(
        <div>
          <div data-testid="window-a">
            <LayoutChrome store={left} />
          </div>
          <div data-testid="window-b">
            <LayoutChrome store={right} />
          </div>
        </div>,
        { router: false },
      );
      const copyTestId = (index: number, id: string) =>
        index === 0 ? "space-restore-local-copy" : `space-restore-local-copy-${id}`;
      for (const windowId of ["window-a", "window-b"]) {
        await userEvent.click(page.getByTestId(windowId).getByTestId("space-switcher-trigger"));
        for (const [index, copy] of copies.entries()) {
          const button = page.getByTestId(copyTestId(index, copy.id));
          await expect.element(button).toBeVisible();
          await userEvent.click(button);
        }
        await userEvent.click(page.getByTestId(windowId).getByTestId("space-switcher-trigger"));
      }
      for (const store of [left, right]) {
        const ids = new Set(store.getSnapshot().localRecoveries.map((copy) => copy.id));
        expect(savedIds.every((id) => ids.has(id))).toBe(true);
      }
      left.dispose();
      right.dispose();
    } finally {
      first.detach();
      second.detach();
      first.store.dispose();
      second.store.dispose();
      clearShared();
    }
  });
});
