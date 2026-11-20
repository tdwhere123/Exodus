import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { insertBinding } from '../src/bindings.ts'
import { createBot } from '../src/identity.ts'
import { archiveBot } from '../src/lifecycle.ts'
import { executeRichUiTool } from '../src/rich-ui-tool.ts'
import { listRichUiViews } from '../src/rich-ui-views.ts'
import { createRoom } from '../src/rooms.ts'
import { HostStore } from '../src/store.ts'
import { createWorkItem } from '../src/work-items.ts'
import { FakeNative } from './fake-native.ts'

const dirs: string[] = []
const stores: HostStore[] = []
const catalog = [{ providerId: 'exodus-fake', modelId: 'fake-model', efforts: ['low', 'high'], defaultEffort: 'low' }]

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup() {
  const workspace = mkdtempSync(join(tmpdir(), 'exodus-rui-tool-'))
  dirs.push(workspace)
  const store = new HostStore(':memory:')
  stores.push(store)
  const native = new FakeNative()
  const bot = createBot(store, {
    name: 'Moss', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low',
  })
  const binding = insertBinding(store, { kind: 'bot_main', botId: bot.botId, dshSessionId: 'sess-moss', cwd: workspace })
  native.ensureSession(binding.dshSessionId, workspace)
  const runtime = { native, workspaceRoot: () => workspace }
  return { workspace, store, native, bot, binding, runtime }
}

