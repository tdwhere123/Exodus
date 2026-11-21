import {
  isTerminalWorkAttemptStatus,
  isTerminalWorkItemStatus,
  type ActionRequiredItem,
  type SessionBinding,
  type WorkAttempt,
  type WorkAudienceScope,
  type WorkDispatchReceipt,
  type WorkItem,
} from '@exodus/protocol'
import { MOCK_ACTION_REQUIRED } from './fixtures/scenarios.ts'
import type { MockHostState } from './mock-host-state.ts'

export type MockWorkCommandMethod =
  | 'listWorkItems'
  | 'getWorkItem'
  | 'listAttempts'
  | 'cancelWorkItem'
  | 'listActionRequired'
  | 'respondActionRequired'
  | 'createWorkItem'
  | 'forkSession'
  | 'dispatchWorker'
  | 'mergeWorkResult'

const WORK_METHODS = new Set<string>([
  'listWorkItems',
  'getWorkItem',
  'listAttempts',
  'cancelWorkItem',
  'listActionRequired',
  'respondActionRequired',
  'createWorkItem',
  'forkSession',
  'dispatchWorker',
  'mergeWorkResult',
])

export function isMockWorkCommand(method: string): method is MockWorkCommandMethod {
  return WORK_METHODS.has(method)
}

interface MockWorkRequests {
  readonly created: Map<string, { payload: string; workItemId: string }>
  readonly dispatched: Map<string, { payload: string; receipt: WorkDispatchReceipt }>
}

const requestsByHost = new WeakMap<MockHostState, MockWorkRequests>()

function getWorkRequests(state: MockHostState): MockWorkRequests {
  const previous = requestsByHost.get(state)
  if (previous) return previous
  const requests: MockWorkRequests = { created: new Map(), dispatched: new Map() }
  requestsByHost.set(state, requests)
  state.actionRequired = [...state.actionRequired, ...MOCK_ACTION_REQUIRED]
  for (const action of MOCK_ACTION_REQUIRED) {
    state.appendEvent('action/updated', { actionId: action.actionId, bindingId: action.bindingId, status: action.status })
  }
  return requests
}

function payloadKey(req: Record<string, unknown>): string {
  return JSON.stringify(Object.keys(req).sort().map(key => [key, req[key]]))
}

function currentWork(state: MockHostState, id: string): WorkItem {
  const item = state.workItems.find(work => work.workItemId === id)
  if (!item) throw new Error(`not_found: work item "${id}" was not found`)
  return item
}

function checkVersion(entity: string, expected: number, actual: number): void {
  if (expected !== actual) throw new Error(`version_conflict: ${entity} version ${expected} does not match ${actual}`)
}

export function handleMockWorkCommand(
  state: MockHostState,
  method: MockWorkCommandMethod,
  req: Record<string, unknown>,
): unknown {
  const requests = getWorkRequests(state)
  switch (method) {
    case 'listWorkItems':
      return state.workItems.filter(item =>
        (req.ownerBotId === undefined || item.ownerBotId === req.ownerBotId)
        && (req.originBindingId === undefined || item.originBindingId === req.originBindingId)
        && (req.status === undefined || item.status === req.status))
    case 'getWorkItem':
      return currentWork(state, String(req.workItemId))
    case 'listAttempts':
      return state.attempts.filter(attempt => attempt.workItemId === req.workItemId)
    case 'cancelWorkItem':
      return cancelMockWork(state, req)
    case 'listActionRequired':
      return state.actionRequired.filter(item =>
        (req.bindingId === undefined || item.bindingId === req.bindingId)
        && (req.workItemId === undefined || item.workItemId === req.workItemId)
        && (req.includeResolved === true || item.status === 'pending'))
    case 'respondActionRequired':
      return respondMockAction(state, req)
    case 'createWorkItem':
      return createMockWork(state, requests, req)
    case 'forkSession':
    case 'dispatchWorker':
      return dispatchMockWork(state, requests, method, req)
    case 'mergeWorkResult': {
      const work = currentWork(state, String(req.workItemId))
      const attemptId = String(req.attemptId)
      const now = Date.now()
      const attempt = state.attempts.find(a => a.attemptId === attemptId)
      const anchor = {
        anchorId: `anc-${attemptId}`,
        workItemId: work.workItemId,
        attemptId,
        originBindingId: work.originBindingId,
        originMessageId: work.originMessageId,
        summary: attempt?.resultSummary ?? null,
        deliverableRefs: attempt?.deliverableRefs ?? [],
        status: 'completed' as const,
        deliveryMode: (req.deliveryMode as 'ui_only' | undefined) ?? 'ui_only',
        createdAt: now,
      }
      state.workResultAnchors = [
        ...state.workResultAnchors.filter(item => item.attemptId !== attemptId),
        anchor,
      ]
      state.appendEvent('work/result_merged', {
        workItemId: work.workItemId,
        attemptId,
        anchorId: anchor.anchorId,
        deliveryMode: anchor.deliveryMode,
      })
      return anchor
    }
  }
}

