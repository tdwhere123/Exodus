import {
  BUILTIN_MODEL_PROVIDER_TEMPLATES,
  type DeepSeekAccountStateView,
  type ModelConnectionsSurfacePort,
  type ModelProviderConnectionView,
  type SurfaceResult,
} from '@exodus/protocol'

function maskPreview(secret: string): string {
  const trimmed = secret.trim()
  if (trimmed.length <= 6) return '••••••'
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`
}

function ok<T>(value: T): Promise<SurfaceResult<T>> {
  return Promise.resolve({ status: 'ok', dataSource: 'mock_unwired', value })
}

function denied<T>(reason: string): Promise<SurfaceResult<T>> {
  return Promise.resolve({ status: 'denied', dataSource: 'mock_unwired', reason })
}

export function createMockModelConnectionsSurface(): ModelConnectionsSurfacePort {
  const state = new Map<string, ModelProviderConnectionView>()
  const builtinIds = new Set(BUILTIN_MODEL_PROVIDER_TEMPLATES.map(t => t.providerId))

  for (const tpl of BUILTIN_MODEL_PROVIDER_TEMPLATES) {
    const preconfigured = tpl.providerId === 'deepseek'
    state.set(tpl.providerId, {
      providerId: tpl.providerId,
      displayName: tpl.displayName,
      protocol: tpl.protocol,
      baseURL: tpl.baseURL,
      credential: {
        ref: tpl.credentialRef,
        configured: preconfigured,
        source: preconfigured ? 'file' : null,
        writable: true,
        masked: preconfigured ? 'sk-••••89ab' : null,
      },
      keylessAllowed: tpl.keylessAllowed,
      enabled: true,
      isCustom: false,
      managedByExodus: true,
      registered: preconfigured,
      models: tpl.models,
      configError: null,
      updatedAt: preconfigured ? Date.now() - 3600_000 : null,
    })
  }

  let accountState: DeepSeekAccountStateView = {
    available: true,
    signedIn: false,
    signingIn: false,
    attemptId: null,
    signInUrl: null,
    userName: null,
    contact: null,
    avatarUrl: null,
    balanceText: null,
    error: null,
  }

  return {
    dataSource: 'mock_unwired',

    listConnections() {
      return ok([...state.values()])
    },

    setApiKey({ providerId, apiKey }) {
      const current = state.get(providerId)
      if (!current) return denied(`未找到服务商 ${providerId}`)
      const trimmed = apiKey.trim()
      if (!trimmed) return denied('API Key 不能为空')
      const ref = current.credential.ref ?? `EXODUS_CUSTOM_${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
      const next: ModelProviderConnectionView = {
        ...current,
        credential: { ref, configured: true, source: 'file', writable: true, masked: maskPreview(trimmed) },
        registered: current.enabled,
        updatedAt: Date.now(),
      }
      state.set(providerId, next)
      return ok(next)
    },

    clearApiKey({ providerId }) {
      const current = state.get(providerId)
      if (!current) return denied(`未找到服务商 ${providerId}`)
      const next: ModelProviderConnectionView = {
        ...current,
        credential: { ...current.credential, configured: false, source: null, masked: null },
        registered: current.enabled && current.keylessAllowed,
        updatedAt: Date.now(),
      }
      state.set(providerId, next)
      return ok(next)
    },

    saveRoute(request) {
      const existing = state.get(request.providerId)
      const isCustom = !builtinIds.has(request.providerId)
      const configured = existing?.credential.ref === request.credentialRef ? (existing?.credential.configured ?? false) : false
      const next: ModelProviderConnectionView = {
        providerId: request.providerId,
        displayName: request.displayName.trim(),
        protocol: request.protocol,
        baseURL: request.baseURL.trim().replace(/\/+$/, ''),
        credential: {
          ref: request.credentialRef,
          configured,
          source: configured ? (existing?.credential.source ?? 'file') : null,
          writable: true,
          masked: configured ? (existing?.credential.masked ?? 'sk-••••mock') : null,
        },
        keylessAllowed: request.keylessAllowed,
        enabled: request.enabled,
        isCustom,
        managedByExodus: true,
        registered: request.enabled && (request.keylessAllowed || configured),
        models: request.models,
        configError: null,
        updatedAt: Date.now(),
      }
      state.set(request.providerId, next)
      return ok(next)
    },

    deleteCustomRoute({ providerId }) {
      if (builtinIds.has(providerId)) return denied('内置服务商不可删除')
      return ok({ deleted: state.delete(providerId) })
    },

    testConnection({ providerId }) {
      const current = state.get(providerId)
      if (!current) return denied(`未找到服务商 ${providerId}`)
      if (!current.keylessAllowed && !current.credential.configured) {
        return ok({
          ok: false,
          latencyMs: 0,
          discoveredModels: [],
          message: '尚未配置 API Key，请先保存密钥后再测试连接。',
        })
      }
      const discovered = current.models.length > 0
        ? [...current.models.map(m => m.id), `${providerId}-preview-latest`]
        : [`${providerId}-chat`, `${providerId}-reasoner`]
      return ok({
        ok: true,
        latencyMs: 38,
        discoveredModels: discovered,
        message: `预览连接成功，发现 ${discovered.length} 个模型`,
      })
    },

    importCredentialFile({ providerId, filePath }) {
      const current = state.get(providerId)
      if (!current) return denied(`未找到服务商 ${providerId}`)
      if (!filePath.trim().startsWith('/')) return denied('凭据文件路径必须为绝对路径')
      const ref = current.credential.ref ?? `EXODUS_CUSTOM_${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
      const next: ModelProviderConnectionView = {
        ...current,
        credential: { ref, configured: true, source: 'file', writable: true, masked: 'sk-••••file' },
        registered: current.enabled,
        updatedAt: Date.now(),
      }
      state.set(providerId, next)
      return ok(next)
    },

    getAccountState() {
      return ok(accountState)
    },

    startAccountSignIn({ callbackOrigin }) {
      const attemptId = `mock-oauth-${Date.now()}`
      accountState = {
        available: true,
        signedIn: false,
        signingIn: true,
        attemptId,
        signInUrl: `${callbackOrigin.replace(/\/+$/, '')}/#mock-deepseek-signin=${attemptId}`,
        userName: null,
        contact: null,
        avatarUrl: null,
        balanceText: null,
        error: null,
      }
      return ok(accountState)
    },

    cancelAccountSignIn({ attemptId }) {
      if (accountState.attemptId === attemptId) {
        accountState = {
          ...accountState,
          signingIn: false,
          attemptId: null,
          signInUrl: null,
        }
      }
      return ok(accountState)
    },

    signOutAccount() {
      accountState = {
        available: true,
        signedIn: false,
        signingIn: false,
        attemptId: null,
        signInUrl: null,
        userName: null,
        contact: null,
        avatarUrl: null,
        balanceText: null,
        error: null,
      }
      return ok(accountState)
    },
  }
}
