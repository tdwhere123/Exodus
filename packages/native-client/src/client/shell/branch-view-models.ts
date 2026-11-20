import type {
  BotRecord, DataSource, RoomMember, RoomMessage, RoomRecord,
  SessionBinding, WorkItem, WorkItemStatus,
} from '@exodus/protocol'
import { buildFallbackMockFork, MOCK_BOT_FORKS, MOCK_WORKER_DETAILS } from './branch-preview-fixtures.ts'
import type { ChatMessageView } from './center-stream-model.ts'
import { computeTopologyLayout, type TopologyLayout, type TopologyNodeKind } from './topology-layout.ts'

export { computeTopologyLayout, type TopologyLayout, type TopologyNodeKind }

export type StatusTone = 'running' | 'waiting' | 'failed' | 'completed' | 'unknown'

export interface WorkerStepView {
  readonly id: string
  readonly kind: 'tool' | 'progress' | 'result' | 'waiting' | 'error'
  readonly title: string
  readonly detail: string
  readonly meta?: string | undefined
}

export type ActiveBranchView =
  | { readonly kind: 'main'; readonly focusTurnId?: string | undefined }
  | {
      readonly kind: 'fork'
      readonly branchId: string
      readonly title: string
      readonly cutPointTitle: string
      readonly cutPointTurnId?: string | null | undefined
      readonly ownerBotId: string
      readonly messages: readonly ChatMessageView[]
    }
  | {
      readonly kind: 'worker'
      readonly workItemId: string
      readonly branchId: string
      readonly title: string
      readonly callerBotId: string
      readonly status: WorkItemStatus
      readonly goal: string
      readonly acceptanceCriteria: string
      readonly delegationMessage: string
      readonly steps: readonly WorkerStepView[]
      readonly resultSummary?: string | undefined
      readonly retryMeta: string
    }

export interface TopologyNode {
  readonly id: string
  readonly parentId: string | null
  readonly kind: TopologyNodeKind
  readonly branchId?: string | undefined
  readonly speakerKind?: 'user' | 'bot' | 'tombstone' | undefined
  readonly title: string
  readonly summary: string
  readonly ownerBotId: string
  readonly roleLabel: string
  readonly statusTone?: StatusTone | undefined
  readonly statusLabel?: string | undefined
  readonly workItemId?: string | undefined
  readonly targetView: ActiveBranchView
}

export interface TopologyEdge {
  readonly id: string
  readonly fromId: string
  readonly toId: string
  readonly kind: TopologyNodeKind
  readonly ownerBotId: string
}

export interface StageWorkerItem {
  readonly workItem: WorkItem
  readonly callerBot?: BotRecord | undefined
  readonly shortName: string
  readonly statusLabel: string
  readonly statusTone: StatusTone
  readonly targetView: Extract<ActiveBranchView, { kind: 'worker' }>
}

export interface TopologyGraphModel {
  readonly nodes: readonly TopologyNode[]
  readonly edges: readonly TopologyEdge[]
  readonly layout: TopologyLayout
  readonly workers: readonly StageWorkerItem[]
  readonly forkCount: number
  readonly workerCount: number
}

export interface DeriveTopologyInput {
  readonly bots: readonly BotRecord[]
  readonly bindings: readonly SessionBinding[]
  readonly workItems: readonly WorkItem[]
  readonly activeBot?: BotRecord | null | undefined
  readonly activeRoom?: RoomRecord | null | undefined
  readonly roomMembers?: readonly RoomMember[] | undefined
  readonly focusedRoomBotId?: string | null | undefined
  readonly chatMessages?: readonly ChatMessageView[] | undefined
  readonly roomMessages?: readonly RoomMessage[] | undefined
  readonly dataSource: DataSource
}

