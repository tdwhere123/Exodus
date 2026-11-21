import { brandString } from '@deepseek-ai/dsh-brand'
import {
  attributionHeaders,
  LlmError,
  type ContentBlock,
  type FinishReason,
  type GenerateOptions,
  type RequestMessage,
  type StreamChunk,
  type TokenUsage,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { WireRoute } from './configurable-llm-wire.ts'
import { anthropicEndpoint, joinTextBlocks, readErrorSummary, readSseEvents, trimSlash } from './configurable-llm-wire.ts'

function extractSystemText(options: GenerateOptions): string {
  const parts: string[] = []
  if (options.system) parts.push(options.system)
  for (const message of options.messages) {
    if (message.role === 'system') {
      const text = joinTextBlocks(message.content)
      if (text) parts.push(text)
    }
  }
  return parts.join('\n\n')
}

function toAnthropicMessages(messages: readonly RequestMessage[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const message of messages) {
    if (message.role === 'system' || message.role === 'developer') continue
    if (message.role === 'user') {
      const text = joinTextBlocks(message.content)
      if (text) out.push({ role: 'user', content: text })
    } else if (message.role === 'assistant') {
      const blocks: Record<string, unknown>[] = []
      for (const block of message.content as readonly ContentBlock[]) {
        if (block.type === 'text' && block.text) blocks.push({ type: 'text', text: block.text })
        else if (block.type === 'tool-call') {
          let input: unknown = {}
          try { input = JSON.parse(block.arguments || '{}') } catch { input = {} }
          blocks.push({ type: 'tool_use', id: String(block.id), name: block.name, input })
        }
      }
      if (blocks.length > 0) out.push({ role: 'assistant', content: blocks })
    } else if (message.role === 'tool') {
      out.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: String(message.source.callId), content: joinTextBlocks(message.content) }],
      })
    }
  }
  return out
}

const ANTHROPIC_THINKING_BUDGETS: Readonly<Record<string, number>> = {
  low: 2048,
  medium: 6144,
  high: 16384,
  xhigh: 32768,
  max: 32768,
}

const GEMINI_THINKING_BUDGETS: Readonly<Record<string, number>> = {
  low: 1024,
  medium: 8192,
  high: 24576,
  xhigh: 32768,
  max: 32768,
}

