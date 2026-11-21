import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import {
  botId,
  requestId,
  type ImportBatchId,
  type ImportSessionKey,
  type SourceRef,
} from '@exodus/protocol'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import { redactText } from '../src/import-redactor.ts'
import {
  createImportService,
  readAuthorizedImportSource,
  setImportToolGrant,
  withdrawImportSource,
  type ImportCapturePayload,
  type ImportCaptureSink,
} from '../src/import-service.ts'

const tempDirs: string[] = []
const chains: ExodusHostChain[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeJsonl(path: string, lines: readonly string[], trailingPartial = ''): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `${lines.join('\n')}\n${trailingPartial}`, 'utf8')
}

afterEach(async () => {
  for (const chain of chains.splice(0)) {
    await chain.dispose()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('external redacted import pipeline', () => {
  it('redacts all secret categories without stitching adjacent text spans', () => {
    const rawKey = 'sk-proj-TestSecretKey9876543210'
    const rawEnv = 'OPENAI_API_KEY=sk-env-SecretValue1234567890'
    const rawBearer = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signature12345'
    const rawPassword = 'password=SuperSecretPass99'
    const rawConn = 'postgres://admin:topsecret@db.local:5432/exodus'
    const rawPem = '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAAB3NzaC1yc2EAAAADAQAB\n-----END OPENSSH PRIVATE KEY-----'

    const keyResult = redactText(`Before ${rawKey} after`)
    expect(keyResult.redactedCount).toBe(1)
    expect(keyResult.spans).toEqual([
      { kind: 'text', text: 'Before ' },
      { kind: 'redacted', category: 'api_key' },
      { kind: 'text', text: ' after' },
    ])

    const envResult = redactText(`Run export ${rawEnv} now`)
    expect(envResult.redactedCount).toBe(1)
    expect(envResult.spans).toEqual([
      { kind: 'text', text: 'Run export ' },
      { kind: 'redacted', category: 'env_credential' },
      { kind: 'text', text: ' now' },
    ])
    expect(JSON.stringify(envResult.spans)).not.toContain('SecretValue1234567890')

    const multi = redactText(`Auth ${rawBearer}; ${rawPassword}; ${rawConn}\n${rawPem}`)
    expect(multi.redactedCount).toBeGreaterThanOrEqual(4)
    const serialized = JSON.stringify(multi.spans)
    expect(serialized).not.toContain('signature12345')
    expect(serialized).not.toContain('SuperSecretPass99')
    expect(serialized).not.toContain('topsecret')
    expect(serialized).not.toContain('AAAAB3NzaC1yc2E')
    const categories = multi.spans.filter(s => s.kind === 'redacted').map(s => s.category)
    expect(categories).toContain('token')
    expect(categories).toContain('password')
    expect(categories).toContain('terminal_secret')
  })

  it('scans Codex CLI and Claude Code JSONL trees read-only, tolerates corrupt lines, redacts secrets, and never stores full bodies', async () => {
    const home = makeTempDir('exodus-import-scan-')
    const codexRoot = makeTempDir('exodus-codex-tree-')
    const claudeRoot = makeTempDir('exodus-claude-tree-')
    const secretApiKey = 'sk-proj-NeverPersistMe1234567890'
    const secretEnv = 'OPENAI_API_KEY=sk-live-NeverLeakEnv9876543210'
    const longBodyMarker = 'UNIQUE_LONG_BODY_SENTENCE_MUST_NOT_BE_STORED_FULL_IN_SQLITE_991122'

    const codexFile = join(codexRoot, '2026', '11', 'rollout-alpha.jsonl')
    writeJsonl(
      codexFile,
      [
        JSON.stringify({ type: 'session_meta', payload: { id: 'codex-alpha', cwd: '/workspace/alpha-app', timestamp: '2026-11-20T09:00:00Z' } }),
        '{"broken-json-line',
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-11-20T09:01:00Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: `Use ${secretApiKey} to test auth and check ${secretEnv}` }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-11-20T09:02:00Z',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Auth configured safely.' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-11-20T09:03:00Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: `${'padding '.repeat(40)}${longBodyMarker}` }],
          },
        }),
      ],
      '{"type":"response_item","payload":{"truncated_without_newline":',
    )
    writeFileSync(join(codexRoot, 'garbage.jsonl'), 'not json at all\nstill not json\n', 'utf8')

    const claudeFile = join(claudeRoot, 'beta-proj', 'session-beta.jsonl')
    writeJsonl(claudeFile, [
      JSON.stringify({
        type: 'user',
        sessionId: 'claude-beta',
        cwd: '/workspace/beta-service',
        uuid: 'u-1',
        timestamp: '2026-11-20T10:00:00Z',
        message: { role: 'user', content: 'Summarize deployment rollback steps.' },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'claude-beta',
        cwd: '/workspace/beta-service',
        uuid: 'a-1',
        timestamp: '2026-11-20T10:01:00Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Step 1: drain traffic. Step 2: revert release.' }] },
      }),
    ])

    const hostChain = await bootExodusHost(home)
    chains.push(hostChain)
    const service = createImportService(hostChain.host.store)

    // Never auto-reads local Codex or Claude CLI transcript directories before explicit grant.
    const initialTools = await service.listTools()
    expect(initialTools).toEqual({
      status: 'ok',
      dataSource: 'live',
      value: [
        { tool: 'codex_cli', authorization: 'not_requested', rootPath: null },
        { tool: 'claude_code', authorization: 'not_requested', rootPath: null },
      ],
    })
    const unauthScan = await service.startScan({ requestId: requestId('scan-unauth'), tool: 'codex_cli', rootPath: null })
    expect(unauthScan.status).toBe('accepted')
    if (unauthScan.status !== 'accepted') throw new Error('expected accepted scan receipt')
    const unauthView = await service.getScan(unauthScan.ref)
    expect(unauthView).toMatchObject({ status: 'ok', value: { state: 'permission_needed', reason: 'root_authorization_required' } })

    // Draft-only Codex scan
    const codexReceipt = await service.startScan({ requestId: requestId('scan-codex-1'), tool: 'codex_cli', rootPath: codexRoot })
    expect(codexReceipt.status).toBe('accepted')
    if (codexReceipt.status !== 'accepted') throw new Error('expected codex scan')
    const codexCandidates = await service.listCandidates(codexReceipt.ref, null)
    expect(codexCandidates.status).toBe('ok')
    if (codexCandidates.status !== 'ok') throw new Error('expected candidates')
    expect(codexCandidates.value.items).toHaveLength(2)

    const validCodex = codexCandidates.value.items.find(c => c.sessionKey === 'codex_cli:codex-alpha')
    const unparseable = codexCandidates.value.items.find(c => c.status === 'unparseable')
    expect(validCodex).toBeDefined()
    expect(validCodex?.projectLabel).toBe('alpha-app')
    expect(validCodex?.status).toBe('new')
    expect(validCodex?.messageCount).toBe(3)
    expect(unparseable?.messageCount).toBeNull()

    // Preview never leaks raw secrets and never stitches across redacted spans
    const previewJson = JSON.stringify(validCodex?.preview)
    expect(previewJson).not.toContain(secretApiKey)
    expect(previewJson).not.toContain(secretEnv)
    expect(previewJson).not.toContain('NeverPersistMe')
    expect(previewJson).not.toContain('NeverLeakEnv')
    expect(validCodex?.title).not.toContain('NeverPersistMe')
    expect(validCodex?.preview.some(span => span.kind === 'redacted' && span.category === 'api_key')).toBe(true)
    expect(validCodex?.preview.some(span => span.kind === 'redacted' && span.category === 'env_credential')).toBe(true)
    expect(validCodex?.preview.some(span => span.kind === 'gap' && span.reason === 'truncated')).toBe(true)

    // Verify zero full conversation body persisted in SQLite and draft-only scan wrote zero ledger/batch rows
    const storedCandidates = hostChain.host.store.db.prepare('SELECT title, preview_json FROM import_scan_candidates').all()
    const dumped = JSON.stringify(storedCandidates)
    expect(dumped).not.toContain(longBodyMarker)
    expect(dumped).not.toContain('NeverPersistMe')
    expect(dumped).not.toContain('NeverLeakEnv')
    expect((hostChain.host.store.db.prepare('SELECT COUNT(*) AS c FROM import_ledger_sources').get() as { c: number }).c).toBe(0)
    expect((hostChain.host.store.db.prepare('SELECT COUNT(*) AS c FROM import_batches').get() as { c: number }).c).toBe(0)

    const review = await service.getRedactionReview(codexReceipt.ref, {
      selectedSessionKeys: [validCodex!.sessionKey],
      excludedSessionKeys: [],
    })
    expect(review).toEqual({
      status: 'ok',
      dataSource: 'live',
      value: { detectorState: 'completed', affectedSessionCount: 1, flaggedSpanCount: 2, reason: null },
    })

    // Claude Code scan
    const claudeReceipt = await service.startScan({ requestId: requestId('scan-claude-1'), tool: 'claude_code', rootPath: claudeRoot })
    expect(claudeReceipt.status).toBe('accepted')
    if (claudeReceipt.status !== 'accepted') throw new Error('expected claude scan')
    const claudeCandidates = await service.listCandidates(claudeReceipt.ref, null)
    expect(claudeCandidates.status).toBe('ok')
    if (claudeCandidates.status !== 'ok') throw new Error('expected claude candidates')
    expect(claudeCandidates.value.items).toHaveLength(1)
    expect(claudeCandidates.value.items[0]).toMatchObject({
      sessionKey: 'claude_code:claude-beta',
      projectLabel: 'beta-service',
      status: 'new',
      messageCount: 2,
    })
  }, 30_000)

  it('freezes authorizedBotId across setPrimaryBot, tracks incremental changed vs unchanged/withdrawn, guards file mutations, cancels only pending items, and preserves ledger on bot deletion', async () => {
    const home = makeTempDir('exodus-import-lifecycle-')
    const root = makeTempDir('exodus-import-root-')
    const fileA = join(root, 'proj-a', 'sess-a.jsonl')
    const fileB = join(root, 'proj-b', 'sess-b.jsonl')
    const fileC = join(root, 'proj-c', 'sess-c.jsonl')

    writeJsonl(fileA, [
      JSON.stringify({ type: 'user', sessionId: 'sess-a', cwd: '/repo/a', uuid: 'a1', timestamp: '2026-11-20T11:00:00Z', message: { role: 'user', content: 'Initial A note with sk-proj-HiddenKey000111222333' } }),
      JSON.stringify({ type: 'assistant', sessionId: 'sess-a', cwd: '/repo/a', uuid: 'a2', timestamp: '2026-11-20T11:01:00Z', message: { role: 'assistant', content: 'Acknowledged A.' } }),
    ])
    writeJsonl(fileB, [
      JSON.stringify({ type: 'user', sessionId: 'sess-b', cwd: '/repo/b', uuid: 'b1', timestamp: '2026-11-20T11:05:00Z', message: { role: 'user', content: 'Initial B note.' } }),
    ])
    writeJsonl(fileC, [
      JSON.stringify({ type: 'user', sessionId: 'sess-c', cwd: '/repo/c', uuid: 'c1', timestamp: '2026-11-20T11:10:00Z', message: { role: 'user', content: 'Initial C note.' } }),
    ])

    const captured: ImportCapturePayload[] = []
    let activeSink: ImportCaptureSink | undefined
    const hostChain = await bootExodusHost(home, {
      testFakeProvider: true,
      importCaptureSink: {
        capture: payload => {
          if (activeSink === undefined) return Promise.resolve({ kind: 'submitted', reason: 'alaya_capture_pending' })
          return activeSink.capture(payload)
        },
      },
    })
    chains.push(hostChain)

    const botA = await hostChain.host.createBot({
      requestId: 'bot-a',
      name: 'Bot Alpha',
      defaultProviderId: FAKE_PROVIDER,
      defaultModelId: FAKE_MODEL,
      defaultEffort: 'low',
    })
    const botB = await hostChain.host.createBot({
      requestId: 'bot-b',
      name: 'Bot Beta',
      defaultProviderId: FAKE_PROVIDER,
      defaultModelId: FAKE_MODEL,
      defaultEffort: 'low',
    })

    // 1. Offline mode (no sink): honest submitted + alaya_capture_pending + formedMemories: null
    const offlineService = createImportService(hostChain.host.store)
    const scan1 = await offlineService.startScan({ requestId: requestId('s1'), tool: 'claude_code', rootPath: root })
    if (scan1.status !== 'accepted') throw new Error('scan1 failed')
    const cand1 = await offlineService.listCandidates(scan1.ref, null)
    if (cand1.status !== 'ok') throw new Error('cand1 failed')
    const keyA = cand1.value.items.find(c => c.sessionKey === 'claude_code:sess-a')!.sessionKey
    const keyB = cand1.value.items.find(c => c.sessionKey === 'claude_code:sess-b')!.sessionKey
    const keyC = cand1.value.items.find(c => c.sessionKey === 'claude_code:sess-c')!.sessionKey

    const offlineBatch = await offlineService.submitBatch({
      requestId: requestId('b-offline'),
      scanId: scan1.ref,
      authorizedBotId: botId(botA.botId),
      selection: { selectedSessionKeys: [keyA], excludedSessionKeys: [keyB, keyC] },
    })
    if (offlineBatch.status !== 'accepted') throw new Error('offline batch failed')
    const offlineView = await offlineService.getBatch(offlineBatch.ref)
    expect(offlineView).toMatchObject({
      status: 'ok',
      value: {
        authorizedBotId: botA.botId,
        counts: { parsedSessions: 3, submittedSources: 1, formedMemories: null },
        processing: { state: 'submitted' },
      },
    })
    const offlineItems = await offlineService.listBatchItems(offlineBatch.ref, null)
    expect(offlineItems.status).toBe('ok')
    if (offlineItems.status !== 'ok') throw new Error('offline items failed')
    expect(offlineItems.value.items[0]).toMatchObject({
      sessionKey: keyA,
      state: 'submitted',
      processing: { state: 'submitted' },
      reason: 'alaya_capture_pending',
    })
    const sourceRefA = offlineItems.value.items[0]!.sourceRef as SourceRef

    // Cancelling after already submitted preserves submitted items
    const cancelOffline = await offlineService.cancelBatch({ requestId: requestId('cancel-offline'), batchId: offlineBatch.ref })
    expect(cancelOffline.status).toBe('accepted')
    const offlineItemsAfterCancel = await offlineService.listBatchItems(offlineBatch.ref, null)
    expect(offlineItemsAfterCancel.status === 'ok' && offlineItemsAfterCancel.value.items[0]?.state).toBe('submitted')

    // Changing primary Bot does NOT alter frozen authorizedBotId on existing batch
    const settings = hostChain.host.settings()
    hostChain.host.setPrimaryBot(botB.botId, settings.version)
    const batchAfterPrimaryChange = await offlineService.getBatch(offlineBatch.ref)
    expect(batchAfterPrimaryChange.status === 'ok' && batchAfterPrimaryChange.value.authorizedBotId).toBe(botA.botId)

    // 2. Append to fileA, leave fileB new, withdraw nothing yet -> rescan marks sess-a 'changed'
    appendFileSync(fileA, `${JSON.stringify({
      type: 'user',
      sessionId: 'sess-a',
      cwd: '/repo/a',
      uuid: 'a3',
      timestamp: '2026-11-20T11:30:00Z',
      message: { role: 'user', content: 'Incremental follow-up line.' },
    })}\n`, 'utf8')

    // Wire real sink returning legal zero_memory_formed for incremental A
    const liveService = createImportService(hostChain.host.store, () => activeSink)
    activeSink = {
      async capture(payload) {
        captured.push(payload)
        return { kind: 'completed', formedMemoryCount: 0 }
      },
    }

    const scan2 = await liveService.startScan({ requestId: requestId('s2'), tool: 'claude_code', rootPath: null })
    if (scan2.status !== 'accepted') throw new Error('scan2 failed')
    const cand2 = await liveService.listCandidates(scan2.ref, null)
    if (cand2.status !== 'ok') throw new Error('cand2 failed')
    expect(cand2.value.items.find(c => c.sessionKey === keyA)?.status).toBe('changed')

    const zeroBatch = await liveService.submitBatch({
      requestId: requestId('b-zero'),
      scanId: scan2.ref,
      authorizedBotId: botId(botB.botId),
      selection: { selectedSessionKeys: [keyA], excludedSessionKeys: [keyB, keyC] },
    })
    if (zeroBatch.status !== 'accepted') throw new Error('zeroBatch failed')
    const zeroView = await liveService.getBatch(zeroBatch.ref)
    expect(zeroView).toMatchObject({
      status: 'ok',
      value: {
        counts: { parsedSessions: 3, submittedSources: 1, formedMemories: 0 },
        processing: { state: 'completed', formation: { kind: 'zero_memory_formed' } },
      },
    })
    // Incremental submit sent ONLY the newly appended line (line 3), never re-importing lines 1-2
    expect(captured).toHaveLength(1)
    expect(captured[0]?.incrementalFromLine).toBe(2)
    expect(captured[0]?.occurrences).toHaveLength(1)
    expect(captured[0]?.occurrences[0]?.messageId).toBe('a3')

    // 3. Rescan after clean import: sess-a is now 'imported_unchanged'
    const scan3 = await liveService.startScan({ requestId: requestId('s3'), tool: 'claude_code', rootPath: null })
    if (scan3.status !== 'accepted') throw new Error('scan3 failed')
    const cand3 = await liveService.listCandidates(scan3.ref, null)
    if (cand3.status !== 'ok') throw new Error('cand3 failed')
    expect(cand3.value.items.find(c => c.sessionKey === keyA)?.status).toBe('imported_unchanged')

    // 4. Mid-flight cancel stops pending item C while preserving completed item B
    let cancelBatchRef: ImportBatchId | null = null
    activeSink = {
      async capture(payload) {
        captured.push(payload)
        cancelBatchRef = payload.batchId
        await liveService.cancelBatch({ requestId: requestId('cancel-midflight'), batchId: payload.batchId })
        return { kind: 'completed', formedMemoryCount: 2 }
      },
    }
    const cancelBatchReceipt = await liveService.submitBatch({
      requestId: requestId('b-cancel-mid'),
      scanId: scan3.ref,
      authorizedBotId: botId(botB.botId),
      selection: { selectedSessionKeys: [keyB, keyC], excludedSessionKeys: [keyA] },
    })
    if (cancelBatchReceipt.status !== 'accepted') throw new Error('cancelBatchReceipt failed')
    expect(cancelBatchRef).toBe(cancelBatchReceipt.ref)
    const midItems = await liveService.listBatchItems(cancelBatchReceipt.ref, null)
    if (midItems.status !== 'ok') throw new Error('midItems failed')
    expect(midItems.value.items.find(i => i.sessionKey === keyB)?.state).toBe('completed')
    expect(midItems.value.items.find(i => i.sessionKey === keyC)).toMatchObject({
      state: 'cancelled',
      reason: 'cancelled_before_submit',
    })
    expect(captured.some(c => c.sessionKey === keyC)).toBe(false)

    // 5. Preview-to-submit mutation guard catches truncation & rotation before submit
    const scanMut = await liveService.startScan({ requestId: requestId('s-mut'), tool: 'claude_code', rootPath: null })
    if (scanMut.status !== 'accepted') throw new Error('scanMut failed')
    // Mutate fileC (truncate + rewrite) after scan preview but before submit
    unlinkSync(fileC)
    writeJsonl(fileC, [
      JSON.stringify({ type: 'user', sessionId: 'sess-c', cwd: '/repo/c', uuid: 'c-new', timestamp: '2026-11-20T12:00:00Z', message: { role: 'user', content: 'Tampered content with sk-proj-Tampered1234567890' } }),
    ])
    const mutCaptured: ImportCapturePayload[] = []
    activeSink = {
      async capture(payload) {
        mutCaptured.push(payload)
        return { kind: 'completed', formedMemoryCount: 1 }
      },
    }
    const mutBatch = await liveService.submitBatch({
      requestId: requestId('b-mut'),
      scanId: scanMut.ref,
      authorizedBotId: botId(botB.botId),
      selection: { selectedSessionKeys: [keyC], excludedSessionKeys: [keyA, keyB] },
    })
    if (mutBatch.status !== 'accepted') throw new Error('mutBatch failed')
    const mutItems = await liveService.listBatchItems(mutBatch.ref, null)
    if (mutItems.status !== 'ok') throw new Error('mutItems failed')
    expect(mutItems.value.items[0]).toMatchObject({
      sessionKey: keyC,
      state: 'failed',
      reason: 'source_mutated_requires_rescan',
    })
    expect(mutCaptured).toHaveLength(0)

    // 6. Read-only authorized external source reader redacts secrets and reports unavailable when deleted
    const sourceOk = readAuthorizedImportSource(hostChain.host.store, sourceRefA)
    expect(sourceOk.status).toBe('ok')
    if (sourceOk.status !== 'ok') throw new Error('expected sourceOk')
    expect(sourceOk.source.available).toBe(true)
    expect(sourceOk.source.excerpt).toContain('[redacted:api_key]')
    expect(sourceOk.source.excerpt).not.toContain('HiddenKey000111222333')

    // 7. Permanent deletion of botA NEVER deletes user import ledger or original JSONL files
    await hostChain.host.permanentlyDelete(botA.botId, botB.botId, botA.version)
    expect(existsSync(fileA)).toBe(true)
    expect(readFileSync(fileA, 'utf8')).toContain('Incremental follow-up line.')
    const ledgerCount = (hostChain.host.store.db.prepare('SELECT COUNT(*) AS c FROM import_ledger_sources WHERE session_key = ?').get(keyA) as { c: number }).c
    expect(ledgerCount).toBe(1)

    // 8. Withdrawing source prevents resurrection on rescan and denies source read
    expect(withdrawImportSource(hostChain.host.store, keyA as ImportSessionKey)).toBe(true)
    expect(readAuthorizedImportSource(hostChain.host.store, sourceRefA)).toEqual({ status: 'denied', reason: 'source_withdrawn' })
    const scanAfterWithdraw = await liveService.startScan({ requestId: requestId('s-withdrawn'), tool: 'claude_code', rootPath: null })
    if (scanAfterWithdraw.status !== 'accepted') throw new Error('scanAfterWithdraw failed')
    const candAfterWithdraw = await liveService.listCandidates(scanAfterWithdraw.ref, null)
    if (candAfterWithdraw.status !== 'ok') throw new Error('candAfterWithdraw failed')
    expect(candAfterWithdraw.value.items.find(c => c.sessionKey === keyA)?.status).toBe('withdrawn')

    // 9. Deleted original file reports honest unavailable without searching disk; revoked grant denies read
    const sourceRefB = midItems.value.items.find(i => i.sessionKey === keyB)!.sourceRef as SourceRef
    unlinkSync(fileB)
    const missingRead = readAuthorizedImportSource(hostChain.host.store, sourceRefB)
    expect(missingRead).toMatchObject({ status: 'ok', source: { available: false, excerpt: '' } })
    setImportToolGrant(hostChain.host.store, 'claude_code', 'revoked', null)
    expect(readAuthorizedImportSource(hostChain.host.store, sourceRefB)).toEqual({ status: 'denied', reason: 'tool_authorization_revoked' })
  }, 30_000)
})
