import { useMemo, useReducer, useState } from 'react'
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react'
import type { RichUiChartKind, RichUiItemView, RichUiScalar, RichUiView } from '@exodus/protocol'
import { RichUiActionStatus, RichUiCardFrame } from './rich-ui-card-frame.tsx'
import { useRichUiAction } from './use-rich-ui-action.ts'
import { useRichUiDataset } from './use-rich-ui-dataset.ts'

const CHART_PALETTE = [
  'var(--ex-chart-1)',
  'var(--ex-chart-2)',
  'var(--ex-chart-3)',
  'var(--ex-chart-4)',
  'var(--ex-chart-5)',
  'var(--ex-chart-6)',
] as const

type ChartLocalState = {
  readonly hiddenSeries: readonly string[]
  readonly zoom: number
}

type ChartLocalAction =
  | { readonly type: 'toggle_series', readonly name: string }
  | { readonly type: 'zoom_in' }
  | { readonly type: 'zoom_out' }

function chartReducer(state: ChartLocalState, action: ChartLocalAction): ChartLocalState {
  if (action.type === 'toggle_series') {
    const exists = state.hiddenSeries.includes(action.name)
    return {
      ...state,
      hiddenSeries: exists
        ? state.hiddenSeries.filter(s => s !== action.name)
        : [...state.hiddenSeries, action.name],
    }
  }
  if (action.type === 'zoom_in') return { ...state, zoom: Math.min(2, Number((state.zoom + 0.5).toFixed(1))) }
  return { ...state, zoom: Math.max(1, Number((state.zoom - 0.5).toFixed(1))) }
}

type SeriesData = {
  readonly name: string
  readonly color: string
  readonly values: readonly (number | null)[]
}