export async function* streamAnthropicMessages(
  route: WireRoute,
  apiKey: string | null,
  options: GenerateOptions,
): AsyncIterable<StreamChunk> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
    ...attributionHeaders(),
  }
  if (apiKey) headers['x-api-key'] = apiKey
  const systemText = extractSystemText(options)
  const body: Record<string, unknown> = {
    model: options.model,
    max_tokens: options.maxTokens ?? 4096,
    messages: toAnthropicMessages(options.messages),
    stream: true,
    ...(systemText ? { system: systemText } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.stop && options.stop.length > 0 ? { stop_sequences: options.stop } : {}),
  }
  if (options.reasoningEffort !== undefined) {
    const effort = String(options.reasoningEffort).trim().toLowerCase()
    if (effort === 'off') {
      body.thinking = { type: 'disabled' }
    } else if (effort in ANTHROPIC_THINKING_BUDGETS) {
      const budget = ANTHROPIC_THINKING_BUDGETS[effort]!
      body.thinking = { type: 'enabled', budget_tokens: budget }
      const currentMax = typeof body.max_tokens === 'number' ? body.max_tokens : 4096
      body.max_tokens = Math.max(currentMax, budget + 4096)
      delete body.temperature
    }
  }
  if (options.tools && options.tools.length > 0) {
    body.tools = options.tools.map(tool => ({
      name: tool.name, description: tool.description, input_schema: tool.parameters,
    }))
  }

  const response = await fetch(anthropicEndpoint(route.baseURL, '/messages'), {
    method: 'POST', headers, body: JSON.stringify(body),
    ...(options.signal ? { signal: options.signal } : {}),
  })
  if (!response.ok || response.body === null) {
    const detail = await readErrorSummary(response, apiKey)
    const code = response.status === 401 ? 'INVALID_CREDENTIAL' : response.status === 429 ? 'RATE_LIMIT' : 'SERVER'
    throw new LlmError(`Provider "${route.providerId}" failed (${response.status}): ${detail}`, code, { status: response.status })
  }

  const blocks = new Map<number, { kind: 'text' | 'reasoning' | 'tool-call', text: string, id?: ToolCallId, name?: string, args: string }>()
  let inputTokens = 0
  let outputTokens = 0
  let stopReason = 'end_turn'

  for await (const frame of readSseEvents(response.body, options.signal)) {
    let payload: Record<string, unknown>
    try { payload = JSON.parse(frame.data) as Record<string, unknown> } catch { continue }
    const type = typeof payload.type === 'string' ? payload.type : frame.event
    if (type === 'message_start') {
      const msg = payload.message as Record<string, unknown> | undefined
      const u = msg?.usage as Record<string, unknown> | undefined
      if (typeof u?.input_tokens === 'number') inputTokens = u.input_tokens
    } else if (type === 'content_block_start') {
      const index = typeof payload.index === 'number' ? payload.index : 0
      const cb = payload.content_block as Record<string, unknown> | undefined
      if (cb?.type === 'tool_use') {
        const id = brandString<ToolCallId>(String(cb.id ?? `call_${index}`))
        const name = String(cb.name ?? '')
        blocks.set(index, { kind: 'tool-call', text: '', id, name, args: '' })
        yield { type: 'block-start', index, blockType: 'tool-call' }
      } else if (cb?.type === 'thinking') {
        blocks.set(index, { kind: 'reasoning', text: '', args: '' })
        yield { type: 'block-start', index, blockType: 'reasoning' }
      } else {
        blocks.set(index, { kind: 'text', text: '', args: '' })
        yield { type: 'block-start', index, blockType: 'text' }
      }
    } else if (type === 'content_block_delta') {
      const index = typeof payload.index === 'number' ? payload.index : 0
      const delta = payload.delta as Record<string, unknown> | undefined
      const slot = blocks.get(index)
      if (!delta || !slot) continue
      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        slot.text += delta.text
        yield { type: 'text-delta', index, text: delta.text }
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        slot.text += delta.thinking
        yield { type: 'reasoning-delta', index, text: delta.thinking }
      } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && slot.id) {
        slot.args += delta.partial_json
        yield {
          type: 'tool-call-delta', index, id: slot.id,
          ...(slot.name ? { name: slot.name } : {}),
          argumentsDelta: delta.partial_json,
        }
      }
    } else if (type === 'content_block_stop') {
      const index = typeof payload.index === 'number' ? payload.index : 0
      const slot = blocks.get(index)
      if (!slot) continue
      if (slot.kind === 'tool-call' && slot.id) {
        yield { type: 'block-end', index, block: { type: 'tool-call', id: slot.id, name: slot.name ?? '', arguments: slot.args } }
      } else if (slot.kind === 'reasoning') {
        yield { type: 'block-end', index, block: { type: 'reasoning', text: slot.text } }
      } else {
        yield { type: 'block-end', index, block: { type: 'text', text: slot.text } }
      }
    } else if (type === 'message_delta') {
      const delta = payload.delta as Record<string, unknown> | undefined
      if (typeof delta?.stop_reason === 'string') stopReason = delta.stop_reason
      const u = payload.usage as Record<string, unknown> | undefined
      if (typeof u?.output_tokens === 'number') outputTokens = u.output_tokens
    }
  }
  if (inputTokens > 0 || outputTokens > 0) {
    yield { type: 'usage', usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } }
  }
  const finish: FinishReason = stopReason === 'tool_use' ? { kind: 'tool-calls' } : stopReason === 'max_tokens' ? { kind: 'max-tokens' } : { kind: 'stop' }
  yield { type: 'finish', reason: finish }
}

