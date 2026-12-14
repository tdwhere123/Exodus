const GRAPH_LANE_PALETTE_SIZE = 6;

export const GRAPH_LANE_CSS_VARS = [
  "var(--ex-graph-1)",
  "var(--ex-graph-2)",
  "var(--ex-graph-3)",
  "var(--ex-graph-4)",
  "var(--ex-graph-5)",
  "var(--ex-graph-6)",
] as const;

export function getGraphLaneColor(colorIndex: number): string {
  const normalized =
    ((colorIndex % GRAPH_LANE_PALETTE_SIZE) + GRAPH_LANE_PALETTE_SIZE) % GRAPH_LANE_PALETTE_SIZE;
  return GRAPH_LANE_CSS_VARS[normalized]!;
}

export interface CommitLaneInput {
  readonly hash: string;
  readonly parents: ReadonlyArray<string>;
  readonly isHead?: boolean | undefined;
}

export interface CommitLanePassThrough {
  readonly fromLane: number;
  readonly toLane: number;
  readonly colorIndex: number;
}

export interface CommitLaneEdge {
  readonly lane: number;
  readonly colorIndex: number;
}

export interface CommitLaneRowLayout {
  readonly hash: string;
  readonly laneIndex: number;
  readonly colorIndex: number;
  readonly laneCount: number;
  readonly passThrough: ReadonlyArray<CommitLanePassThrough>;
  readonly incomingFromTop: ReadonlyArray<CommitLaneEdge>;
  readonly outgoingToBottom: ReadonlyArray<CommitLaneEdge>;
  readonly isMerge: boolean;
  readonly isHead: boolean;
}

interface ActiveLaneSlot {
  readonly expectedHash: string;
  readonly colorIndex: number;
}

function allocateFreeLane(slots: Array<ActiveLaneSlot | null>): number {
  const freeIndex = slots.indexOf(null);
  return freeIndex >= 0 ? freeIndex : slots.length;
}

function connectParents(
  parents: ReadonlyArray<string>,
  slots: Array<ActiveLaneSlot | null>,
  node: CommitLaneEdge,
  allocateColor: () => number,
): CommitLaneEdge[] {
  return parents.map((expectedHash, index) => {
    const existing = slots.findIndex((slot) => slot?.expectedHash === expectedHash);
    // The first parent keeps the main rail unless an older rail already runs to its left.
    if (existing >= 0 && (index > 0 || existing < node.lane)) {
      return {
        lane: existing,
        colorIndex: index === 0 ? node.colorIndex : slots[existing]!.colorIndex,
      };
    }
    const edge =
      index === 0 ? node : { lane: allocateFreeLane(slots), colorIndex: allocateColor() };
    slots[edge.lane] = { expectedHash, colorIndex: edge.colorIndex };
    return edge;
  });
}

export function computeCommitLanes(
  commits: ReadonlyArray<CommitLaneInput>,
): ReadonlyArray<CommitLaneRowLayout> {
  const slots: Array<ActiveLaneSlot | null> = [];
  let nextColor = 0;
  const allocateColor = () => nextColor++ % GRAPH_LANE_PALETTE_SIZE;

  return commits.map((commit) => {
    const incomingFromTop: CommitLaneEdge[] = [];
    const passThrough: CommitLanePassThrough[] = [];
    const incomingWidth = slots.length;
    slots.forEach((slot, lane) => {
      if (!slot) return;
      if (slot.expectedHash === commit.hash) {
        incomingFromTop.push({ lane, colorIndex: slot.colorIndex });
        slots[lane] = null;
      } else {
        passThrough.push({ fromLane: lane, toLane: lane, colorIndex: slot.colorIndex });
      }
    });
    const node = incomingFromTop[0] ?? {
      lane: allocateFreeLane(slots),
      colorIndex: allocateColor(),
    };
    const parents = [...new Set(commit.parents)];
    const outgoingToBottom = connectParents(parents, slots, node, allocateColor);
    while (slots.length && slots[slots.length - 1] === null) slots.pop();
    return {
      hash: commit.hash,
      laneIndex: node.lane,
      colorIndex: node.colorIndex,
      laneCount: Math.max(node.lane + 1, incomingWidth, slots.length),
      passThrough,
      incomingFromTop,
      outgoingToBottom,
      isMerge: parents.length > 1,
      isHead: Boolean(commit.isHead),
    };
  });
}

/** Give ordinary rows a stable gutter without reserving an octopus merge's full width for every row. */
export function minimumCommitLaneColumns(rows: ReadonlyArray<CommitLaneRowLayout>): number {
  return Math.min(
    4,
    rows.reduce((max, row) => Math.max(max, row.laneCount), 1),
  );
}
