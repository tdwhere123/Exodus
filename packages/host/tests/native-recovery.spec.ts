import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { build } from 'esbuild'
import { afterEach, expect, it } from 'vitest'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import { HostNativeDelivery } from '../src/delivery-port.ts'
import { getAcceptedRequest } from '../src/send.ts'
import { getBinding, mainBindingForBot } from '../src/bindings.ts'
import { lookupRpc, nativeEvents } from '../src/native-events.ts'
import { listActionRequired } from '../src/action-required.ts'
import { getWorkItem, listAttempts, listResultAnchors } from '../src/work-items.ts'
import { listWriteLeases } from '../src/workspace-write-gate.ts'

const entries: { home: string, chain?: ExodusHostChain }[] = []
afterEach(async () => {
  for (const entry of entries.splice(0)) {
    try { await entry.chain?.dispose() } finally { rmSync(entry.home, { recursive: true, force: true }) }
  }
})
let workerPath: string | undefined
async function worker() {
  if (workerPath !== undefined) return workerPath
  workerPath = resolve('packages/host/tests/.generated/native-crash-worker.mjs')
  mkdirSync(dirname(workerPath), { recursive: true })
  await build({ entryPoints: ['packages/host/tests/native-crash-worker.ts'], outfile: workerPath, bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node24', logLevel: 'silent' })
  return workerPath
}
for (const window of ['before_commit', 'after_business_commit', 'after_native_acceptance', 'after_native_receipt']) {
  it(`recovers ${window} from an abruptly exited process using the original native identity, never blind replay`, async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'crash-window-'))
    const entry: { home: string, chain?: ExodusHostChain } = { home }; entries.push(entry)
    const exited = spawnSync(process.execPath, [await worker(), home, window], { encoding: 'utf8', timeout: 20_000 })
    expect(exited.status, exited.stderr + exited.stdout).toBe(73)
    expect(readFileSync(join(home, 'crash-stage'), 'utf8')).toBe(window)
    const { botId } = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8')) as { botId: string }
    const restarted = await bootExodusHost(home, { testFakeProvider: true }); entry.chain = restarted
    const host = restarted.host
    const binding = mainBindingForBot(host.store, botId)!
    if (window === 'before_commit') expect(getAcceptedRequest(host.store, 'crash-request')).toBeUndefined()
    else expect(getAcceptedRequest(host.store, 'crash-request')?.deliveryState).toBe('native_accepted')
    const recovered = await host.send({ requestId: 'crash-request', botId, text: 'one durable native message' })
    expect(recovered.deliveryState).toBe('native_accepted')
    expect(await lookupRpc(restarted.chain.ctx, binding.dshSessionId, recovered.nativeRequestId)).toMatchObject({ kind: 'accepted', receiptRef: recovered.receiptRef })
    // Open/repair the cold native Session too, rather than claiming a JSONL read revives execution.
    const resolved = await restarted.chain.ctx.sessionController.resolveAgent(binding.dshSessionId as never)
    if ('error' in resolved) throw resolved.error
    await resolved.agent.whenIdle()
    const events = await nativeEvents(restarted.chain.ctx, binding.dshSessionId)
    expect(events.filter(event => event.type === 'turn/start')).toHaveLength(1)
    const acceptedInputs = new Set(events.flatMap(event => event.type === 'agent/inbox/spliced'
      ? event.data.inserted.filter(message => 'rpcId' in message.source && message.source.rpcId === 'crash-request').map(message => message.id) : []))
    expect(acceptedInputs.size).toBe(1)
    const callsPath = join(home, 'provider-calls.jsonl')
    const priorCalls = existsSync(callsPath) ? readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean).length : 0
    expect(priorCalls + restarted.chain.adapter.requests.length).toBeLessThanOrEqual(1)
    expect(host.store.db.prepare('SELECT text FROM outbox WHERE request_id=?').get('crash-request')).toMatchObject({ text: '' })
    await expect(host.send({ requestId: 'crash-request', botId, text: 'different payload' })).rejects.toThrow(/different payload/)
  }, 30_000)
}

