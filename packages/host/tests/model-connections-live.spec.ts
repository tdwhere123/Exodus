import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { guestPrincipal } from '@exodus/native-chain'
import type {
  DeleteCustomModelRouteResult,
  ModelProviderConnectionView,
  TestModelConnectionResult,
} from '@exodus/protocol'
import { mainBindingForBot } from '../src/bindings.ts'
import { nativeFixture } from './native-fixture.ts'
import { withBrowser } from './native-workspace-browser.ts'

const fixture = nativeFixture()

function createLoopbackOpenAiServer(options: {
  readonly requiredBearer?: string
  readonly models: readonly string[]
  readonly replyText: string
}) {
  const receivedAuthHeaders: (string | undefined)[] = []
  const receivedChatBodies: unknown[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const auth = req.headers.authorization
    receivedAuthHeaders.push(auth)
    if (options.requiredBearer && auth !== `Bearer ${options.requiredBearer}`) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'unauthorized' } }))
      return
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: options.models.map(id => ({ id, object: 'model' })) }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        try { receivedChatBodies.push(JSON.parse(body)) } catch { receivedChatBodies.push(body) }
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        })
        const mid = Math.max(1, Math.floor(options.replyText.length / 2))
        const firstPart = options.replyText.slice(0, mid)
        const secondPart = options.replyText.slice(mid)
        res.write(`data: ${JSON.stringify({ id: 'chatcmpl-loop', choices: [{ index: 0, delta: { role: 'assistant', content: firstPart }, finish_reason: null }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ id: 'chatcmpl-loop', choices: [{ index: 0, delta: { content: secondPart }, finish_reason: null }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ id: 'chatcmpl-loop', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 14, completion_tokens: 9, total_tokens: 23 } })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      })
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'not_found' }))
  })

  return new Promise<{
    readonly baseURL: string
    readonly receivedAuthHeaders: readonly (string | undefined)[]
    readonly receivedChatBodies: readonly unknown[]
    close(): Promise<void>
  }>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo
      resolve({
        baseURL: `http://127.0.0.1:${addr.port}/v1`,
        receivedAuthHeaders,
        receivedChatBodies,
        close: () => new Promise<void>(done => { server.close(() => done()) }),
      })
    })
  })
}

it('stores API keys exclusively in ctx.credentials, hot-activates catalog, and flips Bot readiness on set/clear', async () => {
  const { host, ctx, home } = await fixture()
  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const guest = ctx.connection.createPeer({ principal: guestPrincipal() })
  const invoke = <T>(method: string, request: unknown, peer = owner) =>
    ctx.typertGateway.invoke({ peer, namespace: 'exodus-models', method, args: { request } }) as Promise<T>

  try {
    // Non-owner principals must be denied at the trusted Host boundary.
    await expect(invoke('listConnections', {}, guest)).rejects.toThrow(/denied|owner principal/)

    // Create a Bot bound to deepseek/deepseek-chat before DEEPSEEK_API_KEY exists -> model_unavailable.
    const waitingBot = await host.createBot({
      requestId: 'waiting-deepseek-bot',
      name: 'DeepSeek Companion',
      defaultProviderId: 'deepseek',
      defaultModelId: 'deepseek-chat',
    })
    expect(waitingBot.readinessState).toBe('model_unavailable')

    const secretKey = 'sk-test-deepseek-secret-value-987654'
    const updated = await invoke<ModelProviderConnectionView>('setApiKey', {
      providerId: 'deepseek',
      apiKey: secretKey,
    })

    // RPC response must NEVER contain plaintext key, only masked preview.
    expect(JSON.stringify(updated)).not.toContain(secretKey)
    expect(updated.registered).toBe(true)
    expect(updated.credential.configured).toBe(true)
    expect(updated.credential.source).toBe('file')
    expect(updated.credential.masked).toBeTruthy()
    expect(updated.credential.masked).not.toBe(secretKey)

    // Key must exist in ctx.credentials and NEVER appear anywhere in SQLite database bytes.
    const resolved = await ctx.credentials.resolve(credentialRef('DEEPSEEK_API_KEY'))
    expect(resolved?.value).toBe(secretKey)
    const sqliteBytes = readFileSync(join(home, 'exodus.sqlite'))
    expect(sqliteBytes.includes(Buffer.from(secretKey, 'utf8'))).toBe(false)

    // Built-in DeepSeek models appear in live catalog and dependent Bot auto-flips to ready!
    const catalogAfterSet = await host.catalog()
    expect(catalogAfterSet).toContainEqual(expect.objectContaining({ providerId: 'deepseek', modelId: 'deepseek-chat' }))
    expect(host.listBots().find(entry => entry.botId === waitingBot.botId)?.readinessState).toBe('ready')

    // Clearing API key unregisters provider and flips dependent Bot cleanly back to model_unavailable.
    const cleared = await invoke<ModelProviderConnectionView>('clearApiKey', { providerId: 'deepseek' })
    expect(cleared.credential.configured).toBe(false)
    expect(cleared.registered).toBe(false)
    expect(await ctx.credentials.resolve(credentialRef('DEEPSEEK_API_KEY'))).toBeUndefined()
    const catalogAfterClear = await host.catalog()
    expect(catalogAfterClear.some(entry => entry.providerId === 'deepseek')).toBe(false)
    expect(host.listBots().find(entry => entry.botId === waitingBot.botId)?.readinessState).toBe('model_unavailable')
  } finally {
    await owner.dispose()
    await guest.dispose()
  }
})

