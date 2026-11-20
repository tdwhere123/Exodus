export type TopologyNodeKind = 'main' | 'fork' | 'worker'

export interface TopologyLayoutNode {
  readonly id: string
  readonly parentId: string | null
  readonly kind: TopologyNodeKind
}

export interface TopologyLayout {
  readonly coords: Readonly<Record<string, { readonly row: number; readonly lane: number }>>
  readonly lanes: number
  readonly rows: number
}

/**
 * Non-crossing DFS multi-lane allocator (adapted from kokonut:ai-branches MIT geometry):
 * - Lane 0 is reserved exclusively for the continuous `main` spine.
 * - Each node visits its same-kind continuation child first on its current lane so deeper
 *   branches claim inner lanes and shallower branches claim outer lanes with zero crossings.
 * - Every Fork and delegated Worker sprouting from a different-kind parent receives its own
 *   dedicated column (`nextLane++`), ordered Fork lanes first then Worker lanes on the right.
 */
export function computeTopologyLayout(nodes: readonly TopologyLayoutNode[]): TopologyLayout {
  if (nodes.length === 0) return { coords: {}, lanes: 1, rows: 0 }

  const nodeMap = new Map(nodes.map(n => [n.id, n]))
  const childrenMap = new Map<string, TopologyLayoutNode[]>()
  const roots: TopologyLayoutNode[] = []

  for (const node of nodes) {
    if (node.parentId && nodeMap.has(node.parentId)) {
      const list = childrenMap.get(node.parentId) ?? []
      list.push(node)
      childrenMap.set(node.parentId, list)
    } else {
      roots.push(node)
    }
  }

  const coords: Record<string, { row: number; lane: number }> = {}
  let nextLane = 1
  let maxRow = 0

  const visit = (node: TopologyLayoutNode, row: number, lane: number) => {
    coords[node.id] = { row, lane }
    if (row > maxRow) maxRow = row

    const children = childrenMap.get(node.id) ?? []
    if (children.length === 0) return

    const continuation = children.find(child => child.kind === node.kind)
    const sideBranches = children
      .filter(child => child !== continuation)
      .sort((a, b) => {
        const rank = (k: TopologyNodeKind) => (k === 'main' ? 0 : k === 'fork' ? 1 : 2)
        return rank(a.kind) - rank(b.kind)
      })

    if (continuation) {
      visit(continuation, row + 1, lane)
    }

    for (const branch of sideBranches) {
      const branchLane = nextLane
      nextLane += 1
      visit(branch, row + 1, branchLane)
    }
  }

  for (const [idx, root] of roots.entries()) {
    const startLane = idx === 0 && root.kind === 'main' ? 0 : nextLane++
    visit(root, 0, startLane)
  }

  return { coords, lanes: Math.max(1, nextLane), rows: maxRow + 1 }
}


export function focusRoomTrackNodes<T extends TopologyLayoutNode & {
  readonly ownerBotId: string
  readonly speakerKind?: string | undefined
}>(nodes: readonly T[], botId: string): readonly T[] {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const visible = new Set(nodes.filter(node => node.parentId === null || node.ownerBotId === botId
    || (node.kind === 'main' && node.speakerKind === 'user')).map(node => node.id))
  return nodes.filter(node => visible.has(node.id)).map(node => {
    let parentId = node.parentId
    while (parentId && !visible.has(parentId)) parentId = byId.get(parentId)?.parentId ?? null
    return parentId === node.parentId ? node : { ...node, parentId }
  })
}
