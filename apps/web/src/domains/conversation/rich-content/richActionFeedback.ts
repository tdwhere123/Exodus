import type { RichAnyView } from "@exodus/client-runtime/content";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import { resolveExodusMcpToolId } from "@exodus/shared/exodusMcpToolPresentation";
import * as Cause from "effect/Cause";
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

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

export function unwrapToolOutput(output: unknown): Readonly<Record<string, unknown>> | null {
  const root = asRecord(output);
  if (root === null) return null;
  const nestedData = asRecord(root.data);
  if (nestedData !== null) return nestedData;
  const structured = asRecord(root.structuredContent);
  if (structured !== null) return structured;
  return root;
}

function readL2ViewId(output: Readonly<Record<string, unknown>>): string | null {
  if (typeof output.viewId === "string" && output.viewId.trim().length > 0) {
    return output.viewId.trim();
  }
  const nestedView = asRecord(output.view);
  if (
    nestedView !== null &&
    typeof nestedView.viewId === "string" &&
    nestedView.viewId.trim().length > 0
  ) {
    return nestedView.viewId.trim();
  }
  return null;
}

/** A tool result identifies a view; only the current conversation's persisted replay supplies its contents. */
export function resolveTimelineRichView(
  row: TimelineWindowItem,
  persistedViewsById?: ReadonlyMap<string, RichAnyView>,
): RichAnyView | string | null {
  const { item } = row;
  if (item.type !== "dynamic_tool") return null;
  const tool = resolveExodusMcpToolId(item.toolName);
  const proposal = tool === "exodus_workflow_propose" || tool === "exodus_automation_propose";
  if (tool !== "exodus_ui" && !proposal) return null;
  const output = unwrapToolOutput(item.output);
  const ref = output && proposal ? asRecord(output.ref) : null;
  const id =
    output === null || output.isError === true
      ? null
      : (readL2ViewId(output) ?? (ref ? readL2ViewId(ref) : null));
  return id === null ? null : (persistedViewsById?.get(id) ?? id);
}

export function isAuthorizationFailure(result: unknown): boolean {
  if (
    typeof result !== "object" ||
    result === null ||
    !("_tag" in result) ||
    result._tag !== "Failure" ||
    !("cause" in result)
  )
    return false;
  const failure = Cause.isCause(result.cause) ? Cause.squash(result.cause) : result.cause;
  return (
    typeof failure === "object" &&
    failure !== null &&
    "_tag" in failure &&
    (failure._tag === "EnvironmentAuthorizationError" || failure._tag === "permission_denied")
  );
}
