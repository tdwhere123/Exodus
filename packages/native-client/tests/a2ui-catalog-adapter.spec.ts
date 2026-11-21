import { describe, expect, it } from 'vitest'
import {
  applyA2uiMessage,
  applyA2uiMessages,
  createA2uiCatalogStore,
  resolveA2uiSurfaceItems,
} from '../src/client/rich-ui/a2ui-catalog-adapter.ts'
import { isRichUiComponentSupported } from '../src/client/rich-ui/rich-ui-anchors.ts'

describe('A2UI unified trust catalog adapter', () => {
  it('maps standard A2UI 1.0 components and data model bindings into Exodus Trust Catalog items', () => {
    const store = applyA2uiMessages(createA2uiCatalogStore(), [
      { createSurface: { surfaceId: 'surf-metrics', catalogId: 'exodus.trust.v1', title: '对比汇总' } },
      {
        updateDataModel: {
          surfaceId: 'surf-metrics',
          value: {
            table: {
              displayName: 'workspace/reports/metrics.csv',
              columns: [
                { name: '项目', kind: 'text' },
                { name: '对比度', kind: 'number' },
              ],
              rows: [['主文字', 13.4], ['强调绿', 4.7]],
            },
            choiceOptions: [
              { label: '保持柔和纸面层次', value: 'keep' },
              { label: '增强标题权重', value: 'strong' },
            ],
            quoteBody: '温和的薄荷雾底色能显著降低长文阅读疲劳。',
            formFields: [
              { key: 'note', label: '备注', kind: 'text' },
              { key: 'priority', label: '优先级', kind: 'select', options: [{ label: '高', value: 'high' }] },
            ],
          },
        },
      },
      {
        updateComponents: {
          surfaceId: 'surf-metrics',
          components: [
            {
              id: 'contrast-table',
              component: 'Table',
              title: '对比度校对表',
              bindings: { columns: '/table/columns', rows: '/table/rows', displayName: '/table/displayName' },
              interactive: true,
            },
            {
              id: 'trend-chart',
              component: 'BarChart',
              title: '周趋势',
              props: { columns: { path: '/table/columns' }, rows: { path: '/table/rows' }, fields: { x: '项目', y: ['对比度'] } },
            },
            {
              id: 'kpi-summary',
              component: 'Metric',
              title: '核心指标',
              bindings: { columns: '/table/columns', rows: '/table/rows' },
            },
            {
              id: 'style-choice',
              component: 'Choice',
              title: '视觉偏好',
              bindings: { options: '/choiceOptions' },
              interactive: true,
            },
            {
              id: 'audit-checklist',
              component: 'Checklist',
              title: '核对清单',
              bindings: { options: '/choiceOptions' },
              interactive: true,
            },
            {
              id: 'feedback-form',
              component: 'Form',
              title: '补充说明',
              bindings: { fields: '/formFields' },
              interactive: true,
            },
            {
              id: 'quote-block',
              component: 'Excerpt',
              title: '摘录',
              bindings: { text: '/quoteBody' },
            },
            {
              id: 'doc-card',
              component: 'DocumentPreview',
              title: '设计说明',
              props: { path: '/etc/secret/should-not-leak.md', displayName: 'docs/visual-spec.md', range: { startLine: 10, endLine: 28 } },
            },
          ],
        },
      },
    ])

    const items = resolveA2uiSurfaceItems(store, 'surf-metrics')
    expect(items).toHaveLength(8)
    expect(items.map(item => item.type)).toEqual([
      'table', 'chart', 'metric', 'choice', 'checklist', 'form', 'excerpt', 'document_preview',
    ])
    expect(items.every(item => item.status === 'ready' && item.degradedReason === null)).toBe(true)
    for (const item of items) {
      expect(isRichUiComponentSupported(item.type, item.componentVersion)).toBe(true)
    }

    const table = items[0]!
    expect(table.dataset?.displayName).toBe('metrics.csv')
    expect(table.dataset?.rowCount).toBe(2)
    expect(table.interactive).toBe(true)

    const chart = items[1]!
    expect(chart.params).toEqual({ kind: 'bar' })
    expect(chart.fields).toEqual({ x: '项目', y: ['对比度'] })

    const doc = items[7]!
    expect(doc.params).toEqual({ displayName: 'visual-spec.md', range: { startLine: 10, endLine: 28 } })
    expect(Object.hasOwn(doc.params, 'path')).toBe(false)
  })

  it('supports Tabs grouping and incremental JSON Pointer updateDataModel patches', () => {
    let store = applyA2uiMessages(createA2uiCatalogStore(), [
      { createSurface: { surfaceId: 'surf-tabs' } },
      {
        updateComponents: {
          surfaceId: 'surf-tabs',
          components: [
            { id: 'panel-tabs', component: 'Tabs', title: '结果分组', props: { panels: [{ label: '摘要', itemKeys: ['quote_1'] }] } },
            { id: 'quote_1', component: 'Excerpt', bindings: { text: '/nested/summary' } },
          ],
        },
      },
      { updateDataModel: { surfaceId: 'surf-tabs', path: '/nested/summary', value: '增量更新后的摘录内容' } },
    ])

    const items = resolveA2uiSurfaceItems(store, 'surf-tabs')
    expect(items[0]?.type).toBe('tabs')
    expect(items[0]?.params).toEqual({ panels: [{ label: '摘要', itemKeys: ['quote_1'] }] })
    expect(items[1]?.params).toEqual({ text: '增量更新后的摘录内容' })

    // Prototype pollution attempts are safely ignored.
    store = applyA2uiMessage(store, {
      updateDataModel: { surfaceId: 'surf-tabs', path: '/__proto__/polluted', value: true },
    })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('degrades unwhitelisted A2UI component types safely to unknown_component and prevents HTML/script pass-through', () => {
    const store = applyA2uiMessages(createA2uiCatalogStore(), [
      { createSurface: { surfaceId: 'surf-sec' } },
      {
        updateComponents: {
          surfaceId: 'surf-sec',
          components: [
            {
              id: 'raw-html',
              component: 'RawHtml',
              title: '<b>Injected</b>',
              props: { html: '<img src=x onerror=alert(1)>', script: 'alert(1)' },
              interactive: true,
            },
            {
              id: 'custom-iframe',
              component: 'WebView',
              props: { src: 'javascript:alert(1)' },
              interactive: true,
            },
            {
              id: 'sanitized-excerpt',
              component: 'Excerpt',
              title: '<script>evil()</script>合法摘录',
              props: { text: '<script>alert(1)</script><p>纯文本内容</p> javascript:void(0)' },
            },
          ],
        },
      },
    ])

    const items = resolveA2uiSurfaceItems(store, 'surf-sec')
    expect(items).toHaveLength(3)

    expect(items[0]).toMatchObject({
      status: 'degraded',
      degradedReason: 'unknown_component',
      interactive: false,
      params: {},
      title: 'Injected',
    })
    expect(items[1]).toMatchObject({
      status: 'degraded',
      degradedReason: 'unknown_component',
      interactive: false,
      params: {},
    })

    const excerpt = items[2]!
    expect(excerpt.status).toBe('ready')
    expect(excerpt.title).toBe('合法摘录')
    expect(excerpt.params.text).toBe('纯文本内容 void(0)')
    expect(String(excerpt.params.text)).not.toContain('<script')
    expect(String(excerpt.params.text)).not.toContain('<p>')
    expect(String(excerpt.params.text)).not.toContain('javascript:')
  })

  it('cleans up surface state cleanly on deleteSurface', () => {
    const populated = applyA2uiMessages(createA2uiCatalogStore(), [
      { createSurface: { surfaceId: 'surf-temp' } },
      { updateComponents: { surfaceId: 'surf-temp', components: [{ id: 'note', component: 'Excerpt', props: { text: '临时内容' } }] } },
    ])
    expect(resolveA2uiSurfaceItems(populated, 'surf-temp')).toHaveLength(1)

    const cleared = applyA2uiMessage(populated, { deleteSurface: { surfaceId: 'surf-temp' } })
    expect(cleared.has('surf-temp')).toBe(false)
    expect(resolveA2uiSurfaceItems(cleared, 'surf-temp')).toEqual([])
  })
})