export function describeWorkStatus(status: WorkItemStatus): {
  readonly label: string
  readonly tone: StatusTone
} {
  switch (status) {
    case 'open': return { label: '待启动', tone: 'unknown' }
    case 'running': return { label: '执行中', tone: 'running' }
    case 'waiting_user': return { label: '等待你处理', tone: 'waiting' }
    case 'completed': return { label: '已完成', tone: 'completed' }
    case 'failed': return { label: '执行失败', tone: 'failed' }
    case 'cancelled': return { label: '已停止', tone: 'unknown' }
    case 'unknown_pending_reconcile': return { label: '结果未知，核实中', tone: 'unknown' }
  }
}

export function isBranchViewActive(node: TopologyNode, activeView: ActiveBranchView): boolean {
  if (activeView.kind === 'main') {
    if (node.kind !== 'main') return false
    return activeView.focusTurnId
      ? node.targetView.kind === 'main' && node.targetView.focusTurnId === activeView.focusTurnId
      : true
  }
  if (activeView.kind === 'fork') {
    return node.kind === 'fork' && node.targetView.kind === 'fork' && node.targetView.branchId === activeView.branchId
  }
  return node.kind === 'worker' && node.targetView.kind === 'worker' && node.targetView.workItemId === activeView.workItemId
}

export function conciseWorkerName(title: string): string {
  const cleaned = title.replace(/^(检索本地|确认工作区|校对\s*|核查\s*)/, '').trim()
  const base = cleaned.length > 0 ? cleaned : title
  return base.length > 6 ? `${base.slice(0, 6)}…` : base
}

function truncateLine(text: string, maxLen: number): string {
  const compact = text.replace(/\s+/g, ' ').trim()
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact
}

function buildWorkerTargetView(
  item: WorkItem,
  callerName: string,
  dataSource: DataSource,
): Extract<ActiveBranchView, { kind: 'worker' }> {
  const statusInfo = describeWorkStatus(item.status)
  const retryMeta = `重试 ${item.retryBudgetUsed}/${item.maxRetries}`
  const preset = dataSource === 'mock_unwired' ? MOCK_WORKER_DETAILS[item.workItemId] : undefined
  const base = {
    kind: 'worker' as const,
    workItemId: item.workItemId,
    branchId: `worker:${item.workItemId}`,
    title: item.title,
    callerBotId: item.ownerBotId,
    status: item.status,
    goal: item.goal || item.title,
    acceptanceCriteria: item.acceptanceCriteria || '按 Host 任务验收标准执行',
    retryMeta,
  }
  if (preset) {
    return {
      ...base,
      delegationMessage: preset.delegationMessage,
      steps: preset.steps,
      resultSummary: preset.resultSummary,
    }
  }
  return {
    ...base,
    delegationMessage: `由 ${callerName} 发起的独立临时 Worker，仅接收显式任务简报与当前授权工作目录。`,
    steps: [{
      id: `${item.workItemId}-state`,
      kind: item.status === 'failed' ? 'error'
        : item.status === 'waiting_user' ? 'waiting'
          : item.status === 'completed' ? 'result' : 'progress',
      title: `当前状态 · ${statusInfo.label}`,
      detail: item.activeAttemptId
        ? `活动尝试 ${item.activeAttemptId}（${retryMeta}）`
        : `工作项已登记（${retryMeta}）`,
      meta: statusInfo.label,
    }],
    resultSummary: item.status === 'completed' ? '工作项已完成，请核查关联产物与回执。' : undefined,
  }
}

