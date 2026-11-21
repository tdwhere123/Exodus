import { brandString } from '@deepseek-ai/dsh-brand'
import {
  attributionHeaders,
  LlmError,
  type ContentBlock,
  type FinishReason,
  type GenerateOptions,
  type StreamChunk,
  type TokenUsage,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { ModelProviderProtocol } from '@exodus/protocol'
import { streamAnthropicMessages, streamGeminiGenerateContent } from './configurable-llm-alt-wire.ts'

export type WireRoute = {
  readonly providerId: string
  readonly protocol: ModelProviderProtocol
  readonly baseURL: string
}

export type ProbeResult = {
  readonly ok: boolean
  readonly latencyMs: number
  readonly discoveredModels: readonly string[]
  readonly message: string
}

const PROBE_TIMEOUT_MS = 10_000
const MAX_DISCOVERED_MODELS = 200

export function trimSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

export function anthropicEndpoint(baseURL: string, suffix: string): string {
  const clean = trimSlash(baseURL)
  return clean.endsWith('/v1') ? `${clean}${suffix}` : `${clean}/v1${suffix}`
}

export function sanitizeSecret(text: string, secret: string | null): string {
  if (!secret || secret.length < 4) return text
  return text.split(secret).join('[REDACTED]')
}

export function joinTextBlocks(blocks: readonly ContentBlock[]): string {
  const parts: string[] = []
  for (const block of blocks) {
    if (block.type === 'text') parts.push(block.text)
  }
  return parts.join('')
}

export async function* readSseEvents(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncIterable<{ readonly event: string, readonly data: string }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let eventName = ''
  let dataLines: string[] = []
  const flush = () => {
    if (dataLines.length === 0) { eventName = ''; return null }
    const out = { event: eventName, data: dataLines.join('\n') }
    eventName = ''
    dataLines = []
    return out
  }
  try {
    while (true) {
      if (signal?.aborted) throw new LlmError('request aborted', 'ABORTED')
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (line === '') {
          const item = flush()
          if (item !== null) yield item
          continue
        }
        if (line.startsWith(':')) continue
        if (line.startsWith('event:')) eventName = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
      }
    }
    if (buffer.startsWith('data:')) dataLines.push(buffer.slice(5).trimStart())
    const last = flush()
    if (last !== null) yield last
  } finally {
    reader.releaseLock()
  }
}

export async function readErrorSummary(response: Response, secret: string | null): Promise<string> {
  try {
    const raw = (await response.text()).slice(0, 320).trim()
    return sanitizeSecret(raw || `HTTP ${response.status}`, secret)
  } catch {
    return `HTTP ${response.status}`
  }
}

function toOpenAiMessages(options: GenerateOptions): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  if (options.system) out.push({ role: 'system', content: options.system })
  for (const message of options.messages) {
    if (message.role === 'system') {
      const text = joinTextBlocks(message.content)
      if (text) out.push({ role: 'system', content: text })
    } else if (message.role === 'user' || message.role === 'developer') {
      const text = joinTextBlocks(message.content)
      if (text) out.push({ role: message.role === 'developer' ? 'system' : 'user', content: text })
    } else if (message.role === 'assistant') {
      const text = joinTextBlocks(message.content)
      const toolCalls = message.content
        .filter(block => block.type === 'tool-call')
        .map(block => ({
          id: String(block.id),
          type: 'function',
          function: { name: block.name, arguments: block.arguments },
        }))
      out.push({
        role: 'assistant',
        content: text || (toolCalls.length > 0 ? null : ''),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      })
    } else if (message.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: String(message.source.callId),
        content: joinTextBlocks(message.content),
      })
    }
  }
  return out
}

function openAiFinishReason(reason: unknown, hadToolCalls: boolean): FinishReason {
  if (reason === 'tool_calls' || hadToolCalls) return { kind: 'tool-calls' }
  if (reason === 'length') return { kind: 'max-tokens' }
  return { kind: 'stop' }
}

function applyOpenAiReasoningEffort(
  route: WireRoute,
  options: GenerateOptions,
  body: Record<string, unknown>,
): void {
  if (options.reasoningEffort === undefined) return
  const effort = String(options.reasoningEffort).trim().toLowerCase()
  if (!effort) return
  if (route.providerId === 'deepseek' || /deepseek/i.test(options.model)) {
    body.thinking = { type: effort === 'off' ? 'disabled' : 'enabled' }
    return
  }
  if (effort === 'off') {
    body.reasoning_effort = 'none'
  } else if (effort === 'max') {
    body.reasoning_effort = 'high'
  } else {
    body.reasoning_effort = effort
  }
}

