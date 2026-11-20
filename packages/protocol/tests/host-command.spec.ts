import { expect, it } from 'vitest'
import { HOST_COMMAND_METHODS, parseHostRequest, parseHostResult, type HostCommandMethod } from '../src/host-command.ts'

it('does not admit Object prototype names as declared RPC fields or methods', () => {
  for (const field of ['constructor', '__proto__', 'toString']) {
    expect(() => parseHostRequest('listBots', JSON.parse(`{"${field}":{}}`))).toThrow(/undeclared/)
    expect(() => parseHostRequest(field as HostCommandMethod, {})).toThrow(/unknown Host command/)
  }
})

it('rejects authority injection, ambiguous targets, missing CAS and false native completion at the shared RPC boundary', () => {
  expect(() => parseHostRequest('send', { requestId: 'r', botId: 'b', text: 'x', principal: { kind: 'owner' } })).toThrow(/undeclared/)
  expect(() => parseHostRequest('send', { requestId: 'r', botId: 'b', text: 'x', mode: 'steer' })).toThrow(/targetTurn/)
  expect(() => parseHostRequest('send', { requestId: 'r', botId: 'b', text: 'x', targetTurn: 1 })).toThrow(/ordinary send/)
  expect(() => parseHostRequest('archive', { botId: 'b', successorPrimaryBotId: null })).toThrow()
  expect(() => parseHostRequest('permanentlyDelete', { botId: 'b', successorPrimaryBotId: null, expectedVersion: 0, confirmed: false })).toThrow(/confirmation/)
  expect(() => parseHostResult('queue', { bindingId: 'b', sessionId: 's', agentStatus: 'idle', remaining: undefined })).toThrow(/array/)
  expect(() => parseHostResult('stop', { remaining: 0, result: 'stopped', stoppedTurn: 1 })).toThrow(/not stopped proof/)
  expect(() => parseHostResult('events', { kind: 'seq', events: [], nextSeq: 0 })).toThrow()
  expect(() => parseHostResult('catalog', [{ providerId: 'p', modelId: 'm', efforts: [], defaultEffort: 'high' }])).toThrow(/not supported/)
  expect(() => parseHostResult('archive', { opId: 'o', botId: 'b', version: 0, kind: 'archive', items: [{ kind: 'dsh_private_session', state: 'ready', detail: null }] })).toThrow(/cleanup item state/)
})

