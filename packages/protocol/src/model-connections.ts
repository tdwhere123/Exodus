import type { DataSource } from './data-source.ts'
import {
  parseCancelAccountSignInRequest, parseDeepSeekAccountStateView, parseStartAccountSignInRequest,
  type CancelAccountSignInRequest, type DeepSeekAccountStateView, type StartAccountSignInRequest,
} from './model-account-types.ts'
import { inferModelReasoningProfile } from './model-reasoning-profile.ts'
import type { SurfaceResult } from './surface-result.ts'
import {
  booleanCheck, list, nonEmptyString, nonNegInt, nullable, oneOf, posInt, shape, textString, typedParser,
  type Check,
} from './validation.ts'

export { MODEL_REASONING_EFFORTS, inferModelReasoningProfile, type ModelReasoningEffort } from './model-reasoning-profile.ts'
export {
  parseCancelAccountSignInRequest, parseDeepSeekAccountStateView, parseStartAccountSignInRequest,
  type CancelAccountSignInRequest, type DeepSeekAccountStateView, type StartAccountSignInRequest,
} from './model-account-types.ts'

export const MODEL_PROVIDER_PROTOCOLS = ['openai_compatible', 'anthropic_messages', 'gemini'] as const
export type ModelProviderProtocol = (typeof MODEL_PROVIDER_PROTOCOLS)[number]

