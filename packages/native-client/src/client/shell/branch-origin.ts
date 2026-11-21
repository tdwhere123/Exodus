import type { BotRecord, RoomRecord, SessionBinding, WorkItem } from '@exodus/protocol'

export type OriginRightPanelTab = 'files' | 'preview' | 'changes' | 'terminal' | 'pr' | null

export interface OriginRouteInput {
  readonly routeKind: 'bot' | 'room' | 'onboarding' | 'settings' | 'profile'
  readonly targetId: string | null
  readonly rightPanelOpen: boolean
  readonly rightPanelTab: OriginRightPanelTab
  readonly rightPanelWidth: number
  readonly sessionCardOpen: boolean
}

export interface BranchOriginSnapshot {
  readonly routeKind: 'bot' | 'room'
  readonly targetId: string
  readonly anchorTurnId: string | null
  readonly anchorOffset: number
  readonly scrollTop: number
  readonly draftKey: string
  readonly rightPanel: {
    readonly open: boolean
    readonly tab: OriginRightPanelTab
    readonly width: number
  }
  readonly sessionCardOpen: boolean
}

export type OriginAvailabilityResult =
  | { readonly available: true }
  | { readonly available: false; readonly reason: string }

export type WorkerSupplementResolution =
  | { readonly kind: 'room'; readonly roomId: string; readonly draftKey: string }
  | { readonly kind: 'bot'; readonly botId: string; readonly draftKey: string }
  | {
      readonly kind: 'fork'
      readonly bindingId: string
      readonly ownerBotId: string
      readonly roomId: string | null
      readonly parentBindingId: string | null
      readonly cutPointRef: string | null
      readonly draftKey: string
    }
  | { readonly kind: 'unavailable'; readonly reason: string }

export function captureOriginSnapshot(params: {
  readonly routeState: OriginRouteInput
  readonly draftKey: string
  readonly scrollTop: number
  readonly anchorTurnId: string | null
  readonly anchorOffset: number
}): BranchOriginSnapshot | null {
  const { routeState, draftKey, scrollTop, anchorTurnId, anchorOffset } = params
  if ((routeState.routeKind !== 'bot' && routeState.routeKind !== 'room') || !routeState.targetId) {
    return null
  }
  return {
    routeKind: routeState.routeKind,
    targetId: routeState.targetId,
    anchorTurnId,
    anchorOffset,
    scrollTop: Math.max(0, scrollTop),
    draftKey,
    rightPanel: {
      open: routeState.rightPanelOpen,
      tab: routeState.rightPanelTab,
      width: routeState.rightPanelWidth,
    },
    sessionCardOpen: routeState.sessionCardOpen,
  }
}

export function validateOriginAvailability(
  snapshot: BranchOriginSnapshot,
  context: {
    readonly bots: readonly BotRecord[]
    readonly rooms: readonly RoomRecord[]
  },
): OriginAvailabilityResult {
  if (snapshot.routeKind === 'bot') {
    const bot = context.bots.find(b => b.botId === snapshot.targetId)
    if (!bot) return { available: false, reason: '原对话 Bot 已不存在，已留在当前视图。' }
    if (bot.lifecycleState === 'archived') {
      return { available: false, reason: `原对话 Bot「${bot.name}」已归档，无法返回原对话，已保留当前工作视图。` }
    }
    if (bot.lifecycleState === 'deleted_tombstone') {
      return { available: false, reason: '原对话 Bot 已被永久删除，无法返回原对话，已保留当前工作视图。' }
    }
    return { available: true }
  }

  const room = context.rooms.find(r => r.roomId === snapshot.targetId)
  if (!room) return { available: false, reason: '原对话 Room 已不存在，已留在当前视图。' }
  if (room.lifecycleState !== 'active') {
    return { available: false, reason: `原对话 Room「${room.name}」已归档，无法返回原对话，已保留当前工作视图。` }
  }
  return { available: true }
}

export function computeRestoredScrollTop(params: {
  readonly currentScrollTop: number
  readonly anchorViewportTop: number | null
  readonly containerViewportTop: number
  readonly savedAnchorOffset: number
  readonly fallbackScrollTop: number
}): number {
  if (params.anchorViewportTop === null) return Math.max(0, params.fallbackScrollTop)
  const currentOffset = params.anchorViewportTop - params.containerViewportTop
  const delta = currentOffset - params.savedAnchorOffset
  return Math.max(0, params.currentScrollTop + delta)
}

/**
 * Strictly resolves where "回原对话补充要求" for a read-only Worker must land,
 * following originBindingId without hard-coding Main or reassigning Room Coordinator.
 */
