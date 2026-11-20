import { useLayoutEffect, useMemo, useState } from 'react'
import type { ExodusHostPort } from '@exodus/protocol'
import { contextUsageTargetKey, readContextUsage, type ContextUsageRecipient, type ContextUsageTarget } from './context-usage-model.ts'

const NO_RECIPIENTS: readonly ContextUsageRecipient[] = []

type UsageResponse = {
  readonly port: ExodusHostPort
  readonly targetKey: string
  readonly refreshKey: string | number | null
  readonly recipients: readonly ContextUsageRecipient[]
  readonly failed: boolean
}

export function useContextUsage(
  port: ExodusHostPort | undefined, target: ContextUsageTarget, open: boolean, refreshKey: string | number | null,
) {
  const targetKey = contextUsageTargetKey(target)
  // The key follows the typed identity across renders that recreate the target object.
  const stableTarget = useMemo(() => target, [targetKey])
  const [response, setResponse] = useState<UsageResponse | null>(null)

  useLayoutEffect(() => {
    if (!port || stableTarget.kind === 'none') return
    let current = true
    const timer = setTimeout(async () => {
      try {
        const recipients = await readContextUsage(port, stableTarget)
        if (current) setResponse({ port, targetKey, refreshKey, recipients, failed: false })
      } catch {
        if (current) setResponse({ port, targetKey, refreshKey, recipients: NO_RECIPIENTS, failed: true })
      }
    }, 100)
    return () => { current = false; clearTimeout(timer) }
  }, [port, stableTarget, targetKey, open, refreshKey])

  const current = response?.port === port && response?.targetKey === targetKey
    && response.refreshKey === refreshKey ? response : null
  return {
    recipients: current?.recipients ?? NO_RECIPIENTS,
    failed: current?.failed ?? false,
    loading: Boolean(port && target.kind !== 'none' && current === null),
  }
}
