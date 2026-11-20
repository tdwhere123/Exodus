import { parseQuoteRef, RICH_UI_LIMITS, type QuoteRef, type RichUiScopeRef } from '@exodus/protocol'

export const QUOTE_ANCHOR_ATTRS = {
  source: 'data-quote-source',
  messageId: 'data-message-id',
  scope: 'data-quote-scope',
  viewId: 'data-view-id',
  itemId: 'data-item-id',
  sourceVersion: 'data-source-version',
} as const

export function messageQuoteAttrs(scope: RichUiScopeRef | null, messageId: string) {
  if (scope === null) return {}
  return {
    [QUOTE_ANCHOR_ATTRS.source]: 'message',
    [QUOTE_ANCHOR_ATTRS.messageId]: messageId,
    [QUOTE_ANCHOR_ATTRS.scope]: JSON.stringify(scope),
  }
}

const attrs = QUOTE_ANCHOR_ATTRS

export function readQuoteRef(source: { getAttribute(name: string): string | null }, text: string): QuoteRef | null {
  const snippet = text.trim().slice(0, RICH_UI_LIMITS.maxQuoteChars).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
  if (!snippet) return null
  try {
    const kind = source.getAttribute(attrs.source)
    if (kind === 'message') {
      const scope = source.getAttribute(attrs.scope)
      if (scope === null) return null
      return parseQuoteRef({
        kind, snippet, messageId: source.getAttribute(attrs.messageId), sessionOrRoom: JSON.parse(scope),
      })
    }
    if (kind === 'rich_ui') {
      return parseQuoteRef({
        kind, snippet, viewId: source.getAttribute(attrs.viewId), itemId: source.getAttribute(attrs.itemId),
        sourceVersion: source.getAttribute(attrs.sourceVersion) || null,
      })
    }
  } catch {
    // Only complete identity attributes from rendered quote sources can form a reference.
  }
  return null
}

export function canReadQuoteSelection<T extends { readonly isCollapsed: boolean, readonly rangeCount: number }>(
  selection: T | null, composing: boolean,
): selection is T {
  return !composing && selection !== null && !selection.isCollapsed && selection.rangeCount === 1
}
