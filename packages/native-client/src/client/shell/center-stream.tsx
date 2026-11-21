import { useCallback, useState, type ReactNode } from 'react'
import { Check, Copy, GitBranch } from 'lucide-react'
import { botId, type BotId, type BotRecord, type RichUiScopeRef, type RoomMessage } from '@exodus/protocol'
import { CreationResultCard } from '../onboarding/creation-result-card.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import { resolveAvatarSpec } from '../orb/orb-palette.ts'
import { AssistantBody, ProseParagraphs } from '../rich-ui/assistant-body.tsx'
import type { ActiveBranchView } from './branch-view-models.ts'
import {
  formatTimeOfDay,
  formatTurnTimestamp,
  shouldShowTimestampDivider,
  type BatchCardState,
  type ChatMessageView,
  type InlineDelegationItem,
} from './center-stream-model.ts'
import { DelegationRow } from './delegation-row.tsx'
import { messageQuoteAttrs } from './quote-anchor-attrs.ts'
import { TurnProcessRow } from './turn-process-row.tsx'

function BotHoverActions({
  messageId,
  text,
  createdAt,
  onForkFromTurn,
}: {
  readonly messageId: string
  readonly text: string
  readonly createdAt: number
  readonly onForkFromTurn?: ((messageId: string) => void) | undefined
}) {
  const [copied, setCopied] = useState(false)

  const handleCopy = useCallback(() => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => undefined)
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }, [text])

  return (
    <div className="ex-msg-actions" data-msg-actions="true">
      <button
        type="button"
        className="ex-msg-actions__btn"
        aria-label={copied ? '已复制回复内容' : '复制回复内容'}
        title={copied ? '已复制' : '复制'}
        onClick={handleCopy}
      >
        {copied ? <Check size={14} strokeWidth={1.5} aria-hidden="true" /> : <Copy size={14} strokeWidth={1.5} aria-hidden="true" />}
      </button>
      {onForkFromTurn && (
        <button
          type="button"
          className="ex-msg-actions__btn"
          aria-label="从此回合分叉"
          title="从此回合分叉"
          data-action="fork-turn"
          onClick={() => onForkFromTurn(messageId)}
        >
          <GitBranch size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      )}
      <span className="ex-msg-actions__time ex-tabular">{formatTimeOfDay(createdAt)}</span>
    </div>
  )
}

