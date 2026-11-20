import { ChevronRight } from 'lucide-react'
import { BotOrb } from '../orb/bot-orb.tsx'
import { WorkerOrb } from '../orb/worker-orb.tsx'
import type { ActiveBranchView } from './branch-view-models.ts'
import type { InlineDelegationItem } from './center-stream-model.ts'

export function DelegationRow({
  item,
  onSelectBranchView,
  onSelectBot,
}: {
  readonly item: InlineDelegationItem
  readonly onSelectBranchView?: ((view: ActiveBranchView) => void) | undefined
  readonly onSelectBot?: ((botId: string) => void) | undefined
}) {
  const handleActivate = () => {
    if (item.kind === 'bot' && item.targetBot && onSelectBot) {
      onSelectBot(item.targetBot.botId)
      return
    }
    onSelectBranchView?.(item.targetView)
  }

  return (
    <div className="ex-delegation-wrap" data-delegation-id={item.workItemId} data-delegation-kind={item.kind}>
      <button
        type="button"
        className="ex-delegation"
        onClick={handleActivate}
        aria-label={`${item.title}，状态：${item.statusLabel}`}
      >
        <span className="ex-delegation__orb" aria-hidden="true">
          {item.kind === 'bot' && item.targetBot ? (
            <BotOrb
              botId={item.targetBot.botId}
              name={item.targetBot.name}
              avatarSpec={item.targetBot.avatarSpec}
              lifecycle={item.targetBot.lifecycleState}
              readiness={item.targetBot.readinessState}
              size={22}
              decorative
            />
          ) : (
            <WorkerOrb
              {...(item.callerBot ? { callerAvatarSpec: item.callerBot.avatarSpec } : {})}
              running={item.status === 'running'}
              size={20}
              decorative
            />
          )}
        </span>

        <span className="ex-delegation__text">
          <span className="ex-delegation__title">{item.title}</span>
          <span className={`ex-delegation__status ex-delegation__status--${item.statusTone}`}>
            {item.kind === 'bot' && item.targetBot ? `${item.targetBot.name} · ` : ''}
            {item.statusLabel}
          </span>
        </span>

        <span className="ex-delegation__tail">
          <span className="ex-delegation__dur ex-tabular">{item.durationLabel}</span>
          <ChevronRight size={14} strokeWidth={1.5} className="ex-delegation__chevron" aria-hidden="true" />
        </span>
      </button>
    </div>
  )
}
