import { lstatSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-permission-presets'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import { denied } from './errors.ts'

export const EXODUS_WORKER_PRESET_ID = 'exodus-ephemeral-worker'
export const MEMORY_TOOL_PREFIXES = ['alaya', 'soul.', 'memory.', 'exodus_memory_'] as const

const activeRegistrations = new WeakMap<object, { count: number, dispose: () => void }>()
const workerToolSync = new WeakMap<Agent, { key: string, releaseRestriction: (() => void) | undefined, guarded: boolean }>()

export function isForbiddenWorkerTool(name: string): boolean {
  return MEMORY_TOOL_PREFIXES.some(prefix => name.startsWith(prefix))
}

export function registerWorkerPreset(ctx: Context): () => void {
  const registry = ctx.get('agentPresets')
  const trackerKey: object = registry ?? ctx
  const existing = activeRegistrations.get(trackerKey)
  if (existing !== undefined) {
    existing.count += 1
    return releaseTracked(trackerKey)
  }

  let unregisterPreset: (() => Promise<void>) | undefined
  if (registry !== undefined) {
    void registry.register({
      id: EXODUS_WORKER_PRESET_ID,
      name: 'Exodus Ephemeral Worker',
      description: 'Isolated ephemeral worker with workspace-write sandbox and zero memory tool access.',
      plugins: [],
    }).then((dispose) => { unregisterPreset = dispose }, () => undefined)
  }

  let syncingTools = false
  const syncWorker = (agent: Agent) => {
    if (!isWorkerAgent(ctx, agent) || syncingTools) return
    syncingTools = true
    try { applyWorkerToolRestriction(ctx, agent) } finally { syncingTools = false }
  }

  const offCreated = ctx.on('agent/created', ({ agent }) => { syncWorker(agent); return undefined }, { prepend: true })
  const offTools = ctx.on('tools/change', () => {
    for (const agent of ctx.get('agents')?.list() ?? []) syncWorker(agent)
  })
  for (const agent of ctx.get('agents')?.list() ?? []) syncWorker(agent)

  const dispose = () => {
    offCreated()
    offTools()
    void unregisterPreset?.()
  }
  activeRegistrations.set(trackerKey, { count: 1, dispose })
  ctx.effect(() => () => {
    if (activeRegistrations.delete(trackerKey)) dispose()
  }, 'worker-preset.register')
  return releaseTracked(trackerKey)
}

export function enforceWorkerSandbox(
  ctx: Context,
  sessionId: string,
  cwd: string | null,
  persistedWritableRoots: readonly string[],
): { readonly permissionMode: 'workspace-write+ask' | 'read-only', readonly registeredWritableRoots: readonly string[] } {
  const agent = ctx.get('agents')?.get(brandString<SessionId>(sessionId))
  if (agent === undefined) throw denied(`worker session "${sessionId}" is not live`)
  const permissionPresets = ctx.get('permissionPresets')
  const sandboxPolicy = ctx.get('sandboxPolicy')
  const approval = ctx.get('approval')
  if (permissionPresets === undefined || sandboxPolicy === undefined || approval === undefined) {
    throw denied('worker sandbox services are unavailable')
  }
  if (cwd === null) {
    setSandboxMode(agent.session, 'read-only')
    const resolvedSandbox = sandboxPolicy.resolve({ session: agent.session })
    if (resolvedSandbox.mode !== 'read-only') {
      throw denied('null-cwd worker failed to verify read-only policy')
    }
    return { permissionMode: 'read-only', registeredWritableRoots: [] }
  }

  permissionPresets.set(agent.session, 'workspace-write')
  const effectivePreset = permissionPresets.current(agent.session)
  const resolvedSandbox = sandboxPolicy.resolve({ session: agent.session })
  const effectiveApproval = approval.overrideOf(agent.session) ?? approval.config.policy ?? 'ask'
  if (effectivePreset !== 'workspace-write' || resolvedSandbox.mode !== 'workspace-write' || effectiveApproval !== 'ask') {
    throw denied('worker sandbox failed to verify workspace-write + ask policy')
  }

  const registeredWritableRoots: string[] = []
  for (const root of persistedWritableRoots) {
    if (!isVerifiedDirectory(root)) continue
    agent.ctx.effect(() => sandboxPolicy.registerWritableRoot(agent.session, root), 'worker.writableRoot')
    registeredWritableRoots.push(root)
  }
  return { permissionMode: 'workspace-write+ask', registeredWritableRoots }
}

export function listWorkerVisibleTools(ctx: Context, sessionId: string): readonly string[] {
  const agent = ctx.get('agents')?.get(brandString<SessionId>(sessionId))
  if (agent === undefined) throw denied(`worker session "${sessionId}" is not live`)
  return ctx.tools.definitions(agent).map(definition => definition.name)
}

function releaseTracked(trackerKey: object): () => void {
  let released = false
  return () => {
    if (released) return
    released = true
    const entry = activeRegistrations.get(trackerKey)
    if (entry === undefined) return
    entry.count -= 1
    if (entry.count > 0) return
    activeRegistrations.delete(trackerKey)
    entry.dispose()
  }
}

function isWorkerAgent(ctx: Context, agent: Agent): boolean {
  if (agent.session.header.agentPreset === EXODUS_WORKER_PRESET_ID) return true
  const presets = ctx.get('agentPresets')
  if (presets === undefined) return false
  return presets.composedPreset(agent.ctx) === EXODUS_WORKER_PRESET_ID
    || presets.presetForSession(agent.session) === EXODUS_WORKER_PRESET_ID
}

function applyWorkerToolRestriction(ctx: Context, agent: Agent): void {
  const tools = ctx.get('tools')
  if (tools === undefined) return
  const state = workerToolSync.get(agent) ?? { key: '', releaseRestriction: undefined, guarded: false }
  if (!state.guarded) {
    agent.ctx.tools.guard((exec) => {
      if (isForbiddenWorkerTool(exec.name)) return 'ephemeral worker cannot access memory tools'
      return undefined
    })
    state.guarded = true
  }
  const forbidden = tools.definitions().map(definition => definition.name).filter(isForbiddenWorkerTool).sort()
  const key = forbidden.join('\0')
  if (key !== state.key) {
    state.releaseRestriction?.()
    state.releaseRestriction = forbidden.length === 0 ? undefined : agent.ctx.tools.restrict({ deny: forbidden })
    state.key = key
  }
  workerToolSync.set(agent, state)
}

function isVerifiedDirectory(root: string): boolean {
  if (!isAbsolute(root) || root.includes('\0')) return false
  try {
    const stat = lstatSync(root)
    return !stat.isSymbolicLink() && stat.isDirectory()
  } catch {
    return false
  }
}
