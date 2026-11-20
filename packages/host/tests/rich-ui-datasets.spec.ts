import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RICH_UI_LIMITS } from '@exodus/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { insertBinding } from '../src/bindings.ts'
import { createBot } from '../src/identity.ts'
import { archiveBot } from '../src/lifecycle.ts'
import { readRichUiDataset, resolveRichUiSource } from '../src/rich-ui-datasets.ts'
import { attachRichUiRuntime } from '../src/rich-ui-schema.ts'
import { executeRichUiTool } from '../src/rich-ui-tool.ts'
import { listRichUiViews } from '../src/rich-ui-views.ts'
import { HostStore } from '../src/store.ts'
import { FakeNative } from './fake-native.ts'

const dirs: string[] = []
const stores: HostStore[] = []
const catalog = [{ providerId: 'exodus-fake', modelId: 'fake-model', efforts: ['low', 'high'], defaultEffort: 'low' }]

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup() {
  const outside = mkdtempSync(join(tmpdir(), 'exodus-rui-outside-'))
  const workspace = mkdtempSync(join(tmpdir(), 'exodus-rui-ws-'))
  dirs.push(outside, workspace)
  const store = new HostStore(':memory:')
  stores.push(store)
  const native = new FakeNative()
  const bot = createBot(store, {
    name: 'Moss', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low',
  })
  const binding = insertBinding(store, { kind: 'bot_main', botId: bot.botId, dshSessionId: 'sess-moss', cwd: workspace })
  native.ensureSession(binding.dshSessionId, workspace)
  const runtime = { native, workspaceRoot: () => workspace }
  attachRichUiRuntime(store, runtime)
  return { outside, workspace, store, native, bot, binding, runtime }
}

