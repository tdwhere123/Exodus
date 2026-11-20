import { useCallback, useEffect, useRef, useState } from 'react'
import {
  RICH_UI_ACTION_SCHEMA_VERSION,
  actionId as toActionId,
  type ActionId,
  type RichUiActionReceipt,
  type RichUiActionRejectReason,
  type RichUiStateDelta,
} from '@exodus/protocol'
import { useSurfaces } from '../data/surfaces.tsx'
import { pendingActionPrefix } from '../shell/pending-action-ledger.ts'

export type RichUiActionPhase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'submitting', readonly actionId: ActionId }
  | { readonly kind: 'accepted', readonly actionId: ActionId, readonly requestId: string, readonly receiptRef: string | null }
  | { readonly kind: 'pending_reconcile', readonly actionId: ActionId, readonly requestId: string }
  | { readonly kind: 'rejected', readonly actionId: ActionId, readonly reason: RichUiActionRejectReason }

type StoredPendingRichUiAction = {
  readonly actionId: ActionId
  readonly payloadKey: string
  readonly requestId: string | null
}

const memoryLedger = new Map<string, string>()

export const ACTION_REJECT_LABELS: Readonly<Record<RichUiActionRejectReason, string>> = {
  author_archived: '原作者已归档，无法路由提交',
  author_deleted: '原作者已删除，无法路由提交',
  origin_binding_inactive: '原会话已停用，无法接收提交',
  work_item_closed: '关联任务已关闭，无法继续提交',
  source_version_drift: '数据源版本已更新，请刷新视图后再试',
  access_revoked: '访问权限已撤回或组件已失效',
  room_member_removed: '原作者已移出当前 Room，无法路由提交',
  action_schema_unsupported: '组件动作协议版本不兼容',
  payload_conflict: '提交参数与已登记请求冲突',
  view_not_interactive: '当前组件为只读视图',
  state_delta_invalid: '提交内容不符合组件参数约束',
}

function ledgerKey(source: 'live' | 'mock_unwired', viewId: string, itemId: string): string {
  return `${pendingActionPrefix(source)}richUi.${viewId}:${itemId}`
}

function readLedger(key: string): StoredPendingRichUiAction | null {
  try {
    const raw = typeof window !== 'undefined' && window.localStorage
      ? window.localStorage.getItem(key)
      : memoryLedger.get(key) ?? null
    if (!raw) return null
    const parsed = JSON.parse(raw) as StoredPendingRichUiAction
    if (typeof parsed.actionId === 'string' && typeof parsed.payloadKey === 'string') return parsed
    return null
  } catch {
    return null
  }
}

function writeLedger(key: string, entry: StoredPendingRichUiAction): void {
  const serialized = JSON.stringify(entry)
  try {
    if (typeof window !== 'undefined' && window.localStorage) window.localStorage.setItem(key, serialized)
    else memoryLedger.set(key, serialized)
  } catch {
    memoryLedger.set(key, serialized)
  }
}

function clearLedger(key: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) window.localStorage.removeItem(key)
  } catch { /* ignore */ }
  memoryLedger.delete(key)
}

