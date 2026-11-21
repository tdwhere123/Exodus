import { brandString } from '@deepseek-ai/dsh-brand'
import {
  LlmAdapter,
  LlmError,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type ReasoningEffortId,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import {
  inferModelReasoningProfile,
  type ModelProviderProtocol,
  type ModelRouteModelSpec,
} from '@exodus/protocol'
import { streamRouteResponse, type WireRoute } from './configurable-llm-wire.ts'

export type ActiveConfigurableRoute = {
  readonly providerId: string
  readonly protocol: ModelProviderProtocol
  readonly baseURL: string | null
  readonly displayName: string
  readonly credentialRef: string | null
  readonly keylessAllowed: boolean
  readonly models: readonly ModelRouteModelSpec[]
}

export type ResolvedRouteCredential = {
  readonly token: string | null
  readonly isAccountToken: boolean
}

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

export function withInferredReasoning(
  spec: ModelRouteModelSpec,
  protocol: ModelProviderProtocol | null,
): ModelRouteModelSpec {
  if (spec.efforts.length > 0 || spec.defaultEffort !== null) return spec
  const inferred = inferModelReasoningProfile(spec.id, protocol)
  if (inferred.efforts.length === 0 && inferred.defaultEffort === null) return spec
  return { ...spec, efforts: [...inferred.efforts], defaultEffort: inferred.defaultEffort }
}

export class ConfigurableLlmAdapter extends LlmAdapter {
  private routes = new Map<string, ActiveConfigurableRoute>()

  constructor(
    private readonly resolveAuth: (route: ActiveConfigurableRoute) => Promise<{
      readonly baseURL: string | null
      readonly credential: ResolvedRouteCredential
    }>,
    private readonly onRejectedAccountToken?: (token: string) => Promise<void>,
  ) {
    super()
  }

  setRoutes(next: readonly ActiveConfigurableRoute[]): void {
    this.routes = new Map(next.map(route => [route.providerId, route]))
  }

  override providerInfo(provider: string): LlmProviderInfo {
    const route = this.routes.get(provider)
    if (route === undefined) throw new LlmError(`unknown provider "${provider}"`, 'NO_ADAPTER')
    return { id: route.providerId, name: route.displayName }
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const route = this.routes.get(provider)
    if (route === undefined) return Promise.resolve([])
    return Promise.resolve(route.models.map(model => ({
      provider,
      id: model.id,
      name: model.name,
      inputModalities: ['text'] as const,
    })))
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const route = this.routes.get(provider)
    const spec = route?.models.find(item => item.id === model)
    const inferred = spec !== undefined && (spec.efforts.length > 0 || spec.defaultEffort !== null)
      ? { efforts: spec.efforts, defaultEffort: spec.defaultEffort }
      : inferModelReasoningProfile(model, route?.protocol ?? null)
    return Promise.resolve({
      provider,
      id: model,
      name: spec?.name ?? model,
      inputModalities: ['text'],
      ...(spec?.contextWindow ? { context: { contextWindow: spec.contextWindow } } : {}),
      ...(inferred.efforts.length > 0 ? {
        reasoning: {
          efforts: inferred.efforts.map(id => ({ id: brandString<ReasoningEffortId>(id), name: id })),
          ...(inferred.defaultEffort ? { defaultEffort: brandString<ReasoningEffortId>(inferred.defaultEffort) } : {}),
        },
      } : {}),
    })
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const route = this.routes.get(options.provider)
    if (route === undefined) {
      throw new LlmError(`provider "${options.provider}" is not active`, 'NO_ADAPTER')
    }
    const { baseURL, credential } = await this.resolveAuth(route)
    if (!credential.token && !route.keylessAllowed) {
      throw new LlmError(
        `API key for provider "${route.providerId}" (${route.credentialRef ?? 'unset'}) is not configured`,
        'MISSING_CREDENTIAL',
      )
    }
    if (!baseURL) {
      throw new LlmError(
        `Base URL for provider "${route.providerId}" is not configured`,
        'INVALID_REQUEST',
      )
    }
    const wire: WireRoute = { providerId: route.providerId, protocol: route.protocol, baseURL }
    try {
      yield* streamRouteResponse(wire, credential.token, options)
    } catch (error) {
      if (
        credential.isAccountToken
        && credential.token
        && error instanceof LlmError
        && error.code === 'INVALID_CREDENTIAL'
      ) {
        await this.onRejectedAccountToken?.(credential.token)
      }
      throw error
    }
  }
}
