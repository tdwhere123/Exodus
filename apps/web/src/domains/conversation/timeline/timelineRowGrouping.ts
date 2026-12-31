import type {
  ForkAnchorL1,
  RoomMessage,
  TimelineAnchorL1,
  TimelineWindowItem,
  WorkerDispatchAnchorL1,
} from "@exodus/contracts/conversation";
import type { AnchorId, BindingId, TurnItemId } from "@exodus/contracts/protocol/identity";

import type { TimelineHandoff } from "../handoff/handoffTypes";
import { isExecutionTraceItem } from "../trace/traceStepMapping";

export type TimelineAnchorTarget =
  | { readonly anchorId: AnchorId }
  | { readonly bindingId: BindingId; readonly turnItemId: TurnItemId }
  | { readonly roomMessageKey: string };

type HandoffSource = { readonly target: TimelineAnchorTarget; readonly preview: string };

export interface TimelineDiffTarget {
  readonly item: TimelineWindowItem;
  readonly path?: string;
}

export interface TimelineFileTarget {
  readonly item: TimelineWindowItem;
  readonly path: string;
}

export type RecordedTurnEdit = Extract<TimelineWindowItem["item"], { type: "file_change" }>;

export interface TimelineChanges {
  readonly item: TimelineWindowItem;
  readonly recordedEdits: readonly RecordedTurnEdit[];
  readonly fileCount: number;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly files: readonly {
    /** Without a checkpoint each file links to its own receipt, not the last edit of the run. */
    readonly source?: TimelineWindowItem;
    readonly path: string;
    readonly additions: number | null;
    readonly deletions: number | null;
  }[];
}

export type TimelineDisplayRow =
  | {
      readonly kind: "item";
      readonly key: string;
      readonly item: TimelineWindowItem;
      readonly interruptRequestKey?: string;
    }
  | { readonly kind: "trace"; readonly key: string; readonly items: readonly TimelineWindowItem[] }
  | { readonly kind: "room"; readonly key: string; readonly message: RoomMessage }
  | {
      readonly kind: "handoff";
      readonly key: string;
      readonly handoff: TimelineHandoff;
      readonly projectHandoffAnchorId?: AnchorId;
      readonly source?: HandoffSource;
      readonly item?: TimelineWindowItem;
    }
  | { readonly kind: "changes"; readonly key: string; readonly changes: TimelineChanges }
  | { readonly kind: "fork-anchor"; readonly key: string; readonly anchor: ForkAnchorL1 }
  | {
      readonly kind: "worker-group";
      readonly key: string;
      readonly bindingId: BindingId;
      readonly anchors: readonly WorkerDispatchAnchorL1[];
    };

export function buildTurnChanges(rows: readonly TimelineWindowItem[]): TimelineChanges | null {
  // These are individual observed edit receipts, not a reconstructed Git snapshot.
  const recordedEdits = rows.flatMap(({ item }) =>
    item.type === "file_change" && item.status === "completed" ? [item] : [],
  );

  const checkpoint = rows.findLast(
    (row) =>
      row.item.type === "checkpoint" &&
      row.item.status === "completed" &&
      row.item.completedAt !== null,
  );
  if (checkpoint?.item.type === "checkpoint") {
    const { files, filesTotal } = checkpoint.item;
    const fileCount = filesTotal?.count ?? files.length;
    if (fileCount === 0) return null;
    return {
      item: checkpoint,
      recordedEdits,
      files,
      fileCount,
      additions: filesTotal?.additions ?? files.reduce((sum, file) => sum + file.additions, 0),
      deletions: filesTotal?.deletions ?? files.reduce((sum, file) => sum + file.deletions, 0),
    };
  }

  const files = new Map<string, TimelineChanges["files"][number]>();
  let source: TimelineWindowItem | undefined;
  for (const row of rows) {
    const item = row.item;
    if (item.type !== "file_change" || item.status !== "completed" || item.completedAt === null)
      continue;
    source = row;
    const { fileName: path, additions, deletions } = item;
    const previous = files.get(path);
    files.set(path, {
      path,
      source: row,
      additions:
        additions === undefined || previous?.additions === null
          ? null
          : (previous?.additions ?? 0) + additions,
      deletions:
        deletions === undefined || previous?.deletions === null
          ? null
          : (previous?.deletions ?? 0) + deletions,
    });
  }
  if (!source) return null;
  const values = [...files.values()];
  const sum = (key: "additions" | "deletions") =>
    values.reduce<number | null>(
      (total, file) => (total === null || file[key] === null ? null : total + file[key]),
      0,
    );
  return {
    item: source,
    recordedEdits,
    fileCount: values.length,
    files: values,
    additions: sum("additions"),
    deletions: sum("deletions"),
  };
}

