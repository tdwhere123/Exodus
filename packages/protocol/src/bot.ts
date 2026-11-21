import {
  booleanCheck, finiteNumber, literal, nonEmptyString, nonNegInt, nullable, object, posFinite, shape, textString, typedParser,
} from './validation.ts'

export const IDENTITY_HUE_COUNT = 10

export const IDENTITY_HUE_KEYS = [
  'blue-violet',
  'sea-blue',
  'sky-blue',
  'teal',
  'violet',
  'coral',
  'orange',
  'amber',
  'rose',
  'peach',
] as const

export type IdentityHueKey = (typeof IDENTITY_HUE_KEYS)[number]

export const MODEL_READINESS = [
  'identity_created',
  'credentials_configured',
  'ready',
  'model_unavailable',
] as const

export type ModelReadiness = (typeof MODEL_READINESS)[number]

export const BOT_LIFECYCLE_STATES = [
  'active',
  'archiving_pending',
  'archived',
  'deleted_tombstone',
] as const

export type BotLifecycleState = (typeof BOT_LIFECYCLE_STATES)[number]

export type AvatarCrop = { readonly x: number, readonly y: number, readonly scale: number }

export type AvatarSpec =
  | { readonly kind: 'hue', readonly hueIndex: number }
  | { readonly kind: 'image', readonly resourceRef: string }
  | { readonly kind: 'orb', readonly hue: string }
  | { readonly kind: 'photo', readonly resourceRef: string, readonly crop?: AvatarCrop }

export type BotRecord = {
  readonly botId: string
  readonly name: string
  readonly avatarSpec: AvatarSpec
  /** Null until the Bot has a default Provider. */
  readonly defaultProviderId: string | null
  readonly defaultModelId: string | null
  readonly defaultEffort: string | null
  readonly systemPrompt?: string | null
  readonly defaultCwd?: string | null
  readonly skillFilterPolicy: unknown | null
  readonly readinessState: ModelReadiness
  readonly lifecycleState: BotLifecycleState
  readonly version: number
  readonly createdAt: number
  readonly updatedAt: number
}

export type BotProfile = BotRecord

export const DEFAULT_PERMISSION_PRESET_REF = 'workspace-write-ask'

export type WorkspaceSettings = {
  readonly primaryBotId: string | null
  readonly permissionPresetRef: string
  readonly globalEmergencyStop: boolean
  readonly userDisplayName?: string | null
  readonly userAvatarSpec?: AvatarSpec | null
  readonly version: number
}

export function checkSystemPrompt(value: unknown): void {
  if (typeof value !== 'string' || value.length > 16_000) {
    throw new Error('systemPrompt must be text of at most 16000 characters')
  }
}

const READINESS = new Set<string>(MODEL_READINESS)
const LIFECYCLE = new Set<string>(BOT_LIFECYCLE_STATES)

export function parseModelReadiness(value: unknown): ModelReadiness {
  if (typeof value !== 'string' || !READINESS.has(value)) throw new Error('unknown model readiness')
  return value as ModelReadiness
}

export function parseBotLifecycleState(value: unknown): BotLifecycleState {
  if (typeof value !== 'string' || !LIFECYCLE.has(value)) throw new Error('unknown bot lifecycle state')
  return value as BotLifecycleState
}

const IDENTITY_HUE_KEY_SET = new Set<string>(IDENTITY_HUE_KEYS)
const HEX_HUE = /^#[0-9A-Fa-f]{6}$/

function parseHueIndex(value: unknown): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= IDENTITY_HUE_COUNT) {
    throw new Error('hue avatar requires hueIndex in 0..9')
  }
}

function parseOrbHue(value: unknown): void {
  if (typeof value !== 'string' || !(HEX_HUE.test(value) || IDENTITY_HUE_KEY_SET.has(value))) {
    throw new Error('orb hue must be a palette key or #RRGGBB')
  }
}

const parseAvatarCrop = shape({ x: finiteNumber, y: finiteNumber, scale: posFinite })

export function parseAvatarSpec(value: unknown): AvatarSpec {
  const item = object(value)
  if (item.kind === 'hue') {
    shape({ kind: literal('hue'), hueIndex: parseHueIndex })(value)
    return value as AvatarSpec
  }
  if (item.kind === 'image') {
    shape({ kind: literal('image'), resourceRef: nonEmptyString })(value)
    return value as AvatarSpec
  }
  if (item.kind === 'orb') {
    shape({ kind: literal('orb'), hue: parseOrbHue })(value)
    return value as AvatarSpec
  }
  if (item.kind === 'photo') {
    shape({ kind: literal('photo'), resourceRef: nonEmptyString }, { crop: parseAvatarCrop })(value)
    return value as AvatarSpec
  }
  throw new Error('avatarSpec kind must be hue, image, orb, or photo')
}

export const parseBotRecord = typedParser<BotRecord>(value => {
  const item = object(value)
  nonEmptyString(item.botId)
  nonEmptyString(item.name)
  parseAvatarSpec(item.avatarSpec)
  for (const key of ['defaultProviderId', 'defaultModelId', 'defaultEffort']) {
    nullable(nonEmptyString)(item[key])
  }
  if (item.systemPrompt !== undefined) nullable(checkSystemPrompt)(item.systemPrompt)
  if (item.defaultCwd !== undefined) nullable(textString)(item.defaultCwd)
  parseModelReadiness(item.readinessState)
  parseBotLifecycleState(item.lifecycleState)
  nonNegInt(item.version)
  nonNegInt(item.createdAt)
  nonNegInt(item.updatedAt)
})

export const parseWorkspaceSettings = typedParser<WorkspaceSettings>(value => {
  const item = object(value)
  nullable(nonEmptyString)(item.primaryBotId)
  nonEmptyString(item.permissionPresetRef)
  booleanCheck(item.globalEmergencyStop)
  if (item.userDisplayName !== undefined) nullable(textString)(item.userDisplayName)
  if (item.userAvatarSpec !== undefined) nullable(parseAvatarSpec)(item.userAvatarSpec)
  nonNegInt(item.version)
})

/** Circular hue distance on the 10-stop identity ring. */
export function hueDistance(left: number, right: number): number {
  const delta = Math.abs(left - right) % IDENTITY_HUE_COUNT
  return Math.min(delta, IDENTITY_HUE_COUNT - delta)
}

/** Pick the unused stop farthest from existing unarchived hue avatars. */
export function pickIdentityHue(existingHueIndexes: readonly number[]): number {
  if (existingHueIndexes.length === 0) return 0
  let best = 0
  let bestDistance = -1
  for (let hue = 0; hue < IDENTITY_HUE_COUNT; hue += 1) {
    const nearest = existingHueIndexes.reduce(
      (min, current) => Math.min(min, hueDistance(hue, current)),
      IDENTITY_HUE_COUNT,
    )
    if (nearest > bestDistance) {
      bestDistance = nearest
      best = hue
    }
  }
  return best
}
