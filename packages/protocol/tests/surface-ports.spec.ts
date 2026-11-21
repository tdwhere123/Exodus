import { expect, it } from 'vitest'
import {
  botId,
  memoryScopeForView,
  parseAvatarSpec,
  parseContextDeliveryView,
  parseConversationViewRef,
  parseGraphSlice,
  parseImportBatchCounts,
  parseImportSelection,
  parseImportSessionCandidate,
  parseMemoryItemView,
  parseMemoryDetailView,
  parseMemoryPage,
  parseMemoryProcessingState,
  parseMemoryScope,
  parseSourceView,
  parseSurfaceInvalidation,
  parseSurfaceReceipt,
  parseSurfaceResult,
  parseWorkspaceRequest,
  parseWorkspaceResult,
  parseRedactedText,
  roomId,
  workItemId,
} from '../src/index.ts'

it('validates directory browser requests and full breadcrumb results', () => {
  for (const request of [{}, { path: null }, { path: '/workspace/project' }]) {
    expect(parseWorkspaceRequest('listDirectories', request)).toEqual(request)
  }
  expect(() => parseWorkspaceRequest('listDirectories', { path: 1 })).toThrow()
  const result = {
    status: 'ok', dataSource: 'live',
    value: {
      defaultRoot: '/workspace', currentPath: '/workspace/project', parentPath: '/workspace',
      ancestors: [{ name: 'workspace', path: '/workspace' }],
      entries: [{ name: 'src', path: '/workspace/project/src' }], truncated: false,
    },
  }
  expect(parseWorkspaceResult('listDirectories', result)).toEqual(result)
  expect(() => parseWorkspaceResult('listDirectories', {
    ...result, value: { ...result.value, entries: [{ name: 'src' }] },
  })).toThrow()
})

it('parses surface results and rejects denial side channels and prototype keys', () => {
  expect(parseSurfaceResult(value => {
    if (typeof value !== 'string') throw new Error('expected text')
    return value
  })({ status: 'ok', dataSource: 'live', value: 'ready' })).toEqual({
    status: 'ok',
    dataSource: 'live',
    value: 'ready',
  })
  expect(parseSurfaceResult(() => null)({
    status: 'unavailable',
    dataSource: 'mock_unwired',
    reason: 'alaya_not_connected',
  }).status).toBe('unavailable')
  expect(parseSurfaceResult(() => null)({
    status: 'denied',
    dataSource: 'live',
    reason: 'not a member',
  })).toEqual({ status: 'denied', dataSource: 'live', reason: 'not a member' })
  expect(() => parseSurfaceResult(() => null)({
    status: 'denied',
    dataSource: 'live',
    reason: 'not a member',
    titles: ['secret'],
    counts: 3,
  })).toThrow(/undeclared/)
  expect(() => parseSurfaceReceipt(value => {
    if (typeof value !== 'string' || !value) throw new Error('expected nonempty string')
    return value
  })({
    status: 'unknown_pending_reconcile',
    dataSource: 'live',
    requestId: 'req-1',
    ref: 'mem-1',
  })).toThrow(/undeclared/)
  expect(parseSurfaceInvalidation({ kind: 'import_scan', targetId: 'scan-1' }).kind).toBe('import_scan')
  for (const field of ['__proto__', 'constructor', 'prototype']) {
    expect(() => parseSurfaceInvalidation(JSON.parse(`{"kind":"import_scan","targetId":"scan-1","${field}":{}}`))).toThrow(/undeclared/)
    expect(() => parseMemoryProcessingState(JSON.parse(`{"state":"submitted","${field}":{}}`))).toThrow(/undeclared/)
  }
})

it('keeps memory formation off processing states and rejects formed zero', () => {
  expect(parseMemoryProcessingState({
    state: 'completed',
    formation: { kind: 'zero_memory_formed' },
  })).toEqual({ state: 'completed', formation: { kind: 'zero_memory_formed' } })
  expect(parseMemoryProcessingState({
    state: 'completed',
    formation: { kind: 'formed', memoryCount: 2 },
  }).state).toBe('completed')
  expect(() => parseMemoryProcessingState({
    state: 'processing',
    formation: { kind: 'zero_memory_formed' },
  })).toThrow(/undeclared/)
  expect(() => parseMemoryProcessingState({
    state: 'completed',
    formation: { kind: 'formed', memoryCount: 0 },
  })).toThrow(/positive integer/)
  expect(() => parseMemoryProcessingState({
    state: 'completed',
    formation: { kind: 'formed', memoryCount: 1.5 },
  })).toThrow(/positive integer/)
  expect(parseMemoryProcessingState({ state: 'status_unavailable' }).state).toBe('status_unavailable')
})

