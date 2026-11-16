import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-llm'
import { refuseUnconnectedMemory, type HostEventCursor } from '@exodus/protocol'
import { insertBinding, bindingBySession, managedBindingBySession, mainBindingForBot } from './bindings.ts'
import { authorizeCreation, mountCreationTool } from './creation-admission.ts'
import { createBotWithMainBinding, ensureMainBinding, recoverMainBindings } from './bot-creation.ts'
import {
  batchCreateBots,
  getBot,
  listBots,
  readSettings,
  retryBatchCreateFailures,
  setPrimaryBot,
  updateBotDefaults,
  type BatchCreateItem,
  type CreateBotInput,
  type ModelCatalogEntry,
} from './identity.ts'
import { archiveBot, lifecycleBarrierActive, permanentlyDeleteBot, restoreBot, recoverLifecycle, drainLifecycle } from './lifecycle.ts'
import { installExecution, prepareHostComposition } from './execution.ts'
import { createLiveNative } from './live-native.ts'
import { type NativeRuntime } from './native-runtime.ts'
import { eventsSince, markRead, readAlerts, refuseMemorySearch, refuseRoomSearch, searchMain, mountNativeProjection, recoverNativeProjection } from './projection.ts'
import { editQueuedText, queueView, refuseQueuedSteerConversion, removeQueuedItem, setEmergencyStop, stopCurrentTurn } from './queue.ts'
import { mountExodusRemote } from './remotes.ts'
import { acceptSend, reconcileSend, recoverPendingRequests, drainDispatches, type AcceptSendInput } from './send.ts'
import { resolveSendCwd } from './path.ts'
import { HostStore } from './store.ts'

export type HostPluginConfig = {
  readonly databasePath: string
  readonly workspaceRoot?: string
}

export class ExodusHost {
  readonly store: HostStore
  readonly native: NativeRuntime
  private readonly uninstall: () => Promise<void>
  readonly ready: Promise<void>
  private readonly creations = new Set<Promise<unknown>>()
  private closed = false
  private disposal: Promise<void> | undefined