it('does not dispatch a committed request cancelled by an archive before the crashed process resumes', async () => {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'crash-cancel-'))
  const entry: { home: string, chain?: ExodusHostChain } = { home }; entries.push(entry)
  const exited = spawnSync(process.execPath, [await worker(), home, 'archived_before_dispatch'], { encoding: 'utf8', timeout: 20_000 })
  expect(exited.status, exited.stderr).toBe(73)
  const { botId } = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8')) as { botId: string }
  const restarted = await bootExodusHost(home, { testFakeProvider: true }); entry.chain = restarted
  expect(getAcceptedRequest(restarted.host.store, 'crash-request')?.deliveryState).toBe('cancelled')
  expect(restarted.chain.adapter.requests).toHaveLength(0)
  expect((await restarted.host.send({ requestId: 'crash-request', botId, text: 'one durable native message' })).deliveryState).toBe('cancelled')
  expect(restarted.chain.adapter.requests).toHaveLength(0)
}, 30_000)

it('returns typed unknown delivery without blind submission and coalesces concurrent recovery behind one dispatch lease', async () => {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'unknown-delivery-'))
  const restarted = await bootExodusHost(home, { testFakeProvider: true }); entries.push({ home, chain: restarted })
  const host = restarted.host
  const bot = await host.createBot({ requestId: 'unknown-bot', name: 'Unknown', defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model' })
  const lookup = host.native.lookupRequest.bind(host.native)
  host.native.lookupRequest = async () => ({ kind: 'unknown' })
  const initial = await host.send({ requestId: 'uncertain', botId: bot.botId, text: 'recover safely' })
  expect(initial).toMatchObject({ deliveryState: 'unknown_pending_reconcile', receiptRef: null })
  const unknown = await Promise.all(Array.from({ length: 5 }, () => host.reconcile('uncertain')))
  expect(unknown.every(value => value.deliveryState === 'unknown_pending_reconcile')).toBe(true)
  expect(host.store.db.prepare('SELECT retry_count FROM outbox WHERE request_id=?').get('uncertain')).toMatchObject({ retry_count: 0 })
  expect(restarted.chain.adapter.requests).toHaveLength(0)
  const row = host.store.db.prepare('SELECT delivery_id,payload_digest FROM outbox WHERE request_id=?').get('uncertain') as { delivery_id: string, payload_digest: string }
  const port = new HostNativeDelivery(host.store, host.native)
  expect(await port.submit({ deliveryId: row.delivery_id, bindingId: initial.bindingId, dshSessionId: initial.dshSessionId, nativeRequestId: initial.nativeRequestId, payloadDigest: row.payload_digest, snapshot: initial.snapshot, text: 'forged body', mode: 'queue' })).toMatchObject({ kind: 'rejected' })
  expect(await port.reconcile({ dshSessionId: initial.dshSessionId, nativeRequestId: initial.nativeRequestId, payloadDigest: 'forged digest' })).toMatchObject({ kind: 'rejected' })
  expect(restarted.chain.adapter.requests).toHaveLength(0)
  const snapshot = host.events({ kind: 'resync' })
  if (snapshot.kind !== 'resync') throw new Error('expected recovery snapshot')
  expect(snapshot.snapshot.deliveries).toContainEqual({ requestId: 'uncertain', bindingId: initial.bindingId, deliveryState: 'unknown_pending_reconcile', receiptRef: null })
  host.native.lookupRequest = lookup
  const receipts = await Promise.all(Array.from({ length: 5 }, () => host.reconcile('uncertain')))
  expect(new Set(receipts.map(value => value.receiptRef)).size).toBe(1)
  const resolved = await restarted.chain.ctx.sessionController.resolveAgent(initial.dshSessionId as never)
  if ('error' in resolved) throw resolved.error
  await resolved.agent.whenIdle()
  expect(restarted.chain.adapter.requests).toHaveLength(1)
  expect(host.store.db.prepare('SELECT retry_count FROM outbox WHERE request_id=?').get('uncertain')).toMatchObject({ retry_count: 1 })
}, 30_000)

