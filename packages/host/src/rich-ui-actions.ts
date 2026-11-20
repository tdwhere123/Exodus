import {
  RICH_UI_ACTION_SCHEMA_VERSION,
  parseRichUiStateDelta,
  type HostCommandRequests,
  type RichUiActionReceipt,
  type RichUiActionRejectReason,
  type RichUiStateDelta,
  type SessionBinding,
  type WorkAudienceScope,
} from '@exodus/protocol'
import { getBinding } from './bindings.ts'
import { digestStableJson } from './digest.ts'
import { denied } from './errors.ts'
import { getBot } from './identity.ts'
import { checkItemSourceVersion } from './rich-ui-datasets.ts'
import { getRichUiRuntime, type RichUiRuntime } from './rich-ui-schema.ts'
import { isRichUiItemInteractive } from './rich-ui-views.ts'
import { acceptPrivateMemberDelivery } from './room-send.ts'
import { acceptSend, getAcceptedRequest, reconcileSend, type AcceptedSend } from './send.ts'
import type { HostStore } from './store.ts'
import { getWorkItem } from './work-items.ts'

type ViewRow = {
  view_id: string
  binding_id: string
  author_bot_id: string | null
  work_item_id: string | null
  route_binding_id: string
  audience_json: string
  action_schema_version: number
}

type ItemRow = {
  view_id: string
  item_id: string
  type: string
  status: string
  params_json: string
}

type ActionRow = {
  action_id: string
  view_id: string
  item_id: string
  payload_digest: string
  request_id: string
  routed_binding_id: string
  audience_kind: string
  state: 'accepted' | 'rejected' | 'unknown_pending_reconcile'
  receipt_ref: string | null
  reason: RichUiActionRejectReason | null
}

export async function submitRichUiAction(
  store: HostStore,
  input: HostCommandRequests['richUiSubmit'],
  runtimeOverride?: RichUiRuntime,
): Promise<RichUiActionReceipt> {
  const payloadDigest = digestStableJson({
    viewId: input.viewId,
    itemId: input.itemId,
    kind: input.kind,
    stateDelta: input.stateDelta,
    sourceVersion: input.sourceVersion,
    actionSchemaVersion: input.actionSchemaVersion,
  })
  const existing = loadAction(store, input.actionId)
  if (existing !== undefined) {
    if (existing.payload_digest !== payloadDigest) {
      return { status: 'rejected', actionId: input.actionId, reason: 'payload_conflict' }
    }
    return toReceipt(existing)
  }

  const view = store.db.prepare(
    'SELECT view_id, binding_id, author_bot_id, work_item_id, route_binding_id, audience_json, action_schema_version FROM rich_ui_views WHERE view_id = ?',
  ).get(input.viewId) as ViewRow | undefined
  const item = view === undefined ? undefined : store.db.prepare(
    'SELECT view_id, item_id, type, status, params_json FROM rich_ui_items WHERE view_id = ? AND item_id = ?',
  ).get(input.viewId, input.itemId) as ItemRow | undefined
  if (view === undefined || item === undefined) {
    return { status: 'rejected', actionId: input.actionId, reason: 'access_revoked' }
  }

  const runtime = runtimeOverride ?? getRichUiRuntime(store)
  const audience = JSON.parse(view.audience_json) as WorkAudienceScope
  const requestId = `ui:${input.actionId}`

  const evaluated = evaluateSubmission(store, view, item, input, runtime?.workspaceRoot())
  if (!evaluated.ok) {
    return recordRejectedAction(store, {
      actionId: input.actionId, viewId: view.view_id, itemId: item.item_id,
      payloadDigest, requestId, routedBindingId: view.route_binding_id,
      audienceKind: audience.kind, reason: evaluated.reason,
    })
  }
  if (runtime === undefined) throw denied('rich UI runtime is not attached')

  const reserved = store.transact(() => {
    const race = loadAction(store, input.actionId)
    if (race !== undefined) {
      if (race.payload_digest !== payloadDigest) {
        return { kind: 'done' as const, receipt: { status: 'rejected' as const, actionId: input.actionId, reason: 'payload_conflict' as const } }
      }
      return { kind: 'done' as const, receipt: toReceipt(race) }
    }
    const now = Date.now()
    store.db.prepare(`
      INSERT INTO rich_ui_actions (
        action_id, view_id, item_id, payload_digest, request_id, routed_binding_id,
        audience_kind, state, receipt_ref, reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown_pending_reconcile', NULL, NULL, ?, ?)
    `).run(
      input.actionId, view.view_id, item.item_id, payloadDigest, requestId,
      view.route_binding_id, audience.kind, now, now,
    )
    return { kind: 'dispatch' as const }
  })
  if (reserved.kind === 'done') return reserved.receipt

  const text = buildCanonicalSubmissionText(view, item, input)
  try {
    const accepted = await dispatchRoutedSubmission(store, runtime, evaluated.routeBinding, requestId, text)
    return settleActionFromDelivery(store, input.actionId, requestId, view.route_binding_id, accepted)
  } catch {
    const current = getAcceptedRequest(store, requestId)
    if (current !== undefined) {
      return settleActionFromDelivery(store, input.actionId, requestId, view.route_binding_id, current)
    }
    updateActionState(store, input.actionId, 'rejected', null, 'access_revoked')
    return { status: 'rejected', actionId: input.actionId, reason: 'access_revoked' }
  }
}

