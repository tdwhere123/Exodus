import { expect, it, vi } from 'vitest'
import { parseHostRequest, type QuoteRef } from '@exodus/protocol'
import { canReadQuoteSelection, messageQuoteAttrs, QUOTE_ANCHOR_ATTRS, readQuoteRef } from '../src/client/shell/quote-anchor-attrs.ts'
import { beginSendSubmission, createInitialSendState, reconcileOrResubmit, settleQuoteAudienceDenial } from '../src/client/shell/session-send-controller.ts'

function anchor(attributes: Readonly<Record<string, string>>) {
  return { getAttribute: (name: string) => attributes[name] ?? null }
}

it('caps a selected snippet without cutting a surrogate pair and derives message identity from attributes', () => {
  const sessionOrRoom = { kind: 'binding', bindingId: 'binding-id' } as const
  const source = anchor(messageQuoteAttrs(sessionOrRoom, 'message-id'))
  expect(readQuoteRef(source, '  ')).toBeNull()
  expect(readQuoteRef(source, 'a'.repeat(1999) + '𠮷')).toEqual({
    kind: 'message', sessionOrRoom, messageId: 'message-id', snippet: 'a'.repeat(1999),
  })
  expect(readQuoteRef(source, 'z'.repeat(2200))?.snippet).toHaveLength(2000)
})

it('uses card instance, item and version attributes and rejects missing stable identity', () => {
  const attr = QUOTE_ANCHOR_ATTRS
  const attrs = { [attr.source]: 'rich_ui', [attr.viewId]: 'view-id', [attr.itemId]: 'item-id', [attr.sourceVersion]: 'v3' }
  expect(readQuoteRef(anchor(attrs), 'selected text')).toEqual({
    kind: 'rich_ui', viewId: 'view-id', itemId: 'item-id', sourceVersion: 'v3', snippet: 'selected text',
  })
  expect(readQuoteRef(anchor({ ...attrs, [attr.itemId]: '' }), 'selected text')).toBeNull()
})

it('suppresses quote selection during IME and requires a single non-collapsed range', () => {
  const selection = { isCollapsed: false, rangeCount: 1 }
  expect(canReadQuoteSelection(selection, true)).toBe(false)
  expect(canReadQuoteSelection(selection, false)).toBe(true)
  expect(canReadQuoteSelection({ ...selection, isCollapsed: true }, false)).toBe(false)
  expect(canReadQuoteSelection({ ...selection, rangeCount: 2 }, false)).toBe(false)
})

it('persists the structured quote through retry and reports audience denial as a rejected send', async () => {
  const quote: QuoteRef = { kind: 'message', messageId: 'm', sessionOrRoom: { kind: 'binding', bindingId: 'binding' }, snippet: '@bot excerpt' }
  const params = {
    draftKey: 'bot:bot', nonce: 'nonce', botId: 'bot', bindingId: 'binding',
    text: 'question\n\n> @bot excerpt', cwd: null, fileRefs: [], quoteRefs: [quote], mode: 'queue' as const,
  }
  const { entry, command } = beginSendSubmission(createInitialSendState(params.draftKey), params)
  expect(parseHostRequest('send', command)).toMatchObject({ quoteRefs: [quote] })
  const request = vi.fn().mockRejectedValueOnce(new Error('request is not accepted')).mockRejectedValueOnce(new Error('quote_audience_denied'))
  await expect(reconcileOrResubmit({ hostPort: { request }, entry })).resolves.toEqual({ outcome: 'quote_audience_denied' })
  expect(request).toHaveBeenNthCalledWith(2, 'send', command)
  expect(settleQuoteAudienceDenial(entry, null).phase).toMatchObject({ deliveryState: 'rejected', error: 'quote_audience_denied' })
})