function cancelMockWork(state: MockHostState, req: Record<string, unknown>): WorkItem {
  const current = currentWork(state, String(req.workItemId))
  if (current.cancelRequested || isTerminalWorkItemStatus(current.status)) throw new Error('denied: cannot cancel terminal work item')
  checkVersion('work_item', Number(req.expectedVersion), current.version)
  const cancelled = new Set([current.workItemId])
  for (const id of cancelled) {
    state.workItems.filter(item => item.parentWorkItemId === id
      && !isTerminalWorkItemStatus(item.status)).forEach(item => cancelled.add(item.workItemId))
  }
  const now = Date.now()
  state.workItems = state.workItems.map(item => cancelled.has(item.workItemId) ? {
    ...item, status: 'cancelled', activeAttemptId: null, cancelRequested: true, version: item.version + 1, updatedAt: now,
  } : item)
  state.attempts = state.attempts.map(attempt => cancelled.has(attempt.workItemId) && !isTerminalWorkAttemptStatus(attempt.status)
    ? { ...attempt, status: 'cancelled', updatedAt: now } : attempt)
  for (const action of state.actionRequired) {
    if (action.workItemId && cancelled.has(action.workItemId) && action.status === 'pending') {
      saveMockAction(state, { ...action, status: 'invalidated', version: action.version + 1, updatedAt: now })
    }
  }
  state.appendEvent('work/cancelled', { workItemId: current.workItemId })
  return currentWork(state, current.workItemId)
}

function saveMockAction(state: MockHostState, action: ActionRequiredItem): void {
  state.actionRequired = state.actionRequired.map(item => item.actionId === action.actionId ? action : item)
  const alerts = state.alerts[action.bindingId]
  if (alerts) {
    state.alerts = { ...state.alerts, [action.bindingId]: {
      ...alerts, actionRequiredCount: state.actionRequired.filter(item =>
        item.bindingId === action.bindingId && item.status === 'pending').length,
    } }
  }
  state.appendEvent(action.status === 'resolved' ? 'action/resolved' : 'action/updated', {
    actionId: action.actionId, bindingId: action.bindingId, status: action.status, kind: action.kind,
  })
}

function respondMockAction(state: MockHostState, req: Record<string, unknown>): ActionRequiredItem {
  const current = state.actionRequired.find(item => item.actionId === req.actionId)
  if (!current) throw new Error('not_found: action required item not found')
  if (current.kind === 'native_user_question' && current.status === 'resolved'
    && current.version === Number(req.expectedVersion) + 1) return current
  checkVersion('action_required', Number(req.expectedVersion), current.version)
  if (current.status !== 'pending') throw new Error(`denied: action "${current.actionId}" is already ${current.status} and cannot be answered`)
  const epoch = state.attempts.find(attempt => attempt.attemptId === current.attemptId)?.leaseEpoch ?? current.attemptEpoch
  if (req.expectedAttemptEpoch != null && epoch !== null) checkVersion('attempt_epoch', Number(req.expectedAttemptEpoch), epoch)
  if (current.attemptEpoch !== null && epoch !== null) checkVersion('attempt_epoch', current.attemptEpoch, epoch)
  if (current.kind === 'native_approval' && req.decision !== 'allow' && req.decision !== 'deny') {
    throw new Error('invalid: approval decision must be "allow" or "deny"')
  }
  const now = Date.now()
  const interrupted = current.kind === 'native_approval' && current.payload.mockWaiter === 'interrupted'
  const detail = req.answers !== undefined || req.note !== undefined ? {
    ...(req.answers === undefined ? {} : { answers: req.answers }),
    ...(req.note === undefined ? {} : { note: req.note }),
  } : null
  const updated: ActionRequiredItem = {
    ...current, version: current.version + 1, updatedAt: now, status: interrupted ? 'interrupted' : 'resolved',
    resolution: {
      outcome: interrupted ? 'interrupted' : String(req.decision),
      detail: interrupted ? { note: 'approval waiter was not live when response arrived' } : detail,
      resolvedAt: now,
    },
  }
  saveMockAction(state, updated)
  if (interrupted) throw new Error('denied: approval waiter is no longer live; action marked interrupted')
  return updated
}

