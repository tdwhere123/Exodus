import type { DataSource } from './data-source.ts'
import type { SurfaceResult } from './surface-result.ts'
import {
  booleanCheck, list, nonEmptyString, nonNegInt, nullable, oneOf, posInt, shape, textString, typedParser,
  type Check,
} from './validation.ts'

export const MODEL_PROVIDER_PROTOCOLS = ['openai_compatible', 'anthropic_messages', 'gemini'] as const
export type ModelProviderProtocol = (typeof MODEL_PROVIDER_PROTOCOLS)[number]

export const MODEL_CONNECTION_METHODS = [
  'listConnections',
  'setApiKey',
  'clearApiKey',
  'saveRoute',
  'deleteCustomRoute',
  'testConnection',
] as const
export type ModelConnectionMethod = (typeof MODEL_CONNECTION_METHODS)[number]

export type ModelRouteModelSpec = {
  readonly id: string
  readonly name: string
  readonly contextWindow: number | null
  readonly efforts: readonly string[]
  readonly defaultEffort: string | null
}

export type ModelProviderCredentialView = {
  readonly ref: string | null
  readonly configured: boolean
  readonly source: string | null
  readonly writable: boolean
  readonly masked: string | null
}

export type ModelProviderConnectionView = {
  readonly providerId: string
  readonly displayName: string
  readonly protocol: ModelProviderProtocol | null
  readonly baseURL: string | null
  readonly credential: ModelProviderCredentialView
  readonly keylessAllowed: boolean
  readonly enabled: boolean
  readonly isCustom: boolean
  readonly managedByExodus: boolean
  readonly registered: boolean
  readonly models: readonly ModelRouteModelSpec[]
  readonly configError: string | null
  readonly updatedAt: number | null
}

export type BuiltinModelProviderTemplate = {
  readonly providerId: string
  readonly displayName: string
  readonly protocol: ModelProviderProtocol
  readonly baseURL: string
  readonly credentialRef: string
  readonly keylessAllowed: boolean
  readonly models: readonly ModelRouteModelSpec[]
}

export type CustomGatewayPreset = {
  readonly presetId: string
  readonly label: string
  readonly providerId: string
  readonly displayName: string
  readonly protocol: ModelProviderProtocol
  readonly baseURL: string
  readonly credentialRef: string | null
  readonly keylessAllowed: boolean
  readonly models: readonly ModelRouteModelSpec[]
}

export type SetModelApiKeyRequest = {
  readonly providerId: string
  readonly apiKey: string
}

export type ClearModelApiKeyRequest = {
  readonly providerId: string
}

export type SaveModelRouteRequest = {
  readonly providerId: string
  readonly displayName: string
  readonly protocol: ModelProviderProtocol
  readonly baseURL: string
  readonly credentialRef: string | null
  readonly keylessAllowed: boolean
  readonly enabled: boolean
  readonly models: readonly ModelRouteModelSpec[]
}

export type DeleteCustomModelRouteRequest = {
  readonly providerId: string
}

export type DeleteCustomModelRouteResult = {
  readonly deleted: boolean
}

export type TestModelConnectionRequest = {
  readonly providerId: string
}

export type TestModelConnectionResult = {
  readonly ok: boolean
  readonly latencyMs: number
  readonly discoveredModels: readonly string[]
  readonly message: string
}

export type ModelConnectionRequests = {
  readonly listConnections: Record<string, never>
  readonly setApiKey: SetModelApiKeyRequest
  readonly clearApiKey: ClearModelApiKeyRequest
  readonly saveRoute: SaveModelRouteRequest
  readonly deleteCustomRoute: DeleteCustomModelRouteRequest
  readonly testConnection: TestModelConnectionRequest
}

export type ModelConnectionResults = {
  readonly listConnections: readonly ModelProviderConnectionView[]
  readonly setApiKey: ModelProviderConnectionView
  readonly clearApiKey: ModelProviderConnectionView
  readonly saveRoute: ModelProviderConnectionView
  readonly deleteCustomRoute: DeleteCustomModelRouteResult
  readonly testConnection: TestModelConnectionResult
}

export type ModelConnectionsSurfacePort = {
  readonly dataSource: DataSource
  listConnections(): Promise<SurfaceResult<readonly ModelProviderConnectionView[]>>
  setApiKey(request: SetModelApiKeyRequest): Promise<SurfaceResult<ModelProviderConnectionView>>
  clearApiKey(request: ClearModelApiKeyRequest): Promise<SurfaceResult<ModelProviderConnectionView>>
  saveRoute(request: SaveModelRouteRequest): Promise<SurfaceResult<ModelProviderConnectionView>>
  deleteCustomRoute(request: DeleteCustomModelRouteRequest): Promise<SurfaceResult<DeleteCustomModelRouteResult>>
  testConnection(request: TestModelConnectionRequest): Promise<SurfaceResult<TestModelConnectionResult>>
}

