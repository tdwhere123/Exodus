import type { WorkItemStatus } from '@exodus/protocol'

export const NODE_MERGE_GAP = 7
export const MAIN_X = 12
export const LANE_PITCH_REST = 12
export const LANE_PITCH_EXPANDED = 18
export const PAD_Y = 12
export const STUB_DY = 21
export const WORKER_JOIN_DY = 16
export const MAX_SIDE_LANES = 3

export interface RawTrackMeasurement {
  readonly turnId: string
  readonly label: string
  readonly kind: 'user' | 'bot'
  readonly speakerColor?: string | undefined
  readonly at: number
  readonly endAt: number
  readonly pos: number
}

export interface TrackNode {
  readonly index: number
  readonly turnId: string
  readonly turnIds: readonly string[]
  readonly label: string
  readonly kind: 'user' | 'bot'
  readonly speakerColor?: string | undefined
  readonly at: number
  readonly endAt: number
  readonly pos: number
  readonly y: number
}

export interface TrackForkInput {
  readonly branchId: string
  readonly title: string
  readonly cutPointTurnId: string | null
  readonly turnCount: number
  readonly updatedAtLabel: string
}

export interface TrackWorkerInput {
  readonly workItemId: string
  readonly title: string
  readonly originTurnId: string | null
  readonly status: WorkItemStatus
  readonly statusLabel: string
}

export type TrackWorkerVisualState =
  | 'running'
  | 'waiting_user'
  | 'failed'
  | 'unknown_pending_reconcile'
  | 'completed'
  | 'inactive'

export interface TrackForkStub {
  readonly branchId: string
  readonly title: string
  readonly meta: string
  readonly lane: number
  readonly anchorTurnId: string | null
  readonly anchorY: number
  readonly tipX: number
  readonly expandedTipX: number
  readonly tipY: number
  readonly pathD: string
  readonly expandedPathD: string
}

export interface TrackWorkerStub {
  readonly workItemId: string
  readonly title: string
  readonly status: WorkItemStatus
  readonly statusLabel: string
  readonly visualState: TrackWorkerVisualState
  readonly isCompleted: boolean
  readonly lane: number
  readonly anchorTurnId: string | null
  readonly anchorY: number
  readonly tipX: number
  readonly expandedTipX: number
  readonly tipY: number
  readonly outPathD: string
  readonly expandedOutPathD: string
  readonly joinPathD: string | null
  readonly expandedJoinPathD: string | null
}

export interface ViewportLitSegment {
  readonly y: number
  readonly height: number
  readonly visible: boolean
}