export function BotChatStream({
  messages,
  richUiScope,
  authorBotId,
  thinkingBotName = null,
  batchCards = [],
  delegationsByMessage = {},
  turnIdPrefix = 'chat',
  onSelectBot,
  onSelectBranchView,
  onRetryBatchFailed,
  onForkFromTurn,
}: {
  readonly messages: readonly ChatMessageView[]
  readonly richUiScope: RichUiScopeRef | null
  readonly authorBotId?: BotId | undefined
  readonly thinkingBotName?: string | null | undefined
  readonly batchCards?: readonly BatchCardState[] | undefined
  readonly delegationsByMessage?: Readonly<Record<string, readonly InlineDelegationItem[]>> | undefined
  readonly turnIdPrefix?: string | undefined
  readonly onSelectBot?: ((botId: string) => void) | undefined
  readonly onSelectBranchView?: ((view: ActiveBranchView) => void) | undefined
  readonly onRetryBatchFailed?: ((requestId: string, failedIds: readonly string[]) => void) | undefined
  readonly onForkFromTurn?: ((messageId: string) => void) | undefined
}) {
  const referenceMs = messages[messages.length - 1]?.createdAt ?? Date.now()

  return (
    <>
      {messages.map((msg, idx) => {
        const prev = idx > 0 ? (messages[idx - 1] ?? null) : null
        const showTime = shouldShowTimestampDivider(prev ? prev.createdAt : null, msg.createdAt)
        const turnId = `${turnIdPrefix}:${msg.id}`
        const delegations = delegationsByMessage[msg.id] ?? []

        return (
          <div key={msg.id} className="ex-stream-entry">
            {showTime && (
              <div className="ex-stream-time ex-tabular" role="separator" aria-label={formatTurnTimestamp(msg.createdAt, referenceMs)}>
                {formatTurnTimestamp(msg.createdAt, referenceMs)}
              </div>
            )}

            {msg.role === 'user' ? (
              <div className="ex-msg-turn" data-turn-id={turnId}>
                <div className="ex-msg-user" {...messageQuoteAttrs(richUiScope, msg.id)}>
                  <ProseParagraphs text={msg.text} />
                </div>
              </div>
            ) : (
              <div className="ex-msg-turn" data-turn-id={turnId}>
                <div
                  className="ex-msg-bot ex-msg-bot--frameless"
                  data-streaming={msg.streaming ? 'true' : undefined}
                >
                  {msg.process && <TurnProcessRow process={msg.process} />}
                  <div className="ex-msg-bot__body" {...messageQuoteAttrs(richUiScope, msg.id)}>
                    <AssistantBody
                      scope={richUiScope}
                      messageId={msg.id}
                      text={msg.text}
                      final={!msg.streaming}
                      authorBotId={authorBotId}
                    />
                  </div>
                  {delegations.length > 0 && (
                    <div className="ex-msg-bot__delegations">
                      {delegations.map(item => (
                        <DelegationRow
                          key={item.workItemId}
                          item={item}
                          onSelectBranchView={onSelectBranchView}
                          onSelectBot={onSelectBot}
                        />
                      ))}
                    </div>
                  )}
                  {!msg.streaming && (
                    <BotHoverActions
                      messageId={msg.id}
                      text={msg.text}
                      createdAt={msg.createdAt}
                      onForkFromTurn={onForkFromTurn}
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        )
      })}

      {thinkingBotName && (
        <div className="ex-stream-thinking" data-stream-thinking="true" role="status" aria-live="polite">
          <span className="ex-stream-thinking__dot" aria-hidden="true" />
          <span>{thinkingBotName} 正在思考…</span>
        </div>
      )}

      {batchCards.map(card => (
        <div
          key={card.requestId}
          className="ex-msg-turn ex-msg-bot__attachment"
          data-turn-id={`batch:${card.requestId}`}
        >
          <CreationResultCard
            requestId={card.requestId}
            bots={card.bots}
            failures={card.failures}
            onOpenBot={botId => onSelectBot?.(botId)}
            onRetryFailed={onRetryBatchFailed}
          />
        </div>
      ))}
    </>
  )
}

export function RoomChatStream({
  messages,
  richUiScope,
  botMap,
  delegationsByMessage = {},
  renderMessageDeliveries,
  onSelectBot,
  onSelectBranchView,
}: {
  readonly messages: readonly RoomMessage[]
  readonly richUiScope: Extract<RichUiScopeRef, { kind: 'room' }>
  readonly botMap: ReadonlyMap<string, BotRecord>
  readonly delegationsByMessage?: Readonly<Record<string, readonly InlineDelegationItem[]>> | undefined
  readonly renderMessageDeliveries?: ((message: RoomMessage) => ReactNode) | undefined
  readonly onSelectBot?: ((botId: string) => void) | undefined
  readonly onSelectBranchView?: ((view: ActiveBranchView) => void) | undefined
}) {
  const referenceMs = messages[messages.length - 1]?.createdAt ?? Date.now()

  return (
    <>
      {messages.map((msg, idx) => {
        const prev = idx > 0 ? (messages[idx - 1] ?? null) : null
        const showTime = shouldShowTimestampDivider(prev ? prev.createdAt : null, msg.createdAt)
        const turnId = `room:${msg.roomMessageId}`
        const seqTitle = `seq ${msg.seq}`

        if (msg.authorKind === 'user') {
          return (
            <div key={msg.roomMessageId} className="ex-stream-entry">
              {showTime && (
                <div className="ex-stream-time ex-tabular" role="separator">
                  {formatTurnTimestamp(msg.createdAt, referenceMs)}
                </div>
              )}
              <div className="ex-msg-turn" data-turn-id={turnId} data-seq={msg.seq} title={seqTitle}>
                <div className="ex-msg-user" {...messageQuoteAttrs(richUiScope, msg.roomMessageId)}>
                  <ProseParagraphs text={msg.body} />
                </div>
                {renderMessageDeliveries?.(msg)}
              </div>
            </div>
          )
        }

        const isDeleted = msg.authorKind === 'deleted_bot_tombstone'
        const sameSpeaker = !showTime && prev !== null
          && prev.authorKind === msg.authorKind
          && prev.authorId === msg.authorId
        const author = isDeleted ? undefined : botMap.get(msg.authorId)
        const speakerAvatar = !isDeleted && author ? resolveAvatarSpec(author.avatarSpec) : null
        const speakerColor = speakerAvatar?.kind === 'orb' ? { color: speakerAvatar.spec.ink } : undefined
        const delegations = delegationsByMessage[msg.roomMessageId] ?? []

        return (
          <div key={msg.roomMessageId} className="ex-stream-entry">
            {showTime && (
              <div className="ex-stream-time ex-tabular" role="separator">
                {formatTurnTimestamp(msg.createdAt, referenceMs)}
              </div>
            )}
            <div
              className={sameSpeaker ? 'ex-msg-turn ex-msg-turn--same-speaker' : 'ex-msg-turn'}
              data-turn-id={turnId}
              data-seq={msg.seq}
              title={seqTitle}
            >
              <div className="ex-msg-bot ex-msg-bot--room">
                {!sameSpeaker && (
                  <div className="ex-msg-room__speaker-row">
                    <BotOrb
                      botId={msg.authorId}
                      name={isDeleted ? '已删除' : (author?.name ?? msg.authorId)}
                      avatarSpec={author?.avatarSpec}
                      lifecycle={isDeleted ? 'deleted_tombstone' : (author?.lifecycleState ?? 'active')}
                      readiness={author?.readinessState ?? 'ready'}
                      size={28}
                    />
                    <span
                      className={
                        isDeleted
                          ? 'ex-msg-room__speaker ex-msg-room__speaker--tombstone'
                          : 'ex-msg-room__speaker'
                      }
                      style={speakerColor}
                    >
                      {isDeleted ? '已删除' : (author?.name ?? msg.authorId)}
                    </span>
                  </div>
                )}

                <div className="ex-msg-bot__body" {...messageQuoteAttrs(richUiScope, msg.roomMessageId)}>
                  <AssistantBody scope={richUiScope} messageId={msg.roomMessageId} text={msg.body}
                    final={msg.finalityState !== 'streaming'} authorBotId={isDeleted ? undefined : botId(msg.authorId)}
                  />
                </div>

                {delegations.length > 0 && (
                  <div className="ex-msg-bot__delegations">
                    {delegations.map(item => (
                      <DelegationRow
                        key={item.workItemId}
                        item={item}
                        onSelectBranchView={onSelectBranchView}
                        onSelectBot={onSelectBot}
                      />
                    ))}
                  </div>
                )}

                <BotHoverActions
                  messageId={msg.roomMessageId}
                  text={msg.body}
                  createdAt={msg.createdAt}
                />
              </div>
            </div>
          </div>
        )
      })}
    </>
  )
}
