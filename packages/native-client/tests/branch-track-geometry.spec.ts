import { describe, expect, it } from 'vitest'
import {
  buildBackgroundRows,
  buildForegroundRows,
  buildLaneCurve,
  buildTrackGeometry,
  classifyWorkerVisualState,
  computeLitViewportSegment,
  FORK_MARK_X,
  FORK_PAD_TOP,
  layoutTrackNodes,
  MAIN_X,
  MAX_NODE_PITCH,
  MIN_NODE_PITCH,
  PAD_Y,
  WORKER_LANE_X,
  type RawTrackMeasurement,
  type TrackWorkerInput,
} from '../src/client/shell/branch-track-geometry.ts'

function makeTurn(turnId: string, pos: number, kind: 'user' | 'bot' = 'user'): RawTrackMeasurement {
  const at = Math.round(pos * 1000)
  return { turnId, label: `Turn ${turnId}`, kind, at, endAt: at + 120, pos }
}

function worker(workItemId: string, originTurnId: string | null, status: TrackWorkerInput['status']): TrackWorkerInput {
  return { workItemId, title: workItemId, originTurnId, status, statusLabel: status }
}

function pitches(ys: readonly number[]): number[] {
  return ys.slice(1).map((y, i) => Math.round((y - ys[i]!) * 10) / 10)
}

describe('branch track rest layout', () => {
  it('never clumps turns whose real tops are packed into the first slice of a long scroll', () => {
    // Four short turns followed by one huge rich card: raw positions all sit near the top.
    const measured = [0.01, 0.03, 0.05, 0.08, 0.12].map((pos, i) => makeTurn(`chat:m-${i}`, pos, i % 2 ? 'bot' : 'user'))
    const nodes = layoutTrackNodes(measured, 360)
    expect(nodes).toHaveLength(5)
    expect(nodes[0]!.y).toBe(PAD_Y)
    for (const pitch of pitches(nodes.map(n => n.y))) {
      expect(pitch).toBeGreaterThanOrEqual(MIN_NODE_PITCH)
    }
    // The spine grows with the conversation instead of stretching to the full height.
    expect(nodes[4]!.y).toBeLessThanOrEqual(PAD_Y + 4 * MAX_NODE_PITCH)
  })

  it('keeps proportional rhythm while honouring the minimum pitch', () => {
    const nodes = layoutTrackNodes([makeTurn('a', 0), makeTurn('b', 0.02), makeTurn('c', 0.9), makeTurn('d', 1)], 400)
    const gaps = pitches(nodes.map(n => n.y))
    expect(gaps[0]).toBeGreaterThanOrEqual(MIN_NODE_PITCH)
    // The real jump between b and c reads as a wider gap than a -> b.
    expect(gaps[1]!).toBeGreaterThan(gaps[0]!)
  })

  it('merges into rank buckets only when the track physically cannot fit the minimum pitch', () => {
    const measured = Array.from({ length: 40 }, (_, i) => makeTurn(`t-${i}`, i / 40))
    const nodes = layoutTrackNodes(measured, 200)
    const capacity = Math.floor((200 - 2 * PAD_Y) / MIN_NODE_PITCH) + 1
    expect(nodes.length).toBeLessThanOrEqual(capacity)
    expect(nodes.flatMap(n => n.turnIds)).toHaveLength(40)
    expect(Math.min(...pitches(nodes.map(n => n.y)))).toBeGreaterThanOrEqual(MIN_NODE_PITCH)
  })
})

