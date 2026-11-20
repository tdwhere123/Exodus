import { Info } from 'lucide-react'
import type { DataSource, SurfaceUnavailableReason } from '@exodus/protocol'

export function ProvenanceRibbon({
  dataSource,
  label,
}: {
  readonly dataSource: DataSource
  readonly label?: string
}) {
  if (dataSource !== 'mock_unwired') return null
  return (
    <span
      className="ex-provenance-ribbon"
      data-provenance="mock_unwired"
      role="status"
      aria-label={label ? `${label} 模拟数据未接线` : '模拟数据未接线'}
    >
      模拟数据 · 未接线{label ? ` (${label})` : ''}
    </span>
  )
}

export function UnwiredNotice({
  reason,
  title,
  detail,
}: {
  readonly reason: SurfaceUnavailableReason | string
  readonly title: string
  readonly detail: string
}) {
  return (
    <section
      className="ex-unwired-notice"
      data-unwired-reason={reason}
      role="status"
      aria-label={title}
    >
      <div className="ex-unwired-notice__head">
        <span className="ex-unwired-notice__title">
          <Info size={16} strokeWidth={1.5} aria-hidden="true" />
          <span>{title}</span>
        </span>
        <span className="ex-unwired-notice__code ex-mono">{reason}</span>
      </div>
      <p className="ex-unwired-notice__detail">{detail}</p>
    </section>
  )
}
