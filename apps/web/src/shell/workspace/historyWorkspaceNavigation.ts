import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import {
  consumePendingHistoryJump,
  discardPendingHistoryJumpOutsideConversation,
  enqueuePendingHistoryJump,
  readPendingHistoryJump,
  resolveHistoryJumpPlan,
  subscribePendingHistoryJump,
} from "~/domains/conversation/history/historyNavigationSignals";
import type { TimelineSlotControls } from "~/domains/conversation/timeline/ConversationTimelineView";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { toastManager } from "~/ui/layout/toast";

import { focusWorkspaceConversation } from "./useExodusWorkspaceActions";

let focusedConversation = defaultInteractionTargetStore.getActiveTarget()?.conversationId ?? null;
defaultInteractionTargetStore.subscribe(() => {
  const next = defaultInteractionTargetStore.getActiveTarget()?.conversationId ?? null;
  if (next === focusedConversation) return;
  focusedConversation = next;
  discardPendingHistoryJumpOutsideConversation(next);
});

export function useOpenWorkspaceHistory() {
  const gt = useGT();
  return ({
    target,
    domainState,
    environmentId,
    current,
    intent,
    returnTo,
  }: {
    readonly target: HistoryLinkTarget;
    readonly domainState: DomainProjectionState | undefined;
    readonly environmentId: EnvironmentId | null;
    readonly intent?: "source-link";
    readonly returnTo?: HistoryLinkTarget | undefined;
    readonly current?: {
      readonly conversationId: ConversationId;
      readonly openAnchor: TimelineSlotControls["openAnchor"];
    };
  }) => {
    const plan = domainState && resolveHistoryJumpPlan({ target, domainState });
    if (!plan || plan.kind === "unavailable" || environmentId === null) {
      toastManager.add({ type: "error", title: gt("Unable to open referenced history.") });
      return;
    }
    const inCurrentConversation = current?.conversationId === plan.conversationId;
    const jump =
      plan.kind === "anchor" && !inCurrentConversation
        ? {
            environmentId,
            conversationId: plan.conversationId,
            anchor: plan.anchor,
            ...(intent ? { intent } : {}),
            ...(returnTo ? { returnTo } : {}),
          }
        : null;
    enqueuePendingHistoryJump(jump);
    if (inCurrentConversation) {
      if (plan.kind === "anchor")
        current.openAnchor(plan.anchor, { revealLoaded: true, ...(returnTo ? { returnTo } : {}) });
    } else {
      focusWorkspaceConversation(plan.conversationId);
    }
  };
}

export function usePendingWorkspaceHistoryJump({
  environmentId,
  conversationId,
  visible,
  controls,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly visible: boolean;
  readonly controls: Pick<TimelineSlotControls, "canOpenAnchor" | "openAnchor"> & {
    readonly items: readonly Pick<
      TimelineSlotControls["items"][number],
      "bindingId" | "turnItemId"
    >[];
  };
}) {
  const snapshot = () => readPendingHistoryJump(environmentId, conversationId);
  const jump = useSyncExternalStore(subscribePendingHistoryJump, snapshot, snapshot);
  const openAnchor = useEffectEvent(controls.openAnchor);
  const { canOpenAnchor, items } = controls;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Deliver one citation once its destination timeline is visible and can anchor.
  useEffect(() => {
    if (!visible || !canOpenAnchor || !jump) return;
    // Preserve the cached view for passive navigation. An explicit search
    // result must jump even when its message is loaded but offscreen.
    if (jump.intent === undefined && nativeHistoryJumpIsLoaded(jump.anchor, items)) {
      consumePendingHistoryJump(jump);
      return;
    }
    if (consumePendingHistoryJump(jump)) {
      const revealLoaded =
        jump.intent === "source-link" ||
        (jump.intent === "search-result" && "bindingId" in jump.anchor);
      openAnchor(
        jump.anchor,
        revealLoaded
          ? { revealLoaded: true, ...(jump.returnTo ? { returnTo: jump.returnTo } : {}) }
          : undefined,
      );
    }
  }, [visible, canOpenAnchor, jump, items]);
}

function nativeHistoryJumpIsLoaded(
  anchor: NonNullable<ReturnType<typeof readPendingHistoryJump>>["anchor"],
  items: readonly Pick<TimelineSlotControls["items"][number], "bindingId" | "turnItemId">[],
): boolean {
  if (!("bindingId" in anchor) || !("turnItemId" in anchor)) return false;
  return items.some(
    (item) => item.bindingId === anchor.bindingId && item.turnItemId === anchor.turnItemId,
  );
}
