import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";

import { enqueuePendingHistoryJump } from "~/domains/conversation/history/historyNavigationSignals";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore } from "~/space/spaceStore";

import type { AttentionRow } from "./attentionController";

export function openWorkSource(selected: ResourceRef, resource = selected, label?: string) {
  const opened = defaultSpaceStore.openResourceInTemporaryLayer(resource, {
    container: resource.kind === "conversation" ? "activity" : "resources",
    ...(label === undefined ? {} : { label }),
  });
  // A conversation supplied only as a fallback can be inspected without retargeting the composer.
  if (
    opened &&
    selected.kind === "conversation" &&
    resource.kind === "conversation" &&
    resource.conversationId === selected.conversationId
  ) {
    defaultInteractionTargetStore.setExplicitTarget(
      { conversationId: selected.conversationId },
      "user-select",
    );
  }
  return opened;
}

export function openAttentionSource(
  row: AttentionRow,
  environmentId: EnvironmentId | null,
  openResource: (resource: ResourceRef) => boolean | void,
): boolean {
  const target = row.item.target;
  if (openResource(target) === false) return false;
  if (target.kind !== "conversation" || environmentId === null || !row.sourceAnchor) return true;
  enqueuePendingHistoryJump({
    environmentId,
    conversationId: target.conversationId,
    anchor: row.sourceAnchor,
    intent: "source-link",
  });
  return true;
}
