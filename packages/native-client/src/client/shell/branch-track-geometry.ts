import type { WorkItemStatus } from '@exodus/protocol'

/*
 * Left-edge conversation track geometry.
 *
 * The track encodes two distinct execution semantics and must never blur them:
 * - Foreground branching (Main / Fork): which conversation lane the user walks.
 *   At rest it is only a tiny cut-point mark on the LEFT of the current spine;
 *   expanded it becomes an ai-branches style lane graph.
 * - Background work (Worker): an ephemeral side channel that splits OUT to the
 *   RIGHT of the spine, runs in parallel while the foreground continues, and
 *   joins back only once its result is confirmed (`completed`).
 *
 * Rest geometry keeps nodes on one spine with a guaranteed minimum pitch so
 * turns never clump into a knot, and side cues sit on opposite sides so the
 * fork mark and the worker lane cannot collide with each other or the nodes.
 */

export const MAIN_X = 12
export const PAD_Y = 12
/** Extra headroom above the first node in a Fork so the parent cut-point fits. */
export const FORK_PAD_TOP = 30
export const MIN_NODE_PITCH = 18
export const MAX_NODE_PITCH = 56
/** Foreground fork cut-point marks hang off the LEFT of the spine. */
export const FORK_MARK_X = MAIN_X - 7
export const FORK_MARK_DY = 9
/** Background worker lane runs parallel on the RIGHT of the spine. */
export const WORKER_LANE_X = MAIN_X + 10
export const WORKER_OUT_DY = 12
export const WORKER_MIN_RUN = 12
/** Ghost parent lane x used in Fork mode to show where this lane split off. */
export const PARENT_LANE_X = 4

