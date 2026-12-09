import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import {
  RichViewActionReceipt,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";

import type { RichComponentActionFeedback } from "./registry/richContentRegistry";

const decodeReceipt = Schema.decodeUnknownOption(RichViewActionReceipt);

/** A decoded acknowledgement of some other operation is not evidence for this one. */
export function matchingActionReceipt(value: unknown, envelope: RichViewServerActionEnvelope) {
  const decoded = decodeReceipt(value);
  if (Option.isNone(decoded)) return null;
  const receipt = decoded.value;
  return receipt.actionId === envelope.actionId &&
    receipt.viewId === envelope.viewId &&
    receipt.componentId === envelope.componentId &&
    receipt.sourceVersion === envelope.sourceVersion &&
    receipt.actionKind === envelope.actionKind
    ? receipt
    : null;
}

export function feedbackWithReceipts(
  local: Readonly<Record<string, RichComponentActionFeedback>>,
  receipts: readonly RichViewActionReceipt[],
  view: { readonly viewId: string; readonly sourceVersion: number } | null,
): Readonly<Record<string, RichComponentActionFeedback>> {
  const next = { ...local };
  for (const receipt of receipts) {
    if (
      view === null ||
      receipt.viewId !== view.viewId ||
      receipt.sourceVersion !== view.sourceVersion
    )
      continue;
    const current = next[receipt.componentId];
    if (
      (current?.status === "submitting" || current?.status === "error") &&
      current.actionId !== undefined &&
      current.actionId !== receipt.actionId
    )
      continue;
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
