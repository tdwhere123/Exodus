import { Quote, X } from 'lucide-react'
import type { QuoteRef } from '@exodus/protocol'

export function ComposerQuoteChip({ quote, onRemove }: { readonly quote: QuoteRef, readonly onRemove: () => void }) {
  return (
    <div role="listitem" className="ex-att-pill ex-att-pill--quote" data-attachment-kind="quote" title={quote.snippet}>
      <Quote size={14} strokeWidth={1.5} aria-hidden="true" />
      <span className="ex-att-quote__snippet">{quote.snippet}</span>
      <button type="button" className="ex-att-remove" aria-label="移除引用" onClick={onRemove}>
        <X size={12} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </div>
  )
}

export function appendPlainQuoteText(value: string, quotes: readonly QuoteRef[]): string {
  const snippets = quotes.map(quote => quote.snippet.split(/\r\n?|\n/).map(line => `> ${line}`).join('\n'))
  return [value, ...snippets].filter(Boolean).join('\n\n')
}
