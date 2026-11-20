import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { actionId } from '@exodus/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { insertBinding } from '../src/bindings.ts'
import { createBot } from '../src/identity.ts'
import { archiveBot } from '../src/lifecycle.ts'
import { reconcileRichUiAction, submitRichUiAction } from '../src/rich-ui-actions.ts'
import { attachRichUiRuntime } from '../src/rich-ui-schema.ts'
import { executeRichUiTool } from '../src/rich-ui-tool.ts'
import { listRichUiViews } from '../src/rich-ui-views.ts'
import { projectRoomSessionEvent, projectRoomStreamFrame } from '../src/room-stream-projection.ts'
import { createRoom, handoffCoordinator, removeRoomMember } from '../src/rooms.ts'
import { HostStore } from '../src/store.ts'
import { bindTurnSnapshot } from '../src/turn-bindings.ts'
import { cancelWorkItemAndStop } from '../src/queue.ts'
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
  const workspace = mkdtempSync(join(tmpdir(), 'exodus-rui-act-'))
  dirs.push(workspace)
  const store = new HostStore(':memory:')
  stores.push(store)
  const native = new FakeNative()
  const alpha = createBot(store, {
    name: 'Alpha', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low',
  })
  const beta = createBot(store, {
    name: 'Beta', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low',
  })
  const alphaMain = insertBinding(store, { kind: 'bot_main', botId: alpha.botId, dshSessionId: 'sess-alpha', cwd: workspace })
  native.ensureSession(alphaMain.dshSessionId, workspace)
  const runtime = { native, workspaceRoot: () => workspace }
  attachRichUiRuntime(store, runtime)
  return { workspace, store, native, alpha, beta, alphaMain, runtime }
}