export async function reconcileRichUiAction(
  store: HostStore,
  input: HostCommandRequests['richUiReconcile'],
  runtimeOverride?: RichUiRuntime,
): Promise<RichUiActionReceipt> {
  const row = loadAction(store, input.actionId)
  if (row === undefined) {
    return { status: 'rejected', actionId: input.actionId, reason: 'access_revoked' }
  }
  if (row.state === 'accepted' || row.state === 'rejected') return toReceipt(row)
  const runtime = runtimeOverride ?? getRichUiRuntime(store)
  if (runtime === undefined) throw denied('rich UI runtime is not attached')
  const existing = getAcceptedRequest(store, row.request_id)
  if (existing === undefined) {
    return { status: 'unknown_pending_reconcile', actionId: row.action_id as HostCommandRequests['richUiReconcile']['actionId'], requestId: row.request_id }
  }
  const accepted = await reconcileSend(store, runtime.native, row.request_id)
  return settleActionFromDelivery(store, input.actionId, row.request_id, row.routed_binding_id, accepted)
}

function evaluateSubmission(
  store: HostStore,
  view: ViewRow,
  item: ItemRow,
  input: HostCommandRequests['richUiSubmit'],
  workspaceRoot: string | undefined,
): { readonly ok: true, readonly routeBinding: SessionBinding } | { readonly ok: false, readonly reason: RichUiActionRejectReason } {
  if (view.author_bot_id !== null) {
    let bot
    try { bot = getBot(store, view.author_bot_id) } catch { return { ok: false, reason: 'author_deleted' } }
    if (bot.lifecycleState === 'archived') return { ok: false, reason: 'author_archived' }
    if (bot.lifecycleState === 'deleted_tombstone') return { ok: false, reason: 'author_deleted' }
  }

  let routeBinding: SessionBinding
  try { routeBinding = getBinding(store, view.route_binding_id) } catch { return { ok: false, reason: 'origin_binding_inactive' } }

  const roomIds = new Set<string>()
  if (routeBinding.roomId !== null) roomIds.add(routeBinding.roomId)
  try {
    const viewBinding = getBinding(store, view.binding_id)
    if (viewBinding.roomId !== null) roomIds.add(viewBinding.roomId)
  } catch { /* routeBinding already checked above */ }
  for (const roomId of roomIds) {
    const room = store.db.prepare('SELECT lifecycle_state FROM rooms WHERE room_id = ?').get(roomId) as { lifecycle_state: string } | undefined
    if (room?.lifecycle_state !== 'active') return { ok: false, reason: 'access_revoked' }
    if (view.author_bot_id !== null) {
      const member = store.db.prepare(
        'SELECT status FROM room_members WHERE room_id = ? AND bot_id = ?',
      ).get(roomId, view.author_bot_id) as { status: string } | undefined
      if (member?.status !== 'active') return { ok: false, reason: 'room_member_removed' }
    }
  }

  if (routeBinding.status !== 'active') return { ok: false, reason: 'origin_binding_inactive' }

  if (view.work_item_id !== null) {
    try {
      const workItem = getWorkItem(store, view.work_item_id)
      if (workItem.cancelRequested || workItem.status === 'cancelled') {
        return { ok: false, reason: 'work_item_closed' }
      }
    } catch {
      return { ok: false, reason: 'work_item_closed' }
    }
  }

  if (!isRichUiItemInteractive(item.type, item.status)) {
    return { ok: false, reason: 'view_not_interactive' }
  }

  if (input.actionSchemaVersion !== RICH_UI_ACTION_SCHEMA_VERSION
    || view.action_schema_version !== RICH_UI_ACTION_SCHEMA_VERSION) {
    return { ok: false, reason: 'action_schema_unsupported' }
  }

  if (!isValidStateDeltaForItem(item, input.kind, input.stateDelta)) {
    return { ok: false, reason: 'state_delta_invalid' }
  }

  const versionCheck = checkItemSourceVersion(store, view.view_id, item.item_id, input.sourceVersion, workspaceRoot)
  if (!versionCheck.ok) return { ok: false, reason: versionCheck.reason }

  return { ok: true, routeBinding }
}