export interface TrackGeometry {
  readonly height: number
  readonly mainLineStartY: number
  readonly mainLineEndY: number
  readonly nodes: readonly TrackNode[]
  readonly forks: readonly TrackForkStub[]
  readonly workers: readonly TrackWorkerStub[]
  readonly maxLane: number
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

export function clampTrackY(y: number, trackHeight: number): number {
  const maxY = Math.max(PAD_Y, trackHeight - PAD_Y)
  return Math.min(Math.max(y, PAD_Y), maxY)
}

export function classifyWorkerVisualState(status: WorkItemStatus): TrackWorkerVisualState {
  switch (status) {
    case 'running': return 'running'
    case 'waiting_user': return 'waiting_user'
    case 'failed': return 'failed'
    // unknown_pending_reconcile must never display a completed/done glyph or join-back curve.
    case 'unknown_pending_reconcile': return 'unknown_pending_reconcile'
    case 'completed': return 'completed'
    case 'open':
    case 'cancelled':
      return 'inactive'
  }
}

export function buildCubicForkPath(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): string {
  const dy = toY - fromY
  const c1y = round1(fromY + dy * 0.4)
  const c2y = round1(fromY + dy * 0.6)
  return `M ${round1(fromX)} ${round1(fromY)} C ${round1(fromX)} ${c1y} ${round1(toX)} ${c2y} ${round1(toX)} ${round1(toY)}`
}

export function buildCubicJoinPath(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): string {
  const dy = toY - fromY
  const c1y = round1(fromY + dy * 0.6)
  const c2y = round1(fromY + dy * 0.4)
  return `M ${round1(fromX)} ${round1(fromY)} C ${round1(fromX)} ${c1y} ${round1(toX)} ${c2y} ${round1(toX)} ${round1(toY)}`
}

export function mergeTrackNodes(
  measured: readonly RawTrackMeasurement[],
  trackHeight: number,
  mergeGap: number = NODE_MERGE_GAP,
): readonly TrackNode[] {
  const safeHeight = Math.max(trackHeight, PAD_Y * 2 + 24)
  const usableHeight = Math.max(safeHeight - PAD_Y * 2, 24)
  const merged: TrackNode[] = []

  for (const item of measured) {
    const clampedPos = Math.min(Math.max(item.pos, 0), 1)
    const y = round1(PAD_Y + clampedPos * usableHeight)
    const prev = merged[merged.length - 1]
    if (prev && y - prev.y < mergeGap) {
      merged[merged.length - 1] = {
        ...prev,
        turnIds: [...prev.turnIds, item.turnId],
        endAt: Math.max(prev.endAt, item.endAt),
      }
    } else {
      merged.push({
        index: merged.length,
        turnId: item.turnId,
        turnIds: [item.turnId],
        label: item.label,
        kind: item.kind,
        speakerColor: item.speakerColor,
        at: item.at,
        endAt: item.endAt,
        pos: clampedPos,
        y,
      })
    }
  }

  return merged
}

function allocateLane(laneEndY: number[], startY: number, endY: number): number {
  for (let i = 0; i < laneEndY.length; i += 1) {
    if ((laneEndY[i] ?? -Infinity) + 6 <= startY) {
      laneEndY[i] = endY
      return i + 1
    }
  }
  if (laneEndY.length < MAX_SIDE_LANES) {
    laneEndY.push(endY)
    return laneEndY.length
  }
  // Reuse the lane with the earliest endY once capped at MAX_SIDE_LANES.
  let bestIdx = 0
  for (let i = 1; i < laneEndY.length; i += 1) {
    if ((laneEndY[i] ?? Infinity) < (laneEndY[bestIdx] ?? Infinity)) {
      bestIdx = i
    }
  }
  laneEndY[bestIdx] = Math.max(laneEndY[bestIdx] ?? endY, endY)
  return bestIdx + 1
}

function resolveAnchorNode(
  nodes: readonly TrackNode[],
  targetTurnId: string | null,
  fallbackIndex: number,
): TrackNode | null {
  if (nodes.length === 0) return null
  if (targetTurnId) {
    const exact = nodes.find(node => node.turnIds.includes(targetTurnId))
    if (exact) return exact
  }
  const clampedIdx = Math.min(Math.max(fallbackIndex, 0), nodes.length - 1)
  return nodes[clampedIdx] ?? null
}

export function buildTrackGeometry(params: {
  readonly trackHeight: number
  readonly measured: readonly RawTrackMeasurement[]
  readonly forks: readonly TrackForkInput[]
  readonly workers: readonly TrackWorkerInput[]
  readonly mergeGap?: number | undefined
}): TrackGeometry {
  const height = Math.max(params.trackHeight, PAD_Y * 2 + 24)
  const nodes = mergeTrackNodes(params.measured, height, params.mergeGap ?? NODE_MERGE_GAP)
  const laneEndY: number[] = []
  let maxLane = 0

  const forks: TrackForkStub[] = params.forks.map((fork, idx) => {
    const anchor = resolveAnchorNode(nodes, fork.cutPointTurnId, idx + 1)
    const anchorY = round1(anchor ? anchor.y : clampTrackY(PAD_Y + 24 + idx * 44, height))
    const tipY = round1(clampTrackY(anchorY + STUB_DY, height))
    const lane = allocateLane(laneEndY, anchorY, tipY)
    maxLane = Math.max(maxLane, lane)
    const tipX = MAIN_X + lane * LANE_PITCH_REST
    const expandedTipX = MAIN_X + lane * LANE_PITCH_EXPANDED

    return {
      branchId: fork.branchId,
      title: fork.title,
      meta: `${fork.turnCount} 轮 · ${fork.updatedAtLabel}`,
      lane,
      anchorTurnId: anchor?.turnId ?? null,
      anchorY,
      tipX,
      expandedTipX,
      tipY,
      pathD: buildCubicForkPath(MAIN_X, anchorY, tipX, tipY),
      expandedPathD: buildCubicForkPath(MAIN_X, anchorY, expandedTipX, tipY),
    }
  })

  const workers: TrackWorkerStub[] = params.workers.map((worker, idx) => {
    const fallbackIdx = nodes.length > 0 ? Math.max(0, nodes.length - 1 - idx) : 0
    const anchor = resolveAnchorNode(nodes, worker.originTurnId, fallbackIdx)
    const anchorY = round1(anchor ? anchor.y : clampTrackY(PAD_Y + 32 + idx * 42, height))
    const tipY = round1(clampTrackY(anchorY + STUB_DY, height))
    const visualState = classifyWorkerVisualState(worker.status)
    const isCompleted = visualState === 'completed'
    const joinY = isCompleted ? round1(clampTrackY(tipY + WORKER_JOIN_DY, height)) : tipY
    const lane = allocateLane(laneEndY, anchorY, joinY)
    maxLane = Math.max(maxLane, lane)
    const tipX = MAIN_X + lane * LANE_PITCH_REST
    const expandedTipX = MAIN_X + lane * LANE_PITCH_EXPANDED

    return {
      workItemId: worker.workItemId,
      title: worker.title,
      status: worker.status,
      statusLabel: worker.statusLabel,
      visualState,
      isCompleted,
      lane,
      anchorTurnId: anchor?.turnId ?? null,
      anchorY,
      tipX,
      expandedTipX,
      tipY,
      outPathD: buildCubicForkPath(MAIN_X, anchorY, tipX, tipY),
      expandedOutPathD: buildCubicForkPath(MAIN_X, anchorY, expandedTipX, tipY),
      joinPathD: isCompleted ? buildCubicJoinPath(tipX, tipY, MAIN_X, joinY) : null,
      expandedJoinPathD: isCompleted ? buildCubicJoinPath(expandedTipX, tipY, MAIN_X, joinY) : null,
    }
  })

  const mainLineStartY = nodes[0]?.y ?? PAD_Y
  const mainLineEndY = nodes[nodes.length - 1]?.y ?? Math.max(PAD_Y + 24, height - PAD_Y)

  return {
    height,
    mainLineStartY,
    mainLineEndY,
    nodes,
    forks,
    workers,
    maxLane,
  }
}

export function computeLitViewportSegment(
  nodes: readonly TrackNode[],
  inViewIndices: ReadonlySet<number>,
  activeIndex: number,
): ViewportLitSegment {
  if (nodes.length === 0) return { y: PAD_Y, height: 0, visible: false }

  let minY = Infinity
  let maxY = -Infinity
  for (const idx of inViewIndices) {
    const node = nodes[idx]
    if (!node) continue
    if (node.y < minY) minY = node.y
    if (node.y > maxY) maxY = node.y
  }

  if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
    const active = nodes[Math.min(Math.max(activeIndex, 0), nodes.length - 1)]
    if (!active) return { y: PAD_Y, height: 0, visible: false }
    return { y: round1(Math.max(PAD_Y, active.y - 6)), height: 12, visible: true }
  }

  const height = Math.max(round1(maxY - minY), 10)
  const y = maxY - minY < 10 ? round1(Math.max(PAD_Y, minY - 5)) : round1(minY)
  return { y, height, visible: true }
}
