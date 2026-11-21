import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { isTerminalWorkItemStatus, parseHostRequest } from '@exodus/protocol'
import { bindingBySession } from './bindings.ts'
import { digestStableJson } from './digest.ts'
import { denied, invalid, payloadConflict } from './errors.ts'
import { readSettings, requireActiveBot, type BatchCreateItem } from './identity.ts'
import { requireOwnerApproval } from './native-owner-approval.ts'
import type { ExodusHost } from './plugin.ts'
import { getWorkItem } from './work-items.ts'

/** Trusted owner commands and approved native actions mint intent. */
export function authorizeCreation(host: ExodusHost, input: {
  requestId: string, sessionId: string, delegated: boolean, items: readonly BatchCreateItem[]
}): void {
  const binding = bindingBySession(host.store, input.sessionId)
  if (binding?.botId === null || binding?.botId === undefined) throw denied('creation requires an active Bot binding')
  requireActiveBot(host.store, binding.botId)
  if (!input.delegated && readSettings(host.store).primaryBotId !== binding.botId) throw denied('current primary Bot required')
  const digest = digestStableJson(input)
  host.store.transact(() => {
    const old = host.store.db.prepare('SELECT payload_digest, revoked, work_item_id FROM creation_intents WHERE request_id = ?').get(input.requestId) as { payload_digest: string, revoked: number, work_item_id: string | null } | undefined
    if (old !== undefined) {
      if (old.revoked === 1) throw denied('creation intent was revoked; use a fresh request identity')
      if (old.payload_digest !== digest) throw payloadConflict(input.requestId)
      requireWorkStillAdmissible(host.store, old.work_item_id)
      return
    }
    requireWorkStillAdmissible(host.store, binding.workItemId)
    host.store.db.prepare('INSERT INTO creation_intents (request_id,session_id,delegated,items_json,payload_digest,work_item_id) VALUES (?, ?, ?, ?, ?, ?)').run(input.requestId, input.sessionId, input.delegated ? 1 : 0, JSON.stringify(input.items), digest, binding.workItemId)
  })
}

function requireWorkStillAdmissible(store: ExodusHost['store'], workItemId: string | null): void {
  if (workItemId === null) return
  const item = getWorkItem(store, workItemId)
  if (item.cancelRequested || isTerminalWorkItemStatus(item.status) || item.status === 'unknown_pending_reconcile') {
    throw denied('creation intent work item is no longer runnable')
  }
  requireActiveBot(store, item.ownerBotId)
}

export function mountCreationTool(ctx: Context, host: ExodusHost): () => void {
  const optionalModel = { oneOf: [{ type: 'string' }, { type: 'null' }] } as const
  return ctx.tools.register(defineTool({
    name: 'exodus_create_bots',
    description: 'Fulfill a trusted Bot creation intent by requestId. The primary Bot in Main can also propose items for owner approval.',
    parameters: {
      requestId: { type: 'string' },
      items: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
        itemId: { type: 'string' }, name: { type: 'string', required: true },
        defaultProviderId: optionalModel, defaultModelId: optionalModel, defaultEffort: optionalModel,
      } } },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      if (exec.agent === undefined) throw denied('creation requires a native Agent')
      const caller = exec.agent.session.id
      const requestId = args.requestId || await proposeCreation(ctx, host, exec, caller, args.items)
      const grant = creationGrant(host, caller, requestId)
      const retry = host.store.db.prepare('SELECT 1 FROM batch_creates WHERE request_id = ?').get(requestId) !== undefined
      const result = await host.batchCreate(requestId, JSON.parse(grant.items_json) as BatchCreateItem[], {
        retry,
        admit: () => { exec.signal.throwIfAborted(); creationGrant(host, caller, requestId) },
      })
      return JSON.stringify({ requestId: result.requestId, botIds: result.bots.map(bot => bot.botId), failures: result.failures })
    },
  }))
}

function creationGrant(host: ExodusHost, caller: string, requestId: string) {
  const binding = bindingBySession(host.store, caller)
  const grant = host.store.db.prepare('SELECT session_id, delegated, items_json, revoked, work_item_id FROM creation_intents WHERE request_id = ?')
    .get(requestId) as { session_id: string, delegated: number, items_json: string, revoked: number, work_item_id: string | null } | undefined
  if (grant === undefined || grant.revoked === 1 || binding?.botId == null || grant.session_id !== caller) {
    throw denied('no trusted creation intent for this caller')
  }
  requireActiveBot(host.store, binding.botId)
  if (grant.delegated !== 1 && readSettings(host.store).primaryBotId !== binding.botId) throw denied('caller is no longer the current primary Bot')
  requireWorkStillAdmissible(host.store, grant.work_item_id)
  return grant
}

export function isPrimaryMain(host: ExodusHost, sessionId: string): boolean {
  const binding = bindingBySession(host.store, sessionId)
  return binding?.kind === 'bot_main' && binding.status === 'active' && binding.botId !== null
    && readSettings(host.store).primaryBotId === binding.botId
}

async function proposeCreation(
  ctx: Context, host: ExodusHost, exec: ToolRunContext, caller: string,
  proposed: readonly (Omit<BatchCreateItem, 'itemId'> & { itemId?: string })[] | undefined,
): Promise<string> {
  if (!isPrimaryMain(host, caller)) throw denied('conversational creation requires the primary Bot in Main')
  if (proposed === undefined || proposed.length === 0 || proposed.length > 8) {
    throw invalid('propose between one and eight Bots for owner approval')
  }
  const requestId = randomUUID()
  const { items } = parseHostRequest('batchCreate', {
    requestId, items: proposed.map((item, index) => ({ ...item, itemId: item.itemId ?? String(index + 1), name: item.name.trim() })),
  })
  const names = new Set(items.map(item => item.itemId))
  if (names.size !== items.length) throw invalid('batch item IDs must be unique')
  const summary = items.map(item => {
    const model = item.defaultModelId == null ? 'no model selected' : [item.defaultProviderId, item.defaultModelId].filter(Boolean).join('/')
    return `${JSON.stringify(item.name.slice(0, 120))} (${JSON.stringify(model.slice(0, 120))})`
  }).join(', ')
  await requireOwnerApproval(ctx, exec, `Create ${items.length === 1 ? 'Bot' : 'Bots'}: ${summary}`)
  if (!isPrimaryMain(host, caller)) throw denied('primary Bot changed while creation awaited approval')
  authorizeCreation(host, { requestId, sessionId: caller, delegated: false, items })
  return requestId
}
