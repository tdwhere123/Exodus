import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { botId, memoryRef, roomId, sourceRef, type BotId, type RoomId, type SessionBinding } from '@exodus/protocol'
import type { AlayaEngineController } from './alaya-engine-controller.ts'
import { authorizeAlayaMemory } from './alaya-memory-access.ts'
import { isRetiredMemory } from './alaya-engine-schema.ts'
import { botAlayaWorkspaceId, roomAlayaWorkspaceId, type AlayaAclKernel } from './alaya-ports.ts'
import { bindingBySession, managedBindingBySession } from './bindings.ts'
import { denied } from './errors.ts'
import { requireActiveBot } from './identity.ts'
import { requireActiveRoom, requireActiveRoomMember } from './rooms.ts'
import type { HostStore } from './store.ts'
import { EXODUS_WORKER_PRESET_ID } from './worker-preset.ts'

export const EXODUS_MEMORY_RECALL_TOOL_NAME = 'exodus_memory_recall'
export const EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME = 'exodus_memory_open_source'
const EXODUS_MEMORY_TOOLS = [
  EXODUS_MEMORY_RECALL_TOOL_NAME,
  EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME,
] as const

export type ScopedMemoryCaller = {
  readonly kind: 'bot_execution'
  readonly botId: BotId
  readonly roomId: RoomId | null
  readonly binding: SessionBinding
}

function resolveAdmittedMemoryCaller(store: HostStore, sessionId: string | undefined): ScopedMemoryCaller {
  if (!sessionId) throw denied('memory tool requires an active bound session')
  const binding = bindingBySession(store, sessionId)
  if (binding === undefined) throw denied('no active Exodus binding for this session')
  if (binding.kind === 'ephemeral_worker') {
    throw denied('ephemeral worker cannot access memory tools')
  }
  if (binding.kind !== 'bot_main' && binding.kind !== 'room_member' && binding.kind !== 'bot_fork') {
    throw denied(`unsupported binding kind "${binding.kind}" for memory tools`)
  }
  if (binding.botId === null) throw denied('memory tool requires persistent Bot identity')
  const activeBotId = botId(binding.botId)
  requireActiveBot(store, activeBotId)
  let activeRoomId: RoomId | null = null
  if (binding.kind === 'room_member') {
    if (binding.roomId === null) throw denied('room_member binding requires roomId')
    activeRoomId = roomId(binding.roomId)
    requireActiveRoom(store, activeRoomId)
    requireActiveRoomMember(store, activeRoomId, activeBotId)
  }
  return { kind: 'bot_execution', botId: activeBotId, roomId: activeRoomId, binding }
}

function isWorkerAgentOrBinding(store: HostStore, agent: Agent): boolean {
  if (agent.session.header.agentPreset === EXODUS_WORKER_PRESET_ID) return true
  const binding = managedBindingBySession(store, agent.session.id)
  return binding?.kind === 'ephemeral_worker'
}

