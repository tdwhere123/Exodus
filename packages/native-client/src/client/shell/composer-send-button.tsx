import { ArrowUp, CornerDownRight } from 'lucide-react'

export interface ComposerSendButtonProps {
  readonly mode: 'bot' | 'room'
  readonly canSend: boolean
  readonly canStopPrimary: boolean
  readonly sending: boolean
  readonly sessionRunning: boolean
  readonly hasDraft: boolean
  readonly onSteer?: (() => void) | undefined
  readonly onStop?: (() => void) | undefined
}

export function ComposerSendButton({
  mode,
  canSend,
  canStopPrimary,
  sending,
  sessionRunning,
  hasDraft,
  onSteer,
  onStop,
}: ComposerSendButtonProps) {
  const isQueueing = mode === 'bot' && (sending || sessionRunning) && canSend
  const showSteer = mode === 'bot' && sessionRunning && hasDraft && canSend && Boolean(onSteer)
  const showInlineStop = mode === 'bot' && sessionRunning && hasDraft && Boolean(onStop)
  const morphState: 'idle' | 'ready' | 'running' = canStopPrimary ? 'running' : canSend ? 'ready' : 'idle'

  return (
    <div className="ex-send-cluster">
      {showSteer && (
        <button
          type="button"
          className="ex-steer-btn"
          data-action="steer-send"
          title="在当前回合的下一个安全步骤补充指令（不更改模型或目录）"
          onClick={onSteer}
        >
          <CornerDownRight size={12} strokeWidth={1.5} aria-hidden="true" />
          <span>补充指令</span>
        </button>
      )}

      {showInlineStop && (
        <button
          type="button"
          className="ex-stop-inline-btn"
          data-action="stop-turn"
          aria-label="停止当前回复"
          title="停止当前回复（保留等待队列）"
          onClick={onStop}
        >
          <span className="ex-send-btn__stop-mark" aria-hidden="true" />
        </button>
      )}

      <button
        type={canStopPrimary ? 'button' : 'submit'}
        className={sending && !canStopPrimary ? 'ex-send-btn ex-btn-pending-glow' : 'ex-send-btn'}
        disabled={!canStopPrimary && !canSend}
        onClick={canStopPrimary ? onStop : undefined}
        aria-label={canStopPrimary ? '停止' : isQueueing ? '加入队列' : sending ? '正在发送' : '发送消息'}
        title={canStopPrimary ? '停止当前回复（保留等待队列）' : isQueueing ? '加入队列' : sending ? '正在发送' : '发送消息'}
        data-action="send-message"
        data-morph-state={morphState}
        data-sending={sending ? 'true' : 'false'}
        data-stopping={canStopPrimary ? 'true' : 'false'}
        data-ready={canSend ? 'true' : 'false'}
      >
        <span className="ex-send-btn__icon ex-send-btn__icon--send" aria-hidden="true">
          <ArrowUp size={16} strokeWidth={1.5} />
        </span>
        <span className="ex-send-btn__icon ex-send-btn__icon--stop" aria-hidden="true">
          <span className="ex-send-btn__stop-mark" />
        </span>
      </button>
    </div>
  )
}