  constructor(
    private readonly ctx: Context,
    readonly config: HostPluginConfig,
    native: NativeRuntime = createLiveNative(ctx),
  ) {
    this.store = new HostStore(config.databasePath)
    this.native = native
    const stopExecution = installExecution(ctx, this.store, native, () => this.config.workspaceRoot)
    const unremote = mountExodusRemote(ctx, this)
    const untool = mountCreationTool(ctx, this)
    const unprojection = mountNativeProjection(ctx, this.store)
    this.uninstall = async () => {
      const remoteDisposal = unremote.dispose()
      untool()
      await remoteDisposal
      await Promise.allSettled([...this.creations])
      stopExecution()
      unprojection()
    }
    this.ready = Promise.resolve(unremote).then(() => recoverLifecycle(this.store, native))
      .then(() => recoverMainBindings(this.store, native))
      .then(() => recoverNativeProjection(ctx, this.store))
      .then(() => recoverPendingRequests(this.store, native))
    ctx.effect(() => () => this.dispose(), 'exodus-host: close business owner')
  }

  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    this.closed = true
    this.disposal = (async () => {
      await this.uninstall()
      await this.ready.catch(() => undefined)
      const ids = this.store.db.prepare('SELECT dsh_session_id FROM session_bindings').all() as { dsh_session_id: string }[]
      await Promise.all([drainDispatches(this.store), drainLifecycle(this.store),
        ...ids.map(row => this.ctx.agents.get(row.dsh_session_id as never)?.whenIdle())])
      this.store.close()
    })()
    return this.disposal
  }

  async catalog(): Promise<ModelCatalogEntry[]> {
    const entries: ModelCatalogEntry[] = []
    for (const provider of this.ctx.llm.listProviders()) {
      const models = await this.ctx.llm.listModels(provider.id)
      for (const model of models) {
        const resolved = await this.ctx.llm.resolveModelInfo(provider.id, model.id)
        const efforts = resolved.reasoning?.efforts.map((effort: { id: string }) => String(effort.id)) ?? []
        entries.push({
          providerId: provider.id,
          modelId: model.id,
          efforts,
          defaultEffort: resolved.reasoning?.defaultEffort === undefined
            ? null
            : String(resolved.reasoning.defaultEffort),
        })
      }
    }
    return entries
  }

  private creating<T>(action: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Exodus Host owner is closed'))
    const operation = Promise.resolve().then(action).finally(() => this.creations.delete(operation))
    this.creations.add(operation)
    return operation
  }

  createBot(input: CreateBotInput & { readonly cwd?: string | null, readonly requestId?: string }) {
    return this.creating(async () => {
      const catalog = input.catalog ?? await this.catalog()
      return createBotWithMainBinding(this.store, this.native, { ...input, cwd: resolveSendCwd(this.config.workspaceRoot, input.cwd ?? null), catalog })
    })
  }

  authorizeCreation(input: Parameters<typeof authorizeCreation>[1]) {
    return authorizeCreation(this, input)
  }

  listBots() {
    return listBots(this.store)
  }

  settings() {
    return readSettings(this.store)
  }

  setPrimaryBot(botId: string, expectedVersion: number | null) {
    return setPrimaryBot(this.store, botId, expectedVersion)
  }

  async updateDefaults(
    botId: string,
    patch: Omit<Parameters<typeof updateBotDefaults>[2], 'catalog'> & { catalog?: readonly ModelCatalogEntry[] },
  ) {
    return updateBotDefaults(this.store, botId, {
      ...patch,
      catalog: patch.catalog ?? await this.catalog(),
    })
  }

  batchCreate(
    requestId: string,
    items: readonly BatchCreateItem[],
    options: { readonly beforeItem?: (item: BatchCreateItem) => void, readonly retry?: boolean, readonly admit?: () => void } = {},
  ) {
    return this.creating(async () => {
      const catalog = await this.catalog()
      options.admit?.()
      const result = options.retry === true
        ? retryBatchCreateFailures(this.store, requestId, items, catalog)
        : batchCreateBots(this.store, requestId, items, catalog, options)
      const failures = [...result.failures]
      const botIds: string[] = []
      for (const bot of result.bots) {
        try { await ensureMainBinding(this.store, this.native, bot.botId); botIds.push(bot.botId) }
        catch (error) {
          const linked = this.store.db.prepare('SELECT item_id FROM batch_create_items WHERE request_id=? AND bot_id=?').get(requestId, bot.botId) as { item_id: string } | undefined
          if (linked === undefined) throw error
          failures.push({ itemId: linked.item_id, reason: 'native Main creation pending reconciliation' })
        }
      }
      // No await between authoritative rehydration, durable publication and return.
      const receipt = { requestId, bots: botIds.map(id => getBot(this.store, id)), failures }
      this.store.db.prepare('UPDATE batch_creates SET result_json=? WHERE request_id=?').run(JSON.stringify(receipt), requestId)
      return receipt
    })
  }

  async send(input: AcceptSendInput) {
    if (this.closed) throw new Error('Exodus Host owner is closed')
    await this.ready
    if (this.closed) throw new Error('Exodus Host owner is closed')
    return acceptSend(this.store, this.native, this.config.workspaceRoot, input)
  }

  reconcile(requestId: string) {
    return reconcileSend(this.store, this.native, requestId)
  }

  queue(bindingId: string) {
    return queueView(this.store, this.native, bindingId)
  }

  editQueued(input: Parameters<typeof editQueuedText>[2]) {
    return editQueuedText(this.store, this.native, input)
  }

  removeQueued(input: Parameters<typeof removeQueuedItem>[2]) {
    return removeQueuedItem(this.store, this.native, input)
  }

  refuseQueuedSteer() {
    refuseQueuedSteerConversion()
  }

  stop(input: { readonly bindingId: string, readonly turn: number }) {
    return stopCurrentTurn(this.store, this.native, input)
  }

  setEmergencyStop(active: boolean, expectedVersion: number | null = null) {
    return setEmergencyStop(this.store, this.native, active, expectedVersion)
  }

  archive(botId: string, successorPrimaryBotId: string | null = null, expectedVersion: number | null = null) {
    return archiveBot(this.store, this.native, botId, successorPrimaryBotId, expectedVersion)
  }

  restore(botId: string, expectedVersion: number | null = null) {
    // Restore may acquire a missing Main: retain the owner through publication, as for creation.
    return this.creating(() => restoreBot(this.store, this.native, botId, expectedVersion))
  }

  permanentlyDelete(botId: string, successorPrimaryBotId: string | null = null, expectedVersion: number | null = null) {
    return permanentlyDeleteBot(this.store, this.native, botId, successorPrimaryBotId, expectedVersion)
  }

  events(cursor: HostEventCursor) {
    return eventsSince(this.store, cursor)
  }

  markRead(bindingId: string, state: Parameters<typeof markRead>[2]) {
    markRead(this.store, bindingId, state)
  }

  alerts(scopeKind: 'binding' | 'room', scopeId: string) {
    return readAlerts(this.store, scopeKind, scopeId)
  }

  searchMain(query: string, authorizedBotIds: readonly string[]) {
    return searchMain(this.store, this.native, query, authorizedBotIds)
  }

  searchRoom(): never {
    return refuseRoomSearch()
  }

  searchMemory(): never {
    return refuseMemorySearch()
  }

  recallMemory(): never {
    refuseUnconnectedMemory('recall')
  }
}

export function applyExodusHost(ctx: Context, config: HostPluginConfig): ExodusHost {
  const host = new ExodusHost(ctx, config)
  ctx.provide('exodusHost', host)
  return host
}

export const ExodusHostPlugin = {
  name: 'exodus-host',
  inject: ['sessionController', 'sessionPersistence', 'agents', 'sessions', 'systemPrompt', 'tools', 'typertGateway', 'llm', 'attachments', 'fileUploads', 'exodusSessionOwnership', 'agentInboxAdmission', 'agentTurnSelection', 'agentWorkingDirectory'],
  async apply(ctx: Context, config: HostPluginConfig): Promise<void> {
    await applyExodusHost(ctx, config).ready
  },
}

export async function mountExodusHost(ctx: Context, config: HostPluginConfig) {
  prepareHostComposition(ctx)
  const fiber = ctx.plugin(ExodusHostPlugin, config)
  await fiber
  const host = ctx.exodusHost
  if (host === undefined) throw new Error('Exodus Host did not activate')
  return { host, dispose: () => fiber.dispose() }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    exodusHost?: ExodusHost
    agentTurnSelection?: {
      resolve(input: {
        agent: { session: { id: string } }
        turn: number
        claimed: readonly { source?: { rpcId?: string } }[]
      }): Promise<{ provider: string, model: string, reasoningEffort?: string } | undefined>
    }
  }
}
