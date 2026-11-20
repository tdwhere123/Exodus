import { parseQuoteRef, RICH_UI_LIMITS } from '@exodus/protocol'
import type {
  DeliveryState,
  ExodusHostPort,
  QueueSnapshot,
  QuoteRef,
  SendCommand,
  SendReceipt,
} from '@exodus/protocol'

export const SEND_LEDGER_STORAGE_KEY = 'exodus.workspace.sendLedger.v1'

export interface LedgerStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface SendExecutionOverride {
  readonly providerId: string
  readonly modelId: string
  readonly effort?: string | null | undefined
}

export interface SendLedgerEntry {
  readonly draftKey: string
  readonly rev: number
  readonly requestId: string
  readonly botId: string
  readonly bindingId: string | null
  readonly text: string
  readonly cwd: string | null
  readonly fileRefs: readonly { readonly path: string }[]
  readonly quoteRefs?: readonly QuoteRef[] | undefined
  readonly mode: 'queue' | 'steer'
  readonly targetTurn?: number | undefined
  readonly executionOverride?: SendExecutionOverride | undefined
  readonly status: 'submitting' | 'pending_dispatch' | 'unknown_pending_reconcile'
  readonly createdAt: number
}

export type SendPhase =
  | { readonly kind: 'draft'; readonly rev: number }
  | { readonly kind: 'submitting'; readonly rev: number; readonly requestId: string; readonly mode: 'queue' | 'steer' }
  | {
      readonly kind: 'admitted'
      readonly rev: number
      readonly requestId: string
      readonly deliveryState: DeliveryState
      readonly receipt: SendReceipt | null
      readonly error?: string | undefined
    }

export type SendStateAttr =
  | 'sending'
  | 'admitted'
  | 'native_accepted'
  | 'unknown_pending_reconcile'
  | 'rejected'

export interface SendControllerState {
  readonly draftKey: string
  readonly phase: SendPhase
}

export function createInitialSendState(draftKey: string, storage?: LedgerStorage | null): SendControllerState {
  const entry = storage ? getSendLedgerEntry(storage, draftKey) : null
  if (entry) {
    return {
      draftKey,
      phase: restorePhaseFromLedger(entry),
    }
  }
  return {
    draftKey,
    phase: { kind: 'draft', rev: 0 },
  }
}

export function makeSendRequestId(draftKey: string, rev: number, nonce: string): string {
  return `${draftKey}:${rev}:${nonce}`
}

export function toSendStateAttr(phase: SendPhase): SendStateAttr | null {
  if (phase.kind === 'draft') return null
  if (phase.kind === 'submitting') return 'sending'
  switch (phase.deliveryState) {
    case 'pending_dispatch': return 'admitted'
    case 'native_accepted': return 'native_accepted'
    case 'unknown_pending_reconcile': return 'unknown_pending_reconcile'
    case 'rejected': return 'rejected'
    case 'cancelled': return 'rejected'
  }
}

export function readSendLedger(storage: LedgerStorage): Readonly<Record<string, SendLedgerEntry>> {
  try {
    const raw = storage.getItem(SEND_LEDGER_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const out: Record<string, SendLedgerEntry> = {}
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (isValidLedgerEntry(val)) out[key] = val
    }
    return out
  } catch {
    return {}
  }
}

function isValidLedgerEntry(value: unknown): value is SendLedgerEntry {
  if (typeof value !== 'object' || value === null) return false
  const rec = value as Record<string, unknown>
  if (rec.quoteRefs !== undefined) {
    if (!Array.isArray(rec.quoteRefs) || rec.quoteRefs.length > RICH_UI_LIMITS.maxQuoteRefs) return false
    try { rec.quoteRefs.forEach(parseQuoteRef) } catch { return false }
  }
  return (
    typeof rec.draftKey === 'string'
    && typeof rec.rev === 'number'
    && typeof rec.requestId === 'string'
    && rec.requestId.length > 0
    && typeof rec.botId === 'string'
    && typeof rec.text === 'string'
    && (rec.mode === 'queue' || rec.mode === 'steer')
    && (rec.status === 'submitting' || rec.status === 'pending_dispatch' || rec.status === 'unknown_pending_reconcile')
  )
}

export function getSendLedgerEntry(storage: LedgerStorage, draftKey: string): SendLedgerEntry | null {
  const ledger = readSendLedger(storage)
  return ledger[draftKey] ?? null
}

