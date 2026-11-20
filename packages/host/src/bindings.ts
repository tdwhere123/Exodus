import { randomUUID } from 'node:crypto'
import type { SessionBinding, SessionBindingKind } from '@exodus/protocol'
import { denied, notFound } from './errors.ts'
import { requireActiveBot } from './identity.ts'
import type { HostStore } from './store.ts'

type BindingRow = {
  binding_id: string
  kind: string
  bot_id: string | null
  caller_bot_id: string | null
  room_id: string | null
  work_item_id: string | null
  dsh_session_id: string
  parent_binding_id: string | null
  cut_point_ref: string | null
  cwd: string | null
  workspace_target: string | null
  status: string
  lease_version: number
  version: number
}

export function listBindings(store: HostStore): SessionBinding[] {
  return (store.db.prepare(
    'SELECT * FROM session_bindings ORDER BY binding_id',
  ).all() as BindingRow[]).map(readBinding)
}

export function getBinding(store: HostStore, bindingId: string): SessionBinding {
  const row = store.db.prepare(
    'SELECT * FROM session_bindings WHERE binding_id = ?',
  ).get(bindingId) as BindingRow | undefined
  if (row === undefined) throw notFound('session_binding', bindingId)
  return readBinding(row)
}

export function bindingBySession(store: HostStore, dshSessionId: string): SessionBinding | undefined {
  const row = store.db.prepare(
    `SELECT * FROM session_bindings WHERE dsh_session_id = ? AND status = 'active'`,
  ).get(dshSessionId) as BindingRow | undefined
  return row === undefined ? undefined : readBinding(row)
}

/** Any recorded binding for a native Session, including closed/archived. */
export function managedBindingBySession(store: HostStore, dshSessionId: string): SessionBinding | undefined {
  const row = store.db.prepare(
    `SELECT * FROM session_bindings WHERE dsh_session_id = ? ORDER BY version DESC, binding_id DESC LIMIT 1`,
  ).get(dshSessionId) as BindingRow | undefined
  return row === undefined ? undefined : readBinding(row)
}

export function sessionIdsForBot(store: HostStore, botId: string): string[] {
  const rows = store.db.prepare(
    `SELECT dsh_session_id FROM session_bindings WHERE bot_id = ? OR caller_bot_id = ?
     UNION SELECT dsh_session_id FROM bot_creations WHERE bot_id = ? AND dsh_session_id IS NOT NULL`,
  ).all(botId, botId, botId) as { dsh_session_id: string }[]
  return rows.map(row => row.dsh_session_id)
}

export function reopenMainBindings(store: HostStore, botId: string): void {
  store.db.prepare(
    `UPDATE session_bindings SET status = 'active', version = version + 1
     WHERE bot_id = ? AND kind = 'bot_main' AND status = 'closed'`,
  ).run(botId)
}

export function mainBindingForBot(store: HostStore, botId: string): SessionBinding | undefined {
  const row = store.db.prepare(
    `SELECT * FROM session_bindings
     WHERE bot_id = ? AND kind = 'bot_main' AND status = 'active'`,
  ).get(botId) as BindingRow | undefined
  return row === undefined ? undefined : readBinding(row)
}

export function insertBinding(
  store: HostStore,
  input: {
    readonly kind: SessionBindingKind
    readonly botId: string | null
    readonly callerBotId?: string | null
    readonly roomId?: string | null
    readonly workItemId?: string | null
    readonly dshSessionId: string
    readonly parentBindingId?: string | null
    readonly cutPointRef?: string | null
    readonly cwd: string | null
    readonly workspaceTarget?: string | null
  },
): SessionBinding {
  if (input.kind !== 'ephemeral_worker') {
    if (input.botId === null) throw denied('persistent Bot bindings require botId')
    requireActiveBot(store, input.botId)
    if (input.callerBotId !== undefined && input.callerBotId !== null) throw denied('only temporary Worker bindings use callerBotId')
  } else {
    if (input.botId !== null || !input.callerBotId || !input.workItemId) throw denied('temporary Worker requires caller/work identity, not botId')
    requireActiveBot(store, input.callerBotId)
  }
  if (input.kind === 'room_member' && !input.roomId) throw denied('Room member binding requires roomId')
  if (input.kind !== 'room_member' && input.roomId) throw denied('roomId belongs only to Room member bindings')
  if (input.kind === 'bot_fork') {
    if (!input.parentBindingId || !input.cutPointRef) throw denied('Fork binding requires explicit parent and closed-cut reference')
    const parent = getBinding(store, input.parentBindingId)
    if (parent.botId !== input.botId) throw denied('Fork must preserve parent Bot identity')
  }
  const bindingId = randomUUID()
  store.db.prepare(`
    INSERT INTO session_bindings (
      binding_id, kind, bot_id, caller_bot_id, room_id, work_item_id, dsh_session_id,
      parent_binding_id, cut_point_ref, cwd, workspace_target, status, lease_version, version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0, 0)
  `).run(
    bindingId,
    input.kind,
    input.botId,
    input.callerBotId ?? null,
    input.roomId ?? null,
    input.workItemId ?? null,
    input.dshSessionId,
    input.parentBindingId ?? null,
    input.cutPointRef ?? null,
    input.cwd,
    input.workspaceTarget ?? null,
  )
  store.appendEvent('binding/created', { bindingId, kind: input.kind })
  return getBinding(store, bindingId)
}

export function supersedeBinding(
  store: HostStore,
  bindingId: string,
  nextSessionId: string,
): SessionBinding {
  const current = getBinding(store, bindingId)
  store.db.prepare(
    `UPDATE session_bindings SET status = 'superseded', version = version + 1 WHERE binding_id = ?`,
  ).run(bindingId)
  return insertBinding(store, {
    kind: current.kind,
    botId: current.botId,
    callerBotId: current.callerBotId,
    roomId: current.roomId,
    workItemId: current.workItemId,
    dshSessionId: nextSessionId,
    parentBindingId: bindingId,
    cutPointRef: current.cutPointRef,
    cwd: current.cwd,
    workspaceTarget: current.workspaceTarget,
  })
}

export function closeBindingsForBot(store: HostStore, botId: string): string[] {
  const rows = store.db.prepare(
    `SELECT binding_id, dsh_session_id FROM session_bindings
     WHERE (bot_id = ? OR caller_bot_id = ?) AND status = 'active'`,
  ).all(botId, botId) as { binding_id: string, dsh_session_id: string }[]
  store.db.prepare(
    `UPDATE session_bindings SET status = 'closed', version = version + 1
     WHERE (bot_id = ? OR caller_bot_id = ?) AND status = 'active'`,
  ).run(botId, botId)
  return rows.map(row => row.dsh_session_id)
}

function readBinding(row: BindingRow): SessionBinding {
  return {
    bindingId: row.binding_id,
    kind: row.kind as SessionBindingKind,
    botId: row.bot_id,
    callerBotId: row.caller_bot_id,
    roomId: row.room_id,
    workItemId: row.work_item_id,
    dshSessionId: row.dsh_session_id,
    parentBindingId: row.parent_binding_id,
    cutPointRef: row.cut_point_ref,
    cwd: row.cwd,
    workspaceTarget: row.workspace_target,
    status: row.status as SessionBinding['status'],
    leaseVersion: row.lease_version,
    version: row.version,
  }
}