export function groupToMap<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const grouped = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = grouped.get(key);
    if (group) group.push(item);
    else grouped.set(key, [item]);
  }
  return grouped;
}

export function pushPostTurnAnchors(
  rows: TimelineDisplayRow[],
  landmarks: readonly TimelineAnchorL1[],
) {
  const workersByBinding = new Map<BindingId, WorkerDispatchAnchorL1[]>();
  for (const anchor of landmarks) {
    if (anchor.kind === "fork_cut_point") {
      rows.push({ kind: "fork-anchor", key: `fork:${anchor.anchorId}`, anchor });
      continue;
    }
    if (anchor.kind === "worker_dispatch") {
      const existing = workersByBinding.get(anchor.bindingId);
      if (existing) existing.push(anchor);
      else workersByBinding.set(anchor.bindingId, [anchor]);
    }
  }
  for (const [bindingId, workerAnchors] of workersByBinding) {
    const first = workerAnchors[0];
    if (!first) continue;
    rows.push({
      kind: "worker-group",
      key: `workers:${bindingId}:${first.anchorId}`,
      bindingId,
      anchors: workerAnchors,
    });
  }
}

export function groupConsecutiveWorkerRows(
  rows: readonly TimelineDisplayRow[],
): readonly TimelineDisplayRow[] {
  const grouped: TimelineDisplayRow[] = [];
  for (const row of rows) {
    const previous = grouped.at(-1);
    if (
      row.kind === "worker-group" &&
      previous?.kind === "worker-group" &&
      previous.bindingId === row.bindingId
    ) {
      grouped[grouped.length - 1] = {
        ...previous,
        anchors: [...previous.anchors, ...row.anchors],
      };
    } else {
      grouped.push(row);
    }
  }
  return grouped;
}

function traceGroupKey(row: TimelineDisplayRow): string | null {
  return row.kind === "item" && isExecutionTraceItem(row.item.item)
    ? JSON.stringify([row.item.bindingId, row.item.runId])
    : null;
}

/** Folds consecutive tool items of one run into a single trace row, keyed by its first item. */
export function groupConsecutiveToolRows(
  rows: readonly TimelineDisplayRow[],
): readonly TimelineDisplayRow[] {
  const grouped: TimelineDisplayRow[] = [];
  let open: { readonly groupKey: string; readonly items: TimelineWindowItem[] } | undefined;
  for (const row of rows) {
    // A checkpoint is internal bookkeeping. The separate turn changes card still uses it
    // for actionable diffs, and genuine failures remain visible in the trace.
    if (
      row.kind === "item" &&
      row.item.item.type === "checkpoint" &&
      row.item.item.status !== "failed"
    ) {
      continue;
    }
    const groupKey = traceGroupKey(row);
    if (groupKey === null || row.kind !== "item") {
      open = undefined;
      grouped.push(row);
    } else if (open?.groupKey === groupKey) {
      open.items.push(row.item);
    } else {
      open = { groupKey, items: [row.item] };
      grouped.push({ kind: "trace", key: `trace:${row.key}`, items: open.items });
    }
  }
  return grouped;
}
