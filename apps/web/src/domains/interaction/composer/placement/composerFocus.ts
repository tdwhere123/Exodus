import type { ConversationId } from "@exodus/contracts/protocol/identity";
import type { FloatingBounds } from "~/space/spaceLayout";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "../../target/interactionTargetStore";
import { readCurrentComposer, setComposerMode } from "./composerPlacement";

function visibleComposerInput(placement: "dock" | "float", conversationId: ConversationId) {
  const inputs = document.querySelectorAll<HTMLTextAreaElement>(
    `[data-composer-placement="${placement}"] [data-slot="composer-input"]`,
  );
  return Array.from(inputs).find(
    (input) =>
      input.closest<HTMLElement>("[data-composer-conversation]")?.dataset.composerConversation ===
        conversationId &&
      !input.disabled &&
      !input.readOnly &&
      input.getClientRects().length > 0 &&
      input.closest('[inert], [aria-hidden="true"]') === null,
  );
}

let latestPlacementChange = 0;

/** Move the editor without leaving keyboard users or the draft caret behind. */
export function changeComposerPlacement(
  mode: "docked" | "floating",
  space: SpaceStore = defaultSpaceStore,
  targetStore: InteractionTargetStore = defaultInteractionTargetStore,
  initialBounds?: FloatingBounds,
) {
  const previousMode = readCurrentComposer(space).mode;
  if (previousMode === mode && !initialBounds) return;
  const revision = ++latestPlacementChange;
  const target = targetStore.getActiveTarget();
  const conversationId = target?.conversationId;
  const spaceId = space.getSnapshot().activeSpaceId;
  const previous = conversationId
    ? visibleComposerInput(previousMode === "docked" ? "dock" : "float", conversationId)
    : undefined;
  const selection = previous
    ? ([previous.selectionStart, previous.selectionEnd, previous.selectionDirection] as const)
    : undefined;
  setComposerMode(mode, space, initialBounds);
  if (!conversationId) return;

  // The two placements are alternate React trees. Wait for the destination to commit.
  const focus = (retry: boolean) => {
    if (
      revision !== latestPlacementChange ||
      targetStore.getActiveTarget() !== target ||
      space.getSnapshot().activeSpaceId !== spaceId ||
      readCurrentComposer(space).mode !== mode
    )
      return;
    const input = visibleComposerInput(mode === "docked" ? "dock" : "float", conversationId);
    if (!input) {
      if (retry) requestAnimationFrame(() => focus(false));
      return;
    }
    input.focus({ preventScroll: true });
    if (selection) input.setSelectionRange(...selection);
  };
  requestAnimationFrame(() => focus(true));
}

/** Quick ask may reveal the explicit target, but never borrow a different pane's editor. */
export function requestComposerFocus(
  conversationId: ConversationId,
  space: SpaceStore,
  targets: InteractionTargetStore,
) {
  const input =
    visibleComposerInput("dock", conversationId) ?? visibleComposerInput("float", conversationId);
  if (input) {
    latestPlacementChange++;
    input.focus({ preventScroll: true });
  } else if (targets.getActiveTarget()?.conversationId === conversationId) {
    changeComposerPlacement("floating", space, targets);
  }
}
