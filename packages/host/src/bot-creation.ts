import { randomUUID } from 'node:crypto'
import { digestStableJson } from './digest.ts'
import { payloadConflict } from './errors.ts'
import { botRuntimeDigestFields, createBotUnlocked, getBot, type CreateBotInput } from './identity.ts'
import { insertBinding, mainBindingForBot } from './bindings.ts'
import type { NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

type Input = CreateBotInput & { readonly cwd?: string | null, readonly requestId?: string }
const creating = new WeakMap<HostStore, Map<string, Promise<ReturnType<typeof getBot>>>>()

export function createBotWithMainBinding(store: HostStore, native: NativeRuntime, input: Input) {
  const requestId = input.requestId ?? randomUUID()
  let requests = creating.get(store)
  if (requests === undefined) { requests = new Map(); creating.set(store, requests) }
  const old = requests.get(requestId)
  if (old !== undefined) return old.then(() => createOwned(store, native, { ...input, requestId }))
  const promise = createOwned(store, native, { ...input, requestId }).finally(() => requests.delete(requestId))
  requests.set(requestId, promise)
  return promise
}
const mainCreations = new WeakMap<HostStore, Map<string, Promise<void>>>()

/** The planned identity remains owned from before acquisition through publication. */
export function ensureMainBinding(store: HostStore, native: NativeRuntime, botId: string): Promise<void> {
  let active = mainCreations.get(store)
  if (active === undefined) { active = new Map(); mainCreations.set(store, active) }
  const existing = active.get(botId)
  if (existing !== undefined) return existing
  const operation = Promise.resolve().then(() => createMain(store, native, botId)).finally(() => active.delete(botId))
  active.set(botId, operation)
  return operation
}

/** Also completes a restore interrupted after its active lifecycle commit. */
export async function recoverMainBindings(store: HostStore, native: NativeRuntime): Promise<void> {
  const rows = store.db.prepare(`SELECT bot_id FROM bots WHERE lifecycle_state='active'
    AND NOT EXISTS (SELECT 1 FROM session_bindings b WHERE b.bot_id=bots.bot_id
      AND b.kind='bot_main' AND b.status='active')`).all() as { bot_id: string }[]
  for (const row of rows) await ensureMainBinding(store, native, row.bot_id)
}

export async function drainMainCreation(store: HostStore, botId: string): Promise<void> {
  await mainCreations.get(store)?.get(botId)?.catch(() => undefined)
}

async function createMain(store: HostStore, native: NativeRuntime, botId: string): Promise<void> {
  const bot = getBot(store, botId)
  if (mainBindingForBot(store, botId) !== undefined || bot.lifecycleState !== 'active') return
  const key = `main-binding:${botId}`
  const row = store.transact(() => {
    const old = store.db.prepare('SELECT dsh_session_id, cwd FROM bot_creations WHERE request_id=?').get(key) as { dsh_session_id: string, cwd: string | null } | undefined
    if (old !== undefined) return old
    const id = `session-${randomUUID()}`
    const cwd = bot.defaultCwd ?? null
    store.db.prepare('INSERT INTO bot_creations VALUES (?, ?, ?, ?, ?, ?)').run(key, digestStableJson({ botId }), botId, id, cwd, Date.now())
    return { dsh_session_id: id, cwd }
  })
  const id = await native.createSession(row.cwd, row.dsh_session_id)
  store.transact(() => {
    if (getBot(store, botId).lifecycleState !== 'active') throw new Error('Bot retired during Main creation')
    if (mainBindingForBot(store, botId) === undefined) insertBinding(store, { kind: 'bot_main', botId, dshSessionId: id, cwd: row.cwd })
  })
}

async function createOwned(store: HostStore, native: NativeRuntime, input: Input & { requestId: string }) {
  const cwd = input.cwd ?? null
  const digest = digestStableJson({
    name: input.name, cwd, avatarSpec: input.avatarSpec ?? null,
    defaultProviderId: input.defaultProviderId ?? null, defaultModelId: input.defaultModelId ?? null,
    defaultEffort: input.defaultEffort ?? null,
    ...botRuntimeDigestFields(input),
  })
  const prepared = store.transact(() => {
    const old = store.db.prepare('SELECT payload_digest, bot_id, dsh_session_id FROM bot_creations WHERE request_id = ?').get(input.requestId) as { payload_digest: string, bot_id: string | null, dsh_session_id: string | null } | undefined
    if (old !== undefined) {
      if (old.payload_digest !== digest) throw payloadConflict(input.requestId)
      return old
    }
    // Freeze native identity BEFORE acquisition. Restart never mints another Session.
    const id = `session-${randomUUID()}`
    store.db.prepare('INSERT INTO bot_creations VALUES (?, ?, NULL, ?, ?, ?)').run(input.requestId, digest, id, cwd, Date.now())
    return { bot_id: null, dsh_session_id: id }
  })
  if (prepared.bot_id !== null) return getBot(store, prepared.bot_id)
  const sessionId = await native.createSession(cwd, prepared.dsh_session_id!)
  return store.transact(() => {
    const bot = createBotUnlocked(store, input)
    insertBinding(store, { kind: 'bot_main', botId: bot.botId, dshSessionId: sessionId, cwd })
    store.db.prepare('UPDATE bot_creations SET bot_id = ? WHERE request_id = ?').run(bot.botId, input.requestId)
    return bot
  })
}