function appendWorkerNodes(params: {
  readonly items: readonly WorkItem[]
  readonly anchorForItem: (item: WorkItem) => string
  readonly botMap: ReadonlyMap<string, BotRecord>
  readonly dataSource: DataSource
  readonly nodes: TopologyNode[]
  readonly edges: TopologyEdge[]
  readonly workers: StageWorkerItem[]
}) {
  const { items, anchorForItem, botMap, dataSource, nodes, edges, workers } = params
  const added = new Map<string, string>()

  for (const item of items) {
    const caller = botMap.get(item.ownerBotId)
    const statusInfo = describeWorkStatus(item.status)
    const targetView = buildWorkerTargetView(item, caller?.name ?? item.ownerBotId, dataSource)
    workers.push({
      workItem: item,
      callerBot: caller,
      shortName: conciseWorkerName(item.title),
      statusLabel: statusInfo.label,
      statusTone: statusInfo.tone,
      targetView,
    })

    const parentNodeId = (item.parentWorkItemId && added.get(item.parentWorkItemId)) || anchorForItem(item)
    const nodeId = `worker-node:${item.workItemId}`
    nodes.push({
      id: nodeId,
      parentId: parentNodeId,
      kind: 'worker',
      branchId: `worker:${item.workItemId}`,
      title: item.title,
      summary: `${caller?.name ?? item.ownerBotId} 委派 · ${item.goal || item.title}`,
      ownerBotId: item.ownerBotId,
      roleLabel: '子 Worker',
      statusTone: statusInfo.tone,
      statusLabel: statusInfo.label,
      workItemId: item.workItemId,
      targetView,
    })
    edges.push({ id: `${parentNodeId}->${nodeId}`, fromId: parentNodeId, toId: nodeId, kind: 'worker', ownerBotId: item.ownerBotId })
    added.set(item.workItemId, nodeId)
  }
}

function appendForkNodes(
  nodes: TopologyNode[],
  edges: TopologyEdge[],
  parentId: string,
  spec: {
    readonly branchId: string
    readonly title: string
    readonly cutPointTitle: string
    readonly cutPointTurnId?: string | null | undefined
    readonly ownerBotId: string
    readonly summary: string
    readonly messages: readonly ChatMessageView[]
  },
) {
  const headId = `fork-node:${spec.branchId}`
  if (nodes.some(n => n.id === headId)) return
  const targetView: Extract<ActiveBranchView, { kind: 'fork' }> = {
    kind: 'fork',
    branchId: spec.branchId,
    title: spec.title,
    cutPointTitle: spec.cutPointTitle,
    cutPointTurnId: spec.cutPointTurnId ?? null,
    ownerBotId: spec.ownerBotId,
    messages: spec.messages,
  }
  nodes.push({
    id: headId,
    parentId,
    kind: 'fork',
    branchId: spec.branchId,
    speakerKind: 'bot',
    title: spec.title,
    summary: spec.summary,
    ownerBotId: spec.ownerBotId,
    roleLabel: 'Fork 分支',
    targetView,
  })
  edges.push({ id: `${parentId}->${headId}`, fromId: parentId, toId: headId, kind: 'fork', ownerBotId: spec.ownerBotId })

  if (spec.messages.length >= 3) {
    const latest = spec.messages[spec.messages.length - 1]!
    const tailId = `fork-node:${spec.branchId}:tail`
    nodes.push({
      id: tailId,
      parentId: headId,
      kind: 'fork',
      branchId: spec.branchId,
      speakerKind: latest.role === 'user' ? 'user' : 'bot',
      title: `${spec.title} · 续聊`,
      summary: latest.text,
      ownerBotId: spec.ownerBotId,
      roleLabel: 'Fork 分支',
      targetView,
    })
    edges.push({ id: `${headId}->${tailId}`, fromId: headId, toId: tailId, kind: 'fork', ownerBotId: spec.ownerBotId })
  }
}

function countUniqueForks(nodes: readonly TopologyNode[]): number {
  const ids = new Set<string>()
  for (const node of nodes) {
    if (node.kind === 'fork') ids.add(node.branchId ?? node.id)
  }
  return ids.size
}

