import type { GraphNodeView, MemoryRef, RelationEdgeView } from '@exodus/protocol'

export const MEMORY_GRAPH_MAX_NODES = 60
export const GRAPH_VIEWBOX_WIDTH = 640
export const GRAPH_VIEWBOX_HEIGHT = 420
export const GRAPH_CENTER_X = GRAPH_VIEWBOX_WIDTH / 2
export const GRAPH_CENTER_Y = GRAPH_VIEWBOX_HEIGHT / 2

const RING_BASE_RADIUS_X = 180
const RING_BASE_RADIUS_Y = 136
const RING_STEP_RADIUS_X = 112
const RING_STEP_RADIUS_Y = 96
const EXPAND_RADIUS_SCALE = 0.78
const VIEWBOX_PAD_X = 76
const VIEWBOX_PAD_Y = 76
const MIN_NODE_SEPARATION = 92
const BASE_RING_SLOTS = 8
const RING_SLOT_STEP = 4

export type GraphPosition = {
  readonly x: number
  readonly y: number
}

export type PlacedGraphNode = {
  readonly node: GraphNodeView
  readonly x: number
  readonly y: number
  readonly radius: number
  readonly depth: number
}

export type GraphPositionCache = ReadonlyMap<string, GraphPosition>

export type GraphLayoutResult = {
  readonly nodes: readonly PlacedGraphNode[]
  readonly positions: ReadonlyMap<string, GraphPosition>
  readonly capped: boolean
  readonly totalBeforeCap: number
}

/** Deterministic 32-bit FNV-1a hash (zero randomness, locale-independent). */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function compareRef(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function angleSeedForRef(ref: string): number {
  return ((fnv1a32(ref) % 3600) / 3600) * Math.PI * 2
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100
}

function isTooClose(candidate: GraphPosition, placed: readonly GraphPosition[]): boolean {
  const minSq = MIN_NODE_SEPARATION * MIN_NODE_SEPARATION
  for (const existing of placed) {
    const dx = candidate.x - existing.x
    const dy = candidate.y - existing.y
    if (dx * dx + dy * dy < minSq) return true
  }
  return false
}

function computeDepths(
  anchorRef: string | null,
  nodes: readonly GraphNodeView[],
  edges: readonly RelationEdgeView[],
): ReadonlyMap<string, number> {
  const depths = new Map<string, number>()
  if (!anchorRef) return depths

  const validIds = new Set(nodes.map(n => n.memoryRef as string))
  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (!validIds.has(edge.from) || !validIds.has(edge.to)) continue
    const fromList = adjacency.get(edge.from) ?? []
    fromList.push(edge.to)
    adjacency.set(edge.from, fromList)
    const toList = adjacency.get(edge.to) ?? []
    toList.push(edge.from)
    adjacency.set(edge.to, toList)
  }
  for (const list of adjacency.values()) list.sort(compareRef)

  depths.set(anchorRef, 0)
  const queue: string[] = [anchorRef]
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]!
    const nextDepth = (depths.get(current) ?? 0) + 1
    for (const neighbor of adjacency.get(current) ?? []) {
      if (depths.has(neighbor)) continue
      depths.set(neighbor, nextDepth)
      queue.push(neighbor)
    }
  }
  return depths
}

function selectBoundedNodes(
  nodes: readonly GraphNodeView[],
  focus: MemoryRef | null,
  existingPositions: GraphPositionCache | undefined,
  maxNodes: number,
): { readonly kept: readonly GraphNodeView[]; readonly capped: boolean } {
  const uniqueByRef = new Map<string, GraphNodeView>()
  for (const node of nodes) uniqueByRef.set(node.memoryRef, node)
  const unique = [...uniqueByRef.values()]
  if (unique.length <= maxNodes) {
    return { kept: unique.sort((a, b) => compareRef(a.memoryRef, b.memoryRef)), capped: false }
  }

  const prioritized: GraphNodeView[] = []
  const picked = new Set<string>()
  const push = (node: GraphNodeView) => {
    if (picked.has(node.memoryRef) || prioritized.length >= maxNodes) return
    picked.add(node.memoryRef)
    prioritized.push(node)
  }

  if (focus) {
    const focusNode = uniqueByRef.get(focus)
    if (focusNode) push(focusNode)
  }
  const existingSorted = unique
    .filter(n => existingPositions?.has(n.memoryRef))
    .sort((a, b) => compareRef(a.memoryRef, b.memoryRef))
  for (const node of existingSorted) push(node)

  const remainingSorted = unique
    .filter(n => !picked.has(n.memoryRef))
    .sort((a, b) => compareRef(a.memoryRef, b.memoryRef))
  for (const node of remainingSorted) push(node)

  return { kept: prioritized, capped: true }
}