it('validates work, action-required, and routine RPC requests, results, and resync collections', () => {
  for (const method of [
    'createWorkItem', 'listWorkItems', 'getWorkItem', 'listAttempts', 'cancelWorkItem',
    'dispatchWorker', 'forkSession', 'mergeWorkResult',
    'listActionRequired', 'respondActionRequired',
    'createRoutine', 'listRoutines', 'triggerRoutine', 'updateRoutine',
  ] as const) {
    expect(HOST_COMMAND_METHODS).toContain(method)
  }

  expect(parseHostRequest('createWorkItem', {
    requestId: 'r1',
    ownerBotId: 'bot-1',
    originBindingId: 'bind-1',
    title: 'Task',
    goal: 'Do work',
    acceptanceCriteria: '',
    maxRetries: 3,
  }).maxRetries).toBe(3)
  expect(() => parseHostRequest('createWorkItem', {
    requestId: 'r1',
    ownerBotId: 'bot-1',
    originBindingId: 'bind-1',
    title: 'Task',
    goal: 'Do work',
    acceptanceCriteria: '',
    maxRetries: 4,
  })).toThrow(/maxRetries/)
  expect(() => parseHostRequest('createWorkItem', {
    requestId: 'r1',
    ownerBotId: 'bot-1',
    originBindingId: 'bind-1',
    title: 'Task',
    goal: 'Do work',
    acceptanceCriteria: '',
    principal: 'owner',
  })).toThrow(/undeclared/)

  expect(() => parseHostRequest('cancelWorkItem', { workItemId: 'wi-1' })).toThrow()
  expect(() => parseHostRequest('respondActionRequired', {
    actionId: 'act-1',
    expectedVersion: 1,
    expectedAttemptEpoch: 0,
    decision: 'approve',
  })).toThrow(/positive integer/)
  expect(parseHostRequest('forkSession', {
    requestId: 'r2',
    workItemId: 'wi-1',
    sourceBindingId: 'bind-1',
    cutSeq: 4,
    taskBrief: 'Continue in fork',
    deliveryMode: 'wake_parent',
  }).cutSeq).toBe(4)
  expect(parseHostRequest('createRoutine', {
    requestId: 'r3',
    ownerBotId: 'bot-1',
    originBindingId: 'bind-1',
    title: 'Hourly check',
    sourceKind: 'event',
    triggerSpec: { topic: 'build' },
    policyScope: { allowWrite: false },
    cooldownMs: 1000,
  }).sourceKind).toBe('event')

  const workItem = {
    workItemId: 'wi-1',
    parentWorkItemId: null,
    title: 'Task',
    goal: 'Do work',
    acceptanceCriteria: 'Done',
    ownerBotId: 'bot-1',
    originBindingId: 'bind-1',
    originMessageId: null,
    audienceScope: { kind: 'bot_private', roomId: null, allowedBotIds: ['bot-1'] },
    activeAttemptId: 'att-1',
    status: 'running',
    cancelRequested: false,
    workPendingReview: false,
    retryBudgetUsed: 0,
    maxRetries: 3,
    nextAttemptAt: null,
    version: 1,
    createdAt: 1,
    updatedAt: 2,
  }
  const attempt = {
    attemptId: 'att-1',
    workItemId: 'wi-1',
    attemptNo: 1,
    executorKind: 'ephemeral_worker',
    bindingId: 'bind-w',
    dshSessionId: 'dsh-w',
    nativeRequestId: 'nr-1',
    frozenConfig: {
      providerId: 'p',
      modelId: 'm',
      effort: null,
      cwd: null,
      fileRefs: [],
      bindingId: 'bind-w',
      coordinatorRoleVersion: null,
    },
    leaseOwnerId: 'host-1',
    leaseEpoch: 1,
    retryCount: 0,
    usage: { kind: 'unknown', reason: 'pending' },
    deliverableRefs: [],
    resultSummary: null,
    status: 'running',
    error: null,
    createdAt: 1,
    updatedAt: 2,
  }
  const workerBinding = {
    bindingId: 'bind-w',
    kind: 'ephemeral_worker',
    botId: null,
    callerBotId: 'bot-1',
    roomId: null,
    workItemId: 'wi-1',
    dshSessionId: 'dsh-w',
    parentBindingId: 'bind-1',
    cutPointRef: null,
    cwd: null,
    workspaceTarget: null,
    status: 'active',
    leaseVersion: 1,
    version: 0,
  }

  expect(parseHostResult('dispatchWorker', {
    workItem,
    attempt,
    binding: workerBinding,
    deliveryState: 'native_accepted',
    receiptRef: 'rec-1',
  }).receiptRef).toBe('rec-1')
  expect(() => parseHostResult('dispatchWorker', {
    workItem,
    attempt,
    binding: workerBinding,
    deliveryState: 'native_accepted',
    receiptRef: null,
  })).toThrow(/receipt evidence/)
  expect(() => parseHostResult('dispatchWorker', {
    workItem,
    attempt: { ...attempt, workItemId: 'wi-other' },
    binding: workerBinding,
    deliveryState: 'pending_dispatch',
    receiptRef: null,
  })).toThrow(/mismatch/)

  expect(() => parseHostResult('events', {
    kind: 'resync',
    snapshot: {
      instanceId: 'inst-1',
      nextSeq: 0,
      bots: [],
      settings: { primaryBotId: null, permissionPresetRef: 'default', globalEmergencyStop: false, version: 0 },
      bindings: [],
      alerts: {},
      messages: [],
      deliveries: [],
      workItems: [{ ...workItem, maxRetries: 9 }],
    },
  })).toThrow(/maxRetries/)

  expect(() => parseHostResult('events', {
    kind: 'seq',
    instanceId: 'inst-1',
    nextSeq: 2,
    events: [{
      seq: 1,
      createdAt: 10,
      type: 'room/delivery_updated',
      payload: {
        roomId: 'room-1',
        roomMessageId: 'rmsg-1',
        deliveryId: 'del-1',
        recipientBotId: 'bot-1',
        deliveryState: 'native_accepted',
        receiptRef: null,
      },
    }],
  })).toThrow(/receipt evidence/)
})
