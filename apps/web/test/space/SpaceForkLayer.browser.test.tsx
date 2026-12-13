import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { ConversationId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { ExodusShell } from "~/shell/ExodusShell";
import {
  openWorkspaceForkLayer,
  popWorkspaceForkLayer,
} from "~/shell/workspace/useExodusWorkspaceActions";
import { createSpaceStore } from "~/space/spaceStore";
import { defineViewManifest, type ViewProps } from "~/space/viewRegistry";
import { ChatCircle } from "~/ui/icons";

import { render } from "../render";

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
          <button onClick={() => openWorkspaceForkLayer(forkId, "First fork", store)} type="button">
            Open selected fork
          </button>
        </div>
      );
    }
    return (
      <div>
        <p>{conversationId === forkId ? "First fork transcript" : "Child fork transcript"}</p>
        {conversationId === forkId ? (
          <button
            onClick={() => openWorkspaceForkLayer(childId, "Child fork", store)}
            type="button"
          >
            Open continuation
          </button>
        ) : null}
        <button
          data-testid={`return-${conversationId}`}
          onClick={() => popWorkspaceForkLayer(conversationId, store)}
          type="button"
        >
          Return to previous conversation
        </button>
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
  await expect.element(tempBar.getByText("First fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("First fork transcript", { exact: true })).toBeVisible();
  expect(store.getSnapshot().temporaryStack).toHaveLength(1);
  expect(openWorkspaceForkLayer(forkId, "First fork", store)).toBe(true);
  expect(store.getSnapshot().temporaryStack).toHaveLength(1);

  await screen.getByRole("button", { name: "Open continuation" }).click();
  await expect.element(tempBar.getByText("Child fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Child fork transcript", { exact: true })).toBeVisible();
  expect(store.getSnapshot().temporaryStack).toHaveLength(2);
  expect(popWorkspaceForkLayer(forkId, store)).toBe(false);
  expect(
    store.applyDockCommand({
      kind: "move-to-resources",
      identityKey: resourceRefIdentityKey({ kind: "conversation", conversationId: childId }),
      paneIndex: 0,
    }),
  ).toBe(true);
  expect(store.getSnapshot().viewConversationId).toBe(childId);
  expect(popWorkspaceForkLayer(forkId, store)).toBe(false);
  expect(openWorkspaceForkLayer(childId, "Child fork", store)).toBe(true);
  expect(store.getSnapshot().temporaryStack).toHaveLength(2);
  const child = screen.getByText("Child fork transcript", { exact: true });
  await expect.poll(() => child.element().closest('[data-ex-outlet="resources"]')).not.toBeNull();
  await screen.getByTestId(`return-${childId}`).click();
  await expect.element(tempBar.getByText("First fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("First fork transcript", { exact: true })).toBeVisible();

  await screen.getByTestId("temp-layer-back").click();
  await expect.element(tempBar).not.toBeInTheDocument();
  await expect.element(draft).toHaveValue("Preserve this unsent text");
  expect(store.getSnapshot().activeSpace.saved).toEqual(saved);
  expect(store.getSnapshot().temporaryStack).toHaveLength(0);
});
