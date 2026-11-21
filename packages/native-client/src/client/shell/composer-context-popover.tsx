import { useEffect, useRef, useState } from 'react'
import type { ContextDeliveryView, ExodusHostPort, MemorySurfacePort, SurfaceResult } from '@exodus/protocol'
import { ProvenanceRibbon, UnwiredNotice } from '../data/provenance-ribbon.tsx'
import {
  contextCoverageLabel, contextDeliveryStatus, contextRingSummary, contextUsagePercent, contextUsageRatio,
  contextUsageTargetKey,
  type ContextUsageRecipient, type ContextUsageTarget,
} from './context-usage-model.ts'
import { useContextUsage } from './use-context-usage.ts'
import { usePresence } from './use-presence.ts'

export type { ContextUsageTarget } from './context-usage-model.ts'

function formatTokenCount(count: number | null): string {
  return count === null ? '不可核实' : count.toLocaleString()
}

function UsageRing({ ratio, size }: { readonly ratio: number | null, readonly size: 12 | 16 }) {
  const tone = ratio === null ? 'unknown' : ratio >= 0.95 ? 'critical' : ratio >= 0.8 ? 'warn' : 'normal'
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true" data-tone={tone}>
      <circle cx="8" cy="8" r="6.5" className="ex-ctx-ring__track" strokeWidth="2"
        strokeDasharray={ratio === null ? '1.5 2' : undefined} />
      {ratio !== null && ratio > 0 && (
        <circle cx="8" cy="8" r="6.5" pathLength="100" className="ex-ctx-ring__fill" strokeWidth="2"
          strokeDasharray="100" strokeDashoffset={100 * (1 - Math.min(ratio, 1))} transform="rotate(-90 8 8)" />
      )}
    </svg>
  )
}

function UsageFields({ rows }: { readonly rows: readonly (readonly [string, number | null])[] }) {
  return (
    <dl className="ex-ctx-popover__rows">
      {rows.map(([label, value]) => (
        <div className="ex-ctx-popover__row" key={label}><dt>{label}</dt><dd className="ex-tabular">{formatTokenCount(value)}</dd></div>
      ))}
    </dl>
  )
}

function UsageDetails({ recipient }: { readonly recipient: ContextUsageRecipient }) {
  const { actual, estimate, contextWindow } = recipient
  const segments = estimate.kind === 'estimated' ? estimate.segments : null
  return (
    <>
      <h3>上一实际请求</h3>
      {actual.kind === 'known' ? (
        <UsageFields rows={[
          ['上下文用量', actual.pressureTokens], ['上下文容量', contextWindow],
          ['输入', actual.inputTokens], ['输出', actual.outputTokens],
          ['缓存读取', actual.cacheReadTokens], ['缓存写入', actual.cacheWriteTokens],
        ]} />
      ) : (
        <p className="ex-ctx-popover__empty">
          {actual.reason === 'usage_unavailable' ? '用量不可核实' : '尚无记录'}
        </p>
      )}
      <h3>下一请求估算 <span className="ex-ctx-popover__tag">启发式估算</span></h3>
      {estimate.kind === 'estimated'
        ? <UsageFields rows={[[ '估算用量', estimate.projectedTokens ]]} />
        : <p className="ex-ctx-popover__empty">暂无估算</p>}
      <UsageFields rows={segments
        ? [['System', segments.system], ['Tools', segments.tools], ['Messages', segments.messages], ['未分类', segments.unclassified]]
        : [['未分类', null]]} />
    </>
  )
}

function DeliveryMetadata({ label, value }: { readonly label: string, readonly value: string | null }) {
  return (
    <div className="ex-ctx-popover__entry-ref">
      <span>{label}</span> <code className="ex-mono">{value ?? '不可核实'}</code>
    </div>
  )
}