function ellipsePoint(
  anchor: GraphPosition,
  angle: number,
  radiusX: number,
  radiusY: number,
): GraphPosition {
  return {
    x: roundCoord(anchor.x + Math.cos(angle) * radiusX),
    y: roundCoord(anchor.y + Math.sin(angle) * radiusY),
  }
}

function isInsideSafeFrame(pos: GraphPosition): boolean {
  return (
    pos.x >= VIEWBOX_PAD_X
    && pos.x <= GRAPH_VIEWBOX_WIDTH - VIEWBOX_PAD_X
    && pos.y >= VIEWBOX_PAD_Y
    && pos.y <= GRAPH_VIEWBOX_HEIGHT - VIEWBOX_PAD_Y
  )
}

function findNextRadialSlot(
  anchor: GraphPosition,
  baseAngle: number,
  desiredRing: number,
  indexInRing: number,
  ringCount: number,
  occupied: readonly GraphPosition[],
): GraphPosition {
  const isCenteredAnchor = anchor.x === GRAPH_CENTER_X && anchor.y === GRAPH_CENTER_Y
  const primaryRx = RING_BASE_RADIUS_X + (desiredRing - 1) * RING_STEP_RADIUS_X
  const primaryRy = RING_BASE_RADIUS_Y + (desiredRing - 1) * RING_STEP_RADIUS_Y

  if (isCenteredAnchor) {
    // Evenly distribute nodes around the full 360-degree orbital ring so small 1-hop neighborhoods breathe.
    const primarySlots = Math.max(ringCount, 1)
    const primaryAngle = baseAngle + (indexInRing / primarySlots) * Math.PI * 2
    const primaryCandidate = ellipsePoint(anchor, primaryAngle, primaryRx, primaryRy)
    if (!isTooClose(primaryCandidate, occupied)) return primaryCandidate
  } else {
    // When expanding an off-center neighbor, fan new children outward while preferring visible in-frame positions.
    const outwardAngle = Math.atan2(anchor.y - GRAPH_CENTER_Y, anchor.x - GRAPH_CENTER_X)
    const spread = Math.min(Math.PI * 1.15, Math.max(0.72, (ringCount - 1) * 0.62))
    const offset = ringCount <= 1 ? 0 : -spread / 2 + (indexInRing / (ringCount - 1)) * spread
    const rx = primaryRx * EXPAND_RADIUS_SCALE
    const ry = primaryRy * EXPAND_RADIUS_SCALE
    const angleAdjustments = [0, 0.72, -0.72, 1.32, -1.32, 1.88, -1.88]
    for (const delta of angleAdjustments) {
      const candidate = ellipsePoint(anchor, outwardAngle + offset + delta, rx, ry)
      if (isInsideSafeFrame(candidate) && !isTooClose(candidate, occupied)) return candidate
    }
    const fanCandidate = ellipsePoint(anchor, outwardAngle + offset, rx, ry)
    if (!isTooClose(fanCandidate, occupied)) return fanCandidate
  }

  const originAngle = isCenteredAnchor
    ? baseAngle
    : Math.atan2(anchor.y - GRAPH_CENTER_Y, anchor.x - GRAPH_CENTER_X)

  for (let ringOffset = 0; ringOffset < 14; ringOffset += 1) {
    const ring = desiredRing + ringOffset
    const rx = RING_BASE_RADIUS_X + (ring - 1) * RING_STEP_RADIUS_X
    const ry = RING_BASE_RADIUS_Y + (ring - 1) * RING_STEP_RADIUS_Y
    const slots = Math.max(ringCount, BASE_RING_SLOTS + (ring - 1) * RING_SLOT_STEP)
    const phaseShift = ring % 2 === 0 ? Math.PI / slots : 0
    for (let attempt = 0; attempt < slots; attempt += 1) {
      const signedStep = attempt === 0 ? 0 : (attempt % 2 === 1 ? Math.ceil(attempt / 2) : -Math.ceil(attempt / 2))
      const slot = ((indexInRing + signedStep) % slots + slots) % slots
      const angle = originAngle + phaseShift + (slot / slots) * Math.PI * 2
      const candidate = ellipsePoint(anchor, angle, rx, ry)
      if (!isTooClose(candidate, occupied)) return candidate
    }
  }

  const fallbackRx = RING_BASE_RADIUS_X + (desiredRing + 13) * RING_STEP_RADIUS_X
  const fallbackRy = RING_BASE_RADIUS_Y + (desiredRing + 13) * RING_STEP_RADIUS_Y
  const fallbackAngle = originAngle + indexInRing * 0.61803398875
  return ellipsePoint(anchor, fallbackAngle, fallbackRx, fallbackRy)
}

