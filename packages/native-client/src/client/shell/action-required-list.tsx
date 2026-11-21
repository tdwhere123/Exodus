import { useState, type FormEvent } from 'react'
import type { ActionRequiredItem } from '@exodus/protocol'

export interface RespondActionInput {
  readonly actionId: string
  readonly expectedVersion: number
  readonly expectedAttemptEpoch?: number | null | undefined
  readonly decision: string
  readonly answers?: Record<string, unknown> | undefined
  readonly note?: string | undefined
}

export interface ActionRequiredScope {
  readonly bindingId?: string | undefined
  readonly workItemId?: string | undefined
}

export interface ActionRequiredListProps {
  readonly scope: ActionRequiredScope
  readonly items: readonly ActionRequiredItem[]
  readonly pendingIds: ReadonlySet<string>
  readonly onRespond: (input: RespondActionInput) => Promise<void>
}

export function formatActionSummary(summary: string): string {
  const trimmed = summary.trim()
  if (!trimmed || trimmed.toLowerCase() === 'native approval requested') {
    return '请求执行工作区操作（请确认是否允许）'
  }
  return trimmed
}

export function ActionRequiredList({ scope, items, pendingIds, onRespond }: ActionRequiredListProps) {
  const scoped = items.filter(item => {
    if (scope.bindingId && item.bindingId !== scope.bindingId) return false
    if (scope.workItemId && item.workItemId !== scope.workItemId) return false
    return true
  })
  if (!scoped.length) return null

  return (
    <div className="ex-action-required-list" data-action-required-list="true">
      {scoped.map(item => (
        <ActionRequiredRow key={item.actionId} item={item}
          processing={pendingIds.has(item.actionId)} onRespond={onRespond} />
      ))}
    </div>
  )
}

function ActionRequiredRow({ item, processing, onRespond }: {
  readonly item: ActionRequiredItem
  readonly processing: boolean
  readonly onRespond: ActionRequiredListProps['onRespond']
}) {
  const [error, setError] = useState<string | null>(null)
  if (item.status !== 'pending' && item.status !== 'interrupted' && !error) return null

  const respond = (decision: string, answers?: Record<string, unknown>) => {
    setError(null)
    void onRespond({
      actionId: item.actionId, expectedVersion: item.version,
      expectedAttemptEpoch: item.attemptEpoch, decision, answers,
    }).catch(reason => setError(reason instanceof Error ? reason.message : String(reason)))
  }
  const note = item.resolution?.detail?.note
  const feedback = error ?? (item.status === 'interrupted'
    ? `interrupted${typeof note === 'string' ? ` · ${note}` : ''}` : null)

  return (
    <div className="ex-action-required-row" data-action-required={item.actionId}
      data-action-status={item.status} data-action-processing={processing || undefined}>
      <div className="ex-action-required-row__summary">
        <span className="ex-action-required-row__dot" aria-hidden="true" />
        <span>{formatActionSummary(item.summary)}</span>
        {processing && <span className="ex-action-required-row__processing" role="status">处理中</span>}
      </div>
      {item.status === 'pending' && !processing && (
        item.kind === 'native_approval' ? (
          <div className="ex-action-required-row__controls">
            <ResponseButton decision="allow" onClick={() => respond('allow')}>允许</ResponseButton>
            <ResponseButton decision="deny" onClick={() => respond('deny')}>拒绝</ResponseButton>
          </div>
        ) : item.kind === 'native_user_question' ? (
          <QuestionForm item={item} onAnswer={answers => respond('answered', answers)} />
        ) : null
      )}
      {feedback && <p className="ex-action-required-row__feedback" role="status">{feedback}</p>}
    </div>
  )
}

function ResponseButton({ decision, children, onClick }: {
  readonly decision: string
  readonly children: string
  readonly onClick: () => void
}) {
  return <button type="button" data-action="respond-action" data-decision={decision} onClick={onClick}>{children}</button>
}

interface Question {
  readonly id: string
  readonly question: string
  readonly options?: readonly { readonly label: string }[]
  readonly multiSelect?: boolean
}

function isQuestion(value: unknown): value is Question {
  if (!value || typeof value !== 'object') return false
  const question = value as Partial<Question>
  return typeof question.id === 'string' && typeof question.question === 'string'
    && (question.options === undefined || (Array.isArray(question.options)
      && question.options.every(option => option && typeof option.label === 'string')))
}

function QuestionForm({ item, onAnswer }: {
  readonly item: ActionRequiredItem
  readonly onAnswer: (answers: Record<string, unknown>) => void
}) {
  const questions = item.payload.questions
  if (!Array.isArray(questions) || !questions.length || !questions.every(isQuestion)) {
    return <p className="ex-action-required-row__feedback">请在原生会话查看并回答问题。</p>
  }
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const answers = questions.map((question, index) => ({
      id: question.id,
      selected: values.getAll(`choice-${index}`).map(String).filter(Boolean),
      ...(question.options?.length ? {} : { custom: String(values.get(`text-${index}`) ?? '').trim() }),
    }))
    if (answers.every(answer => answer.selected.length > 0 || answer.custom)) onAnswer({ answers })
  }
  return (
    <form className="ex-action-required-row__controls ex-action-required-row__question" onSubmit={submit}>
      {questions.map((question, index) => (
        <label key={question.id}>
          {question.question}
          {question.options?.length ? (
            <select required multiple={question.multiSelect === true} name={`choice-${index}`} defaultValue={question.multiSelect ? [] : ''}>
              {!question.multiSelect && <option value="" disabled>请选择</option>}
              {question.options.map(option => <option key={option.label}>{option.label}</option>)}
            </select>
          ) : <input required name={`text-${index}`} />}
        </label>
      ))}
      <button type="submit" data-action="respond-action" data-decision="answered">回答</button>
    </form>
  )
}
