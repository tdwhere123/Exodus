import { expect, it } from 'vitest'
import {
  RICH_UI_CHART_KINDS,
  RICH_UI_COMPONENT_TYPES,
  RICH_UI_LIMITS,
  parseHostRequest,
  parseHostResult,
  parseQuoteRef,
  parseRichUiActionReceipt,
  parseRichUiDatasetPage,
  parseRichUiToolArgs,
} from '../src/index.ts'

const table = {
  key: 'table', type: 'table', componentVersion: 1, params: {},
  source: { kind: 'inline', columns: [{ name: 'value', kind: 'number' }], rows: [[0], [null]] },
}
const tabs = {
  key: 'tabs', type: 'tabs', componentVersion: 1,
  params: { panels: [{ label: 'Data', itemKeys: ['table'] }] },
}

it('accepts flat component batches with sibling tabs and rejects recursive or undeclared input', () => {
  expect(parseRichUiToolArgs({ items: [tabs, table] }).items).toEqual([tabs, table])
  expect(() => parseRichUiToolArgs({ items: [table, table] })).toThrow(/duplicate item key/)
  expect(() => parseRichUiToolArgs({
    items: [{ ...tabs, params: { panels: [{ label: 'Loop', itemKeys: ['tabs'] }] } }],
  })).toThrow(/non-tab sibling/)
  expect(() => parseRichUiToolArgs({ items: [{ ...table, params: { html: '<b>text</b>' } }] })).toThrow(/undeclared/)
  expect(() => parseRichUiToolArgs({ items: [{ ...table, fields: { x: 'value + 1' } }] })).toThrow(/source column/)
  expect(() => parseRichUiToolArgs({
    items: [{ ...table, source: { ...table.source, rows: [['雾'.repeat(RICH_UI_LIMITS.maxInlineBytes / 2)]] } }],
  })).toThrow(/byte limit/)
})

it('validates all 11 whitelist component types, chart kinds, range bounds, and form fields', () => {
  expect(RICH_UI_COMPONENT_TYPES).toHaveLength(11)
  expect(RICH_UI_CHART_KINDS).toEqual(['line', 'bar', 'area', 'pie', 'scatter'])
  const validBatch = parseRichUiToolArgs({
    items: [
      { key: 'c1', type: 'chart', componentVersion: 1, params: { kind: 'scatter' } },
      { key: 'm1', type: 'metric', componentVersion: 1, params: {} },
      { key: 'cmp', type: 'compare', componentVersion: 1, params: {} },
      { key: 'ex1', type: 'excerpt', componentVersion: 1, params: { text: 'Quoted paragraph' } },
      { key: 'ch1', type: 'choice', componentVersion: 1, params: { options: [{ label: 'A', value: 'a' }] } },
      { key: 'cl1', type: 'checklist', componentVersion: 1, params: { options: [{ label: 'One', value: '1' }] } },
      { key: 'rg1', type: 'range', componentVersion: 1, params: { min: 0, max: 10, step: 2 } },
      {
        key: 'fm1', type: 'form', componentVersion: 1,
        params: {
          fields: [
            { kind: 'text', key: 'name', label: 'Name' },
            { kind: 'number', key: 'count', label: 'Count' },
            { kind: 'toggle', key: 'flag', label: 'Flag' },
            { kind: 'select', key: 'mode', label: 'Mode', options: [{ label: 'Fast', value: 'fast' }] },
          ],
        },
      },
    ],
  })
  expect(validBatch.items).toHaveLength(8)

  expect(() => parseRichUiToolArgs({
    items: [{ key: 'rg', type: 'range', componentVersion: 1, params: { min: 10, max: 5 } }],
  })).toThrow(/range bounds/)
  expect(() => parseRichUiToolArgs({
    items: [{ key: 'doc', type: 'document_preview', componentVersion: 1, params: { path: 'a.md', range: { startLine: 10, endLine: 3 } } }],
  })).toThrow(/line range/)
  expect(() => parseRichUiToolArgs({
    items: [{ key: 'ch', type: 'choice', componentVersion: 1, params: { options: [{ label: 'A', value: 'dup' }, { label: 'B', value: 'dup' }] } }],
  })).toThrow(/duplicate option/)
  expect(() => parseRichUiToolArgs({
    items: [{ key: 'BadKey', type: 'metric', componentVersion: 1, params: {} }],
  })).toThrow(/invalid rich UI key/)
})