function DeliveryDetails({ result }: { readonly result: SurfaceResult<ContextDeliveryView> | null }) {
  if (!result) return <p className="ex-ctx-popover__empty" role="status">正在读取最近一次请求快照…</p>
  if (result.status === 'denied') {
    return <p className="ex-ctx-popover__empty" role="status" data-delivery-status="denied">无权查看此范围</p>
  }
  if (result.status === 'unavailable') {
    if (result.reason === 'alaya_not_configured') {
      return (
        <p className="ex-ctx-popover__empty" data-memory-optional="not_configured">
          长期记忆未开启 · 本轮仅使用当前会话上下文
        </p>
      )
    }
    return <UnwiredNotice reason={result.reason} title={result.reason === 'alaya_not_connected' ? 'Alaya 未连接' : '记忆快照暂不可用'}
      detail="无法读取最近一次实际请求的交付明细。" />
  }
  const delivery = result.value
  return (
    <div data-delivery-status={delivery.status}>
      {delivery.status !== 'delivered' ? (
        <p className="ex-ctx-popover__empty">{contextDeliveryStatus(delivery)}</p>
      ) : (
        <>
          <DeliveryMetadata label="snapshotId" value={delivery.snapshotId} />
          <DeliveryMetadata label="nativeRequestId" value={delivery.nativeRequestId} />
          {delivery.entries.length === 0 ? <p className="ex-ctx-popover__empty">{contextDeliveryStatus(delivery)}</p> : (
            <ul className="ex-ctx-popover__entries">
              {delivery.entries.map((entry, index) => (
                <li className="ex-ctx-popover__entry" key={JSON.stringify([entry.memoryRef, entry.deliveryRef, index])}>
                  <span className="ex-ctx-popover__entry-text">{entry.excerpt}</span>
                  {contextCoverageLabel(entry.coverage) && (
                    <span className="ex-ctx-popover__tag">{contextCoverageLabel(entry.coverage)}</span>
                  )}
                  {entry.sourceRef && <DeliveryMetadata label="sourceRef" value={entry.sourceRef} />}
                  <DeliveryMetadata label="deliveryRef" value={entry.deliveryRef} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}

function DeliveryPanel({ recipient, memoryPort, refreshKey }: {
  readonly recipient: ContextUsageRecipient
  readonly memoryPort: MemorySurfacePort | undefined
  readonly refreshKey: string | number | null
}) {
  const view = recipient.view
  const viewKey = JSON.stringify(view)
  const [open, setOpen] = useState(false)
  const [response, setResponse] = useState<{
    readonly port: MemorySurfacePort, readonly viewKey: string, readonly refreshKey: typeof refreshKey,
    readonly value: SurfaceResult<ContextDeliveryView>,
  } | null>(null)

  useEffect(() => {
    if (!open || !memoryPort) return
    let current = true
    setResponse(null)
    const load = async () => {
      try {
        const value = await memoryPort.getContextDelivery(view)
        if (current) setResponse({ port: memoryPort, viewKey, refreshKey, value })
      } catch {
        if (current) {
          setResponse({ port: memoryPort, viewKey, refreshKey,
            value: { status: 'unavailable', dataSource: memoryPort.dataSource, reason: 'transport_error' } })
        }
      }
    }
    void load()
    return () => { current = false }
  }, [open, memoryPort, viewKey, refreshKey])

  const value = response?.port === memoryPort && response?.viewKey === viewKey && response.refreshKey === refreshKey
    ? response.value : null
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Alaya 记忆实际注入</summary>
      {open && (memoryPort ? <>
        <ProvenanceRibbon dataSource={value?.dataSource ?? memoryPort.dataSource} />
        <DeliveryDetails result={value} />
      </> : (
        <UnwiredNotice reason="alaya_not_connected" title="Alaya 未连接" detail="无法读取请求交付明细。" />
      ))}
    </details>
  )
}

export function ContextUsageRing({ contextTarget, hostPort, memoryPort, refreshKey, recipientNames }: {
  readonly contextTarget: ContextUsageTarget
  readonly hostPort: ExodusHostPort | undefined
  readonly memoryPort: MemorySurfacePort | undefined
  readonly refreshKey: string | number | null
  readonly recipientNames: ReadonlyMap<string, string>
}) {
  const targetKey = contextUsageTargetKey(contextTarget)
  const [openTarget, setOpenTarget] = useState<string | null>(null)
  const open = openTarget === targetKey
  const presence = usePresence(open, 160)
  const { recipients, loading, failed } = useContextUsage(hostPort, contextTarget, open, refreshKey)
  const { count, ratio, label } = contextRingSummary(contextTarget, recipients)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const close = () => {
      setOpenTarget(null)
      triggerRef.current?.focus({ preventScroll: true })
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  return (
    <div ref={rootRef} className="ex-ctx-ring" data-context-ring="true">
      <button ref={triggerRef} type="button" className="ex-ctx-ring__trigger" aria-label={label} title={label}
        aria-expanded={open} aria-haspopup="dialog" data-action="toggle-context-popover"
        onClick={() => setOpenTarget(open ? null : targetKey)}>
        <UsageRing ratio={ratio} size={16} />
        {count > 1 && <span className="ex-ctx-ring__count ex-tabular" aria-hidden="true">{count}</span>}
      </button>
      {presence.mounted && (
        <div
          className="ex-ctx-popover ex-morph ex-presence ex-presence--popover"
          role="dialog"
          aria-label="上下文用量与记忆注入明细"
          aria-hidden={presence.phase === 'exiting' || undefined}
          data-context-popover="true"
          data-presence={presence.phase}
        >
          <div className="ex-ctx-popover__head">
            <span>上下文用量</span>
            {hostPort && <ProvenanceRibbon dataSource={hostPort.dataSource} />}
          </div>
          {loading && (
            <div className="ex-skeleton-group" role="status" aria-label="正在读取用量">
              <span className="ex-ctx-popover__empty">正在读取用量…</span>
              <span className="ex-skeleton ex-skeleton--line" aria-hidden="true" />
              <span className="ex-skeleton ex-skeleton--line-short" aria-hidden="true" />
            </div>
          )}
          {!loading && recipients.length === 0 && (
            <p className="ex-ctx-popover__empty" role="status">{failed ? '用量不可核实' : '暂无记录'}</p>
          )}
          {recipients.map(recipient => {
            const detail = (
              <>
                <UsageDetails recipient={recipient} />
                <DeliveryPanel recipient={recipient} memoryPort={memoryPort} refreshKey={refreshKey} />
              </>
            )
            if (count < 2) return (
              <section key={recipient.botId} data-context-recipient={recipient.botId}>
                {recipient.view.kind === 'room_member' && <span className="ex-ctx-popover__badge">{recipientNames.get(recipient.botId) ?? recipient.botId}</span>}
                {detail}
              </section>
            )
            const recipientRatio = contextUsageRatio(recipient.actual, recipient.contextWindow)
            return (
              <details key={recipient.botId} data-context-recipient={recipient.botId}>
                <summary>
                  <UsageRing ratio={recipientRatio} size={12} />
                  {recipientNames.get(recipient.botId) ?? recipient.botId}
                  <span className="ex-ctx-popover__badge">{contextUsagePercent(recipientRatio)}</span>
                </summary>
                {detail}
              </details>
            )
          })}
        </div>
      )}
    </div>
  )
}
