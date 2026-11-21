import type { KeyboardEvent, MutableRefObject, ReactNode } from 'react'
import {
  buildLaneCurve,
  type BackgroundLaneRow,
  type ForegroundLaneRow,
  type TrackWorkerVisualState,
} from './branch-track-geometry.ts'

/*
 * Expanded track panel. Each row draws its own slice of a continuous lane
 * graph inside a fixed 36px band, so curves from different rows can never
 * overlap: foreground forks branch from the top of their row into lane 1,
 * background workers split out, run, and (only when completed) join back.
 */

const ROW_H = 36
const CY = ROW_H / 2
const LANE0_X = 10
const LANE1_X = 25
const GLYPH_W = 34

export interface TrackPanelReadout {
  readonly index: number
  readonly total: number
  readonly label: string
}

export interface BranchTrackPanelProps {
  readonly expanded: boolean
  readonly readout: TrackPanelReadout | null
  readonly foreground: readonly ForegroundLaneRow[]
  readonly background: readonly BackgroundLaneRow[]
  readonly hoveredId: string | null
  readonly rowRefs: MutableRefObject<(HTMLButtonElement | null)[]>
  readonly panelRef: MutableRefObject<HTMLDivElement | null>
  readonly onHover: (id: string | null) => void
  readonly onActivate: (id: string) => void
  readonly onRowKeyDown: (index: number, event: KeyboardEvent<HTMLButtonElement>) => void
}

function ForegroundGlyph({ row }: { readonly row: ForegroundLaneRow }) {
  const x = row.lane === 0 ? LANE0_X : LANE1_X
  return (
    <svg className="ex-track-panel__glyph" width={GLYPH_W} height={ROW_H} viewBox={`0 0 ${GLYPH_W} ${ROW_H}`} fill="none" aria-hidden="true">
      {row.lane === 0 && row.spineAbove && <line x1={LANE0_X} y1={0} x2={LANE0_X} y2={CY} className="ex-track-panel__spine" />}
      {row.lane === 0 && row.spineBelow && <line x1={LANE0_X} y1={CY} x2={LANE0_X} y2={ROW_H} className="ex-track-panel__spine" />}
      {row.lane === 1 && row.spineBelow && <line x1={LANE0_X} y1={0} x2={LANE0_X} y2={ROW_H} className="ex-track-panel__spine" />}
      {row.lane === 1 && (
        <path
          d={buildLaneCurve(LANE0_X, 0, x, CY - 3.5)}
          className={row.current ? 'ex-track-panel__branch ex-track-panel__branch--current' : 'ex-track-panel__branch'}
        />
      )}
      {row.current && <circle cx={x} cy={CY} r={7} className="ex-track-panel__halo" />}
      <circle
        cx={x} cy={CY} r={row.current ? 3.5 : 3}
        className={row.current ? 'ex-track-panel__node ex-track-panel__node--current' : 'ex-track-panel__node'}
      />
    </svg>
  )
}

function WorkerGlyph({ state, x, y }: { readonly state: TrackWorkerVisualState; readonly x: number; readonly y: number }) {
  if (state === 'running') {
    return (
      <g>
        <circle cx={x} cy={y} r={6} className="ex-track-panel__pulse" />
        <circle cx={x} cy={y} r={3} className="ex-track-worker-glyph" data-state="running" />
      </g>
    )
  }
  if (state === 'unknown_pending_reconcile') {
    return <circle cx={x} cy={y} r={3} strokeDasharray="2 1.5" className="ex-track-worker-glyph" data-state={state} />
  }
  return <circle cx={x} cy={y} r={3} className="ex-track-worker-glyph" data-state={state} />
}

function BackgroundGlyph({ row }: { readonly row: BackgroundLaneRow }) {
  const running = row.visualState === 'running'
  return (
    <svg className="ex-track-panel__glyph" width={GLYPH_W} height={ROW_H} viewBox={`0 0 ${GLYPH_W} ${ROW_H}`} fill="none" aria-hidden="true">
      {/* The foreground spine keeps flowing while the worker runs beside it. */}
      <line x1={LANE0_X} y1={0} x2={LANE0_X} y2={ROW_H} className="ex-track-panel__spine" />
      <path d={buildLaneCurve(LANE0_X, 1, LANE1_X, CY - 4)} strokeDasharray="2 2" className="ex-track-panel__out" data-state={row.visualState} />
      {running && (
        <path d={`M ${LANE1_X} ${CY + 5} L ${LANE1_X} ${ROW_H}`} strokeDasharray="2 2" className="ex-track-panel__run" />
      )}
      {row.joined && <path d={buildLaneCurve(LANE1_X, CY + 4, LANE0_X, ROW_H - 1)} className="ex-track-panel__join" />}
      <WorkerGlyph state={row.visualState} x={LANE1_X} y={CY} />
    </svg>
  )
}

export function BranchTrackPanel({
  expanded, readout, foreground, background, hoveredId, rowRefs, panelRef, onHover, onActivate, onRowKeyDown,
}: BranchTrackPanelProps) {
  let focusIndex = 0
  const renderRowShell = (
    id: string,
    kind: string,
    glyph: ReactNode,
    title: string,
    meta: string,
    options: { readonly actionable: boolean; readonly current?: boolean; readonly workerState?: string },
  ) => {
    const body = (
      <>
        {glyph}
        <span className="ex-track-panel__copy">
          <span className="ex-track-panel__title">{title}</span>
          <span className="ex-track-panel__meta ex-tabular">{meta}</span>
        </span>
      </>
    )
    const common = {
      'data-lane-kind': kind,
      'data-worker-state': options.workerState,
      'data-highlighted': hoveredId === id ? 'true' : 'false',
      'data-current': options.current ? 'true' : 'false',
    }
    if (!options.actionable) {
      return <div key={id} className="ex-track-panel__row" {...common}>{body}</div>
    }
    const idx = focusIndex
    focusIndex += 1
    return (
      <button
        key={id}
        ref={el => { rowRefs.current[idx] = el }}
        type="button"
        className="ex-track-panel__row ex-track-panel__row--action"
        tabIndex={expanded ? 0 : -1}
        {...common}
        onPointerEnter={() => onHover(id)}
        onPointerLeave={() => onHover(null)}
        onFocus={() => onHover(id)}
        onKeyDown={event => onRowKeyDown(idx, event)}
        onClick={() => onActivate(id)}
      >
        {body}
      </button>
    )
  }

  return (
    <div ref={panelRef} className="ex-track-panel" aria-hidden={!expanded}>
      <div className="ex-track-panel__readout" aria-live="polite">
        {readout && (
          <>
            <span className="ex-track-panel__readout-index ex-tabular">{readout.index}/{readout.total}</span>
            <span className="ex-track-panel__readout-label">{readout.label}</span>
          </>
        )}
      </div>
      <section className="ex-track-panel__section" aria-label="前台分支">
        <h3 className="ex-track-panel__heading">前台分支</h3>
        {foreground.map(row => renderRowShell(
          row.id, row.kind, <ForegroundGlyph row={row} />, row.title, row.meta,
          { actionable: !row.current, current: row.current },
        ))}
      </section>
      {background.length > 0 && (
        <section className="ex-track-panel__section" aria-label="后台工作">
          <h3 className="ex-track-panel__heading">后台工作<span className="ex-track-panel__count ex-tabular">{background.length}</span></h3>
          {background.map(row => renderRowShell(
            row.id, 'worker', <BackgroundGlyph row={row} />, row.title, row.meta,
            { actionable: true, workerState: row.visualState },
          ))}
        </section>
      )}
    </div>
  )
}
