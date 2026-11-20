import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { invokeSession } from '../src/boot.ts'
import { openNativeBrowser } from './native-browser-fixture.ts'
import { FAKE_REPLY } from '../src/fake-llm.ts'

describe('production native browser chain', () => {
  it('renders a pushed native projection in a Session Slot and shares its port consumer with explicit Mock states', async () => {
    const fixture = await openNativeBrowser()
    const { chain, origin, entryUrl, page } = fixture
    const errors: string[] = []
    const streams: string[] = []
    const deniedPaths: string[] = []
    page.on('response', response => {
      if (response.status() === 401) deniedPaths.push(new URL(response.url()).pathname)
      if (response.status() === 404) errors.push(`404 ${response.url()}`)
    })
    page.on('pageerror', error => { errors.push(error.message) })
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('websocket', socket => {
      expect(socket.url()).toBe(`${origin.replace('http:', 'ws:')}/api/remote.mux`)
      socket.on('framereceived', frame => { streams.push(String(frame.payload)) })
    })
    try {
      const before = await chain.host.ctx.sessionPersistence.list()
      const denied = await fetch(`${origin}/api/session/create`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'denied', method: 'session/create', payload: { request: { cwd: process.env.TMPDIR } } }),
      })
      expect(denied.status).toBe(401)
      expect(await chain.host.ctx.sessionPersistence.list()).toEqual(before)
      expect(chain.adapter.requests).toHaveLength(0)
      const created = await invokeSession(chain, 'create', {
        request: { cwd: process.env.TMPDIR ?? '/tmp' },
      }) as { sessionId: SessionId }
      await page.goto(entryUrl)
      const live = page.locator('[data-port="live"]')
      await live.locator('[data-empty="true"]').waitFor({ timeout: 20_000 })
      expect(await live.getAttribute('data-source')).toBe('live')
      expect(await live.getAttribute('data-session')).toBe(created.sessionId)
      expect(await page.locator('[data-port="mock"]').getAttribute('data-source')).toBe('mock_unwired')
      expect(await page.locator('[data-port="mock"] [data-empty="true"]').textContent()).toBe('No messages')
      expect(await page.locator('[data-port="unwired-error"] [role="alert"]').innerText()).toContain('not wired')
      await invokeSession(chain, 'prompt', { request: {
        requestId: 'browser-proof', sessionId: created.sessionId, mode: 'queue',
        content: [{ type: 'text', text: 'hello native browser' }],
      } })
      const assistant = live.locator('[data-role="assistant"]')
      await assistant.waitFor({ timeout: 20_000 })
      expect(await assistant.locator('p').textContent()).toBe(FAKE_REPLY)
      const session = chain.host.ctx.sessions.get(created.sessionId)!
      const event = session.snapshotEvents().find(item => item.type === 'assistant/message')!
      if (event.type !== 'assistant/message') throw new Error('missing native assistant message')
      expect(await assistant.getAttribute('data-message')).toBe(event.data.message.id)
      expect(await assistant.getAttribute('data-event')).toBe(String(event.seq))
      expect(await assistant.getAttribute('data-source-kind')).toBe(event.data.message.source.kind)
      expect(JSON.parse((await assistant.locator('small').textContent())!)).toEqual({
        sessionId: created.sessionId, eventSeq: event.seq, messageId: event.data.message.id,
      })
      expect(streams.some(frame => frame.includes('projection') && frame.includes(FAKE_REPLY))).toBe(true)
      expect(chain.adapter.requests).toHaveLength(1)
      expect(errors).toEqual([])
      const evidence = join(process.env.EXODUS_SANDBOX!, 'evidence')
      mkdirSync(evidence, { recursive: true })
      await page.screenshot({ path: join(evidence, 'native-slot.png'), fullPage: true })
      writeFileSync(join(evidence, 'native-slot.html'), await page.content())
      writeFileSync(join(evidence, 'native-slot.json'), JSON.stringify({ sessionId: created.sessionId,
        messageId: event.data.message.id, eventSeq: event.seq, providerCalls: chain.adapter.requests.length,
        deniedStatus: denied.status, streamFrames: streams.length, errors }, null, 2))
      console.log(`Native browser evidence: ${evidence}`)
    } catch (error) {
      console.error('Native browser diagnostics:', errors, await page.locator('body').innerText(),
        { streamErrors: streams.filter(frame => frame.includes('error')), providerCalls: chain.adapter.requests.length,
          deniedPaths, cookies: (await page.context().cookies()).map(cookie => ({ name: cookie.name, path: cookie.path, httpOnly: cookie.httpOnly })) })
      throw error
    } finally {
      await fixture.dispose()
    }
  }, 60_000)
})
