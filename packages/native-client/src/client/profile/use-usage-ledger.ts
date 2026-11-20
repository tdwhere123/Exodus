import { useEffect, useState } from 'react'
import type { ExodusHostPort, UsageLedgerResult } from '@exodus/protocol'
import { buildUsageQuery, NO_USAGE_FILTERS, type UsageFilters, type UsageRange } from './usage-ledger-model.ts'

type LedgerRead = {
  readonly ledger: UsageLedgerResult | null
  readonly error: string | null
}

const pending: LedgerRead = { ledger: null, error: null }

export function useUsageLedger(
  hostPort: ExodusHostPort, range: UsageRange, filters: UsageFilters = NO_USAGE_FILTERS, includeActivity = false,
): LedgerRead {
  const [settled, setSettled] = useState<{
    port: ExodusHostPort, range: UsageRange, filters: UsageFilters, includeActivity: boolean, read: LedgerRead
  }>()
  useEffect(() => {
    let active = true
    void hostPort.request('usageLedger', buildUsageQuery(range, new Date(), filters, includeActivity)).then(
      ledger => {
        if (active) setSettled({ port: hostPort, range, filters, includeActivity, read: { ledger, error: null } })
      },
      error => {
        if (active) setSettled({ port: hostPort, range, filters, includeActivity, read: { ledger: null, error: String(error?.message ?? error) } })
      },
    )
    return () => { active = false }
  }, [hostPort, range, filters, includeActivity])
  if (settled?.port !== hostPort || settled.range !== range || settled.filters !== filters || settled.includeActivity !== includeActivity) return pending
  return settled.read
}