export const MODEL_CONNECTION_METHODS = [
  'listConnections',
  'setApiKey',
  'clearApiKey',
  'saveRoute',
  'deleteCustomRoute',
  'testConnection',
  'importCredentialFile',
  'getAccountState',
  'startAccountSignIn',
  'cancelAccountSignIn',
  'signOutAccount',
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
  readonly baseURL: string | null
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

export type ImportCredentialFileRequest = {
  readonly providerId: string
  readonly filePath: string
}

export type ModelConnectionRequests = {
  readonly listConnections: Record<string, never>
  readonly setApiKey: SetModelApiKeyRequest
  readonly clearApiKey: ClearModelApiKeyRequest
  readonly saveRoute: SaveModelRouteRequest
  readonly deleteCustomRoute: DeleteCustomModelRouteRequest
  readonly testConnection: TestModelConnectionRequest
  readonly importCredentialFile: ImportCredentialFileRequest
  readonly getAccountState: Record<string, never>
  readonly startAccountSignIn: StartAccountSignInRequest
  readonly cancelAccountSignIn: CancelAccountSignInRequest
  readonly signOutAccount: Record<string, never>
}

export type ModelConnectionResults = {
  readonly listConnections: readonly ModelProviderConnectionView[]
  readonly setApiKey: ModelProviderConnectionView
  readonly clearApiKey: ModelProviderConnectionView
  readonly saveRoute: ModelProviderConnectionView
  readonly deleteCustomRoute: DeleteCustomModelRouteResult
  readonly testConnection: TestModelConnectionResult
  readonly importCredentialFile: ModelProviderConnectionView
  readonly getAccountState: DeepSeekAccountStateView
  readonly startAccountSignIn: DeepSeekAccountStateView
  readonly cancelAccountSignIn: DeepSeekAccountStateView
  readonly signOutAccount: DeepSeekAccountStateView
}

export type ModelConnectionsSurfacePort = {
  readonly dataSource: DataSource
  listConnections(): Promise<SurfaceResult<readonly ModelProviderConnectionView[]>>
  setApiKey(request: SetModelApiKeyRequest): Promise<SurfaceResult<ModelProviderConnectionView>>
  clearApiKey(request: ClearModelApiKeyRequest): Promise<SurfaceResult<ModelProviderConnectionView>>
  saveRoute(request: SaveModelRouteRequest): Promise<SurfaceResult<ModelProviderConnectionView>>
  deleteCustomRoute(request: DeleteCustomModelRouteRequest): Promise<SurfaceResult<DeleteCustomModelRouteResult>>
  testConnection(request: TestModelConnectionRequest): Promise<SurfaceResult<TestModelConnectionResult>>
  importCredentialFile?(request: ImportCredentialFileRequest): Promise<SurfaceResult<ModelProviderConnectionView>>
  getAccountState?(request: Record<string, never>): Promise<SurfaceResult<DeepSeekAccountStateView>>
  startAccountSignIn?(request: StartAccountSignInRequest): Promise<SurfaceResult<DeepSeekAccountStateView>>
  cancelAccountSignIn?(request: CancelAccountSignInRequest): Promise<SurfaceResult<DeepSeekAccountStateView>>
  signOutAccount?(request: Record<string, never>): Promise<SurfaceResult<DeepSeekAccountStateView>>
}

function presetModel(id: string, name: string, contextWindow: number | null): ModelRouteModelSpec {
  return { id, name, contextWindow, ...inferModelReasoningProfile(id, null) }
}

export const BUILTIN_MODEL_PROVIDER_TEMPLATES: readonly BuiltinModelProviderTemplate[] = [
  {
    providerId: 'deepseek',
    displayName: 'DeepSeek',
    protocol: 'openai_compatible',
    baseURL: null,
    credentialRef: 'DEEPSEEK_API_KEY',
    keylessAllowed: false,
    models: [
      presetModel('deepseek-chat', 'DeepSeek Chat', 128_000),
      presetModel('deepseek-reasoner', 'DeepSeek Reasoner', 128_000),
    ],
  },
  {
    providerId: 'openai',
    displayName: 'OpenAI',
    protocol: 'openai_compatible',
    baseURL: null,
    credentialRef: 'OPENAI_API_KEY',
    keylessAllowed: false,
    models: [
      { id: 'gpt-4.1', name: 'GPT-4.1', contextWindow: 1_000_000, efforts: [], defaultEffort: null },
      { id: 'gpt-4o', name: 'GPT-4o', contextWindow: 128_000, efforts: [], defaultEffort: null },
      presetModel('o4-mini', 'o4-mini', 200_000),
    ],
  },
  {
    providerId: 'anthropic',
    displayName: 'Anthropic',
    protocol: 'anthropic_messages',
    baseURL: null,
    credentialRef: 'ANTHROPIC_API_KEY',
    keylessAllowed: false,
    models: [
      presetModel('claude-sonnet-4-20250514', 'Claude Sonnet 4', 200_000),
      presetModel('claude-3-7-sonnet-20250219', 'Claude 3.7 Sonnet', 200_000),
    ],
  },
  {
    providerId: 'gemini',
    displayName: 'Google Gemini',
    protocol: 'gemini',
    baseURL: null,
    credentialRef: 'GEMINI_API_KEY',
    keylessAllowed: false,
    models: [
      presetModel('gemini-2.5-pro', 'Gemini 2.5 Pro', 1_000_000),
      presetModel('gemini-2.5-flash', 'Gemini 2.5 Flash', 1_000_000),
    ],
  },
  {
    providerId: 'openrouter',
    displayName: 'OpenRouter',
    protocol: 'openai_compatible',
    baseURL: null,
    credentialRef: 'OPENROUTER_API_KEY',
    keylessAllowed: false,
    models: [
      { id: 'deepseek/deepseek-chat-v3-0324', name: 'DeepSeek V3 (OpenRouter)', contextWindow: 128_000, efforts: [], defaultEffort: null },
      presetModel('anthropic/claude-sonnet-4', 'Claude Sonnet 4 (OpenRouter)', 200_000),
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
    models: [
      presetModel('qwen2.5:14b', 'Qwen 2.5 14B', 32_768),
      presetModel('qwen3:8b', 'Qwen3 8B', null),
    ],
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
    baseURL: '',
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

export const parseImportCredentialFileRequest = typedParser<ImportCredentialFileRequest>(shape({
  providerId: providerIdCheck,
  filePath: nonEmptyString,
}))

const parseEmptyRequest = typedParser<Record<string, never>>(shape({}))

const requestValidators: { readonly [K in ModelConnectionMethod]: (value: unknown) => ModelConnectionRequests[K] } = {
  listConnections: parseEmptyRequest,
  setApiKey: parseSetModelApiKeyRequest,
  clearApiKey: parseClearModelApiKeyRequest,
  saveRoute: parseSaveModelRouteRequest,
  deleteCustomRoute: parseDeleteCustomModelRouteRequest,
  testConnection: parseTestModelConnectionRequest,
  importCredentialFile: parseImportCredentialFileRequest,
  getAccountState: parseEmptyRequest,
  startAccountSignIn: parseStartAccountSignInRequest,
  cancelAccountSignIn: parseCancelAccountSignInRequest,
  signOutAccount: parseEmptyRequest,
}

const resultValidators: { readonly [K in ModelConnectionMethod]: (value: unknown) => ModelConnectionResults[K] } = {
  listConnections: typedParser<readonly ModelProviderConnectionView[]>(list(parseModelProviderConnectionView)),
  setApiKey: parseModelProviderConnectionView,
  clearApiKey: parseModelProviderConnectionView,
  saveRoute: parseModelProviderConnectionView,
  deleteCustomRoute: parseDeleteCustomModelRouteResult,
  testConnection: parseTestModelConnectionResult,
  importCredentialFile: parseModelProviderConnectionView,
  getAccountState: parseDeepSeekAccountStateView,
  startAccountSignIn: parseDeepSeekAccountStateView,
  cancelAccountSignIn: parseDeepSeekAccountStateView,
  signOutAccount: parseDeepSeekAccountStateView,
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
