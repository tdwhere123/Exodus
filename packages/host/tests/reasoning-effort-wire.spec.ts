import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import { mainBindingForBot } from '../src/bindings.ts'
import { streamRouteResponse } from '../src/configurable-llm-wire.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    await fn()
  }
})

function createMultiProtocolLoopbackServer() {
  const recorded: Array<{ path: string, body: Record<string, unknown> }> = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? '/'
    if (req.method !== 'POST') {
      res.writeHead(404).end()
      return
    }
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      const body = JSON.parse(raw) as Record<string, unknown>
      recorded.push({ path: url, body })
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
      })
      if (url.endsWith('/chat/completions')) {
        res.write(`data: ${JSON.stringify({ id: '1', choices: [{ index: 0, delta: { reasoning_content: 'oai think' }, finish_reason: null }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ id: '1', choices: [{ index: 0, delta: { content: 'oai answer' }, finish_reason: 'stop' }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      if (url.endsWith('/messages')) {
        res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 5 } } })}\n\n`)
        res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } })}\n\n`)
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'claude think' } })}\n\n`)
        res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`)
        res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'text' } })}\n\n`)
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'claude answer' } })}\n\n`)
        res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}\n\n`)
        res.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } })}\n\n`)
        res.end()
        return
      }
      if (url.includes(':streamGenerateContent')) {
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'gemini thought', thought: true }] } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'gemini answer' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 6, totalTokenCount: 10 } })}\n\n`)
        res.end()
        return
      }
      res.end()
    })
  })

  return new Promise<{
    readonly origin: string
    readonly recorded: typeof recorded
    close(): Promise<void>
  }>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo
      resolve({
        origin: `http://127.0.0.1:${addr.port}`,
        recorded,
        close: () => new Promise<void>(done => { server.close(() => done()) }),
      })
    })
  })
}