/**
 * Deterministic bounded radial layout:
 * - Focus node anchors at center if unplaced, or preserves its memoized coordinate.
 * - Already-placed nodes in `existingPositions` NEVER move on 1-hop expansion.
 * - Unplaced neighbors are sorted by `memoryRef` and placed deterministically across an expansive orbital ring.
 */
export function layoutMemoryGraph(input: {
  readonly nodes: readonly GraphNodeView[]
  readonly edges: readonly RelationEdgeView[]
  readonly focus: MemoryRef | null
  readonly existingPositions?: GraphPositionCache
  readonly maxNodes?: number
}): GraphLayoutResult {
  const maxNodes = input.maxNodes ?? MEMORY_GRAPH_MAX_NODES
  const { kept, capped } = selectBoundedNodes(input.nodes, input.focus, input.existingPositions, maxNodes)
  const positions = new Map<string, GraphPosition>()
  const occupied: GraphPosition[] = []

  for (const node of kept) {
    const prev = input.existingPositions?.get(node.memoryRef)
    if (prev) {
      positions.set(node.memoryRef, prev)
      occupied.push(prev)
    }
  }

  const anchorRef: string | null = (input.focus && kept.some(n => n.memoryRef === input.focus))
    ? input.focus
    : (kept[0]?.memoryRef ?? null)

  let anchorPos: GraphPosition = { x: GRAPH_CENTER_X, y: GRAPH_CENTER_Y }
  if (anchorRef) {
    const existingAnchor = positions.get(anchorRef)
    if (existingAnchor) {
      anchorPos = existingAnchor
    } else {
      positions.set(anchorRef, anchorPos)
      occupied.push(anchorPos)
    }
  }

  const depths = computeDepths(anchorRef, kept, input.edges)
  const unplaced = kept
    .filter(n => !positions.has(n.memoryRef))
    .sort((a, b) => compareRef(a.memoryRef, b.memoryRef))

  const baseAngle = angleSeedForRef(anchorRef ?? 'default')
  const byRing = new Map<number, GraphNodeView[]>()
  for (const node of unplaced) {
    const ring = Math.max(1, depths.get(node.memoryRef) ?? 1)
    const bucket = byRing.get(ring) ?? []
    bucket.push(node)
    byRing.set(ring, bucket)
  }

  const sortedRings = [...byRing.keys()].sort((a, b) => a - b)
  for (const ring of sortedRings) {
    const ringNodes = byRing.get(ring)!
    for (let i = 0; i < ringNodes.length; i += 1) {
      const node = ringNodes[i]!
      const pos = findNextRadialSlot(anchorPos, baseAngle, ring, i, ringNodes.length, occupied)
      positions.set(node.memoryRef, pos)
      occupied.push(pos)
    }
  }

  const placedNodes: PlacedGraphNode[] = kept
    .slice()
    .sort((a, b) => compareRef(a.memoryRef, b.memoryRef))
    .map(node => {
      const pos = positions.get(node.memoryRef) ?? anchorPos
      const isFocus = input.focus === node.memoryRef
      const radius = isFocus ? 11 : 8.5
      return {
        node,
        x: pos.x,
        y: pos.y,
        radius,
        depth: depths.get(node.memoryRef) ?? (isFocus ? 0 : 1),
      }
    })

  return {
    nodes: placedNodes,
    positions,
    capped,
    totalBeforeCap: input.nodes.length,
  }
}

/** Returns the set of node refs directly connected (1-hop) to `focus`, including `focus` itself. */
export function connectedNeighbors(
  focus: MemoryRef | null,
  edges: readonly RelationEdgeView[],
): ReadonlySet<string> {
  const result = new Set<string>()
  if (!focus) return result
  result.add(focus)
  for (const edge of edges) {
    if (edge.from === focus) result.add(edge.to)
    else if (edge.to === focus) result.add(edge.from)
  }
  return result
}
