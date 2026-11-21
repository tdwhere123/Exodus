import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { AlertCircle, Folder, GitBranch, Upload } from 'lucide-react'
import type {
  BotRecord,
  DataSource,
  ExodusHostPort,
  MemorySurfacePort,
  QuoteRef,
} from '@exodus/protocol'
import type { ActiveBranchView } from './branch-view-models.ts'
import type { ComposerRunStripState } from './center-stream-model.ts'
import type { ContextUsageTarget } from './composer-context-popover.tsx'
import {
  ComposerAttachmentTray,
  ComposerInsertMenu,
  type ComposerAttachment,
  type WorkspaceFileCandidate,
} from './composer-attachments.tsx'
import {
  ComposerControlStrip,
  normalizeComposerEffort,
  type ComposerEffort,
  type ComposerModelOption,
} from './composer-controls.tsx'
import { ComposerRunStrip } from './composer-run-strip.tsx'
import { appendPlainQuoteText } from './composer-quote-chips.tsx'
import { formatModelDisplayName } from './model-label.ts'
import { quoteAttachmentId, useQuoteSink } from './quote-sink.tsx'
import { isQuoteAudienceDenied } from './session-send-controller.ts'
import { useWorkspaceFileCandidates } from './use-workspace-ide.ts'

export { normalizeComposerEffort, type ComposerEffort, type ComposerModelOption }

export interface ComposerSubmitPayload {
  readonly text: string
  readonly fileRefs: readonly { readonly path: string }[]
  readonly mentionedBotIds: readonly string[]
  readonly quoteRefs: readonly QuoteRef[]
}

export type ComposerProps = {
  readonly mode: 'bot' | 'room'
  readonly value: string
  readonly placeholder: string
  readonly ariaLabel: string
  readonly disabled?: boolean | undefined
  readonly sending?: boolean | undefined
  readonly sessionRunning?: boolean | undefined
  readonly error?: string | null | undefined
  readonly modelValue?: string | null | undefined
  readonly modelDisplayName?: string | null | undefined
  readonly modelOptions?: readonly ComposerModelOption[] | undefined
  readonly effort?: ComposerEffort | null | undefined
  readonly effortChoices?: readonly string[] | undefined
  readonly roomCoordinatorLabel?: string | undefined
  readonly forkExecutionMode?: 'override' | 'frozen-readonly' | undefined
  readonly frozenExecutionSummary?: string | undefined
  readonly cwd?: string | null | undefined
  readonly gitBranch?: string | null | undefined
  readonly dataSource?: DataSource | undefined
  readonly hostPort?: ExodusHostPort | undefined
  readonly memoryPort?: MemorySurfacePort | undefined
  readonly contextRefreshKey?: string | number | null | undefined
  readonly contextTarget?: ContextUsageTarget | undefined
  readonly runStripState?: ComposerRunStripState | null | undefined
  readonly queueStripNode?: ReactNode
  readonly workspaceFiles?: readonly WorkspaceFileCandidate[] | undefined
  readonly mentionBots?: readonly BotRecord[] | undefined
  readonly initialAttachments?: readonly ComposerAttachment[] | undefined
  readonly mockImageDataUrl?: string | undefined
  readonly onChange: (value: string) => void
  readonly onSubmit: (payload: ComposerSubmitPayload) => void | Promise<boolean>
  readonly onSteer?: ((text: string) => void) | undefined
  readonly onStop?: (() => void) | undefined
  readonly onOpenRunDetails?: ((view: Extract<ActiveBranchView, { kind: 'worker' }>) => void) | undefined
  readonly onModelChange?: ((modelSpec: string) => void) | undefined
  readonly onEffortChange?: ((effort: ComposerEffort) => void) | undefined
}

const MAX_TEXTAREA_HEIGHT = 200
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

function formatDisplayCwd(cwd: string | null | undefined): string {
  if (!cwd) return '未选择目录'
  return cwd.replace(/^\/home\/[^/]+/, '~')
}

