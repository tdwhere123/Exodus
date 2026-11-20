import { useEffect, useState } from 'react'
import { Copy, Quote } from 'lucide-react'
import { RICH_UI_LIMITS, type QuoteRef } from '@exodus/protocol'
import { canReadQuoteSelection, QUOTE_ANCHOR_ATTRS, readQuoteRef } from './quote-anchor-attrs.ts'
import { useQuoteSink } from './quote-sink.tsx'

const sourceSelector = `[${QUOTE_ANCHOR_ATTRS.source}]`

function closestQuoteSource(node: Node): Element | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
  return element?.closest(sourceSelector) ?? null
}

function readSelectedQuote(selection: Selection | null, composing: boolean) {
  if (!canReadQuoteSelection(selection, composing)) return null
  const range = selection.getRangeAt(0)
  const source = closestQuoteSource(range.startContainer)
  if (!source?.isConnected || source !== closestQuoteSource(range.endContainer)) return null
  // Both endpoints can be in a message while the range crosses a nested card.
  if (Array.from(source.querySelectorAll(sourceSelector)).some(nested => range.intersectsNode(nested))) return null
  const text = selection.toString()
  const quote = readQuoteRef(source, text)
  return quote ? { range, source, quote, text } : null
}

type PositionedQuote = {
  readonly source: Element
  readonly quote: QuoteRef
  readonly text: string
  readonly left: number
  readonly top: number
  readonly below: boolean
}

export function SelectionQuoteBar() {
  const sink = useQuoteSink()
  const [selection, setSelection] = useState<PositionedQuote | null>(null)
  const [copyFailed, setCopyFailed] = useState(false)

  useEffect(() => {
    let composing = false
    const refresh = () => {
      const selected = readSelectedQuote(document.getSelection(), composing)
      if (!selected) {
        setSelection(null)
        return
      }
      const rect = selected.range.getBoundingClientRect()
      if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.width === 0 || rect.height === 0) {
        setSelection(null)
        return
      }
      const below = rect.top < 50
      setSelection({
        source: selected.source,
        quote: selected.quote,
        text: selected.text,
        left: Math.max(80, Math.min(window.innerWidth - 80, (rect.left + rect.right) / 2)),
        top: below ? rect.bottom + 8 : rect.top - 8,
        below,
      })
      setCopyFailed(false)
    }
    const beginComposition = () => { composing = true; setSelection(null) }
    const endComposition = () => { composing = false; refresh() }
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelection(null) }
    document.addEventListener('selectionchange', refresh)
    document.addEventListener('compositionstart', beginComposition, true)
    document.addEventListener('compositionend', endComposition, true)
    document.addEventListener('keydown', dismiss)
    window.addEventListener('scroll', refresh, true)
    window.addEventListener('resize', refresh)
    return () => {
      document.removeEventListener('selectionchange', refresh)
      document.removeEventListener('compositionstart', beginComposition, true)
      document.removeEventListener('compositionend', endComposition, true)
      document.removeEventListener('keydown', dismiss)
      window.removeEventListener('scroll', refresh, true)
      window.removeEventListener('resize', refresh)
    }
  }, [])

  if (!selection?.source.isConnected) return null
  const clearSelection = () => {
    document.getSelection()?.removeAllRanges()
    setSelection(null)
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(selection.text)
      clearSelection()
    } catch {
      setCopyFailed(true)
    }
  }

  return (
    <div role="group" aria-label="所选文字操作" className="ex-selection-quote" data-selection-quote="true"
      data-below={selection.below} style={{ left: selection.left, top: selection.top }}
      onPointerDown={event => event.preventDefault()}>
      <button type="button" onClick={() => void copy()}>
        <Copy size={14} strokeWidth={1.5} aria-hidden="true" />
        {copyFailed ? '复制失败' : '复制'}
      </button>
      {sink?.scopeKey && (
        <button type="button" disabled={sink.quoteRefs.length >= RICH_UI_LIMITS.maxQuoteRefs} onClick={() => {
          sink.setQuoteRefs(current => [...current, selection.quote])
          clearSelection()
        }}>
          <Quote size={14} strokeWidth={1.5} aria-hidden="true" />
          引用
        </button>
      )}
    </div>
  )
}