describe('exodus_ui host tool admission and batch persistence', () => {
  it('rejects whole-batch invalid arguments with zero persisted rows', async () => {
    const { store, binding, runtime } = setup()
    await expect(executeRichUiTool(store, runtime, {
      items: [
        { key: 'dup', type: 'metric', componentVersion: 1, params: {} },
        { key: 'dup', type: 'metric', componentVersion: 1, params: {} },
      ],
    }, { callId: 'call-bad', agent: { session: { id: binding.dshSessionId } } })).rejects.toThrow(/duplicate item key/)

    expect(store.db.prepare('SELECT view_id FROM rich_ui_views').all()).toEqual([])
    expect(store.db.prepare('SELECT item_id FROM rich_ui_items').all()).toEqual([])
  })

  it('degrades a single failing workspace file item independently while preserving ord and stripping host paths', async () => {
    const { workspace, store, binding, runtime } = setup()
    writeFileSync(join(workspace, 'metrics.csv'), 'label,value\nlatency,42\nerrors,0\n', 'utf8')
    writeFileSync(join(workspace, 'notes.md'), 'line one\nline two\n', 'utf8')

    const result = await executeRichUiTool(store, runtime, {
      items: [
        { key: 'ok_table', type: 'table', componentVersion: 1, title: 'OK', params: {}, source: { kind: 'workspace_file', path: 'metrics.csv', format: 'csv' } },
        { key: 'escaped', type: 'table', componentVersion: 1, title: 'Escaped', params: {}, source: { kind: 'workspace_file', path: '/etc/passwd', format: 'csv' } },
        { key: 'preview', type: 'document_preview', componentVersion: 1, title: 'Notes', params: { path: 'notes.md', range: { startLine: 1, endLine: 2 } } },
      ],
    }, { callId: 'call-mixed', agent: { session: { id: binding.dshSessionId } } })

    expect(result.items.map(i => ({ key: i.key, status: i.status, reason: i.degradedReason }))).toEqual([
      { key: 'ok_table', status: 'ready', reason: null },
      { key: 'escaped', status: 'degraded', reason: 'path_denied' },
      { key: 'preview', status: 'ready', reason: null },
    ])

    const views = await listRichUiViews(store, { scope: { kind: 'binding', bindingId: binding.bindingId } }, runtime.native)
    expect(views).toHaveLength(1)
    expect(views[0]!.items.map(i => i.ord)).toEqual([0, 1, 2])
    expect(views[0]!.items[0]!.dataset?.displayName).toBe('metrics.csv')
    expect(views[0]!.items[1]!.interactive).toBe(false)
    expect(Object.hasOwn(views[0]!.items[2]!.params, 'path')).toBe(false)
    expect(views[0]!.items[2]!.params.displayName).toBe('notes.md')
  })

  it('is idempotent on (dsh_session_id, call_id) and freezes routes for room_member and ephemeral_worker', async () => {
    const { workspace, store, native, bot, binding, runtime } = setup()
    const first = await executeRichUiTool(store, runtime, {
      items: [{ key: 'ch', type: 'choice', componentVersion: 1, params: { options: [{ label: 'Yes', value: 'yes' }] } }],
    }, { callId: 'call-idem', agent: { session: { id: binding.dshSessionId } } })
    const second = await executeRichUiTool(store, runtime, {
      items: [{ key: 'ch', type: 'choice', componentVersion: 1, params: { options: [{ label: 'Yes', value: 'yes' }] } }],
    }, { callId: 'call-idem', agent: { session: { id: binding.dshSessionId } } })
    expect(second).toEqual(first)
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM rich_ui_views').get()).toEqual({ n: 1 })

    const workItem = createWorkItem(store, {
      requestId: 'wi-req', ownerBotId: bot.botId, originBindingId: binding.bindingId,
      title: 'Check', goal: 'Check metrics', acceptanceCriteria: 'Done',
    })
    const workerBinding = insertBinding(store, {
      kind: 'ephemeral_worker', botId: null, callerBotId: bot.botId, workItemId: workItem.workItemId,
      dshSessionId: 'sess-worker', cwd: workspace,
    })
    native.ensureSession(workerBinding.dshSessionId, workspace)
    const workerRes = await executeRichUiTool(store, runtime, {
      items: [{ key: 'w_ch', type: 'choice', componentVersion: 1, params: { options: [{ label: 'Go', value: 'go' }] } }],
    }, { callId: 'call-worker', agent: { session: { id: workerBinding.dshSessionId } } })
    const workerViewRow = store.db.prepare(
      'SELECT route_binding_id, author_bot_id, work_item_id FROM rich_ui_views WHERE view_id = ?',
    ).get(workerRes.viewId) as { route_binding_id: string, author_bot_id: string, work_item_id: string }
    expect(workerViewRow).toEqual({
      route_binding_id: binding.bindingId,
      author_bot_id: bot.botId,
      work_item_id: workItem.workItemId,
    })

    const peer = createBot(store, {
      name: 'Linus', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low',
    })
    const { room } = createRoom(store, {
      requestId: 'room-req', name: 'Ops', coordinatorBotId: bot.botId, initialBotIds: [peer.botId],
    })
    const roomBinding = insertBinding(store, {
      kind: 'room_member', botId: bot.botId, roomId: room.roomId, dshSessionId: 'sess-room-moss', cwd: workspace,
    })
    native.ensureSession(roomBinding.dshSessionId, workspace)
    const roomRes = await executeRichUiTool(store, runtime, {
      items: [{ key: 'r_m', type: 'metric', componentVersion: 1, params: {} }],
    }, { callId: 'call-room', agent: { session: { id: roomBinding.dshSessionId } } })
    const roomViewRow = store.db.prepare('SELECT route_binding_id, audience_json FROM rich_ui_views WHERE view_id = ?')
      .get(roomRes.viewId) as { route_binding_id: string, audience_json: string }
    expect(roomViewRow.route_binding_id).toBe(roomBinding.bindingId)
    expect(JSON.parse(roomViewRow.audience_json)).toEqual({
      kind: 'room_shared', roomId: room.roomId, allowedBotIds: [bot.botId, peer.botId].sort(),
    })

    await archiveBot(store, native, peer.botId, null, peer.version)
    store.db.prepare(`UPDATE bots SET lifecycle_state = 'archived' WHERE bot_id = ?`).run(bot.botId)
    await expect(executeRichUiTool(store, runtime, {
      items: [{ key: 'denied', type: 'metric', componentVersion: 1, params: {} }],
    }, { callId: 'call-archived', agent: { session: { id: binding.dshSessionId } } })).rejects.toThrow()
  })
})
