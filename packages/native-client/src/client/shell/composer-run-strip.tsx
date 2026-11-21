import type { ActiveBranchView } from './branch-view-models.ts'
import type { ComposerRunStripState } from './center-stream-model.ts'

export function ComposerRunStrip({
  state,
  showStopButton = true,
  onOpenDetails,
  onStopSession,
}: {
  readonly state: ComposerRunStripState | null
  readonly showStopButton?: boolean | undefined
  readonly onOpenDetails?: ((view: Extract<ActiveBranchView, { kind: 'worker' }>) => void) | undefined
  readonly onStopSession?: (() => void) | undefined
}) {
  if (!state) return null

  const prefix = state.kind === 'waiting_approval'
    ? '待确认 · '
    : state.kind === 'running_worker'
      ? '等待中 · '
      : state.kind === 'active_turn'
        ? '运行中 · '
        : ''

  return (
    <div
      className="ex-run-strip ex-run-strip--whisper"
      data-run-strip={state.kind}
      role="status"
      aria-live="polite"
    >
      <span className="ex-run-strip__lead">
        {state.kind === 'waiting_approval' ? (
          <span className="ex-run-strip__dot ex-run-strip__dot--waiting" aria-hidden="true" />
        ) : (
          <svg
            className="ex-run-strip__ring"
            viewBox="0 0 16 16"
            width={11}
            height={11}
            fill="none"
            aria-hidden="true"
          >
            <circle
              cx="8"
              cy="8"
              r="6.25"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeDasharray="2.2 2.2"
            />
          </svg>
        )}
        <span className="ex-run-strip__title">
          {prefix}
          {state.title}
        </span>
      </span>

      <span className="ex-run-strip__actions">
        {state.durationLabel && (
          <span className="ex-run-strip__dur ex-tabular">{state.durationLabel}</span>
        )}
        {state.targetView && onOpenDetails && (
          <button
            type="button"
            className="ex-run-strip__btn"
            data-action="run-strip-details"
            onClick={() => onOpenDetails(state.targetView!)}
          >
            详情
          </button>
        )}
        {showStopButton && state.canStopSession && onStopSession && (
          <button
            type="button"
            className="ex-run-strip__btn ex-run-strip__btn--stop"
            data-action="run-strip-stop"
            onClick={onStopSession}
          >
            停止
          </button>
        )}
      </span>
    </div>
  )
}
