import type { AcceptedComposerHandoff } from "@exodus/client-runtime/conversation/composer";
import type { TimelineDisplayRow } from "../timelineState";

export type FeedRow =
  | TimelineDisplayRow
  | { readonly kind: "unread"; readonly key: "unread" }
  | {
      readonly kind: "accepted-send";
      readonly key: string;
      readonly handoff: AcceptedComposerHandoff;
    };

/** Keep learned message heights separate from compact markers and tool groups. */
export function timelineRowType(row: FeedRow) {
  return row.kind === "item" ? row.item.item.type : row.kind;
}

export interface DisplayOrderRange {
  readonly start: number;
  readonly end: number;
}

function rowDisplayOrderRange(row: FeedRow): DisplayOrderRange | null {
  switch (row.kind) {
    case "item":
      return { start: row.item.displayOrder, end: row.item.displayOrder };
    case "changes":
      return { start: row.changes.item.displayOrder, end: row.changes.item.displayOrder };
    case "handoff":
      return row.item ? { start: row.item.displayOrder, end: row.item.displayOrder } : null;
    case "trace": {
      const first = row.items[0];
      const last = row.items.at(-1);
      return first && last ? { start: first.displayOrder, end: last.displayOrder } : null;
    }
    case "fork-anchor":
      return { start: row.anchor.displayOrder, end: row.anchor.displayOrder };
    case "worker-group": {
      const orders = row.anchors.map((anchor) => anchor.displayOrder);
      return orders.length > 0 ? { start: Math.min(...orders), end: Math.max(...orders) } : null;
    }
    case "room":
    case "unread":
    case "accepted-send":
      return null;
  }
}

export function visibleTimelineRows(
  rows: Iterable<{ readonly item: FeedRow }>,
): DisplayOrderRange | null {
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const { item } of rows) {
    const range = rowDisplayOrderRange(item);
    if (!range) continue;
    if (range.start < start) start = range.start;
    if (range.end > end) end = range.end;
  }
  return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null;
}
