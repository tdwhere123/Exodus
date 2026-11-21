import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService, type InvocationDescriptor } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import {
  HOST_COMMAND_METHODS, parseHostRequest, parseHostResult,
  type HostCommandMethod, type HostCommandRequests, type HostEvent,
} from '@exodus/protocol'
import { streamHostEvents } from './event-stream.ts'
import type { ExodusHost } from './plugin.ts'

/** Real Typert contributions: native Gateway validation, principal and teardown. */
export function mountExodusRemote(ctx: Context, host: ExodusHost) {
  return ctx.plugin({
    name: 'exodus-host-remote', inject: ['typert'],
    apply(child: Context) {
      new ExodusRemote(child, host)
      const invocations: InvocationDescriptor[] = [
        ...HOST_COMMAND_METHODS.map(commandInvocation),
        watchEventsInvocation(),
      ]
      child.typert.register({ package: '@exodus/host', face: 'host', schemas: [],
        model: { services: [], events: [], objects: [] }, invocations })
    },
  })
}

class ExodusRemote extends TypertRemoteService {
  constructor(ctx: Context, private readonly host: ExodusHost) { super(ctx, 'exodusRemote', { namespace: 'exodus' }) }
  async invokeCommand(request: unknown): Promise<unknown> {
    const invocation = this.requireOwner()
    const method = invocation.request.method as HostCommandMethod
    await this.host.ready
    return dispatch(this.host, method, request)
  }

  /** Live HostEvent downlink; published as a stream Remote via typert.register(mode: 'stream'). */
  async *watchEvents(request: { readonly afterSeq?: number }): AsyncIterable<HostEvent> {
    const invocation = this.requireOwner()
    await this.host.ready
    yield* streamHostEvents(this.host.store, request.afterSeq ?? null, invocation.signal)
  }

  private requireOwner(): NonNullable<Context['invocation']> {
    const invocation = this.ctx.invocation
    if (invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'trusted owner principal required', {})
    }
    return invocation
  }
}

function commandInvocation(method: HostCommandMethod): InvocationDescriptor {
  return {
    id: `@exodus/host#${method}`, service: 'exodusRemote', namespace: 'exodus', method,
    implementation: 'invokeCommand', invocation: { kind: 'direct' },
    parameters: [{ name: 'request', wire: 'request', source: 'json',
      codec: { mode: 'strict', typeSymbol: `HostCommandRequests[${method}]`, create: () => ({ parse: value => parseHostRequest(method, value) }) } }],
    result: { mode: 'strict', typeSymbol: `HostCommandResults[${method}]`, create: () => ({ parse: value => parseHostResult(method, value) }) },
  }
}

function watchEventsInvocation(): InvocationDescriptor {
  return {
    id: '@exodus/host#watchEvents', service: 'exodusRemote', namespace: 'exodus', method: 'watchEvents',
    implementation: 'watchEvents', invocation: { kind: 'direct' }, mode: 'stream',
    parameters: [{ name: 'request', wire: 'request', source: 'json',
      codec: { mode: 'strict', typeSymbol: 'WatchEventsRequest', create: () => ({ parse: parseWatchEventsRequest }) } }],
    result: { mode: 'strict', typeSymbol: 'HostEvent', create: () => ({ parse: parseHostEventItem }) },
  }
}

function parseWatchEventsRequest(value: unknown): { afterSeq?: number } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('watchEvents request must be an object')
  const record = value as { afterSeq?: unknown }
  for (const key of Object.keys(record)) {
    if (key !== 'afterSeq') throw new Error(`undeclared ${key}`)
  }
  if (record.afterSeq === undefined) return {}
  if (typeof record.afterSeq !== 'number' || !Number.isSafeInteger(record.afterSeq) || record.afterSeq < 0) {
    throw new Error('afterSeq must be a non-negative integer')
  }
  return { afterSeq: record.afterSeq }
}

function parseHostEventItem(value: unknown): HostEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('host event must be an object')
  const record = value as { seq?: unknown, type?: unknown, createdAt?: unknown, payload?: unknown }
  if (typeof record.seq !== 'number' || !Number.isSafeInteger(record.seq) || record.seq < 0) throw new Error('host event seq')
  if (typeof record.type !== 'string' || record.type.length === 0) throw new Error('host event type')
  if (typeof record.createdAt !== 'number' || !Number.isSafeInteger(record.createdAt) || record.createdAt < 0) {
    throw new Error('host event createdAt')
  }
  if (typeof record.payload !== 'object' || record.payload === null || Array.isArray(record.payload)) {
    throw new Error('host event payload')
  }
  return { seq: record.seq, type: record.type, createdAt: record.createdAt, payload: record.payload as Record<string, unknown> }
}

