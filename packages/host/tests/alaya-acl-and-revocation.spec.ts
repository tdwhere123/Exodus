import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  bindingId, botId, contextSnapshotId, importSessionKey, memoryRef, nativeRequestId, requestId, sourceRef,
  type ContextAuthorizationInput, type ContextDeliveryEvidence, type RoomContextCandidate,
} from '@exodus/protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { createAlayaAclKernel } from '../src/alaya-acl-kernel.ts'
import { botAlayaWorkspaceId, roomAlayaWorkspaceId, type AlayaSourceAdmissionRecord } from '../src/alaya-ports.ts'
import { insertBinding } from '../src/bindings.ts'
import { createBot } from '../src/identity.ts'
import { setImportToolGrant, withdrawImportSource } from '../src/import-source-access.ts'
import { archiveBot, permanentlyDeleteBot, readOp, recoverLifecycle, restoreBot } from '../src/lifecycle.ts'
import { createRoomContextCandidatePort, createRoomSummary } from '../src/room-context-sync.ts'
import { sendRoomMessage } from '../src/room-send.ts'
import { addRoomMember, createRoom, removeRoomMember } from '../src/rooms.ts'
import { HostStore } from '../src/store.ts'
import { createWorkItem } from '../src/work-items.ts'
import { FakeNative } from './fake-native.ts'