export function mountAlayaDshTools(
  ctx: Context,
  options: {
    readonly store: HostStore
    readonly controller: AlayaEngineController
    readonly acl: AlayaAclKernel
  },
): () => void {
  const { store, controller, acl } = options
  const workerRestrictions = new Map<Agent, () => void>()
  let syncingWorkers = false

  const enforceWorkerExclusion = (agent: Agent) => {
    if (syncingWorkers || !isWorkerAgentOrBinding(store, agent) || workerRestrictions.has(agent)) return
    syncingWorkers = true
    try {
      workerRestrictions.set(agent, () => {})
      const unguard = agent.ctx.tools.guard((exec) => {
        if (exec.name === EXODUS_MEMORY_RECALL_TOOL_NAME || exec.name === EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME) {
          return 'ephemeral worker cannot access memory tools'
        }
        return undefined
      })
      const release = agent.ctx.tools.restrict({ deny: [...EXODUS_MEMORY_TOOLS] })
      workerRestrictions.set(agent, () => { unguard(); release() })
    } finally {
      syncingWorkers = false
    }
  }

  for (const agent of ctx.get('agents')?.list() ?? []) enforceWorkerExclusion(agent)
  const offCreated = ctx.on('agent/created', ({ agent }) => { enforceWorkerExclusion(agent); return undefined }, { prepend: true })
  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    const release = workerRestrictions.get(agent)
    workerRestrictions.delete(agent)
    release?.()
  })
  const offTools = ctx.on('tools/change', () => {
    const agents = new Set(ctx.get('agents')?.list() ?? [])
    for (const [agent, release] of workerRestrictions) {
      if (agents.has(agent)) continue
      workerRestrictions.delete(agent)
      release()
    }
    for (const agent of agents) enforceWorkerExclusion(agent)
  })

  const unregisterRecall = ctx.tools.register(defineTool({
    name: EXODUS_MEMORY_RECALL_TOOL_NAME,
    description: 'Recall authorized long-term memories and sources scoped to the active Bot or Room intersection.',
    parameters: {
      query: { type: 'string', required: true, description: 'Natural-language recall query.' },
      maxResults: { type: 'integer', description: 'Maximum results (1..20).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['ok', 'unavailable'], required: true },
          reason: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
          deliveryId: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
          items: { type: 'array', items: { type: 'json' }, required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(rawArgs, exec) {
      const caller = resolveAdmittedMemoryCaller(store, exec.agent?.session.id)
      const args = (rawArgs ?? {}) as { query?: unknown, maxResults?: unknown }
      if (typeof args.query !== 'string' || args.query.trim().length === 0) {
        throw denied('exodus_memory_recall requires a non-empty query')
      }
      if (!controller.isEnabled() || !controller.bridge.isEnabled()) {
        return { status: 'unavailable' as const, reason: 'alaya_not_configured', deliveryId: null, items: [] }
      }
      const maxResults = typeof args.maxResults === 'number' && Number.isSafeInteger(args.maxResults)
        ? Math.min(20, Math.max(1, args.maxResults))
        : 8
      const workspaceId = caller.roomId !== null
        ? roomAlayaWorkspaceId(caller.roomId)
        : botAlayaWorkspaceId(caller.botId)
      const page = await controller.bridge.recall({ workspaceId, query: args.query.trim(), maxResults })
      exec.signal.throwIfAborted()
      resolveAdmittedMemoryCaller(store, exec.agent?.session.id)
      const authorizedItems = page.items.flatMap(item => {
        const sourceRefs = authorizeAlayaMemory(store, acl, caller, workspaceId, item.memoryRef, item.sourceRefs)
        return sourceRefs === null ? [] : [{ ...item, sourceRefs }]
      })
      return {
        status: 'ok' as const,
        reason: null,
        deliveryId: authorizedItems.length === 0 ? null : page.deliveryId,
        items: authorizedItems.map(item => ({
          memoryRef: item.memoryRef,
          excerpt: item.excerpt,
          sourceRefs: [...item.sourceRefs],
          updatedAt: item.updatedAt,
        })),
      }
    },
  }))

  const unregisterOpenSource = ctx.tools.register(defineTool({
    name: EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME,
    description: 'Inspect an authorized source reference or memory pointer after verifying Host ACL permissions.',
    parameters: {
      sourceRef: { type: 'string', required: true, description: 'Exodus source reference to open.' },
      memoryId: { type: 'string', description: 'Optional Alaya memory object id to inspect.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['ok', 'unavailable'], required: true },
          reason: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
          source: { type: 'json', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(rawArgs, exec) {
      const caller = resolveAdmittedMemoryCaller(store, exec.agent?.session.id)
      const args = (rawArgs ?? {}) as { sourceRef?: unknown, memoryId?: unknown }
      if (typeof args.sourceRef !== 'string' || args.sourceRef.trim().length === 0) {
        throw denied('exodus_memory_open_source requires a non-empty sourceRef')
      }
      const ref = sourceRef(args.sourceRef.trim())
      if (!acl.canCallerReadSource(caller, ref)) {
        throw denied(`caller is not authorized to read source "${ref}"`)
      }
      if (!controller.isEnabled() || !controller.bridge.isEnabled()) {
        return { status: 'unavailable' as const, reason: 'alaya_not_configured', source: null }
      }
      const workspaceId = caller.roomId !== null
        ? roomAlayaWorkspaceId(caller.roomId)
        : botAlayaWorkspaceId(caller.botId)
      const target = typeof args.memoryId === 'string' && args.memoryId.trim() ? memoryRef(args.memoryId.trim()) : null
      if (target !== null && isRetiredMemory(store, target)) throw denied('memory pointer is unavailable')
      const pointer = target === null ? null : await controller.bridge.openPointer({ workspaceId, memoryId: target })
      exec.signal.throwIfAborted()
      resolveAdmittedMemoryCaller(store, exec.agent?.session.id)
      if (!acl.canCallerReadSource(caller, ref)) throw denied('source access changed')
      const refs = target === null || pointer === null ? null
        : authorizeAlayaMemory(store, acl, caller, workspaceId, target, pointer.evidenceRefs)
      if (target !== null && !refs?.includes(ref)) throw denied('caller is not authorized to inspect referenced evidence')
      const resolvedViews = acl.resolveSourceViews(caller, [ref])
      return {
        status: 'ok' as const,
        reason: null,
        source: {
          sourceRef: ref,
          views: resolvedViews.map(v => ({ ...v })),
          pointer: pointer === null ? null : { ...pointer, evidenceRefs: [...(refs ?? [])] },
        },
      }
    },
  }))

  return () => {
    offCreated()
    offDisposed()
    offTools()
    unregisterRecall()
    unregisterOpenSource()
    for (const release of workerRestrictions.values()) release()
    workerRestrictions.clear()
  }
}
