import { describe, expect, it } from 'vitest'
import type { WorkItemStatus } from '@exodus/protocol'
import {
  COMPANION_STAGE_METRICS,
  computePeerStageLayout,
  FLOATING_STAGE_METRICS,
  peerTier,
} from '../src/client/shell/liquid-peer-layout.ts'

function stageWorker(workItemId: string, status: string) {
  return { workItem: { workItemId, status: status as WorkItemStatus } }
}

describe('graduated peer-level liquid orb layout', () => {
  it('grades diameter by status: live or attention-needing peers medium, settled peers small', () => {
    expect(peerTier(stageWorker('a', 'running'))).toBe('medium')
    expect(peerTier(stageWorker('b', 'waiting_user'))).toBe('medium')
    expect(peerTier(stageWorker('c', 'unknown_pending_reconcile'))).toBe('medium')
    expect(peerTier(stageWorker('d', 'completed'))).toBe('small')
    expect(peerTier(stageWorker('e', 'cancelled'))).toBe('small')
  })

  it('puts the primary left and every peer to its right on one centerline, optically centered', () => {
    const layout = computePeerStageLayout(
      [stageWorker('done', 'completed'), stageWorker('run', 'running')],
      COMPANION_STAGE_METRICS,
    )
    expect(layout.primaryX).toBeLessThan(0)
    // Medium (live) peers lead; small (settled) peers follow.
    expect(layout.peers.map(p => [p.item.workItem.workItemId, p.size])).toEqual([['run', 38], ['done', 28]])
    const xs = [layout.primaryX, ...layout.peers.map(p => p.x)]
    expect([...xs].sort((a, b) => a - b)).toEqual(xs)
    // Labels never overlap between neighbouring peers.
    expect(layout.peers[1]!.x - layout.peers[0]!.x).toBeGreaterThanOrEqual(COMPANION_STAGE_METRICS.labelWidth)
    // Row extents (primary edge .. last label edge) are symmetric around x = 0.
    const left = layout.primaryX - COMPANION_STAGE_METRICS.primaryOpen / 2
    const right = layout.peers[1]!.x + COMPANION_STAGE_METRICS.labelWidth / 2
    expect(Math.abs(left + right)).toBeLessThanOrEqual(0.2)
    // One metaball neck bridges each neighbouring pair.
    expect(layout.necks).toHaveLength(2)
  })

  it('fits three peers inside the 248px companion column and summarises extras with an overflow orb', () => {
    const fit = computePeerStageLayout(
      ['a', 'b', 'c'].map(id => stageWorker(id, 'running')),
      COMPANION_STAGE_METRICS,
    )
    const left = fit.primaryX - COMPANION_STAGE_METRICS.primaryOpen / 2
    const right = fit.peers[2]!.x + COMPANION_STAGE_METRICS.labelWidth / 2
    expect(left).toBeGreaterThanOrEqual(-124)
    expect(right).toBeLessThanOrEqual(124)
    expect(fit.overflow).toBeNull()

    const crowded = computePeerStageLayout(
      ['a', 'b', 'c', 'd', 'e', 'f'].map(id => stageWorker(id, 'running')),
      FLOATING_STAGE_METRICS,
    )
    expect(crowded.peers).toHaveLength(FLOATING_STAGE_METRICS.maxPeers - 1)
    expect(crowded.overflow?.count).toBe(3)
  })
})