function isValidStateDeltaForItem(
  item: ItemRow,
  kind: 'submit' | 'continue',
  stateDelta: RichUiStateDelta,
): boolean {
  try { parseRichUiStateDelta(stateDelta) } catch { return false }
  const params = JSON.parse(item.params_json) as Record<string, unknown>
  if (item.type === 'choice') {
    const options = Array.isArray(params.options) ? params.options as { value: string }[] : []
    const allowed = new Set(options.map(opt => opt.value))
    const val = stateDelta.value
    return typeof val === 'string' && allowed.has(val)
  }
  if (item.type === 'checklist') {
    const options = Array.isArray(params.options) ? params.options as { value: string }[] : []
    const allowed = new Set(options.map(opt => opt.value))
    const vals = stateDelta.values
    return Array.isArray(vals) && vals.every(v => typeof v === 'string' && allowed.has(v))
  }
  if (item.type === 'range') {
    const min = typeof params.min === 'number' ? params.min : -Infinity
    const max = typeof params.max === 'number' ? params.max : Infinity
    const val = stateDelta.value
    return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max
  }
  if (item.type === 'form') {
    const fields = Array.isArray(params.fields)
      ? params.fields as { key: string, kind: 'text' | 'number' | 'toggle' | 'select', options?: { value: string }[] }[]
      : []
    const byKey = new Map(fields.map(field => [field.key, field]))
    for (const [k, v] of Object.entries(stateDelta)) {
      const spec = byKey.get(k)
      if (spec === undefined) return false
      if (spec.kind === 'text' && typeof v !== 'string') return false
      if (spec.kind === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) return false
      if (spec.kind === 'toggle' && typeof v !== 'boolean') return false
      if (spec.kind === 'select') {
        const allowed = new Set((spec.options ?? []).map(opt => opt.value))
        if (typeof v !== 'string' || !allowed.has(v)) return false
      }
    }
    return Object.keys(stateDelta).length > 0
  }
  if (item.type === 'table' || item.type === 'chart' || item.type === 'compare') {
    return kind === 'continue'
  }
  return false
}

function buildCanonicalSubmissionText(
  view: ViewRow,
  item: ItemRow,
  input: HostCommandRequests['richUiSubmit'],
): string {
  const versionTag = `v=${input.sourceVersion ?? 'none'}`
  const workTag = view.work_item_id !== null ? ` workItem=${view.work_item_id}` : ''
  return `[界面提交 ${view.view_id}:${item.item_id} ${versionTag}${workTag}] ${JSON.stringify(input.stateDelta)}`
}

