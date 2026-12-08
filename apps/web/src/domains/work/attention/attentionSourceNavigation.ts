import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";

import { enqueuePendingHistoryJump } from "~/domains/conversation/history/historyNavigationSignals";

import type { AttentionRow } from "./attentionController";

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
