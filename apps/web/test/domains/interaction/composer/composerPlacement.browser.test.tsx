import { ConversationId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ComposerPlacementToggle } from "~/domains/interaction/composer/ExodusComposer";
import {
  setComposerMode,
  useComposerMode,
} from "~/domains/interaction/composer/composerProjection";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { useConversationDraft } from "~/domains/interaction/target/useInteractionTarget";

import { render } from "../../../render";

const conversationId = ConversationId.make("composer-placement-browser-test");
const draftText = "Do not lose this draft";

function DraftProbe() {
  const mode = useComposerMode();
  const draft = useConversationDraft(conversationId);
  return (
    <>
      <ComposerPlacementToggle />
      <div
        key={mode}
        data-composer-placement={mode === "floating" ? "float" : "dock"}
        data-composer-conversation={conversationId}
      >
        <textarea
          aria-label="Draft"
          data-slot="composer-input"
          value={draft?.text ?? ""}
          onChange={(event) =>
            defaultInteractionTargetStore.setDraftText(conversationId, event.currentTarget.value)
          }
        />
      </div>
    </>
  );
}

it("returns the same draft, selection and focus when its editor remounts in either placement", async () => {
  const store = defaultInteractionTargetStore;
  store.setExplicitTarget({ conversationId }, "user-select");
  setComposerMode("docked");
  try {
    await using screen = await render(<DraftProbe />, { router: false });
    const draft = screen.getByRole("textbox", { name: "Draft" });
    const currentDraft = () => screen.container.querySelector<HTMLTextAreaElement>("textarea")!;
    await draft.fill(draftText);
    currentDraft().setSelectionRange(3, 7, "backward");

    await screen.getByRole("button", { name: "Float composer" }).click();
    await expect.element(draft).toHaveFocus();
    await expect.element(draft).toHaveValue(draftText);
    expect(currentDraft().selectionStart).toBe(3);
    expect(currentDraft().selectionEnd).toBe(7);
    expect(currentDraft().selectionDirection).toBe("backward");

    const dock = screen.getByRole("button", { name: "Dock composer" });
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(dock).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(draft).toHaveFocus();
    await expect.element(draft).toHaveValue(draftText);
    expect(currentDraft().selectionStart).toBe(3);
    expect(currentDraft().selectionEnd).toBe(7);
  } finally {
    setComposerMode("docked");
    store.clearDraft(conversationId);
    store.setExplicitTarget(null, "command");
    store.flushPersistence();
    window.localStorage.removeItem(`exodus:interaction-draft:v1:${conversationId}`);
  }
});
