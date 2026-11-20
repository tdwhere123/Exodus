import type { UsageLedgerResult } from '@exodus/protocol'
import { activityLevels } from './usage-ledger-model.ts'

export function UsageHeatmap({ activity }: { readonly activity: UsageLedgerResult['activity'] }) {
  if (!activity?.some(day => day.requestCount > 0)) {
    return <p className="ex-profile-heatmap-empty">暂无活动记录</p>
  }
  const levels = activityLevels(activity)
  return (
    <>
      <div className="ex-heatmap-legend" aria-hidden="true">
        <span>少</span>
        {[0, 1, 2, 3, 4].map(level => <span key={level} className="ex-heatmap-cell" data-level={level} />)}
        <span>多 · 次模型请求</span>
      </div>
      <div className="ex-profile-heatmap-wrap">
        <div className="ex-profile-heatmap" role="img" aria-label="近 53 周活动热力图，按每日模型请求次数着色">
          {activity.map(({ day, requestCount }, index) => (
            <span key={day} className="ex-heatmap-cell" data-level={levels[index]} title={`${day} · ${requestCount} 次模型请求`} />
          ))}
        </div>
      </div>
    </>
  )
}
