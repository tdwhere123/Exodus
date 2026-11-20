import { useCallback, useEffect, useRef, useState } from 'react'
import { Ban, Square, XCircle } from 'lucide-react'
import type { RoomDeliveryChipView } from './room-delivery-model.ts'

export interface RoomDeliveryRowProps {
  readonly roomMessageId: string
  readonly chips: readonly RoomDeliveryChipView[]
  readonly claimedDeliveryIds: ReadonlySet<string>
  readonly busyDeliveryId: string | null
  readonly feedback: string | null
  readonly onCancelDelivery: (roomMessageId: string, deliveryId: string | null) => Promise<void>
  readonly onStopMember: (chip: RoomDeliveryChipView) => Promise<void>
}

export function RoomDeliveryRow({
  roomMessageId,
  chips,
  claimedDeliveryIds,
  busyDeliveryId,
  feedback,
  onCancelDelivery,
  onStopMember,
}: RoomDeliveryRowProps) {
  const [openDeliveryId, setOpenDeliveryId] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const chipRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const closePopover = useCallback((restoreFocusId: string | null) => {
    setOpenDeliveryId(null)
    if (restoreFocusId) {
      chipRefs.current[restoreFocusId]?.focus()
    }
  }, [])

  useEffect(() => {
    if (!openDeliveryId) return
    const currentId = openDeliveryId
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        closePopover(null)
      }
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closePopover(currentId)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [openDeliveryId, closePopover])

  if (chips.length === 0) return null

  const activeChip = openDeliveryId ? chips.find(c => c.deliveryId === openDeliveryId) ?? null : null
  const hasAnyCancellable = chips.some(c => c.canCancel && !claimedDeliveryIds.has(c.deliveryId))

  return (
    <div
      ref={containerRef}
      className="ex-room-deliveries"
      data-room-deliveries={roomMessageId}
    >
      <div className="ex-room-deliveries__chips" role="group" aria-label="成员投递状态">
        {chips.map(chip => {
          const isClaimed = claimedDeliveryIds.has(chip.deliveryId)
          const isOpen = openDeliveryId === chip.deliveryId
          const displayLabel = isClaimed ? '已开始处理' : chip.label
          return (
            <button
              key={chip.deliveryId}
              ref={el => { chipRefs.current[chip.deliveryId] = el }}
              type="button"
              className={`ex-delivery-chip ex-delivery-chip--${chip.visualKind}`}
              data-delivery-id={chip.deliveryId}
              data-delivery-state={chip.deliveryState}
              data-recipient-bot-id={chip.recipientBotId}
              aria-expanded={isOpen}
              aria-haspopup="dialog"
              onClick={() => setOpenDeliveryId(prev => (prev === chip.deliveryId ? null : chip.deliveryId))}
            >
              <span className="ex-delivery-chip__name">{chip.recipientName}</span>
              <span className="ex-delivery-chip__sep" aria-hidden="true">·</span>
              <span className="ex-delivery-chip__state">{displayLabel}</span>
            </button>
          )
        })}
      </div>

      {activeChip && (
        <div
          className="ex-delivery-popover"
          role="dialog"
          aria-label={`${activeChip.recipientName} 投递控制`}
          data-delivery-popover={activeChip.deliveryId}
        >
          <div className="ex-delivery-popover__head">
            <span className="ex-delivery-popover__title">{activeChip.recipientName}</span>
            <span className="ex-delivery-popover__state">
              {claimedDeliveryIds.has(activeChip.deliveryId) ? '已开始处理' : activeChip.label}
            </span>
          </div>

          <div className="ex-delivery-popover__actions">
            {activeChip.canCancel && !claimedDeliveryIds.has(activeChip.deliveryId) && (
              <button
                type="button"
                className="ex-delivery-popover__btn"
                data-action="cancel-delivery"
                disabled={busyDeliveryId === activeChip.deliveryId}
                onClick={() => {
                  void onCancelDelivery(activeChip.roomMessageId, activeChip.deliveryId)
                }}
              >
                <Ban size={13} strokeWidth={1.5} aria-hidden="true" />
                <span>取消此投递</span>
              </button>
            )}

            {hasAnyCancellable && (
              <button
                type="button"
                className="ex-delivery-popover__btn"
                data-action="cancel-pending-deliveries"
                disabled={busyDeliveryId !== null}
                onClick={() => {
                  void onCancelDelivery(activeChip.roomMessageId, null)
                }}
              >
                <XCircle size={13} strokeWidth={1.5} aria-hidden="true" />
                <span>取消所有尚未处理的发送</span>
              </button>
            )}

            {activeChip.canStop && (
              <button
                type="button"
                className="ex-delivery-popover__btn ex-delivery-popover__btn--stop"
                data-action="stop-room-member"
                disabled={busyDeliveryId === activeChip.deliveryId}
                onClick={() => {
                  void onStopMember(activeChip)
                }}
              >
                <Square size={12} strokeWidth={1.5} aria-hidden="true" />
                <span>停止 {activeChip.recipientName}</span>
              </button>
            )}

            {!activeChip.canCancel && !activeChip.canStop && !hasAnyCancellable && (
              <span className="ex-delivery-popover__note">该投递已处于终态，无需额外控制。</span>
            )}
          </div>

          {feedback && (
            <p className="ex-delivery-popover__feedback" role="status">{feedback}</p>
          )}
        </div>
      )}
    </div>
  )
}
