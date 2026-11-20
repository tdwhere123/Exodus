import {
  RICH_UI_ACTION_SCHEMA_VERSION,
  RICH_UI_COMPONENT_VERSION,
  botId,
  roomId,
  roomMessageId,
  type HostCommandRequests,
  type RichUiActionReceipt,
  type RichUiDatasetPage,
  type RichUiScalar,
  type RichUiView,
} from '@exodus/protocol'

const MOCK_NOW = 1_760_000_000_000

const CONTRAST_ROWS: readonly (readonly RichUiScalar[])[] = [
  ['正文墨色', 13.4, 15.2, 'AAA'],
  ['次级标签', 5.1, 6.4, 'AA'],
  ['强调绿', 4.6, 5.8, 'AA'],
  ['警示琥珀', 4.8, 5.2, 'AA'],
]

const CONTRAST_VERSION = 'v1:mock-contrast-v1'

const MOCK_DATASETS: Readonly<Record<string, {
  readonly sourceVersion: string
  readonly rows: readonly (readonly RichUiScalar[])[]
}>> = {
  'item-contrast-table': {
    sourceVersion: CONTRAST_VERSION,
    rows: CONTRAST_ROWS,
  },
  'item-contrast-chart': {
    sourceVersion: CONTRAST_VERSION,
    rows: CONTRAST_ROWS,
  },
  'item-room-metrics': {
    sourceVersion: CONTRAST_VERSION,
    rows: [
      ['整理主线', 3, '已完成交叉核对'],
      ['待核引用', 2, '只读保留'],
      ['参与成员', 4, 'Garden Study'],
    ],
  },
}

const MOCK_VIEWS: readonly RichUiView[] = [
  {
    viewId: 'view-moss-contrast',
    callId: 'call-moss-contrast',
    dshSessionId: 'dsh-moss-main',
    bindingId: 'bind-moss',
    turn: 2,
    authorBotId: botId('bot-moss'),
    workItemId: null,
    audience: { kind: 'bot_private', roomId: null, allowedBotIds: [botId('bot-moss')] },
    actionSchemaVersion: RICH_UI_ACTION_SCHEMA_VERSION,
    createdAt: MOCK_NOW - 21_000,
    anchorScope: { messageIds: ['m-4'], roomMessageId: null },
    items: [
      {
        itemId: 'item-contrast-table',
        key: 'contrast_table',
        ord: 0,
        type: 'table',
        componentVersion: RICH_UI_COMPONENT_VERSION,
        title: '薄荷雾对比度校对表',
        status: 'ready',
        degradedReason: null,
        params: {},
        fields: null,
        dataset: {
          datasetId: 'ds-contrast-table',
          sourceKind: 'inline',
          displayName: 'inline-data',
          sourceVersion: CONTRAST_VERSION,
          columns: [
            { name: '层级', kind: 'text' },
            { name: '当前比值', kind: 'number' },
            { name: '目标比值', kind: 'number' },
            { name: '等级', kind: 'text' },
          ],
          rowCount: CONTRAST_ROWS.length,
        },
        interactive: true,
      },
      {
        itemId: 'item-contrast-chart',
        key: 'contrast_chart',
        ord: 1,
        type: 'chart',
        componentVersion: RICH_UI_COMPONENT_VERSION,
        title: '对比度层级分布',
        status: 'ready',
        degradedReason: null,
        params: { kind: 'bar' },
        fields: { x: '层级', y: ['当前比值', '目标比值'] },
        dataset: {
          datasetId: 'ds-contrast-chart',
          sourceKind: 'inline',
          displayName: 'inline-data',
          sourceVersion: CONTRAST_VERSION,
          columns: [
            { name: '层级', kind: 'text' },
            { name: '当前比值', kind: 'number' },
            { name: '目标比值', kind: 'number' },
            { name: '等级', kind: 'text' },
          ],
          rowCount: CONTRAST_ROWS.length,
        },
        interactive: true,
      },
      {
        itemId: 'item-moss-choice',
        key: 'next_focus',
        ord: 2,
        type: 'choice',
        componentVersion: RICH_UI_COMPONENT_VERSION,
        title: '下一步校对重点',
        status: 'ready',
        degradedReason: null,
        params: {
          options: [
            { label: '优先收紧次级文字对比度', value: 'secondary-ink' },
            { label: '保持柔和纸面层次', value: 'soft-glaze' },
            { label: '导出完整色阶清单', value: 'export-tokens' },
          ],
        },
        fields: null,
        dataset: null,
        interactive: true,
      },
      {
        itemId: 'item-moss-review-note',
        key: 'review_note',
        ord: 3,
        type: 'form',
        componentVersion: RICH_UI_COMPONENT_VERSION,
        title: '校对备注',
        status: 'ready',
        degradedReason: null,
        params: { fields: [{ kind: 'text', key: 'note', label: '备注' }] },
        fields: null,
        dataset: null,
        interactive: true,
      },
      {
        itemId: 'item-moss-review-tabs',
        key: 'review_tabs',
        ord: 4,
        type: 'tabs',
        componentVersion: RICH_UI_COMPONENT_VERSION,
        title: '校对选项',
        status: 'ready',
        degradedReason: null,
        params: { panels: [
          { label: '校对重点', itemKeys: ['next_focus'] },
          { label: '备注', itemKeys: ['review_note'] },
        ] },
        fields: null,
        dataset: null,
        interactive: false,
      },
    ],
  },
  {
    viewId: 'view-room-summary',
    callId: 'call-room-summary',
    dshSessionId: 'dsh-moss-room-garden',
    bindingId: 'bind-room-moss',
    turn: 1,
    authorBotId: botId('bot-moss'),
    workItemId: null,
    audience: {
      kind: 'room_shared',
      roomId: roomId('room-garden'),
      allowedBotIds: [botId('bot-moss'), botId('bot-linus'), botId('bot-coral'), botId('bot-photo')],
    },
    actionSchemaVersion: RICH_UI_ACTION_SCHEMA_VERSION,
    createdAt: MOCK_NOW - 44_000,
    anchorScope: { messageIds: [], roomMessageId: roomMessageId('rm-2') },
    items: [
      {
        itemId: 'item-room-metrics',
        key: 'garden_metrics',
        ord: 0,
        type: 'metric',
        componentVersion: RICH_UI_COMPONENT_VERSION,
        title: '本周阅读主线概览',
        status: 'ready',
        degradedReason: null,
        params: {},
        fields: { label: '项目', value: '数量' },
        dataset: {
          datasetId: 'ds-room-metrics',
          sourceKind: 'inline',
          displayName: 'inline-data',
          sourceVersion: CONTRAST_VERSION,
          columns: [
            { name: '项目', kind: 'text' },
            { name: '数量', kind: 'number' },
            { name: '说明', kind: 'text' },
          ],
          rowCount: 3,
        },
        interactive: false,
      },
    ],
  },
]

