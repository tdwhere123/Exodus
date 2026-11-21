import type { BotRecord, ModelEntry, RoomMessage, WorkItem, WorkItemStatus } from '@exodus/protocol'
import type { BatchFailureEntry } from '../onboarding/creation-result-card.tsx'
import { resolveAvatarSpec } from '../orb/orb-palette.ts'
import type {
  ActiveBranchView,
  StageWorkerItem,
  StatusTone,
  TopologyGraphModel,
} from './branch-view-models.ts'
import type { ComposerModelOption } from './composer-controls.tsx'
import { formatCatalogModelLabel } from './model-label.ts'

export type TurnProcessStepStatus = 'done' | 'running' | 'waiting' | 'failed'

export interface TurnProcessStepView {
  readonly id: string
  readonly kind: 'tool' | 'thinking' | 'search' | 'file' | 'approval' | 'error'
  readonly title: string
  readonly detail?: string | undefined
  readonly durationLabel?: string | undefined
  readonly status: TurnProcessStepStatus
}

export interface TurnProcessView {
  readonly durationLabel: string
  readonly steps: readonly TurnProcessStepView[]
}

export interface ChatMessageView {
  readonly id: string
  readonly role: 'user' | 'bot'
  readonly text: string
  readonly createdAt: number
  readonly process?: TurnProcessView | undefined
  readonly streaming?: boolean | undefined
}

export interface BatchCardState {
  readonly requestId: string
  readonly bots: readonly BotRecord[]
  readonly failures: readonly BatchFailureEntry[]
}

export interface InlineDelegationItem {
  readonly workItemId: string
  readonly kind: 'worker' | 'bot'
  readonly title: string
  readonly status: WorkItemStatus
  readonly statusLabel: string
  readonly statusTone: StatusTone
  readonly durationLabel: string
  readonly callerBot?: BotRecord | undefined
  readonly targetBot?: BotRecord | undefined
  readonly targetView: Extract<ActiveBranchView, { kind: 'worker' }>
}

export interface SpineTurnItem {
  readonly turnId: string
  readonly label: string
  readonly kind: 'user' | 'bot'
  readonly speakerColor?: string | undefined
}

export interface SpineForkItem {
  readonly branchId: string
  readonly title: string
  readonly cutPointTurnId: string | null
  readonly turnCount: number
  readonly updatedAtLabel: string
  readonly targetView: Extract<ActiveBranchView, { kind: 'fork' }>
}

export interface SpineWorkerItem {
  readonly workItemId: string
  readonly title: string
  readonly originTurnId: string | null
  readonly status: WorkItemStatus
  readonly statusLabel: string
  readonly targetView: Extract<ActiveBranchView, { kind: 'worker' }>
}

export interface SpineLanesModel {
  readonly forks: readonly SpineForkItem[]
  readonly workers: readonly SpineWorkerItem[]
}

export interface ComposerRunStripState {
  readonly kind: 'waiting_approval' | 'active_turn' | 'queued' | 'running_worker'
  readonly title: string
  readonly durationLabel?: string | undefined
  readonly queueCount?: number | undefined
  readonly canStopSession: boolean
  readonly targetView?: Extract<ActiveBranchView, { kind: 'worker' }> | undefined
}

const TEN_MINUTES_MS = 10 * 60 * 1000

