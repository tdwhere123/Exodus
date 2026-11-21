import { useState } from 'react'
import {
  AlertCircle,
  ChevronRight,
  Clock,
  FileText,
  LoaderCircle,
  Search,
  Sparkles,
  Wrench,
} from 'lucide-react'
import type { TurnProcessStepView, TurnProcessView } from './center-stream-model.ts'

/** Crisp SVG stroke-dashoffset checkmark drawn over 220ms when a step completes. */
function CheckDrawGlyph({ animate }: { readonly animate: boolean }) {
  return (
    <svg
      className="ex-process__check-svg"
      data-check-draw={animate ? 'true' : 'false'}
      viewBox="0 0 14 14"
      width={13}
      height={13}
      fill="none"
      aria-hidden="true"
    >
      <path
        className="ex-process__check-path"
        d="M2.8 7.4L5.7 10.2L11.2 4.1"
        pathLength={1}
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function StepGlyph({ step, animateCheck }: { readonly step: TurnProcessStepView; readonly animateCheck: boolean }) {
  if (step.status === 'failed') {
    return <AlertCircle size={13} strokeWidth={1.5} aria-hidden="true" />
  }
  if (step.status === 'waiting') {
    return <Clock size={13} strokeWidth={1.5} aria-hidden="true" />
  }
  if (step.status === 'running') {
    return <LoaderCircle size={13} strokeWidth={1.5} className="ex-process__spin" aria-hidden="true" />
  }
  switch (step.kind) {
    case 'tool': return <Wrench size={13} strokeWidth={1.5} aria-hidden="true" />
    case 'search': return <Search size={13} strokeWidth={1.5} aria-hidden="true" />
    case 'file': return <FileText size={13} strokeWidth={1.5} aria-hidden="true" />
    case 'thinking': return <Sparkles size={13} strokeWidth={1.5} aria-hidden="true" />
    case 'approval': return <Clock size={13} strokeWidth={1.5} aria-hidden="true" />
    case 'error': return <AlertCircle size={13} strokeWidth={1.5} aria-hidden="true" />
    default: return <CheckDrawGlyph animate={animateCheck} />
  }
}

export function TurnProcessRow({ process }: { readonly process: TurnProcessView }) {
  const [expanded, setExpanded] = useState(false)

  const criticalSteps = process.steps.filter(s => s.status === 'waiting' || s.status === 'failed')
  const collapsibleSteps = process.steps.filter(s => s.status !== 'waiting' && s.status !== 'failed')
  const waitingCount = criticalSteps.filter(s => s.status === 'waiting').length
  const failedCount = criticalSteps.filter(s => s.status === 'failed').length

  return (
    <div className="ex-process" data-turn-process="true" data-expanded={expanded ? 'true' : 'false'}>
      <button
        type="button"
        className="ex-process__summary"
        aria-expanded={expanded}
        onClick={() => setExpanded(prev => !prev)}
      >
        <span className="ex-process__label ex-tabular">工作了 {process.durationLabel}</span>
        {waitingCount > 0 && (
          <span className="ex-process__alert ex-process__alert--waiting ex-tabular">
            · {waitingCount} 项待确认
          </span>
        )}
        {failedCount > 0 && (
          <span className="ex-process__alert ex-process__alert--failed ex-tabular">
            · {failedCount} 项失败
          </span>
        )}
        <ChevronRight size={12} strokeWidth={1.5} className="ex-process__chevron" aria-hidden="true" />
      </button>

      {collapsibleSteps.length > 0 && (
        <div
          ref={el => { if (el) el.inert = !expanded }}
          className="ex-process__fold"
          aria-hidden={!expanded}
        >
          <div className="ex-process__fold-inner">
            <ol className="ex-process__panel" aria-label="执行步骤详情">
              {collapsibleSteps.map(step => (
                <li key={step.id} className={`ex-process__step ex-process__step--${step.status}`}>
                  <span className="ex-process__step-node" aria-hidden="true" />
                  <span className="ex-process__step-icon">
                    <StepGlyph step={step} animateCheck={expanded} />
                  </span>
                  <span className="ex-process__step-body">
                    <span className="ex-process__step-title">{step.title}</span>
                    {step.detail && <span className="ex-process__step-detail">{step.detail}</span>}
                  </span>
                  {step.status === 'done' && (
                    <span className="ex-process__step-done" aria-hidden="true">
                      <CheckDrawGlyph animate={expanded} />
                    </span>
                  )}
                  {step.durationLabel && (
                    <span className="ex-process__step-dur ex-tabular">{step.durationLabel}</span>
                  )}
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}

      {/* Waiting-approval and failed steps never hide inside the collapsed summary. */}
      {criticalSteps.length > 0 && (
        <ul className="ex-process__critical-list" aria-label="待确认或异常步骤">
          {criticalSteps.map(step => (
            <li
              key={step.id}
              className={`ex-process__critical ex-process__critical--${step.status}`}
              data-uncollapsed-step={step.status}
            >
              <span className="ex-process__step-icon">
                <StepGlyph step={step} animateCheck={false} />
              </span>
              <span className="ex-process__step-body">
                <span className="ex-process__step-title">{step.title}</span>
                {step.detail && <span className="ex-process__step-detail">{step.detail}</span>}
              </span>
              {step.durationLabel && (
                <span className="ex-process__step-dur ex-tabular">{step.durationLabel}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="ex-process__hairline" aria-hidden="true" />
    </div>
  )
}
