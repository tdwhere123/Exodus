import { describe, expect, it } from 'vitest'
import {
  buildCubicForkPath,
  buildCubicJoinPath,
  buildTrackGeometry,
  classifyWorkerVisualState,
  computeLitViewportSegment,
  LANE_PITCH_EXPANDED,
  LANE_PITCH_REST,
  MAIN_X,
  mergeTrackNodes,
  NODE_MERGE_GAP,
  PAD_Y,
  STUB_DY,
  type RawTrackMeasurement,
} from '../src/client/shell/branch-track-geometry.ts'

function makeTurn(
  turnId: string,
  pos: number,
  kind: 'user' | 'bot' = 'user',
  at = Math.round(pos * 1000),
): RawTrackMeasurement {
  return {
    turnId,
    label: `Turn ${turnId}`,
    kind,
    at,
    endAt: at + 120,
    pos,
  }
}

describe('branch track geometry', () => {
  it('merges turns closer than NODE_MERGE_GAP (7px) while preserving turnIds and endAt', () => {
    expect(NODE_MERGE_GAP).toBe(7)
    // trackHeight = 224 -> usableHeight = 200 (PAD_Y = 12 top & bottom).
    // pos 0.10 -> y = 32, pos 0.12 -> y = 36 (gap 4 < 7 -> merge), pos 0.20 -> y = 52 (gap 20 >= 7 -> distinct).
    const nodes = mergeTrackNodes(
      [
        makeTurn('chat:m-1', 0.10, 'user', 100),
        makeTurn('chat:m-2', 0.12, 'bot', 160),
        makeTurn('chat:m-3', 0.20, 'user', 320),
      ],
      224,
    )

    expect(nodes).toHaveLength(2)
    expect(nodes[0]?.turnId).toBe('chat:m-1')
    expect(nodes[0]?.turnIds).toEqual(['chat:m-1', 'chat:m-2'])
    expect(nodes[0]?.endAt).toBe(280)
    expect(nodes[0]?.y).toBe(32)
    expect(nodes[1]?.turnId).toBe('chat:m-3')
    expect(nodes[1]?.turnIds).toEqual(['chat:m-3'])
    expect(nodes[1]?.y).toBe(52)
  })

  it('generates smooth cubic bezier fork stubs at rest (12px) and expanded (18px) lane pitches', () => {
    const restPath = buildCubicForkPath(MAIN_X, 40, MAIN_X + LANE_PITCH_REST, 40 + STUB_DY)
    expect(restPath).toBe('M 12 40 C 12 48.4 24 52.6 24 61')

    const geometry = buildTrackGeometry({
      trackHeight: 224,
      measured: [
        makeTurn('chat:m-1', 0.10, 'user'),
        makeTurn('chat:m-2', 0.20, 'bot'),
        makeTurn('chat:m-3', 0.50, 'user'),
      ],
      forks: [
        {
          branchId: 'fork-a',
          title: '排版对照',
          cutPointTurnId: 'chat:m-2',
          turnCount: 4,
          updatedAtLabel: '10:15',
        },
        {
          branchId: 'fork-b',
          title: '并行分支',
          cutPointTurnId: 'chat:m-2',
          turnCount: 2,
          updatedAtLabel: '10:18',
        },
      ],
      workers: [],
    })

    expect(geometry.forks).toHaveLength(2)
    const [first, second] = geometry.forks
    expect(first?.anchorTurnId).toBe('chat:m-2')
    expect(first?.lane).toBe(1)
    expect(first?.tipX).toBe(MAIN_X + LANE_PITCH_REST)
    expect(first?.expandedTipX).toBe(MAIN_X + LANE_PITCH_EXPANDED)
    expect(first?.pathD).toBe('M 12 52 C 12 60.4 24 64.6 24 73')
    expect(first?.expandedPathD).toBe('M 12 52 C 12 60.4 30 64.6 30 73')

    // Overlapping vertical span on the same anchor promotes the sibling fork to lane 2.
    expect(second?.lane).toBe(2)
    expect(second?.tipX).toBe(MAIN_X + 2 * LANE_PITCH_REST)
    expect(second?.expandedTipX).toBe(MAIN_X + 2 * LANE_PITCH_EXPANDED)
  })

  it('anchors workers to merged turnIds and emits a join-back curve only when completed', () => {
    const geometry = buildTrackGeometry({
      trackHeight: 324,
      measured: [
        makeTurn('chat:m-1', 0.10, 'user'),
        makeTurn('chat:m-2', 0.11, 'bot'), // merges into chat:m-1
        makeTurn('chat:m-3', 0.55, 'bot'),
      ],
      forks: [],
      workers: [
        {
          workItemId: 'wi-done',
          title: '对比度校对',
          originTurnId: 'chat:m-2',
          status: 'completed',
          statusLabel: '已完成',
        },
        {
          workItemId: 'wi-run',
          title: '字体扫描',
          originTurnId: 'chat:m-3',
          status: 'running',
          statusLabel: '执行中',
        },
      ],
    })

    const done = geometry.workers.find(w => w.workItemId === 'wi-done')
    const running = geometry.workers.find(w => w.workItemId === 'wi-run')

    expect(done).toBeDefined()
    expect(done?.anchorTurnId).toBe('chat:m-1')
    expect(done?.isCompleted).toBe(true)
    expect(done?.visualState).toBe('completed')
    expect(done?.joinPathD).toBe(buildCubicJoinPath(done!.tipX, done!.tipY, MAIN_X, done!.tipY + 16))
    expect(done?.expandedJoinPathD).toBe(
      buildCubicJoinPath(done!.expandedTipX, done!.tipY, MAIN_X, done!.tipY + 16),
    )

    expect(running).toBeDefined()
    expect(running?.isCompleted).toBe(false)
    expect(running?.visualState).toBe('running')
    expect(running?.joinPathD).toBeNull()
    expect(running?.expandedJoinPathD).toBeNull()
  })

  it('never marks unknown_pending_reconcile as completed or attaches a join-back curve', () => {
    expect(classifyWorkerVisualState('unknown_pending_reconcile')).toBe('unknown_pending_reconcile')

    const geometry = buildTrackGeometry({
      trackHeight: 280,
      measured: [makeTurn('chat:m-1', 0.25, 'bot')],
      forks: [],
      workers: [
        {
          workItemId: 'wi-reconcile',
          title: '重启回执核实',
          originTurnId: 'chat:m-1',
          status: 'unknown_pending_reconcile',
          statusLabel: '结果未知，核实中',
        },
        {
          workItemId: 'wi-wait',
          title: '只读目录确认',
          originTurnId: 'chat:m-1',
          status: 'waiting_user',
          statusLabel: '等待你处理',
        },
        {
          workItemId: 'wi-fail',
          title: '越界路径检查',
          originTurnId: 'chat:m-1',
          status: 'failed',
          statusLabel: '执行失败',
        },
      ],
    })

    const reconcile = geometry.workers.find(w => w.workItemId === 'wi-reconcile')
    expect(reconcile?.isCompleted).toBe(false)
    expect(reconcile?.visualState).toBe('unknown_pending_reconcile')
    expect(reconcile?.joinPathD).toBeNull()
    expect(reconcile?.expandedJoinPathD).toBeNull()

    const waiting = geometry.workers.find(w => w.workItemId === 'wi-wait')
    expect(waiting?.isCompleted).toBe(false)
    expect(waiting?.visualState).toBe('waiting_user')
    expect(waiting?.joinPathD).toBeNull()

    const failed = geometry.workers.find(w => w.workItemId === 'wi-fail')
    expect(failed?.isCompleted).toBe(false)
    expect(failed?.visualState).toBe('failed')
    expect(failed?.joinPathD).toBeNull()
  })

  it('computes GPU-friendly lit viewport segment coordinates from in-view nodes', () => {
    const nodes = mergeTrackNodes(
      [
        makeTurn('chat:m-1', 0.1, 'user'),
        makeTurn('chat:m-2', 0.4, 'bot'),
        makeTurn('chat:m-3', 0.8, 'bot'),
      ],
      224,
    )

    const segment = computeLitViewportSegment(nodes, new Set([0, 1]), 0)
    expect(segment.visible).toBe(true)
    expect(segment.y).toBe(nodes[0]!.y)
    expect(segment.height).toBe(nodes[1]!.y - nodes[0]!.y)

    const empty = computeLitViewportSegment([], new Set(), 0)
    expect(empty).toEqual({ y: PAD_Y, height: 0, visible: false })
  })
})
