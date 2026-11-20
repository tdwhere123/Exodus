import { createContext, useCallback, useContext, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { RICH_UI_LIMITS, type QuoteRef } from '@exodus/protocol'

type QuoteSink = {
  readonly quoteRefs: readonly QuoteRef[]
  readonly setQuoteRefs: Dispatch<SetStateAction<readonly QuoteRef[]>>
  readonly scopeKey: string | null
}

const EMPTY_QUOTES: readonly QuoteRef[] = []
const QuoteSinkContext = createContext<QuoteSink | null>(null)

export function quoteAttachmentId(quote: QuoteRef): string {
  return JSON.stringify(quote)
}

export function QuoteSinkProvider({ scopeKey, children }: {
  readonly scopeKey: string | null
  readonly children: ReactNode
}) {
  const [draftQuotes, setDraftQuotes] = useState<ReadonlyMap<string, readonly QuoteRef[]>>(() => new Map())
  const setQuoteRefs = useCallback<QuoteSink['setQuoteRefs']>(update => {
    if (scopeKey === null) return
    setDraftQuotes(previous => {
      const current = previous.get(scopeKey) ?? EMPTY_QUOTES
      const requested = typeof update === 'function' ? update(current) : update
      const unique = new Map(requested.map(quote => [quoteAttachmentId(quote), quote]))
      const next = new Map(previous)
      if (unique.size > 0) next.set(scopeKey, [...unique.values()].slice(0, RICH_UI_LIMITS.maxQuoteRefs))
      else next.delete(scopeKey)
      return next
    })
  }, [scopeKey])
  return (
    <QuoteSinkContext.Provider value={{
      quoteRefs: scopeKey !== null ? draftQuotes.get(scopeKey) ?? EMPTY_QUOTES : EMPTY_QUOTES,
      setQuoteRefs,
      scopeKey,
    }}>
      {children}
    </QuoteSinkContext.Provider>
  )
}

export function useQuoteSink(): QuoteSink | null {
  return useContext(QuoteSinkContext)
}