it('resumes per-session permanent deletion after a process dies after actual unlink but before its cleanup receipt commits', async () => {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'crash-delete-'))
  const entry: { home: string, chain?: ExodusHostChain } = { home }; entries.push(entry)
  const exited = spawnSync(process.execPath, [await worker(), home, 'during_delete'], { encoding: 'utf8', timeout: 20_000 })
  expect(exited.status, exited.stderr).toBe(73)
  const { botId } = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8')) as { botId: string }
  const { privatePath } = JSON.parse(readFileSync(join(home, 'cleanup-identity.json'), 'utf8')) as { privatePath: string }
  const restarted = await bootExodusHost(home, { testFakeProvider: true }); entry.chain = restarted
  expect(restarted.host.listBots().find(bot => bot.botId === botId)).toMatchObject({ lifecycleState: 'deleted_tombstone', name: 'Deleted', defaultProviderId: null })
  const targets = restarted.host.store.db.prepare('SELECT state FROM lifecycle_targets').all() as { state: string }[]
  expect(targets).toHaveLength(4)
  expect(targets.every(target => target.state === 'completed')).toBe(true)
  expect(await restarted.chain.ctx.sessionPersistence.list()).toHaveLength(0)
  expect(existsSync(privatePath)).toBe(false)
  expect(restarted.chain.adapter.requests).toHaveLength(0)
  await expect(restarted.host.restore(botId)).rejects.toThrow(/irreversible/)
}, 30_000)

for (const window of ['queue_edit', 'queue_remove']) {
  it(`persists acknowledged ${window} through immediate real process exit`, async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'queue-ack-crash-'))
    const entry: { home: string, chain?: ExodusHostChain } = { home }; entries.push(entry)
    const exited = spawnSync(process.execPath, [await worker(), home, window], { encoding: 'utf8', timeout: 20_000 })
    expect(exited.status, exited.stderr + exited.stdout).toBe(73)
    const { botId } = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8')) as { botId: string }
    const restarted = await bootExodusHost(home, { testFakeProvider: true }); entry.chain = restarted
    const id = mainBindingForBot(restarted.host.store, botId)!.dshSessionId
    const resolved = await restarted.chain.ctx.sessionController.resolveAgent(id as never)
    if ('error' in resolved) throw resolved.error
    const text = resolved.agent.inbox.nextTurn.flatMap(item => item.content.flatMap(part => part.type === 'text' ? [part.text] : []))
    expect(text).toEqual(window === 'queue_edit' ? ['durably acknowledged replacement'] : [])
    expect(restarted.chain.adapter.requests).toHaveLength(0)
  }, 30_000)
}

for (const window of ['steer_only', 'steer_only_emergency']) {
  it(`never carries a durable interrupted Steer into a successor when native FIFO was empty (${window})`, async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'steer-only-crash-'))
    const entry: { home: string, chain?: ExodusHostChain } = { home }; entries.push(entry)
    const exited = spawnSync(process.execPath, [await worker(), home, window], { encoding: 'utf8', timeout: 20_000 })
    expect(exited.status, exited.stderr + exited.stdout).toBe(73)
    const { botId } = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8')) as { botId: string }
    const restarted = await bootExodusHost(home, { testFakeProvider: true }); entry.chain = restarted
    expect(restarted.chain.adapter.requests).toHaveLength(0)
    if (window.endsWith('emergency')) {
      await expect(restarted.host.send({ requestId: 'emergency-denied', botId, text: 'still blocked' })).rejects.toThrow(/emergency/)
      await restarted.host.setEmergencyStop(false)
    }
    await restarted.host.send({ requestId: 'successor', botId, text: 'fresh ordinary successor' })
    const id = mainBindingForBot(restarted.host.store, botId)!.dshSessionId
    const agent = restarted.chain.ctx.agents.get(id as never)!
    await agent.whenIdle()
    expect(restarted.chain.adapter.requests).toHaveLength(1)
    expect(JSON.stringify(restarted.chain.adapter.requests[0])).not.toContain('only for interrupted Turn')
    const users = agent.session.snapshotEvents().filter(event => event.type === 'user/message')
    expect(users.flatMap(event => 'rpcId' in event.data.source ? [event.data.source.rpcId] : [])).toEqual(['interrupted', 'successor'])
    expect(agent.inbox.nextStep).toHaveLength(0)
  }, 30_000)
}

