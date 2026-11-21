import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import type { NativeDeliveryPort } from '@exodus/protocol'
import { bootExodusHost } from '../src/boot.ts'
import { HostNativeDelivery } from '../src/delivery-port.ts'
import { insertBinding, mainBindingForBot } from '../src/bindings.ts'
import { sendRoomMessage } from '../src/room-send.ts'
import { acceptSend } from '../src/send.ts'
import { cancelWorkItem } from '../src/work-items.ts'

const [home, window] = process.argv.slice(2)
if (!home || !window) throw new Error('crash fixture requires home and window')
const { host, chain } = await bootExodusHost(home, { testFakeProvider: true })
const bot = await host.createBot({ requestId: 'crash-bot', name: 'Crash fixture', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
writeFileSync(join(home, 'identity.json'), JSON.stringify({ botId: bot.botId }))
chain.adapter.responder = async function* () {
  appendFileSync(join(home, 'provider-calls.jsonl'), JSON.stringify({ process: 'worker' }) + '\n')
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'block-end', index: 0, block: { type: 'text', text: 'crash fixture result' } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
function crash(stage: string): never {
  writeFileSync(join(home!, 'crash-stage'), stage)
  process.exit(73) // Intentionally no disposal: real WAL rollback and OS writer release.
}
if (window === 'room_multi_recipient_crash') {
  const beta = await host.createBot({ requestId: 'crash-beta', name: 'Beta', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
  const gamma = await host.createBot({ requestId: 'crash-gamma', name: 'Gamma', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
  const { room } = host.createRoom({ requestId: 'crash-room', name: 'CrashRoom', initialBotIds: [beta.botId, gamma.botId], coordinatorBotId: bot.botId })
  writeFileSync(join(home, 'identity.json'), JSON.stringify({ botId: bot.botId, betaId: beta.botId, gammaId: gamma.botId, roomId: room.roomId }))
  let markBReady!: () => void
  const bReady = new Promise<void>(resolve => { markBReady = resolve })
  const port: NativeDeliveryPort = {
    async reconcile(input) { return new HostNativeDelivery(host.store, host.native).reconcile(input) },
    async submit(input) {
      if (input.nativeRequestId.endsWith(beta.botId)) {
        const { runTrustedNative } = await import('../src/native-runtime.ts')
        await runTrustedNative(input.nativeRequestId, () => chain.ctx.sessionController.prompt({
          requestId: input.nativeRequestId as never, sessionId: input.dshSessionId as never, mode: input.mode,
          content: [{ type: 'text', text: input.text }],
        }, AbortSignal.timeout(10_000)))
        await chain.ctx.sessionPersistence.flush()
        markBReady()
        await new Promise<void>(() => undefined)
      }
      await bReady
      crash(window)
    },
  }
  await sendRoomMessage(host.store, host.native, home, { requestId: 'room-multi-crash', roomId: room.roomId, text: '@Beta @Gamma' }, port)
  throw new Error('room multi-recipient crash window was not reached')
}
if (window === 'room_streaming_crash' || window === 'room_streaming_empty_crash') {
  const { room } = host.createRoom({ requestId: 'crash-room-stream', name: 'StreamRoom', coordinatorBotId: bot.botId })
  writeFileSync(join(home, 'identity.json'), JSON.stringify({ botId: bot.botId, roomId: room.roomId }))
  chain.adapter.responder = async function* () {
    if (window === 'room_streaming_crash') {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'partial-stream-' }
    }
    await chain.ctx.sessionPersistence.flush()
    crash(window)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  await host.sendRoomMessage({ requestId: 'room-stream-msg', roomId: room.roomId, text: 'start streaming' })
  const sess = (host.store.db.prepare("SELECT dsh_session_id FROM session_bindings WHERE kind = 'room_member' AND room_id = ?").get(room.roomId) as { dsh_session_id: string }).dsh_session_id
  await chain.ctx.agents.get(sess as never)?.whenIdle()
  throw new Error('room streaming crash window was not reached')
}
if (window.startsWith('worker_')) {
  const origin = mainBindingForBot(host.store, bot.botId)!
  const item = host.createWorkItem({
    requestId: 'crash-work', ownerBotId: bot.botId, originBindingId: origin.bindingId,
    title: 'Crash work', goal: 'Survive reboot', acceptanceCriteria: 'one turn',
  })
  writeFileSync(join(home, 'identity.json'), JSON.stringify({ botId: bot.botId, workItemId: item.workItemId }))
  if (window === 'worker_before_native_create') {
    host.native.createWorkerSession = async () => crash(window)
  }
  if (window === 'worker_accepted_before_writeback') {
    const prompt = host.native.prompt.bind(host.native)
    host.native.prompt = async input => {
      const result = await prompt(input)
      await chain.ctx.sessionPersistence.flush()
      crash(window)
      return result
    }
  }
  if (window === 'worker_turn_complete_before_writeback') {
    const transact = host.store.transact.bind(host.store)
    host.store.transact = fn => transact(() => {
      const value = fn()
      if (host.store.db.prepare("SELECT 1 FROM work_attempts WHERE status = 'completed'").get() !== undefined) {
        throw new Error('rollback completed writeback')
      }
      return value
    })
  }
  if (window === 'worker_tool_started' || window === 'worker_cancelled_without_receipt') {
    chain.ctx.tools.register(defineTool({
      name: 'crash_write', description: 'Start an external write then die.', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() {
        appendFileSync(join(home, 'provider-calls.jsonl'), JSON.stringify({ process: 'worker', tool: 'crash_write' }) + '\n')
        await chain.ctx.sessionPersistence.flush()
        if (window === 'worker_cancelled_without_receipt') {
          cancelWorkItem(host.store, item.workItemId, host.getWorkItem(item.workItemId).version, 'crash after cancel intent')
        }
        crash(window)
        return 'wrote'
      },
    }))
    chain.adapter.responder = async function* () {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('crash-write'), name: 'crash_write', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    }
  }
  try {
    const receipt = await host.dispatchWorker({
      requestId: 'crash-worker', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'one durable worker turn',
      ...(['worker_before_native_create', 'worker_cancelled_without_receipt'].includes(window) ? { cwd: home } : {}),
    })
    writeFileSync(join(home, 'identity.json'), JSON.stringify({
      botId: bot.botId, workItemId: item.workItemId, sessionId: receipt.binding.dshSessionId, attemptId: receipt.attempt.attemptId,
    }))
    await chain.ctx.agents.get(receipt.binding.dshSessionId as never)?.whenIdle()
  } catch {
    await chain.ctx.sessionPersistence.flush()
    crash(window)
  }
  await chain.ctx.sessionPersistence.flush()
  crash(window)
}
if (window === 'fork_before_native_create' || window === 'fork_second_turn_started') {
  const origin = mainBindingForBot(host.store, bot.botId)!
  await host.send({ requestId: 'source-turn', botId: bot.botId, text: 'complete the source Turn' })
  const source = chain.ctx.agents.get(origin.dshSessionId as never)!
  await source.whenIdle()
  const cut = source.session.snapshotEvents().findLast(event => event.type === 'turn/end')!
  const item = host.createWorkItem({
    requestId: 'fork-work', ownerBotId: bot.botId, originBindingId: origin.bindingId,
    title: 'Fork crash fixture', goal: 'Preserve the true Turn boundary', acceptanceCriteria: 'one active Turn',
  })
  writeFileSync(join(home, 'identity.json'), JSON.stringify({ botId: bot.botId, workItemId: item.workItemId }))
  if (window === 'fork_before_native_create') host.native.createForkSession = async () => crash(window)
  const forked = await host.forkSession({
    requestId: 'crash-fork', workItemId: item.workItemId, sourceBindingId: origin.bindingId,
    cutSeq: Number(cut.seq), taskBrief: 'complete the first Fork Turn', cwd: home,
  })
  const child = chain.ctx.agents.get(forked.binding.dshSessionId as never)!
  await child.whenIdle()
  await chain.ctx.sessionPersistence.flush()
  chain.adapter.responder = async function* () {
    await chain.ctx.sessionPersistence.flush()
    crash(window)
  }
  await host.send({ requestId: 'fork-followup', botId: bot.botId, bindingId: forked.binding.bindingId, text: 'interrupt the second Fork Turn', cwd: home })
  await child.whenIdle()
  throw new Error('Fork crash window was not reached')
}
if (window === 'before_commit') {
  const transact = host.store.transact.bind(host.store)
  host.store.transact = fn => transact(() => {
    const value = fn()
    if (host.store.db.prepare('SELECT 1 FROM accepted_requests WHERE request_id=?').get('crash-request') !== undefined) crash(window)
    return value
  })
}
if (window === 'during_delete') {
  const binding = mainBindingForBot(host.store, bot.botId)!
  await host.send({ requestId: 'before-delete', botId: bot.botId, text: 'private native history' })
  await chain.ctx.agents.get(binding.dshSessionId as never)!.whenIdle()
  const second = await host.native.createSession(null)
  host.store.transact(() => insertBinding(host.store, { kind: 'bot_fork', botId: bot.botId, dshSessionId: second, cwd: null, parentBindingId: binding.bindingId, cutPointRef: 'closed-fixture' }))
  const uploaded = await chain.ctx.get('fileUploads').upload(chain.ctx.agents.get(binding.dshSessionId as never), { data: Buffer.from('private upload before crash').toString('base64'), name: 'private.txt' }, AbortSignal.timeout(10_000))
  writeFileSync(join(home, 'cleanup-identity.json'), JSON.stringify({ privatePath: chain.ctx.attachments.fileHostPath(uploaded.file) }))
  const remove = host.native.deletePrivateSession.bind(host.native)
  host.native.deletePrivateSession = async id => { await remove(id); crash(window) }
  await host.permanentlyDelete(bot.botId)
  throw new Error('lifecycle crash did not occur')
}
if (['queued_fifo', 'queued_emergency', 'steer_only', 'steer_only_emergency', 'queue_edit', 'queue_remove'].includes(window)) {
  let signalStarted!: () => void
  const started = new Promise<void>(resolve => { signalStarted = resolve })
  chain.adapter.responder = async function* () {
    appendFileSync(join(home, 'provider-calls.jsonl'), JSON.stringify({ process: 'worker', input: 'interrupted' }) + '\n')
    signalStarted()
    await new Promise<void>(() => undefined)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  await host.send({ requestId: 'interrupted', botId: bot.botId, text: 'interrupted effect must never replay' })
  await started
  if (window.startsWith('queue_')) {
    const binding = mainBindingForBot(host.store, bot.botId)!
    await host.send({ requestId: 'mutated-item', botId: bot.botId, text: 'pre-edit text must not revive' })
    await chain.ctx.sessionPersistence.flush()
    const item = host.queue(binding.bindingId).remaining[0]!
    const input = { bindingId: binding.bindingId, itemId: item.itemId, expectedVersion: item.version }
    if (window === 'queue_edit') await host.editQueued({ ...input, text: 'durably acknowledged replacement' })
    else await host.removeQueued(input)
    host.store.db.prepare('UPDATE workspace_settings SET global_emergency_stop=1 WHERE id=1').run()
    crash(window) // No explicit native flush after the successful command acknowledgement.
  }
  if (!window.startsWith('steer_only')) {
    await host.send({ requestId: 'queued-one', botId: bot.botId, text: 'safe FIFO one' })
    await host.send({ requestId: 'queued-two', botId: bot.botId, text: 'safe FIFO two' })
  }
  await host.send({ requestId: 'stranded-steer', botId: bot.botId, text: 'only for interrupted Turn', mode: 'steer', targetTurn: 1 })
  if (window.endsWith('emergency')) host.store.db.prepare('UPDATE workspace_settings SET global_emergency_stop=1 WHERE id=1').run()
  await chain.ctx.sessionPersistence.flush()
  crash(window)
}
const native = host.native
const delivery = new HostNativeDelivery(host.store, native)
const port: NativeDeliveryPort = {
  async reconcile(input) {
    if (window === 'after_business_commit') crash(window)
    if (window === 'archived_before_dispatch') { await host.archive(bot.botId); crash(window) }
    return delivery.reconcile(input)
  },
  async submit(input) {
    if (window === 'after_native_acceptance') {
      await chain.ctx.sessionController.prompt({
        requestId: input.nativeRequestId as never, sessionId: input.dshSessionId as never, mode: input.mode,
        content: [{ type: 'text', text: input.text }],
      }, AbortSignal.timeout(10_000))
      await chain.ctx.sessionPersistence.flush()
      crash(window)
    }
    const receipt = await delivery.submit(input)
    if (receipt.kind !== 'accepted') throw new Error('fixture did not cross native acceptance')
    if (window === 'after_native_receipt') crash(window)
    return receipt
  },
}
// The direct native-admission crash is still behind the same trusted Host scope.
if (window === 'after_native_acceptance') {
  const { runTrustedNative } = await import('../src/native-runtime.ts')
  await runTrustedNative('crash-request', () => acceptSend(host.store, native, home, { requestId: 'crash-request', botId: bot.botId, text: 'one durable native message' }, port))
} else {
  await acceptSend(host.store, native, home, { requestId: 'crash-request', botId: bot.botId, text: 'one durable native message' }, port)
}
throw new Error('crash window was not reached')