describe('foreground vs background topology', () => {
  const measured = [makeTurn('chat:m-1', 0.1), makeTurn('chat:m-2', 0.3, 'bot'), makeTurn('chat:m-3', 0.6), makeTurn('chat:m-4', 0.9, 'bot')]
  const forks = [
    { branchId: 'fork-a', title: '排版对照', cutPointTurnId: 'chat:m-2', turnCount: 4, updatedAtLabel: '10:15' },
    { branchId: 'fork-b', title: '并行分支', cutPointTurnId: 'chat:m-2', turnCount: 2, updatedAtLabel: '10:18' },
  ]

  it('places fork cut-points left of the spine and live workers on a parallel right lane, never colliding', () => {
    const geometry = buildTrackGeometry({
      trackHeight: 360, measured, forks, mode: 'main',
      workers: [worker('wi-run', 'chat:m-2', 'running'), worker('wi-done', 'chat:m-1', 'completed')],
    })
    // Sibling forks off one turn share a single quiet mark.
    expect(geometry.forkMarks).toHaveLength(1)
    const mark = geometry.forkMarks[0]!
    expect(mark.branchIds).toEqual(['fork-a', 'fork-b'])
    expect(mark.tipX).toBe(FORK_MARK_X)
    expect(mark.tipX).toBeLessThan(MAIN_X)

    const lane = geometry.backgroundLane!
    expect(lane.workItemIds).toEqual(['wi-run'])
    expect(lane.state).toBe('running')
    expect(WORKER_LANE_X).toBeGreaterThan(MAIN_X)
    // Running work extends to the present (latest turn) and has no join-back path.
    expect(lane.endY).toBe(geometry.nodes[geometry.nodes.length - 1]!.y)
    expect(lane.outPathD).toBe(buildLaneCurve(MAIN_X, mark.y, WORKER_LANE_X, mark.y + 12))
  })

  it('shows no rest lane for settled work and prioritises waiting_user for the amber cue', () => {
    const settled = buildTrackGeometry({ trackHeight: 360, measured, forks: [], workers: [worker('wi-done', 'chat:m-1', 'completed')] })
    expect(settled.backgroundLane).toBeNull()

    const waiting = buildTrackGeometry({
      trackHeight: 360, measured, forks: [],
      workers: [worker('wi-run', 'chat:m-3', 'running'), worker('wi-wait', 'chat:m-2', 'waiting_user')],
    })
    expect(waiting.backgroundLane?.state).toBe('waiting_user')
    expect(waiting.backgroundLane?.originY).toBe(waiting.nodes[1]!.y)
  })

  it('draws the parent cut-point in a Fork and suppresses main-lane cues there', () => {
    const geometry = buildTrackGeometry({
      trackHeight: 360, measured, mode: 'fork', forks, workers: [worker('wi-run', 'chat:m-2', 'running')],
    })
    expect(geometry.nodes[0]!.y).toBe(FORK_PAD_TOP)
    expect(geometry.parentCut).not.toBeNull()
    expect(geometry.parentCut!.cutY).toBeLessThan(geometry.nodes[0]!.y)
    expect(geometry.forkMarks).toEqual([])
    expect(geometry.backgroundLane).toBeNull()
  })

  it('builds an ai-branches row graph: current main lane first, forks branch into lane 1 by cut order', () => {
    const nodes = layoutTrackNodes(measured, 360)
    const rows = buildForegroundRows({ mode: 'main', nodes, forks, originLabel: '原对话', currentLabel: '当前分支' })
    expect(rows.map(r => [r.kind, r.lane, r.current])).toEqual([['main', 0, true], ['fork', 1, false], ['fork', 1, false]])
    expect(rows[0]!.spineBelow).toBe(true)
    expect(rows[1]!.spineBelow).toBe(true)
    expect(rows[2]!.spineBelow).toBe(false)

    const forkRows = buildForegroundRows({ mode: 'fork', nodes, forks: [], originLabel: '原对话', currentLabel: '排版对照' })
    expect(forkRows.map(r => [r.kind, r.current])).toEqual([['origin', false], ['fork', true]])
    expect(forkRows[1]!.title).toBe('排版对照')
  })

  it('joins background rows back to the spine only after confirmed completion', () => {
    const nodes = layoutTrackNodes(measured, 360)
    const rows = buildBackgroundRows(nodes, [
      worker('wi-done', 'chat:m-1', 'completed'),
      worker('wi-reconcile', 'chat:m-2', 'unknown_pending_reconcile'),
      worker('wi-wait', 'chat:m-3', 'waiting_user'),
      worker('wi-fail', 'chat:m-4', 'failed'),
    ])
    expect(rows.map(r => [r.id, r.joined])).toEqual([
      ['worker:wi-done', true],
      ['worker:wi-reconcile', false],
      ['worker:wi-wait', false],
      ['worker:wi-fail', false],
    ])
    expect(classifyWorkerVisualState('unknown_pending_reconcile')).toBe('unknown_pending_reconcile')
    expect(classifyWorkerVisualState('cancelled')).toBe('inactive')
  })
})

describe('lit viewport segment', () => {
  it('spans in-view nodes and hides on an empty track', () => {
    const nodes = layoutTrackNodes([makeTurn('a', 0.1), makeTurn('b', 0.4, 'bot'), makeTurn('c', 0.8, 'bot')], 300)
    const segment = computeLitViewportSegment(nodes, new Set([0, 1]), 0)
    expect(segment.visible).toBe(true)
    expect(segment.y).toBe(nodes[0]!.y)
    expect(segment.height).toBe(Math.round((nodes[1]!.y - nodes[0]!.y) * 10) / 10)
    expect(computeLitViewportSegment([], new Set(), 0)).toEqual({ y: PAD_Y, height: 0, visible: false })
  })
})