function mintActionId(): ActionId {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return toActionId(crypto.randomUUID())
  }
  return toActionId(`act-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)
}

export function useRichUiAction(options: {
  readonly viewId: string
  readonly itemId: string
  readonly sourceVersion: string | null
  readonly actionSchemaVersion: number
}): {
  readonly phase: RichUiActionPhase
  readonly busy: boolean
  readonly submit: (kind: 'submit' | 'continue', stateDelta: RichUiStateDelta) => void
  readonly reconcile: () => void
  readonly reset: () => void
} {
  const { hostPort } = useSurfaces()
  const key = ledgerKey(hostPort.dataSource, options.viewId, options.itemId)
  const [phase, setPhase] = useState<RichUiActionPhase>(() => {
    const saved = readLedger(key)
    if (saved) {
      return { kind: 'pending_reconcile', actionId: saved.actionId, requestId: saved.requestId ?? `ui:${saved.actionId}` }
    }
    return { kind: 'idle' }
  })
  const inFlightRef = useRef(false)

  const applyReceipt = useCallback((receipt: RichUiActionReceipt, payloadKey: string) => {
    if (receipt.status === 'accepted') {
      clearLedger(key)
      setPhase({
        kind: 'accepted',
        actionId: receipt.actionId,
        requestId: receipt.requestId,
        receiptRef: receipt.receiptRef,
      })
    } else if (receipt.status === 'rejected') {
      clearLedger(key)
      setPhase({ kind: 'rejected', actionId: receipt.actionId, reason: receipt.reason })
    } else {
      writeLedger(key, { actionId: receipt.actionId, payloadKey, requestId: receipt.requestId })
      setPhase({ kind: 'pending_reconcile', actionId: receipt.actionId, requestId: receipt.requestId })
    }
  }, [key])

  const reconcileAction = useCallback(async (id: ActionId, payloadKey: string) => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setPhase({ kind: 'submitting', actionId: id })
    try {
      const receipt = await hostPort.request('richUiReconcile', { actionId: id })
      applyReceipt(receipt, payloadKey)
    } catch {
      writeLedger(key, { actionId: id, payloadKey, requestId: `ui:${id}` })
      setPhase({ kind: 'pending_reconcile', actionId: id, requestId: `ui:${id}` })
    } finally {
      inFlightRef.current = false
    }
  }, [applyReceipt, hostPort, key])

  useEffect(() => {
    const saved = readLedger(key)
    if (saved) {
      setPhase({ kind: 'pending_reconcile', actionId: saved.actionId, requestId: saved.requestId ?? `ui:${saved.actionId}` })
    } else {
      setPhase({ kind: 'idle' })
    }
  }, [key])

  const submit = useCallback((kind: 'submit' | 'continue', stateDelta: RichUiStateDelta) => {
    if (inFlightRef.current) return
    const payloadKey = JSON.stringify({ kind, stateDelta, sourceVersion: options.sourceVersion })
    const saved = readLedger(key)
    const id = saved && saved.payloadKey === payloadKey ? saved.actionId : mintActionId()
    writeLedger(key, { actionId: id, payloadKey, requestId: `ui:${id}` })
    inFlightRef.current = true
    setPhase({ kind: 'submitting', actionId: id })

    void hostPort.request('richUiSubmit', {
      actionId: id,
      viewId: options.viewId,
      itemId: options.itemId,
      kind,
      stateDelta,
      sourceVersion: options.sourceVersion,
      actionSchemaVersion: Math.min(options.actionSchemaVersion, RICH_UI_ACTION_SCHEMA_VERSION),
    }).then(
      receipt => {
        applyReceipt(receipt, payloadKey)
      },
      async () => {
        // Timeout or transport drop: reconcile first with the same actionId, never mint a new id.
        try {
          const reconciled = await hostPort.request('richUiReconcile', { actionId: id })
          applyReceipt(reconciled, payloadKey)
        } catch {
          writeLedger(key, { actionId: id, payloadKey, requestId: `ui:${id}` })
          setPhase({ kind: 'pending_reconcile', actionId: id, requestId: `ui:${id}` })
        }
      },
    ).finally(() => {
      inFlightRef.current = false
    })
  }, [applyReceipt, hostPort, key, options.actionSchemaVersion, options.itemId, options.sourceVersion, options.viewId])

  const reconcile = useCallback(() => {
    const saved = readLedger(key)
    if (saved) {
      void reconcileAction(saved.actionId, saved.payloadKey)
    } else if (phase.kind === 'pending_reconcile') {
      void reconcileAction(phase.actionId, '')
    }
  }, [key, phase, reconcileAction])

  const reset = useCallback(() => {
    if (inFlightRef.current) return
    clearLedger(key)
    setPhase({ kind: 'idle' })
  }, [key])

  return {
    phase,
    busy: phase.kind === 'submitting',
    submit,
    reconcile,
    reset,
  }
}
