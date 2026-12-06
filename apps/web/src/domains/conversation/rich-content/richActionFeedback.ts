import type { RichViewActionReceipt } from "@exodus/contracts/content";

import type { RichComponentActionFeedback } from "./registry/richContentRegistry";

export function feedbackWithReceipts(
  local: Readonly<Record<string, RichComponentActionFeedback>>,
  receipts: readonly RichViewActionReceipt[],
  viewId: string | null,
): Readonly<Record<string, RichComponentActionFeedback>> {
  const next = { ...local };
  for (const receipt of receipts) {
    if (viewId !== null && receipt.viewId !== viewId) continue;
    const current = next[receipt.componentId];
    if (current?.status === "submitting" && current.actionId !== receipt.actionId) continue;
    if (
      current?.status === "committed" &&
      current.receipt.actionId !== receipt.actionId &&
      current.receipt.acceptedAt >= receipt.acceptedAt
    )
      continue;
    next[receipt.componentId] = { status: "committed", receipt };
  }
  return next;
}