function createMockWork(state: MockHostState, requests: MockWorkRequests, req: Record<string, unknown>): WorkItem {
  const requestId = String(req.requestId)
  const payload = payloadKey(req)
  const previous = requests.created.get(requestId)
  if (previous) {
    if (previous.payload !== payload) throw new Error(`payload_conflict: request "${requestId}" changed`)
    return currentWork(state, previous.workItemId)
  }
  const now = Date.now()
  const ownerBotId = String(req.ownerBotId)
  const audienceScope = (req.audienceScope as WorkAudienceScope | undefined) ?? {
    kind: 'bot_private', roomId: null, allowedBotIds: [ownerBotId],
  }
  const workItem: WorkItem = {
    workItemId: `wi-mock-${state.workItems.length + 1}`,
    parentWorkItemId: typeof req.parentWorkItemId === 'string' ? req.parentWorkItemId : null,
    title: String(req.title), goal: String(req.goal), acceptanceCriteria: String(req.acceptanceCriteria),
    ownerBotId, originBindingId: String(req.originBindingId),
    originMessageId: typeof req.originMessageId === 'string' ? req.originMessageId : null,
    audienceScope, activeAttemptId: null, status: 'open', cancelRequested: false, workPendingReview: false,
    retryBudgetUsed: 0, maxRetries: typeof req.maxRetries === 'number' ? req.maxRetries : 3,
    nextAttemptAt: null, version: 0, createdAt: now, updatedAt: now,
  }
  state.workItems = [...state.workItems, workItem]
  requests.created.set(requestId, { payload, workItemId: workItem.workItemId })
  state.appendEvent('work/created', { workItemId: workItem.workItemId })
  return workItem
}

function dispatchMockWork(
  state: MockHostState, requests: MockWorkRequests, method: 'forkSession' | 'dispatchWorker', req: Record<string, unknown>,
): WorkDispatchReceipt {
  const requestId = String(req.requestId)
  const payload = `${method}:${payloadKey(req)}`
  const previous = requests.dispatched.get(requestId)
  if (previous) {
    if (previous.payload !== payload) throw new Error(`payload_conflict: request "${requestId}" changed`)
    return previous.receipt
  }

  const work = currentWork(state, String(req.workItemId))
  if (work.cancelRequested || work.activeAttemptId !== null || (work.status !== 'open' && work.status !== 'failed')) {
    throw new Error('denied: work item cannot be dispatched')
  }
  const fork = method === 'forkSession'
  const sourceBindingId = fork ? String(req.sourceBindingId) : work.originBindingId
  const source = state.bindings.find(binding => binding.bindingId === sourceBindingId)
  if (!source) throw new Error('not_found: source binding not found')
  const executor = state.bots.find(bot => bot.botId === (fork ? source.botId : req.callerBotId))
  if (!executor || executor.lifecycleState !== 'active') throw new Error('denied: active executor required')
  const providerId = typeof req.providerId === 'string' ? req.providerId : executor.defaultProviderId
  const modelId = typeof req.modelId === 'string' ? req.modelId : executor.defaultModelId
  if (!providerId || !modelId) throw new Error('denied: executor model is unavailable')
  const now = Date.now()
  const executorKind = fork ? 'bot_fork' : 'ephemeral_worker'
  const attemptNo = state.attempts.filter(attempt => attempt.workItemId === work.workItemId).length + 1
  const bindingId = `${fork ? 'fork' : 'worker'}-mock-${work.workItemId}-${attemptNo}`
  const binding: SessionBinding = {
    bindingId, kind: executorKind, botId: fork ? executor.botId : null, callerBotId: fork ? null : executor.botId,
    roomId: source.roomId, workItemId: work.workItemId, dshSessionId: `dsh-${bindingId}`,
    parentBindingId: sourceBindingId, cutPointRef: fork ? String(req.cutSeq ?? req.cutMessageId ?? '0') : null,
    cwd: typeof req.cwd === 'string' ? req.cwd : req.cwd === null || !fork ? null : source.cwd,
    workspaceTarget: null, status: 'active', leaseVersion: 1, version: 0,
  }
  const attempt: WorkAttempt = {
    attemptId: `att-${work.workItemId}-${attemptNo}`, workItemId: work.workItemId, attemptNo, executorKind,
    bindingId, dshSessionId: binding.dshSessionId, nativeRequestId: requestId,
    frozenConfig: {
      providerId, modelId,
      effort: typeof req.effort === 'string' ? req.effort : executor.defaultEffort,
      cwd: binding.cwd,
      fileRefs: ((req.fileRefs as readonly { path: string }[] | undefined) ?? [])
        .map(ref => ({ path: ref.path, version: 'mock-v1' })),
      bindingId, coordinatorRoleVersion: null,
    },
    leaseOwnerId: state.instanceId, leaseEpoch: 1, retryCount: work.retryBudgetUsed,
    usage: { kind: 'unknown', reason: 'mock_unwired' }, deliverableRefs: [], resultSummary: null,
    status: 'running', error: null, createdAt: now, updatedAt: now,
  }
  const workItem: WorkItem = { ...work, activeAttemptId: attempt.attemptId, status: 'running', version: work.version + 1, updatedAt: now }
  state.bindings = [...state.bindings, binding]
  state.attempts = [...state.attempts, attempt]
  state.workItems = state.workItems.map(item => item.workItemId === workItem.workItemId ? workItem : item)
  state.appendEvent('attempt/planned', { workItemId: workItem.workItemId, attemptId: attempt.attemptId, attemptNo, leaseEpoch: 1 })
  const receipt: WorkDispatchReceipt = {
    workItem, attempt, binding, deliveryState: 'native_accepted', receiptRef: `rcpt-${bindingId}`,
  }
  requests.dispatched.set(requestId, { payload, receipt })
  return receipt
}
