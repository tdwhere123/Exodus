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
  type SpaceLayoutServerPort,
  type SpaceStore,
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

function hasReadme(store: SpaceStore): boolean {
  return resourcePanes(store.getSnapshot().activeSpace.saved.resources).some((pane) =>
    pane.views.some((view) => view.resource.kind === "file" && view.resource.path === "README.md"),
  );
}

async function openConflict(storage: ReturnType<typeof memoryStorage>) {
  const store = createSpaceStore({ storage, persistDebounceMs: 0 });
  const before = store.getSnapshot();
  const serverLayout = {
    version: 3,
    activeSpaceId: before.activeSpaceId,
    spaces: before.spaces,
  };
  expect(store.addViewToResources(FILE_REF)).toBe(true);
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
    await expect.element(screen.getByText("Local copy saved. Restore it from Spaces.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Use the saved layout" }));
    await expect
      .element(screen.getByRole("button", { name: "Use the saved layout" }))
      .not.toBeInTheDocument();
    expect(hasReadme(first.store)).toBe(false);
    first.detach();
    first.store.dispose();

    const reopened = createSpaceStore({ storage, persistDebounceMs: 0 });
    await screen.rerender(<LayoutChrome store={reopened} />);
    await userEvent.click(screen.getByTestId("space-switcher-trigger"));
    await userEvent.click(page.getByTestId("space-restore-local-copy"));
    expect(hasReadme(reopened)).toBe(true);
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
    expect(hasReadme(first.store)).toBe(true);
    await userEvent.click(screen.getByTestId("space-switcher-trigger"));
    await expect.element(page.getByTestId("space-restore-local-copy")).not.toBeInTheDocument();
    first.detach();
    first.store.dispose();
  });
});
