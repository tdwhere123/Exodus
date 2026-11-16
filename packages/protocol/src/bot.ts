export const IDENTITY_HUE_COUNT = 10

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

export type AvatarSpec =
  | { readonly kind: 'hue', readonly hueIndex: number }
  | { readonly kind: 'image', readonly resourceRef: string }

export type BotRecord = {
  readonly botId: string
  readonly name: string
  readonly avatarSpec: AvatarSpec
  /** Null until the Bot has a default Provider. */
  readonly defaultProviderId: string | null
  readonly defaultModelId: string | null
  readonly defaultEffort: string | null
  readonly skillFilterPolicy: unknown | null
  readonly readinessState: ModelReadiness
  readonly lifecycleState: BotLifecycleState
  readonly version: number
  readonly createdAt: number
  readonly updatedAt: number
}

export const DEFAULT_PERMISSION_PRESET_REF = 'workspace-write-ask'

export type WorkspaceSettings = {
  readonly primaryBotId: string | null
  readonly permissionPresetRef: string
  readonly globalEmergencyStop: boolean
  readonly version: number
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

export function parseAvatarSpec(value: unknown): AvatarSpec {
  if (typeof value !== 'object' || value === null) throw new Error('avatarSpec must be an object')
  const record = value as { kind?: unknown, hueIndex?: unknown, resourceRef?: unknown }
  if (record.kind === 'hue') {
    if (typeof record.hueIndex !== 'number' || !Number.isInteger(record.hueIndex)
      || record.hueIndex < 0 || record.hueIndex >= IDENTITY_HUE_COUNT) {
      throw new Error('hue avatar requires hueIndex in 0..9')
    }
    return { kind: 'hue', hueIndex: record.hueIndex }
  }
  if (record.kind === 'image') {
    if (typeof record.resourceRef !== 'string' || record.resourceRef.length === 0) {
      throw new Error('image avatar requires resourceRef')
    }
    return { kind: 'image', resourceRef: record.resourceRef }
  }
  throw new Error('avatarSpec kind must be hue or image')
}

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
