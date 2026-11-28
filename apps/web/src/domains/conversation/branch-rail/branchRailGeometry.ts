/** The minimal link shape the metro layout needs; turns carry more, the geometry reads only this. */
export interface BranchRailLink {
  readonly id: string;
  readonly parentId: string | null;
  readonly branchId: string;
}

export interface BranchRailMetrics {
  readonly viewportHeight: number;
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
  readonly spacing: number;
  readonly width: number;
  readonly height: number;
}

const MIN_SPACING = 10;
const MAX_SPACING = 22;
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
): string {
  if (from.x === to.x) return `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
  const bend = (to.y - from.y) * 0.62;
  return `M ${from.x} ${from.y} C ${from.x} ${from.y + bend}, ${to.x} ${to.y - bend}, ${to.x} ${to.y}`;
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
  const spacing = resolveBranchRailSpacing(metrics.viewportHeight, maxDepth, metrics.insetY);

  const nodes = turns.map((turn) => {
    const depth = depths.get(turn.id) ?? 0;
    const lane = lanes.get(turn.branchId) ?? 0;
    return {
      turn,
      depth,
      lane,
      x: metrics.insetX + lane * metrics.laneGap,
      y: metrics.insetY + depth * spacing,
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
      d: resolveBranchRailEdgePath(parent, node),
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
    spacing,
    width: metrics.insetX * 2 + (laneCount - 1) * metrics.laneGap,
    height: metrics.insetY * 2 + maxDepth * spacing,
  };
}

/** Row spacing that fills the viewport when the tree is short and compresses it when long. */
function resolveBranchRailSpacing(
  viewportHeight: number,
  maxDepth: number,
  insetY: number,
): number {
  if (maxDepth <= 0) return MAX_SPACING;
  const fitted = (viewportHeight - insetY * 2) / maxDepth;
  return Math.min(MAX_SPACING, Math.max(MIN_SPACING, fitted));
}

/** Cosine bell: 1 under the pointer, easing to exactly 0 at the proximity radius. */
export function resolveBranchRailProximity(distance: number, radius = PROXIMITY_RADIUS): number {
  const t = Math.min(1, Math.abs(distance) / radius);
  return (1 + Math.cos(t * Math.PI)) / 2;
}

/** Centers a short tree in its viewport; keeps the focused row centered when the tree is taller. */
export function resolveBranchRailScrollOffset(input: {
  readonly contentHeight: number;
  readonly viewportHeight: number;
  readonly focusY: number | null;
}): number {
  const overflow = input.contentHeight - input.viewportHeight;
  if (overflow <= 0) return overflow / 2;
  const target = (input.focusY ?? input.contentHeight) - input.viewportHeight / 2;
  return Math.min(overflow, Math.max(0, target));
}
