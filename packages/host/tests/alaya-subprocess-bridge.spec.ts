import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { FAKE_MODEL, FAKE_PROVIDER, guestPrincipal } from '@exodus/native-chain'
import {
  botId, memoryRef, parseGovernanceStatusView, sourceRef,
  type ImportBatchId, type ImportSessionKey,
} from '@exodus/protocol'
import { AlayaProtocolError, decodeSourceDisclosurePage, governanceCapabilitiesView, mapAlayaEdgeToRelationEdge } from '../src/alaya-codec-v2.ts'
import { EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME, EXODUS_MEMORY_RECALL_TOOL_NAME, mountAlayaDshTools } from '../src/alaya-dsh-tools.ts'
import { AlayaEngineController, createAlayaImportCaptureSink } from '../src/alaya-engine-controller.ts'
import { botAlayaWorkspaceId, type AlayaAclKernel } from '../src/alaya-ports.ts'
import { mainBindingForBot } from '../src/bindings.ts'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import { mountMemoryRemote } from '../src/memory-remote.ts'
import { listWorkerVisibleTools } from '../src/worker-preset.ts'

const tempDirs: string[] = []
const chains: ExodusHostChain[] = []
const controllers: AlayaEngineController[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeStubAcl(allowedRefs: ReadonlySet<string>): AlayaAclKernel {
  return {
    contextAuthorizationPort: { async authorize() { return { kind: 'authorized', authorityVersion: 1, orderedFragments: [] } } },
    admitSource() { return { grantVersion: 1, idempotentReplay: false } },
    indexMemoryObject() {},
    canCallerReadSource(_caller, ref) { return allowedRefs.has(ref) },
    filterAuthorizedMemories(_caller, candidates) {
      return { allowed: candidates.filter(c => c.sourceRefs.every(r => allowedRefs.has(r))), grantVersion: 1 }
    },
    resolveSourceViews(_caller, refs) {
      return refs.filter(r => allowedRefs.has(r)).map(ref => ({
        kind: 'external', sourceRef: ref, origin: 'exodus', originalPath: null, available: true, excerpt: `authorized:${ref}`,
      }))
    },
    readAuthorizedExternalSource(_scope, ref) {
      return allowedRefs.has(ref)
        ? { kind: 'external', sourceRef: ref, origin: 'codex_cli', originalPath: '/workspace/session.jsonl', available: true, excerpt: `source:${ref}` }
        : null
    },
    revokeSourceGrant() { return 2 },
    delegateWorkExcerpt() {},
    recordDeliverySnapshot() {},
    readContextDelivery() { return { status: 'no_request_yet' } },
    async applyLifecycle() { return [] },
  }
}

function seedAlayaMemoryAndEdge(wsDir: string, firstId: string, secondId: string): void {
  const db = new DatabaseSync(join(wsDir, 'alaya.db'))
  try {
    db.function('alaya_utc_order_key', { deterministic: true }, (value: unknown) => new Date(String(value)).toISOString())
    const ws = db.prepare('SELECT workspace_id FROM workspaces LIMIT 1').get() as { workspace_id: string }
    const run = db.prepare('SELECT run_id FROM runs WHERE workspace_id = ? LIMIT 1').get(ws.workspace_id) as { run_id: string } | undefined
    const runId = run?.run_id ?? 'run-seed-1'
    if (run === undefined) {
      db.prepare("INSERT INTO runs (run_id, workspace_id, surface_id, started_at, status) VALUES (?, ?, NULL, '2026-11-21T00:00:00.000Z', 'active')").run(runId, ws.workspace_id)
    }
    const maxRev = (db.prepare('SELECT COALESCE(MAX(revision), 0) AS rev FROM event_log').get() as { rev: number }).rev
    const insertEvt = db.prepare(`
      INSERT INTO event_log (event_id, event_type, entity_type, entity_id, workspace_id, run_id, caused_by, revision, payload_json, created_at)
      VALUES (?, 'soul.memory.created', 'memory_entry', ?, ?, ?, 'test-seed', ?, '{}', '2026-11-21T00:00:00.000Z')
    `)
    insertEvt.run(`evt-${firstId}`, firstId, ws.workspace_id, runId, maxRev + 1)
    insertEvt.run(`evt-${secondId}`, secondId, ws.workspace_id, runId, maxRev + 2)
    const insertMem = db.prepare(`
      INSERT INTO memory_entries (
        object_id, object_kind, schema_version, lifecycle_state, created_at, updated_at,
        created_by, dimension, source_kind, formation_kind, scope_class, content,
        domain_tags, evidence_refs, workspace_id, run_id, surface_id, storage_tier,
        activation_score, retention_score, manifestation_state, retention_state, decay_profile, confidence
      ) VALUES (?, 'memory_entry', 1, 'active', '2026-11-21T00:00:00.000Z', '2026-11-21T00:00:00.000Z',
        'test', 'preference', 'user', 'explicit', 'project', ?, '["theme"]', '[]', ?, ?, NULL, 'hot', 0.9, 0.9, 'full_eligible', 'canon', 'stable', 0.95)
    `)
    insertMem.run(firstId, 'User prefers sage green over neon colors in Exodus workspace.', ws.workspace_id, runId)
    insertMem.run(secondId, 'User likes quiet Japanese Zen spacing in Exodus UI.', ws.workspace_id, runId)
    db.prepare(`
      INSERT INTO path_relations (
        path_id, workspace_id, anchors_json, constitution_json, effect_vector_json,
        plasticity_state_json, lifecycle_json, legitimacy_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-11-21T00:00:00.000Z', '2026-11-21T00:00:00.000Z')
    `).run(
      'path-seed-1',
      ws.workspace_id,
      JSON.stringify({ source_anchor: { kind: 'object', object_id: firstId }, target_anchor: { kind: 'object', object_id: secondId } }),
      JSON.stringify({ relation_kind: 'supports', why_this_relation_exists: ['test'] }),
      JSON.stringify({ salience: 0.5, recall_bias: 0.5, verification_bias: 0, unfinishedness_bias: 0, default_manifestation_preference: 'lens_entry' }),
      JSON.stringify({ strength: 0.5, direction_bias: 'source_to_target', stability_class: 'stable', support_events_count: 1, contradiction_events_count: 0 }),
      JSON.stringify({ status: 'active', retirement_rule: 'manual' }),
      JSON.stringify({ evidence_basis: ['test'], governance_class: 'recall_allowed' }),
    )
  } finally {
    db.close()
  }
}

afterEach(async () => {
  for (const controller of controllers.splice(0)) await controller.dispose()
  for (const chain of chains.splice(0)) await chain.dispose()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('Alaya Codec v2, graph edge mapping, and governance capabilities', () => {
  it('decodes page_delta Codec v2 disclosures from the page anchor and rejects invalid delta pages', () => {
    const base: unknown[] = [
      1, 'original_body', 'checked_record', null, '2026-11-21T10:00:00.000Z',
      { kind: 'known', at: '2026-11-21T09:00:00.000Z' }, { kind: 'open', from: '2026-11-21T09:00:00.000Z' },
      'within_interval', { kind: 'source_only', qualification: 'not_current_proof' },
    ]
    const decoded = decodeSourceDisclosurePage([
      { source_disclosure: base },
      { source_disclosure: { v: 2, '1': 'retained_excerpt', '7': 'before_start' } },
      { source_disclosure: { v: 2, '2': 'unbound', '5': null, '6': { kind: 'unknown', reason: 'unbound' }, '7': 'unknown' } },
    ], 'page_delta')
    expect(decoded).toHaveLength(3)
    expect(decoded[1]?.[1]).toBe('retained_excerpt')
    expect(decoded[1]?.[2]).toBe('checked_record')
    expect(decoded[2]?.[1]).toBe('original_body')
    expect(decoded[2]?.[2]).toBe('unbound')

    expect(() => decodeSourceDisclosurePage([{ source_disclosure: base }, { source_disclosure: { v: 2, '1': 'retained_excerpt' } }], 'literal'))
      .toThrowError(AlayaProtocolError)
    expect(() => decodeSourceDisclosurePage([{ source_disclosure: base }, { source_disclosure: { v: 2, '1': 'retained_excerpt' } }], undefined))
      .toThrowError(/page_delta/)
    expect(() => decodeSourceDisclosurePage([{ source_disclosure: { v: 2, '1': 'retained_excerpt' } }], 'page_delta'))
      .toThrowError(/precede/)
  })

  it('maps graph edge classes and governance capabilities without promoting recall weights to assertion', () => {
    const focus = memoryRef('mem-focus')
    expect(mapAlayaEdgeToRelationEdge(focus, { memoryId: 'mem-a', edgeType: 'supports', direction: 'outbound', edgeId: 'e1' }))
      .toEqual({ from: focus, to: memoryRef('mem-a'), kind: 'supports', edgeClass: 'assertion', evidenceCount: null })
    expect(mapAlayaEdgeToRelationEdge(focus, { memoryId: 'mem-b', edgeType: 'derived_from', direction: 'inbound', edgeId: 'e2' }))
      .toEqual({ from: memoryRef('mem-b'), to: focus, kind: 'derived_from', edgeClass: 'path_projection', evidenceCount: null })
    expect(mapAlayaEdgeToRelationEdge(focus, { memoryId: 'mem-c', edgeType: 'co_recalled', direction: 'outbound', edgeId: 'e3' }).edgeClass).toBe('exploratory')
    expect(mapAlayaEdgeToRelationEdge(focus, { memoryId: 'mem-d', edgeType: 'unknown_kind', direction: 'outbound', edgeId: 'e4' }).edgeClass).toBe('exploratory')

    const gov = parseGovernanceStatusView({ capabilities: governanceCapabilitiesView(), current: { state: 'idle' } })
    expect(gov.capabilities).toEqual({
      correct: { state: 'available' }, retire: { state: 'available' },
      remember: { state: 'not_wired' }, manage_grants: { state: 'not_wired' },
    })
  })
})

async function setupMemoryHarness(prefix: string) {
  const home = makeTempDir(prefix)
  const hostChain = await bootExodusHost(home)
  chains.push(hostChain)
  const alayaDataDir = join(home, 'alaya-isolated')
  const controller = new AlayaEngineController(hostChain.host.store, { defaultDataDir: alayaDataDir })
  controllers.push(controller)
  await Promise.resolve(mountMemoryRemote(hostChain.chain.ctx, { store: hostChain.host.store, controller, ready: hostChain.host.ready }))
  const bot = await hostChain.host.createBot({ requestId: 'alaya-bot-1', name: 'Sage Bot', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low' })
  const otherBot = await hostChain.host.createBot({ requestId: 'alaya-bot-2', name: 'Other Bot', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low' })
  const { ctx } = hostChain.chain
  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const guest = ctx.connection.createPeer({ principal: guestPrincipal() })
  const invoke = <T>(method: string, request: unknown, peer = owner) =>
    ctx.typertGateway.invoke({ peer, namespace: 'exodus-memory', method, args: { request } }) as Promise<T>
  return { home, hostChain, alayaDataDir, controller, bot, otherBot, owner, guest, invoke }
}

async function seedWsWithMemories(controller: AlayaEngineController, alayaDataDir: string, botIdValue: string, memA: string, memB: string) {
  const ws1 = botAlayaWorkspaceId(botIdValue)
  await controller.bridge.captureRound({
    workspaceId: ws1,
    container: { scope: 'exodus_main', id: 'main-binding-seed' },
    messages: [{ messageId: 'seed-m1', position: 0, role: 'user', content: 'Seed sage green palette.', completeness: 'complete', fidelity: 'normalized' }],
    closesTail: true,
  })
  seedAlayaMemoryAndEdge(join(alayaDataDir, 'workspaces', ws1), memA, memB)
  return ws1
}

describe('Alaya subprocess bridge, memory-optional RPC, and worker isolation', () => {
  it('enforces owner auth, memory-optional unavailability, detectEngine, and saveEngineConfig', async () => {
    const h = await setupMemoryHarness('exodus-alaya-cfg-')
    try {
      await expect(h.invoke('getEngineStatus', {}, h.guest)).rejects.toMatchObject({ code: 'remote-access/denied' })
      expect(await h.invoke('getEngineStatus', {})).toMatchObject({
        status: 'ok', dataSource: 'live',
        value: { enabled: false, state: 'not_configured', daemonVersion: '0.3.11', protocolVersion: '44.0.0' },
      })

      const botScope = { kind: 'bot', botId: h.bot.botId } as const
      for (const [method, req] of [
        ['listRecent', { scope: botScope, limit: 10 }],
        ['search', { scope: botScope, query: 'sage', continuation: null }],
        ['getDetail', { memoryRef: 'mem-1' }],
        ['getGraph', { scope: botScope, focus: null }],
        ['getSource', { scope: botScope, sourceRef: 'src-1' }],
        ['getContextDelivery', { view: { kind: 'main', botId: h.bot.botId } }],
      ] as const) {
        expect(await h.invoke(method, req)).toEqual({ status: 'unavailable', dataSource: 'live', reason: 'alaya_not_configured' })
      }
      expect(await h.invoke('submitGovernance', { requestId: 'gov-off', memoryRef: 'mem-1', action: 'retire' }))
        .toMatchObject({ status: 'rejected', dataSource: 'live', requestId: 'gov-off', reason: 'alaya_not_configured' })

      const sink = createAlayaImportCaptureSink(h.controller.bridge)
      expect(await sink.capture({
        batchId: 'b-1' as ImportBatchId, scanId: 's-1' as never, authorizedBotId: botId(h.bot.botId),
        sessionKey: 'codex:sess-1' as ImportSessionKey, tool: 'codex_cli', sourceRef: sourceRef('ext:codex:1'),
        sourcePath: '/tmp/sess-1.jsonl', incrementalFromLine: 0, lineCount: 1, recordDigest: 'abc',
        occurrences: [{ lineNumber: 1, messageId: 'm0', role: 'user', timestamp: null, spans: [{ kind: 'text', text: 'hello' }], redactedCount: 0 }],
      })).toEqual({ kind: 'status_unavailable', reason: 'alaya_not_configured' })

      const detected = await h.invoke<{ status: string, value: { detectedBinaryPath: string | null, daemonVersion: string | null, protocolVersion: string | null, state: string } }>('detectEngine', {})
      expect(detected.value).toMatchObject({
        detectedBinaryPath: process.env.EXODUS_ALAYA_BIN,
        daemonVersion: '0.3.11', protocolVersion: '44.0.0', state: 'not_configured',
      })

      expect(await h.invoke('saveEngineConfig', { enabled: true, binaryPath: detected.value.detectedBinaryPath }))
        .toMatchObject({ status: 'ok', value: { enabled: true, state: 'connected' } })
      const events = h.hostChain.host.events({ kind: 'seq', seq: 0 })
      expect(events.kind === 'seq' && events.events.some(e => e.type === 'memory/engine-updated')).toBe(true)
    } finally {
      await h.owner.dispose()
      await h.guest.dispose()
    }
  }, 30_000)

  it('runs real isolated capture, idempotent replay, recall, exploreGraph, and memory RPC search/detail', async () => {
    const h = await setupMemoryHarness('exodus-alaya-read-')
    try {
      await h.invoke('saveEngineConfig', { enabled: true, binaryPath: process.env.EXODUS_ALAYA_BIN ?? null })
      const ws1 = botAlayaWorkspaceId(h.bot.botId)
      const capInput = {
        workspaceId: ws1,
        container: { scope: 'exodus_main', id: 'main-binding-1' },
        messages: [
          { messageId: 'msg-1', position: 0, role: 'user' as const, content: 'Remember my preferred palette is sage green.', completeness: 'complete' as const, fidelity: 'normalized' as const },
          { messageId: 'msg-2', position: 1, role: 'assistant' as const, content: 'Acknowledged sage green palette.', completeness: 'complete' as const, fidelity: 'normalized' as const },
        ],
        closesTail: true,
      }
      const cap1 = await h.controller.bridge.captureRound(capInput)
      expect(cap1.admittedCount).toBe(2)
      expect(cap1.replayedCount).toBe(0)
      expect(cap1.messageSources).toHaveLength(2)

      const capReplay = await h.controller.bridge.captureRound(capInput)
      expect(capReplay.admittedCount).toBe(0)
      expect(capReplay.replayedCount).toBe(2)

      const sink = createAlayaImportCaptureSink(h.controller.bridge)
      expect(await sink.capture({
        batchId: 'b-2' as ImportBatchId, scanId: 's-2' as never, authorizedBotId: botId(h.otherBot.botId),
        sessionKey: 'codex:sess-empty' as ImportSessionKey, tool: 'codex_cli', sourceRef: sourceRef('ext:codex:empty'),
        sourcePath: '/tmp/empty.jsonl', incrementalFromLine: 0, lineCount: 0, recordDigest: 'empty', occurrences: [],
      })).toEqual({ kind: 'completed', formedMemoryCount: 0 })
      expect(await sink.capture({
        batchId: 'b-3' as ImportBatchId, scanId: 's-3' as never, authorizedBotId: botId(h.otherBot.botId),
        sessionKey: 'codex:sess-real' as ImportSessionKey, tool: 'codex_cli', sourceRef: sourceRef('ext:codex:real'),
        sourcePath: '/tmp/real.jsonl', incrementalFromLine: 0, lineCount: 1, recordDigest: 'real',
        occurrences: [{ lineNumber: 1, messageId: 'imp-1', role: 'user', timestamp: null, spans: [{ kind: 'text', text: 'Imported note for Other Bot.' }], redactedCount: 0 }],
      })).toEqual({ kind: 'submitted', reason: 'alaya_source_admitted' })

      const memA = '11111111-1111-4111-8111-111111111111'
      const memB = '22222222-2222-4222-8222-222222222222'
      seedAlayaMemoryAndEdge(join(h.alayaDataDir, 'workspaces', ws1), memA, memB)

      const recalled = await h.controller.bridge.recall({ workspaceId: ws1, query: 'sage green', maxResults: 10 })
      expect(recalled.deliveryId).toBeTruthy()
      expect(recalled.items.some(item => item.memoryRef === memA)).toBe(true)

      const neighbors = await h.controller.bridge.exploreGraph({ workspaceId: ws1, memoryId: memA })
      expect(neighbors).toEqual([expect.objectContaining({ memoryId: memB, edgeType: 'supports', direction: 'outbound' })])

      const rpcSearch = await h.invoke<{ status: string, value: { items: readonly { memoryRef: string }[] } }>('search', {
        scope: { kind: 'bot', botId: h.bot.botId }, query: 'sage green', continuation: null,
      })
      expect(rpcSearch.status).toBe('ok')
      expect(rpcSearch.value.items.some(i => i.memoryRef === memA)).toBe(true)

      const rpcDetail = await h.invoke<{ status: string, value: { body: string, graph: { edges: readonly { edgeClass: string }[] } } }>('getDetail', { memoryRef: memA })
      expect(rpcDetail.value.body).toContain('sage green')
      expect(rpcDetail.value.graph.edges[0]?.edgeClass).toBe('assertion')
    } finally {
      await h.owner.dispose()
      await h.guest.dispose()
    }
  }, 30_000)

  it('runs real isolated correction governance with idempotent receipt and openPointer verification', async () => {
    const h = await setupMemoryHarness('exodus-alaya-correct-')
    try {
      await h.invoke('saveEngineConfig', { enabled: true, binaryPath: process.env.EXODUS_ALAYA_BIN ?? null })
      const memA = '11111111-1111-4111-8111-111111111111'
      const memB = '22222222-2222-4222-8222-222222222222'
      const ws1 = await seedWsWithMemories(h.controller, h.alayaDataDir, h.bot.botId, memA, memB)

      const corrReceipt = await h.invoke('submitGovernance', {
        requestId: 'gov-correct-1', memoryRef: memA, action: 'correct',
        note: 'clarified shade', correction: { correctedText: 'User prefers muted mineral sage green in Exodus workspace.' },
      })
      expect(corrReceipt).toEqual({ status: 'accepted', dataSource: 'live', requestId: 'gov-correct-1', ref: memA })
      expect(await h.invoke('submitGovernance', {
        requestId: 'gov-correct-1', memoryRef: memA, action: 'correct',
        note: 'clarified shade', correction: { correctedText: 'User prefers muted mineral sage green in Exodus workspace.' },
      })).toEqual(corrReceipt)
      expect((await h.controller.bridge.openPointer({ workspaceId: ws1, memoryId: memA }))?.body)
        .toBe('User prefers muted mineral sage green in Exodus workspace.')
    } finally {
      await h.owner.dispose()
      await h.guest.dispose()
    }
  }, 30_000)

  it('runs real isolated retire governance audit trail and purges only the target bot workspace', async () => {
    const h = await setupMemoryHarness('exodus-alaya-retire-')
    try {
      await h.invoke('saveEngineConfig', { enabled: true, binaryPath: process.env.EXODUS_ALAYA_BIN ?? null })
      const memA = '11111111-1111-4111-8111-111111111111'
      const memB = '22222222-2222-4222-8222-222222222222'
      const ws1 = await seedWsWithMemories(h.controller, h.alayaDataDir, h.bot.botId, memA, memB)
      const ws2 = botAlayaWorkspaceId(h.otherBot.botId)
      mkdirSync(join(h.alayaDataDir, 'workspaces', ws2), { recursive: true })

      expect(await h.invoke('submitGovernance', {
        requestId: 'gov-retire-1', memoryRef: memA, action: 'retire', note: 'no longer needed',
      })).toEqual({ status: 'accepted', dataSource: 'live', requestId: 'gov-retire-1', ref: memA })

      // Alaya 15a435d17 executes the accepted retention_state='tombstoned' proposal (recording soul.memory.updated
      // with updated_fields=['retention_state']) before its accept_gain karma hook transitions state back.
      const checkDb = new DatabaseSync(join(h.alayaDataDir, 'workspaces', ws1, 'alaya.db'))
      try {
        const proposal = checkDb.prepare('SELECT resolution_state, proposed_changes FROM proposals ORDER BY created_at DESC LIMIT 1').get() as {
          resolution_state: string, proposed_changes: string
        }
        expect(proposal.resolution_state).toBe('accepted')
        expect(JSON.parse(proposal.proposed_changes)).toEqual({ retention_state: 'tombstoned' })
        const updatedEvt = checkDb.prepare("SELECT payload_json FROM event_log WHERE entity_id = ? AND event_type = 'soul.memory.updated' ORDER BY revision DESC LIMIT 1").get(memA) as { payload_json: string }
        expect(JSON.parse(updatedEvt.payload_json)).toMatchObject({ updated_fields: ['retention_state'] })
      } finally { checkDb.close() }

      expect((await h.controller.bridge.purgeBotPrivateWorkspace(h.bot.botId)).purged).toBe(true)
      expect(existsSync(join(h.alayaDataDir, 'workspaces', ws1))).toBe(false)
      expect(existsSync(join(h.alayaDataDir, 'workspaces', ws2))).toBe(true)
    } finally {
      await h.owner.dispose()
      await h.guest.dispose()
    }
  }, 30_000)

  it('physically excludes exodus_memory_* tools from ephemeral_worker sessions and enforces ACL in Main sessions', async () => {
    const home = makeTempDir('exodus-alaya-tools-')
    const hostChain = await bootExodusHost(home)
    chains.push(hostChain)
    const controller = new AlayaEngineController(hostChain.host.store, { defaultDataDir: join(home, 'alaya-tools') })
    controllers.push(controller)

    const allowedSource = sourceRef('src-allowed')
    const deniedSource = sourceRef('src-secret')
    const unmountTools = mountAlayaDshTools(hostChain.chain.ctx, { store: hostChain.host.store, controller, acl: makeStubAcl(new Set([allowedSource])) })

    try {
      const bot = await hostChain.host.createBot({ requestId: 'tool-bot', name: 'Tool Bot', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low' })
      const mainBinding = mainBindingForBot(hostChain.host.store, bot.botId)!
      const mainAgent = hostChain.chain.ctx.agents.get(mainBinding.dshSessionId as never)!
      const mainToolNames = hostChain.chain.ctx.tools.definitions(mainAgent).map(d => d.name)
      expect(mainToolNames).toContain(EXODUS_MEMORY_RECALL_TOOL_NAME)
      expect(mainToolNames).toContain(EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME)

      const openTool = hostChain.chain.ctx.tools.get(EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME)!
      await expect(openTool.execute({ sourceRef: deniedSource }, { agent: mainAgent, callId: 'c1', signal: new AbortController().signal } as never))
        .rejects.toThrow(/not authorized/)
      expect(await openTool.execute({ sourceRef: allowedSource }, { agent: mainAgent, callId: 'c2', signal: new AbortController().signal } as never))
        .toEqual({ status: 'unavailable', reason: 'alaya_not_configured', source: null })

      const cwd = join(home, 'worker-cwd')
      mkdirSync(cwd, { recursive: true })
      const workItem = hostChain.host.createWorkItem({
        requestId: 'w-tools-1', ownerBotId: bot.botId, originBindingId: mainBinding.bindingId,
        title: 'Worker Tool Isolation', goal: 'Ensure zero memory tools', acceptanceCriteria: 'excluded',
      })
      hostChain.chain.adapter.responder = async function* (_options, index) {
        if (index === 0) {
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('call-mem-worker'), name: EXODUS_MEMORY_RECALL_TOOL_NAME, arguments: '{"query":"secret"}' } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }; return
        }
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
      const dispatched = await hostChain.host.dispatchWorker({ requestId: 'd-tools-1', workItemId: workItem.workItemId, callerBotId: bot.botId, taskBrief: 'check worker tools', cwd })
      const workerAgent = hostChain.chain.ctx.agents.get(dispatched.binding.dshSessionId as never)!
      await workerAgent.whenIdle()

      const visible = listWorkerVisibleTools(hostChain.chain.ctx, dispatched.binding.dshSessionId)
      expect(visible).not.toContain(EXODUS_MEMORY_RECALL_TOOL_NAME)
      expect(visible).not.toContain(EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME)
      expect(JSON.stringify(workerAgent.session.snapshotEvents().filter(e => e.type === 'tool/result'))).toMatch(/ephemeral worker cannot access memory tools/)
    } finally { unmountTools() }
  }, 30_000)
})
