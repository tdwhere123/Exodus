import { describe, expect, it } from 'vitest'
import {
  isRichUiComponentSupported,
  parseRichUiAnchors,
  RICH_UI_SUPPORTED_VERSIONS,
  type AnchorItemRef,
} from '../src/client/rich-ui/rich-ui-anchors.ts'

function makeRef(key: string, ord: number, createdAt = 1000, viewId = 'v1'): AnchorItemRef {
  return { key, viewId, itemId: `${viewId}:${key}:${ord}`, createdAt, ord }
}

describe('parseRichUiAnchors', () => {
  it('never parses anchors in user messages', () => {
    const res = parseRichUiAnchors({
      role: 'user',
      text: 'Please render {{ui:chart}} here',
      final: true,
      items: [makeRef('chart', 0)],
    })
    expect(res.segments).toEqual([{ kind: 'markdown', text: 'Please render {{ui:chart}} here' }])
    expect(res.unreferenced).toEqual([])
    expect(res.duplicateKeys).toEqual([])
  })

  it('ignores literal anchors inside fenced code blocks, unclosed fences, inline code spans, and escapes', () => {
    const chart = makeRef('chart', 0)
    const table = makeRef('table', 1)
    const text = [
      'Inline code `{{ui:chart}}` and double `` `{{ui:chart}}` `` stay literal.',
      'Escaped \\{\\{ui:chart}} also stays literal.',
      '```md',
      '{{ui:chart}}',
      '```',
      '~~~~',
      '{{ui:table}}',
      '~~~',
      'Still inside unclosed tilde fence: {{ui:table}}',
    ].join('\n')

    const res = parseRichUiAnchors({ role: 'assistant', text, final: true, items: [chart, table] })
    expect(res.segments).toEqual([{ kind: 'markdown', text }])
    expect(res.unreferenced).toEqual([chart, table])
  })

  it('interleaves prose and committed UI cards while keeping unknown keys and trailing incomplete streaming anchors literal', () => {
    const chart = makeRef('chart', 0)
    const res = parseRichUiAnchors({
      role: 'assistant',
      text: 'Summary:\n{{ui:chart}}\nUnknown {{ui:missing}} and streaming {{ui:ch',
      final: false,
      items: [chart],
    })
    expect(res.segments).toEqual([
      { kind: 'markdown', text: 'Summary:\n' },
      { kind: 'ui', key: 'chart', ref: chart },
      { kind: 'markdown', text: '\nUnknown {{ui:missing}} and streaming {{ui:ch' },
    ])
    expect(res.unreferenced).toEqual([])
  })

  it('picks the earliest (createdAt, ord) item for duplicate keys and renders duplicate_anchor chip for repeated anchors', () => {
    const earlier = makeRef('summary', 1, 100, 'v1')
    const later = makeRef('summary', 0, 200, 'v2')
    const extra = makeRef('extra', 2, 100, 'v1')
    const res = parseRichUiAnchors({
      role: 'assistant',
      text: 'First {{ui:summary}} then second {{ui:summary}}.',
      final: true,
      items: [later, extra, earlier],
    })
    expect(res.segments).toEqual([
      { kind: 'markdown', text: 'First ' },
      { kind: 'ui', key: 'summary', ref: earlier },
      { kind: 'markdown', text: ' then second ' },
      { kind: 'duplicate_anchor', key: 'summary' },
      { kind: 'markdown', text: '.' },
    ])
    expect(res.unreferenced).toEqual([extra, later])
    expect(res.duplicateKeys).toEqual(['summary'])
  })

  it('whitelist registry supports all 11 v1 components and rejects unknown types or future versions', () => {
    expect(Object.keys(RICH_UI_SUPPORTED_VERSIONS)).toHaveLength(11)
    expect(isRichUiComponentSupported('table', 1)).toBe(true)
    expect(isRichUiComponentSupported('chart', 1)).toBe(true)
    expect(isRichUiComponentSupported('document_preview', 1)).toBe(true)
    expect(isRichUiComponentSupported('future_widget', 1)).toBe(false)
    expect(isRichUiComponentSupported('table', 2)).toBe(false)
  })
})