for (const window of ['worker_accepted_before_writeback', 'worker_turn_complete_before_writeback']) {
  it(`reconciles ${window} by original native identity with one Worker Turn and one result anchor`, async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'crash-worker-turn-'))
    const entry: { home: string, chain?: ExodusHostChain } = { home }; entries.push(entry)
    const exited = spawnSync(process.execPath, [await worker(), home, window], { encoding: 'utf8', timeout: 20_000 })
    expect(exited.status, exited.stderr + exited.stdout).toBe(73)
    const identity = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8')) as { botId: string, workItemId: string, sessionId?: string }
    const restarted = await bootExodusHost(home, { testFakeProvider: true }); entry.chain = restarted
    const item = getWorkItem(restarted.host.store, identity.workItemId)
    expect(['completed', 'running']).toContain(item.status)
    if (window === 'worker_turn_complete_before_writeback') expect(item.status).toBe('completed')
    const attempts = listAttempts(restarted.host.store, identity.workItemId)
    expect(attempts).toHaveLength(1)
    const anchors = listResultAnchors(restarted.host.store, { workItemId: identity.workItemId })
    if (item.status === 'completed') expect(anchors).toHaveLength(1)
    const sessionId = identity.sessionId ?? attempts[0]?.dshSessionId
    if (sessionId !== undefined && sessionId !== null) {
      const events = await nativeEvents(restarted.chain.ctx, sessionId)
      expect(events.filter(event => event.type === 'turn/start').length).toBeLessThanOrEqual(1)
    }
    expect(restarted.chain.adapter.requests.length).toBeLessThanOrEqual(1)
  }, 30_000)
}

it('does not re-execute after a crash that started a tool write', async () => {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'crash-worker-tool-'))
  const entry: { home: string, chain?: ExodusHostChain } = { home }; entries.push(entry)
  const exited = spawnSync(process.execPath, [await worker(), home, 'worker_tool_started'], { encoding: 'utf8', timeout: 20_000 })
  expect(exited.status, exited.stderr + exited.stdout).toBe(73)
  const identity = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8')) as { workItemId: string }
  const restarted = await bootExodusHost(home, { testFakeProvider: true }); entry.chain = restarted
  expect(getWorkItem(restarted.host.store, identity.workItemId).status).toBe('unknown_pending_reconcile')
  expect(listActionRequired(restarted.host.store, { workItemId: identity.workItemId }).some(action => action.kind === 'reconcile_required')).toBe(true)
  expect(restarted.chain.adapter.requests).toHaveLength(0)
  const callsPath = join(home, 'provider-calls.jsonl')
  const priorCalls = existsSync(callsPath) ? readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean).length : 0
  expect(priorCalls).toBeLessThanOrEqual(1)
}, 30_000)

it('retains a cancelled writer lease across restart when its native log has no stop receipt', async () => {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'cancelled-writer-crash-'))
  const entry: { home: string, chain?: ExodusHostChain } = { home }
  entries.push(entry)
  const exited = spawnSync(process.execPath, [await worker(), home, 'worker_cancelled_without_receipt'], { encoding: 'utf8', timeout: 20_000 })
  expect(exited.status, exited.stderr + exited.stdout).toBe(73)
  const { botId, workItemId } = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8'))
  const restarted = await bootExodusHost(home, { testFakeProvider: true })
  entry.chain = restarted
  const { host } = restarted
  expect(host.getWorkItem(workItemId).status).toBe('cancelled')
  const [attempt] = host.listAttempts(workItemId)
  expect(listWriteLeases(host.store)).toEqual([expect.objectContaining({ owner_id: attempt!.attemptId })])
  const competitor = host.createWorkItem({
    requestId: 'blocked-writer', ownerBotId: botId, originBindingId: mainBindingForBot(host.store, botId)!.bindingId,
    title: 'Writer', goal: 'Overlap the stopped Session', acceptanceCriteria: 'deny without a stop receipt',
  })
  await expect(host.dispatchWorker({
    requestId: 'blocked-dispatch', workItemId: competitor.workItemId, callerBotId: botId,
    taskBrief: 'never overlap an unreconciled write', cwd: home,
  })).rejects.toThrow(/locked by active writer/)
  expect(restarted.chain.adapter.requests).toHaveLength(0)
}, 30_000)

