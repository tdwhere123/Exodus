import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { credentialRef, isCredentialRefName, type CredentialInfo } from '@deepseek-ai/dsh-credentials'
import {
  LlmAdapter,
  LlmError,
  type AdapterRegistrationHandle,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type ReasoningEffortId,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import {
  BUILTIN_MODEL_PROVIDER_TEMPLATES,
  type ClearModelApiKeyRequest,
  type DeleteCustomModelRouteRequest,
  type DeleteCustomModelRouteResult,
  type ModelEntry,
  type ModelProviderConnectionView,
  type ModelProviderCredentialView,
  type ModelProviderProtocol,
  type ModelRouteModelSpec,
  type SaveModelRouteRequest,
  type SetModelApiKeyRequest,
  type TestModelConnectionRequest,
  type TestModelConnectionResult,
} from '@exodus/protocol'
import { probeProviderModels, streamRouteResponse, type WireRoute } from './configurable-llm-wire.ts'
import { denied, invalid, notFound } from './errors.ts'
import { listBots } from './identity.ts'
import {
  deleteStoredModelRoute,
  getStoredModelRoute,
  listStoredModelRoutes,
  upsertStoredModelRoute,
  type StoredModelRoute,
} from './model-connections-schema.ts'
import type { NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

export type ActiveConfigurableRoute = {
  readonly providerId: string
  readonly protocol: ModelProviderProtocol
  readonly baseURL: string | null
  readonly displayName: string
  readonly credentialRef: string | null
  readonly keylessAllowed: boolean
  readonly models: readonly ModelRouteModelSpec[]
}

const BUILTIN_TEMPLATE_MAP = new Map(
  BUILTIN_MODEL_PROVIDER_TEMPLATES.map(template => [template.providerId, template] as const),
)

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function resolveEffectiveBaseUrl(route: { readonly providerId: string, readonly baseURL: string | null }): string | null {
  if (route.baseURL && route.baseURL.trim().length > 0) return normalizeBaseUrl(route.baseURL)
  const envName = `${route.providerId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_BASE_URL`
  const fromEnv = process.env[envName]
  return fromEnv && fromEnv.trim().length > 0 ? normalizeBaseUrl(fromEnv) : null
}

function defaultCredentialRefForCustom(providerId: string): string {
  const token = providerId.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  const candidate = `EXODUS_CUSTOM_${token || 'PROVIDER'}_API_KEY`
  return isCredentialRefName(candidate) ? candidate : 'EXODUS_CUSTOM_API_KEY'
}

export class ConfigurableLlmAdapter extends LlmAdapter {
  private routes = new Map<string, ActiveConfigurableRoute>()

  constructor(private readonly resolveKey: (ref: string) => Promise<string | null>) {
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
    const efforts = spec?.efforts ?? []
    return Promise.resolve({
      provider,
      id: model,
      name: spec?.name ?? model,
      inputModalities: ['text'],
      ...(spec?.contextWindow ? { context: { contextWindow: spec.contextWindow } } : {}),
      ...(efforts.length > 0 ? {
        reasoning: {
          efforts: efforts.map(id => ({ id: brandString<ReasoningEffortId>(id), name: id })),
          ...(spec?.defaultEffort ? { defaultEffort: brandString<ReasoningEffortId>(spec.defaultEffort) } : {}),
        },
      } : {}),
    })
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const route = this.routes.get(options.provider)
    if (route === undefined) {
      throw new LlmError(`provider "${options.provider}" is not active`, 'NO_ADAPTER')
    }
    const apiKey = route.credentialRef ? await this.resolveKey(route.credentialRef) : null
    if (!apiKey && !route.keylessAllowed) {
      throw new LlmError(
        `API key for provider "${route.providerId}" (${route.credentialRef ?? 'unset'}) is not configured`,
        'MISSING_CREDENTIAL',
      )
    }
    const baseURL = resolveEffectiveBaseUrl(route)
    if (!baseURL) {
      throw new LlmError(
        `Base URL for provider "${route.providerId}" is not configured`,
        'INVALID_REQUEST',
      )
    }
    const wire: WireRoute = { providerId: route.providerId, protocol: route.protocol, baseURL }
    yield* streamRouteResponse(wire, apiKey, options)
  }
}

export class ModelConnectionsController {
  private readonly adapter: ConfigurableLlmAdapter
  private registration: AdapterRegistrationHandle | undefined
  private ownedProviders = new Set<string>()
  private syncChain: Promise<void> = Promise.resolve()
  private disposed = false
  private readonly stopCredWatch: () => void
  readonly ready: Promise<void>

  constructor(
    private readonly ctx: Context,
    private readonly store: HostStore,
    private readonly native: NativeRuntime,
  ) {
    this.adapter = new ConfigurableLlmAdapter(ref => this.resolveCredentialValue(ref))
    this.stopCredWatch = ctx.on('credentials/reference-updated', () => {
      if (!this.disposed) void this.sync('credential-updated')
    })
    this.ready = this.sync('boot')
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.stopCredWatch()
    await this.syncChain.catch(() => undefined)
    this.registration?.()
    this.registration = undefined
    this.ownedProviders.clear()
  }

  private async resolveCredentialValue(ref: string): Promise<string | null> {
    const creds = this.ctx.get('credentials')
    if (creds === undefined || !isCredentialRefName(ref)) return null
    const resolved = await creds.resolve(credentialRef(ref))
    return resolved?.value ?? null
  }

  private async describeCredential(ref: string | null): Promise<ModelProviderCredentialView> {
    if (ref === null || !isCredentialRefName(ref)) {
      return { ref, configured: false, source: null, writable: Boolean(this.ctx.get('credentials')), masked: null }
    }
    const creds = this.ctx.get('credentials')
    if (creds === undefined) {
      return { ref, configured: false, source: null, writable: false, masked: null }
    }
    const info: CredentialInfo = await creds.describe(credentialRef(ref))
    return {
      ref,
      configured: info.configured,
      source: info.source ?? null,
      writable: info.writable,
      masked: info.masked ?? null,
    }
  }

  private externalProviderIds(): Set<string> {
    const external = new Set<string>()
    for (const provider of this.native.listProviders()) {
      if (!this.ownedProviders.has(provider.id)) external.add(provider.id)
    }
    return external
  }

  private managedRoutes(): StoredModelRoute[] {
    const storedById = new Map(listStoredModelRoutes(this.store).map(route => [route.providerId, route]))
    const result: StoredModelRoute[] = []
    for (const tpl of BUILTIN_MODEL_PROVIDER_TEMPLATES) {
      const saved = storedById.get(tpl.providerId)
      storedById.delete(tpl.providerId)
      if (saved !== undefined) {
        result.push({ ...saved, isCustom: false })
      } else {
        result.push({
          providerId: tpl.providerId,
          displayName: tpl.displayName,
          protocol: tpl.protocol,
          baseURL: tpl.baseURL,
          credentialRef: tpl.credentialRef,
          keylessAllowed: tpl.keylessAllowed,
          enabled: true,
          isCustom: false,
          models: tpl.models,
          updatedAt: 0,
        })
      }
    }
    for (const custom of storedById.values()) result.push(custom)
    return result
  }

  sync(reason: string): Promise<void> {
    const run = async () => {
      if (this.disposed) return
      const external = this.externalProviderIds()
      const routes = this.managedRoutes()
      const active: ActiveConfigurableRoute[] = []
      for (const route of routes) {
        if (external.has(route.providerId) || !route.enabled) continue
        const cred = await this.describeCredential(route.credentialRef)
        if (!route.keylessAllowed && !cred.configured) continue
        active.push({
          providerId: route.providerId,
          displayName: route.displayName,
          protocol: route.protocol,
          baseURL: route.baseURL,
          credentialRef: route.credentialRef,
          keylessAllowed: route.keylessAllowed,
          models: route.models,
        })
      }
      this.adapter.setRoutes(active)
      const activeIds = active.map(route => route.providerId)
      if (this.registration === undefined) {
        if (activeIds.length > 0) {
          this.registration = this.ctx.llm.registerAdapter(activeIds, this.adapter)
        }
      } else {
        this.registration.replace(activeIds)
      }
      this.ownedProviders = new Set(activeIds)
      const catalog = await this.native.listModelCatalog()
      const changedBots = this.reconcileBotReadiness(catalog)
      if (reason !== 'boot' || changedBots > 0) {
        this.store.appendEvent('models/updated', { reason, activeProviders: activeIds })
      }
    }
    this.syncChain = this.syncChain.then(run, run)
    return this.syncChain
  }

  private reconcileBotReadiness(catalog: readonly ModelEntry[]): number {
    const available = new Set(catalog.map(entry => `${entry.providerId}\0${entry.modelId}`))
    const bots = listBots(this.store)
    let updated = 0
    this.store.transact(() => {
      const now = Date.now()
      for (const bot of bots) {
        if (bot.lifecycleState === 'deleted_tombstone') continue
        const hasModel = bot.defaultProviderId !== null && bot.defaultModelId !== null
          && available.has(`${bot.defaultProviderId}\0${bot.defaultModelId}`)
        const nextReadiness = hasModel ? 'ready' : 'model_unavailable'
        if (bot.readinessState === nextReadiness) continue
        this.store.db.prepare(`
          UPDATE bots SET readiness_state = ?, version = version + 1, updated_at = ?
          WHERE bot_id = ?
        `).run(nextReadiness, now, bot.botId)
        this.store.appendEvent('bot/defaults', { botId: bot.botId, readinessState: nextReadiness })
        updated += 1
      }
    })
    return updated
  }

  async listConnections(): Promise<readonly ModelProviderConnectionView[]> {
    await this.ready
    await this.syncChain
    const externalIds = this.externalProviderIds()
    const managed = this.managedRoutes()
    const managedIds = new Set(managed.map(route => route.providerId))
    const catalog = await this.native.listModelCatalog()
    const catalogByProvider = new Map<string, ModelEntry[]>()
    for (const entry of catalog) {
      const list = catalogByProvider.get(entry.providerId)
      if (list) list.push(entry)
      else catalogByProvider.set(entry.providerId, [entry])
    }

    const views: ModelProviderConnectionView[] = []
    for (const provider of this.native.listProviders()) {
      if (this.ownedProviders.has(provider.id) || managedIds.has(provider.id)) continue
      const models = (catalogByProvider.get(provider.id) ?? []).map(entry => ({
        id: entry.modelId,
        name: entry.modelId,
        contextWindow: null,
        efforts: entry.efforts,
        defaultEffort: entry.defaultEffort,
      }))
      views.push({
        providerId: provider.id,
        displayName: provider.name,
        protocol: null,
        baseURL: null,
        credential: { ref: null, configured: true, source: 'native', writable: false, masked: null },
        keylessAllowed: true,
        enabled: true,
        isCustom: false,
        managedByExodus: false,
        registered: true,
        models,
        configError: null,
        updatedAt: null,
      })
    }

    for (const route of managed) {
      const isExternal = externalIds.has(route.providerId)
      const cred = await this.describeCredential(route.credentialRef)
      views.push({
        providerId: route.providerId,
        displayName: route.displayName,
        protocol: route.protocol,
        baseURL: route.baseURL,
        credential: cred,
        keylessAllowed: route.keylessAllowed,
        enabled: route.enabled,
        isCustom: route.isCustom,
        managedByExodus: !isExternal,
        registered: isExternal || this.ownedProviders.has(route.providerId),
        models: route.models,
        configError: null,
        updatedAt: route.updatedAt > 0 ? route.updatedAt : null,
      })
    }
    return views
  }

  private async getViewOrThrow(providerId: string): Promise<ModelProviderConnectionView> {
    const all = await this.listConnections()
    const match = all.find(item => item.providerId === providerId)
    if (match === undefined) throw notFound('model_provider', providerId)
    return match
  }

  async setApiKey(request: SetModelApiKeyRequest): Promise<ModelProviderConnectionView> {
    await this.ready
    const apiKey = request.apiKey.trim()
    if (!apiKey) throw invalid('apiKey must be non-empty')
    const creds = this.ctx.get('credentials')
    if (creds === undefined) throw denied('local credential store is unavailable')
    if (this.externalProviderIds().has(request.providerId)) {
      throw denied(`provider "${request.providerId}" is managed externally by DSH`)
    }
    const route = this.managedRoutes().find(item => item.providerId === request.providerId)
    if (route === undefined) throw notFound('model_provider', request.providerId)
    let ref = route.credentialRef
    if (ref === null) {
      ref = defaultCredentialRefForCustom(route.providerId)
      this.store.transact(() => {
        upsertStoredModelRoute(this.store, { ...route, credentialRef: ref, updatedAt: Date.now() })
      })
    }
    if (!isCredentialRefName(ref)) throw invalid(`invalid credentialRef "${ref}"`)
    await creds.set(credentialRef(ref), apiKey)
    await this.sync('setApiKey')
    return this.getViewOrThrow(request.providerId)
  }

  async clearApiKey(request: ClearModelApiKeyRequest): Promise<ModelProviderConnectionView> {
    await this.ready
    const creds = this.ctx.get('credentials')
    if (creds === undefined) throw denied('local credential store is unavailable')
    if (this.externalProviderIds().has(request.providerId)) {
      throw denied(`provider "${request.providerId}" is managed externally by DSH`)
    }
    const route = this.managedRoutes().find(item => item.providerId === request.providerId)
    if (route === undefined) throw notFound('model_provider', request.providerId)
    if (route.credentialRef && isCredentialRefName(route.credentialRef)) {
      await creds.unset(credentialRef(route.credentialRef))
    }
    await this.sync('clearApiKey')
    return this.getViewOrThrow(request.providerId)
  }

  async saveRoute(request: SaveModelRouteRequest): Promise<ModelProviderConnectionView> {
    await this.ready
    if (this.externalProviderIds().has(request.providerId)) {
      throw denied(`provider "${request.providerId}" is managed externally by DSH`)
    }
    const isCustom = !BUILTIN_TEMPLATE_MAP.has(request.providerId)
    const next: StoredModelRoute = {
      providerId: request.providerId,
      displayName: request.displayName.trim(),
      protocol: request.protocol as ModelProviderProtocol,
      baseURL: normalizeBaseUrl(request.baseURL),
      credentialRef: request.credentialRef,
      keylessAllowed: request.keylessAllowed,
      enabled: request.enabled,
      isCustom,
      models: request.models.map(model => ({
        id: model.id.trim(),
        name: model.name.trim() || model.id.trim(),
        contextWindow: model.contextWindow,
        efforts: [...model.efforts],
        defaultEffort: model.defaultEffort,
      })),
      updatedAt: Date.now(),
    }
    this.store.transact(() => { upsertStoredModelRoute(this.store, next) })
    await this.sync('saveRoute')
    return this.getViewOrThrow(request.providerId)
  }

  async deleteCustomRoute(request: DeleteCustomModelRouteRequest): Promise<DeleteCustomModelRouteResult> {
    await this.ready
    if (BUILTIN_TEMPLATE_MAP.has(request.providerId) || this.externalProviderIds().has(request.providerId)) {
      throw denied(`provider "${request.providerId}" is built-in and cannot be deleted`)
    }
    const existing = getStoredModelRoute(this.store, request.providerId)
    if (existing === null) return { deleted: false }
    const deleted = this.store.transact(() => deleteStoredModelRoute(this.store, request.providerId))
    if (deleted && existing.credentialRef && isCredentialRefName(existing.credentialRef)) {
      const stillUsed = this.managedRoutes().some(other => other.credentialRef === existing.credentialRef)
      if (!stillUsed) await this.ctx.get('credentials')?.unset(credentialRef(existing.credentialRef)).catch(() => undefined)
    }
    await this.sync('deleteCustomRoute')
    return { deleted }
  }

  async testConnection(request: TestModelConnectionRequest): Promise<TestModelConnectionResult> {
    await this.ready
    if (this.externalProviderIds().has(request.providerId)) {
      const models = await this.ctx.llm.listModels(request.providerId)
      return {
        ok: true,
        latencyMs: 0,
        discoveredModels: models.map(m => m.id),
        message: `宿主原生适配器已就绪（${models.length} 个模型）`,
      }
    }
    const route = this.managedRoutes().find(item => item.providerId === request.providerId)
    if (route === undefined) throw notFound('model_provider', request.providerId)
    const apiKey = route.credentialRef ? await this.resolveCredentialValue(route.credentialRef) : null
    if (!apiKey && !route.keylessAllowed) {
      return {
        ok: false,
        latencyMs: 0,
        discoveredModels: [],
        message: `尚未配置凭据 ${route.credentialRef ?? ''}，请先保存 API Key 后再测试连接。`,
      }
    }
    const baseURL = resolveEffectiveBaseUrl(route)
    if (!baseURL) {
      return {
        ok: false,
        latencyMs: 0,
        discoveredModels: [],
        message: '尚未配置接口地址（Base URL），请填写并点击「保存配置」后再测试连接。',
      }
    }
    return probeProviderModels({ providerId: route.providerId, protocol: route.protocol, baseURL }, apiKey)
  }
}
