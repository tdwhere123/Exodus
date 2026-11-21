import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER, mountNativeBrowser } from '@exodus/native-chain'
import { mainBindingForBot } from '../src/bindings.ts'
import { nativeFixture } from './native-fixture.ts'
import { gateFakeReply } from './native-workspace-browser.ts'

const fixture = nativeFixture()

async function launchPage() {
  process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.cache/browser')
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(15_000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.overrideNetworkState', {
    offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: 'ethernet',
  })
  await cdp.detach()
  return { browser, page }
}

describe('live session runtime projections and root auto-entry', () => {
  it('auto-enters AppShell on bare root / when ExodusHost is mounted, preserves #mode=proof, and streams live chunks + TurnProcessRow + ConnectorDock', async () => {
    const { host, home, ctx, chain } = await fixture()
    const cwd = join(home, 'live-project')
    const skillDir = join(cwd, '.dsh', 'skills', 'demo-skill')
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: demo-skill\ndescription: Demo skill for live process test\n---\nDemo instructions.\n')

    const bot = await host.createBot({
      requestId: 'live-runtime-bot',
      name: 'Moss',
      cwd,
      defaultProviderId: FAKE_PROVIDER,
      defaultModelId: FAKE_MODEL,
      defaultEffort: 'low',
    })
    const binding = mainBindingForBot(host.store, bot.botId)!

    const streamGate = gateFakeReply()
    let callIdx = 0
    chain.adapter.responder = async function* (options) {
      callIdx += 1
      if (callIdx === 1) {
        const id = brandString<ToolCallId>('live-call-1')
        const args = JSON.stringify({ name: 'demo-skill' })
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name: 'skill', argumentsDelta: args }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'skill', arguments: args } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      const part1 = 'Live streaming chunk one '
      const part2 = 'and settled final answer.'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: part1 }
      await streamGate.wait(options.signal)
      yield { type: 'text-delta', index: 0, text: part2 }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: `${part1}${part2}` } }
      yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 24 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }

    const { entryUrl } = await mountNativeBrowser(chain)
    const { browser, page } = await launchPage()
    const errors: string[] = []
    const wsProjectionFrames: string[] = []
    page.on('pageerror', err => errors.push(err.message))
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
    page.on('websocket', socket => {
      socket.on('framereceived', frame => {
        const text = String(frame.payload)
        if (text.includes('exodusTranscript')) wsProjectionFrames.push(text.slice(0, 400))
      })
    })

    try {
      // 1. Bare / (no #mode=live) auto-detects ExodusHost and enters AppShell directly.
      await page.goto(entryUrl)
      await page.locator('[data-exodus-shell="true"][data-mode="live"]').waitFor({ timeout: 20_000 })

      // Select Moss and send a prompt.
      await page.locator(`[data-rail-item="bot:${bot.botId}"]`).click()
      const textarea = page.locator('[data-composer-floating] textarea')
      await textarea.fill('Run demo skill and stream reply')
      await textarea.press('Enter')

      // 2. While gated mid-stream, streaming bubble renders live text delta.
      await streamGate.entered
      const streamingBubble = page.locator('[data-streaming="true"]')
      await streamingBubble.waitFor({ timeout: 15_000 })
      await expect.poll(async () => (await streamingBubble.textContent()) ?? '').toContain('Live streaming chunk one')

      // 3. Release stream -> streaming bubble settles atomically into a single final message with TurnProcessRow.
      streamGate.release()
      await ctx.agents.get(binding.dshSessionId as never)!.whenIdle()
      await expect.poll(() => page.locator('[data-streaming="true"]').count()).toBe(0)

      const finalTextMatches = page.locator('.ex-msg-bot__body', { hasText: 'Live streaming chunk one and settled final answer.' })
      await finalTextMatches.first().waitFor({ timeout: 5_000 }).catch(async err => {
        const session = ctx.sessions.get(binding.dshSessionId as never)
        console.error('LIVE RUNTIME DIAG:', {
          errors,
          wsProjectionFrames,
          exodusTranscript: session ? JSON.stringify(ctx.sessionProjections.snapshot(session).values.exodusTranscript) : null,
        })
        throw err
      })
      expect(await finalTextMatches.count()).toBe(1)

      const processRow = page.locator('[data-turn-process="true"]').first()
      await processRow.waitFor({ timeout: 10_000 })
      await processRow.locator('.ex-process__summary').click()
      await expect.poll(async () => (await processRow.textContent()) ?? '').toContain('调用 skill')

      // 4. ConnectorDock reflects real observed tool telemetry (not mock catalog).
      const connectorBtn = page.locator('[data-action="open-connector-config"]')
      await connectorBtn.click()
      const liveRow = page.locator('[data-live-connector-row="skill"]')
      await liveRow.waitFor({ timeout: 10_000 })
      expect(await liveRow.textContent()).toContain('skill')

      // 5. Explicit #mode=proof still opens the legacy NativeProof boundary view.
      const proofUrl = new URL(entryUrl)
      proofUrl.hash = 'mode=proof'
      await page.goto(proofUrl.toString())
      await page.locator('[aria-label="Native chain proof"]').waitFor({ timeout: 15_000 })

      expect(errors).toEqual([])
    } finally {
      streamGate.release()
      await browser.close()
    }
  }, 60_000)

  it('runs scripts/dev-exodus.mjs --smoke cleanly on a temporary directory', () => {
    const result = spawnSync(
      process.execPath,
      ['--experimental-transform-types', '--no-warnings', resolve('scripts/dev-exodus.mjs'), '--smoke'],
      {
        cwd: resolve('.'),
        env: { ...process.env, TMPDIR: '/tmp' },
        encoding: 'utf8',
        timeout: 45_000,
      },
    )
    expect(result.status, `stderr:\n${result.stderr}\nstdout:\n${result.stdout}`).toBe(0)
    expect(result.stdout).toContain('Dev smoke check passed')
  }, 60_000)
})
