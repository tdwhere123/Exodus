import { useEffect, useRef, type CSSProperties } from 'react'
import { FileText, Image as ImageIcon, X } from 'lucide-react'
import type { BotRecord, DataSource, QuoteRef } from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import { resolveAvatarSpec } from '../orb/orb-palette.ts'
import { ComposerQuoteChip } from './composer-quote-chips.tsx'

export type ComposerAttachment =
  | { readonly kind: 'quote', readonly id: string, readonly quote: QuoteRef }
  | {
      readonly kind: 'file'
      readonly id: string
      readonly path: string
      readonly name: string
      readonly dir: string
    }
  | {
      readonly kind: 'bot'
      readonly id: string
      readonly bot: BotRecord
    }
  | {
      readonly kind: 'image'
      readonly id: string
      readonly name: string
      readonly dataUrl: string
      readonly mockUnwired: true
    }

export interface WorkspaceFileCandidate {
  readonly path: string
  readonly name: string
  readonly dir: string
}

export function ComposerAttachmentTray({
  attachments,
  onRemove,
}: {
  readonly attachments: readonly ComposerAttachment[]
  readonly onRemove: (id: string) => void
}) {
  if (attachments.length === 0) return null

  return (
    <div className="ex-composer__tray" role="list" aria-label="已添加的引用与附件" data-composer-tray="true">
      {attachments.map(att => {
        if (att.kind === 'quote') return <ComposerQuoteChip key={att.id} quote={att.quote} onRemove={() => onRemove(att.id)} />
        if (att.kind === 'image') {
          return (
            <div
              key={att.id}
              role="listitem"
              className="ex-att-thumb"
              data-attachment-kind="image"
              data-provenance="mock_unwired"
              title={`${att.name}（模拟图片预览，当前协议尚未支持图片发送）`}
            >
              <img src={att.dataUrl} alt={att.name} className="ex-att-thumb__img" />
              <span className="ex-att-thumb__tag">mock</span>
              <button
                type="button"
                className="ex-att-remove ex-att-remove--thumb"
                aria-label={`移除 ${att.name}`}
                onClick={() => onRemove(att.id)}
              >
                <X size={10} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </div>
          )
        }

        if (att.kind === 'bot') {
          const resolved = resolveAvatarSpec(att.bot.avatarSpec)
          const pillStyle = resolved.kind === 'orb'
            ? ({ color: resolved.spec.ink, backgroundColor: resolved.spec.soft } as CSSProperties)
            : undefined
          return (
            <div
              key={att.id}
              role="listitem"
              className="ex-att-pill ex-att-pill--bot"
              style={pillStyle}
              data-attachment-kind="bot"
            >
              <BotOrb
                botId={att.bot.botId}
                name={att.bot.name}
                avatarSpec={att.bot.avatarSpec}
                lifecycle={att.bot.lifecycleState}
                readiness={att.bot.readinessState}
                size={14}
                decorative
              />
              <span className="ex-att-pill__name">@{att.bot.name}</span>
              <button
                type="button"
                className="ex-att-remove"
                aria-label={`移除 ${att.bot.name}`}
                onClick={() => onRemove(att.id)}
              >
                <X size={10} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </div>
          )
        }

        return (
          <div
            key={att.id}
            role="listitem"
            className="ex-att-pill ex-att-pill--file"
            data-attachment-kind="file"
            title={att.path}
          >
            <FileText size={13} strokeWidth={1.5} className="ex-att-pill__icon" aria-hidden="true" />
            <span className="ex-att-pill__filename ex-mono">{att.name}</span>
            {att.dir && <span className="ex-att-pill__dir">{att.dir}</span>}
            <button
              type="button"
              className="ex-att-remove"
              aria-label={`移除 ${att.name}`}
              onClick={() => onRemove(att.id)}
            >
              <X size={10} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        )
      })}
    </div>
  )
}

export function ComposerInsertMenu({
  kind,
  dataSource,
  files,
  filesLoading = false,
  bots,
  onPickFile,
  onPickBot,
  onPickMockImage,
  onClose,
}: {
  readonly kind: 'attach' | 'mention'
  readonly dataSource: DataSource
  readonly files: readonly WorkspaceFileCandidate[]
  readonly filesLoading?: boolean | undefined
  readonly bots: readonly BotRecord[]
  readonly onPickFile: (file: WorkspaceFileCandidate) => void
  readonly onPickBot: (bot: BotRecord) => void
  readonly onPickMockImage?: (() => void) | undefined
  readonly onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  return (
    <div
      ref={menuRef}
      role="menu"
      className="ex-pick__menu ex-composer-menu ex-morph"
      aria-label={kind === 'attach' ? '添加引用或附件' : '快速引用'}
      data-composer-menu={kind}
    >
      {kind === 'mention' && bots.length > 0 && (
        <>
          <div className="ex-pick__header">提及成员（改变收件人）</div>
          {bots.map(bot => (
            <button
              key={bot.botId}
              type="button"
              role="menuitem"
              className="ex-pick__item"
              onClick={() => { onPickBot(bot); onClose() }}
            >
              <BotOrb
                botId={bot.botId}
                name={bot.name}
                avatarSpec={bot.avatarSpec}
                lifecycle={bot.lifecycleState}
                readiness={bot.readinessState}
                size={16}
                decorative
              />
              <span className="ex-pick__item-label">@{bot.name}</span>
            </button>
          ))}
        </>
      )}

      <div className="ex-pick__header">引用工作区文件</div>
      {filesLoading && files.length === 0 ? (
        <div className="ex-composer-menu__empty">正在读取工作区文件…</div>
      ) : files.length === 0 ? (
        <div className="ex-composer-menu__empty">当前工作区暂无可引用文件</div>
      ) : files.slice(0, 60).map(file => (
        <button
          key={file.path}
          type="button"
          role="menuitem"
          className="ex-pick__item"
          data-composer-file-candidate={file.path}
          onClick={() => { onPickFile(file); onClose() }}
        >
          <FileText size={14} strokeWidth={1.5} className="ex-att-pill__icon" aria-hidden="true" />
          <span className="ex-pick__item-label ex-mono">{file.name}</span>
          {file.dir && <span className="ex-composer-menu__sub">{file.dir}</span>}
        </button>
      ))}

      {kind === 'attach' && dataSource === 'mock_unwired' && onPickMockImage && (
        <>
          <div className="ex-pick__header">预览占位（mock_unwired）</div>
          <button
            type="button"
            role="menuitem"
            className="ex-pick__item"
            data-action="add-mock-image"
            onClick={() => { onPickMockImage(); onClose() }}
          >
            <ImageIcon size={14} strokeWidth={1.5} className="ex-att-pill__icon" aria-hidden="true" />
            <span className="ex-pick__item-label">示例图片缩略图（发送将拦截）</span>
          </button>
        </>
      )}
    </div>
  )
}