export function Composer({
  mode,
  value,
  placeholder,
  ariaLabel,
  disabled = false,
  sending = false,
  sessionRunning = false,
  error = null,
  modelValue = null,
  modelDisplayName,
  modelOptions,
  effort = null,
  effortChoices = [],
  roomCoordinatorLabel,
  forkExecutionMode,
  frozenExecutionSummary,
  cwd = null,
  gitBranch = null,
  dataSource = 'live',
  hostPort,
  memoryPort,
  contextRefreshKey = null,
  contextTarget = { kind: 'none' },
  runStripState = null,
  queueStripNode,
  workspaceFiles = [],
  mentionBots = [],
  initialAttachments = [],
  mockImageDataUrl,
  onChange,
  onSubmit,
  onSteer,
  onStop,
  onOpenRunDetails,
  onModelChange,
  onEffortChange,
}: ComposerProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const composingRef = useRef(false)
  const dragDepthRef = useRef(0)
  const quoteSink = useQuoteSink()
  const sentQuotes = useRef<readonly QuoteRef[]>([])

  const [attachments, setAttachments] = useState<readonly ComposerAttachment[]>(() => initialAttachments)
  const draftAttachments: readonly ComposerAttachment[] = [
    ...attachments,
    ...(quoteSink?.quoteRefs.map(quote => ({ kind: 'quote' as const, id: quoteAttachmentId(quote), quote })) ?? []),
  ]
  const [activeMenu, setActiveMenu] = useState<'attach' | 'mention' | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const { files: resolvedWorkspaceFiles, loading: workspaceFilesLoading } = useWorkspaceFileCandidates({
    dataSource,
    cwd,
    contextTarget,
    fallbackFiles: workspaceFiles,
    active: activeMenu !== null,
  })
  const mentionedBotIds = useMemo(() => attachments.flatMap(att => att.kind === 'bot' ? [att.bot.botId] : []), [attachments])
  const resolvedContextTarget = contextTarget.kind === 'room' ? { ...contextTarget, mentionedBotIds } : contextTarget
  const recipientNames = useMemo(() => new Map(mentionBots.map(bot => [bot.botId, bot.name])), [mentionBots])

  const removeAttachment = (id: string) => {
    quoteSink?.setQuoteRefs(current => current.filter(quote => quoteAttachmentId(quote) !== id))
    setAttachments(current => current.filter(attachment => attachment.id !== id))
    setLocalError(null)
  }

  const hasDraft = value.trim().length > 0
  const hasUnwiredImage = attachments.some(att => att.kind === 'image')
  const isRunning = sending || sessionRunning
  const canSend = !disabled && hasDraft && (!sending || sessionRunning)
  const canStopPrimary = isRunning && !hasDraft && Boolean(onStop)

  const resolvedModelOptions = useMemo(() => {
    const list: { value: string; label: string; disabled?: boolean }[] = []
    if (modelOptions) {
      for (const opt of modelOptions) {
        if (!list.some(item => item.value === opt.value)) {
          list.push({ value: opt.value, label: opt.label })
        }
      }
    }
    if (modelValue && !list.some(item => item.value === modelValue)) {
      list.unshift({ value: modelValue, label: modelDisplayName ?? formatModelDisplayName(modelValue) })
    }
    if (list.length === 0) {
      list.push({ value: '__unconfigured__', label: '未配置模型', disabled: true })
    }
    return list
  }, [modelOptions, modelValue, modelDisplayName])

  const shownModel = modelDisplayName
    ?? resolvedModelOptions.find(opt => opt.value === modelValue)?.label
    ?? (modelValue ? formatModelDisplayName(modelValue) : '未配置模型')

  const syncTextareaHeight = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const nextHeight = Math.min(Math.max(el.scrollHeight, 44), MAX_TEXTAREA_HEIGHT)
    el.style.height = `${nextHeight}px`
    el.style.overflowY = el.scrollHeight > MAX_TEXTAREA_HEIGHT ? 'auto' : 'hidden'
  }, [])

  useIsomorphicLayoutEffect(syncTextareaHeight, [value, syncTextareaHeight])

  // Width-only ResizeObserver for textarea auto-grow so height writes never loop.
  useIsomorphicLayoutEffect(() => {
    const el = textareaRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let lastWidth = -1
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || entry.contentRect.width === lastWidth) return
      lastWidth = entry.contentRect.width
      syncTextareaHeight()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [syncTextareaHeight])

  // Publish exact floating wrapper height to .ex-center__stage (--ex-composer-h).
  useIsomorphicLayoutEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const stage = wrap.closest<HTMLElement>('.ex-center__stage')
    if (!stage) return

    const publishHeight = () => {
      const scroller = stage.querySelector<HTMLElement>('.ex-center__scroll')
      const wasPinned = scroller
        ? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 24
        : false
      const h = Math.ceil(wrap.getBoundingClientRect().height)
      if (h > 0) stage.style.setProperty('--ex-composer-h', `${h}px`)
      if (scroller && wasPinned) {
        scroller.scrollTop = scroller.scrollHeight
      }
    }
    publishHeight()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(publishHeight)
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [])

  const submitPayload = async () => {
    if (!canSend) return
    if (hasUnwiredImage) {
      setLocalError('当前协议暂未接入图片附件传输（mock_unwired），请先移除模拟图片缩略图后再发送。')
      return
    }
    setLocalError(null)
    const fileRefs = attachments
      .filter((att): att is Extract<ComposerAttachment, { kind: 'file' }> => att.kind === 'file')
      .map(att => ({ path: att.path }))
    const quoteRefs = draftAttachments.flatMap(att => att.kind === 'quote' ? [att.quote] : [])
    sentQuotes.current = quoteRefs
    if (await onSubmit({ text: appendPlainQuoteText(value, quoteRefs), fileRefs, mentionedBotIds, quoteRefs })) {
      setAttachments(current => current.filter(item => !attachments.includes(item)))
      quoteSink?.setQuoteRefs(current => current.filter(quote => !quoteRefs.includes(quote)))
    }
  }

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submitPayload()
  }

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Protect CJK IME candidate confirmation across all engines (composition ref + isComposing + keyCode 229).
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    const lastAttachment = draftAttachments.at(-1)
    if (event.key === 'Backspace' && event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0 && lastAttachment) {
      event.preventDefault()
      removeAttachment(lastAttachment.id)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault()
      void submitPayload()
    }
  }

  const handleAddFile = useCallback((file: WorkspaceFileCandidate) => {
    setLocalError(null)
    setAttachments(prev => (
      prev.some(att => att.kind === 'file' && att.path === file.path)
        ? prev
        : [...prev, { kind: 'file', id: `file:${file.path}`, path: file.path, name: file.name, dir: file.dir }]
    ))
  }, [])

  const handleAddBot = useCallback((bot: BotRecord) => {
    setLocalError(null)
    setAttachments(prev => (
      prev.some(att => att.kind === 'bot' && att.bot.botId === bot.botId)
        ? prev
        : [...prev, { kind: 'bot', id: `bot:${bot.botId}`, bot }]
    ))
  }, [])

  const handleAddMockImage = useCallback(() => {
    if (!mockImageDataUrl) return
    setAttachments(prev => [
      ...prev,
      { kind: 'image', id: `img:${Date.now()}`, name: 'glass-ref.svg', dataUrl: mockImageDataUrl, mockUnwired: true },
    ])
  }, [mockImageDataUrl])

  const handleDragEnter = (event: DragEvent<HTMLFormElement>) => {
    if (disabled) return
    event.preventDefault()
    dragDepthRef.current += 1
    setDragOver(true)
  }

  const handleDragLeave = (event: DragEvent<HTMLFormElement>) => {
    if (disabled) return
    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragOver(false)
  }

  const handleDrop = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault()
    dragDepthRef.current = 0
    setDragOver(false)
    if (disabled) return
    const dropped = Array.from(event.dataTransfer?.files ?? [])
    if (dropped.length === 0) return
    const nonImages = dropped.filter(f => !f.type.startsWith('image/'))
    const images = dropped.filter(f => f.type.startsWith('image/'))
    for (const f of nonImages) {
      handleAddFile({ path: f.name, name: f.name, dir: '拖入引用' })
    }
    if (images.length > 0) {
      setLocalError('当前协议暂未接入本地图片上传，请通过「+」引用工作区文件。')
    }
  }

  const quoteDenied = error !== null && isQuoteAudienceDenied(error)
  const deniedQuotes = quoteDenied ? draftAttachments.flatMap(att =>
    att.kind === 'quote' && sentQuotes.current.includes(att.quote) ? [att.quote] : []) : []
  const combinedError = localError ?? (quoteDenied
    ? deniedQuotes.length > 0 ? '收件人无权查看这次引用。' : null
    : error)

  const visibleRunStrip = runStripState && (
    runStripState.kind === 'waiting_approval'
    || runStripState.kind === 'running_worker'
    || (runStripState.kind === 'active_turn' && hasDraft && !canStopPrimary)
  ) ? runStripState : null

  return (
    <div ref={wrapRef} className="ex-composer-wrap" data-composer-floating="true">
      {queueStripNode}

      <ComposerRunStrip
        state={visibleRunStrip}
        showStopButton={!canStopPrimary}
        onOpenDetails={onOpenRunDetails}
        onStopSession={onStop}
      />

      <form
        className="ex-composer"
        data-mode={mode}
        data-disabled={disabled ? 'true' : 'false'}
        data-sending={sending ? 'true' : 'false'}
        data-drag-over={dragOver ? 'true' : 'false'}
        onClick={event => {
          if (!disabled && event.target === event.currentTarget) textareaRef.current?.focus()
        }}
        onDragEnter={handleDragEnter}
        onDragOver={event => { if (!disabled) event.preventDefault() }}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onSubmit={handleFormSubmit}
      >
        {dragOver && (
          <div className="ex-composer__drop-overlay" aria-live="polite">
            <span className="ex-composer__drop-inner">
              <Upload size={15} strokeWidth={1.5} aria-hidden="true" />
              <span>松开以添加引用或文件</span>
            </span>
          </div>
        )}

        <ComposerAttachmentTray
          attachments={draftAttachments}
          onRemove={removeAttachment}
        />

        <textarea
          ref={textareaRef}
          rows={1}
          className="ex-composer__textarea"
          value={value}
          disabled={disabled}
          onCompositionStart={() => { composingRef.current = true }}
          onCompositionEnd={() => { composingRef.current = false }}
          onChange={event => { setLocalError(null); onChange(event.target.value) }}
          onKeyDown={handleTextareaKeyDown}
          placeholder={placeholder}
          aria-label={ariaLabel}
        />

        {combinedError && (
          <div className="ex-composer__error" role="alert">
            <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="ex-meta-text ex-composer__error-text">{combinedError}</span>
            {deniedQuotes.length > 0 && (
              <button type="button" className="ex-quote-recovery" onClick={() => {
                quoteSink?.setQuoteRefs(current => current.filter(quote => !deniedQuotes.includes(quote)))
                setAttachments(current => current.filter(att => att.kind !== 'quote' || !deniedQuotes.includes(att.quote)))
                onChange(appendPlainQuoteText(value, deniedQuotes))
                textareaRef.current?.focus()
              }}>移除引用并保留纯文本</button>
            )}
          </div>
        )}

        <div className="ex-composer__bar-anchor">
          {activeMenu && !disabled && (
            <ComposerInsertMenu
              kind={activeMenu}
              dataSource={dataSource}
              files={resolvedWorkspaceFiles}
              filesLoading={workspaceFilesLoading}
              bots={mentionBots}
              onPickFile={handleAddFile}
              onPickBot={handleAddBot}
              onPickMockImage={mockImageDataUrl ? handleAddMockImage : undefined}
              onClose={() => setActiveMenu(null)}
            />
          )}

          <ComposerControlStrip
            mode={mode}
            disabled={disabled}
            sending={sending}
            sessionRunning={sessionRunning}
            hasDraft={hasDraft}
            canSend={canSend}
            canStopPrimary={canStopPrimary}
            modelValue={modelValue}
            modelShown={shownModel}
            modelOptions={resolvedModelOptions}
            effort={effort}
            effortChoices={effortChoices}
            roomCoordinatorLabel={roomCoordinatorLabel}
            forkExecutionMode={forkExecutionMode}
            frozenExecutionSummary={frozenExecutionSummary}
            contextTarget={resolvedContextTarget}
            hostPort={hostPort}
            memoryPort={memoryPort}
            contextRefreshKey={JSON.stringify([contextRefreshKey, sending, sessionRunning])}
            recipientNames={recipientNames}
            activeMenu={activeMenu}
            onToggleMenu={kind => setActiveMenu(prev => (prev === kind ? null : kind))}
            onModelChange={onModelChange}
            onEffortChange={onEffortChange}
            onSteer={onSteer && hasDraft && !draftAttachments.some(att => att.kind === 'quote') ? () => { onSteer(value) } : undefined}
            onStop={onStop}
          />
        </div>
      </form>

      <div className="ex-composer-cwd" data-composer-cwd="true">
        <span className="ex-composer-cwd__item" title={cwd ?? '未选择工作目录'}>
          <Folder size={13} strokeWidth={1.5} aria-hidden="true" />
          <span className="ex-composer-cwd__path">{formatDisplayCwd(cwd)}</span>
        </span>
        {gitBranch && (
          <span className="ex-composer-cwd__item ex-composer-cwd__branch" title={`当前分支：${gitBranch}`}>
            <GitBranch size={13} strokeWidth={1.5} aria-hidden="true" />
            <span>{gitBranch}</span>
          </span>
        )}
      </div>
    </div>
  )
}
