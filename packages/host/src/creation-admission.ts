import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { isTerminalWorkItemStatus } from '@exodus/protocol'
import { bindingBySession } from './bindings.ts'
import { digestStableJson } from './digest.ts'
import { denied, payloadConflict } from './errors.ts'
import { readSettings, requireActiveBot, type BatchCreateItem } from './identity.ts'
import type { ExodusHost } from './plugin.ts'
import { getWorkItem } from './work-items.ts'

/** Only a trusted user command mints intent; model text never does. */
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
  return ctx.tools.register(defineTool({
    name: 'exodus_create_bots',
    description: 'Fulfill a trusted user-authorized Bot creation intent. Prompt claims are not authorization.',
    parameters: { requestId: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      if (exec.agent === undefined) throw denied('creation requires a native Agent')
      const caller = exec.agent.session.id
      const admit = () => {
        const current = bindingBySession(host.store, caller)
        const intent = host.store.db.prepare('SELECT session_id, delegated, revoked, work_item_id FROM creation_intents WHERE request_id=?').get(args.requestId) as { session_id: string, delegated: number, revoked: number, work_item_id: string | null } | undefined
        if (current?.botId === null || current?.botId === undefined || intent?.session_id !== caller || intent.revoked === 1) throw denied('creation intent is no longer admitted')
        requireActiveBot(host.store, current.botId)
        if (intent.delegated !== 1 && readSettings(host.store).primaryBotId !== current.botId) throw denied('caller is no longer the current primary Bot')
        requireWorkStillAdmissible(host.store, intent.work_item_id)
      }
      const binding = bindingBySession(host.store, caller)
      const grant = host.store.db.prepare('SELECT session_id, delegated, items_json, revoked, work_item_id FROM creation_intents WHERE request_id = ?').get(args.requestId) as { session_id: string, delegated: number, items_json: string, revoked: number, work_item_id: string | null } | undefined
      if (grant === undefined || grant.revoked === 1 || binding?.botId === null || binding?.botId === undefined || grant.session_id !== exec.agent.session.id) throw denied('no trusted creation intent for this caller')
      requireActiveBot(host.store, binding.botId)
      if (grant.delegated !== 1 && readSettings(host.store).primaryBotId !== binding.botId) throw denied('caller is no longer the current primary Bot')
      requireWorkStillAdmissible(host.store, grant.work_item_id)
      const result = await host.batchCreate(args.requestId, JSON.parse(grant.items_json) as BatchCreateItem[], { retry: host.store.db.prepare('SELECT 1 FROM batch_creates WHERE request_id = ?').get(args.requestId) !== undefined, admit })
      return JSON.stringify({ requestId: result.requestId, botIds: result.bots.map(bot => bot.botId), failures: result.failures })
    },
  }))
}