describe('multi-protocol reasoningEffort wire mapping and catalog inference', () => {
  it('maps reasoningEffort accurately across DeepSeek, OpenAI, Anthropic, and Gemini and parses Gemini thought chunks', async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-effort-wire-'))
    const loopback = await createMultiProtocolLoopbackServer()
    const chain: ExodusHostChain = await bootExodusHost(home)
    const { ctx } = chain.chain
    const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    cleanups.push(async () => {
      await owner.dispose()
      await chain.dispose()
      await loopback.close()
      rmSync(home, { recursive: true, force: true })
    })

    const invokeModels = <T>(method: string, request: unknown) =>
      ctx.typertGateway.invoke({ peer: owner, namespace: 'exodus-models', method, args: { request } }) as Promise<T>

    // Configure built-in routes to point at loopback with API keys, plus a custom OpenAI route with inferred efforts.
    await invokeModels('saveRoute', {
      providerId: 'deepseek',
      displayName: 'DeepSeek',
      protocol: 'openai_compatible',
      baseURL: `${loopback.origin}/v1`,
      credentialRef: 'DEEPSEEK_API_KEY',
      keylessAllowed: false,
      enabled: true,
      models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat', contextWindow: 128_000, efforts: [], defaultEffort: null }],
    })
    await invokeModels('setApiKey', { providerId: 'deepseek', apiKey: 'sk-ds-wire' })

    await invokeModels('saveRoute', {
      providerId: 'openai',
      displayName: 'OpenAI',
      protocol: 'openai_compatible',
      baseURL: `${loopback.origin}/v1`,
      credentialRef: 'OPENAI_API_KEY',
      keylessAllowed: false,
      enabled: true,
      models: [
        { id: 'o4-mini', name: 'o4-mini', contextWindow: 200_000, efforts: [], defaultEffort: null },
        { id: 'gpt-5.2', name: 'GPT-5.2', contextWindow: 400_000, efforts: [], defaultEffort: null },
      ],
    })
    await invokeModels('setApiKey', { providerId: 'openai', apiKey: 'sk-oai-wire' })

    await invokeModels('saveRoute', {
      providerId: 'anthropic',
      displayName: 'Anthropic',
      protocol: 'anthropic_messages',
      baseURL: loopback.origin,
      credentialRef: 'ANTHROPIC_API_KEY',
      keylessAllowed: false,
      enabled: true,
      models: [{ id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4', contextWindow: 200_000, efforts: [], defaultEffort: null }],
    })
    await invokeModels('setApiKey', { providerId: 'anthropic', apiKey: 'sk-ant-wire' })

    await invokeModels('saveRoute', {
      providerId: 'gemini',
      displayName: 'Google Gemini',
      protocol: 'gemini',
      baseURL: `${loopback.origin}/v1beta`,
      credentialRef: 'GEMINI_API_KEY',
      keylessAllowed: false,
      enabled: true,
      models: [{ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', contextWindow: 1_000_000, efforts: [], defaultEffort: null }],
    })
    await invokeModels('setApiKey', { providerId: 'gemini', apiKey: 'sk-gem-wire' })

    // Verify inferModelReasoningProfile populated catalog() accurately even when models were saved with empty efforts.
    const catalog = await chain.host.catalog()
    expect(catalog).toContainEqual({ providerId: 'deepseek', modelId: 'deepseek-chat', efforts: ['off', 'low', 'high'], defaultEffort: 'off' })
    expect(catalog).toContainEqual({ providerId: 'openai', modelId: 'o4-mini', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' })
    expect(catalog).toContainEqual({ providerId: 'anthropic', modelId: 'claude-sonnet-4-20250514', efforts: ['off', 'low', 'medium', 'high'], defaultEffort: 'medium' })
    expect(catalog).toContainEqual({ providerId: 'gemini', modelId: 'gemini-2.5-pro', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' })

    // 1. DeepSeek: off -> thinking.type=disabled; high -> thinking.type=enabled
    const dsBot = await chain.host.createBot({
      requestId: 'ds-bot',
      name: 'DS',
      defaultProviderId: 'deepseek',
      defaultModelId: 'deepseek-chat',
      defaultEffort: 'off',
    })
    await chain.host.send({ requestId: 'ds-off', botId: dsBot.botId, text: 'ds off' })
    await ctx.agents.get(mainBindingForBot(chain.host.store, dsBot.botId)!.dshSessionId as never)!.whenIdle()
    expect(loopback.recorded.at(-1)?.body.thinking).toEqual({ type: 'disabled' })
    expect(loopback.recorded.at(-1)?.body.reasoning_effort).toBeUndefined()

    const refreshedDs = chain.host.listBots().find(b => b.botId === dsBot.botId)!
    await chain.host.updateDefaults(dsBot.botId, { expectedVersion: refreshedDs.version, defaultEffort: 'high' })
    await chain.host.send({ requestId: 'ds-high', botId: dsBot.botId, text: 'ds high' })
    await ctx.agents.get(mainBindingForBot(chain.host.store, dsBot.botId)!.dshSessionId as never)!.whenIdle()
    expect(loopback.recorded.at(-1)?.body.thinking).toEqual({ type: 'enabled' })
    expect(loopback.recorded.at(-1)?.body.reasoning_effort).toBeUndefined()

    // 2. OpenAI: low -> reasoning_effort='low', off via direct adapter -> reasoning_effort='none', max -> 'high'
    const oaiBot = await chain.host.createBot({
      requestId: 'oai-bot',
      name: 'OAI',
      defaultProviderId: 'openai',
      defaultModelId: 'o4-mini',
      defaultEffort: 'high',
    })
    await chain.host.send({ requestId: 'oai-high', botId: oaiBot.botId, text: 'oai high' })
    await ctx.agents.get(mainBindingForBot(chain.host.store, oaiBot.botId)!.dshSessionId as never)!.whenIdle()
    expect(loopback.recorded.at(-1)?.body.reasoning_effort).toBe('high')

    // 3. Anthropic: medium -> thinking: { type: 'enabled', budget_tokens: 6144 }, max_tokens >= 10240, temperature omitted
    const antBot = await chain.host.createBot({
      requestId: 'ant-bot',
      name: 'ANT',
      defaultProviderId: 'anthropic',
      defaultModelId: 'claude-sonnet-4-20250514',
      defaultEffort: 'medium',
    })
    await chain.host.send({ requestId: 'ant-med', botId: antBot.botId, text: 'ant medium' })
    await ctx.agents.get(mainBindingForBot(chain.host.store, antBot.botId)!.dshSessionId as never)!.whenIdle()
    const antBody = loopback.recorded.at(-1)?.body
    expect(antBody?.thinking).toEqual({ type: 'enabled', budget_tokens: 6144 })
    expect(Number(antBody?.max_tokens)).toBeGreaterThanOrEqual(6144 + 4096)
    expect(antBody?.temperature).toBeUndefined()

    const refreshedAnt = chain.host.listBots().find(b => b.botId === antBot.botId)!
    await chain.host.updateDefaults(antBot.botId, { expectedVersion: refreshedAnt.version, defaultEffort: 'off' })
    await chain.host.send({ requestId: 'ant-off', botId: antBot.botId, text: 'ant off' })
    await ctx.agents.get(mainBindingForBot(chain.host.store, antBot.botId)!.dshSessionId as never)!.whenIdle()
    expect(loopback.recorded.at(-1)?.body.thinking).toEqual({ type: 'disabled' })

    // 4. Gemini: high -> thinkingBudget: 24576, includeThoughts: true, and thought part becomes reasoning block!
    const gemBot = await chain.host.createBot({
      requestId: 'gem-bot',
      name: 'GEM',
      defaultProviderId: 'gemini',
      defaultModelId: 'gemini-2.5-pro',
      defaultEffort: 'high',
    })
    const gemBinding = mainBindingForBot(chain.host.store, gemBot.botId)!
    await chain.host.send({ requestId: 'gem-high', botId: gemBot.botId, text: 'gem high' })
    await ctx.agents.get(gemBinding.dshSessionId as never)!.whenIdle()
    const gemBody = loopback.recorded.at(-1)?.body
    expect((gemBody?.generationConfig as Record<string, unknown>)?.thinkingConfig).toEqual({
      thinkingBudget: 24576,
      includeThoughts: true,
    })
    const gemEvents = await chain.host.native.readSessionEvents(gemBinding.dshSessionId)
    const gemMsg = gemEvents.findLast(ev => ev.type === 'assistant/message')
    expect(gemMsg).toBeDefined()
    expect(JSON.stringify(gemMsg?.data)).toContain('"type":"reasoning","text":"gemini thought"')
    expect(JSON.stringify(gemMsg?.data)).toContain('"type":"text","text":"gemini answer"')

    // Also verify Gemini 'off' and OpenAI 'off' / 'xhigh' / 'max'
    const collect = async (provider: string, model: string, effort: string) => {
      const chunks: unknown[] = []
      for await (const chunk of ctx.llm.stream({
        provider,
        model,
        reasoningEffort: effort as never,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      })) {
        chunks.push(chunk)
        if ((chunk as { type?: string, reason?: { kind?: string, failure?: { message: string } } }).type === 'finish'
          && (chunk as { reason?: { kind?: string } }).reason?.kind === 'error') {
          throw new Error((chunk as { reason: { failure: { message: string } } }).reason.failure.message)
        }
      }
      return chunks
    }
    await collect('openai', 'gpt-5.2', 'off')
    expect(loopback.recorded.at(-1)?.body.reasoning_effort).toBe('none')
    await collect('openai', 'gpt-5.2', 'xhigh')
    expect(loopback.recorded.at(-1)?.body.reasoning_effort).toBe('xhigh')
    for await (const _chunk of streamRouteResponse(
      { providerId: 'openai', protocol: 'openai_compatible', baseURL: `${loopback.origin}/v1` },
      'sk-oai-wire',
      { provider: 'openai', model: 'gpt-5.2', reasoningEffort: 'max' as never, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] },
    )) { /* drain */ }
    expect(loopback.recorded.at(-1)?.body.reasoning_effort).toBe('high')
    for await (const _chunk of streamRouteResponse(
      { providerId: 'gemini', protocol: 'gemini', baseURL: `${loopback.origin}/v1beta` },
      'sk-gem-wire',
      { provider: 'gemini', model: 'gemini-2.5-pro', reasoningEffort: 'off' as never, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] },
    )) { /* drain */ }
    expect((loopback.recorded.at(-1)?.body.generationConfig as Record<string, unknown>)?.thinkingConfig).toEqual({
      thinkingBudget: 0,
    })
  }, 30_000)
})