it.each(['worker', 'fork'])('retires an unsubmitted %s brief after a real pre-create crash', async kind => {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'planned-creation-crash-'))
  const entry: { home: string, chain?: ExodusHostChain } = { home }
  entries.push(entry)
  const window = `${kind}_before_native_create`
  const exited = spawnSync(process.execPath, [await worker(), home, window], { encoding: 'utf8', timeout: 20_000 })
  expect(exited.status, exited.stderr + exited.stdout).toBe(73)
  expect(readFileSync(join(home, 'crash-stage'), 'utf8')).toBe(window)
  const { workItemId } = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8'))
  const restarted = await bootExodusHost(home, { testFakeProvider: true })
  entry.chain = restarted
  const { store } = restarted.host
  expect(getWorkItem(store, workItemId)).toMatchObject({ status: 'failed', retryBudgetUsed: 0 })
  const [attempt] = listAttempts(store, workItemId)
  expect(attempt).toMatchObject({ status: 'failed', dshSessionId: null })
  expect(getBinding(store, attempt!.frozenConfig.bindingId).status).toBe('closed')
  expect(getAcceptedRequest(store, `crash-${kind}`)).toMatchObject({ deliveryState: 'rejected' })
  expect(listWriteLeases(store)).toHaveLength(0)
  expect(restarted.chain.adapter.requests).toHaveLength(0)
}, 30_000)

it('fences a second Fork Turn that started after a durably completed first Turn', async () => {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'second-fork-turn-crash-'))
  const entry: { home: string, chain?: ExodusHostChain } = { home }
  entries.push(entry)
  const exited = spawnSync(process.execPath, [await worker(), home, 'fork_second_turn_started'], { encoding: 'utf8', timeout: 20_000 })
  expect(exited.status, exited.stderr + exited.stdout).toBe(73)
  const { workItemId } = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8'))
  const restarted = await bootExodusHost(home, { testFakeProvider: true })
  entry.chain = restarted
  const { store } = restarted.host
  const [attempt] = listAttempts(store, workItemId)
  const events = await nativeEvents(restarted.chain.ctx, attempt!.dshSessionId!)
  expect(events.filter(event => event.type === 'turn/start')).toHaveLength(3)
  expect(events.filter(event => event.type === 'turn/end')).toHaveLength(2)
  expect(getWorkItem(store, workItemId).status).toBe('unknown_pending_reconcile')
  expect(attempt?.status).toBe('unknown_pending_reconcile')
  expect(listActionRequired(store, { workItemId })).toEqual([expect.objectContaining({ kind: 'reconcile_required', status: 'pending' })])
  expect(listWriteLeases(store)).toEqual([expect.objectContaining({ owner_id: attempt?.attemptId })])
  expect(restarted.chain.adapter.requests).toHaveLength(0)
}, 30_000)

for (const window of ['queued_fifo', 'queued_emergency']) {
  it(`startup resumes only safe native FIFO work without UI or a new send (${window})`, async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'queued-restart-'))
    const entry: { home: string, chain?: ExodusHostChain } = { home }; entries.push(entry)
    const exited = spawnSync(process.execPath, [await worker(), home, window], { encoding: 'utf8', timeout: 20_000 })
    expect(exited.status, exited.stderr + exited.stdout).toBe(73)
    const { botId } = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8')) as { botId: string }
    const restarted = await bootExodusHost(home, { testFakeProvider: true }); entry.chain = restarted
    const id = mainBindingForBot(restarted.host.store, botId)!.dshSessionId
    expect(getAcceptedRequest(restarted.host.store, 'queued-one')?.deliveryState).toBe('native_accepted')
    if (window === 'queued_emergency') {
      expect(restarted.chain.ctx.agents.get(id as never)).toBeUndefined()
      expect(restarted.chain.adapter.requests).toHaveLength(0)
      return
    }
    const agent = restarted.chain.ctx.agents.get(id as never)
    expect(agent, 'startup itself must activate pending native FIFO').toBeDefined()
    await agent!.whenIdle()
    expect(restarted.chain.adapter.requests).toHaveLength(2)
    const events = await nativeEvents(restarted.chain.ctx, id)
    expect(events.filter(event => event.type === 'turn/start')).toHaveLength(3)
    const users = events.filter(event => event.type === 'user/message').filter(event => event.data.source.kind === 'user')
    expect(users.map(event => 'rpcId' in event.data.source ? event.data.source.rpcId : null)).toEqual(['interrupted', 'queued-one', 'queued-two'])
    expect(users.map(event => event.data.content.filter(part => part.type === 'text').map(part => part.text).join(''))).toEqual([
      'interrupted effect must never replay', 'safe FIFO one', 'safe FIFO two',
    ])
    expect(readFileSync(join(home, 'provider-calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))).toEqual([{ process: 'worker', input: 'interrupted' }])
    expect(agent!.inbox.nextStep).toHaveLength(0)
    expect(agent!.inbox.nextTurn).toHaveLength(0)
  }, 30_000)
}