function deriveRoomTopology(
  input: DeriveTopologyInput,
  activeRoom: RoomRecord,
  botMap: ReadonlyMap<string, BotRecord>,
): TopologyGraphModel {
  const nodes: TopologyNode[] = []
  const edges: TopologyEdge[] = []
  const workers: StageWorkerItem[] = []
  const memberIds = new Set<string>(
    (input.roomMembers ?? [])
      .filter(m => m.roomId === activeRoom.roomId && m.status === 'active')
      .map(m => m.botId),
  )
  const coordId = activeRoom.coordinatorBotId ?? [...memberIds][0] ?? ''
  const roomItems = input.workItems.filter(w =>
    w.audienceScope.roomId === activeRoom.roomId || memberIds.has(w.ownerBotId),
  )
  const visibleItems = input.focusedRoomBotId
    ? roomItems.filter(w => w.ownerBotId === input.focusedRoomBotId)
    : roomItems

  const rootId = `room-root:${activeRoom.roomId}`
  nodes.push({
    id: rootId,
    parentId: null,
    kind: 'main',
    speakerKind: 'bot',
    title: `${activeRoom.name} · 共享主线`,
    summary: `Room 共享时间线（${memberIds.size} 位长期成员），点击回到完整 Room 讨论。`,
    ownerBotId: coordId,
    roleLabel: '主线',
    targetView: { kind: 'main' },
  })

  const mainTurnIds: string[] = [rootId]
  const relevantMsgs = (input.roomMessages ?? []).filter(m =>
    !input.focusedRoomBotId || m.authorKind === 'user' || (m.authorKind === 'bot' && m.authorId === input.focusedRoomBotId),
  )

  for (const msg of relevantMsgs.slice(0, 3)) {
    const parentId = mainTurnIds[mainTurnIds.length - 1]!
    const nodeId = `room-msg:${msg.roomMessageId}`
    const ownerId = msg.authorKind === 'bot' ? msg.authorId : coordId
    const speaker = msg.authorKind === 'user' ? '你'
      : msg.authorKind === 'deleted_bot_tombstone' ? '已删除'
        : (botMap.get(msg.authorId)?.name ?? msg.authorId)
    nodes.push({
      id: nodeId,
      parentId,
      kind: 'main',
      speakerKind: msg.authorKind === 'user' ? 'user' : msg.authorKind === 'deleted_bot_tombstone' ? 'tombstone' : 'bot',
      title: `${speaker}：${truncateLine(msg.body, 18)}`,
      summary: `seq ${msg.seq} · ${msg.body}`,
      ownerBotId: ownerId,
      roleLabel: '主线',
      targetView: { kind: 'main', focusTurnId: `room:${msg.roomMessageId}` },
    })
    edges.push({ id: `${parentId}->${nodeId}`, fromId: parentId, toId: nodeId, kind: 'main', ownerBotId: ownerId })
    mainTurnIds.push(nodeId)
  }

  const primaryAnchor = mainTurnIds[Math.min(2, mainTurnIds.length - 1)] ?? rootId
  const earlyAnchor = mainTurnIds[Math.min(1, mainTurnIds.length - 1)] ?? rootId

  if (input.dataSource === 'mock_unwired') {
    const candidates = input.focusedRoomBotId ? [input.focusedRoomBotId] : [coordId, 'bot-linus']
    for (const bid of candidates) {
      const firstFork = MOCK_BOT_FORKS[bid]?.[0]
      if (firstFork) {
        appendForkNodes(nodes, edges, primaryAnchor, firstFork)
        if (!input.focusedRoomBotId) break
      }
    }
  } else {
    const liveForks = input.bindings.filter(
      b => b.kind === 'bot_fork' && b.roomId === activeRoom.roomId && (!input.focusedRoomBotId || b.botId === input.focusedRoomBotId),
    )
    for (const fb of liveForks) {
      appendForkNodes(nodes, edges, primaryAnchor, {
        branchId: fb.bindingId,
        title: `分支 ${fb.bindingId.slice(-6)}`,
        cutPointTitle: fb.cutPointRef ?? 'Room 主线',
        cutPointTurnId: fb.cutPointRef ?? null,
        ownerBotId: fb.botId ?? coordId,
        summary: `同身份 Fork 会话（切点：${fb.cutPointRef ?? '最新切点'}）`,
        messages: [],
      })
    }
  }

  appendWorkerNodes({
    items: visibleItems,
    anchorForItem: item => (item.ownerBotId === coordId ? primaryAnchor : earlyAnchor),
    botMap,
    dataSource: input.dataSource,
    nodes,
    edges,
    workers,
  })

  return {
    nodes, edges, layout: computeTopologyLayout(nodes), workers,
    forkCount: countUniqueForks(nodes), workerCount: workers.length,
  }
}

