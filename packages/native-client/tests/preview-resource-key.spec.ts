import { expect, it } from 'vitest'
import {
  closePreview, emptyPreviewTabs, openPreview, previewResourceKey, type PreviewRegistry, type PreviewResource,
} from '../src/client/shell/preview-resource-key.ts'

const file: PreviewResource = {
  executionTarget: 'local', workspace: '/work', resourceId: 'src/notes.md',
  viewKind: 'document', version: 'v1', origin: 'composer',
}

it('focuses an existing tab and distinguishes all five coordinates of its resource', () => {
  const original = previewResourceKey(file)
  expect(original).toBe('local|/work|src/notes.md|document|v1')
  const variants = [
    { ...file, executionTarget: 'worker' }, { ...file, workspace: '/archive' },
    { ...file, resourceId: 'other/notes.md' }, { ...file, viewKind: 'diff' }, { ...file, version: 'v2' },
  ]
  const distinct = [file, ...variants].reduce(openPreview, emptyPreviewTabs)
  expect(distinct.resources.size).toBe(6)
  const reopened = openPreview(distinct, { ...file, origin: 'branch' })
  expect(reopened.resources).toBe(distinct.resources)
  expect(reopened.activeKey).toBe(original)
  expect(closePreview(reopened, original).activeKey).toBe(previewResourceKey(variants[4]!))
  expect(previewResourceKey({ ...file, resourceId: 'a|b', viewKind: 'c' }))
    .not.toBe(previewResourceKey({ ...file, resourceId: 'a', viewKind: 'b|c' }))
})

it('keeps each subject’s open tabs and selection independent', () => {
  const left = openPreview(emptyPreviewTabs, file)
  const right = openPreview(emptyPreviewTabs, { ...file, version: 'v2' })
  const registry: PreviewRegistry = new Map([['bot:first', left], ['room:second', right]])
  expect(registry.get('bot:first')?.activeKey).toBe(previewResourceKey(file))
  expect(registry.get('room:second')?.resources.has(previewResourceKey(file))).toBe(false)
})
