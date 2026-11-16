import { LlmAdapter, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'

export const FAKE_PROVIDER = 'exodus-fake'
export const FAKE_MODEL = 'fake-model'
export const FAKE_REPLY = 'exodus-native-chain-ok'

export class FakeLlmAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  override providerInfo(provider: string) {
    if (provider !== FAKE_PROVIDER) throw new Error(`unknown provider ${provider}`)
    return { id: FAKE_PROVIDER, name: 'Exodus fake provider' }
  }

  override listModels(provider: string) {
    return Promise.resolve(provider === FAKE_PROVIDER
      ? [{ provider: FAKE_PROVIDER, id: FAKE_MODEL, name: 'Fake model', inputModalities: ['text'] as const }]
      : [])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      inputModalities: ['text'],
      context: { contextWindow: 1024 },
    })
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (options.signal?.aborted) throw new Error('aborted')
    const text = FAKE_REPLY
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: text.length } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export const name = 'exodus-fake-llm'
export const inject = ['llm']

export function apply(ctx: Context, adapter = new FakeLlmAdapter()) {
  ctx.llm.registerAdapter([FAKE_PROVIDER], adapter)
  return adapter
}
