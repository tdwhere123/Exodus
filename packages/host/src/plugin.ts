import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { refuseUnconnectedMemory, type ContextAuthorizationPort, type HostCommandRequests, type HostEventCursor, type LifecycleOpKind, type QuoteRef, type UsageLedgerQuery } from '@exodus/protocol'
import { listActionRequired, respondActionRequired } from './action-required.ts'
import { authorizeCreation, mountCreationTool } from './creation-admission.ts'
import { createBotWithMainBinding, ensureMainBinding, recoverMainBindings } from './bot-creation.ts'
import { readBotSkills, validateBotSkillPolicy } from './bot-skills.ts'
import { mountCharterTools, readCharter, saveCharter } from './charters.ts'
import { mountExodusSystemPrompt } from './exodus-system-prompt.ts'
import { forkSession, mergeWorkResult } from './fork-session.ts'
import {
  batchCreateBots, getBot, listBots, readSettings, retryBatchCreateFailures,
  setPrimaryBot, updateBotDefaults, updateBotProfile, updateUserProfile,
  type BatchCreateItem, type CreateBotInput, type ModelCatalogEntry,
} from './identity.ts'
import { mountImportRemote, type ImportCaptureSink } from './import-remote.ts'
import { archiveBot, latestOp, permanentlyDeleteBot, restoreBot, recoverLifecycle, drainLifecycle } from './lifecycle.ts'
import { readLifecycleImpact } from './lifecycle-impact.ts'
import { installExecution, prepareHostComposition } from './execution.ts'
import { createLiveNative } from './live-native.ts'
import { HostNativeDelivery } from './delivery-port.ts'
import { denied } from './errors.ts'
import { type NativeRuntime } from './native-runtime.ts'
import { eventsSince, markRead, readAlerts, readRoomAlerts, refuseMemorySearch, searchMain, searchRoom, mountNativeProjection, recoverNativeProjection } from './projection.ts'
import { readProviderDirectory } from './provider-directory.ts'
import { cancelWorkItemAndStop, editQueuedText, queueView, refuseQueuedSteerConversion, removeQueuedItem, setEmergencyStop, stopCurrentTurn } from './queue.ts'
import { mountExodusRemote } from './remotes.ts'
import { mountModelConnections } from './model-connections-remote.ts'
import { reconcileRichUiAction, submitRichUiAction } from './rich-ui-actions.ts'
import { readRichUiDataset } from './rich-ui-datasets.ts'
import { mountRichUiTool } from './rich-ui-tool.ts'
import { assertQuoteAudience, listRichUiViews } from './rich-ui-views.ts'
import { readBindingUsage, roomContextUsage } from './room-context-usage.ts'
import { createRoomSummary } from './room-context-sync.ts'
import { cancelRoomDelivery, deleteRoomSessionOrphans, listRoomMessages, reconcileRoomCancellations, sendRoomMessage } from './room-send.ts'
import { markRoomRead, projectRoomStreamFrame, recoverRoomProjections } from './room-stream-projection.ts'
import {
  addRoomMember, archiveRoom, createRoom, getRoom, handoffCoordinator, listRooms, pendingRoomCancellationIds, removeRoomMember, restoreRoom,
} from './rooms.ts'
import { createRoutine, evaluateRoutineTrigger, listRoutines, updateRoutine } from './routines.ts'
import { acceptSend, dispatchOrReconcile, reconcileSend, recoverPendingRequests, drainDispatches, type AcceptSendInput } from './send.ts'
import { resolveSendCwd } from './path.ts'
import { HostStore } from './store.ts'
import { readUsageLedger } from './usage-ledger.ts'
import { recoverWorkItems } from './work-recovery.ts'
import type { WorkTurns } from './work-item-queries.ts'
import { createWorkItem, getWorkItem, listAttempts, listWorkItems } from './work-items.ts'
import { dispatchWorker } from './worker-dispatch.ts'
import { registerWorkerPreset } from './worker-preset.ts'
import { mountWorkspaceRemote } from './workspace-remote.ts'
import { effectiveWorkspaceRoots } from './workspace-roots-schema.ts'
import { mountWorkspaceNativeTools } from './workspace-native-tools.ts'
import { mountHostMemoryRuntime } from './host-memory-runtime.ts'
import type { DeepSeekAccountBridgeConfig } from './deepseek-account-bridge.ts'
import { setBindingCwd } from './workspace-directories.ts'