it('reconciles multi-recipient room outbox crash by nativeRequestId without duplicating accepted B or dropping unsubmitted C', async () => {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'room-multi-crash-'))
  const entry: { home: string, chain?: ExodusHostChain } = { home }; entries.push(entry)
  const exited = spawnSync(process.execPath, [await worker(), home, 'room_multi_recipient_crash'], { encoding: 'utf8', timeout: 20_000 })
  expect(exited.status, exited.stderr + exited.stdout).toBe(73)
  const { betaId, gammaId, roomId } = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8')) as {
    betaId: string, gammaId: string, roomId: string
  }
  const restarted = await bootExodusHost(home, { testFakeProvider: true }); entry.chain = restarted
  const { host, chain } = restarted
  const bSess = (host.store.db.prepare("SELECT dsh_session_id FROM session_bindings WHERE kind = 'room_member' AND room_id = ? AND bot_id = ?").get(roomId, betaId) as { dsh_session_id: string }).dsh_session_id
  const cSess = (host.store.db.prepare("SELECT dsh_session_id FROM session_bindings WHERE kind = 'room_member' AND room_id = ? AND bot_id = ?").get(roomId, gammaId) as { dsh_session_id: string }).dsh_session_id
  await chain.ctx.agents.get(bSess as never)?.whenIdle()
  await chain.ctx.agents.get(cSess as never)?.whenIdle()
  const bEvents = await nativeEvents(chain.ctx, bSess)
  const cEvents = await nativeEvents(chain.ctx, cSess)
  expect(bEvents.filter(e => e.type === 'turn/start')).toHaveLength(1)
  expect(cEvents.filter(e => e.type === 'turn/start')).toHaveLength(1)
  const deliveries = host.roomMessages({ roomId }).deliveries
  expect(deliveries).toHaveLength(2)
  expect(deliveries.every(d => d.deliveryState === 'native_accepted')).toBe(true)
}, 30_000)

it.each(['room_streaming_crash', 'room_streaming_empty_crash'])('converges %s monotonically on reboot with gap-free seq', async window => {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'room-stream-crash-'))
  const entry: { home: string, chain?: ExodusHostChain } = { home }; entries.push(entry)
  const exited = spawnSync(process.execPath, [await worker(), home, window], { encoding: 'utf8', timeout: 20_000 })
  expect(exited.status, exited.stderr + exited.stdout).toBe(73)
  const { roomId } = JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8')) as { roomId: string }
  const restarted = await bootExodusHost(home, { testFakeProvider: true }); entry.chain = restarted
  const { host } = restarted
  const msgs = host.roomMessages({ roomId }).messages
  expect(msgs.map(m => m.seq)).toEqual([0, 1])
  if (window === 'room_streaming_crash') {
    expect(msgs[1]).toMatchObject({ body: 'partial-stream-', finalityState: 'committed_interrupted' })
  } else {
    expect(msgs[1]).toMatchObject({ body: '', finalityState: 'failed' })
  }
  const follow = await host.sendRoomMessage({ requestId: 'after-stream-crash', roomId, text: 'next turn' })
  if (follow.kind !== 'accepted') throw new Error('expected accepted')
  expect(follow.message.seq).toBe(2)
}, 30_000)
