import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { BackgroundWorkWorkspace } from "~/domains/work/background/BackgroundWorkResourceView";
import { ExodusShell } from "~/shell/ExodusShell";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createViewRef } from "~/space/spaceLayout";
import { createSpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { domainWithRunningAndPublishedWork } from "../domains/work/attention/attentionFixtures";
import { render } from "../render";

function widgetFixture(View: (props: ViewProps<"background-work">) => React.JSX.Element) {
  const store = createSpaceStore({
    storage: null,
    viewManifests: EXODUS_VIEW_MANIFESTS.map((manifest) => {
      if (manifest.kind === "background-work")
        return { ...manifest, load: async () => ({ default: View }) };
      if (manifest.kind === "contacts" || manifest.kind === "conversation")
        return { ...manifest, load: async () => ({ default: () => null }) };
      return manifest;
    }),
  });
  const view = createViewRef({ kind: "background-work", filter: {} });
  expect(
    store.applyDockCommand({
      kind: "float-view",
      identityKey: view.identityKey,
      openResource: view.resource,
    }),
  ).toBe(true);
  return { store, [Symbol.dispose]: () => store.dispose() };
}

function fullViewportContainer() {
  const container = document.createElement("div");
  container.style.cssText = "width:100vw;height:100vh";
  return container;
}

it("expands a widget in the same view and restores the compact bounds and draft", async () => {
  await page.viewport(1280, 800);
  function TestWidget({ compact }: ViewProps<"background-work">) {
    const [draft, setDraft] = useState("");
    return compact ? (
      <button type="button" onClick={compact.expand}>
        Inspect work
      </button>
    ) : (
      <input
        aria-label="Worker reply"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
    );
  }
  using fixture = widgetFixture(TestWidget);
  const { store } = fixture;
  const pane = store.getSnapshot().effectiveLayout.floating[0]!;
  const bounds = { x: 735, y: 372, width: 332, height: 256 };
  store.updateFloatingBounds(pane.paneId, bounds);
  await using screen = await render(<ExodusShell store={store} />, {
    container: fullViewportContainer(),
  });
  const inspect = screen.getByRole("button", { name: "Inspect work" });
  await inspect.click();
  const reply = screen.getByRole("textbox", { name: "Worker reply" });
  await userEvent.fill(reply, "Keep this question");
  const floating = reply.element().closest<HTMLElement>("[data-ex-floating-pane]")!;
  expect(floating.style.width).toBe("640px");
  expect(floating.querySelector("[data-ex-floating-handle]")).toBeNull();
  await screen.getByRole("button", { name: "Collapse", exact: true }).click();
  await expect.element(inspect).toBeVisible();
  expect(floating.style.width).toBe("332px");
  expect(store.getSnapshot().effectiveLayout.floating).toMatchObject([{ bounds }]);
  await screen.getByRole("button", { name: "Expand", exact: true }).click();
  await expect.element(reply).toHaveValue("Keep this question");
  await screen.getByRole("button", { name: "Minimize", exact: true }).click();
  await screen.getByRole("button", { name: "Restore window Background Work" }).click();
  await expect.element(inspect).toBeVisible();
  await screen.getByRole("button", { name: "Dock back" }).click();
  expect(store.getSnapshot().effectiveLayout.floating).toHaveLength(0);
  await expect.element(reply).toHaveValue("Keep this question");
});

it("opens the selected Worker in place and closes only the view", async () => {
  await page.viewport(1280, 800);
  const dispatch = vi.fn(async () => true);
  const selected = vi.fn();
  using fixture = widgetFixture(({ compact, resource }) => (
    <BackgroundWorkWorkspace
      compact={compact}
      initialFilter={resource.filter}
      domainState={domainWithRunningAndPublishedWork}
      dispatchCommand={dispatch}
      onSelectedWorkItemChange={selected}
    />
  ));
  const { store } = fixture;
  await using screen = await render(<ExodusShell store={store} />, {
    container: fullViewportContainer(),
  });
  const running = screen.getByRole("button", { name: /Investigate build/ }).first();
  await expect.element(running).toBeVisible();
  expect(dispatch).not.toHaveBeenCalled();
  await running.click();
  expect(selected).toHaveBeenCalledWith("work:item");
  await expect.element(screen.getByRole("button", { name: "Collapse", exact: true })).toBeVisible();
  await expect.poll(() => dispatch.mock.calls.length).toBe(1);
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      command: "work.markUserViewed",
      payload: expect.objectContaining({ deliveryId: "delivery:result" }),
    }),
  );
  await screen.getByRole("button", { name: "Collapse", exact: true }).click();
  await expect.element(running).toBeVisible();
  await running.click();
  await screen.getByRole("button", { name: "Collapse", exact: true }).click();
  await screen.getByRole("button", { name: "Close", exact: true }).click();
  expect(store.getSnapshot().effectiveLayout.floating).toHaveLength(0);
  expect(dispatch).toHaveBeenCalledTimes(1);
});
