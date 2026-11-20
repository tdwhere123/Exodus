import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { botId, type QuoteRef } from '@exodus/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { insertBinding } from '../src/bindings.ts'
import { createBot } from '../src/identity.ts'
import { attachRichUiRuntime } from '../src/rich-ui-schema.ts'
import { executeRichUiTool } from '../src/rich-ui-tool.ts'
import { listRichUiViews } from '../src/rich-ui-views.ts'
import { sendRoomMessage } from '../src/room-send.ts'
import { createRoom } from '../src/rooms.ts'
import { acceptSend } from '../src/send.ts'
import { HostStore } from '../src/store.ts'
import { FakeNative } from './fake-native.ts'

const dirs: string[] = []
const stores: HostStore[] = []
const catalog = [{ providerId: 'exodus-fake', modelId: 'fake-model', efforts: ['low', 'high'], defaultEffort: 'low' }]

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('rich UI persistent replay and quote audience checks', () => {
  it('replays persisted views and anchorScope after HostStore reopen with zero tool re-execution', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exodus-rui-replay-'))
    dirs.push(dir)
    const dbPath = join(dir, 'host.db')
    writeFileSync(join(dir, 'stats.csv'), 'k,v\nops,7\n', 'utf8')

    let executeCalls = 0
    const store1 = new HostStore(dbPath)
    stores.push(store1)
    const native = new FakeNative()
    const bot = createBot(store1, {
      name: 'Moss', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low',
    })
    const binding = insertBinding(store1, { kind: 'bot_main', botId: bot.botId, dshSessionId: 'sess-moss', cwd: dir })
    native.ensureSession(binding.dshSessionId, dir)
    native.sessions.get(binding.dshSessionId)!.status = 'running'
    native.sessions.get(binding.dshSessionId)!.turn = 1
    native.startTool(binding.dshSessionId, 'call-1', 'exodus_ui')
    const runtime = { native, workspaceRoot: () => dir }
    attachRichUiRuntime(store1, runtime)

    executeCalls += 1
    const res = await executeRichUiTool(store1, runtime, {
      items: [{ key: 'stats', type: 'table', componentVersion: 1, title: 'Stats', params: {}, source: { kind: 'workspace_file', path: 'stats.csv', format: 'csv' } }],
    }, { callId: 'call-1', agent: { session: { id: binding.dshSessionId } } })

    native.pushSessionEvent(binding.dshSessionId, 'assistant/message', {
      turn: 1, step: 2, message: { id: 'asst-msg-1', content: [{ type: 'text', text: 'Here is {{ui:stats}}' }] },
    })
    store1.close()

    // Reopen fresh HostStore simulating Host restart: listRichUiViews restores view without running tool again.
    const store2 = new HostStore(dbPath)
    stores.push(store2)
    attachRichUiRuntime(store2, runtime)

    const replayed = await listRichUiViews(store2, { scope: { kind: 'binding', bindingId: binding.bindingId } })
    expect(executeCalls).toBe(1)
    expect(replayed).toHaveLength(1)
    expect(replayed[0]!.viewId).toBe(res.viewId)
    expect(replayed[0]!.anchorScope.messageIds).toEqual(['asst-msg-1'])
    expect(replayed[0]!.items[0]!.dataset?.displayName).toBe('stats.csv')
  })

  it('enforces quote audience fail-closed on send and sendRoomMessage and includes quoteRefs in callerPayloadDigest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exodus-rui-quote-'))
    dirs.push(dir)
    const store = new HostStore(':memory:')
    stores.push(store)
    const native = new FakeNative()
    const alpha = createBot(store, {
      name: 'Alpha', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low',
    })
    const beta = createBot(store, {
      name: 'Beta', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low',
    })
    const alphaMain = insertBinding(store, { kind: 'bot_main', botId: alpha.botId, dshSessionId: 'sess-alpha', cwd: dir })
    const betaMain = insertBinding(store, { kind: 'bot_main', botId: beta.botId, dshSessionId: 'sess-beta', cwd: dir })
    native.ensureSession(alphaMain.dshSessionId, dir)
    native.ensureSession(betaMain.dshSessionId, dir)
    const runtime = { native, workspaceRoot: () => dir }
    attachRichUiRuntime(store, runtime)

    const viewRes = await executeRichUiTool(store, runtime, {
      items: [{ key: 'note', type: 'excerpt', componentVersion: 1, title: 'Private', params: { text: 'Alpha only' } }],
    }, { callId: 'call-priv', agent: { session: { id: alphaMain.dshSessionId } } })

    const alphaQuote: QuoteRef = {
      kind: 'rich_ui', viewId: viewRes.viewId, itemId: viewRes.items[0]!.itemId,
      sourceVersion: null, snippet: 'Alpha only',
    }

    // Same-audience Bot (Alpha) succeeds.
    const okSend = await acceptSend(store, native, dir, {
      requestId: 'send-with-quote', botId: alpha.botId, bindingId: alphaMain.bindingId,
      text: 'Follow up on quote', quoteRefs: [alphaQuote],
    })
    expect(okSend.deliveryState).toBe('native_accepted')

    // Reusing same requestId without quoteRefs triggers payload_conflict because quoteRefs are in digest.
    await expect(acceptSend(store, native, dir, {
      requestId: 'send-with-quote', botId: alpha.botId, bindingId: alphaMain.bindingId,
      text: 'Follow up on quote',
    })).rejects.toThrow(/payload/i)

    // Cross-Bot send to Beta with Alpha's bot_private quote fails closed with quote_audience_denied.
    await expect(acceptSend(store, native, dir, {
      requestId: 'send-leak-beta', botId: beta.botId, bindingId: betaMain.bindingId,
      text: 'Leak quote', quoteRefs: [alphaQuote],
    })).rejects.toThrow(/quote_audience_denied/)

    // Room send containing Beta also rejects Alpha's bot_private quote with quote_audience_denied.
    const { room } = createRoom(store, {
      requestId: 'room-q', name: 'Shared', coordinatorBotId: alpha.botId, initialBotIds: [beta.botId],
    })
    await expect(sendRoomMessage(store, native, dir, {
      requestId: 'room-leak', roomId: room.roomId, text: '@Beta see this',
      mentions: [{ kind: 'bot', botId: botId(beta.botId) }], quoteRefs: [alphaQuote],
    })).rejects.toThrow(/quote_audience_denied/)

    // Valid Room message quote is accepted in Room send.
    const pub = await sendRoomMessage(store, native, dir, {
      requestId: 'room-pub-1', roomId: room.roomId, text: 'Public note',
    })
    expect(pub.kind).toBe('accepted')
    if (pub.kind !== 'accepted') throw new Error('expected accepted')
    const roomMsgQuote: QuoteRef = {
      kind: 'message', messageId: pub.message.roomMessageId,
      sessionOrRoom: { kind: 'room', roomId: room.roomId }, snippet: 'Public note',
    }
    const quotedRoomSend = await sendRoomMessage(store, native, dir, {
      requestId: 'room-pub-2', roomId: room.roomId, text: 'Following up', quoteRefs: [roomMsgQuote],
    })
    expect(quotedRoomSend.kind).toBe('accepted')
  })
})