it('validates quote references for both send routes and limits actions to scalar deltas', () => {
  const send = { requestId: 'req', text: 'Look at this' }
  const quoteRefs = [{ kind: 'rich_ui', viewId: 'view', itemId: 'item', sourceVersion: null, snippet: 'value' }]
  expect(parseHostRequest('send', { ...send, botId: 'bot', quoteRefs }).quoteRefs).toEqual(quoteRefs)
  expect(parseHostRequest('sendRoomMessage', { ...send, roomId: 'room', quoteRefs }).quoteRefs).toEqual(quoteRefs)
  expect(() => parseHostRequest('sendRoomMessage', {
    ...send, roomId: 'room', quoteRefs: Array.from({ length: 9 }, () => quoteRefs[0]),
  })).toThrow(/quote list/)
  expect(() => parseHostRequest('send', {
    ...send, botId: 'bot', quoteRefs: [{ ...quoteRefs[0], snippet: 'x'.repeat(2001) }],
  })).toThrow(/length limit/)
  expect(parseQuoteRef({
    kind: 'message', messageId: 'm1', sessionOrRoom: { kind: 'binding', bindingId: 'b1' }, snippet: 'hello',
  }).kind).toBe('message')

  const action = {
    actionId: 'action', viewId: 'view', itemId: 'item', kind: 'continue',
    sourceVersion: null, actionSchemaVersion: 1,
  }
  expect(parseHostRequest('richUiSubmit', { ...action, stateDelta: { selection: [0, null, 'value'] } }).stateDelta)
    .toEqual({ selection: [0, null, 'value'] })
  expect(() => parseHostRequest('richUiSubmit', { ...action, stateDelta: { nested: [{ value: 0 }] } })).toThrow()
  expect(() => parseHostRequest('richUiSubmit', {
    ...action, stateDelta: { value: 'a'.repeat(RICH_UI_LIMITS.maxStateDeltaBytes) },
  })).toThrow(/byte limit/)
})

it('decodes unknown historical component versions, rejects path-bearing projections, and checks pagination invariants', () => {
  const item = {
    itemId: 'item', key: 'result', ord: 0, type: 'future-type', componentVersion: 2,
    status: 'ready', degradedReason: null, interactive: false, title: null, fields: null, dataset: null, params: {},
  }
  const view = {
    viewId: 'view', callId: 'call', dshSessionId: 'session', bindingId: 'binding',
    turn: null, authorBotId: null, workItemId: null,
    audience: { kind: 'bot_private', roomId: null, allowedBotIds: ['bot'] },
    actionSchemaVersion: 2, createdAt: 0, anchorScope: { messageIds: [], roomMessageId: null },
  }
  expect(parseHostResult('richUiViews', [{ ...view, items: [item] }])[0]?.items[0]).toEqual(item)
  expect(() => parseHostResult('richUiViews', [{ ...view, items: [{ ...item, params: { path: '/workspace/file' } }] }]))
    .toThrow(/source path/)
  expect(() => parseHostResult('richUiViews', [{
    ...view,
    items: [{
      ...item,
      dataset: {
        datasetId: 'ds', sourceKind: 'workspace_file', displayName: '../etc/passwd',
        sourceVersion: 'v1:abc', columns: [{ name: 'a', kind: 'text' }], rowCount: 1,
      },
    }],
  }])).toThrow(/basename/)
  expect(() => parseHostRequest('richUiDataset', {
    viewId: 'view', itemId: 'item', limit: 3, offset: 0, expectedSourceVersion: 'v1', path: '/workspace/file',
  })).toThrow(/undeclared/)

  expect(parseRichUiDatasetPage({
    status: 'ok', sourceVersion: 'v1:1', rows: [[1]], offset: 0, total: 2, nextOffset: 1,
  }).status).toBe('ok')
  expect(() => parseRichUiDatasetPage({
    status: 'ok', sourceVersion: 'v1:1', rows: [[1]], offset: 5, total: 10, nextOffset: 5,
  })).toThrow(/must advance/)
  expect(parseRichUiActionReceipt({
    status: 'unknown_pending_reconcile', actionId: 'a1', requestId: 'ui:a1',
  }).status).toBe('unknown_pending_reconcile')
})