async function* streamOpenAiCompatible(
  route: WireRoute,
  apiKey: string | null,
  options: GenerateOptions,
): AsyncIterable<StreamChunk> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...attributionHeaders(),
  }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  const body: Record<string, unknown> = {
    model: options.model,
    messages: toOpenAiMessages(options),
    stream: true,
    stream_options: { include_usage: true },
  }
  if (options.tools && options.tools.length > 0) {
    body.tools = options.tools.map(tool => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }))
  }
  if (options.temperature !== undefined) body.temperature = options.temperature
  if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens
  if (options.stop && options.stop.length > 0) body.stop = options.stop
  applyOpenAiReasoningEffort(route, options, body)

  const response = await fetch(`${trimSlash(route.baseURL)}/chat/completions`, {
    method: 'POST', headers, body: JSON.stringify(body),
    ...(options.signal ? { signal: options.signal } : {}),
  })
  if (!response.ok || response.body === null) {
    const detail = await readErrorSummary(response, apiKey)
    const code = response.status === 401 ? 'INVALID_CREDENTIAL' : response.status === 429 ? 'RATE_LIMIT' : 'SERVER'
    throw new LlmError(`Provider "${route.providerId}" failed (${response.status}): ${detail}`, code, { status: response.status })
  }

  let nextBlockIndex = 0
  let reasoningIdx: number | null = null
  let reasoningText = ''
  let textIdx: number | null = null
  let textAcc = ''
  const toolSlots = new Map<number, { blockIndex: number, id: ToolCallId, name: string, args: string }>()
  let usage: TokenUsage | undefined
  let finishReason: unknown

  for await (const frame of readSseEvents(response.body, options.signal)) {
    if (frame.data === '[DONE]') break
    let parsed: Record<string, unknown>
    try { parsed = JSON.parse(frame.data) as Record<string, unknown> } catch { continue }
    const u = parsed.usage as Record<string, unknown> | undefined
    if (u && typeof u.prompt_tokens === 'number' && typeof u.completion_tokens === 'number') {
      const promptDetails = u.prompt_tokens_details as Record<string, unknown> | undefined
      const completionDetails = u.completion_tokens_details as Record<string, unknown> | undefined
      const cached = typeof promptDetails?.cached_tokens === 'number' ? promptDetails.cached_tokens : undefined
      const reasoning = typeof completionDetails?.reasoning_tokens === 'number' ? completionDetails.reasoning_tokens : undefined
      usage = {
        inputTokens: Math.max(0, u.prompt_tokens - (cached ?? 0)),
        outputTokens: u.completion_tokens,
        ...(typeof u.total_tokens === 'number' ? { totalTokens: u.total_tokens } : {}),
        ...(cached !== undefined ? { cacheReadTokens: cached } : {}),
        ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
      }
    }
    const choices = parsed.choices as Array<Record<string, unknown>> | undefined
    const choice = choices?.[0]
    if (!choice) continue
    if (choice.finish_reason !== undefined && choice.finish_reason !== null) finishReason = choice.finish_reason
    const delta = choice.delta as Record<string, unknown> | undefined
    if (!delta) continue

    const reasoningDelta = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : ''
    if (reasoningDelta.length > 0) {
      if (reasoningIdx === null) {
        reasoningIdx = nextBlockIndex++
        yield { type: 'block-start', index: reasoningIdx, blockType: 'reasoning' }
      }
      reasoningText += reasoningDelta
      yield { type: 'reasoning-delta', index: reasoningIdx, text: reasoningDelta }
    }

    const contentDelta = typeof delta.content === 'string' ? delta.content : ''
    if (contentDelta.length > 0) {
      if (reasoningIdx !== null) {
        yield { type: 'block-end', index: reasoningIdx, block: { type: 'reasoning', text: reasoningText } }
        reasoningIdx = null
      }
      if (textIdx === null) {
        textIdx = nextBlockIndex++
        yield { type: 'block-start', index: textIdx, blockType: 'text' }
      }
      textAcc += contentDelta
      yield { type: 'text-delta', index: textIdx, text: contentDelta }
    }

    const tcList = delta.tool_calls as Array<Record<string, unknown>> | undefined
    if (Array.isArray(tcList)) {
      for (const tc of tcList) {
        const slotIndex = typeof tc.index === 'number' ? tc.index : 0
        const fn = tc.function as Record<string, unknown> | undefined
        let slot = toolSlots.get(slotIndex)
        if (!slot) {
          const id = brandString<ToolCallId>(typeof tc.id === 'string' && tc.id ? tc.id : `call_${slotIndex}`)
          const name = typeof fn?.name === 'string' ? fn.name : ''
          const blockIndex = nextBlockIndex++
          slot = { blockIndex, id, name, args: '' }
          toolSlots.set(slotIndex, slot)
          yield { type: 'block-start', index: blockIndex, blockType: 'tool-call' }
        }
        if (typeof fn?.name === 'string' && fn.name) slot.name = fn.name
        const argsDelta = typeof fn?.arguments === 'string' ? fn.arguments : ''
        slot.args += argsDelta
        yield {
          type: 'tool-call-delta',
          index: slot.blockIndex,
          id: slot.id,
          ...(slot.name ? { name: slot.name } : {}),
          argumentsDelta: argsDelta,
        }
      }
    }
  }

  if (reasoningIdx !== null) yield { type: 'block-end', index: reasoningIdx, block: { type: 'reasoning', text: reasoningText } }
  if (textIdx !== null) yield { type: 'block-end', index: textIdx, block: { type: 'text', text: textAcc } }
  for (const slot of toolSlots.values()) {
    yield { type: 'block-end', index: slot.blockIndex, block: { type: 'tool-call', id: slot.id, name: slot.name, arguments: slot.args } }
  }
  if (usage) yield { type: 'usage', usage }
  yield { type: 'finish', reason: openAiFinishReason(finishReason, toolSlots.size > 0) }
}