export function deriveTopologyGraph(input: DeriveTopologyInput): TopologyGraphModel {
  const botMap = new Map(input.bots.map(b => [b.botId, b]))
  if (input.activeRoom) return deriveRoomTopology(input, input.activeRoom, botMap)
  if (!input.activeBot) {
    return { nodes: [], edges: [], layout: { coords: {}, lanes: 1, rows: 0 }, workers: [], forkCount: 0, workerCount: 0 }
  }

  const activeBot = input.activeBot
  const nodes: TopologyNode[] = []
  const edges: TopologyEdge[] = []
  const workers: StageWorkerItem[] = []
  const msgs = input.chatMessages ?? []
  const rootId = `bot-root:${activeBot.botId}`
  const firstTitle = msgs[0] ? truncateLine(msgs[0].text, 18) : `${activeBot.name} · 主线对话`

  nodes.push({
    id: rootId,
    parentId: null,
    kind: 'main',
    speakerKind: msgs[0]?.role === 'user' ? 'user' : 'bot',
    title: firstTitle,
    summary: msgs[0]?.text ?? `与 ${activeBot.name} 的连续主线对话。`,
    ownerBotId: activeBot.botId,
    roleLabel: '主线',
    targetView: msgs[0] ? { kind: 'main', focusTurnId: `chat:${msgs[0].id}` } : { kind: 'main' },
  })

  const mainIds: string[] = [rootId]
  const sampledMsgs = msgs.length <= 4
    ? msgs.slice(1)
    : [msgs[1]!, msgs[Math.floor(msgs.length / 2)]!, msgs[msgs.length - 1]!]

  for (const msg of sampledMsgs) {
    const parentId = mainIds[mainIds.length - 1]!
    const turnId = `bot-turn:${msg.id}`
    nodes.push({
      id: turnId,
      parentId,
      kind: 'main',
      speakerKind: msg.role === 'user' ? 'user' : 'bot',
      title: truncateLine(msg.text, 18),
      summary: msg.text,
      ownerBotId: activeBot.botId,
      roleLabel: '主线',
      targetView: { kind: 'main', focusTurnId: `chat:${msg.id}` },
    })
    edges.push({ id: `${parentId}->${turnId}`, fromId: parentId, toId: turnId, kind: 'main', ownerBotId: activeBot.botId })
    mainIds.push(turnId)
  }

  const anchorId = mainIds[Math.min(1, mainIds.length - 1)] ?? rootId

  if (input.dataSource === 'mock_unwired') {
    const mockForks = MOCK_BOT_FORKS[activeBot.botId] ?? [buildFallbackMockFork(activeBot.botId, activeBot.name, firstTitle)]
    for (const fork of mockForks) appendForkNodes(nodes, edges, anchorId, fork)
  } else {
    for (const fb of input.bindings.filter(b => b.kind === 'bot_fork' && b.botId === activeBot.botId)) {
      appendForkNodes(nodes, edges, anchorId, {
        branchId: fb.bindingId,
        title: `Fork · ${fb.bindingId.slice(-6)}`,
        cutPointTitle: fb.cutPointRef ?? firstTitle,
        cutPointTurnId: fb.cutPointRef ?? null,
        ownerBotId: activeBot.botId,
        summary: `同身份分支会话（切点：${fb.cutPointRef ?? '主线最新回合'}）`,
        messages: [],
      })
    }
  }

  appendWorkerNodes({
    items: input.workItems.filter(w => w.ownerBotId === activeBot.botId),
    anchorForItem: () => anchorId,
    botMap,
    dataSource: input.dataSource,
    nodes,
    edges,
    workers,
  })

  return {
    nodes, edges, layout: computeTopologyLayout(nodes), workers,
    forkCount: countUniqueForks(nodes), workerCount: workers.length,
  }
}
