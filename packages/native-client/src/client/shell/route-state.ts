import { memoryRef, parseMemoryScope, type BotRecord, type MemoryRef, type MemoryScope, type RoomRecord, type WorkspaceSettings } from '@exodus/protocol'
import { RIGHT_PANEL_DEFAULT, RIGHT_PANEL_MIN } from './panel-resize.ts'

export type RouteKind = 'bot' | 'room' | 'onboarding' | 'settings' | 'profile'
export type IdePanelTab = 'files' | 'preview' | 'changes'
export type RightPanelTab = IdePanelTab | null
export type SuspendedSurface = 'session' | 'panel' | null
type MemoryFocus = { readonly scope: MemoryScope, readonly memoryRef: MemoryRef | null }

export type PersistedRouteState = {
  readonly routeKind: RouteKind
  readonly targetId: string | null
  readonly anchorMessageId: string | null
  readonly memoryFocus?: MemoryFocus
  readonly railCollapsed: boolean
  readonly sessionCardOpen: boolean
  readonly rightPanelOpen: boolean
  readonly rightPanelWidth: number
  readonly rightPanelTab: RightPanelTab
  readonly drafts: Readonly<Record<string, string>>
  readonly wenkaiEnabled: boolean
}

const STORAGE_KEY = 'exodus.workspace.routeState.v1'
export const DEFAULT_RIGHT_PANEL_WIDTH = RIGHT_PANEL_DEFAULT
export const CARD_DOCK_MIN_VIEWPORT = 1280
export const COEXIST_MAIN_MIN_WIDTH = 1128

export function defaultSessionCardOpen(): boolean {
  if (typeof window === 'undefined') return true
  return window.innerWidth >= CARD_DOCK_MIN_VIEWPORT
}

export function canRightSurfacesCoexist(
  viewportWidth: number,
  railCollapsed: boolean,
  rightPanelWidth: number,
): boolean {
  const railW = railCollapsed ? 64 : 248
  const mainW = viewportWidth - railW - rightPanelWidth
  return mainW >= COEXIST_MAIN_MIN_WIDTH
}

export const DEFAULT_ROUTE_STATE: PersistedRouteState = {
  routeKind: 'bot',
  targetId: null,
  anchorMessageId: null,
  railCollapsed: false,
  sessionCardOpen: true,
  rightPanelOpen: false,
  rightPanelWidth: DEFAULT_RIGHT_PANEL_WIDTH,
  rightPanelTab: null,
  drafts: {},
  wenkaiEnabled: true,
}

function restoreMemoryFocus(focus: MemoryFocus | undefined): MemoryFocus | undefined {
  if (!focus || (focus.memoryRef !== null && (typeof focus.memoryRef !== 'string' || !focus.memoryRef.trim()))) return
  try {
    return { scope: parseMemoryScope(focus.scope), memoryRef: focus.memoryRef === null ? null : memoryRef(focus.memoryRef) }
  } catch {
    return undefined
  }
}