function padTwo(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export function formatTimeOfDay(timestampMs: number): string {
  const date = new Date(timestampMs)
  return `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`
}

export function formatTurnTimestamp(timestampMs: number, referenceMs?: number): string {
  const date = new Date(timestampMs)
  const ref = new Date(referenceMs ?? Date.now())
  const sameDay =
    date.getFullYear() === ref.getFullYear()
    && date.getMonth() === ref.getMonth()
    && date.getDate() === ref.getDate()
  const clock = formatTimeOfDay(timestampMs)
  if (sameDay) return `今天 ${clock}`
  return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`
}

export function shouldShowTimestampDivider(
  prevTimestamp: number | null,
  currentTimestamp: number,
): boolean {
  if (prevTimestamp === null) return true
  return Math.abs(currentTimestamp - prevTimestamp) >= TEN_MINUTES_MS
}

export function formatDurationLabel(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  if (totalSeconds < 1) return '< 1 秒'
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes === 0) return `${seconds} 秒`
  return seconds === 0 ? `${minutes} 分` : `${minutes} 分 ${seconds} 秒`
}

export function describeDelegationStatus(status: WorkItemStatus): {
  readonly label: string
  readonly tone: StatusTone
} {
  switch (status) {
    case 'running': return { label: '运行中', tone: 'running' }
    case 'waiting_user': return { label: '等待确认', tone: 'waiting' }
    case 'completed': return { label: '已完成', tone: 'completed' }
    case 'failed': return { label: '失败', tone: 'failed' }
    case 'open': return { label: '待启动', tone: 'unknown' }
    case 'cancelled': return { label: '已停止', tone: 'unknown' }
    case 'unknown_pending_reconcile': return { label: '核实中', tone: 'unknown' }
  }
}

export function projectDelegationsByMessage(params: {
  readonly workItems: readonly WorkItem[]
  readonly stageWorkers: readonly StageWorkerItem[]
  readonly currentBindingId: string | null
  readonly botMap: ReadonlyMap<string, BotRecord>
}): Readonly<Record<string, readonly InlineDelegationItem[]>> {
  const { workItems, stageWorkers, currentBindingId, botMap } = params
  if (!currentBindingId) return {}

  const workerViewMap = new Map(stageWorkers.map(w => [w.workItem.workItemId, w.targetView]))
  const grouped: Record<string, InlineDelegationItem[]> = {}

  for (const item of workItems) {
    if (item.originBindingId !== currentBindingId || !item.originMessageId) continue
    const targetView = workerViewMap.get(item.workItemId)
    if (!targetView) continue

    const callerBot = botMap.get(item.ownerBotId)
    const crossBotId = item.audienceScope.kind === 'restricted_delegation'
      ? item.audienceScope.allowedBotIds.find(id => id !== item.ownerBotId)
      : undefined
    const targetBot = crossBotId ? botMap.get(crossBotId) : undefined
    const statusInfo = describeDelegationStatus(item.status)
    const elapsedMs = Math.max(0, item.updatedAt - item.createdAt)

    const entry: InlineDelegationItem = {
      workItemId: item.workItemId,
      kind: targetBot ? 'bot' : 'worker',
      title: item.title,
      status: item.status,
      statusLabel: statusInfo.label,
      statusTone: statusInfo.tone,
      durationLabel: formatDurationLabel(elapsedMs),
      callerBot,
      targetBot,
      targetView,
    }
    const bucket = grouped[item.originMessageId] ?? (grouped[item.originMessageId] = [])
    bucket.push(entry)
  }

  return grouped
}

export function extractSpineLanes(
  graph: TopologyGraphModel,
  options?: { readonly turnIdPrefix?: 'chat' | 'room' },
): SpineLanesModel {
  const seenForks = new Set<string>()
  const forks: SpineForkItem[] = []

  for (const node of graph.nodes) {
    if (node.kind !== 'fork' || node.targetView.kind !== 'fork') continue
    const view = node.targetView
    if (seenForks.has(view.branchId)) continue
    seenForks.add(view.branchId)
    const lastMsg = view.messages[view.messages.length - 1]
    forks.push({
      branchId: view.branchId,
      title: view.title,
      cutPointTurnId: view.cutPointTurnId ?? null,
      turnCount: view.messages.length,
      updatedAtLabel: lastMsg ? formatTimeOfDay(lastMsg.createdAt) : '分支',
      targetView: view,
    })
  }

  const prefix = options?.turnIdPrefix ?? 'chat'
  const seenWorkers = new Set<string>()
  const workers: SpineWorkerItem[] = []
  for (const item of graph.workers) {
    const id = item.workItem.workItemId
    if (seenWorkers.has(id)) continue
    seenWorkers.add(id)
    const originId = item.workItem.originMessageId
    workers.push({
      workItemId: id,
      title: item.workItem.title,
      originTurnId: originId ? `${prefix}:${originId}` : null,
      status: item.workItem.status,
      statusLabel: item.statusLabel,
      targetView: item.targetView,
    })
  }

  return { forks, workers }
}

export function deriveRunStripState(params: {
  readonly sending: boolean
  readonly sessionRunning: boolean
  readonly activeBotName?: string | undefined
  readonly queueCount: number
  readonly stageWorkers: readonly StageWorkerItem[]
  readonly currentBindingId: string | null
}): ComposerRunStripState | null {
  const { sending, sessionRunning, activeBotName, queueCount, stageWorkers, currentBindingId } = params
  const scopedWorkers = currentBindingId
    ? stageWorkers.filter(w => w.workItem.originBindingId === currentBindingId)
    : stageWorkers

  const waitingWorker = scopedWorkers.find(w => w.workItem.status === 'waiting_user')
  if (waitingWorker) {
    const elapsed = Math.max(0, waitingWorker.workItem.updatedAt - waitingWorker.workItem.createdAt)
    return {
      kind: 'waiting_approval',
      title: waitingWorker.workItem.title,
      durationLabel: formatDurationLabel(elapsed),
      canStopSession: false,
      targetView: waitingWorker.targetView,
    }
  }

  if (sending || sessionRunning) {
    return {
      kind: 'active_turn',
      title: activeBotName ? `${activeBotName} 正在回复` : '正在生成回复',
      canStopSession: true,
    }
  }

  if (queueCount > 0) {
    return {
      kind: 'queued',
      title: `排队中 · ${queueCount} 条待处理`,
      queueCount,
      canStopSession: false,
    }
  }

  const runningWorker = scopedWorkers.find(w => w.workItem.status === 'running')
  if (runningWorker) {
    const elapsed = Math.max(0, runningWorker.workItem.updatedAt - runningWorker.workItem.createdAt)
    return {
      kind: 'running_worker',
      title: runningWorker.workItem.title,
      durationLabel: formatDurationLabel(elapsed),
      canStopSession: false,
      targetView: runningWorker.targetView,
    }
  }

  return null
}

export function truncateTurnSnippet(prefix: string, body: string): string {
  const compact = body.replace(/\s+/g, ' ').trim()
  const snippet = compact.length > 22 ? `${compact.slice(0, 22)}…` : compact
  return snippet ? `${prefix} · ${snippet}` : prefix
}

export function formatModelSpec(
  providerId: string | null | undefined,
  modelId: string | null | undefined,
): string | null {
  if (!modelId) return null
  return providerId ? `${providerId}/${modelId}` : modelId
}

export function parseModelSpecParts(spec: string, catalog: readonly ModelEntry[]): {
  readonly providerId: string
  readonly modelId: string
  readonly entry?: ModelEntry | undefined
} | null {
  const matched = catalog.find(item => formatModelSpec(item.providerId, item.modelId) === spec)
  if (matched) return { providerId: matched.providerId, modelId: matched.modelId, entry: matched }
  const slash = spec.indexOf('/')
  if (slash <= 0 || slash >= spec.length - 1) return null
  return { providerId: spec.slice(0, slash), modelId: spec.slice(slash + 1) }
}

export function buildComposerModelOptions(
  catalog: readonly ModelEntry[],
): readonly ComposerModelOption[] {
  const options: ComposerModelOption[] = []
  for (const entry of catalog) {
    const spec = formatModelSpec(entry.providerId, entry.modelId)
    if (spec) {
      options.push({
        value: spec,
        label: formatCatalogModelLabel(entry),
        efforts: entry.efforts,
      })
    }
  }
  return options
}

export function buildMainSpineItems(params: {
  readonly routeKind: string
  readonly activeBranchKind: ActiveBranchView['kind']
  readonly hasActiveRoom: boolean
  readonly activeBotName?: string | undefined
  readonly roomMessages: readonly RoomMessage[]
  readonly chatMessages: readonly ChatMessageView[]
  readonly batchCards: readonly BatchCardState[]
  readonly botMap: ReadonlyMap<string, BotRecord>
}): readonly SpineTurnItem[] {
  const {
    routeKind,
    activeBranchKind,
    hasActiveRoom,
    activeBotName,
    roomMessages,
    chatMessages,
    batchCards,
    botMap,
  } = params
  if (activeBranchKind !== 'main') return []
  if (routeKind === 'room' && hasActiveRoom) {
    return roomMessages.map(msg => {
      const bot = msg.authorKind === 'bot' ? botMap.get(msg.authorId) : undefined
      const avatar = bot ? resolveAvatarSpec(bot.avatarSpec) : null
      const speakerColor = avatar?.kind === 'orb' ? avatar.spec.ink : undefined
      const speaker = msg.authorKind === 'user' ? '你'
        : msg.authorKind === 'deleted_bot_tombstone' ? '已删除'
          : (bot?.name ?? msg.authorId)
      return {
        turnId: `room:${msg.roomMessageId}`,
        label: truncateTurnSnippet(speaker, msg.body),
        kind: msg.authorKind === 'user' ? 'user' : 'bot',
        speakerColor,
      }
    })
  }
  if (routeKind !== 'bot') return []
  const speakerName = activeBotName ?? 'Bot'
  const list: SpineTurnItem[] = chatMessages.map((msg, idx) => ({
    turnId: `chat:${msg.id}`,
    label: truncateTurnSnippet(`${idx + 1} · ${msg.role === 'user' ? '你' : speakerName}`, msg.text),
    kind: msg.role,
  }))
  for (const card of batchCards) {
    list.push({
      turnId: `batch:${card.requestId}`,
      label: `批量创建 · ${card.bots.length} 位成员`,
      kind: 'bot',
    })
  }
  return list
}
