import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { ConversationId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { ForkHeaderBar } from "~/domains/conversation/fork/ForkHeaderBar";
import { ExodusShell } from "~/shell/ExodusShell";
import {
  openWorkspaceForkLayer,
  popWorkspaceForkLayer,
} from "~/shell/workspace/useExodusWorkspaceActions";
import { createSpaceStore } from "~/space/spaceStore";
import { defineViewManifest, type ViewProps } from "~/space/viewRegistry";
import { ChatCircle } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";

import { act, render } from "../render";

it("opens a Fork over the original draft and returns through nested Forks without changing the saved Space", async () => {
  await page.viewport(1280, 800);
  const originId = ConversationId.make("main-with-draft");
  const forkId = ConversationId.make("first-fork");
  const childId = ConversationId.make("child-fork");

  function View({ resource: { conversationId } }: ViewProps<"conversation">) {
    if (conversationId === originId) {
      return (
        <div>
          <textarea aria-label="Original draft" />
          <button onClick={() => openWorkspaceForkLayer(forkId, store)} type="button">
            Open selected fork
          </button>
        </div>
      );
    }
    return (
      <div>
        <p>{conversationId === forkId ? "First fork transcript" : "Child fork transcript"}</p>
        {conversationId === forkId ? (
          <button onClick={() => openWorkspaceForkLayer(childId, store)} type="button">
            Open continuation
          </button>
        ) : null}
        <ForkHeaderBar
          title={conversationId + " · 分支详情".repeat(18)}
          projectName="Exodus"
          sourceLabel="Main"
          modeBadge={<span>Summary continuation</span>}
          statusBadge={<span>Active</span>}
          modelControlSlot={
            <div data-slot="fork-layer-model-indicator">
              <Badge size="sm" variant="secondary" data-slot="fork-layer-model-badge">
                <span>Default: {"long-model-identifier".repeat(6)}</span>
              </Badge>
            </div>
          }
          backLabel={`Return from ${conversationId}`}
          onBack={() => popWorkspaceForkLayer(conversationId, store)}
          onBringBack={() => {}}
        />
      </div>
    );
  }

  const store = createSpaceStore({
    storage: null,
    viewManifests: [
      defineViewManifest({
        kind: "conversation",
        domain: "conversation",
        title: (resource) => resource.conversationId,
        icon: ChatCircle,
        containers: ["activity", "resources"],
        identityKey: resourceRefIdentityKey,
        persistenceKey: resourceRefIdentityKey,
        keepAlive: true,
        load: async () => ({ default: View }),
        defaultEnabled: true,
        disableable: false,
      }),
    ],
  });
  using _fixture = { [Symbol.dispose]: () => store.dispose() };
  const saved = store.getSnapshot().activeSpace.saved;
  const host = document.createElement("div");
  host.style.width = "100vw";
  host.style.height = "100vh";

  await using screen = await render(<ExodusShell store={store} activeConversationId={originId} />, {
    container: host,
  });
  const draft = screen.getByRole("textbox", { name: "Original draft" });
  await draft.fill("Preserve this unsent text");
  await screen.getByRole("button", { name: "Open selected fork" }).click();
  const tempBar = screen.getByTestId("shell-temporary-layer-bar");
  await expect.element(tempBar).not.toBeInTheDocument();
  await expect.element(screen.getByText("First fork transcript", { exact: true })).toBeVisible();
  expect(store.getSnapshot().temporaryStack).toHaveLength(1);
  expect(openWorkspaceForkLayer(forkId, store)).toBe(true);
  expect(store.getSnapshot().temporaryStack).toHaveLength(1);

  await screen.getByRole("button", { name: "Open continuation" }).click();
  await expect.element(tempBar).not.toBeInTheDocument();
  await expect.element(screen.getByText("Child fork transcript", { exact: true })).toBeVisible();
  expect(store.getSnapshot().temporaryStack).toHaveLength(2);
  expect(popWorkspaceForkLayer(forkId, store)).toBe(false);
  // Move the Fork in the same turn as the layout narrows, before the browser can
  // deliver a ResizeObserver notification. The explicit open must not be consumed
  // against the previously measured dock width.
  await act(() => {
    host.style.width = "660px";
    expect(host.querySelector("[data-ex-workspace-stage]")?.clientWidth).toBeLessThan(701);
    expect(
      store.applyDockCommand({
        kind: "move-to-resources",
        identityKey: resourceRefIdentityKey({ kind: "conversation", conversationId: childId }),
        paneIndex: 0,
      }),
    ).toBe(true);
  });
  await expect
    .element(
      screen
        .getByRole("dialog", { name: "Resource panel" })
        .getByText("Child fork transcript", { exact: true }),
    )
    .toBeVisible();
  expect(store.getSnapshot().viewConversationId).toBe(childId);
  host.style.width = "100vw";
  await expect.poll(() => host.querySelector("[data-ex-sheet-panel]")).toBeNull();
  expect(document.activeElement?.closest("[data-ex-resources-panel]")).not.toBeNull();
  expect(store.getSnapshot().viewConversationId).toBe(childId);
  expect(popWorkspaceForkLayer(forkId, store)).toBe(false);
  expect(openWorkspaceForkLayer(childId, store)).toBe(true);
  expect(store.getSnapshot().temporaryStack).toHaveLength(2);
  const child = screen.getByText("Child fork transcript", { exact: true });
  await expect.poll(() => child.element().closest('[data-ex-outlet="resources"]')).not.toBeNull();
  const menu = screen.getByTestId("space-switcher-trigger");
  const arranged = store.getSnapshot().effectiveLayout;
  await menu.click();
  await page.getByRole("menuitem", { name: "Save as new space" }).click();
  const copy = store.getSnapshot().activeSpace;
  expect(copy.isDefault).toBe(false);
  expect(copy.saved).toEqual(arranged);
  expect(store.getSnapshot().viewConversationId).toBe(childId);
  expect(store.getSnapshot().temporaryStack).toHaveLength(0);
  await expect.poll(() => child.element().closest('[data-ex-outlet="resources"]')).not.toBeNull();
  await menu.click();
  await expect.element(page.getByTestId("space-update-current")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("temp-layer-back")).not.toBeInTheDocument();
  await page.getByTestId("space-option-default").click();
  expect(store.getSnapshot().activeSpace.saved).toEqual(saved);
  expect(store.getSnapshot().temporaryStack).toHaveLength(2);
  const back = screen.getByRole("button", { name: `Return from ${childId}` });
  const details = screen.getByRole("button", { name: new RegExp(`Branch details: ${childId}`) });
  (details.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Summary continuation", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Project", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Exodus", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/Default: long-model-identifier/)).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(details).toHaveFocus();
  await expect
    .poll(() => {
      const header = back.element().closest<HTMLElement>('[data-slot="fork-header"]')!;
      return header.scrollWidth <= header.clientWidth;
    })
    .toBe(true);
  await back.click();
  expect(store.getSnapshot().temporaryStack).toHaveLength(1);
  await expect.element(screen.getByText("First fork transcript", { exact: true })).toBeVisible();

  await menu.click();
  await page.getByRole("menuitem", { name: "Back to previous layout" }).click();
  await expect.element(tempBar).not.toBeInTheDocument();
  await expect.element(draft).toHaveValue("Preserve this unsent text");
  expect(store.getSnapshot().activeSpace.saved).toEqual(saved);
  expect(store.getSnapshot().temporaryStack).toHaveLength(0);
  await menu.click();
  await page.getByTestId(`space-option-${copy.id}`).click();
  await expect.element(child).toBeVisible();
  expect(store.getSnapshot().effectiveLayout).toEqual(arranged);
});
