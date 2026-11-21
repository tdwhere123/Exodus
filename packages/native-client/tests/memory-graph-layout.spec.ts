import { describe, expect, it } from 'vitest'
import { memoryRef, type GraphNodeView, type RelationEdgeView } from '@exodus/protocol'
import {
  connectedNeighbors,
  layoutMemoryGraph,
  MEMORY_GRAPH_MAX_NODES,
} from '../src/client/profile/memory-graph-layout.ts'

function node(id: string, layer: 'source' | 'cognition' = 'cognition'): GraphNodeView {
  return {
    memoryRef: memoryRef(id),
    label: `Node ${id}`,
    updatedAt: 1_760_000_000_000,
    layer,
    group: 'user_stated',
  }
}

function edge(
  from: string,
  to: string,
  edgeClass: RelationEdgeView['edgeClass'] = 'assertion',
): RelationEdgeView {
  return {
    from: memoryRef(from),
    to: memoryRef(to),
    kind: 'rel',
    edgeClass,
    evidenceCount: 1,
  }
}

describe('memory graph deterministic layout', () => {
  it('produces identical coordinates across repeated runs and different input orderings', () => {
    const nodesA = [node('m-center'), node('m-a'), node('m-b'), node('m-c'), node('m-d', 'source')]
    const nodesB = [node('m-d', 'source'), node('m-b'), node('m-center'), node('m-c'), node('m-a')]
    const edges = [
      edge('m-center', 'm-a', 'assertion'),
      edge('m-center', 'm-b', 'path_projection'),
      edge('m-center', 'm-c', 'exploratory'),
      edge('m-center', 'm-d', 'assertion'),
    ]

    const run1 = layoutMemoryGraph({ nodes: nodesA, edges, focus: memoryRef('m-center') })
    const run2 = layoutMemoryGraph({ nodes: nodesB, edges, focus: memoryRef('m-center') })

    expect(run1.capped).toBe(false)
    expect(run1.nodes).toEqual(run2.nodes)
    expect([...run1.positions.entries()]).toEqual([...run2.positions.entries()])
  })

  it('never moves already-placed nodes during 1-hop expansion', () => {
    const initialNodes = [node('m-1'), node('m-2'), node('m-3'), node('m-4')]
    const initialEdges = [
      edge('m-1', 'm-2'),
      edge('m-1', 'm-3'),
      edge('m-1', 'm-4'),
    ]

    const first = layoutMemoryGraph({
      nodes: initialNodes,
      edges: initialEdges,
      focus: memoryRef('m-1'),
    })

    const expandedNodes = [...initialNodes, node('m-5', 'source'), node('m-6')]
    const expandedEdges = [
      ...initialEdges,
      edge('m-2', 'm-5', 'path_projection'),
      edge('m-2', 'm-6', 'exploratory'),
    ]

    const second = layoutMemoryGraph({
      nodes: expandedNodes,
      edges: expandedEdges,
      focus: memoryRef('m-2'),
      existingPositions: first.positions,
    })

    for (const original of first.nodes) {
      const after = second.nodes.find(n => n.node.memoryRef === original.node.memoryRef)
      expect(after).toBeDefined()
      expect(after!.x).toBe(original.x)
      expect(after!.y).toBe(original.y)
    }

    const added5 = second.nodes.find(n => n.node.memoryRef === 'm-5')
    const added6 = second.nodes.find(n => n.node.memoryRef === 'm-6')
    expect(added5).toBeDefined()
    expect(added6).toBeDefined()
    expect(added5!.x !== added6!.x || added5!.y !== added6!.y).toBe(true)
  })

  it('enforces the 60-node cap while keeping focus and previously placed nodes', () => {
    const nodes = Array.from({ length: 72 }, (_, idx) => node(`m-${String(idx).padStart(3, '0')}`))
    const edges = nodes.slice(1).map(n => edge('m-000', n.memoryRef))
    const result = layoutMemoryGraph({
      nodes,
      edges,
      focus: memoryRef('m-071'),
    })

    expect(MEMORY_GRAPH_MAX_NODES).toBe(60)
    expect(result.capped).toBe(true)
    expect(result.totalBeforeCap).toBe(72)
    expect(result.nodes).toHaveLength(60)
    expect(result.nodes.some(n => n.node.memoryRef === 'm-071')).toBe(true)
  })

  it('computes 1-hop connected neighbors around the focused node', () => {
    const edges = [
      edge('m-1', 'm-2'),
      edge('m-2', 'm-3'),
      edge('m-4', 'm-1'),
    ]
    const neighbors = connectedNeighbors(memoryRef('m-1'), edges)
    expect([...neighbors].sort()).toEqual(['m-1', 'm-2', 'm-4'])
  })

  it('keeps 1-hop orbital neighbors clear of the top toolbar and caption band', () => {
    const nodes = [node('m-center'), ...Array.from({ length: 6 }, (_, i) => node(`m-n-${i}`))]
    const edges = nodes.slice(1).map(n => edge('m-center', n.memoryRef))
    const result = layoutMemoryGraph({ nodes, edges, focus: memoryRef('m-center') })
    for (const placed of result.nodes) {
      expect(placed.y).toBeGreaterThanOrEqual(74)
      expect(placed.y).toBeLessThanOrEqual(346)
    }
  })
})
