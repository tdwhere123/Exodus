import type { ActionRequiredItem, DataSource } from '@exodus/protocol'

export interface PendingAction {
  readonly actionId: string
  readonly expectedVersion: number
  readonly expectedAttemptEpoch: number | null
  readonly decision: string
}

type LedgerStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>

export function pendingActionPrefix(source: DataSource): string {
  return `exodus.workspace.pendingAction.v1.${source}.`
}

export function readPendingActions(storage: LedgerStorage, prefix: string): Map<string, PendingAction> {
  const entries = new Map<string, PendingAction>()
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i)
    if (!key?.startsWith(prefix)) continue
    try {
      const entry = JSON.parse(storage.getItem(key) ?? 'null') as PendingAction | null
      if (entry && entry.actionId === key.slice(prefix.length)
        && Number.isSafeInteger(entry.expectedVersion) && entry.expectedVersion >= 0
        && (entry.expectedAttemptEpoch === null
          || (Number.isSafeInteger(entry.expectedAttemptEpoch) && entry.expectedAttemptEpoch > 0))
        && typeof entry.decision === 'string' && entry.decision.length > 0) {
        entries.set(entry.actionId, entry)
      }
    } catch { /* Ignore a damaged entry without losing the rest of the ledger. */ }
  }
  return entries
}

export function recordPendingAction(storage: LedgerStorage, prefix: string, entry: PendingAction): void {
  const { actionId, expectedVersion, expectedAttemptEpoch, decision } = entry
  storage.setItem(prefix + actionId, JSON.stringify({ actionId, expectedVersion, expectedAttemptEpoch, decision }))
}

export function reconcilePendingActions(
  storage: LedgerStorage,
  prefix: string,
  entries: ReadonlyMap<string, PendingAction>,
  items: readonly ActionRequiredItem[],
): ReadonlyMap<string, PendingAction> {
  let next: Map<string, PendingAction> | undefined
  for (const item of items) {
    const entry = entries.get(item.actionId)
    if (!entry || item.status === 'pending' || item.version < entry.expectedVersion) continue
    const key = prefix + item.actionId
    const saved = storage.getItem(key)
    // A response begun in another tab can replace the entry after this tab read it.
    if (saved === JSON.stringify(entry)) storage.removeItem(key)
    next ??= new Map(entries)
    next.delete(item.actionId)
  }
  return next ?? entries
}