export function streamRouteResponse(
  route: WireRoute,
  apiKey: string | null,
  options: GenerateOptions,
): AsyncIterable<StreamChunk> {
  if (route.protocol === 'anthropic_messages') return streamAnthropicMessages(route, apiKey, options)
  if (route.protocol === 'gemini') return streamGeminiGenerateContent(route, apiKey, options)
  return streamOpenAiCompatible(route, apiKey, options)
}

function parseDiscoveredIds(protocol: ModelProviderProtocol, payload: unknown): string[] {
  if (typeof payload !== 'object' || payload === null) return []
  const record = payload as Record<string, unknown>
  const rawList = protocol === 'gemini'
    ? (Array.isArray(record.models) ? record.models : [])
    : (Array.isArray(record.data) ? record.data : Array.isArray(record.models) ? record.models : [])
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of rawList) {
    if (out.length >= MAX_DISCOVERED_MODELS) break
    if (typeof item !== 'object' || item === null) continue
    const entry = item as Record<string, unknown>
    const rawId = protocol === 'gemini'
      ? (typeof entry.name === 'string' ? entry.name.replace(/^models\//, '') : '')
      : (typeof entry.id === 'string' ? entry.id : '')
    const id = rawId.trim()
    if (id && !seen.has(id)) { seen.add(id); out.push(id) }
  }
  return out
}

export async function probeProviderModels(route: WireRoute, apiKey: string | null): Promise<ProbeResult> {
  const started = Date.now()
  const headers: Record<string, string> = { ...attributionHeaders() }
  let url: string
  if (route.protocol === 'anthropic_messages') {
    url = anthropicEndpoint(route.baseURL, '/models')
    headers['anthropic-version'] = '2023-06-01'
    if (apiKey) headers['x-api-key'] = apiKey
  } else if (route.protocol === 'gemini') {
    url = `${trimSlash(route.baseURL)}/models`
    if (apiKey) headers['x-goog-api-key'] = apiKey
  } else {
    url = `${trimSlash(route.baseURL)}/models`
    if (apiKey) headers.authorization = `Bearer ${apiKey}`
  }

  try {
    const response = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
    const latencyMs = Math.max(0, Date.now() - started)
    if (!response.ok) {
      const detail = await readErrorSummary(response, apiKey)
      return { ok: false, latencyMs, discoveredModels: [], message: `连接失败（HTTP ${response.status}）：${detail}` }
    }
    const payload = await response.json().catch(() => ({}))
    const discoveredModels = parseDiscoveredIds(route.protocol, payload)
    const message = discoveredModels.length > 0
      ? `连接成功，发现 ${discoveredModels.length} 个模型`
      : '连接成功（接口未返回模型列表，可手动添加模型 ID）'
    return { ok: true, latencyMs, discoveredModels, message }
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - started)
    const raw = error instanceof Error ? error.message : String(error)
    return { ok: false, latencyMs, discoveredModels: [], message: `连接异常：${sanitizeSecret(raw, apiKey)}` }
  }
}