export function loadPersistedRouteState(): PersistedRouteState {
  const defaultCard = defaultSessionCardOpen()
  const fallbackState: PersistedRouteState = {
    ...DEFAULT_ROUTE_STATE,
    sessionCardOpen: defaultCard,
  }
  if (typeof window === 'undefined' || !window.sessionStorage) return fallbackState
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return fallbackState
    const parsed = JSON.parse(raw) as Omit<Partial<PersistedRouteState>, 'rightPanelTab'> & {
      rightPanelTab?: string | null
    }
    const validKind: RouteKind = parsed.routeKind === 'bot'
      || parsed.routeKind === 'room'
      || parsed.routeKind === 'onboarding'
      || parsed.routeKind === 'settings'
      || parsed.routeKind === 'profile'
      ? parsed.routeKind
      : 'bot'

    // Cleanly migrate legacy persisted 'work' tab into the dedicated Session & Branch Card.
    const isLegacyWorkTab = parsed.rightPanelTab === 'work'
    const validTab: RightPanelTab = parsed.rightPanelTab === 'files'
      || parsed.rightPanelTab === 'preview'
      || parsed.rightPanelTab === 'changes'
      ? parsed.rightPanelTab
      : null

    let rightPanelOpen = Boolean(parsed.rightPanelOpen)
    let sessionCardOpen = typeof parsed.sessionCardOpen === 'boolean'
      ? parsed.sessionCardOpen
      : defaultCard

    if (isLegacyWorkTab && rightPanelOpen) {
      rightPanelOpen = false
      sessionCardOpen = true
    }

    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1440
    const rightPanelWidth = typeof parsed.rightPanelWidth === 'number' && parsed.rightPanelWidth >= RIGHT_PANEL_MIN
      ? parsed.rightPanelWidth
      : DEFAULT_RIGHT_PANEL_WIDTH

    if (sessionCardOpen && rightPanelOpen && !canRightSurfacesCoexist(viewportW, Boolean(parsed.railCollapsed), rightPanelWidth)) {
      sessionCardOpen = false
    }

    const memoryFocus = validKind === 'profile' ? restoreMemoryFocus(parsed.memoryFocus) : undefined
    return {
      routeKind: validKind,
      targetId: typeof parsed.targetId === 'string' ? parsed.targetId : null,
      anchorMessageId: typeof parsed.anchorMessageId === 'string' ? parsed.anchorMessageId : null,
      ...(memoryFocus ? { memoryFocus } : {}),
      railCollapsed: Boolean(parsed.railCollapsed),
      sessionCardOpen,
      rightPanelOpen,
      rightPanelWidth,
      rightPanelTab: validTab,
      drafts: parsed.drafts && typeof parsed.drafts === 'object' ? parsed.drafts : {},
      wenkaiEnabled: parsed.wenkaiEnabled !== false,
    }
  } catch {
    return fallbackState
  }
}

export function savePersistedRouteState(state: PersistedRouteState): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

export type RouteValidationResult = {
  readonly state: PersistedRouteState
  readonly fallbackNotice: string | null
}

/**
 * Re-validates the restored route against Host bots/rooms/settings and falls back
 * gracefully to Primary Bot or Onboarding if the prior target became unavailable.
 */
export function validateRestoredRoute(
  state: PersistedRouteState,
  bots: readonly BotRecord[],
  rooms: readonly RoomRecord[],
  settings: WorkspaceSettings,
): RouteValidationResult {
  const activeBots = bots.filter(b => b.lifecycleState === 'active' || b.lifecycleState === 'archiving_pending')
  const activeRooms = rooms.filter(r => r.lifecycleState === 'active')
  const primary = activeBots.find(b => b.botId === settings.primaryBotId) ?? activeBots[0] ?? null

  if (state.routeKind === 'settings' || state.routeKind === 'profile') {
    return { state, fallbackNotice: null }
  }

  if (activeBots.length === 0) {
    return {
      state: { ...state, routeKind: 'onboarding', targetId: null },
      fallbackNotice: state.routeKind === 'bot' && state.targetId ? '原对话对象已不可用，请先创建主 Bot。' : null,
    }
  }

  if (state.routeKind === 'onboarding') {
    return { state, fallbackNotice: null }
  }

  if (state.routeKind === 'room') {
    const foundRoom = state.targetId ? activeRooms.find(r => r.roomId === state.targetId) : undefined
    if (foundRoom) return { state, fallbackNotice: null }
    return {
      state: { ...state, routeKind: 'bot', targetId: primary?.botId ?? null, anchorMessageId: null },
      fallbackNotice: state.targetId ? '原 Room 已不可用，已回到当前主 Bot。' : null,
    }
  }

  const foundBot = state.targetId ? activeBots.find(b => b.botId === state.targetId) : undefined
  if (foundBot) return { state, fallbackNotice: null }

  const notice = state.targetId ? '原 Bot 已归档或删除，已回到当前主 Bot。' : null
  return {
    state: { ...state, routeKind: 'bot', targetId: primary?.botId ?? null, anchorMessageId: null },
    fallbackNotice: notice,
  }
}