describe('rich UI dataset containment, parsing, paging, and revocation', () => {
  it('blocks /etc/passwd, parent traversal, symlink escapes, missing files, and oversized files', () => {
    const { outside, workspace } = setup()
    const secretFile = join(outside, 'secret.csv')
    writeFileSync(secretFile, 'k,v\nsecret,1\n', 'utf8')
    symlinkSync(secretFile, join(workspace, 'escape-link.csv'))

    expect(resolveRichUiSource(workspace, workspace, { kind: 'workspace_file', path: '/etc/passwd', format: 'csv' }))
      .toEqual({ status: 'degraded', reason: 'path_denied' })
    expect(resolveRichUiSource(workspace, workspace, { kind: 'workspace_file', path: '../outside.csv', format: 'csv' }))
      .toEqual({ status: 'degraded', reason: 'path_denied' })
    expect(resolveRichUiSource(workspace, workspace, { kind: 'workspace_file', path: 'escape-link.csv', format: 'csv' }))
      .toEqual({ status: 'degraded', reason: 'path_denied' })
    expect(resolveRichUiSource(workspace, workspace, { kind: 'workspace_file', path: 'missing.csv', format: 'csv' }))
      .toEqual({ status: 'degraded', reason: 'source_missing' })

    const hugeFile = join(workspace, 'huge.csv')
    writeFileSync(hugeFile, `a\n${'x'.repeat(RICH_UI_LIMITS.maxFileBytes + 32)}`, 'utf8')
    expect(resolveRichUiSource(workspace, workspace, { kind: 'workspace_file', path: 'huge.csv', format: 'csv' }))
      .toEqual({ status: 'degraded', reason: 'source_too_large' })
  })

  it('parses CSV, JSON, and JSONL into typed columns and detects version drift and author archive on page reads', async () => {
    const { workspace, store, native, bot, binding, runtime } = setup()
    const csvPath = join(workspace, 'scores.csv')
    writeFileSync(csvPath, 'name,score,ok\nalpha,10,true\nbeta,20,false\ngamma,30,true\n', 'utf8')
    writeFileSync(join(workspace, 'items.json'), JSON.stringify([{ k: 'a', n: 1 }, { k: 'b', n: 2 }]), 'utf8')
    writeFileSync(join(workspace, 'events.jsonl'), '{"day":"2026-11-01","count":5}\n{"day":"2026-11-02","count":9}\n', 'utf8')

    const created = await executeRichUiTool(store, runtime, {
      items: [
        { key: 'csv_t', type: 'table', componentVersion: 1, params: {}, source: { kind: 'workspace_file', path: 'scores.csv', format: 'csv' } },
        { key: 'json_t', type: 'table', componentVersion: 1, params: {}, source: { kind: 'workspace_file', path: 'items.json', format: 'json' } },
        { key: 'jsonl_t', type: 'chart', componentVersion: 1, params: { kind: 'line' }, fields: { x: 'day', y: ['count'] }, source: { kind: 'workspace_file', path: 'events.jsonl', format: 'jsonl' } },
      ],
    }, { callId: 'call-ds', agent: { session: { id: binding.dshSessionId } } })

    const views = await listRichUiViews(store, { scope: { kind: 'binding', bindingId: binding.bindingId } }, native)
    const csvItem = views[0]!.items[0]!
    expect(csvItem.dataset?.columns).toEqual([
      { name: 'name', kind: 'text' },
      { name: 'score', kind: 'number' },
      { name: 'ok', kind: 'bool' },
    ])

    const page1 = readRichUiDataset(store, {
      viewId: created.viewId, itemId: csvItem.itemId, offset: 0, limit: 2,
      expectedSourceVersion: csvItem.dataset!.sourceVersion,
    })
    expect(page1).toEqual({
      status: 'ok',
      sourceVersion: csvItem.dataset!.sourceVersion,
      rows: [['alpha', 10, true], ['beta', 20, false]],
      offset: 0,
      total: 3,
      nextOffset: 2,
    })

    // File edits invalidate expectedSourceVersion immediately.
    writeFileSync(csvPath, 'name,score,ok\nalpha,99,true\n', 'utf8')
    const stale = readRichUiDataset(store, {
      viewId: created.viewId, itemId: csvItem.itemId, offset: 0, limit: 2,
      expectedSourceVersion: csvItem.dataset!.sourceVersion,
    })
    expect(stale.status).toBe('stale')
    if (stale.status === 'stale') {
      expect(stale.currentSourceVersion).not.toBe(csvItem.dataset!.sourceVersion)
    }

    // Archiving the author immediately revokes dataset reads.
    const jsonItem = views[0]!.items[1]!
    const peer = createBot(store, {
      name: 'Backup', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low',
    })
    await archiveBot(store, native, bot.botId, peer.botId, bot.version)
    expect(readRichUiDataset(store, {
      viewId: created.viewId, itemId: jsonItem.itemId, offset: 0, limit: 10,
      expectedSourceVersion: jsonItem.dataset!.sourceVersion,
    })).toEqual({ status: 'denied', reason: 'access_revoked' })
  })

  it('caps single page responses at 256 KB and clamps limit to maxPageRows', async () => {
    const { workspace, store, native, binding, runtime } = setup()
    const payload = 'a'.repeat(4000)
    const lines = ['text', ...Array.from({ length: 120 }, (_, i) => `"${i}-${payload}"`)]
    writeFileSync(join(workspace, 'wide.csv'), lines.join('\n'), 'utf8')

    const created = await executeRichUiTool(store, runtime, {
      items: [{ key: 'wide', type: 'table', componentVersion: 1, params: {}, source: { kind: 'workspace_file', path: 'wide.csv', format: 'csv' } }],
    }, { callId: 'call-wide', agent: { session: { id: binding.dshSessionId } } })

    const view = (await listRichUiViews(store, { scope: { kind: 'binding', bindingId: binding.bindingId } }, native))[0]!
    const item = view.items[0]!
    const page = readRichUiDataset(store, {
      viewId: created.viewId, itemId: item.itemId, offset: 0, limit: 500,
      expectedSourceVersion: item.dataset!.sourceVersion,
    })
    expect(page.status).toBe('ok')
    if (page.status === 'ok') {
      expect(page.rows.length).toBeGreaterThan(0)
      expect(page.rows.length).toBeLessThan(120)
      expect(page.nextOffset).toBe(page.rows.length)
      expect(Buffer.byteLength(JSON.stringify(page), 'utf8')).toBeLessThanOrEqual(RICH_UI_LIMITS.maxPageBytes)
    }
  })
})
