import { expect, it } from 'vitest'
import { HOST_COMMAND_METHODS, parseHostRequest, parseHostResult, type HostCommandMethod } from '../src/host-command.ts'

it('preserves Markdown and validates charter scope and version at the RPC boundary', () => {
  const shared = { scope: 'shared', botId: null, content: '# Shared\n\n', updatedAt: null, version: 0 }
  const bot = { ...shared, scope: 'bot', botId: 'bot-1', content: '# Bot\n', updatedAt: 12, version: 1 }
  for (const document of [shared, bot]) {
    const read = { botId: document.botId }
    const save = { ...read, content: document.content, expectedVersion: null }
    expect(parseHostRequest('readCharter', read)).toEqual(read)
    expect(parseHostRequest('saveCharter', save)).toEqual(save)
    expect(parseHostResult('readCharter', document)).toEqual(document)
    expect(parseHostResult('saveCharter', document)).toEqual(document)
  }
  expect(() => parseHostRequest('saveCharter', { botId: null, content: '' })).toThrow()
  expect(() => parseHostResult('readCharter', { ...shared, botId: 'bot-1' })).toThrow(/scope/)
  expect(() => parseHostResult('saveCharter', { ...bot, botId: null })).toThrow(/scope/)
})

it('accepts a legacy Fork sequence or a message cut and requires at least one usable selector', () => {
  const fork = { requestId: 'req', workItemId: 'work', sourceBindingId: 'binding', taskBrief: 'Continue' }
  for (const cut of [{ cutSeq: 0 }, { cutMessageId: 'msg' }, { cutSeq: 0, cutMessageId: null }]) {
    expect(parseHostRequest('forkSession', { ...fork, ...cut })).toEqual({ ...fork, ...cut })
  }
  expect(() => parseHostRequest('forkSession', { ...fork, cutMessageId: null })).toThrow(/cutSeq or cutMessageId/)
  expect(() => parseHostRequest('forkSession', { ...fork, cutMessageId: '' })).toThrow()
})

it('admits nullable workspace profile updates and requires a binding cwd value', () => {
  const settings = { primaryBotId: null, permissionPresetRef: 'default', globalEmergencyStop: false, version: 0 }
  const profile = { userDisplayName: 'Ada', userAvatarSpec: { kind: 'hue', hueIndex: 0 } }
  for (const patch of [{}, profile, { userDisplayName: null, userAvatarSpec: null }]) {
    const request = { expectedVersion: null, ...patch }
    expect(parseHostRequest('updateUserProfile', request)).toEqual(request)
    expect(parseHostResult('updateUserProfile', { ...settings, ...patch })).toEqual({ ...settings, ...patch })
  }
  expect(() => parseHostRequest('updateUserProfile', profile)).toThrow()
  expect(() => parseHostResult('updateUserProfile', { ...settings, userDisplayName: 42 })).toThrow()
  expect(parseHostRequest('setBindingCwd', { bindingId: 'binding', cwd: null })).toEqual({ bindingId: 'binding', cwd: null })
  const versioned = { bindingId: 'binding', cwd: '/workspace', expectedVersion: 2 }
  expect(parseHostRequest('setBindingCwd', versioned)).toEqual(versioned)
  expect(() => parseHostRequest('setBindingCwd', { ...versioned, expectedVersion: -1 })).toThrow()
  expect(() => parseHostRequest('setBindingCwd', { bindingId: 'binding' })).toThrow()
})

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
  expect(() => parseHostResult('queue', { bindingId: 'b', sessionId: 's', agentStatus: 'idle', activeTurn: null, remaining: undefined })).toThrow(/array/)
  expect(() => parseHostResult('stop', { remaining: 0, result: 'stopped', stoppedTurn: 1 })).toThrow(/not stopped proof/)
  expect(() => parseHostResult('events', { kind: 'seq', events: [], nextSeq: 0 })).toThrow()
  expect(() => parseHostResult('catalog', [{ providerId: 'p', modelId: 'm', efforts: [], defaultEffort: 'high' }])).toThrow(/not supported/)
  expect(() => parseHostResult('archive', { opId: 'o', botId: 'b', version: 0, kind: 'archive', items: [{ kind: 'dsh_private_session', state: 'ready', detail: null }] })).toThrow(/cleanup item state/)
})

it('requires a nullable active Turn in queue snapshots', () => {
  const queue = { bindingId: 'b', sessionId: 's', remaining: [] }
  expect(parseHostResult('queue', { ...queue, agentStatus: 'running', activeTurn: 2 }).activeTurn).toBe(2)
  for (const agentStatus of ['idle', 'missing', 'running']) {
    expect(parseHostResult('queue', { ...queue, agentStatus, activeTurn: null }).activeTurn).toBeNull()
  }
  for (const activeTurn of [undefined, 0, -1, 1.5, '2']) {
    expect(() => parseHostResult('queue', { ...queue, agentStatus: 'running', activeTurn })).toThrow(/positive integer/)
  }
  expect(() => parseHostResult('queue', { ...queue, agentStatus: 'idle', activeTurn: 2 })).toThrow(/running Agent/)
})