export function writeSendLedgerEntry(storage: LedgerStorage, entry: SendLedgerEntry): void {
  const current = readSendLedger(storage)
  const next: Record<string, SendLedgerEntry> = { ...current, [entry.draftKey]: entry }
  try {
    storage.setItem(SEND_LEDGER_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

export function removeSendLedgerEntry(storage: LedgerStorage, draftKey: string): void {
  const current = readSendLedger(storage)
  if (!Object.hasOwn(current, draftKey)) return
  const next: Record<string, SendLedgerEntry> = {}
  for (const [key, entry] of Object.entries(current)) {
    if (key !== draftKey) next[key] = entry
  }
  try {
    if (Object.keys(next).length === 0) storage.removeItem(SEND_LEDGER_STORAGE_KEY)
    else storage.setItem(SEND_LEDGER_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage errors cleanly.
  }
}

export function restorePhaseFromLedger(entry: SendLedgerEntry): SendPhase {
  const deliveryState: DeliveryState = entry.status === 'pending_dispatch'
    ? 'pending_dispatch'
    : 'unknown_pending_reconcile'
  return {
    kind: 'admitted',
    rev: entry.rev,
    requestId: entry.requestId,
    deliveryState,
    receipt: null,
  }
}

export interface BeginSubmissionParams {
  readonly draftKey: string
  readonly nonce: string
  readonly botId: string
  readonly bindingId: string | null
  readonly text: string
  readonly cwd: string | null
  readonly fileRefs: readonly { readonly path: string }[]
  readonly quoteRefs?: readonly QuoteRef[] | undefined
  readonly mode: 'queue' | 'steer'
  readonly targetTurn?: number | undefined
  readonly executionOverride?: SendExecutionOverride | undefined
  readonly storage?: LedgerStorage | null | undefined
  readonly now?: number | undefined
}

export function beginSendSubmission(
  state: SendControllerState,
  params: BeginSubmissionParams,
): { readonly state: SendControllerState; readonly entry: SendLedgerEntry; readonly command: SendCommand } {
  const nextRev = state.phase.rev + 1
  const requestId = makeSendRequestId(params.draftKey, nextRev, params.nonce)
  const entry: SendLedgerEntry = {
    draftKey: params.draftKey,
    rev: nextRev,
    requestId,
    botId: params.botId,
    bindingId: params.bindingId,
    text: params.text,
    cwd: params.mode === 'steer' ? null : params.cwd,
    fileRefs: params.mode === 'steer' ? [] : params.fileRefs,
    ...(params.mode === 'queue' && params.quoteRefs?.length ? { quoteRefs: params.quoteRefs } : {}),
    mode: params.mode,
    ...(params.mode === 'steer' && params.targetTurn !== undefined ? { targetTurn: params.targetTurn } : {}),
    ...(params.mode !== 'steer' && params.executionOverride ? { executionOverride: params.executionOverride } : {}),
    status: 'submitting',
    createdAt: params.now ?? Date.now(),
  }
  // Persist to ledger BEFORE calling Host send RPC so lost receipts can reconcile with the exact requestId.
  if (params.storage) writeSendLedgerEntry(params.storage, entry)

  return {
    state: {
      draftKey: params.draftKey,
      phase: { kind: 'submitting', rev: nextRev, requestId, mode: params.mode },
    },
    entry,
    command: buildSendCommandFromLedger(entry),
  }
}

export function buildSendCommandFromLedger(entry: SendLedgerEntry): SendCommand {
  if (entry.mode === 'steer') {
    return {
      requestId: entry.requestId,
      botId: entry.botId,
      ...(entry.bindingId ? { bindingId: entry.bindingId } : {}),
      text: entry.text,
      mode: 'steer',
      ...(entry.targetTurn !== undefined ? { targetTurn: entry.targetTurn } : {}),
    }
  }
  return {
    requestId: entry.requestId,
    botId: entry.botId,
    ...(entry.bindingId ? { bindingId: entry.bindingId } : {}),
    text: entry.text,
    ...(entry.cwd !== null ? { cwd: entry.cwd } : {}),
    ...(entry.fileRefs.length > 0 ? { fileRefs: entry.fileRefs } : {}),
    ...(entry.quoteRefs?.length ? { quoteRefs: entry.quoteRefs } : {}),
    ...(entry.executionOverride
      ? {
          executionOverride: {
            providerId: entry.executionOverride.providerId,
            modelId: entry.executionOverride.modelId,
            ...(entry.executionOverride.effort !== undefined ? { effort: entry.executionOverride.effort } : {}),
          },
        }
      : {}),
  }
}

export function shouldClearDraftForReceipt(receipt: SendReceipt): boolean {
  return (
    receipt.deliveryState === 'pending_dispatch'
    || receipt.deliveryState === 'native_accepted'
    || receipt.deliveryState === 'unknown_pending_reconcile'
  )
}

export function settleSendReceipt(
  state: SendControllerState,
  params: {
    readonly receipt: SendReceipt
    readonly entry?: SendLedgerEntry | null | undefined
    readonly storage?: LedgerStorage | null | undefined
  },
): { readonly state: SendControllerState; readonly clearDraft: boolean } {
  const { receipt, entry, storage } = params
  const clearDraft = shouldClearDraftForReceipt(receipt)

  if (storage) {
    if (receipt.deliveryState === 'native_accepted' || receipt.deliveryState === 'rejected' || receipt.deliveryState === 'cancelled') {
      removeSendLedgerEntry(storage, state.draftKey)
    } else if (entry) {
      writeSendLedgerEntry(storage, {
        ...entry,
        status: receipt.deliveryState === 'pending_dispatch' ? 'pending_dispatch' : 'unknown_pending_reconcile',
      })
    }
  }

  return {
    state: {
      draftKey: state.draftKey,
      phase: {
        kind: 'admitted',
        rev: state.phase.rev,
        requestId: receipt.requestId,
        deliveryState: receipt.deliveryState,
        receipt,
      },
    },
    clearDraft,
  }
}

export function settleSendTransportFailure(
  state: SendControllerState,
  params: {
    readonly entry: SendLedgerEntry
    readonly errorMessage: string
    readonly storage?: LedgerStorage | null | undefined
  },
): SendControllerState {
  if (params.storage) {
    writeSendLedgerEntry(params.storage, {
      ...params.entry,
      status: 'unknown_pending_reconcile',
    })
  }
  return {
    draftKey: state.draftKey,
    phase: {
      kind: 'admitted',
      rev: params.entry.rev,
      requestId: params.entry.requestId,
      deliveryState: 'unknown_pending_reconcile',
      receipt: null,
      error: params.errorMessage,
    },
  }
}

export function isQuoteAudienceDenied(message: string): boolean {
  return /(?:^|:\s+)quote_audience_denied$/.test(message.trim())
}

export function settleQuoteAudienceDenial(entry: SendLedgerEntry, storage: LedgerStorage | null): SendControllerState {
  if (storage && getSendLedgerEntry(storage, entry.draftKey)?.requestId === entry.requestId) {
    removeSendLedgerEntry(storage, entry.draftKey)
  }
  return {
    draftKey: entry.draftKey,
    phase: {
      kind: 'admitted', rev: entry.rev, requestId: entry.requestId,
      deliveryState: 'rejected', receipt: null, error: 'quote_audience_denied',
    },
  }
}

export function isRequestVisiblyQueued(params: {
  readonly phase: SendPhase
  readonly queue: QueueSnapshot | null
  readonly itemId?: string | undefined
}): boolean {
  const { phase, queue, itemId } = params
  if (phase.kind !== 'admitted' || phase.deliveryState !== 'native_accepted') return false
  if (!queue || queue.agentStatus !== 'running' || queue.remaining.length === 0) return false
  if (itemId !== undefined) return queue.remaining.some(item => item.itemId === itemId)
  return true
}

export function isReconcileNotFoundError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error)
  return /is not accepted|not found|404/i.test(msg)
}

export type ReconcileOutcome =
  | { readonly outcome: 'reconciled'; readonly receipt: SendReceipt }
  | { readonly outcome: 'resubmitted'; readonly receipt: SendReceipt }
  | { readonly outcome: 'quote_audience_denied' }
  | { readonly outcome: 'still_unknown'; readonly error: string }

/**
 * Always queries reconcile(requestId) first. Only resubmits with the exact same
 * requestId if Host confirms the request was not accepted.
 */
export async function reconcileOrResubmit(params: {
  readonly hostPort: Pick<ExodusHostPort, 'request'>
  readonly entry: SendLedgerEntry
}): Promise<ReconcileOutcome> {
  const { hostPort, entry } = params
  try {
    const receipt = await hostPort.request('reconcile', { requestId: entry.requestId })
    return { outcome: 'reconciled', receipt }
  } catch (reconcileError) {
    if (!isReconcileNotFoundError(reconcileError)) {
      return {
        outcome: 'still_unknown',
        error: reconcileError instanceof Error ? reconcileError.message : String(reconcileError),
      }
    }
  }

  try {
    const receipt = await hostPort.request('send', buildSendCommandFromLedger(entry))
    return { outcome: 'resubmitted', receipt }
  } catch (resubmitError) {
    const error = resubmitError instanceof Error ? resubmitError.message : String(resubmitError)
    if (entry.quoteRefs?.length && isQuoteAudienceDenied(error)) return { outcome: 'quote_audience_denied' }
    return {
      outcome: 'still_unknown',
      error,
    }
  }
}
