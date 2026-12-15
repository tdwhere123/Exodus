/** The minimal link shape the metro layout needs; turns carry more, the geometry reads only this. */
export interface BranchRailLink {
  readonly id: string;
  readonly parentId: string | null;
  readonly branchId: string;
}

export interface BranchRailMetrics {
  readonly laneGap: number;
  readonly insetX: number;
  readonly insetY: number;
}

export interface BranchRailPlacedNode<T extends BranchRailLink> {
  readonly turn: T;
  readonly depth: number;
  readonly lane: number;
  readonly x: number;
  readonly y: number;
  readonly lit: boolean;
  /** Position along the active path, or null for turns on a sibling branch. */
  readonly pathIndex: number | null;
}

export interface BranchRailEdge {
  readonly depth: number;
  readonly id: string;
  readonly d: string;
  readonly lit: boolean;
  readonly fork: boolean;
}

export interface BranchRailLayout<T extends BranchRailLink> {
  readonly nodes: readonly BranchRailPlacedNode<T>[];
  readonly edges: readonly BranchRailEdge[];
  readonly laneCount: number;
  readonly maxDepth: number;
  readonly activePath: readonly T[];
  readonly rowOffsets: readonly number[];
  readonly rowStarts: readonly number[];
  readonly width: number;
  readonly height: number;
}

const NODE_SPACING = 20;
const FORK_SPACING = 36;
const OUTER_FORK_SPACING = 44;
const WINDOW_ROWS = 11;
const PROXIMITY_RADIUS = 52;

function resolveDepths<T extends BranchRailLink>(turns: readonly T[], byId: Map<string, T>) {
  const depths = new Map<string, number>();
  const depthOf = (turn: T, guard: number): number => {
    const known = depths.get(turn.id);
    if (known !== undefined) return known;
    const parent = turn.parentId === null ? undefined : byId.get(turn.parentId);
    // A missing parent or a cycle longer than the tree roots the turn instead of looping.
    const depth = parent && guard < turns.length ? depthOf(parent, guard + 1) + 1 : 0;
    depths.set(turn.id, depth);
    return depth;
  };
  for (const turn of turns) depthOf(turn, 0);
  return depths;
}

function assignLanes<T extends BranchRailLink>(
  turns: readonly T[],
  depths: Map<string, number>,
  mainBranchId: string,
) {
  const spans = new Map<string, { start: number; end: number }>();
  for (const turn of turns) {
    const depth = depths.get(turn.id) ?? 0;
    const span = spans.get(turn.branchId);
    spans.set(
      turn.branchId,
      span
        ? { start: Math.min(span.start, depth), end: Math.max(span.end, depth) }
        : { start: depth, end: depth },
    );
  }
  const lanes = new Map<string, number>([[mainBranchId, 0]]);
  const laneEnds: number[] = [Number.POSITIVE_INFINITY];
  const forks = [...spans.entries()]
    .filter(([branchId]) => branchId !== mainBranchId)
    .toSorted(([, left], [, right]) => left.start - right.start);
  for (const [branchId, span] of forks) {
    // The fork curve leaves from the anchor one row above its first turn.
    let lane = laneEnds.findIndex((end, index) => index > 0 && end < span.start - 1);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = span.end;
    lanes.set(branchId, lane);
  }
  return { lanes, laneCount: laneEnds.length };
}

export function resolveBranchRailActivePath<T extends BranchRailLink>(
  turns: readonly T[],
  activeBranchId: string,
): T[] {
  const byId = new Map(turns.map((turn) => [turn.id, turn]));
  const branchTurns = turns.filter((turn) => turn.branchId === activeBranchId);
  let tip = branchTurns.at(-1) ?? turns.at(-1);
  const path: T[] = [];
  const seen = new Set<string>();
  while (tip && !seen.has(tip.id)) {
    seen.add(tip.id);
    path.push(tip);
    tip = tip.parentId === null ? undefined : byId.get(tip.parentId);
  }
  return path.toReversed();
}

