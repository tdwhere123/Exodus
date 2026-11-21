import { lstatSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import { invalid } from './errors.ts'

export type ApprovalBridge = {
  readonly pending: Map<string, { readonly sessionId: string, resolve: (outcome: ApprovalOutcome) => void }>
}

const approvalBridges = new WeakMap<Context, ApprovalBridge>()
const forkHandlesByCtx = new WeakMap<Context, Map<string, AgentHandle>>()

export function ensureForkHandles(ctx: Context): Map<string, AgentHandle> {
  const existing = forkHandlesByCtx.get(ctx)
  if (existing !== undefined) return existing
  const map = new Map<string, AgentHandle>()
  forkHandlesByCtx.set(ctx, map)
  ctx.effect(() => async () => {
    const handles = [...map.values()]
    map.clear()
    await Promise.allSettled(handles.map(handle => handle.dispose()))
  }, 'live-native: forkHandles')
  return map
}

export function ensureApprovalBridge(ctx: Context): ApprovalBridge {
  const existing = approvalBridges.get(ctx)
  if (existing !== undefined) return existing
  const bridge: ApprovalBridge = { pending: new Map() }
  approvalBridges.set(ctx, bridge)
  // Prepend so the Host waiter owns managed approvals before Gateway remotes
  // waterfall the same event to the browser Client (which would hang next()).
  const off = ctx.on('approval/request', (req, next) => answerHostApproval(bridge, req, next), true)
  ctx.effect(() => () => {
    off()
    for (const entry of bridge.pending.values()) entry.resolve('cancelled')
    bridge.pending.clear()
  }, 'live-native: approvalBridge')
  return bridge
}

async function answerHostApproval(
  bridge: ApprovalBridge,
  req: { agent: { session: { id: string, snapshotEvents(): readonly SessionEvent[] } }, toolName: string, callId?: ToolCallId, signal?: AbortSignal },
  next: () => Promise<ApprovalOutcome>,
): Promise<ApprovalOutcome> {
  const openId = () => latestOpenApprovalId(req.agent.session.snapshotEvents(), req.toolName, req.callId)
  const approvalId = openId() ?? await Promise.resolve().then(openId)
  if (req.signal?.aborted) return 'cancelled'
  if (approvalId === undefined) return next()
  return waitForOwnerDecision(bridge, approvalId, String(req.agent.session.id), req.signal)
}

function waitForOwnerDecision(
  bridge: ApprovalBridge, approvalId: string, sessionId: string, signal?: AbortSignal,
): Promise<ApprovalOutcome> {
  return new Promise(resolve => {
    const settle = (outcome: ApprovalOutcome) => {
      bridge.pending.delete(approvalId)
      signal?.removeEventListener('abort', onAbort)
      resolve(outcome)
    }
    const onAbort = () => settle('cancelled')
    bridge.pending.set(approvalId, { sessionId, resolve: settle })
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function latestOpenApprovalId(events: readonly SessionEvent[], toolName: string, callId?: ToolCallId): string | undefined {
  const decided = new Set<string>()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event === undefined) continue
    if (event.type === 'approval/decided') decided.add(String(event.data.id))
    else if (event.type === 'approval/asked' && !decided.has(String(event.data.id))) {
      if (event.data.toolName === toolName && (callId === undefined || event.data.callId === callId)) return String(event.data.id)
    }
  }
  return undefined
}

export async function resolveSourcePreset(ctx: Context, sourceSessionId: string): Promise<string | undefined> {
  const presets = ctx.get('agentPresets')
  if (presets === undefined) return undefined
  const id = brandString<SessionId>(sourceSessionId)
  const live = ctx.agents.get(id)
  if (live !== undefined) return presets.presetForSession(live.session) ?? presets.defaultId
  const handle = await ctx.sessionPersistence.open(id, 'read')
  try { return handle.header.agentPreset ?? presets.defaultId } finally { await handle.close() }
}

export function fallbackAgentOptions(ctx: Context): AgentOptions | undefined {
  const defaults = ctx.get('agentDefaultModel') as {
    currentSelection(): { provider: string, model: string, reasoningEffort?: string }
  } | undefined
  if (defaults === undefined) return undefined
  return {
    get provider() { return defaults.currentSelection().provider },
    get model() { return defaults.currentSelection().model },
    get reasoningEffort() {
      const effort = defaults.currentSelection().reasoningEffort
      return effort === undefined ? undefined : brandString<ReasoningEffortId>(effort)
    },
  }
}

export function registerForkWritableRoots(
  ctx: Context, agentCtx: Context, session: AgentHandle['agent']['session'], roots: readonly string[],
): void {
  const sandboxPolicy = ctx.get('sandboxPolicy')
  if (sandboxPolicy === undefined) return
  for (const root of roots) {
    if (isVerifiedDirectoryPath(root)) {
      agentCtx.effect(() => sandboxPolicy.registerWritableRoot(session, root), 'fork.writableRoot')
    }
  }
}

function isVerifiedDirectoryPath(root: string): boolean {
  if (!isAbsolute(root) || root.includes('\0')) return false
  try {
    const stat = lstatSync(root)
    return !stat.isSymbolicLink() && stat.isDirectory()
  } catch { return false }
}

export function toUserQuestionAnswer(raw: Record<string, unknown>): AskUserQuestionAnswer {
  if (Array.isArray(raw.answers)) {
    return {
      answers: raw.answers.map(item => {
        const entry = item as { id?: unknown, selected?: unknown, custom?: unknown }
        if (typeof entry.id !== 'string' || !Array.isArray(entry.selected)) {
          throw invalid('user question answer item requires id and selected[]')
        }
        return { id: entry.id, selected: entry.selected.map(String), ...(typeof entry.custom === 'string' ? { custom: entry.custom } : {}) }
      }),
    }
  }
  return {
    answers: Object.entries(raw).map(([id, value]) => {
      if (Array.isArray(value)) return { id, selected: value.map(String) }
      if (typeof value === 'string') return { id, selected: [], custom: value }
      if (typeof value === 'object' && value !== null) {
        const entry = value as { selected?: unknown, custom?: unknown }
        return {
          id, selected: Array.isArray(entry.selected) ? entry.selected.map(String) : [],
          ...(typeof entry.custom === 'string' ? { custom: entry.custom } : {}),
        }
      }
      return { id, selected: [], custom: String(value) }
    }),
  }
}

export function collectAttachmentIds(value: unknown, result: Set<string>): void {
  if (typeof value !== 'object' || value === null) return
  if (Array.isArray(value)) { for (const item of value) collectAttachmentIds(item, result); return }
  const object = value as Record<string, unknown>
  if (typeof object.attachmentId === 'string' && /^sha256:[a-f0-9]{64}$/.test(object.attachmentId)) {
    result.add(object.attachmentId)
    if (typeof object.name === 'string') result.add(`file:${object.attachmentId}:${object.name}`)
  }
  for (const item of Object.values(object)) collectAttachmentIds(item, result)
}