export interface RawTrackMeasurement {
  readonly turnId: string
  readonly label: string
  readonly kind: 'user' | 'bot'
  readonly speakerColor?: string | undefined
  readonly at: number
  readonly endAt: number
  /** Turn top as a fraction (0..1) of the scroll content height. */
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

/** One left-side cut-point mark per anchor node (sibling forks share it). */
export interface TrackForkMark {
  readonly anchorTurnId: string
  readonly branchIds: readonly string[]
  readonly y: number
  readonly pathD: string
  readonly tipX: number
  readonly tipY: number
}

/** The single quiet parallel lane shown at rest while background work is live. */
export interface TrackBackgroundLane {
  readonly workItemIds: readonly string[]
  readonly state: 'running' | 'waiting_user' | 'unknown_pending_reconcile'
  readonly originY: number
  readonly outPathD: string
  readonly runPathD: string
  readonly endY: number
}

export interface TrackGeometry {
  readonly height: number
  readonly padTop: number
  readonly mainLineStartY: number
  readonly mainLineEndY: number
  readonly nodes: readonly TrackNode[]
  readonly forkMarks: readonly TrackForkMark[]
  readonly backgroundLane: TrackBackgroundLane | null
  /** Fork mode only: ghost parent lane + curve into this lane's first node. */
  readonly parentCut: { readonly parentPathD: string; readonly branchPathD: string; readonly cutY: number } | null
}

export interface ViewportLitSegment {
  readonly y: number
  readonly height: number
  readonly visible: boolean
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

export function classifyWorkerVisualState(status: WorkItemStatus): TrackWorkerVisualState {
  switch (status) {
    case 'running': return 'running'
    case 'waiting_user': return 'waiting_user'
    case 'failed': return 'failed'
    // unknown_pending_reconcile never proves completion: no done glyph, no join-back.
    case 'unknown_pending_reconcile': return 'unknown_pending_reconcile'
    case 'completed': return 'completed'
    case 'open':
    case 'cancelled':
      return 'inactive'
  }
}

/** Vertical S-curve between two x positions (stays inside its own dy band). */
export function buildLaneCurve(fromX: number, fromY: number, toX: number, toY: number): string {
  const dy = toY - fromY
  return `M ${round1(fromX)} ${round1(fromY)} C ${round1(fromX)} ${round1(fromY + dy * 0.55)} ${round1(toX)} ${round1(fromY + dy * 0.45)} ${round1(toX)} ${round1(toY)}`
}

/** Merge consecutive turns into at most `capacity` rank buckets. */
function bucketMeasurements(measured: readonly RawTrackMeasurement[], capacity: number): RawTrackMeasurement[][] {
  if (measured.length <= capacity) return measured.map(item => [item])
  const buckets: RawTrackMeasurement[][] = []
  measured.forEach((item, i) => {
    const bucket = Math.floor((i * capacity) / measured.length)
    ;(buckets[bucket] ??= []).push(item)
  })
  return buckets.filter(bucket => bucket.length > 0)
}

/**
 * Distribute turns along the spine: a blend of ordinal rank (even rhythm) and
 * real scroll position (proportion), clamped to a minimum pitch. The spine
 * grows with the conversation (capped pitch) rather than stretching three
 * turns across the full height or packing them into the top 50px.
 */
export function layoutTrackNodes(
  measured: readonly RawTrackMeasurement[],
  trackHeight: number,
  padTop: number = PAD_Y,
): readonly TrackNode[] {
  if (measured.length === 0) return []
  const usable = Math.max(trackHeight - padTop - PAD_Y, MIN_NODE_PITCH)
  const capacity = Math.floor(usable / MIN_NODE_PITCH) + 1
  const groups = bucketMeasurements(measured, capacity)
  const count = groups.length
  const span = count > 1 ? Math.min(usable, (count - 1) * MAX_NODE_PITCH) : 0
  const firstPos = groups[0]?.[0]?.pos ?? 0
  const lastPos = groups[count - 1]?.[0]?.pos ?? 0
  const posRange = lastPos - firstPos

  const ys = groups.map((group, i) => {
    const rank = count > 1 ? i / (count - 1) : 0
    const raw = group[0]?.pos ?? 0
    const proportional = posRange > 1e-6 ? Math.min(Math.max((raw - firstPos) / posRange, 0), 1) : rank
    return padTop + (rank * 0.6 + proportional * 0.4) * span
  })
  for (let i = 1; i < count; i += 1) ys[i] = Math.max(ys[i]!, ys[i - 1]! + MIN_NODE_PITCH)
  const bottom = padTop + span
  if (count > 0 && ys[count - 1]! > bottom) {
    ys[count - 1] = bottom
    for (let i = count - 2; i >= 0; i -= 1) ys[i] = Math.min(ys[i]!, ys[i + 1]! - MIN_NODE_PITCH)
  }

  return groups.map((group, index) => {
    const head = group[0]!
    return {
      index,
      turnId: head.turnId,
      turnIds: group.map(item => item.turnId),
      label: head.label,
      kind: head.kind,
      speakerColor: head.speakerColor,
      at: head.at,
      endAt: Math.max(...group.map(item => item.endAt)),
      pos: Math.min(Math.max(head.pos, 0), 1),
      y: round1(ys[index]!),
    }
  })
}

export function resolveAnchorNode(
  nodes: readonly TrackNode[],
  targetTurnId: string | null,
  fallbackIndex: number,
): TrackNode | null {
  if (nodes.length === 0) return null
  if (targetTurnId) {
    const exact = nodes.find(node => node.turnIds.includes(targetTurnId))
    if (exact) return exact
  }
  return nodes[Math.min(Math.max(fallbackIndex, 0), nodes.length - 1)] ?? null
}

function buildForkMarks(nodes: readonly TrackNode[], forks: readonly TrackForkInput[]): TrackForkMark[] {
  const byAnchor = new Map<string, { node: TrackNode; branchIds: string[] }>()
  forks.forEach((fork, idx) => {
    const anchor = resolveAnchorNode(nodes, fork.cutPointTurnId, idx + 1)
    if (!anchor) return
    const entry = byAnchor.get(anchor.turnId)
    if (entry) entry.branchIds.push(fork.branchId)
    else byAnchor.set(anchor.turnId, { node: anchor, branchIds: [fork.branchId] })
  })
  return [...byAnchor.values()]
    .sort((a, b) => a.node.y - b.node.y)
    .map(({ node, branchIds }) => {
      const tipY = round1(node.y + FORK_MARK_DY)
      return {
        anchorTurnId: node.turnId,
        branchIds,
        y: node.y,
        pathD: buildLaneCurve(MAIN_X, node.y, FORK_MARK_X, tipY),
        tipX: FORK_MARK_X,
        tipY,
      }
    })
}

const LIVE_WORKER_PRIORITY: Readonly<Record<TrackBackgroundLane['state'], number>> = {
  waiting_user: 3,
  running: 2,
  unknown_pending_reconcile: 1,
}

function buildBackgroundLane(
  nodes: readonly TrackNode[],
  workers: readonly TrackWorkerInput[],
  height: number,
): TrackBackgroundLane | null {
  let originY = Infinity
  let state: TrackBackgroundLane['state'] | null = null
  const ids: string[] = []
  workers.forEach((worker, idx) => {
    const visual = classifyWorkerVisualState(worker.status)
    if (visual !== 'running' && visual !== 'waiting_user' && visual !== 'unknown_pending_reconcile') return
    const anchor = resolveAnchorNode(nodes, worker.originTurnId, nodes.length - 1 - idx)
    if (!anchor) return
    ids.push(worker.workItemId)
    originY = Math.min(originY, anchor.y)
    if (!state || LIVE_WORKER_PRIORITY[visual] > LIVE_WORKER_PRIORITY[state]) state = visual
  })
  if (!state || !Number.isFinite(originY)) return null
  const runStart = originY + WORKER_OUT_DY
  const present = nodes[nodes.length - 1]?.y ?? runStart
  // Still-running work extends to the present (latest turn); it never joins back.
  const endY = round1(Math.min(Math.max(present, runStart + WORKER_MIN_RUN), height - PAD_Y / 2))
  return {
    workItemIds: ids,
    state,
    originY: round1(originY),
    outPathD: buildLaneCurve(MAIN_X, originY, WORKER_LANE_X, runStart),
    runPathD: `M ${WORKER_LANE_X} ${round1(runStart)} L ${WORKER_LANE_X} ${endY}`,
    endY,
  }
}

export function buildTrackGeometry(params: {
  readonly trackHeight: number
  readonly measured: readonly RawTrackMeasurement[]
  readonly forks: readonly TrackForkInput[]
  readonly workers: readonly TrackWorkerInput[]
  readonly mode?: 'main' | 'fork' | 'room' | undefined
}): TrackGeometry {
  const height = Math.max(params.trackHeight, PAD_Y * 2 + MIN_NODE_PITCH)
  const padTop = params.mode === 'fork' ? FORK_PAD_TOP : PAD_Y
  const nodes = layoutTrackNodes(params.measured, height, padTop)
  const first = nodes[0]
  const parentCut = params.mode === 'fork' && first
    ? (() => {
        const cutY = round1(Math.max(first.y - 20, 6))
        return {
          cutY,
          parentPathD: `M ${PARENT_LANE_X} 0 L ${PARENT_LANE_X} ${round1(first.y + 14)}`,
          branchPathD: buildLaneCurve(PARENT_LANE_X, cutY, MAIN_X, first.y),
        }
      })()
    : null
  return {
    height,
    padTop,
    mainLineStartY: first?.y ?? padTop,
    mainLineEndY: nodes[nodes.length - 1]?.y ?? padTop,
    nodes,
    forkMarks: params.mode === 'fork' ? [] : buildForkMarks(nodes, params.forks),
    backgroundLane: params.mode === 'fork' ? null : buildBackgroundLane(nodes, params.workers, height),
    parentCut,
  }
}

/** One row of the expanded foreground lane graph (ai-branches: first child keeps lane 0). */
export interface ForegroundLaneRow {
  readonly id: string
  readonly kind: 'main' | 'room' | 'fork' | 'origin'
  readonly title: string
  readonly meta: string
  readonly lane: 0 | 1
  readonly current: boolean
  readonly anchorTurnId: string | null
  /** Lane 0 spine passes through the bottom half of this row. */
  readonly spineBelow: boolean
  /** Lane 0 spine passes through the top half of this row. */
  readonly spineAbove: boolean
}

/** One row of the expanded background lanes (ai-agent-lanes: out, run, join). */
export interface BackgroundLaneRow {
  readonly id: string
  readonly title: string
  readonly meta: string
  readonly visualState: TrackWorkerVisualState
  /** Only a confirmed `completed` result joins back into the foreground spine. */
  readonly joined: boolean
  readonly anchorTurnId: string | null
}

export function buildForegroundRows(params: {
  readonly mode: 'main' | 'fork' | 'room'
  readonly nodes: readonly TrackNode[]
  readonly forks: readonly TrackForkInput[]
  readonly originLabel: string
  readonly currentLabel: string
}): readonly ForegroundLaneRow[] {
  const { mode, nodes, forks, originLabel, currentLabel } = params
  if (mode === 'fork') {
    return [
      {
        id: '__origin__', kind: 'origin', title: `返回 ${originLabel}`, meta: '父分支 · 切点之前',
        lane: 0, current: false, anchorTurnId: null, spineAbove: false, spineBelow: true,
      },
      {
        id: '__current_fork__', kind: 'fork', title: currentLabel, meta: `当前分支 · ${nodes.length} 轮`,
        lane: 1, current: true, anchorTurnId: null, spineAbove: true, spineBelow: false,
      },
    ]
  }
  const turnCount = nodes.reduce((sum, node) => sum + node.turnIds.length, 0)
  const head: ForegroundLaneRow = {
    id: '__current_main__', kind: mode === 'room' ? 'room' : 'main',
    title: mode === 'room' ? 'Room 共享时间线' : '主线对话', meta: `当前 · ${turnCount} 轮`,
    lane: 0, current: true, anchorTurnId: null, spineAbove: false, spineBelow: forks.length > 0,
  }
  const forkRows = forks
    .map((fork, idx) => ({ fork, anchor: resolveAnchorNode(nodes, fork.cutPointTurnId, idx + 1) }))
    .sort((a, b) => (a.anchor?.y ?? 0) - (b.anchor?.y ?? 0))
    .map(({ fork, anchor }, idx, list): ForegroundLaneRow => ({
      id: `fork:${fork.branchId}`, kind: 'fork', title: fork.title,
      meta: `${fork.turnCount} 轮 · ${fork.updatedAtLabel}`,
      lane: 1, current: false, anchorTurnId: anchor?.turnId ?? null,
      spineAbove: true, spineBelow: idx < list.length - 1,
    }))
  return [head, ...forkRows]
}

export function buildBackgroundRows(
  nodes: readonly TrackNode[],
  workers: readonly TrackWorkerInput[],
): readonly BackgroundLaneRow[] {
  return workers
    .map((worker, idx) => ({ worker, anchor: resolveAnchorNode(nodes, worker.originTurnId, nodes.length - 1 - idx) }))
    .sort((a, b) => (a.anchor?.y ?? 0) - (b.anchor?.y ?? 0))
    .map(({ worker, anchor }) => {
      const visualState = classifyWorkerVisualState(worker.status)
      return {
        id: `worker:${worker.workItemId}`,
        title: worker.title,
        meta: worker.statusLabel,
        visualState,
        joined: visualState === 'completed',
        anchorTurnId: anchor?.turnId ?? null,
      }
    })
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
    return { y: round1(Math.max(0, active.y - 6)), height: 12, visible: true }
  }

  const height = Math.max(round1(maxY - minY), 10)
  const y = maxY - minY < 10 ? round1(Math.max(0, minY - 5)) : round1(minY)
  return { y, height, visible: true }
}