export function resolveBranchRailEdgePath(
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
  laneGap: number,
): string {
  if (from.x === to.x) return `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
  // Each branch leaves the dot horizontally and turns once into its own lane.
  const direction = Math.sign(to.x - from.x);
  const radius = Math.min(laneGap * 0.6, Math.abs(to.x - from.x), to.y - from.y);
  return `M ${from.x} ${from.y} H ${to.x - direction * radius} A ${radius} ${radius} 0 0 ${direction > 0 ? 1 : 0} ${to.x} ${from.y + radius} V ${to.y}`;
}

export function resolveBranchRailLayout<T extends BranchRailLink>(input: {
  readonly turns: readonly T[];
  readonly activeBranchId: string;
  readonly metrics: BranchRailMetrics;
}): BranchRailLayout<T> {
  const { turns, metrics } = input;
  const byId = new Map(turns.map((turn) => [turn.id, turn]));
  const mainBranchId =
    turns.find((turn) => turn.parentId === null)?.branchId ?? turns[0]?.branchId ?? "";
  const depths = resolveDepths(turns, byId);
  const { lanes, laneCount } = assignLanes(turns, depths, mainBranchId);
  const activePath = resolveBranchRailActivePath(turns, input.activeBranchId);
  const pathIndex = new Map(activePath.map((turn, index) => [turn.id, index]));
  const maxDepth = turns.reduce((max, turn) => Math.max(max, depths.get(turn.id) ?? 0), 0);
  // Every lane shares the same rows. Give just the intervals containing a
  // fork more room, including the longer sweep around an occupied inner lane.
  const crossings = new Map<number, number>();
  const rowOffsets = Array<number>(maxDepth + 1).fill(NODE_SPACING);
  rowOffsets[0] = 0;
  for (const turn of turns) {
    const parent = turn.parentId === null ? undefined : byId.get(turn.parentId);
    if (!parent || parent.branchId === turn.branchId) continue;
    const depth = depths.get(turn.id)!;
    const lanesCrossed = Math.abs(lanes.get(turn.branchId)! - lanes.get(parent.branchId)!);
    if (lanesCrossed > 1 && lanes.get(parent.branchId) === 0) {
      crossings.set(depth - 1, Math.max(lanesCrossed, crossings.get(depth - 1) ?? 0));
    }
    rowOffsets[depth] = Math.max(
      rowOffsets[depth]!,
      lanesCrossed > 1 ? OUTER_FORK_SPACING : FORK_SPACING,
    );
  }
  // Keep a previous branch's terminal dot clear of the next horizontal stroke.
  const lifted = new Set<string>();
  for (const turn of turns) {
    const depth = depths.get(turn.id)!;
    const lane = lanes.get(turn.branchId)!;
    if (depth > 0 && lane > 0 && lane < (crossings.get(depth) ?? 0)) {
      lifted.add(turn.id);
      rowOffsets[depth] = Math.max(rowOffsets[depth]!, NODE_SPACING * 1.5);
    }
  }
  for (let depth = 1; depth <= maxDepth; depth++) {
    rowOffsets[depth] = rowOffsets[depth - 1]! + rowOffsets[depth]!;
  }

  const rowStarts = rowOffsets.slice();
  const nodes = turns.map((turn) => {
    const depth = depths.get(turn.id) ?? 0;
    const lane = lanes.get(turn.branchId) ?? 0;
    if (lifted.has(turn.id)) rowStarts[depth] = rowOffsets[depth]! - NODE_SPACING / 2;
    return {
      turn,
      depth,
      lane,
      x: metrics.insetX + lane * metrics.laneGap,
      y: metrics.insetY + (lifted.has(turn.id) ? rowStarts[depth]! : rowOffsets[depth]!),
      lit: pathIndex.has(turn.id),
      pathIndex: pathIndex.get(turn.id) ?? null,
    };
  });
  const placed = new Map(nodes.map((node) => [node.turn.id, node]));
  const edges: BranchRailEdge[] = [];
  for (const node of nodes) {
    const parent = node.turn.parentId === null ? undefined : placed.get(node.turn.parentId);
    if (!parent) continue;
    edges.push({
      id: `${parent.turn.id}->${node.turn.id}`,
      depth: node.depth,
      d: resolveBranchRailEdgePath(parent, node, metrics.laneGap),
      lit: parent.lit && node.lit,
      fork: parent.lane !== node.lane,
    });
  }
  return {
    nodes,
    edges,
    laneCount,
    maxDepth,
    activePath,
    rowOffsets,
    rowStarts,
    width: metrics.insetX * 2 + (laneCount - 1) * metrics.laneGap,
    height: metrics.insetY * 2 + rowOffsets[maxDepth]!,
  };
}

/** Cosine bell: 1 under the pointer, easing to exactly 0 at the proximity radius. */
export function resolveBranchRailProximity(distance: number, radius = PROXIMITY_RADIUS): number {
  const t = Math.min(1, Math.abs(distance) / radius);
  return (1 + Math.cos(t * Math.PI)) / 2;
}

/** Keep whole hit targets inside the clip. Depth, unlike path index, includes sibling lanes. */
export function resolveBranchRailWindow<T extends BranchRailLink>(
  layout: BranchRailLayout<T>,
  availableHeight: number,
  focusDepth: number,
) {
  const { rowOffsets, rowStarts, maxDepth } = layout;
  const padding = layout.height - rowOffsets[maxDepth]!;
  const span = Math.min((WINDOW_ROWS - 1) * NODE_SPACING, availableHeight - padding);
  let start = Math.max(0, Math.min(focusDepth, maxDepth));
  let end = start;
  // Center on the actual vertical position, then use any room left at the ends.
  while (start > 0 && rowOffsets[end]! - rowStarts[start - 1]! <= span / 2) start--;
  while (end < maxDepth && rowOffsets[end + 1]! - rowStarts[start]! <= span) end++;
  while (start > 0 && rowOffsets[end]! - rowStarts[start - 1]! <= span) start--;
  return {
    height: padding + rowOffsets[end]! - rowStarts[start]!,
    offset: rowStarts[start]!,
    start,
    end,
    nodes: layout.nodes.filter(({ depth }) => depth >= start && depth <= end),
    // Include the strokes crossing the two faded ends.
    edges: layout.edges.filter(({ depth }) => depth >= start && depth <= end + 1),
  };
}
