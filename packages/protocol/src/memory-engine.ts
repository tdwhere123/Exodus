import {
  booleanCheck,
  nonEmptyString,
  nonNegInt,
  nullable,
  oneOf,
  shape,
  textString,
  typedParser,
} from './validation.ts'

export const MEMORY_ENGINE_STATES = ['not_configured', 'connected', 'degraded'] as const
export type MemoryEngineState = (typeof MEMORY_ENGINE_STATES)[number]
export const parseMemoryEngineState = oneOf(MEMORY_ENGINE_STATES, 'memory engine state')

export const MEMORY_RPC_METHODS = [
  'getEngineStatus',
  'detectEngine',
  'saveEngineConfig',
  'listRecent',
  'search',
  'getDetail',
  'getGraph',
  'getSource',
  'getContextDelivery',
  'submitGovernance',
] as const
export type MemoryRpcMethod = (typeof MEMORY_RPC_METHODS)[number]

export type MemoryEngineStatusView = {
  readonly enabled: boolean
  readonly state: MemoryEngineState
  readonly binaryPath: string | null
  readonly detectedBinaryPath: string | null
  readonly dataDir: string
  readonly daemonVersion: string | null
  readonly protocolVersion: string | null
  readonly message: string | null
  readonly updatedAt: number | null
}

export type SaveMemoryEngineConfigRequest = {
  readonly enabled: boolean
  readonly binaryPath: string | null
  readonly dataDir?: string | null
}

export const parseMemoryEngineStatusView = typedParser<MemoryEngineStatusView>(shape({
  enabled: booleanCheck,
  state: parseMemoryEngineState,
  binaryPath: nullable(nonEmptyString),
  detectedBinaryPath: nullable(nonEmptyString),
  dataDir: nonEmptyString,
  daemonVersion: nullable(nonEmptyString),
  protocolVersion: nullable(nonEmptyString),
  message: nullable(textString),
  updatedAt: nullable(nonNegInt),
}))

export const parseSaveMemoryEngineConfigRequest = typedParser<SaveMemoryEngineConfigRequest>(
  shape(
    {
      enabled: booleanCheck,
      binaryPath: nullable(nonEmptyString),
    },
    {
      dataDir: nullable(nonEmptyString),
    },
  ),
)