const stores: HostStore[] = []
const directories: string[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function workspace() {
  const home = mkdtempSync(join(tmpdir(), 'alaya-acl-'))
  directories.push(home)
  return home
}

function openStore(path = ':memory:') {
  const store = new HostStore(path)
  stores.push(store)
  return store
}

function setup(path?: string) {
  const store = openStore(path)
  const native = new FakeNative()
  const kernel = createAlayaAclKernel(store)
  const catalog = [{ providerId: 'exodus-fake', modelId: 'fake-model', efforts: ['low'], defaultEffort: 'low' }]
  const create = (name: string) => botId(createBot(store, {
    name, catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low',
  }).botId)
  const a = { botId: create('Alpha') }, b = { botId: create('Beta') }, c = { botId: create('Gamma') }
  const { room } = createRoom(store, { requestId: 'first-room', name: 'Working Room', initialBotIds: [b.botId], coordinatorBotId: a.botId })
  return { store, native, kernel, a, b, c, room }
}

type Fixture = ReturnType<typeof setup>
const admin = { kind: 'owner_admin', scope: { kind: 'user_admin', lens: { kind: 'all' } } } as const

function privateSource(f: Fixture, messageId = 'original-message'): AlayaSourceAdmissionRecord {
  return {
    sourceRef: sourceRef(`main:${f.a.botId}:msg:${messageId}`), sourceVersion: 1, contentDigest: 'digest',
    channel: 'main', containerId: f.a.botId, messageId, author: { kind: 'bot', botId: f.a.botId, botName: 'Alpha' },
    audienceScope: 'agent_private', ownerBotId: f.a.botId, roomId: null, observerBotIds: [f.b.botId],
    alayaWorkspaceId: botAlayaWorkspaceId(f.a.botId), alayaSourceId: 'registered-source', alayaRootId: 'root',
    occurrenceId: messageId, excerptText: 'Leading private text. Bounded excerpt. Trailing private text.',
  }
}

function indexPrivate(f: Fixture, source = privateSource(f)) {
  f.kernel.admitSource(source)
  const input = {
    workspaceId: source.alayaWorkspaceId, memoryRef: memoryRef('Memory-1'), scope: { kind: 'bot', botId: f.a.botId } as const,
    excerpt: 'private cognition', body: 'private cognition', sourceRefs: [source.sourceRef],
    originGroup: 'bot_understanding' as const, updatedAt: null,
  }
  f.kernel.indexMemoryObject(input)
  return input
}

function roomBinding(f: Fixture, id: Fixture['b']['botId'] = f.b.botId, session = 'room-session') {
  return insertBinding(f.store, { kind: 'room_member', botId: id, roomId: f.room.roomId, dshSessionId: session, cwd: null })
}

function committedRoomSource(f: Fixture, messageId: string, author: AlayaSourceAdmissionRecord['author']): AlayaSourceAdmissionRecord {
  const body = `Stable text from ${messageId}`
  const actor = author.kind === 'user' ? 'user' : author.kind === 'worker' ? author.publisherBotId : author.botId
  f.store.db.prepare(`INSERT INTO room_messages (room_message_id, room_id, seq, author_kind, author_id, body,
    rich_anchors_json, content_version, finality_state, created_at, updated_at)
    VALUES (?, ?, (SELECT COUNT(*) FROM room_messages WHERE room_id = ?), ?, ?, ?, '[]', 1, 'committed_complete', 1, 1)`)
    .run(messageId, f.room.roomId, f.room.roomId, author.kind === 'user' ? 'user' : 'bot', actor, body)
  return {
    ...privateSource(f, messageId), sourceRef: sourceRef(`room:${f.room.roomId}:msg:${messageId}`),
    channel: 'room', containerId: f.room.roomId, author, ownerBotId: null, roomId: f.room.roomId,
    audienceScope: 'room_shared', observerBotIds: [], alayaWorkspaceId: roomAlayaWorkspaceId(f.room.roomId), excerptText: body,
  }
}

function contextInput(f: Fixture, binding: ReturnType<typeof roomBinding>, candidates: readonly RoomContextCandidate[] = []): ContextAuthorizationInput {
  return {
    principalBotId: f.b.botId, roomId: f.room.roomId, bindingId: bindingId(binding.bindingId),
    dshSessionId: binding.dshSessionId, requestId: requestId('context-request'), turn: 1, step: 1,
    audienceBotIds: [f.a.botId, f.b.botId], candidates, historyDependencies: [],
  }
}

it('keeps exact user, Bot, and Worker lineage and merges observers on capture replay', async () => {
  const f = setup()
  const aMain = insertBinding(f.store, { kind: 'bot_main', botId: f.a.botId, dshSessionId: 'a-main', cwd: null })
  const work = createWorkItem(f.store, {
    requestId: 'work', title: 'Publish', goal: 'Share a result', acceptanceCriteria: '', ownerBotId: f.a.botId, originBindingId: aMain.bindingId,
  })
  const user = committedRoomSource(f, 'user-message', { kind: 'user' })
  const a = committedRoomSource(f, 'a-message', { kind: 'bot', botId: f.a.botId, botName: 'Alpha' })
  const b = committedRoomSource(f, 'b-message', { kind: 'bot', botId: f.b.botId, botName: 'Beta' })
  const worker = committedRoomSource(f, 'worker-message', { kind: 'worker', workItemId: work.workItemId, publisherBotId: f.a.botId })
  for (const record of [user, a, b, worker]) expect(f.kernel.admitSource(record).idempotentReplay).toBe(false)
  const asBeta = { kind: 'bot_execution', botId: f.b.botId, roomId: f.room.roomId } as const
  expect(f.kernel.canCallerReadSource(asBeta, a.sourceRef)).toBe(false)
  expect(f.kernel.admitSource({ ...a, observerBotIds: [f.b.botId, f.c.botId] }).idempotentReplay).toBe(true)
  expect(f.kernel.canCallerReadSource(asBeta, a.sourceRef)).toBe(true)
  expect(f.kernel.canCallerReadSource({ ...asBeta, botId: f.c.botId }, a.sourceRef)).toBe(false)
  expect(f.store.db.prepare('SELECT COUNT(*) AS n FROM alaya_sources').get()).toEqual({ n: 4 })
  expect(f.store.db.prepare('SELECT COUNT(*) AS n FROM alaya_source_observers').get()).toEqual({ n: 1 })
  expect(() => f.kernel.admitSource({ ...a, contentDigest: 'changed-bytes' })).toThrow(expect.objectContaining({ code: 'payload_conflict' }))
  expect(() => f.kernel.admitSource({ ...a, sourceRef: sourceRef('duplicate-ref') })).toThrow(expect.objectContaining({ code: 'payload_conflict' }))
  const refs = [user.sourceRef, a.sourceRef, b.sourceRef, worker.sourceRef]
  expect(f.kernel.resolveSourceViews(admin, refs)).toMatchObject([user, a, b, worker].map(record => ({ author: record.author })))

  await permanentlyDeleteBot(f.store, f.native, f.a.botId, null)
  const views = f.kernel.resolveSourceViews(admin, refs)
  expect(views[1]).toMatchObject({ author: { kind: 'deleted_bot_tombstone', name: 'Deleted' }, excerpt: a.excerptText })
  expect(views[3]).toMatchObject({ author: { kind: 'deleted_bot_tombstone', name: 'Deleted' }, excerpt: worker.excerptText })
  expect(JSON.stringify(views)).not.toContain('Alpha')
})

it('applies independent Bot and Room grants and filters hidden memory objects before projection', () => {
  const f = setup()
  const source = privateSource(f)
  const candidate = indexPrivate(f, source)
  const alpha = { kind: 'bot_execution', botId: f.a.botId, roomId: null } as const
  const inRoom = { ...alpha, roomId: f.room.roomId }
  const beta = { ...inRoom, botId: f.b.botId }
  const betaLens = { kind: 'owner_admin', scope: { kind: 'user_admin', lens: { kind: 'bot', botId: f.b.botId } } } as const
  expect(f.kernel.filterAuthorizedMemories(admin, [candidate]).allowed).toEqual([candidate])
  expect(f.kernel.filterAuthorizedMemories(betaLens, [candidate]).allowed).toEqual([])
  expect(f.kernel.filterAuthorizedMemories(alpha, [candidate]).allowed).toEqual([candidate])
  expect(f.kernel.filterAuthorizedMemories(inRoom, [candidate]).allowed).toEqual([])
  expect(f.kernel.canCallerReadSource(beta, source.sourceRef)).toBe(false)
  const version = f.kernel.grantSourceAccess({ sourceRef: source.sourceRef, granteeKind: 'room', granteeId: f.room.roomId })
  expect(f.kernel.canCallerReadSource(inRoom, source.sourceRef)).toBe(true)
  expect(f.kernel.canCallerReadSource(beta, source.sourceRef)).toBe(false)
  expect(f.kernel.filterAuthorizedMemories(inRoom, [{ ...candidate, sourceRefs: [] }]).allowed).toEqual([])
  expect(f.kernel.filterAuthorizedMemories(inRoom, [{ ...candidate, memoryRef: memoryRef('unindexed') }]).allowed).toEqual([])
  const revoked = f.kernel.revokeSourceGrant({ sourceRef: source.sourceRef, granteeKind: 'room', granteeId: f.room.roomId, reason: 'removed share' })
  expect(revoked).toBeGreaterThan(version)
  expect(f.kernel.filterAuthorizedMemories(inRoom, [candidate]).allowed).toEqual([])
  expect(f.kernel.filterAuthorizedMemories(alpha, [candidate]).allowed).toEqual([candidate])
  expect(f.kernel.admitSource(source).idempotentReplay).toBe(true)
  expect(f.kernel.canCallerReadSource(inRoom, source.sourceRef)).toBe(false)
})

it('binds a bounded excerpt to the target WorkItem and never grants target-library recall', () => {
  const f = setup()
  const source = privateSource(f)
  const cognition = indexPrivate(f, source)
  const aMain = insertBinding(f.store, { kind: 'bot_main', botId: f.a.botId, dshSessionId: 'a-main', cwd: null })
  const bMain = insertBinding(f.store, { kind: 'bot_main', botId: f.b.botId, dshSessionId: 'b-main', cwd: null })
  const work = createWorkItem(f.store, {
    requestId: 'private-work', title: 'Evaluate', goal: 'Check one excerpt', acceptanceCriteria: '',
    ownerBotId: f.a.botId, originBindingId: aMain.bindingId,
    audienceScope: { kind: 'restricted_delegation', roomId: null, allowedBotIds: [f.a.botId, f.b.botId] },
  })
  const target = insertBinding(f.store, {
    kind: 'bot_fork', botId: f.b.botId, workItemId: work.workItemId, dshSessionId: 'b-fork',
    parentBindingId: bMain.bindingId, cutPointRef: '0', cwd: null,
  })
  const handoff = {
    delegationId: 'delegation', workItemId: work.workItemId, callerBotId: f.a.botId, targetBindingId: target.bindingId,
    sourceRef: source.sourceRef, excerptText: 'Bounded excerpt.', restrictedAudience: { kind: 'bot_only', botId: f.b.botId } as const,
  }
  expect(() => f.kernel.delegateWorkExcerpt({ ...handoff, excerptText: 'forged excerpt' })).toThrow(/outside the caller/)
  expect(() => f.kernel.delegateWorkExcerpt({ ...handoff, targetBindingId: bMain.bindingId })).toThrow(/independent recipient/)
  f.kernel.delegateWorkExcerpt(handoff)
  f.kernel.delegateWorkExcerpt(handoff)
  const lookup = { workItemId: work.workItemId, targetBindingId: target.bindingId, dshSessionId: target.dshSessionId }
  expect(f.kernel.readDelegatedWorkExcerpts(lookup)).toEqual([
    { sourceRef: source.sourceRef, sourceVersion: 1, excerptText: 'Bounded excerpt.', restrictedAudience: handoff.restrictedAudience },
  ])
  expect(() => f.kernel.readDelegatedWorkExcerpts({ ...lookup, dshSessionId: bMain.dshSessionId })).toThrow(/live WorkItem/)
  expect(f.kernel.canPublishDelegatedWorkToRoom(work.workItemId, f.room.roomId)).toBe(false)
  expect(f.kernel.filterAuthorizedMemories({ kind: 'bot_execution', botId: f.b.botId, roomId: null }, [cognition]).allowed).toEqual([])
  f.kernel.revokeSourceGrant({ sourceRef: source.sourceRef, granteeKind: 'bot', granteeId: f.a.botId, reason: 'retire excerpt' })
  f.kernel.grantSourceAccess({ sourceRef: source.sourceRef, granteeKind: 'bot', granteeId: f.a.botId })
  expect(() => f.kernel.readDelegatedWorkExcerpts(lookup)).toThrow(expect.objectContaining({ details: { kind: 'requires_clean_session', invalidatedSourceRefs: [source.sourceRef] } }))
})

it('requires every current Room member to be able to receive a delegated result', () => {
  const f = setup(), source = privateSource(f)
  f.kernel.admitSource(source)
  const origin = roomBinding(f, f.a.botId, 'owner-room')
  const recipient = roomBinding(f, f.b.botId, 'recipient-room')
  const work = createWorkItem(f.store, {
    requestId: 'room-work', title: 'Evaluate', goal: 'Review one excerpt', acceptanceCriteria: '',
    ownerBotId: f.a.botId, originBindingId: origin.bindingId,
    audienceScope: { kind: 'restricted_delegation', roomId: f.room.roomId, allowedBotIds: [f.a.botId, f.b.botId] },
  })
  const target = insertBinding(f.store, {
    kind: 'bot_fork', botId: f.b.botId, workItemId: work.workItemId, dshSessionId: 'room-work-fork',
    parentBindingId: recipient.bindingId, cutPointRef: '0', cwd: null,
  })
  const handoff = {
    delegationId: 'room-excerpt', workItemId: work.workItemId, callerBotId: f.a.botId, targetBindingId: target.bindingId,
    sourceRef: source.sourceRef, excerptText: 'Bounded excerpt.', restrictedAudience: { kind: 'room_verified', roomId: f.room.roomId } as const,
  }
  f.kernel.grantSourceAccess({ sourceRef: source.sourceRef, granteeKind: 'room', granteeId: f.room.roomId })
  expect(() => f.kernel.delegateWorkExcerpt(handoff)).toThrow(/not deliverable/)
  f.kernel.grantSourceAccess({ sourceRef: source.sourceRef, granteeKind: 'bot', granteeId: f.b.botId })
  f.kernel.delegateWorkExcerpt(handoff)
  expect(f.kernel.canPublishDelegatedWorkToRoom(work.workItemId, f.room.roomId)).toBe(true)
  addRoomMember(f.store, f.room.roomId, f.c.botId, f.room.version)
  expect(f.kernel.canPublishDelegatedWorkToRoom(work.workItemId, f.room.roomId)).toBe(false)
})

it('does not replay a previously assembled grant after revoke and explicit regrant', async () => {
  const f = setup()
  const binding = roomBinding(f)
  const record = { ...committedRoomSource(f, 'shared', { kind: 'user' }), observerBotIds: [f.b.botId] }
  f.kernel.admitSource(record)
  const input = contextInput(f, binding)
  const [candidate] = await createRoomContextCandidatePort(f.store).list({
    roomId: f.room.roomId, botId: f.b.botId, bindingId: input.bindingId, requestId: input.requestId,
    afterSeq: null, maxCandidates: 10, maxBytes: null,
  })
  const authorize = f.kernel.contextAuthorizationPort.authorize
  const decision = await authorize({ ...input, candidates: [candidate!] })
  expect(decision).toMatchObject({ kind: 'authorized', orderedFragments: [{ sourceRef: record.sourceRef }] })
  expect(await authorize({ ...input, candidates: [{ ...candidate!, text: 'forged candidate bytes' }] }))
    .toMatchObject({ kind: 'authorized', orderedFragments: [] })
  f.store.db.prepare('INSERT INTO room_replay_dependencies VALUES (?, ?, ?, ?, ?)')
    .run(binding.bindingId, record.sourceRef, record.sourceVersion, candidate!.fragmentRef, decision.authorityVersion)
  f.kernel.revokeSourceGrant({ sourceRef: record.sourceRef, granteeKind: 'room', granteeId: f.room.roomId, reason: 'withdraw from prompt' })
  expect(f.kernel.contextAuthorizationPort.isCurrent?.(decision.authorityVersion)).toBe(false)
  const other = insertBinding(f.store, { kind: 'room_member', botId: f.a.botId, roomId: f.room.roomId, dshSessionId: 'unrelated', cwd: null })
  expect(await authorize({ ...input, bindingId: bindingId(other.bindingId), dshSessionId: other.dshSessionId }))
    .toMatchObject({ kind: 'denied', reason: 'context binding mismatch' })
  f.kernel.grantSourceAccess({ sourceRef: record.sourceRef, granteeKind: 'room', granteeId: f.room.roomId })
  expect(await authorize(input)).toMatchObject({ kind: 'requires_clean_session', invalidatedSourceRefs: [record.sourceRef] })
})

it('fences prior author and recipient membership while preserving shared history', async () => {
  const f = setup()
  const binding = roomBinding(f)
  const record = committedRoomSource(f, 'authored-room-message', { kind: 'bot', botId: f.a.botId })
  const input = contextInput(f, binding)
  const before = await f.kernel.contextAuthorizationPort.authorize(input)
  f.store.db.prepare('INSERT INTO room_replay_dependencies VALUES (?, ?, ?, ?, ?)')
    .run(binding.bindingId, record.sourceRef, 1, 'documented', before.authorityVersion)
  const successor = removeRoomMember(f.store, {
    roomId: f.room.roomId, botId: f.a.botId, expectedVersion: f.room.version, nextCoordinatorBotId: f.b.botId,
  })
  expect(await f.kernel.contextAuthorizationPort.authorize(input)).toMatchObject({
    kind: 'requires_clean_session', invalidatedSourceRefs: [record.sourceRef],
  })
  expect(f.store.db.prepare('SELECT body FROM room_messages WHERE room_message_id = ?').get(record.messageId))
    .toEqual({ body: record.excerptText })
  removeRoomMember(f.store, { roomId: f.room.roomId, botId: f.b.botId, expectedVersion: successor.room.version, nextCoordinatorBotId: null })
  expect(await f.kernel.contextAuthorizationPort.authorize(input)).toMatchObject({ kind: 'requires_clean_session' })
})

it('records partial delivery and Room consumption atomically, blocking stale replay after a restart', async () => {
  const path = join(workspace(), 'host.sqlite')
  const f = setup(path), binding = roomBinding(f)
  const view = { kind: 'room_member', roomId: f.room.roomId, botId: f.b.botId } as const
  expect(f.kernel.readContextDelivery(view)).toEqual({ status: 'no_request_yet' })
  const record = { ...committedRoomSource(f, 'with-evidence', { kind: 'user' }), observerBotIds: [f.b.botId] }
  const { grantVersion } = f.kernel.admitSource(record)
  const input = contextInput(f, binding)
  f.store.db.prepare("INSERT INTO turn_bindings VALUES (?, 1, ?, '{}')").run(binding.dshSessionId, input.requestId)
  expect(f.kernel.readContextDelivery(view)).toEqual({ status: 'evidence_unavailable', reason: 'snapshot_not_persisted' })
  const [candidate] = await createRoomContextCandidatePort(f.store).list({
    ...{ roomId: f.room.roomId, botId: f.b.botId, bindingId: input.bindingId, requestId: input.requestId },
    afterSeq: null, maxCandidates: 10, maxBytes: null,
  })
  const evidence: ContextDeliveryEvidence = {
    contextSnapshotId: contextSnapshotId('snapshot'), roomId: f.room.roomId, botId: f.b.botId,
    bindingId: input.bindingId, dshSessionId: binding.dshSessionId, requestId: input.requestId,
    nativeRequestId: nativeRequestId('native-request'), nativeTurn: 1, nativeStep: 1, committedAt: 2,
    fragments: [{
      sourceRef: record.sourceRef, contentVersion: record.sourceVersion, roomMessageId: candidate!.roomMessageId, summaryId: null,
      seq: 0, orderIndex: 0, grantVersion, grantRef: 'valid-grant', fragmentRef: candidate!.fragmentRef,
      deliveredRange: { unit: 'char', start: 0, end: 6, totalLength: record.excerptText.length },
      trimOutcome: 'partial', deliveredText: 'Stable', contentRef: null, alayaDeliveryRef: 'alaya-delivery',
    }],
  }
  const entry = {
    memoryRef: memoryRef('delivered-memory'), sourceRef: record.sourceRef, excerpt: 'Stable',
    scope: { kind: 'room_shared', roomId: f.room.roomId } as const, deliveryRef: 'alaya-delivery',
    coverage: { kind: 'partial', deliveredFragments: 1, totalFragments: null } as const,
  }
  expect(() => f.kernel.recordDeliverySnapshot({ ...evidence, entries: [{ ...entry, coverage: { kind: 'full' } }] })).toThrow(/backed by/)
  f.kernel.recordDeliverySnapshot({ ...evidence, entries: [entry] })
  f.kernel.recordDeliverySnapshot({ ...evidence, entries: [entry] })
  expect(() => f.kernel.recordDeliverySnapshot({ ...evidence, committedAt: 3, entries: [entry] })).toThrow(/different payload/)
  expect(f.kernel.readContextDelivery(view)).toMatchObject({ status: 'delivered', snapshotId: 'snapshot', entries: [entry] })
  const [remaining] = await createRoomContextCandidatePort(f.store).list({
    roomId: f.room.roomId, botId: f.b.botId, bindingId: input.bindingId, requestId: input.requestId,
    afterSeq: null, maxCandidates: 10, maxBytes: null,
  })
  expect(remaining?.text).toBe(record.excerptText.slice(6))
  expect(f.store.db.prepare('SELECT COUNT(*) AS n FROM room_consumption_ledger').get()).toEqual({ n: 1 })
  f.kernel.revokeSourceGrant({ sourceRef: record.sourceRef, granteeKind: 'bot', granteeId: f.b.botId, reason: 'withdraw' })

  f.store.close()
  stores.splice(stores.indexOf(f.store), 1)
  const reopened = createAlayaAclKernel(openStore(path))
  expect(reopened.readContextDelivery(view)).toMatchObject({ status: 'delivered', entries: [] })
  expect(await reopened.contextAuthorizationPort.authorize(input)).toMatchObject({
    kind: 'requires_clean_session', invalidatedSourceRefs: [record.sourceRef],
  })
})

it('checks summary dependencies, even when a revoked constituent is absent from candidates', async () => {
  const f = setup(), binding = roomBinding(f)
  const source = committedRoomSource(f, 'summary-input', { kind: 'user' })
  const input = contextInput(f, binding)
  const summary = createRoomSummary(f.store, {
    requestId: 'create-summary', roomId: f.room.roomId, fromSeq: 0, toSeq: 0,
    sourceMessageIds: [source.messageId], sourceVersions: { [source.messageId]: 1 },
    generatorBotId: f.b.botId, authorityVersion: 0, modelContract: { providerId: 'fake', modelId: 'fake', effort: null }, summaryText: 'bounded summary',
  })
  const candidates = await createRoomContextCandidatePort(f.store).list({
    roomId: f.room.roomId, botId: f.b.botId, bindingId: input.bindingId, requestId: input.requestId,
    afterSeq: null, maxCandidates: 10, maxBytes: null,
  })
  expect(candidates.find(c => c.summaryId === summary.summaryId)).toBeDefined()
  f.kernel.revokeSourceGrant({ sourceRef: source.sourceRef, granteeKind: 'room', granteeId: f.room.roomId, reason: 'hide constituent' })
  expect(await f.kernel.contextAuthorizationPort.authorize({ ...input, candidates })).toMatchObject({ kind: 'authorized', orderedFragments: [] })
})

it('preserves the user-owned import while lifecycle recovery reconciles an uncertain private purge', async () => {
  const home = workspace(), path = join(home, 'host.sqlite')
  const f = setup(path)
  const cognition = indexPrivate(f)
  const file = join(home, 'external.jsonl')
  writeFileSync(file, '{}\n')
  setImportToolGrant(f.store, 'codex_cli', 'granted', home)
  f.store.db.prepare(`INSERT INTO import_ledger_sources (session_key, tool, source_ref, source_path, last_record_digest, created_at, updated_at)
    VALUES ('ext-key', 'codex_cli', 'ext-ref', ?, 'digest', 1, 1)`).run(file)
  const imported: AlayaSourceAdmissionRecord = {
    ...privateSource(f, 'external-message'), sourceRef: sourceRef('ext-ref'), containerId: 'ext-key',
    channel: 'import', audienceScope: 'user_imported', author: { kind: 'user' }, excerptText: 'Sanitized imported excerpt',
  }
  const { grantVersion } = f.kernel.admitSource(imported)
  const asBot = { kind: 'bot_execution', botId: f.a.botId, roomId: null } as const
  expect(f.kernel.canCallerReadSource(asBot, imported.sourceRef)).toBe(true)
  const archived = await archiveBot(f.store, f.native, f.a.botId, null)
  expect(archived.items).toContainEqual({ kind: 'alaya_private_memory', state: 'completed', detail: 'retained for archive' })
  expect(f.kernel.filterAuthorizedMemories(admin, [cognition]).grantVersion).toBeGreaterThan(grantVersion)
  expect(f.kernel.canCallerReadSource(asBot, imported.sourceRef)).toBe(false)
  await restoreBot(f.store, f.native, f.a.botId)
  expect(f.kernel.canCallerReadSource(asBot, imported.sourceRef)).toBe(false)
  expect(f.kernel.filterAuthorizedMemories(admin, [cognition]).allowed).toEqual([cognition])
  const missingReceipt = vi.fn(async () => ({ purged: false, detail: 'outcome unknown' }))
  createAlayaAclKernel(f.store, { purgePrivate: missingReceipt })
  const removed = await permanentlyDeleteBot(f.store, f.native, f.a.botId, null)
  expect(missingReceipt).toHaveBeenCalledExactlyOnceWith(f.a.botId)
  expect(removed.items).toContainEqual({ kind: 'alaya_private_memory', state: 'unknown_pending_reconcile', detail: 'outcome unknown' })
  expect(f.kernel.readAuthorizedExternalSource(admin.scope, imported.sourceRef)).toMatchObject({
    originalPath: file, excerpt: imported.excerptText,
  })
  expect(f.kernel.filterAuthorizedMemories(admin, [cognition]).allowed).toEqual([])
  expect(() => f.kernel.admitSource(privateSource(f))).toThrow()

  f.store.close()
  stores.splice(stores.indexOf(f.store), 1)
  const store = openStore(path)
  const reconcile = vi.fn(async () => ({ purged: true, detail: 'purge receipt reconciled' }))
  const reopened = createAlayaAclKernel(store, { purgePrivate: reconcile })
  await recoverLifecycle(store, f.native)
  await recoverLifecycle(store, f.native)
  expect(reconcile).toHaveBeenCalledExactlyOnceWith(f.a.botId)
  expect(readOp(store, removed.opId).items).toContainEqual({ kind: 'alaya_private_memory', state: 'completed', detail: 'purge receipt reconciled' })
  expect(withdrawImportSource(store, importSessionKey('ext-key'))).toBe(true)
  expect(reopened.readAuthorizedExternalSource(admin.scope, imported.sourceRef)).toBeNull()
})

it('reports a Room request queued before any native Turn without claiming delivery', async () => {
  const f = setup()
  const result = await sendRoomMessage(f.store, f.native, undefined, {
    requestId: 'queued', roomId: f.room.roomId, text: '@Beta queued',
  })
  expect(result.kind).toBe('accepted')
  expect(f.kernel.readContextDelivery({ kind: 'room_member', roomId: f.room.roomId, botId: f.b.botId }))
    .toEqual({ status: 'evidence_unavailable', reason: 'request_not_sent' })
})
