import {
  parseAvatarSpec,
  type AvatarSpec,
  type BotLifecycleState,
  type BotRecord,
  type ModelReadiness,
} from '@exodus/protocol'
import { denied, invalid, notFound, versionConflict } from './errors.ts'
import type { HostStore } from './store.ts'

export type BotRow = {
  bot_id: string
  name: string
  avatar_kind: string
  avatar_hue_index: number | null
  avatar_resource_ref: string | null
  avatar_spec_json: string | null
  default_provider_id: string | null
  default_model_id: string | null
  default_effort: string | null
  skill_filter_policy: string | null
  system_prompt: string | null
  default_cwd: string | null
  readiness_state: string
  lifecycle_state: string
  version: number
  created_at: number
  updated_at: number
}

export type UpdateBotProfileInput = {
  readonly botId: string
  readonly expectedVersion: number
  readonly name?: string
  readonly avatarSpec?: AvatarSpec
  readonly skillFilterPolicy?: string | null
  readonly systemPrompt?: string | null
  readonly defaultCwd?: string | null
}

export function requireAvatarSpec(value: unknown): AvatarSpec {
  try {
    return parseAvatarSpec(value)
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : 'invalid avatarSpec')
  }
}

export function serializeAvatar(spec: AvatarSpec): {
  readonly kind: string
  readonly hueIndex: number | null
  readonly resourceRef: string | null
  readonly json: string
} {
  const parsed = requireAvatarSpec(spec)
  const json = JSON.stringify(parsed)
  if (parsed.kind === 'hue') return { kind: 'hue', hueIndex: parsed.hueIndex, resourceRef: null, json }
  if (parsed.kind === 'image') return { kind: 'image', hueIndex: null, resourceRef: parsed.resourceRef, json }
  if (parsed.kind === 'orb') return { kind: 'orb', hueIndex: null, resourceRef: parsed.hue, json }
  return { kind: 'photo', hueIndex: null, resourceRef: parsed.resourceRef, json }
}

export function deserializeAvatar(row: Pick<BotRow, 'avatar_kind' | 'avatar_hue_index' | 'avatar_resource_ref' | 'avatar_spec_json'>): AvatarSpec {
  if (row.avatar_spec_json !== null && row.avatar_spec_json.length > 0) {
    return requireAvatarSpec(JSON.parse(row.avatar_spec_json) as unknown)
  }
  if (row.avatar_kind === 'image') return { kind: 'image', resourceRef: row.avatar_resource_ref ?? '' }
  if (row.avatar_kind === 'orb') return requireAvatarSpec({ kind: 'orb', hue: row.avatar_resource_ref ?? '' })
  if (row.avatar_kind === 'photo') return { kind: 'photo', resourceRef: row.avatar_resource_ref ?? '' }
  return { kind: 'hue', hueIndex: row.avatar_hue_index ?? 0 }
}

export function readBotRow(row: BotRow): BotRecord {
  return {
    botId: row.bot_id,
    name: row.name,
    avatarSpec: deserializeAvatar(row),
    defaultProviderId: row.default_provider_id,
    defaultModelId: row.default_model_id,
    defaultEffort: row.default_effort,
    skillFilterPolicy: row.skill_filter_policy === null ? null : JSON.parse(row.skill_filter_policy) as unknown,
    systemPrompt: row.system_prompt,
    defaultCwd: row.default_cwd,
    readinessState: row.readiness_state as ModelReadiness,
    lifecycleState: row.lifecycle_state as BotLifecycleState,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function updateBotProfile(store: HostStore, input: UpdateBotProfileInput): BotRecord {
  return store.transact(() => {
    const row = store.db.prepare('SELECT * FROM bots WHERE bot_id = ?').get(input.botId) as BotRow | undefined
    if (row === undefined) throw notFound('bot', input.botId)
    const bot = readBotRow(row)
    if (bot.lifecycleState === 'deleted_tombstone') throw denied(`bot "${input.botId}" is deleted`)
    if (bot.version !== input.expectedVersion) throw versionConflict('bot', input.expectedVersion, bot.version)
    const name = input.name === undefined ? bot.name : requireProfileName(input.name)
    const avatar = serializeAvatar(input.avatarSpec === undefined ? bot.avatarSpec : input.avatarSpec)
    const skill = nextSkillPolicy(row.skill_filter_policy, input.skillFilterPolicy)
    const systemPrompt = input.systemPrompt === undefined ? row.system_prompt : requireSystemPrompt(input.systemPrompt)
    const defaultCwd = input.defaultCwd === undefined ? row.default_cwd : input.defaultCwd
    store.db.prepare(`
      UPDATE bots SET
        name = ?, avatar_kind = ?, avatar_hue_index = ?, avatar_resource_ref = ?, avatar_spec_json = ?,
        skill_filter_policy = ?, system_prompt = ?, default_cwd = ?, version = version + 1, updated_at = ?
      WHERE bot_id = ?
    `).run(name, avatar.kind, avatar.hueIndex, avatar.resourceRef, avatar.json, skill, systemPrompt, defaultCwd, Date.now(), input.botId)
    store.appendEvent('bot/updated', { botId: input.botId })
    return readBotRow(store.db.prepare('SELECT * FROM bots WHERE bot_id = ?').get(input.botId) as BotRow)
  })
}

export function requireSystemPrompt(prompt: string | null): string | null {
  if (prompt !== null && (typeof prompt !== 'string' || prompt.length > 16_000)) {
    throw invalid('systemPrompt must be text of at most 16000 characters')
  }
  return prompt
}

function requireProfileName(name: string): string {
  const trimmed = name.trim()
  if (trimmed.length === 0) throw invalid('bot name is required')
  return trimmed
}

function nextSkillPolicy(current: string | null, patch: string | null | undefined): string | null {
  if (patch === undefined) return current
  return patch === null ? null : JSON.stringify(patch)
}