describe('rich UI author-bound actions, privacy, idempotency, and live re-checks', () => {
  it('routes Room submits back to original author after Coordinator handoff, writes zero room_messages, and suppresses restricted reply projection', async () => {
    const { workspace, store, native, alpha, beta, runtime } = setup()
    const { room } = createRoom(store, {
      requestId: 'room-1', name: 'Ops', coordinatorBotId: alpha.botId, initialBotIds: [beta.botId],
    })
    const alphaRoom = insertBinding(store, {
      kind: 'room_member', botId: alpha.botId, roomId: room.roomId, dshSessionId: 'sess-room-alpha', cwd: workspace,
    })
    native.ensureSession(alphaRoom.dshSessionId, workspace)

    const toolRes = await executeRichUiTool(store, runtime, {
      items: [{ key: 'form1', type: 'form', componentVersion: 1, params: { fields: [{ kind: 'text', key: 'secret_note', label: 'Note' }] } }],
    }, { callId: 'call-room-form', agent: { session: { id: alphaRoom.dshSessionId } } })

    // Restrict view audience to bot_private so private form replies must never project into public room_messages.
    store.db.prepare('UPDATE rich_ui_views SET audience_json = ? WHERE view_id = ?')
      .run(JSON.stringify({ kind: 'bot_private', roomId: null, allowedBotIds: [alpha.botId] }), toolRes.viewId)

    // Handoff Coordinator from Alpha to Beta before user clicks Submit.
    handoffCoordinator(store, room.roomId, beta.botId, room.version)

    const receipt = await submitRichUiAction(store, {
      actionId: actionId('act-room-1'),
      viewId: toolRes.viewId,
      itemId: toolRes.items[0]!.itemId,
      kind: 'submit',
      stateDelta: { secret_note: 'private-field-value' },
      sourceVersion: null,
      actionSchemaVersion: 1,
    })

    expect(receipt).toMatchObject({
      status: 'accepted',
      actionId: 'act-room-1',
      requestId: 'ui:act-room-1',
      routedBindingId: alphaRoom.bindingId,
    })
    // Private delivery wrote zero room_messages and zero seq.
    expect(store.db.prepare('SELECT room_message_id FROM room_messages').all()).toEqual([])
    expect(native.promptLog).toHaveLength(1)
    expect(native.promptLog[0]!.sessionId).toBe(alphaRoom.dshSessionId)
    expect(native.promptLog[0]!.text).toContain('[界面提交 ')
    expect(native.promptLog[0]!.text).toContain('private-field-value')

    // Simulate turn binding and reply streaming/commit on Alpha's room session: must NOT leak into room_messages.
    bindTurnSnapshot(store, alphaRoom.dshSessionId, 1, 'ui:act-room-1', {
      providerId: 'exodus-fake', modelId: 'fake-model', effort: 'low', cwd: workspace,
      fileRefs: [], bindingId: alphaRoom.bindingId, coordinatorRoleVersion: '0', workspaceRoot: workspace,
    })
    projectRoomStreamFrame(store, alphaRoom.dshSessionId, { type: 'start', attemptId: 'att-1', revision: 1, turn: 1, step: 1 })
    projectRoomStreamFrame(store, alphaRoom.dshSessionId, {
      type: 'chunk', attemptId: 'att-1', revision: 1, index: 0, time: Date.now(),
      chunk: { type: 'text-delta', index: 0, text: 'Private echo: private-field-value' },
    })
    projectRoomSessionEvent(store, alphaRoom.dshSessionId, {
      seq: 5, type: 'assistant/message',
      data: { turn: 1, step: 1, message: { id: 'msg-priv', content: [{ type: 'text', text: 'Private echo: private-field-value' }] } },
    })
    expect(store.db.prepare('SELECT room_message_id FROM room_messages').all()).toEqual([])

    // Removing Alpha from the Room blocks subsequent submits with room_member_removed.
    removeRoomMember(store, { roomId: room.roomId, botId: alpha.botId, expectedVersion: room.version + 1 })
    const removedReceipt = await submitRichUiAction(store, {
      actionId: actionId('act-room-2'),
      viewId: toolRes.viewId,
      itemId: toolRes.items[0]!.itemId,
      kind: 'submit',
      stateDelta: { secret_note: 'after-removal' },
      sourceVersion: null,
      actionSchemaVersion: 1,
    })
    expect(removedReceipt).toEqual({ status: 'rejected', actionId: 'act-room-2', reason: 'room_member_removed' })
  })

  it('enforces idempotency, payload_conflict, and lost-receipt reconcile without creating a second Turn', async () => {
    const { store, native, alphaMain, runtime } = setup()
    const toolRes = await executeRichUiTool(store, runtime, {
      items: [{ key: 'ch', type: 'choice', componentVersion: 1, params: { options: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }] } }],
    }, { callId: 'call-idem-act', agent: { session: { id: alphaMain.dshSessionId } } })

    const first = await submitRichUiAction(store, {
      actionId: actionId('act-1'),
      viewId: toolRes.viewId,
      itemId: toolRes.items[0]!.itemId,
      kind: 'submit',
      stateDelta: { value: 'a' },
      sourceVersion: null,
      actionSchemaVersion: 1,
    })
    expect(first.status).toBe('accepted')

    // Double click with same actionId + same payload returns exact stored receipt, zero extra prompts.
    const dup = await submitRichUiAction(store, {
      actionId: actionId('act-1'),
      viewId: toolRes.viewId,
      itemId: toolRes.items[0]!.itemId,
      kind: 'submit',
      stateDelta: { value: 'a' },
      sourceVersion: null,
      actionSchemaVersion: 1,
    })
    expect(dup).toEqual(first)
    expect(native.promptLog).toHaveLength(1)

    // Same actionId with different payload returns payload_conflict.
    const conflict = await submitRichUiAction(store, {
      actionId: actionId('act-1'),
      viewId: toolRes.viewId,
      itemId: toolRes.items[0]!.itemId,
      kind: 'submit',
      stateDelta: { value: 'b' },
      sourceVersion: null,
      actionSchemaVersion: 1,
    })
    expect(conflict).toEqual({ status: 'rejected', actionId: 'act-1', reason: 'payload_conflict' })

    // Lost receipt: native fails response after prompt or unknown lookup -> reconcile recovers without second prompt.
    native.failNextPrompt = true
    native.unknownLookup = true
    const uncertain = await submitRichUiAction(store, {
      actionId: actionId('act-lost'),
      viewId: toolRes.viewId,
      itemId: toolRes.items[0]!.itemId,
      kind: 'submit',
      stateDelta: { value: 'b' },
      sourceVersion: null,
      actionSchemaVersion: 1,
    })
    expect(uncertain).toEqual({ status: 'unknown_pending_reconcile', actionId: 'act-lost', requestId: 'ui:act-lost' })

    // Now simulate native already accepted 'ui:act-lost' before transport dropped.
    native.unknownLookup = false
    native.sessions.get(alphaMain.dshSessionId)!.prompts.push('ui:act-lost')
    const reconciled = await reconcileRichUiAction(store, { actionId: actionId('act-lost') })
    expect(reconciled.status).toBe('accepted')
    // Must reconcile via lookup without calling prompt again!
    expect(native.promptLog).toHaveLength(1)
  })

  it('routes worker cards to WorkItem.originBindingId and rejects closed work, source drift, invalid delta, and archived authors', async () => {
    const { workspace, store, native, alpha, beta, alphaMain, runtime } = setup()
    const csvPath = join(workspace, 'data.csv')
    writeFileSync(csvPath, 'k,v\na,1\n', 'utf8')

    const wi = createWorkItem(store, {
      requestId: 'wi-1', ownerBotId: alpha.botId, originBindingId: alphaMain.bindingId,
      title: 'Analyze', goal: 'Run check', acceptanceCriteria: 'Done',
    })
    const workerBinding = insertBinding(store, {
      kind: 'ephemeral_worker', botId: null, callerBotId: alpha.botId, workItemId: wi.workItemId,
      dshSessionId: 'sess-worker-1', cwd: workspace,
    })
    native.ensureSession(workerBinding.dshSessionId, workspace)

    const toolRes = await executeRichUiTool(store, runtime, {
      items: [
        { key: 'tbl', type: 'table', componentVersion: 1, params: {}, source: { kind: 'workspace_file', path: 'data.csv', format: 'csv' } },
        { key: 'ex', type: 'excerpt', componentVersion: 1, params: { text: 'Read-only quote' } },
        { key: 'rg', type: 'range', componentVersion: 1, params: { min: 0, max: 10 } },
      ],
    }, { callId: 'call-wk', agent: { session: { id: workerBinding.dshSessionId } } })

    const view = (await listRichUiViews(store, { scope: { kind: 'binding', bindingId: workerBinding.bindingId } }, native))[0]!
    const tblVersion = view.items[0]!.dataset!.sourceVersion

    // Valid continue routes to alphaMain (originBindingId) annotated with workItemId, never ephemeral worker.
    const ok = await submitRichUiAction(store, {
      actionId: actionId('act-wk-ok'), viewId: toolRes.viewId, itemId: toolRes.items[0]!.itemId,
      kind: 'continue', stateDelta: { sortBy: 'v' }, sourceVersion: tblVersion, actionSchemaVersion: 1,
    })
    expect(ok.status).toBe('accepted')
    if (ok.status === 'accepted') expect(ok.routedBindingId).toBe(alphaMain.bindingId)
    expect(native.promptLog[0]!.sessionId).toBe(alphaMain.dshSessionId)
    expect(native.promptLog[0]!.text).toContain(`workItem=${wi.workItemId}`)

    // Non-interactive item rejected.
    expect(await submitRichUiAction(store, {
      actionId: actionId('act-ro'), viewId: toolRes.viewId, itemId: toolRes.items[1]!.itemId,
      kind: 'submit', stateDelta: {}, sourceVersion: null, actionSchemaVersion: 1,
    })).toEqual({ status: 'rejected', actionId: 'act-ro', reason: 'view_not_interactive' })

    // Unsupported actionSchemaVersion rejected.
    expect(await submitRichUiAction(store, {
      actionId: actionId('act-ver'), viewId: toolRes.viewId, itemId: toolRes.items[2]!.itemId,
      kind: 'submit', stateDelta: { value: 5 }, sourceVersion: null, actionSchemaVersion: 99,
    })).toEqual({ status: 'rejected', actionId: 'act-ver', reason: 'action_schema_unsupported' })

    // Out-of-bounds stateDelta rejected.
    expect(await submitRichUiAction(store, {
      actionId: actionId('act-bad-range'), viewId: toolRes.viewId, itemId: toolRes.items[2]!.itemId,
      kind: 'submit', stateDelta: { value: 999 }, sourceVersion: null, actionSchemaVersion: 1,
    })).toEqual({ status: 'rejected', actionId: 'act-bad-range', reason: 'state_delta_invalid' })

    // Source file edit -> source_version_drift.
    writeFileSync(csvPath, 'k,v\na,2\n', 'utf8')
    expect(await submitRichUiAction(store, {
      actionId: actionId('act-drift'), viewId: toolRes.viewId, itemId: toolRes.items[0]!.itemId,
      kind: 'continue', stateDelta: { sortBy: 'v' }, sourceVersion: tblVersion, actionSchemaVersion: 1,
    })).toEqual({ status: 'rejected', actionId: 'act-drift', reason: 'source_version_drift' })

    // Cancelled work item -> work_item_closed.
    await cancelWorkItemAndStop(store, native, { workItemId: wi.workItemId, expectedVersion: wi.version })
    expect(await submitRichUiAction(store, {
      actionId: actionId('act-closed'), viewId: toolRes.viewId, itemId: toolRes.items[2]!.itemId,
      kind: 'submit', stateDelta: { value: 5 }, sourceVersion: null, actionSchemaVersion: 1,
    })).toEqual({ status: 'rejected', actionId: 'act-closed', reason: 'work_item_closed' })

    // Archived author -> author_archived.
    await archiveBot(store, native, alpha.botId, beta.botId, alpha.version)
    expect(await submitRichUiAction(store, {
      actionId: actionId('act-arch'), viewId: toolRes.viewId, itemId: toolRes.items[2]!.itemId,
      kind: 'submit', stateDelta: { value: 5 }, sourceVersion: null, actionSchemaVersion: 1,
    })).toEqual({ status: 'rejected', actionId: 'act-arch', reason: 'author_archived' })
  })
})
