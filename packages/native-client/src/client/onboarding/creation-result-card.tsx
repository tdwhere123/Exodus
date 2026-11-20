import { useState, type CSSProperties } from 'react'
import { AlertCircle, ArrowUpRight, ChevronRight, RotateCcw } from 'lucide-react'
import type { BotRecord } from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import { formatModelDisplayName } from '../shell/model-label.ts'

export type BatchFailureEntry = {
  readonly itemId: string
  readonly name?: string
  readonly reason: string
}

export function CreationResultCard({
  requestId,
  bots,
  failures,
  retrying = false,
  onOpenBot,
  onRetryFailed,
}: {
  readonly requestId: string
  readonly bots: readonly BotRecord[]
  readonly failures: readonly BatchFailureEntry[]
  readonly retrying?: boolean | undefined
  readonly onOpenBot: (botId: string) => void
  readonly onRetryFailed?: ((requestId: string, failedIds: readonly string[]) => void) | undefined
}) {
  const [expanded, setExpanded] = useState(true)

  const overflowCount = Math.max(0, bots.length - 4)
  const failedIds = failures.map(item => item.itemId)

  return (
    <div
      className="ex-result-card"
      data-batch-result={requestId}
      data-expanded={expanded ? 'true' : 'false'}
    >
      <button
        type="button"
        className="ex-result-card__summary"
        aria-expanded={expanded}
        onClick={() => setExpanded(prev => !prev)}
      >
        <div className="ex-result-card__cluster" aria-hidden="true">
          {bots.slice(0, 4).map((bot, idx) => (
            <span
              key={bot.botId}
              className="ex-result-card__avatar"
              style={{ zIndex: 5 - idx } as CSSProperties}
            >
              <BotOrb
                botId={bot.botId}
                name={bot.name}
                avatarSpec={bot.avatarSpec}
                lifecycle={bot.lifecycleState}
                readiness={bot.readinessState}
                size={20}
              />
            </span>
          ))}
          {overflowCount > 0 && (
            <span className="ex-result-card__overflow ex-tabular">+{overflowCount}</span>
          )}
        </div>
        <span className="ex-result-card__title ex-tabular">
          已创建 {bots.length} 个 Bot
          {failures.length > 0 ? ` · ${failures.length} 项待重试` : ''}
        </span>
        <span className="ex-result-card__chevron" aria-hidden="true">
          <ChevronRight size={15} strokeWidth={1.5} />
        </span>
      </button>

      <div
        className="ex-result-card__panel"
        data-expanded={expanded ? 'true' : 'false'}
        aria-hidden={!expanded}
      >
        <div className="ex-result-card__panel-inner">
          <div className="ex-result-card__list">
            {bots.map(bot => (
              <div key={bot.botId} className="ex-result-card__row">
                <BotOrb
                  botId={bot.botId}
                  name={bot.name}
                  avatarSpec={bot.avatarSpec}
                  lifecycle={bot.lifecycleState}
                  readiness={bot.readinessState}
                  size={22}
                />
                <div className="ex-result-card__row-info">
                  <span className="ex-result-card__row-name">{bot.name}</span>
                  <span className="ex-result-card__row-model">
                    {bot.defaultModelId ? formatModelDisplayName(bot.defaultModelId) : '未连接模型'}
                  </span>
                </div>
                <button
                  type="button"
                  className="ex-result-card__link"
                  tabIndex={expanded ? 0 : -1}
                  onClick={() => onOpenBot(bot.botId)}
                >
                  <span>进入对话</span>
                  <ArrowUpRight size={14} strokeWidth={1.5} aria-hidden="true" className="ex-result-card__link-arrow" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Failed items remain permanently visible outside the collapsible member list */}
      {failures.length > 0 && (
        <div className="ex-result-card__failures" data-batch-failures={failures.length}>
          {failures.map(item => (
            <div key={item.itemId} className="ex-result-card__failure-row">
              <span className="ex-result-card__failure-icon" aria-hidden="true">
                <AlertCircle size={14} strokeWidth={1.5} />
              </span>
              <div className="ex-result-card__row-info">
                <span className="ex-result-card__row-name">{item.name ?? item.itemId}</span>
                <span className="ex-result-card__failure-reason">{item.reason}</span>
              </div>
              {onRetryFailed && failures.length === 1 && (
                <button
                  type="button"
                  className="ex-result-card__retry"
                  disabled={retrying}
                  data-action="retry-failed-items"
                  title="仅重试失败项，不复制已成功 Bot"
                  onClick={() => onRetryFailed(requestId, failedIds)}
                >
                  <RotateCcw
                    size={13}
                    strokeWidth={1.5}
                    aria-hidden="true"
                    className={retrying ? 'ex-result-card__retry-icon--spin' : undefined}
                  />
                  <span>{retrying ? '重试中…' : '重试失败项'}</span>
                </button>
              )}
            </div>
          ))}

          {onRetryFailed && failures.length > 1 && (
            <div className="ex-result-card__failure-foot">
              <span className="ex-meta-text">仅重试失败项，不复制已成功 Bot</span>
              <button
                type="button"
                className="ex-result-card__retry"
                disabled={retrying}
                data-action="retry-failed-items"
                title="仅重试失败项，不复制已成功 Bot"
                onClick={() => onRetryFailed(requestId, failedIds)}
              >
                <RotateCcw
                  size={13}
                  strokeWidth={1.5}
                  aria-hidden="true"
                  className={retrying ? 'ex-result-card__retry-icon--spin' : undefined}
                />
                <span>{retrying ? '重试中…' : `重试 ${failures.length} 项失败`}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