const mockReceipts = new Map<string, RichUiActionReceipt>()

export function mockRichUiViews(input: HostCommandRequests['richUiViews']): readonly RichUiView[] {
  return MOCK_VIEWS.filter(view => {
    if (input.afterCreatedAt !== undefined && view.createdAt <= input.afterCreatedAt) return false
    if (input.scope.kind === 'binding') return view.bindingId === input.scope.bindingId
    return view.audience.kind === 'room_shared' && view.audience.roomId === input.scope.roomId
  })
}

export function mockRichUiDataset(input: HostCommandRequests['richUiDataset']): RichUiDatasetPage {
  const view = MOCK_VIEWS.find(candidate => candidate.viewId === input.viewId)
  if (!view?.items.some(item => item.itemId === input.itemId && item.dataset !== null)) {
    return { status: 'denied', reason: 'access_revoked' }
  }
  const entry = MOCK_DATASETS[input.itemId]
  if (!entry) return { status: 'denied', reason: 'access_revoked' }
  if (entry.sourceVersion !== input.expectedSourceVersion) {
    return { status: 'stale', currentSourceVersion: entry.sourceVersion }
  }
  const slice = entry.rows.slice(input.offset, input.offset + input.limit)
  const nextOffset = input.offset + slice.length < entry.rows.length ? input.offset + slice.length : null
  return {
    status: 'ok',
    sourceVersion: entry.sourceVersion,
    rows: slice,
    offset: input.offset,
    total: entry.rows.length,
    nextOffset,
  }
}

export function mockRichUiAction(
  input: HostCommandRequests['richUiSubmit'] | HostCommandRequests['richUiReconcile'],
): RichUiActionReceipt {
  const existing = mockReceipts.get(input.actionId)
  if (existing) return existing
  if (!('viewId' in input)) {
    return { status: 'rejected', actionId: input.actionId, reason: 'access_revoked' }
  }
  const view = MOCK_VIEWS.find(v => v.viewId === input.viewId)
  const item = view?.items.find(i => i.itemId === input.itemId)
  if (!view || !item) {
    return { status: 'rejected', actionId: input.actionId, reason: 'access_revoked' }
  }
  if (!item.interactive) {
    return { status: 'rejected', actionId: input.actionId, reason: 'view_not_interactive' }
  }
  const receipt: RichUiActionReceipt = {
    status: 'accepted',
    actionId: input.actionId,
    requestId: `ui:${input.actionId}`,
    routedBindingId: view.bindingId,
    receiptRef: `mock-receipt:${input.actionId}`,
  }
  mockReceipts.set(input.actionId, receipt)
  return receipt
}