it('discovers models and streams live SSE chat completions through ConfigurableLlmAdapter against local loopback', async () => {
  const { host, ctx } = await fixture()
  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const invoke = <T>(method: string, request: unknown) =>
    ctx.typertGateway.invoke({ peer: owner, namespace: 'exodus-models', method, args: { request } }) as Promise<T>

  const apiKey = 'sk-loopback-live-9999'
  const expectedReply = 'Hello from local loopback SSE gateway!'
  const loopback = await createLoopbackOpenAiServer({
    requiredBearer: apiKey,
    models: ['loopback-chat-v1', 'loopback-reasoner'],
    replyText: expectedReply,
  })

  try {
    const saved = await invoke<ModelProviderConnectionView>('saveRoute', {
      providerId: 'local-gateway',
      displayName: 'Local Loopback Gateway',
      protocol: 'openai_compatible',
      baseURL: loopback.baseURL,
      credentialRef: 'LOCAL_LOOPBACK_API_KEY',
      keylessAllowed: false,
      enabled: true,
      models: [],
    })
    expect(saved.isCustom).toBe(true)
    expect(saved.registered).toBe(false)

    // Testing before setting API key reports unconfigured clearly.
    const preKeyTest = await invoke<TestModelConnectionResult>('testConnection', { providerId: 'local-gateway' })
    expect(preKeyTest.ok).toBe(false)

    const keyed = await invoke<ModelProviderConnectionView>('setApiKey', {
      providerId: 'local-gateway',
      apiKey,
    })
    expect(keyed.registered).toBe(true)
    expect(JSON.stringify(keyed)).not.toContain(apiKey)

    // Probe /v1/models on 127.0.0.1 loopback and adopt discovered model.
    const probed = await invoke<TestModelConnectionResult>('testConnection', { providerId: 'local-gateway' })
    expect(probed.ok).toBe(true)
    expect(probed.discoveredModels).toEqual(['loopback-chat-v1', 'loopback-reasoner'])

    await invoke<ModelProviderConnectionView>('saveRoute', {
      providerId: 'local-gateway',
      displayName: 'Local Loopback Gateway',
      protocol: 'openai_compatible',
      baseURL: loopback.baseURL,
      credentialRef: 'LOCAL_LOOPBACK_API_KEY',
      keylessAllowed: false,
      enabled: true,
      models: [{ id: 'loopback-chat-v1', name: 'Loopback Chat V1', contextWindow: 64_000, efforts: [], defaultEffort: null }],
    })

    const loopbackBot = await host.createBot({
      requestId: 'loopback-bot',
      name: 'Loopback Bot',
      defaultProviderId: 'local-gateway',
      defaultModelId: 'loopback-chat-v1',
    })
    expect(loopbackBot.readinessState).toBe('ready')

    const sent = await host.send({
      requestId: 'loopback-sse-send',
      botId: loopbackBot.botId,
      text: 'Ping loopback streaming adapter',
    })
    expect(sent.deliveryState).toBe('native_accepted')

    const binding = mainBindingForBot(host.store, loopbackBot.botId)!
    await ctx.agents.get(binding.dshSessionId as never)!.whenIdle()
    const events = await host.native.readSessionEvents(binding.dshSessionId)
    const assistantMsg = events.findLast(ev => ev.type === 'assistant/message')
    expect(assistantMsg).toBeDefined()
    expect(JSON.stringify(assistantMsg?.data)).toContain(expectedReply)
    expect(loopback.receivedChatBodies.length).toBe(1)

    // Built-in routes cannot be deleted; custom routes delete cleanly and flip Bot unready.
    await expect(invoke('deleteCustomRoute', { providerId: 'deepseek' })).rejects.toThrow(/built-in/)
    const deleted = await invoke<DeleteCustomModelRouteResult>('deleteCustomRoute', { providerId: 'local-gateway' })
    expect(deleted.deleted).toBe(true)
    expect(host.listBots().find(entry => entry.botId === loopbackBot.botId)?.readinessState).toBe('model_unavailable')
  } finally {
    await owner.dispose()
    await loopback.close()
  }
})