export const BUILTIN_MODEL_PROVIDER_TEMPLATES: readonly BuiltinModelProviderTemplate[] = [
  {
    providerId: 'deepseek',
    displayName: 'DeepSeek',
    protocol: 'openai_compatible',
    baseURL: 'https://api.deepseek.com/v1',
    credentialRef: 'DEEPSEEK_API_KEY',
    keylessAllowed: false,
    models: [
      { id: 'deepseek-chat', name: 'DeepSeek Chat', contextWindow: 128_000, efforts: [], defaultEffort: null },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', contextWindow: 128_000, efforts: ['medium', 'high'], defaultEffort: 'high' },
    ],
  },
  {
    providerId: 'openai',
    displayName: 'OpenAI',
    protocol: 'openai_compatible',
    baseURL: 'https://api.openai.com/v1',
    credentialRef: 'OPENAI_API_KEY',
    keylessAllowed: false,
    models: [
      { id: 'gpt-4.1', name: 'GPT-4.1', contextWindow: 1_000_000, efforts: [], defaultEffort: null },
      { id: 'gpt-4o', name: 'GPT-4o', contextWindow: 128_000, efforts: [], defaultEffort: null },
      { id: 'o4-mini', name: 'o4-mini', contextWindow: 200_000, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    ],
  },
  {
    providerId: 'anthropic',
    displayName: 'Anthropic',
    protocol: 'anthropic_messages',
    baseURL: 'https://api.anthropic.com',
    credentialRef: 'ANTHROPIC_API_KEY',
    keylessAllowed: false,
    models: [
      { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4', contextWindow: 200_000, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
      { id: 'claude-3-7-sonnet-20250219', name: 'Claude 3.7 Sonnet', contextWindow: 200_000, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    ],
  },
  {
    providerId: 'gemini',
    displayName: 'Google Gemini',
    protocol: 'gemini',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta',
    credentialRef: 'GEMINI_API_KEY',
    keylessAllowed: false,
    models: [
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', contextWindow: 1_000_000, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', contextWindow: 1_000_000, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    ],
  },
  {
    providerId: 'openrouter',
    displayName: 'OpenRouter',
    protocol: 'openai_compatible',
    baseURL: 'https://openrouter.ai/api/v1',
    credentialRef: 'OPENROUTER_API_KEY',
    keylessAllowed: false,
    models: [
      { id: 'deepseek/deepseek-chat-v3-0324', name: 'DeepSeek V3 (OpenRouter)', contextWindow: 128_000, efforts: [], defaultEffort: null },
      { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4 (OpenRouter)', contextWindow: 200_000, efforts: [], defaultEffort: null },
    ],
  },
] as const

export const CUSTOM_GATEWAY_PRESETS: readonly CustomGatewayPreset[] = [
  {
    presetId: 'ollama',
    label: 'Ollama（本地免密）',
    providerId: 'ollama',
    displayName: 'Ollama Local',
    protocol: 'openai_compatible',
    baseURL: 'http://127.0.0.1:11434/v1',
    credentialRef: null,
    keylessAllowed: true,
    models: [{ id: 'qwen2.5:14b', name: 'Qwen 2.5 14B', contextWindow: 32_768, efforts: [], defaultEffort: null }],
  },
  {
    presetId: 'vllm',
    label: 'vLLM 本地服务',
    providerId: 'vllm-local',
    displayName: 'vLLM Gateway',
    protocol: 'openai_compatible',
    baseURL: 'http://127.0.0.1:8000/v1',
    credentialRef: 'VLLM_API_KEY',
    keylessAllowed: true,
    models: [],
  },
  {
    presetId: 'siliconflow',
    label: 'SiliconFlow',
    providerId: 'siliconflow',
    displayName: 'SiliconFlow',
    protocol: 'openai_compatible',
    baseURL: 'https://api.siliconflow.cn/v1',
    credentialRef: 'SILICONFLOW_API_KEY',
    keylessAllowed: false,
    models: [{ id: 'deepseek-ai/DeepSeek-V3', name: 'DeepSeek V3', contextWindow: 128_000, efforts: [], defaultEffort: null }],
  },
  {
    presetId: 'oneapi',
    label: 'OneAPI / NewAPI',
    providerId: 'oneapi',
    displayName: 'OneAPI Gateway',
    protocol: 'openai_compatible',
    baseURL: 'http://127.0.0.1:3000/v1',
    credentialRef: 'ONEAPI_API_KEY',
    keylessAllowed: false,
    models: [],
  },
] as const

const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

export const parseModelProviderProtocol = oneOf(MODEL_PROVIDER_PROTOCOLS, 'model provider protocol')

const providerIdCheck: Check = value => {
  if (typeof value !== 'string' || !PROVIDER_ID_PATTERN.test(value)) {
    throw new Error('providerId must match /^[a-z0-9][a-z0-9._-]{0,63}$/')
  }
}

const credentialRefCheck: Check = value => {
  if (typeof value !== 'string' || !CREDENTIAL_REF_PATTERN.test(value)) {
    throw new Error('credentialRef must be a POSIX environment variable identifier')
  }
}

const httpBaseUrlCheck: Check = value => {
  nonEmptyString(value)
  let parsed: URL
  try {
    parsed = new URL(value as string)
  } catch {
    throw new Error('baseURL must be a valid http(s) URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('baseURL must use http or https protocol')
  }
}

export const parseModelRouteModelSpec = typedParser<ModelRouteModelSpec>(shape({
  id: nonEmptyString,
  name: nonEmptyString,
  contextWindow: nullable(posInt),
  efforts: list(nonEmptyString),
  defaultEffort: nullable(nonEmptyString),
}), spec => {
  if (new Set(spec.efforts).size !== spec.efforts.length) {
    throw new Error('duplicate effort id in model spec')
  }
  if (spec.defaultEffort !== null && spec.efforts.length > 0 && !spec.efforts.includes(spec.defaultEffort)) {
    throw new Error('defaultEffort must be listed in efforts')
  }
})

export const parseModelProviderCredentialView = typedParser<ModelProviderCredentialView>(shape({
  ref: nullable(credentialRefCheck),
  configured: booleanCheck,
  source: nullable(nonEmptyString),
  writable: booleanCheck,
  masked: nullable(nonEmptyString),
}))

export const parseModelProviderConnectionView = typedParser<ModelProviderConnectionView>(shape({
  providerId: providerIdCheck,
  displayName: nonEmptyString,
  protocol: nullable(parseModelProviderProtocol),
  baseURL: nullable(httpBaseUrlCheck),
  credential: parseModelProviderCredentialView,
  keylessAllowed: booleanCheck,
  enabled: booleanCheck,
  isCustom: booleanCheck,
  managedByExodus: booleanCheck,
  registered: booleanCheck,
  models: list(parseModelRouteModelSpec),
  configError: nullable(nonEmptyString),
  updatedAt: nullable(nonNegInt),
}))

export const parseSetModelApiKeyRequest = typedParser<SetModelApiKeyRequest>(shape({
  providerId: providerIdCheck,
  apiKey: nonEmptyString,
}))

export const parseClearModelApiKeyRequest = typedParser<ClearModelApiKeyRequest>(shape({
  providerId: providerIdCheck,
}))

export const parseSaveModelRouteRequest = typedParser<SaveModelRouteRequest>(shape({
  providerId: providerIdCheck,
  displayName: nonEmptyString,
  protocol: parseModelProviderProtocol,
  baseURL: httpBaseUrlCheck,
  credentialRef: nullable(credentialRefCheck),
  keylessAllowed: booleanCheck,
  enabled: booleanCheck,
  models: list(parseModelRouteModelSpec),
}), route => {
  const ids = new Set<string>()
  for (const model of route.models) {
    if (ids.has(model.id)) throw new Error(`duplicate model id "${model.id}"`)
    ids.add(model.id)
  }
  if (!route.keylessAllowed && route.credentialRef === null) {
    throw new Error('credentialRef is required unless keylessAllowed is true')
  }
})

export const parseDeleteCustomModelRouteRequest = typedParser<DeleteCustomModelRouteRequest>(shape({
  providerId: providerIdCheck,
}))

export const parseDeleteCustomModelRouteResult = typedParser<DeleteCustomModelRouteResult>(shape({
  deleted: booleanCheck,
}))

export const parseTestModelConnectionRequest = typedParser<TestModelConnectionRequest>(shape({
  providerId: providerIdCheck,
}))

export const parseTestModelConnectionResult = typedParser<TestModelConnectionResult>(shape({
  ok: booleanCheck,
  latencyMs: nonNegInt,
  discoveredModels: list(nonEmptyString),
  message: textString,
}))

const requestValidators: { readonly [K in ModelConnectionMethod]: (value: unknown) => ModelConnectionRequests[K] } = {
  listConnections: typedParser<Record<string, never>>(shape({})),
  setApiKey: parseSetModelApiKeyRequest,
  clearApiKey: parseClearModelApiKeyRequest,
  saveRoute: parseSaveModelRouteRequest,
  deleteCustomRoute: parseDeleteCustomModelRouteRequest,
  testConnection: parseTestModelConnectionRequest,
}

const resultValidators: { readonly [K in ModelConnectionMethod]: (value: unknown) => ModelConnectionResults[K] } = {
  listConnections: typedParser<readonly ModelProviderConnectionView[]>(list(parseModelProviderConnectionView)),
  setApiKey: parseModelProviderConnectionView,
  clearApiKey: parseModelProviderConnectionView,
  saveRoute: parseModelProviderConnectionView,
  deleteCustomRoute: parseDeleteCustomModelRouteResult,
  testConnection: parseTestModelConnectionResult,
}

export function parseModelConnectionRequest<K extends ModelConnectionMethod>(
  method: K,
  value: unknown,
): ModelConnectionRequests[K] {
  return requestValidators[method](value)
}

export function parseModelConnectionResult<K extends ModelConnectionMethod>(
  method: K,
  value: unknown,
): ModelConnectionResults[K] {
  return resultValidators[method](value)
}