export async function* streamGeminiGenerateContent(
  route: WireRoute,
  apiKey: string | null,
  options: GenerateOptions,
): AsyncIterable<StreamChunk> {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...attributionHeaders() }
  if (apiKey) headers['x-goog-api-key'] = apiKey
  const systemText = extractSystemText(options)
  const contents: Record<string, unknown>[] = []
  for (const message of options.messages) {
    if (message.role === 'system' || message.role === 'developer') continue
    if (message.role === 'user') {
      const text = joinTextBlocks(message.content)
      if (text) contents.push({ role: 'user', parts: [{ text }] })
    } else if (message.role === 'assistant') {
      const parts: Record<string, unknown>[] = []
      for (const block of message.content as readonly ContentBlock[]) {
        if (block.type === 'text' && block.text) parts.push({ text: block.text })
        else if (block.type === 'tool-call') {
          let args: unknown = {}
          try { args = JSON.parse(block.arguments || '{}') } catch { args = {} }
          parts.push({ functionCall: { name: block.name, args } })
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts })
    } else if (message.role === 'tool') {
      contents.push({
        role: 'user',
        parts: [{ functionResponse: { name: String(message.source.callId), response: { result: joinTextBlocks(message.content) } } }],
      })
    }
  }
  const generationConfig: Record<string, unknown> = {
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.maxTokens !== undefined ? { maxOutputTokens: options.maxTokens } : {}),
    ...(options.stop && options.stop.length > 0 ? { stopSequences: options.stop } : {}),
  }
  if (options.reasoningEffort !== undefined) {
    const effort = String(options.reasoningEffort).trim().toLowerCase()
    if (effort === 'off') {
      generationConfig.thinkingConfig = { thinkingBudget: 0 }
    } else if (effort in GEMINI_THINKING_BUDGETS) {
      generationConfig.thinkingConfig = { thinkingBudget: GEMINI_THINKING_BUDGETS[effort]!, includeThoughts: true }
    }
  }
  const body: Record<string, unknown> = {
    contents,
    ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
    generationConfig,
  }
  if (options.tools && options.tools.length > 0) {
    body.tools = [{ functionDeclarations: options.tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters })) }]
  }

  const endpoint = `${trimSlash(route.baseURL)}/models/${encodeURIComponent(options.model)}:streamGenerateContent?alt=sse`
  const response = await fetch(endpoint, {
    method: 'POST', headers, body: JSON.stringify(body),
    ...(options.signal ? { signal: options.signal } : {}),
  })
  if (!response.ok || response.body === null) {
    const detail = await readErrorSummary(response, apiKey)
    const code = response.status === 401 ? 'INVALID_CREDENTIAL' : response.status === 429 ? 'RATE_LIMIT' : 'SERVER'
    throw new LlmError(`Provider "${route.providerId}" failed (${response.status}): ${detail}`, code, { status: response.status })
  }

  let nextIdx = 0
  let reasoningIdx: number | null = null
  let reasoningAcc = ''
  let textIdx: number | null = null
  let textAcc = ''
  let hadToolCalls = false
  let usage: TokenUsage | undefined
  let finishReason: string | undefined

  for await (const frame of readSseEvents(response.body, options.signal)) {
    let payload: Record<string, unknown>
    try { payload = JSON.parse(frame.data) as Record<string, unknown> } catch { continue }
    const u = payload.usageMetadata as Record<string, unknown> | undefined
    if (u && typeof u.promptTokenCount === 'number' && typeof u.candidatesTokenCount === 'number') {
      usage = {
        inputTokens: u.promptTokenCount,
        outputTokens: u.candidatesTokenCount,
        ...(typeof u.totalTokenCount === 'number' ? { totalTokens: u.totalTokenCount } : {}),
      }
    }
    const candidates = payload.candidates as Array<Record<string, unknown>> | undefined
    const candidate = candidates?.[0]
    if (!candidate) continue
    if (typeof candidate.finishReason === 'string') finishReason = candidate.finishReason
    const content = candidate.content as Record<string, unknown> | undefined
    const parts = content?.parts as Array<Record<string, unknown>> | undefined
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      if (typeof part.text === 'string' && part.text.length > 0) {
        if (part.thought === true) {
          if (textIdx !== null) {
            yield { type: 'block-end', index: textIdx, block: { type: 'text', text: textAcc } }
            textIdx = null
            textAcc = ''
          }
          if (reasoningIdx === null) {
            reasoningIdx = nextIdx++
            yield { type: 'block-start', index: reasoningIdx, blockType: 'reasoning' }
          }
          reasoningAcc += part.text
          yield { type: 'reasoning-delta', index: reasoningIdx, text: part.text }
        } else {
          if (reasoningIdx !== null) {
            yield { type: 'block-end', index: reasoningIdx, block: { type: 'reasoning', text: reasoningAcc } }
            reasoningIdx = null
            reasoningAcc = ''
          }
          if (textIdx === null) {
            textIdx = nextIdx++
            yield { type: 'block-start', index: textIdx, blockType: 'text' }
          }
          textAcc += part.text
          yield { type: 'text-delta', index: textIdx, text: part.text }
        }
      }
      const fc = part.functionCall as Record<string, unknown> | undefined
      if (fc && typeof fc.name === 'string') {
        if (reasoningIdx !== null) {
          yield { type: 'block-end', index: reasoningIdx, block: { type: 'reasoning', text: reasoningAcc } }
          reasoningIdx = null
          reasoningAcc = ''
        }
        if (textIdx !== null) {
          yield { type: 'block-end', index: textIdx, block: { type: 'text', text: textAcc } }
          textIdx = null
          textAcc = ''
        }
        hadToolCalls = true
        const idx = nextIdx++
        const id = brandString<ToolCallId>(`gemini_call_${idx}`)
        const args = JSON.stringify(fc.args ?? {})
        yield { type: 'block-start', index: idx, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: idx, id, name: fc.name, argumentsDelta: args }
        yield { type: 'block-end', index: idx, block: { type: 'tool-call', id, name: fc.name, arguments: args } }
      }
    }
  }
  if (reasoningIdx !== null) yield { type: 'block-end', index: reasoningIdx, block: { type: 'reasoning', text: reasoningAcc } }
  if (textIdx !== null) yield { type: 'block-end', index: textIdx, block: { type: 'text', text: textAcc } }
  if (usage) yield { type: 'usage', usage }
  const finish: FinishReason = hadToolCalls ? { kind: 'tool-calls' } : finishReason === 'MAX_TOKENS' ? { kind: 'max-tokens' } : { kind: 'stop' }
  yield { type: 'finish', reason: finish }
}