it('accepts only provider, model, and optional nullable effort in a send execution override', () => {
  const send = { requestId: 'r', botId: 'b', bindingId: 'fork', text: 'follow up' }
  const execution = { providerId: 'p', modelId: 'm' }
  for (const executionOverride of [execution, { ...execution, effort: null }, { ...execution, effort: 'high' }]) {
    expect(parseHostRequest('send', { ...send, executionOverride }).executionOverride).toEqual(executionOverride)
  }
  for (const executionOverride of [
    null, [], { providerId: 'p' }, { ...execution, providerId: ' ' }, { ...execution, effort: 3 },
    { ...execution, effort: '' }, { ...execution, defaultEffort: 'high' },
  ]) {
    expect(() => parseHostRequest('send', { ...send, executionOverride })).toThrow()
  }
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

it('validates profile updates, room-scoped alerts, room search, createBot avatars, and latest previews', () => {
  expect(HOST_COMMAND_METHODS).toContain('updateBotProfile')
  expect(parseHostRequest('createBot', {
    requestId: 'r1',
    name: 'Ada',
    avatarSpec: { kind: 'orb', hue: '#4A9DF0' },
  }).avatarSpec).toEqual({ kind: 'orb', hue: '#4A9DF0' })
  expect(parseHostRequest('updateBotProfile', {
    botId: 'bot-1',
    expectedVersion: 3,
    name: 'Ada',
    avatarSpec: { kind: 'photo', resourceRef: 'photo-1', crop: { x: 0, y: 0, scale: 1 } },
    skillFilterPolicy: null,
  }).expectedVersion).toBe(3)
  expect(() => parseHostRequest('updateBotProfile', { botId: 'bot-1' })).toThrow()

  expect(parseHostRequest('alerts', { bindingId: 'bind-1' })).toEqual({ bindingId: 'bind-1' })
  expect(parseHostRequest('alerts', { scopeKind: 'binding', bindingId: 'bind-1' })).toEqual({
    scopeKind: 'binding',
    bindingId: 'bind-1',
  })
  expect(parseHostRequest('alerts', { scopeKind: 'room', roomId: 'room-1' })).toEqual({
    scopeKind: 'room',
    roomId: 'room-1',
  })
  expect(() => parseHostRequest('alerts', { scopeKind: 'room', bindingId: 'bind-1' })).toThrow()
  expect(() => parseHostRequest('alerts', { bindingId: 'bind-1', roomId: 'room-1' })).toThrow(/undeclared/)

  expect(parseHostRequest('searchRoom', { query: 'hello', roomId: 'room-1', limit: 8 }).limit).toBe(8)
  expect(() => parseHostRequest('searchRoom', {})).toThrow()
  expect(parseHostResult('searchRoom', [{
    roomId: 'room-1',
    roomMessageId: 'rmsg-1',
    seq: 4,
    authorKind: 'user',
    authorId: 'user',
    excerpt: 'hello',
    createdAt: 20,
  }])).toHaveLength(1)

  const bot = {
    botId: 'bot-1',
    name: 'Ada',
    avatarSpec: { kind: 'hue', hueIndex: 0 },
    defaultProviderId: null,
    defaultModelId: null,
    defaultEffort: null,
    readinessState: 'identity_created',
    lifecycleState: 'active',
    version: 3,
    createdAt: 1,
    updatedAt: 2,
  }
  expect(parseHostResult('updateBotProfile', bot).name).toBe('Ada')
  const runtime = { systemPrompt: 'x'.repeat(16_000), defaultCwd: '/tmp/project' }
  for (const patch of [{}, runtime, { systemPrompt: null, defaultCwd: null }]) {
    const create = { requestId: 'r1', name: 'Ada', ...patch }
    expect(parseHostRequest('createBot', create)).toEqual(create)
    const update = { botId: 'bot-1', expectedVersion: 3, cwd: null, ...patch }
    expect(parseHostRequest('updateBotProfile', update)).toEqual(update)
    expect(parseHostResult('updateBotProfile', { ...bot, ...patch })).toEqual({ ...bot, ...patch })
  }
  const oversized = { systemPrompt: runtime.systemPrompt + 'x' }
  expect(() => parseHostRequest('createBot', { requestId: 'r1', name: 'Ada', ...oversized })).toThrow(/16000/)
  expect(() => parseHostResult('updateBotProfile', { ...bot, ...oversized })).toThrow(/16000/)

  const snapshot = {
    instanceId: 'inst-1',
    nextSeq: 0,
    bots: [],
    settings: { primaryBotId: null, permissionPresetRef: 'default', globalEmergencyStop: false, version: 0 },
    bindings: [],
    alerts: {},
    messages: [],
    deliveries: [],
    latestPreviews: [
      { scopeKind: 'binding', scopeId: 'bind-1', excerpt: 'hi', updatedAt: 9 },
      { scopeKind: 'room', scopeId: 'room-1', excerpt: '', updatedAt: 10 },
    ],
  }
  const page = parseHostResult('events', { kind: 'resync', snapshot })
  expect(page.kind).toBe('resync')
  if (page.kind !== 'resync') throw new Error('expected resync page')
  expect(page.snapshot.latestPreviews).toHaveLength(2)
  expect(() => parseHostResult('events', {
    kind: 'resync',
    snapshot: {
      ...snapshot,
      latestPreviews: [{ scopeKind: 'worker', scopeId: 'wi-1', excerpt: 'x', updatedAt: 1 }],
    },
  })).toThrow(/preview scope/)
  expect(() => parseHostResult('events', {
    kind: 'resync',
    snapshot: {
      ...snapshot,
      latestPreviews: [{ scopeKind: 'binding', scopeId: 'bind-1', excerpt: 'hi', updatedAt: 9, title: 'leak' }],
    },
  })).toThrow(/undeclared/)
})