it('parses import and memory surface payloads without coercing unknown counts to zero', () => {
  expect(parseRedactedText([
    { kind: 'text', text: 'hello ' },
    { kind: 'redacted', category: 'api_key' },
    { kind: 'gap', reason: 'truncated' },
  ])).toHaveLength(3)
  expect(() => parseRedactedText([{ kind: 'redacted', category: 'api_key', text: 'sk-live' }])).toThrow(/undeclared/)
  expect(parseImportBatchCounts({
    parsedSessions: null,
    submittedSources: 2,
    formedMemories: null,
  })).toEqual({ parsedSessions: null, submittedSources: 2, formedMemories: null })
  expect(() => parseImportBatchCounts({
    parsedSessions: 0,
    submittedSources: 0,
  })).toThrow()
  expect(parseImportSelection({
    selectedSessionKeys: ['s1'],
    excludedSessionKeys: ['s2'],
  }).selectedSessionKeys).toEqual(['s1'])
  expect(() => parseImportSelection({
    selectedSessionKeys: ['s1'],
    excludedSessionKeys: ['s1'],
  })).toThrow(/both selected and excluded/)
  expect(parseImportSessionCandidate({
    sessionKey: 'sess-1',
    tool: 'codex_cli',
    projectLabel: 'app',
    title: 'First chat',
    preview: [{ kind: 'text', text: 'hi' }],
    status: 'new',
    messageCount: null,
    startedAt: null,
    endedAt: null,
    sourcePath: '/tmp/session.jsonl',
  }).messageCount).toBeNull()
  expect(parseMemoryItemView({
    memoryRef: 'mem-1',
    scope: { kind: 'bot', botId: 'bot-1' },
    excerpt: 'remembered',
    updatedAt: 9,
    sourceCount: null,
  }).sourceCount).toBeNull()
  expect(parseMemoryScope({
    kind: 'user_admin',
    lens: { kind: 'room_shared', roomId: 'room-1' },
  }).kind).toBe('user_admin')
})

it('maps conversation views to memory scopes and leaves workers without a scope', () => {
  expect(memoryScopeForView({ kind: 'main', botId: botId('bot-1') })).toEqual({ kind: 'bot', botId: 'bot-1' })
  expect(memoryScopeForView({ kind: 'fork', botId: botId('bot-1') })).toEqual({ kind: 'bot', botId: 'bot-1' })
  expect(memoryScopeForView({ kind: 'room', roomId: roomId('room-1') })).toEqual({ kind: 'room_shared', roomId: 'room-1' })
  expect(memoryScopeForView(parseConversationViewRef({ kind: 'room_member', roomId: 'room-1', botId: 'bot-1' })))
    .toEqual({ kind: 'room_shared', roomId: 'room-1' })
  expect(memoryScopeForView({ kind: 'worker', workItemId: workItemId('wi-1') })).toBeNull()
})

it('preserves memory grant versions and partial delivery evidence', () => {
  const page = { items: [], continuation: null, completeness: 'complete' }
  expect(parseMemoryPage({ ...page, grantVersion: null }).grantVersion).toBeNull()
  expect(parseMemoryPage({ ...page, grantVersion: 0 }).grantVersion).toBe(0)
  expect(() => parseMemoryPage(page)).toThrow()
  const entry = {
    memoryRef: 'mem-1', sourceRef: 'src-1', excerpt: 'partial text',
    scope: { kind: 'room_shared', roomId: 'room-1' }, deliveryRef: 'delivery-1',
    coverage: { kind: 'partial', deliveredFragments: 1, totalFragments: 2 },
  }
  const delivered = {
    status: 'delivered', requestId: 'req-1', nativeRequestId: 'native-1', snapshotId: 'snap-1', turn: 2,
    entries: [entry],
  }
  expect(parseContextDeliveryView(delivered)).toEqual(delivered)
  expect(parseContextDeliveryView({ status: 'evidence_unavailable', reason: 'interrupted' })).toEqual({
    status: 'evidence_unavailable', reason: 'interrupted',
  })
  expect(() => parseContextDeliveryView({
    ...delivered, entries: [{ ...entry, coverage: { kind: 'partial', deliveredFragments: 2, totalFragments: 2 } }],
  })).toThrow(/partial coverage/)
})

