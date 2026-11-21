import type { WorkItemStatus } from '@exodus/protocol'

/*
 * Peer-level liquid orb layout: the primary Bot orb and its sub-Workers share
 * ONE horizontal centerline. Hierarchy is carried by diameter alone (live or
 * attention-needing Workers medium, settled Workers small), never by stacking
 * cards. Positions are offsets from the arena center so that the expanded row
 * as a whole (orbs + micro-labels) stays optically centered, and at rest every
 * peer coalesces back to x = 0 behind the dead-center primary orb.
 */

export interface PeerStageMetrics {
  readonly primaryRest: number
  readonly primaryOpen: number
  readonly medium: number
  readonly small: number
  /** Edge-to-edge gap bridged by the metaball neck. */
  readonly gap: number
  /** Micro-label width under each peer; neighbours never overlap labels. */
  readonly labelWidth: number
  readonly maxPeers: number
}

export const COMPANION_STAGE_METRICS: PeerStageMetrics = {
  primaryRest: 64, primaryOpen: 54, medium: 38, small: 28, gap: 16, labelWidth: 60, maxPeers: 3,
}

export const FLOATING_STAGE_METRICS: PeerStageMetrics = {
  primaryRest: 56, primaryOpen: 56, medium: 40, small: 30, gap: 18, labelWidth: 68, maxPeers: 4,
}

/** Structural slice of a stage Worker; keeps this layout free of view-model/JSX imports. */
export interface PeerStageWorker {
  readonly workItem: { readonly status: WorkItemStatus }
}

export interface PeerOrbPlacement<T extends PeerStageWorker = PeerStageWorker> {
  readonly item: T
  readonly tier: 'medium' | 'small'
  readonly size: number
  readonly x: number
}

/** A capsule bridging two neighbouring orbs; its thin waist reads as a liquid neck. */
export interface PeerNeckPlacement {
  readonly x: number
  readonly width: number
  readonly height: number
}

export interface PeerStageLayout<T extends PeerStageWorker = PeerStageWorker> {
  readonly primaryX: number
  readonly peers: readonly PeerOrbPlacement<T>[]
  readonly necks: readonly PeerNeckPlacement[]
  /** Workers beyond `maxPeers`, summarised by a small overflow orb. */
  readonly overflow: { readonly count: number; readonly x: number; readonly size: number } | null
}

/** Running / waiting / failed / reconcile need attention and read as medium peers. */
export function peerTier(item: PeerStageWorker): 'medium' | 'small' {
  const status = item.workItem.status
  return status === 'completed' || status === 'cancelled' || status === 'open' ? 'small' : 'medium'
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

export function computePeerStageLayout<T extends PeerStageWorker>(
  workers: readonly T[],
  metrics: PeerStageMetrics,
): PeerStageLayout<T> {
  const ordered = [...workers].sort((a, b) => (peerTier(a) === peerTier(b) ? 0 : peerTier(a) === 'medium' ? -1 : 1))
  const hasOverflow = ordered.length > metrics.maxPeers
  const shown = ordered.slice(0, hasOverflow ? metrics.maxPeers - 1 : metrics.maxPeers)

  const slots: { readonly size: number }[] = shown.map(item => ({
    size: peerTier(item) === 'medium' ? metrics.medium : metrics.small,
  }))
  if (hasOverflow) slots.push({ size: metrics.small })

  const centers: number[] = []
  let prevCenter = 0
  let prevRadius = metrics.primaryOpen / 2
  slots.forEach((slot, idx) => {
    const radius = slot.size / 2
    const edgePitch = prevRadius + metrics.gap + radius
    // Labels sit under peers only, so the primary -> first peer pitch ignores them.
    const pitch = idx === 0 ? edgePitch : Math.max(edgePitch, metrics.labelWidth + 4)
    prevCenter += pitch
    centers.push(prevCenter)
    prevRadius = radius
  })

  const left = -metrics.primaryOpen / 2
  const lastCenter = centers[centers.length - 1] ?? 0
  const lastRadius = slots[slots.length - 1]?.size ?? 0
  const right = centers.length > 0 ? Math.max(lastCenter + lastRadius / 2, lastCenter + metrics.labelWidth / 2) : metrics.primaryOpen / 2
  const shift = -(left + right) / 2

  const peers = shown.map((item, idx) => ({
    item,
    tier: peerTier(item),
    size: slots[idx]!.size,
    x: round1(centers[idx]! + shift),
  }))
  const necks: PeerNeckPlacement[] = []
  let prevX = shift
  let prevSize = metrics.primaryOpen
  slots.forEach((slot, idx) => {
    const x = centers[idx]! + shift
    const leftEdge = prevX + prevSize / 2
    const rightEdge = x - slot.size / 2
    necks.push({
      x: round1((leftEdge + rightEdge) / 2),
      // Overlap each orb's pigment halo slightly so the goo threshold fuses them.
      width: round1(rightEdge - leftEdge + 12),
      height: slot.size >= metrics.medium ? 12 : 10,
    })
    prevX = x
    prevSize = slot.size
  })

  return {
    primaryX: round1(shift),
    peers,
    necks,
    overflow: hasOverflow
      ? { count: ordered.length - shown.length, x: round1(lastCenter + shift), size: metrics.small }
      : null,
  }
}
