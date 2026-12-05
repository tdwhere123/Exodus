import { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";

import { requestComposerFocus } from "~/domains/interaction/composer/composerProjection";
import {
  fileInlineSelectionSource,
  InlineSelectionRoot,
} from "~/domains/interaction/selection/InlineSelectionRoot";
import { InlineSelectionHost } from "~/domains/interaction/selection/InlineSelectionHost";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { createDefaultSpaceLayout, withComposerSlot } from "~/space/spaceLayout";
import type { SpaceStore } from "~/space/spaceStore";

import { act, render } from "../../../render";

const conversationId = ConversationId.make("main-browser-selection");
const projectId = ProjectId.make("research");

function memorySpace() {
  let composer = createDefaultSpaceLayout().composer;
  const store = {
    getSnapshot: () => ({
      activeSpace: { saved: withComposerSlot(createDefaultSpaceLayout(), composer) },
    }),
    subscribe: () => () => {},
    updateSavedLayout: (
      updater: (
        layout: ReturnType<typeof createDefaultSpaceLayout>,
      ) => ReturnType<typeof createDefaultSpaceLayout>,
    ) => {
      composer = updater(withComposerSlot(createDefaultSpaceLayout(), composer)).composer;
    },
  };
  return { store: store as unknown as SpaceStore, read: () => composer };
}

it("puts a real excerpt on the current target and can focus the composer without sending", async () => {
  const interaction = createInteractionTargetStore({ storage: null });
  interaction.setExplicitTarget({ conversationId }, "user-select");
  interaction.setDraftText(conversationId, "unsent note");
  const space = memorySpace();
  await using screen = await render(
    <>
      <InlineSelectionHost layout={createDefaultSpaceLayout()} store={interaction} />
      <InlineSelectionRoot
        source={fileInlineSelectionSource({
          path: "src/app.ts",
          projectId,
          getText: () => "export const value = 1;\nreturn value;",
        })}
      >
        <p>export const value = 1;</p>
      </InlineSelectionRoot>
      <div data-composer-placement="dock">
        <textarea data-slot="composer-input" aria-label="Message composer" />
      </div>
    </>,
    { router: false },
  );

  const sample = screen.container.querySelector("p");
  if (!sample) throw new Error("missing sample text");
  await act(async () => {
    const range = document.createRange();
    range.selectNodeContents(sample);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    sample.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 24, clientY: 24 }),
    );
  });

  const bring = screen.getByRole("button", { name: "Bring into conversation" });
  await expect.element(bring).toBeVisible();
  await bring.click();

  expect(interaction.getActiveTarget()).toEqual({ conversationId });
  expect(interaction.getDraft(conversationId)?.text).toBe("unsent note");
  expect(interaction.getDraft(conversationId)?.selection).toMatchObject({
    excerpt: "export const value = 1;",
    range: { startLine: 1, endLine: 1 },
    resource: { kind: "file", path: "src/app.ts" },
  });

  interaction.setDraftText(conversationId, "unsent note");
  await act(async () => {
    const range = document.createRange();
    range.selectNodeContents(sample);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    sample.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 24, clientY: 24 }),
    );
  });
  await screen.getByRole("button", { name: "Quick ask" }).click();
  expect(document.activeElement).toBe(screen.container.querySelector("textarea"));
  expect(space.read().mode).toBe("docked");
  expect(interaction.getActiveTarget()).toEqual({ conversationId });
  expect(interaction.getDraft(conversationId)?.text).toBe("unsent note");
  requestComposerFocus(space.store);
  expect(space.read().mode).toBe("docked");
});