async function dispatchRoutedSubmission(
  store: HostStore,
  runtime: RichUiRuntime,
  routeBinding: SessionBinding,
  requestId: string,
  text: string,
): Promise<AcceptedSend> {
  if (routeBinding.kind === 'room_member') {
    return acceptPrivateMemberDelivery(store, runtime.native, runtime.workspaceRoot(), {
      requestId,
      roomId: routeBinding.roomId!,
      botId: routeBinding.botId!,
      bindingId: routeBinding.bindingId,
      text,
    })
  }
  return acceptSend(store, runtime.native, runtime.workspaceRoot(), {
    requestId,
    botId: routeBinding.botId!,
    bindingId: routeBinding.bindingId,
    text,
  })
}

function settleActionFromDelivery(
  store: HostStore,
  actionId: HostCommandRequests['richUiReconcile']['actionId'],
  requestId: string,
  routedBindingId: string,
  accepted: AcceptedSend,
): RichUiActionReceipt {
  if (accepted.deliveryState === 'native_accepted') {
    updateActionState(store, actionId, 'accepted', accepted.receiptRef, null)
    return { status: 'accepted', actionId, requestId, routedBindingId, receiptRef: accepted.receiptRef }
  }
  if (accepted.deliveryState === 'rejected' || accepted.deliveryState === 'cancelled') {
    updateActionState(store, actionId, 'rejected', null, 'access_revoked')
    return { status: 'rejected', actionId, reason: 'access_revoked' }
  }
  updateActionState(store, actionId, 'unknown_pending_reconcile', null, null)
  return { status: 'unknown_pending_reconcile', actionId, requestId }
}

function recordRejectedAction(
  store: HostStore,
  entry: {
    actionId: HostCommandRequests['richUiReconcile']['actionId']
    viewId: string
    itemId: string
    payloadDigest: string
    requestId: string
    routedBindingId: string
    audienceKind: string
    reason: RichUiActionRejectReason
  },
): RichUiActionReceipt {
  return store.transact(() => {
    const existing = loadAction(store, entry.actionId)
    if (existing !== undefined) {
      if (existing.payload_digest !== entry.payloadDigest) {
        return { status: 'rejected', actionId: entry.actionId, reason: 'payload_conflict' }
      }
      return toReceipt(existing)
    }
    const now = Date.now()
    store.db.prepare(`
      INSERT INTO rich_ui_actions (
        action_id, view_id, item_id, payload_digest, request_id, routed_binding_id,
        audience_kind, state, receipt_ref, reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'rejected', NULL, ?, ?, ?)
    `).run(
      entry.actionId, entry.viewId, entry.itemId, entry.payloadDigest, entry.requestId,
      entry.routedBindingId, entry.audienceKind, entry.reason, now, now,
    )
    return { status: 'rejected', actionId: entry.actionId, reason: entry.reason }
  })
}

function updateActionState(
  store: HostStore,
  actionId: string,
  state: ActionRow['state'],
  receiptRef: string | null,
  reason: RichUiActionRejectReason | null,
): void {
  store.db.prepare(
    'UPDATE rich_ui_actions SET state = ?, receipt_ref = ?, reason = ?, updated_at = ? WHERE action_id = ?',
  ).run(state, receiptRef, reason, Date.now(), actionId)
}

function loadAction(store: HostStore, actionId: string): ActionRow | undefined {
  return store.db.prepare('SELECT * FROM rich_ui_actions WHERE action_id = ?').get(actionId) as ActionRow | undefined
}

function toReceipt(row: ActionRow): RichUiActionReceipt {
  const id = row.action_id as HostCommandRequests['richUiReconcile']['actionId']
  if (row.state === 'accepted') {
    return {
      status: 'accepted',
      actionId: id,
      requestId: row.request_id,
      routedBindingId: row.routed_binding_id,
      receiptRef: row.receipt_ref,
    }
  }
  if (row.state === 'rejected') {
    return { status: 'rejected', actionId: id, reason: row.reason ?? 'access_revoked' }
  }
  return { status: 'unknown_pending_reconcile', actionId: id, requestId: row.request_id }
}