export type HostPluginConfig = {
  readonly databasePath: string
  readonly workspaceRoot?: string
  readonly contextAuthorization?: ContextAuthorizationPort | undefined
  readonly roomContextInjection?: boolean
  readonly importCaptureSink?: ImportCaptureSink
  readonly accountConfig?: DeepSeekAccountBridgeConfig
}

export class ExodusHost {
  readonly store: HostStore
  readonly native: NativeRuntime
  private readonly uninstall: () => Promise<void>
  readonly ready: Promise<void>
  readonly memory: ReturnType<typeof mountHostMemoryRuntime>
  readonly importCaptureSink: ImportCaptureSink
  private readonly creations = new Set<Promise<unknown>>()
  private readonly bindingWritableRoots = new Map<string, () => void>()
  private contextAuthorization: ContextAuthorizationPort | undefined
  private roomContextInjection: boolean
  private closed = false
  private disposal: Promise<void> | undefined

  constructor(
    private readonly ctx: Context,
    readonly config: HostPluginConfig,
    native: NativeRuntime = createLiveNative(ctx),
  ) {
    this.store = new HostStore(config.databasePath)
    this.native = native
    this.memory = mountHostMemoryRuntime(ctx, this.store)
    this.importCaptureSink = config.importCaptureSink ?? this.memory.captureSink
    this.contextAuthorization = Object.prototype.hasOwnProperty.call(config, 'contextAuthorization')
      ? config.contextAuthorization
      : this.memory.acl.contextAuthorizationPort
    this.roomContextInjection = config.roomContextInjection === true
    const turns: WorkTurns = new Map()
    const stopExecution = installExecution(ctx, this.store, native, () => this.config.workspaceRoot, turns, {
      getPort: () => this.contextAuthorization,
      isInjectionEnabled: () => this.roomContextInjection,
    })
    const unpreset = registerWorkerPreset(ctx)
    const unremote = mountExodusRemote(ctx, this)
    const unimport = mountImportRemote(ctx, this)
    const unworkspace = mountWorkspaceRemote(ctx, this)
    const unmodels = mountModelConnections(ctx, this.store, native, config.accountConfig)
    const untool = mountCreationTool(ctx, this)
    const unrichUiTool = mountRichUiTool(ctx, this)
    const uncharter = mountCharterTools(ctx, this)
    const unworkspaceTools = mountWorkspaceNativeTools(ctx, this)
    const unprompt = mountExodusSystemPrompt(ctx, this)
    const unprojection = mountNativeProjection(ctx, this.store, turns)
    const unstream = native.onAssistantStream((sessionId, frame) => projectRoomStreamFrame(this.store, sessionId, frame))
    this.uninstall = async () => {
      const remoteDisposal = Promise.all([
        unremote.dispose(),
        unimport.dispose(),
        unworkspace.dispose(),
        unmodels.dispose(),
      ])
      untool()
      unrichUiTool()
      unprompt()
      unworkspaceTools()
      uncharter()
      await remoteDisposal
      await Promise.allSettled([...this.creations])
      stopExecution()
      for (const release of this.bindingWritableRoots.values()) release()
      this.bindingWritableRoots.clear()
      unstream()
      await unprojection()
      unpreset()
    }
    this.ready = Promise.all([Promise.resolve(unremote), Promise.resolve(unimport), Promise.resolve(unworkspace), unmodels.ready, this.memory.ready])
      .then(() => recoverLifecycle(this.store, native))
      .then(() => deleteRoomSessionOrphans(this.store, native))
      .then(() => recoverMainBindings(this.store, native))
      .then(() => recoverNativeProjection(ctx, this.store))
      .then(() => recoverWorkItems(this.store, native))
      .then(() => recoverRoomProjections(this.store, native))
      .then(() => this.memory.recoverCaptures())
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
      await this.memory.dispose()
      this.store.close()
    })()
    return this.disposal
  }

  catalog() { return this.native.listModelCatalog() }
  usageLedger(query: UsageLedgerQuery) { return readUsageLedger(this.store, this.native, query) }
  providerDirectory() { return readProviderDirectory(this.native) }
  botSkills(botId: string) { return readBotSkills(this.store, this.native, botId) }
  lifecycleImpact(botId: string) { return readLifecycleImpact(this.store, botId) }
  lifecycleOp(botId: string, kind: LifecycleOpKind) { return latestOp(this.store, botId, kind) ?? null }

  private creating<T>(action: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Exodus Host owner is closed'))
    const operation = Promise.resolve().then(action).finally(() => this.creations.delete(operation))
    this.creations.add(operation)
    return operation
  }

  createBot(input: CreateBotInput & { readonly cwd?: string | null, readonly requestId?: string }) {
    return this.creating(async () => {
      const catalog = input.catalog ?? await this.catalog()
      const roots = effectiveWorkspaceRoots(this.store, this.config.workspaceRoot)
      const defaultCwd = resolveSendCwd(roots, input.defaultCwd ?? null)
      const cwd = input.cwd === undefined ? defaultCwd : resolveSendCwd(roots, input.cwd)
      return createBotWithMainBinding(this.store, this.native, { ...input, defaultCwd, cwd, catalog })
    })
  }

  authorizeCreation(input: Parameters<typeof authorizeCreation>[1]) { return authorizeCreation(this, input) }
  listBots() { return listBots(this.store) }
  settings() { return readSettings(this.store) }
  updateUserProfile(input: HostCommandRequests['updateUserProfile']) { return updateUserProfile(this.store, input) }
  readCharter(input: Parameters<typeof readCharter>[1]) { return readCharter(this, input) }
  saveCharter(input: Parameters<typeof saveCharter>[1]) { return saveCharter(this, input) }
  setPrimaryBot(botId: string, expectedVersion: number | null) { return setPrimaryBot(this.store, botId, expectedVersion) }

  async updateDefaults(
    botId: string,
    patch: Omit<Parameters<typeof updateBotDefaults>[2], 'catalog'> & { catalog?: readonly ModelCatalogEntry[] },
  ) {
    return updateBotDefaults(this.store, botId, { ...patch, catalog: patch.catalog ?? await this.catalog() })
  }

  updateBotProfile(input: Parameters<typeof updateBotProfile>[1]) {
    if (input.defaultCwd !== undefined) {
      const roots = effectiveWorkspaceRoots(this.store, this.config.workspaceRoot)
      input = { ...input, defaultCwd: resolveSendCwd(roots, input.defaultCwd) }
    }
    const policy = input.skillFilterPolicy
    if (policy == null) return updateBotProfile(this.store, input)
    return this.creating(async () => {
      const skillFilterPolicy = await validateBotSkillPolicy(this.store, this.native, input.botId, policy)
      return updateBotProfile(this.store, { ...input, skillFilterPolicy })
    })
  }

  setBindingCwd(input: { readonly bindingId: string, readonly cwd: string | null, readonly expectedVersion?: number }) {
    const updated = setBindingCwd(this, input)
    this.bindingWritableRoots.get(updated.bindingId)?.()
    this.bindingWritableRoots.delete(updated.bindingId)
    const sandboxPolicy = this.ctx.get('sandboxPolicy')
    const agent = updated.cwd !== null ? this.ctx.agents.get(updated.dshSessionId as never) : undefined
    if (sandboxPolicy !== undefined && agent !== undefined && updated.cwd !== null) {
      this.bindingWritableRoots.set(updated.bindingId, sandboxPolicy.registerWritableRoot(agent.session, updated.cwd))
    }
    return updated
  }

  batchCreate(
    requestId: string,
    items: readonly BatchCreateItem[],
    options: { readonly beforeItem?: (item: BatchCreateItem) => void, readonly retry?: boolean, readonly admit?: () => void } = {},
  ) {
    return this.creating(async () => {
      const catalog = await this.catalog()
      options.admit?.()
      const roots = effectiveWorkspaceRoots(this.store, this.config.workspaceRoot)
      const resolved = items.map(item => item.defaultCwd === undefined ? item
        : { ...item, defaultCwd: resolveSendCwd(roots, item.defaultCwd) })
      const result = options.retry === true
        ? retryBatchCreateFailures(this.store, requestId, resolved, catalog)
        : batchCreateBots(this.store, requestId, resolved, catalog, options)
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

  async send(input: AcceptSendInput & { readonly quoteRefs?: readonly QuoteRef[] }) {
    assertQuoteAudience(input.quoteRefs)
    if (this.closed) throw new Error('Exodus Host owner is closed')
    await this.ready
    if (this.closed) throw new Error('Exodus Host owner is closed')
    return acceptSend(this.store, this.native, this.config.workspaceRoot, input)
  }

  reconcile(requestId: string) { return reconcileSend(this.store, this.native, requestId) }
  queue(bindingId: string) { return queueView(this.store, this.native, bindingId) }
  editQueued(input: Parameters<typeof editQueuedText>[2]) { return editQueuedText(this.store, this.native, input) }
  removeQueued(input: Parameters<typeof removeQueuedItem>[2]) { return removeQueuedItem(this.store, this.native, input) }
  refuseQueuedSteer() { refuseQueuedSteerConversion() }
  stop(input: { readonly bindingId: string, readonly turn: number }) { return stopCurrentTurn(this.store, this.native, input) }
  setEmergencyStop(active: boolean, expectedVersion: number | null = null) { return setEmergencyStop(this.store, this.native, active, expectedVersion) }
  archive(botId: string, successorPrimaryBotId: string | null = null, expectedVersion: number | null = null) { return archiveBot(this.store, this.native, botId, successorPrimaryBotId, expectedVersion) }
  restore(botId: string, expectedVersion: number | null = null) {
    // Restore may acquire a missing Main: retain the owner through publication, as for creation.
    return this.creating(() => restoreBot(this.store, this.native, botId, expectedVersion))
  }
  permanentlyDelete(botId: string, successorPrimaryBotId: string | null = null, expectedVersion: number | null = null) { return permanentlyDeleteBot(this.store, this.native, botId, successorPrimaryBotId, expectedVersion) }
  events(cursor: HostEventCursor) { return eventsSince(this.store, cursor) }
  markRead(bindingId: string, state: Parameters<typeof markRead>[2]) { markRead(this.store, bindingId, state) }
  alerts(scopeKind: 'binding' | 'room', scopeId: string) { return scopeKind === 'room' ? readRoomAlerts(this.store, scopeId) : readAlerts(this.store, scopeKind, scopeId) }
  searchMain(query: string, authorizedBotIds: readonly string[]) { return searchMain(this.store, this.native, query, authorizedBotIds) }
  searchRoom(input: Parameters<typeof searchRoom>[1]) { return searchRoom(this.store, input) }
  searchMemory(): never { return refuseMemorySearch() }
  recallMemory(): never { refuseUnconnectedMemory('recall') }
  createWorkItem(input: Parameters<typeof createWorkItem>[1]) { return createWorkItem(this.store, input) }
  listWorkItems(filter: Parameters<typeof listWorkItems>[1] = {}) { return listWorkItems(this.store, filter) }
  getWorkItem(workItemId: string) { return getWorkItem(this.store, workItemId) }
  listAttempts(workItemId: string) { return listAttempts(this.store, workItemId) }
  cancelWorkItem(input: { readonly workItemId: string, readonly expectedVersion: number, readonly reason?: string }) { return cancelWorkItemAndStop(this.store, this.native, input) }
  dispatchWorker(input: Parameters<typeof dispatchWorker>[3]) { return this.creating(() => dispatchWorker(this.store, this.native, this.config.workspaceRoot, input)) }
  forkSession(input: Parameters<typeof forkSession>[3]) { return this.creating(() => forkSession(this.store, this.native, this.config.workspaceRoot, input)) }
  mergeWorkResult(input: Parameters<typeof mergeWorkResult>[1]) { return mergeWorkResult(this.store, input) }
  listActionRequired(filter: Parameters<typeof listActionRequired>[1] = {}) { return listActionRequired(this.store, filter) }
  respondActionRequired(input: Parameters<typeof respondActionRequired>[2]) { return respondActionRequired(this.store, this.native, input) }
  createRoutine(input: Parameters<typeof createRoutine>[1]) { return createRoutine(this.store, input) }
  listRoutines(filter: Parameters<typeof listRoutines>[1] = {}) { return listRoutines(this.store, filter) }
  async triggerRoutine(input: { readonly routineId: string, readonly dedupeKey: string, readonly hasNewEvent: boolean, readonly eventPayload?: Record<string, unknown>, readonly occurrenceAt?: number }) {
    const result = evaluateRoutineTrigger(this.store, { ...input, now: Date.now() })
    if (result.deliveryId !== null) await dispatchOrReconcile(this.store, new HostNativeDelivery(this.store, this.native), result.deliveryId)
    return result
  }
  updateRoutine(input: { readonly routineId: string, readonly expectedVersion: number, readonly enabled: boolean }) { return updateRoutine(this.store, input.routineId, input.expectedVersion, input.enabled) }
  setContextAuthorization(port: ContextAuthorizationPort | undefined) { this.contextAuthorization = port }
  setRoomContextInjection(enabled: boolean) { this.roomContextInjection = enabled }
  createRoom(input: Parameters<typeof createRoom>[1]) { return createRoom(this.store, input) }
  getRoom(roomId: string) { return getRoom(this.store, roomId) }
  listRooms(input: Parameters<typeof listRooms>[1] = {}) { return listRooms(this.store, input) }
  addRoomMember(input: { readonly roomId: string, readonly botId: string, readonly expectedVersion: number }) { return addRoomMember(this.store, input.roomId, input.botId, input.expectedVersion) }
  removeRoomMember(input: Parameters<typeof removeRoomMember>[1]) {
    return this.creating(async () => {
      const removed = removeRoomMember(this.store, input)
      await reconcileRoomCancellations(this.store, this.native, pendingRoomCancellationIds(this.store, input.roomId, input.botId))
      return removed
    })
  }
  handoffCoordinator(input: { readonly roomId: string, readonly nextCoordinatorBotId: string, readonly expectedVersion: number }) { return handoffCoordinator(this.store, input.roomId, input.nextCoordinatorBotId, input.expectedVersion) }
  archiveRoom(input: { readonly roomId: string, readonly expectedVersion: number }) {
    return this.creating(async () => {
      const archived = archiveRoom(this.store, input.roomId, input.expectedVersion)
      await reconcileRoomCancellations(this.store, this.native, pendingRoomCancellationIds(this.store, input.roomId))
      return archived
    })
  }
  restoreRoom(input: { readonly roomId: string, readonly expectedVersion: number }) {
    return this.creating(async () => {
      await reconcileRoomCancellations(this.store, this.native, pendingRoomCancellationIds(this.store, input.roomId))
      return restoreRoom(this.store, input.roomId, input.expectedVersion)
    })
  }
  sendRoomMessage(input: Parameters<typeof sendRoomMessage>[3] & { readonly quoteRefs?: readonly QuoteRef[] }) {
    return this.creating(async () => {
      assertQuoteAudience(input.quoteRefs)
      await this.ready
      return sendRoomMessage(this.store, this.native, this.config.workspaceRoot, input)
    })
  }
  /** Host-only admission for a native caller. This command is absent from the client RPC surface. */
  async delegateRoomMessage(caller: Session, input: Parameters<typeof sendRoomMessage>[3]) {
    const turn = this.native.currentTurn(caller.id)
    if (turn === null || this.ctx.agents.get(caller.id)?.session !== caller) throw denied('Room delegation requires a live native caller')
    return this.creating(async () => {
      await this.ready
      return sendRoomMessage(this.store, this.native, this.config.workspaceRoot, input, undefined, { sessionId: caller.id, turn })
    })
  }
  cancelRoomDelivery(input: Parameters<typeof cancelRoomDelivery>[2]) { return this.creating(() => cancelRoomDelivery(this.store, this.native, input)) }
  markRoomRead(input: Parameters<typeof markRoomRead>[1]) { return markRoomRead(this.store, input) }
  roomMessages(input: Parameters<typeof listRoomMessages>[1]) { return listRoomMessages(this.store, input) }
  roomContextUsage(input: Parameters<typeof roomContextUsage>[2]) { return roomContextUsage(this.store, this.native, input) }
  bindingContextUsage(bindingId: string) { return readBindingUsage(this.store, this.native, bindingId) }
  richUiViews(input: Parameters<typeof listRichUiViews>[1]) { return listRichUiViews(this.store, input) }
  richUiDataset(input: Parameters<typeof readRichUiDataset>[1]) { return readRichUiDataset(this.store, input) }
  richUiSubmit(input: Parameters<typeof submitRichUiAction>[1]) { return submitRichUiAction(this.store, input) }
  richUiReconcile(input: Parameters<typeof reconcileRichUiAction>[1]) { return reconcileRichUiAction(this.store, input) }
  createRoomSummary(input: Parameters<typeof createRoomSummary>[1]) { return createRoomSummary(this.store, input) }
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
