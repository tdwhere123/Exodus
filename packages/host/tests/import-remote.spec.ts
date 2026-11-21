import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER, guestPrincipal } from '@exodus/native-chain'
import { botId, requestId } from '@exodus/protocol'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import type { ImportCapturePayload } from '../src/import-service.ts'
import { createLiveImportSurface } from '../../native-client/src/client/data/live-import-surface.ts'
import type { NativeRpcCaller } from '../../native-client/src/client/data/host-rpc.ts'

const tempDirs: string[] = []
const chains: ExodusHostChain[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeJsonl(path: string, lines: readonly string[]): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `${lines.join('\n')}\n`, 'utf8')
}

afterEach(async () => {
  for (const chain of chains.splice(0)) {
    await chain.dispose()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('exodus-import RPC boundary', () => {
  it('completes a real RPC roundtrip over exodus-import/* with createLiveImportSurface and rejects non-owner peers', async () => {
    const home = makeTempDir('exodus-import-rpc-')
    const codexRoot = makeTempDir('exodus-import-rpc-codex-')
    writeJsonl(join(codexRoot, 'rollout-rpc.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { id: 'rpc-sess', cwd: '/workspace/rpc-demo', timestamp: '2026-11-21T08:00:00Z' } }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-11-21T08:01:00Z',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Check RPC pipeline with ghp_1234567890abcdefghijklmno' }] },
      }),
    ])

    const seenPayloads: ImportCapturePayload[] = []
    const hostChain = await bootExodusHost(home, {
      testFakeProvider: true,
      importCaptureSink: {
        async capture(payload) {
          seenPayloads.push(payload)
          return { kind: 'completed', formedMemoryCount: 0 }
        },
      },
    })
    chains.push(hostChain)

    const bot = await hostChain.host.createBot({
      requestId: 'rpc-bot',
      name: 'RPC Bot',
      defaultProviderId: FAKE_PROVIDER,
      defaultModelId: FAKE_MODEL,
      defaultEffort: 'low',
    })

    const { ctx } = hostChain.chain
    const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const guest = ctx.connection.createPeer({ principal: guestPrincipal() })
    try {
      await expect(ctx.typertGateway.invoke({
        peer: guest,
        namespace: 'exodus-import',
        method: 'listTools',
        args: { request: {} },
      })).rejects.toMatchObject({ code: 'remote-access/denied' })

      const rpc: NativeRpcCaller = {
        async call(_channel, endpoint, payload) {
          const [namespace, method] = endpoint.split('/')
          const args = (payload as { args?: Record<string, unknown> }).args ?? {}
          try {
            const value = await ctx.typertGateway.invoke({ peer: owner, namespace: namespace!, method: method!, args })
            return { ok: true, value }
          } catch (error) {
            const err = error as { code?: string, message?: string }
            return {
              ok: false,
              error: {
                ...(err.code !== undefined ? { code: err.code } : {}),
                ...(err.message !== undefined ? { message: err.message } : {}),
              },
            }
          }
        },
      }

      const client = createLiveImportSurface(rpc)
      expect(client.dataSource).toBe('live')

      const tools = await client.listTools()
      expect(tools.status).toBe('ok')

      const scanReceipt = await client.startScan({ requestId: requestId('rpc-scan'), tool: 'codex_cli', rootPath: codexRoot })
      expect(scanReceipt.status).toBe('accepted')
      if (scanReceipt.status !== 'accepted') throw new Error('rpc scan rejected')

      const scanView = await client.getScan(scanReceipt.ref)
      expect(scanView).toMatchObject({ status: 'ok', value: { state: 'completed', tool: 'codex_cli' } })

      const candidates = await client.listCandidates(scanReceipt.ref, null)
      expect(candidates.status).toBe('ok')
      if (candidates.status !== 'ok') throw new Error('rpc candidates failed')
      expect(candidates.value.items).toHaveLength(1)
      const key = candidates.value.items[0]!.sessionKey

      const review = await client.getRedactionReview(scanReceipt.ref, { selectedSessionKeys: [key], excludedSessionKeys: [] })
      expect(review).toEqual({
        status: 'ok',
        dataSource: 'live',
        value: { detectorState: 'completed', affectedSessionCount: 1, flaggedSpanCount: 1, reason: null },
      })

      const batchReceipt = await client.submitBatch({
        requestId: requestId('rpc-batch'),
        scanId: scanReceipt.ref,
        authorizedBotId: botId(bot.botId),
        selection: { selectedSessionKeys: [key], excludedSessionKeys: [] },
      })
      expect(batchReceipt.status).toBe('accepted')
      if (batchReceipt.status !== 'accepted') throw new Error('rpc batch rejected')

      const batchView = await client.getBatch(batchReceipt.ref)
      expect(batchView).toMatchObject({
        status: 'ok',
        value: {
          authorizedBotId: bot.botId,
          counts: { parsedSessions: 1, submittedSources: 1, formedMemories: 0 },
          processing: { state: 'completed', formation: { kind: 'zero_memory_formed' } },
        },
      })

      const batchItems = await client.listBatchItems(batchReceipt.ref, null)
      expect(batchItems.status).toBe('ok')
      if (batchItems.status !== 'ok') throw new Error('rpc batch items failed')
      expect(batchItems.value.items[0]).toMatchObject({
        sessionKey: key,
        state: 'completed',
        processing: { state: 'completed', formation: { kind: 'zero_memory_formed' } },
      })

      const batches = await client.listBatches()
      expect(batches.status === 'ok' && batches.value).toHaveLength(1)

      const cancel = await client.cancelBatch({ requestId: requestId('rpc-cancel'), batchId: batchReceipt.ref })
      expect(cancel.status).toBe('accepted')

      expect(seenPayloads).toHaveLength(1)
      expect(JSON.stringify(seenPayloads[0]?.occurrences)).not.toContain('ghp_1234567890abcdefghijklmno')
    } finally {
      await Promise.all([owner.dispose(), guest.dispose()])
    }
  }, 30_000)
})