it('configures API key, adds custom loopback gateway, tests discovery, and binds unready Bot in Chromium UI', async () => {
  const { host, chain } = await fixture()
  const unreadyBot = await host.createBot({
    requestId: 'ui-unready-bot',
    name: 'Waiting Companion',
    defaultProviderId: null,
    defaultModelId: null,
  })
  expect(unreadyBot.readinessState).toBe('model_unavailable')

  const loopback = await createLoopbackOpenAiServer({
    models: ['loopback-ui-model'],
    replyText: 'UI loopback ok',
  })

  try {
    await withBrowser(chain, async page => {
      await page.getByRole('button', { name: '个人中心', exact: true }).click()
      await page.getByRole('tab', { name: '模型连接' }).click()

      // Legacy unwired notice must be gone.
      expect(await page.locator('[data-unwired-reason="dsh_key_write_not_wired"]').count()).toBe(0)

      // Expand DeepSeek built-in provider, save API key, and verify masked preview without plaintext leakage.
      const deepseekCard = page.locator('[data-provider-card="deepseek"]')
      await deepseekCard.locator('summary').click()
      const uiSecret = 'sk-ui-deepseek-secret-4321'
      await deepseekCard.getByLabel('DeepSeek API Key').fill(uiSecret)
      await deepseekCard.locator('[data-action="save-api-key"]').click()
      await deepseekCard.locator('[data-credential-masked="true"]').waitFor()
      expect(await deepseekCard.textContent()).not.toContain(uiSecret)

      // Add a custom keyless loopback gateway pointing to our local 127.0.0.1 HTTP server.
      await page.locator('[data-action="add-custom-gateway"]').click()
      const form = page.locator('[data-custom-gateway-form="true"]')
      await form.getByLabel('服务商 ID').fill('local-ollama')
      await form.getByLabel('显示名称').fill('Local Ollama Test')
      await form.getByLabel('Base URL').fill(loopback.baseURL)
      await form.getByRole('checkbox', { name: /允许免密本地调用/ }).check()
      await form.getByRole('button', { name: '保存并接入网关' }).click()

      const customCard = page.locator('[data-provider-card="local-ollama"]')
      await customCard.waitFor()
      if ((await customCard.getAttribute('open')) === null) {
        await customCard.locator('summary').click()
      }

      // Test connection & click discovered model chip to add it to the route.
      await customCard.locator('[data-action="test-connection"]').click()
      const chip = customCard.locator('[data-discovered-model="loopback-ui-model"]')
      await chip.waitFor()
      await chip.click()
      await customCard.locator('[data-discovered-model="loopback-ui-model"][data-added="true"]').waitFor()

      // Bind the unready Bot to the discovered model in 1 click via Pending Bot Quick-Bind.
      const quickBind = page.locator(`[data-quick-bind-bot="${unreadyBot.botId}"]`)
      await quickBind.waitFor()
      await quickBind.getByLabel(`为 ${unreadyBot.name} 选择模型`).selectOption(
        JSON.stringify(['local-ollama', 'loopback-ui-model']),
      )
      await quickBind.getByRole('button', { name: '绑定模型' }).click()
      await quickBind.waitFor({ state: 'hidden' })

      const updatedBot = host.listBots().find(entry => entry.botId === unreadyBot.botId)
      expect(updatedBot?.readinessState).toBe('ready')
      expect(updatedBot?.defaultProviderId).toBe('local-ollama')
      expect(updatedBot?.defaultModelId).toBe('loopback-ui-model')
    })
  } finally {
    await loopback.close()
  }
}, 60_000)