export function resolveWorkerSupplementTarget(params: {
  readonly workItemId: string
  readonly workItems: readonly WorkItem[]
  readonly bindings: readonly SessionBinding[]
  readonly bots: readonly BotRecord[]
  readonly rooms: readonly RoomRecord[]
}): WorkerSupplementResolution {
  const { workItemId, workItems, bindings, bots, rooms } = params
  const workMap = new Map(workItems.map(item => [item.workItemId, item]))
  const bindingMap = new Map(bindings.map(b => [b.bindingId, b]))

  let current = workMap.get(workItemId)
  if (!current) {
    return { kind: 'unavailable', reason: '未找到该后台任务的来源记录，无法跳转原对话。' }
  }

  const visited = new Set<string>()
  while (current) {
    if (visited.has(current.workItemId)) {
      return { kind: 'unavailable', reason: '任务来源链存在循环引用，无法定位原发起对话。' }
    }
    visited.add(current.workItemId)

    const binding = bindingMap.get(current.originBindingId)
    if (!binding) {
      if (current.parentWorkItemId) {
        current = workMap.get(current.parentWorkItemId)
        continue
      }
      return { kind: 'unavailable', reason: '原发起会话已关闭或不可访问，已留在当前视图。' }
    }

    if (binding.kind === 'ephemeral_worker') {
      if (current.parentWorkItemId) {
        current = workMap.get(current.parentWorkItemId)
        continue
      }
      return { kind: 'unavailable', reason: '上级只读 Worker 无可写原会话，无法跳转补充要求。' }
    }

    if (binding.status !== 'active') {
      return { kind: 'unavailable', reason: '原发起会话已关闭，无法返回补充要求。' }
    }

    if (binding.kind === 'room_member') {
      if (!binding.roomId) {
        return { kind: 'unavailable', reason: '原 Room 会话缺少目标标识，无法返回补充要求。' }
      }
      const room = rooms.find(r => r.roomId === binding.roomId)
      if (!room || room.lifecycleState !== 'active') {
        return { kind: 'unavailable', reason: '原发起 Room 已归档或不可访问，无法返回补充要求。' }
      }
      return { kind: 'room', roomId: room.roomId, draftKey: `room:${room.roomId}` }
    }

    if (binding.kind === 'bot_main') {
      if (!binding.botId) {
        return { kind: 'unavailable', reason: '原对话 Bot 缺少目标标识，无法返回补充要求。' }
      }
      const bot = bots.find(b => b.botId === binding.botId)
      if (!bot || (bot.lifecycleState !== 'active' && bot.lifecycleState !== 'archiving_pending')) {
        return { kind: 'unavailable', reason: '原发起 Bot 已归档或删除，无法返回补充要求。' }
      }
      return { kind: 'bot', botId: bot.botId, draftKey: `bot:${bot.botId}` }
    }

    if (binding.kind === 'bot_fork') {
      if (!binding.botId) {
        return { kind: 'unavailable', reason: '原 Fork 会话缺少所属 Bot，无法返回补充要求。' }
      }
      const bot = bots.find(b => b.botId === binding.botId)
      if (!bot || (bot.lifecycleState !== 'active' && bot.lifecycleState !== 'archiving_pending')) {
        return { kind: 'unavailable', reason: '原 Fork 所属 Bot 已归档或删除，无法返回补充要求。' }
      }
      if (binding.roomId) {
        const room = rooms.find(r => r.roomId === binding.roomId)
        if (!room || room.lifecycleState !== 'active') {
          return { kind: 'unavailable', reason: '原 Fork 所属 Room 已归档或不可访问，无法返回补充要求。' }
        }
      }
      return {
        kind: 'fork',
        bindingId: binding.bindingId,
        ownerBotId: binding.botId,
        roomId: binding.roomId,
        parentBindingId: binding.parentBindingId,
        cutPointRef: binding.cutPointRef,
        draftKey: `fork:${binding.bindingId}`,
      }
    }
  }

  return { kind: 'unavailable', reason: '原发起会话不可访问，已留在当前视图。' }
}

export function prependWorkerSupplementDraft(
  existingDraft: string,
  workItemId: string,
  title: string,
): string {
  if (existingDraft.includes(workItemId)) return existingDraft
  const prefix = `关于后台任务「${title}」(${workItemId}) 的补充要求：`
  return existingDraft ? `${prefix}\n${existingDraft}` : prefix
}

export function formatForkSessionLabel(params: {
  readonly sessionLabel?: string | undefined
  readonly cutPointRef?: string | null | undefined
  readonly cutPointTitle?: string | undefined
  readonly branchId: string
}): string {
  if (params.sessionLabel && params.sessionLabel.trim().length > 0) return params.sessionLabel
  if (params.cutPointRef && params.cutPointRef.trim().length > 0) return `会话 · 切点 ${params.cutPointRef}`
  if (params.cutPointTitle && params.cutPointTitle.trim().length > 0) return `会话 · ${params.cutPointTitle}`
  return `会话 · ${params.branchId.slice(-6)}`
}