function toNumber(cell: RichUiScalar | undefined): number | null {
  if (typeof cell === 'number' && Number.isFinite(cell)) return cell
  if (typeof cell === 'string' && cell.trim().length > 0) {
    const n = Number(cell)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function formatTick(value: number): string {
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

export function RichUiChartView({
  view,
  item,
  actionSchemaSupported,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly actionSchemaSupported: boolean
}) {
  const kind = (typeof item.params.kind === 'string' ? item.params.kind : 'line') as RichUiChartKind
  const { state: datasetState, goNext, goPrev } = useRichUiDataset(view.viewId, item.itemId, item.dataset, 50)
  const [local, dispatch] = useReducer(chartReducer, { hiddenSeries: [], zoom: 1 })
  const [hoverInfo, setHoverInfo] = useState<string | null>(null)
  const action = useRichUiAction({
    viewId: view.viewId,
    itemId: item.itemId,
    sourceVersion: item.dataset?.sourceVersion ?? null,
    actionSchemaVersion: view.actionSchemaVersion,
  })

  const degradedReason = datasetState.status === 'stale'
    ? 'source_stale'
    : datasetState.status === 'denied'
      ? datasetState.reason
      : null

  const { categories, series, xValues } = useMemo(() => {
    const cols = item.dataset?.columns ?? []
    const rows = datasetState.rows
    if (cols.length === 0 || rows.length === 0) {
      return { categories: [] as string[], series: [] as SeriesData[], xValues: [] as (number | null)[] }
    }
    const colIndex = new Map(cols.map((c, idx) => [c.name, idx]))
    const xIdx = item.fields?.x && colIndex.has(item.fields.x)
      ? colIndex.get(item.fields.x)!
      : item.fields?.label && colIndex.has(item.fields.label)
        ? colIndex.get(item.fields.label)!
        : 0
    const yNames = item.fields?.y && item.fields.y.length > 0
      ? item.fields.y.filter(name => colIndex.has(name))
      : item.fields?.value && colIndex.has(item.fields.value)
        ? [item.fields.value]
        : cols.filter((c, idx) => idx !== xIdx && c.kind === 'number').map(c => c.name)
    const fallbackY = yNames.length > 0 ? yNames : cols.slice(1, 2).map(c => c.name)

    const cats = rows.map((row, idx) => {
      const v = row[xIdx]
      return v === null || v === undefined ? `#${idx + 1}` : String(v)
    })
    const xs = rows.map((row, idx) => toNumber(row[xIdx]) ?? idx)
    const built: SeriesData[] = fallbackY.map((name, sIdx) => {
      const idx = colIndex.get(name)!
      return {
        name,
        color: CHART_PALETTE[sIdx % CHART_PALETTE.length]!,
        values: rows.map(row => toNumber(row[idx])),
      }
    })
    return { categories: cats, series: built, xValues: xs }
  }, [datasetState.rows, item.dataset?.columns, item.fields])

  const visibleSeries = series.filter(s => !local.hiddenSeries.includes(s.name))
  const canContinue = item.interactive && actionSchemaSupported && datasetState.status === 'ok'

  const quoteSummary = () => {
    const title = item.title ?? `图表 (${kind})`
    const visibleNames = visibleSeries.map(s => s.name).join('、') || '无可见序列'
    return `${title}｜类型: ${kind}｜序列: ${visibleNames}｜数据点: ${categories.length}｜缩放: ${local.zoom}x`
  }

  const previewContent = () => {
    const header = `| 分类 | ${visibleSeries.map(s => s.name).join(' | ')} |`
    const sep = `| --- | ${visibleSeries.map(() => '---:').join(' | ')} |`
    const rows = categories.slice(0, 40).map((cat, idx) => `| ${cat} | ${visibleSeries.map(s => s.values[idx] ?? '—').join(' | ')} |`)
    return [`### ${item.title ?? `图表 (${kind})`}`, '', header, sep, ...rows].join('\n')
  }

  return (
    <RichUiCardFrame view={view} item={item} degradedReason={degradedReason} quoteSummary={quoteSummary} previewContent={previewContent}>
      <div className="ex-rui-chart">
        <div className="ex-rui-chart__controls">
          <div className="ex-rui-chart__legend" role="group" aria-label="图例切换">
            {series.map(s => {
              const hidden = local.hiddenSeries.includes(s.name)
              return (
                <button
                  key={s.name}
                  type="button"
                  className={hidden ? 'ex-rui-legend-btn ex-rui-legend-btn--muted' : 'ex-rui-legend-btn'}
                  aria-pressed={!hidden}
                  onClick={() => dispatch({ type: 'toggle_series', name: s.name })}
                >
                  <span className="ex-rui-legend-dot" style={{ backgroundColor: s.color }} aria-hidden="true" />
                  <span>{s.name}</span>
                </button>
              )
            })}
          </div>
          {kind !== 'pie' && (
            <div className="ex-rui-chart__zoom">
              <button
                type="button"
                className="ex-rui-icon-btn"
                aria-label="缩小图表"
                disabled={local.zoom <= 1}
                onClick={() => dispatch({ type: 'zoom_out' })}
              >
                <ZoomOut size={13} strokeWidth={1.5} aria-hidden="true" />
              </button>
              <span className="ex-rui-zoom-label ex-tabular">{local.zoom}x</span>
              <button
                type="button"
                className="ex-rui-icon-btn"
                aria-label="放大图表"
                disabled={local.zoom >= 2}
                onClick={() => dispatch({ type: 'zoom_in' })}
              >
                <ZoomIn size={13} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        <div className="ex-rui-chart__canvas-wrap">
          {datasetState.status === 'loading' && datasetState.rows.length === 0 ? (
            <div className="ex-rui-empty">正在读取数据…</div>
          ) : visibleSeries.length === 0 || categories.length === 0 ? (
            <div className="ex-rui-empty">暂无可绘制数据</div>
          ) : kind === 'pie' ? (
            <PieSvg categories={categories} series={visibleSeries[0]!} onHover={setHoverInfo} />
          ) : kind === 'scatter' ? (
            <ScatterSvg xValues={xValues} categories={categories} series={visibleSeries} zoom={local.zoom} onHover={setHoverInfo} />
          ) : (
            <CartesianSvg kind={kind} categories={categories} series={visibleSeries} zoom={local.zoom} onHover={setHoverInfo} />
          )}
        </div>

        <div className="ex-rui-chart__hover ex-tabular" data-active={hoverInfo ? 'true' : 'false'} aria-live="polite">
          {hoverInfo ?? '悬停或聚焦数据点查看精确数值'}
        </div>

        <footer className="ex-rui-footer">
          <div className="ex-rui-pager">
            {datasetState.status === 'ok' && (datasetState.offset > 0 || datasetState.nextOffset !== null) && (
              <>
                <button type="button" className="ex-rui-btn-ghost" disabled={datasetState.offset === 0} onClick={goPrev}>
                  <ChevronLeft size={13} strokeWidth={1.5} aria-hidden="true" />
                  <span>上一页</span>
                </button>
                <span className="ex-rui-pager__info ex-tabular">
                  {datasetState.offset + 1}–{datasetState.offset + datasetState.rows.length}
                  {datasetState.total !== null ? ` / ${datasetState.total}` : ''}
                </span>
                <button type="button" className="ex-rui-btn-ghost" disabled={datasetState.nextOffset === null} onClick={goNext}>
                  <span>下一页</span>
                  <ChevronRight size={13} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </>
            )}
          </div>
          <div className="ex-rui-footer__actions">
            <RichUiActionStatus phase={action.phase} onReconcile={action.reconcile} onReset={action.reset} />
            {item.interactive && (
              <button
                type="button"
                className="ex-rui-btn-primary"
                aria-busy={action.busy}
                disabled={!canContinue || action.busy}
                onClick={() => action.submit('continue', {
                  chartKind: kind,
                  visibleSeries: visibleSeries.map(s => s.name),
                  zoom: local.zoom,
                  offset: datasetState.status === 'ok' ? datasetState.offset : 0,
                })}
              >
                让 Bot 根据当前结果继续
              </button>
            )}
          </div>
        </footer>
      </div>
    </RichUiCardFrame>
  )
}

function CartesianSvg({
  kind,
  categories,
  series,
  zoom,
  onHover,
}: {
  readonly kind: 'line' | 'bar' | 'area'
  readonly categories: readonly string[]
  readonly series: readonly SeriesData[]
  readonly zoom: number
  readonly onHover: (info: string | null) => void
}) {
  const width = Math.round(520 * zoom)
  const height = 220
  const pad = { top: 16, right: 16, bottom: 32, left: 46 }
  const innerW = width - pad.left - pad.right
  const innerH = height - pad.top - pad.bottom

  const allVals = series.flatMap(s => s.values.filter((v): v is number => v !== null))
  const rawMin = allVals.length > 0 ? Math.min(0, ...allVals) : 0
  const rawMax = allVals.length > 0 ? Math.max(...allVals) : 1
  const span = rawMax - rawMin || 1
  const yScale = (val: number) => pad.top + innerH - ((val - rawMin) / span) * innerH
  const baselineY = yScale(Math.max(rawMin, 0))
  const count = categories.length
  const xStep = count > 1 ? innerW / (kind === 'bar' ? count : count - 1) : innerW
  const xCenter = (idx: number) => kind === 'bar'
    ? pad.left + idx * xStep + xStep / 2
    : pad.left + (count === 1 ? innerW / 2 : idx * xStep)

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(t => rawMin + span * t)
  const labelStride = Math.max(1, Math.ceil(count / Math.max(4, Math.floor(6 * zoom))))

  return (
    <svg
      className="ex-rui-svg"
      viewBox={`0 0 ${width} ${height}`}
      style={{ minWidth: zoom > 1 ? `${width}px` : undefined }}
      role="img"
      aria-label={`${kind} chart`}
      onMouseLeave={() => onHover(null)}
    >
      {yTicks.map((tick, idx) => {
        const y = yScale(tick)
        return (
          <g key={idx}>
            <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} className="ex-rui-svg__grid" />
            <text x={pad.left - 6} y={y + 3} textAnchor="end" className="ex-rui-svg__tick ex-tabular">{formatTick(tick)}</text>
          </g>
        )
      })}
      {categories.map((cat, idx) => (idx % labelStride === 0 || idx === count - 1 ? (
        <text key={idx} x={xCenter(idx)} y={height - 10} textAnchor="middle" className="ex-rui-svg__tick">
          {cat.length > 10 ? `${cat.slice(0, 9)}…` : cat}
        </text>
      ) : null))}

      {kind === 'bar' ? (
        series.map((s, sIdx) => {
          const groupW = Math.max(10, xStep * 0.72)
          const barW = Math.max(4, groupW / series.length - 2)
          return s.values.map((val, idx) => {
            if (val === null) return null
            const y = yScale(val)
            const x = pad.left + idx * xStep + (xStep - groupW) / 2 + sIdx * (barW + 2)
            const h = Math.max(1, Math.abs(baselineY - y))
            const top = Math.min(y, baselineY)
            return (
              <rect
                key={`${s.name}-${idx}`}
                x={x}
                y={top}
                width={barW}
                height={h}
                rx={4}
                fill={s.color}
                className="ex-rui-svg__bar"
                onMouseEnter={() => onHover(`${categories[idx]} · ${s.name}: ${val}`)}
              />
            )
          })
        })
      ) : (
        series.map(s => {
          const pts = s.values
            .map((val, idx) => (val === null ? null : { x: xCenter(idx), y: yScale(val), val, idx }))
            .filter((p): p is { x: number, y: number, val: number, idx: number } => p !== null)
          if (pts.length === 0) return null
          const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
          const areaPath = `${linePath} L${pts[pts.length - 1]!.x.toFixed(1)},${baselineY.toFixed(1)} L${pts[0]!.x.toFixed(1)},${baselineY.toFixed(1)} Z`
          return (
            <g key={s.name}>
              {kind === 'area' && <path d={areaPath} fill={s.color} className="ex-rui-svg__area" />}
              <path d={linePath} fill="none" stroke={s.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
              {pts.map(p => (
                <circle
                  key={p.idx}
                  cx={p.x}
                  cy={p.y}
                  r={3.5}
                  fill={s.color}
                  className="ex-rui-svg__dot"
                  onMouseEnter={() => onHover(`${categories[p.idx]} · ${s.name}: ${p.val}`)}
                />
              ))}
            </g>
          )
        })
      )}
    </svg>
  )
}

function ScatterSvg({
  xValues,
  categories,
  series,
  zoom,
  onHover,
}: {
  readonly xValues: readonly (number | null)[]
  readonly categories: readonly string[]
  readonly series: readonly SeriesData[]
  readonly zoom: number
  readonly onHover: (info: string | null) => void
}) {
  const width = Math.round(520 * zoom)
  const height = 220
  const pad = { top: 16, right: 18, bottom: 30, left: 46 }
  const innerW = width - pad.left - pad.right
  const innerH = height - pad.top - pad.bottom

  const validX = xValues.filter((v): v is number => v !== null)
  const validY = series.flatMap(s => s.values.filter((v): v is number => v !== null))
  const minX = validX.length > 0 ? Math.min(...validX) : 0
  const maxX = validX.length > 0 ? Math.max(...validX) : 1
  const minY = validY.length > 0 ? Math.min(...validY) : 0
  const maxY = validY.length > 0 ? Math.max(...validY) : 1
  const spanX = maxX - minX || 1
  const spanY = maxY - minY || 1
  const sx = (x: number) => pad.left + ((x - minX) / spanX) * innerW
  const sy = (y: number) => pad.top + innerH - ((y - minY) / spanY) * innerH

  return (
    <svg
      className="ex-rui-svg"
      viewBox={`0 0 ${width} ${height}`}
      style={{ minWidth: zoom > 1 ? `${width}px` : undefined }}
      role="img"
      aria-label="scatter chart"
      onMouseLeave={() => onHover(null)}
    >
      {[0, 0.5, 1].map((t, i) => {
        const yVal = minY + spanY * t
        const y = sy(yVal)
        return (
          <g key={i}>
            <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} className="ex-rui-svg__grid" />
            <text x={pad.left - 6} y={y + 3} textAnchor="end" className="ex-rui-svg__tick ex-tabular">{formatTick(yVal)}</text>
          </g>
        )
      })}
      {series.map(s => s.values.map((val, idx) => {
        const xv = xValues[idx]
        if (val === null || xv === null || xv === undefined) return null
        return (
          <circle
            key={`${s.name}-${idx}`}
            cx={sx(xv)}
            cy={sy(val)}
            r={4.5}
            fill={s.color}
            className="ex-rui-svg__dot"
            onMouseEnter={() => onHover(`${categories[idx]} · ${s.name}: (${xv}, ${val})`)}
          />
        )
      }))}
    </svg>
  )
}

function PieSvg({
  categories,
  series,
  onHover,
}: {
  readonly categories: readonly string[]
  readonly series: SeriesData
  readonly onHover: (info: string | null) => void
}) {
  const entries = categories
    .map((label, idx) => ({ label, value: Math.max(0, series.values[idx] ?? 0) }))
    .filter(e => e.value > 0)
  const total = entries.reduce((sum, e) => sum + e.value, 0)
  if (total <= 0) return <div className="ex-rui-empty">暂无正值占比数据</div>

  const cx = 110
  const cy = 105
  const r = 78
  let angle = -Math.PI / 2

  return (
    <div className="ex-rui-pie-layout">
      <svg className="ex-rui-svg ex-rui-svg--pie" viewBox="0 0 220 210" role="img" aria-label="pie chart" onMouseLeave={() => onHover(null)}>
        {entries.map((entry, idx) => {
          const share = entry.value / total
          const sweep = share * Math.PI * 2
          const startX = cx + r * Math.cos(angle)
          const startY = cy + r * Math.sin(angle)
          angle += sweep
          const endX = cx + r * Math.cos(angle)
          const endY = cy + r * Math.sin(angle)
          const largeArc = sweep > Math.PI ? 1 : 0
          const color = CHART_PALETTE[idx % CHART_PALETTE.length]!
          const d = entries.length === 1
            ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
            : `M ${cx} ${cy} L ${startX.toFixed(2)} ${startY.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${endX.toFixed(2)} ${endY.toFixed(2)} Z`
          return (
            <path
              key={entry.label}
              d={d}
              fill={color}
              className="ex-rui-svg__slice"
              onMouseEnter={() => onHover(`${entry.label}: ${entry.value} (${(share * 100).toFixed(1)}%)`)}
            />
          )
        })}
      </svg>
      <ul className="ex-rui-pie-list">
        {entries.map((entry, idx) => (
          <li key={entry.label} className="ex-rui-pie-list__item">
            <span className="ex-rui-legend-dot" style={{ backgroundColor: CHART_PALETTE[idx % CHART_PALETTE.length] }} aria-hidden="true" />
            <span className="ex-rui-pie-list__label">{entry.label}</span>
            <span className="ex-rui-pie-list__val ex-tabular">{((entry.value / total) * 100).toFixed(1)}%</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
