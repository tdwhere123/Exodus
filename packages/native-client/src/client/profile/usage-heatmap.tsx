import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { UsageLedgerResult } from '@exodus/protocol'
import { activityLevels, buildMonthTicks } from './usage-ledger-model.ts'

type ActivityDay = NonNullable<UsageLedgerResult['activity']>[number]

export function UsageHeatmap({ activity }: { readonly activity: UsageLedgerResult['activity'] }) {
  const [hovered, setHovered] = useState<ActivityDay | null>(null)
  const [scrollEdge, setScrollEdge] = useState({ scrollable: false, left: false, right: false })
  const scrollRef = useRef<HTMLDivElement>(null)
  const hasActivity = Boolean(activity?.some(day => day.requestCount > 0))

  const levels = useMemo(() => (activity && hasActivity ? activityLevels(activity) : []), [activity, hasActivity])
  const monthTicks = useMemo(() => (activity && hasActivity ? buildMonthTicks(activity) : []), [activity, hasActivity])
  const totalRequests = useMemo(
    () => (activity ? activity.reduce((sum, entry) => sum + entry.requestCount, 0) : 0),
    [activity],
  )

  const syncScrollEdge = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const overflow = el.scrollWidth - el.clientWidth
    const scrollable = overflow > 2
    const left = scrollable && el.scrollLeft > 2
    const right = scrollable && el.scrollLeft < overflow - 2
    setScrollEdge(prev =>
      prev.scrollable === scrollable && prev.left === left && prev.right === right
        ? prev
        : { scrollable, left, right },
    )
  }, [])

  useEffect(() => {
    if (!hasActivity) return
    syncScrollEdge()
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(syncScrollEdge)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasActivity, activity?.length, syncScrollEdge])

  if (!activity || !hasActivity) {
    return <p className="ex-profile-heatmap-empty">暂无活动记录</p>
  }

  const weekCount = Math.ceil(activity.length / 7)
  const gridStyle = { '--ex-heat-weeks': weekCount } as CSSProperties

  return (
    <div className="ex-profile-heatmap-wrap" onMouseLeave={() => setHovered(null)}>
      <div className="ex-heatmap-bar">
        <span className="ex-heatmap-readout" data-active={hovered ? 'true' : 'false'}>
          {hovered
            ? `${hovered.day} · ${hovered.requestCount.toLocaleString('en-US')} 次模型请求`
            : `近 ${weekCount} 周 · 共 ${totalRequests.toLocaleString('en-US')} 次模型请求`}
        </span>
        <div className="ex-heatmap-legend" aria-hidden="true">
          <span>少</span>
          {[0, 1, 2, 3, 4].map(level => (
            <span key={level} className="ex-heatmap-cell ex-heatmap-cell--legend" data-level={level} />
          ))}
          <span>多 · 次模型请求</span>
        </div>
      </div>
      <div
        className="ex-profile-heatmap-viewport"
        data-scrollable={scrollEdge.scrollable ? 'true' : undefined}
        data-fade-left={scrollEdge.left ? 'true' : undefined}
        data-fade-right={scrollEdge.right ? 'true' : undefined}
      >
        <div ref={scrollRef} className="ex-profile-heatmap-scroll" onScroll={syncScrollEdge}>
          {monthTicks.length > 0 && (
            <div className="ex-heatmap-months" style={gridStyle} aria-hidden="true">
              {monthTicks.map(tick => (
                <span key={`${tick.column}-${tick.label}`} className="ex-heatmap-month" style={{ gridColumn: tick.column }}>
                  {tick.label}
                </span>
              ))}
            </div>
          )}
          <div
            className="ex-profile-heatmap"
            style={gridStyle}
            role="img"
            aria-label="近 53 周活动热力图，按每日模型请求次数着色"
          >
            {activity.map((entry, index) => (
              <span
                key={entry.day}
                className="ex-heatmap-cell"
                data-level={levels[index]}
                data-hovered={hovered?.day === entry.day ? 'true' : undefined}
                title={`${entry.day} · ${entry.requestCount} 次模型请求`}
                onMouseEnter={() => setHovered(entry)}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