function dispatch<K extends HostCommandMethod>(host: ExodusHost, method: K, value: unknown): unknown {
  // Re-parse same-process entry too; named cases preserve the shared request type.
  const request = parseHostRequest(method, value)
  const input = <M extends HostCommandMethod>(_: M) => request as unknown as HostCommandRequests[M]
  switch (method) {
    case 'catalog': return host.catalog()
    case 'listBots': return host.listBots()
    case 'settings': return host.settings()
    case 'setBindingCwd': return host.setBindingCwd(input('setBindingCwd'))
    case 'updateUserProfile':
    case 'readCharter':
    case 'saveCharter':
      throw new RemoteError('gateway/bad-request', `${method} is not implemented yet`, {})
    case 'usageLedger': return host.usageLedger(input('usageLedger'))
    case 'providerDirectory': return host.providerDirectory()
    case 'botSkills': return host.botSkills(input('botSkills').botId)
    case 'lifecycleImpact': return host.lifecycleImpact(input('lifecycleImpact').botId)
    case 'lifecycleOp': { const r = input('lifecycleOp'); return host.lifecycleOp(r.botId, r.kind) }
    case 'createBot': return host.createBot(input('createBot'))
    case 'batchCreate': { const r = input('batchCreate'); return host.batchCreate(r.requestId, r.items, { retry: r.retry ?? false }) }
    case 'authorizeCreation': host.authorizeCreation(input('authorizeCreation')); return null
    case 'setPrimary': { const r = input('setPrimary'); return host.setPrimaryBot(r.botId, r.expectedVersion) }
    case 'updateDefaults': { const r = input('updateDefaults'); return host.updateDefaults(r.botId, r) }
    case 'updateBotProfile': return host.updateBotProfile(input('updateBotProfile'))
    case 'send': return host.send(input('send'))
    case 'reconcile': return host.reconcile(input('reconcile').requestId)
    case 'queue': return host.queue(input('queue').bindingId)
    case 'editQueued': return host.editQueued(input('editQueued'))
    case 'removeQueued': return host.removeQueued(input('removeQueued')).then(() => null)
    case 'stop': return host.stop(input('stop'))
    case 'emergencyStop': { const r = input('emergencyStop'); return host.setEmergencyStop(r.active, r.expectedVersion).then(() => null) }
    case 'archive': { const r = input('archive'); return host.archive(r.botId, r.successorPrimaryBotId, r.expectedVersion) }
    case 'restore': { const r = input('restore'); return host.restore(r.botId, r.expectedVersion) }
    case 'permanentlyDelete': { const r = input('permanentlyDelete'); return host.permanentlyDelete(r.botId, r.successorPrimaryBotId, r.expectedVersion) }
    case 'events': return host.events(input('events').cursor)
    case 'markRead': { const r = input('markRead'); host.markRead(r.bindingId, r.state); return null }
    case 'alerts': {
      const r = input('alerts')
      if ('scopeKind' in r && r.scopeKind === 'room') return host.alerts('room', r.roomId)
      return host.alerts('binding', r.bindingId)
    }
    // Owner authorization is derived here, never accepted as a caller's botId list.
    case 'searchMain': return host.searchMain(input('searchMain').query, host.listBots().filter(bot => bot.lifecycleState !== 'deleted_tombstone').map(bot => bot.botId))
    case 'searchRoom': return host.searchRoom(input('searchRoom'))
    case 'searchMemory': return host.searchMemory()
    case 'createWorkItem': return host.createWorkItem(input('createWorkItem'))
    case 'listWorkItems': return host.listWorkItems(input('listWorkItems'))
    case 'getWorkItem': return host.getWorkItem(input('getWorkItem').workItemId)
    case 'listAttempts': return host.listAttempts(input('listAttempts').workItemId)
    case 'cancelWorkItem': return host.cancelWorkItem(input('cancelWorkItem'))
    case 'dispatchWorker': return host.dispatchWorker(input('dispatchWorker'))
    case 'forkSession': {
      const request = input('forkSession')
      if (request.cutSeq === undefined || request.cutMessageId != null) {
        throw new RemoteError('gateway/bad-request', 'forkSession by cutMessageId is not implemented yet', {})
      }
      return host.forkSession({ ...request, cutSeq: request.cutSeq })
    }
    case 'mergeWorkResult': return host.mergeWorkResult(input('mergeWorkResult'))
    case 'listActionRequired': return host.listActionRequired(input('listActionRequired'))
    case 'respondActionRequired': return host.respondActionRequired(input('respondActionRequired'))
    case 'createRoutine': return host.createRoutine(input('createRoutine'))
    case 'listRoutines': return host.listRoutines(input('listRoutines'))
    case 'triggerRoutine': return host.triggerRoutine(input('triggerRoutine'))
    case 'updateRoutine': return host.updateRoutine(input('updateRoutine'))
    case 'createRoom': return host.createRoom(input('createRoom'))
    case 'getRoom': return host.getRoom(input('getRoom').roomId)
    case 'listRooms': return host.listRooms(input('listRooms'))
    case 'addRoomMember': return host.addRoomMember(input('addRoomMember'))
    case 'removeRoomMember': return host.removeRoomMember(input('removeRoomMember'))
    case 'handoffCoordinator': return host.handoffCoordinator(input('handoffCoordinator'))
    case 'archiveRoom': return host.archiveRoom(input('archiveRoom'))
    case 'restoreRoom': return host.restoreRoom(input('restoreRoom'))
    case 'sendRoomMessage': return host.sendRoomMessage(input('sendRoomMessage'))
    case 'cancelRoomDelivery': return host.cancelRoomDelivery(input('cancelRoomDelivery'))
    case 'markRoomRead': return host.markRoomRead(input('markRoomRead'))
    case 'roomMessages': return host.roomMessages(input('roomMessages'))
    case 'roomContextUsage': return host.roomContextUsage(input('roomContextUsage'))
    case 'bindingContextUsage': return host.bindingContextUsage(input('bindingContextUsage').bindingId)
    case 'richUiViews': return host.richUiViews(input('richUiViews'))
    case 'richUiDataset': return host.richUiDataset(input('richUiDataset'))
    case 'richUiSubmit': return host.richUiSubmit(input('richUiSubmit'))
    case 'richUiReconcile': return host.richUiReconcile(input('richUiReconcile'))
    case 'createRoomSummary': return host.createRoomSummary(input('createRoomSummary'))
  }
}
declare module '@deepseek-ai/cordis' { interface Context { exodusRemote: ExodusRemote } }
