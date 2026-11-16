import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import type { NativeDeliveryPort } from '@exodus/protocol'
import { bootExodusHost } from '../src/boot.ts'
import { HostNativeDelivery } from '../src/delivery-port.ts'
import { insertBinding, mainBindingForBot } from '../src/bindings.ts'
import { acceptSend } from '../src/send.ts'

const [home, window] = process.argv.slice(2)
if (!home || !window) throw new Error('crash fixture requires home and window')
const { host, chain } = await bootExodusHost(home)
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