it('requires graph and detail grant evidence, bounded graph labels, and an explicit message location', () => {
  const node = { memoryRef: 'mem-1', label: 'Excerpt', updatedAt: null, layer: 'source', group: null }
  const edge = { from: 'mem-1', to: 'mem-2', kind: 'citation', evidenceCount: null, edgeClass: 'path_projection' }
  const graph = { nodes: [node], edges: [edge], focus: 'mem-1', continuation: null, completeness: 'partial', grantVersion: 3 }
  expect(parseGraphSlice(graph)).toEqual(graph)
  expect(() => parseGraphSlice({ ...graph, grantVersion: undefined })).toThrow()
  expect(() => parseGraphSlice({ ...graph, edges: [{ ...edge, edgeClass: 'similarity' }] })).toThrow(/graph edge class/)
  expect(() => parseGraphSlice({ ...graph, nodes: [{ ...node, layer: 'raw' }] })).toThrow(/graph node layer/)

  const message = { kind: 'exodus_message', sourceRef: 'src-1', messageId: 'msg-1', excerpt: 'Evidence' }
  const source = { ...message, location: { kind: 'room', roomId: 'room-1' } }
  expect(parseSourceView(source)).toEqual(source)
  expect(() => parseSourceView({ ...message, location: { kind: 'bot', roomId: 'room-1' } })).toThrow(/undeclared/)
  const notWired = { state: 'not_wired' }
  const detail = {
    memoryRef: 'mem-1', scope: { kind: 'room_shared', roomId: 'room-1' }, body: 'Evidence', updatedAt: null,
    graph, grantVersion: 3, sources: [source],
    governance: { capabilities: { correct: notWired, remember: notWired, retire: notWired, manage_grants: notWired }, current: { state: 'idle' } },
  }
  expect(parseMemoryDetailView({ ...detail, grantVersion: null }).grantVersion).toBeNull()
  expect(() => parseMemoryDetailView({ ...detail, grantVersion: -1 })).toThrow()
})

it('accepts orb custom colors, photo crops, and keeps hue avatars', () => {
  expect(parseAvatarSpec({ kind: 'hue', hueIndex: 5 })).toEqual({ kind: 'hue', hueIndex: 5 })
  expect(parseAvatarSpec({ kind: 'image', resourceRef: 'img-1' }).kind).toBe('image')
  expect(parseAvatarSpec({ kind: 'orb', hue: 'sky-blue' })).toEqual({ kind: 'orb', hue: 'sky-blue' })
  expect(parseAvatarSpec({ kind: 'orb', hue: '#4A9DF0' })).toEqual({ kind: 'orb', hue: '#4A9DF0' })
  expect(parseAvatarSpec({
    kind: 'photo',
    resourceRef: 'photo-1',
    crop: { x: 0.2, y: 0.1, scale: 1.25 },
  })).toEqual({
    kind: 'photo',
    resourceRef: 'photo-1',
    crop: { x: 0.2, y: 0.1, scale: 1.25 },
  })
  expect(parseAvatarSpec({ kind: 'photo', resourceRef: 'photo-1' }).kind).toBe('photo')
  expect(() => parseAvatarSpec({ kind: 'orb', hue: 'green' })).toThrow(/palette key or #RRGGBB/)
  expect(() => parseAvatarSpec({ kind: 'orb', hue: '#4A9DF' })).toThrow(/palette key or #RRGGBB/)
  expect(() => parseAvatarSpec({ kind: 'photo', resourceRef: 'photo-1', crop: { x: 0, y: 0, scale: 0 } })).toThrow(/positive finite/)
  expect(() => parseAvatarSpec({ kind: 'hue', hueIndex: 5, extra: true })).toThrow(/undeclared/)
})
