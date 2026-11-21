import { randomUUID } from 'node:crypto'
import {
  DEFAULT_PERMISSION_PRESET_REF,
  pickIdentityHue,
  type AvatarSpec,
  type BotLifecycleState,
  type BotRecord,
  type HostCommandRequests,
  type ModelReadiness,
  type WorkspaceSettings,
} from '@exodus/protocol'
import { denied, invalid, notFound, payloadConflict, versionConflict } from './errors.ts'
import { digestStableJson } from './digest.ts'
import { readBotRow, requireAvatarSpec, requireSystemPrompt, serializeAvatar, type BotRow } from './bot-profile.ts'
import type { HostStore } from './store.ts'

export { updateBotProfile, type UpdateBotProfileInput } from './bot-profile.ts'

export type ModelCatalogEntry = {
  readonly providerId: string
  readonly modelId: string
  readonly efforts: readonly string[]
  readonly defaultEffort: string | null
}

export type CreateBotInput = {
  readonly name: string
  readonly avatarSpec?: AvatarSpec
  readonly defaultProviderId?: string | null
  readonly defaultModelId?: string | null
  readonly defaultEffort?: string | null
  readonly systemPrompt?: string | null
  readonly defaultCwd?: string | null
  readonly catalog?: readonly ModelCatalogEntry[]
}

export type BatchCreateItem = Omit<CreateBotInput, 'catalog' | 'avatarSpec'> & {
  readonly itemId: string
}

export type BatchCreateResult = {
  readonly requestId: string
  readonly bots: readonly BotRecord[]
  readonly failures: readonly { readonly itemId: string, readonly reason: string }[]
}

export function listBots(store: HostStore): BotRecord[] {
  const rows = store.db.prepare(
    'SELECT * FROM bots ORDER BY created_at ASC, bot_id ASC',
  ).all() as BotRow[]
  return rows.map(readBotRow)
}

export function getBot(store: HostStore, botId: string): BotRecord {
  const row = store.db.prepare('SELECT * FROM bots WHERE bot_id = ?').get(botId) as BotRow | undefined
  if (row === undefined) throw notFound('bot', botId)
  return readBotRow(row)
}

export function readSettings(store: HostStore): WorkspaceSettings {
  const row = store.db.prepare(
    'SELECT * FROM workspace_settings WHERE id = 1',
  ).get() as {
    primary_bot_id: string | null
    permission_preset_ref: string
    global_emergency_stop: number
    user_display_name: string | null
    user_avatar_spec_json: string | null
    version: number
  }
  return {
    primaryBotId: row.primary_bot_id,
    permissionPresetRef: row.permission_preset_ref,
    globalEmergencyStop: row.global_emergency_stop === 1,
    userDisplayName: row.user_display_name,
    userAvatarSpec: row.user_avatar_spec_json === null ? null : requireAvatarSpec(JSON.parse(row.user_avatar_spec_json)),
    version: row.version,
  }
}

export function createBot(store: HostStore, input: CreateBotInput): BotRecord {
  return store.transact(() => createBotUnlocked(store, input))
}

export function updateUserProfile(store: HostStore, input: HostCommandRequests['updateUserProfile']): WorkspaceSettings {
  return store.transact(() => {
    const settings = readSettings(store)
    if (input.expectedVersion !== null && settings.version !== input.expectedVersion) {
      throw versionConflict('workspace_settings', input.expectedVersion, settings.version)
    }
    const name = input.userDisplayName === undefined ? settings.userDisplayName ?? null : input.userDisplayName
    const avatar = input.userAvatarSpec === undefined ? settings.userAvatarSpec ?? null : input.userAvatarSpec
    if (name !== null && typeof name !== 'string') throw invalid('userDisplayName must be text or null')
    store.db.prepare(`UPDATE workspace_settings SET user_display_name = ?, user_avatar_spec_json = ?,
      version = version + 1 WHERE id = 1`).run(name, avatar === null ? null : serializeAvatar(avatar).json)
    store.appendEvent('settings/updated', { version: settings.version + 1 })
    return readSettings(store)
  })
}

export function setPrimaryBot(store: HostStore, botId: string, expectedVersion: number | null): WorkspaceSettings {
  return store.transact(() => {
    const bot = getBot(store, botId)
    if (bot.lifecycleState !== 'active') throw denied(`bot "${botId}" is not active`)
    const settings = readSettings(store)
    if (expectedVersion !== null && settings.version !== expectedVersion) {
      throw versionConflict('workspace_settings', expectedVersion, settings.version)
    }
    if (settings.primaryBotId === botId) return settings
    store.db.prepare(
      'UPDATE workspace_settings SET primary_bot_id = ?, version = version + 1 WHERE id = 1',
    ).run(botId)
    store.appendEvent('workspace/primary-bot', { botId })
    return readSettings(store)
  })
}

export function updateBotDefaults(
  store: HostStore,
  botId: string,
  patch: {
    readonly expectedVersion: number | null
    readonly defaultProviderId?: string | null
    readonly defaultModelId?: string | null
    readonly defaultEffort?: string | null
    readonly catalog: readonly ModelCatalogEntry[]
  },
): BotRecord {
  return store.transact(() => {
    const bot = getBot(store, botId)
    if (bot.lifecycleState === 'deleted_tombstone') throw denied(`bot "${botId}" is deleted`)
    if (patch.expectedVersion !== null && bot.version !== patch.expectedVersion) {
      throw versionConflict('bot', patch.expectedVersion, bot.version)
    }
    const next = resolveDefaults({
      defaultProviderId: patch.defaultProviderId === undefined ? bot.defaultProviderId : patch.defaultProviderId,
      defaultModelId: patch.defaultModelId === undefined ? bot.defaultModelId : patch.defaultModelId,
      defaultEffort: patch.defaultEffort === undefined ? bot.defaultEffort : patch.defaultEffort,
    }, patch.catalog)
    store.db.prepare(`
      UPDATE bots SET
        default_provider_id = ?, default_model_id = ?, default_effort = ?,
        readiness_state = ?, version = version + 1, updated_at = ?
      WHERE bot_id = ?
    `).run(next.providerId, next.modelId, next.effort, next.readiness, Date.now(), botId)
    store.appendEvent('bot/defaults', { botId })
    return getBot(store, botId)
  })
}

export function batchCreateBots(
  store: HostStore,
  requestId: string,
  items: readonly BatchCreateItem[],
  catalog: readonly ModelCatalogEntry[],
  options: { readonly beforeItem?: (item: BatchCreateItem) => void } = {},
): BatchCreateResult {
  if (items.length === 0) throw invalid('batch create requires at least one item')
  const digest = batchPayloadDigest(items)
  return store.transact(() => {
    const existing = store.db.prepare(
      'SELECT payload_digest, result_json FROM batch_creates WHERE request_id = ?',
    ).get(requestId) as { payload_digest: string, result_json: string } | undefined
    if (existing !== undefined) {
      if (existing.payload_digest !== digest) throw payloadConflict(requestId)
      return JSON.parse(existing.result_json) as BatchCreateResult
    }
    const created: BotRecord[] = []
    const failures: { itemId: string, reason: string }[] = []
    const seen = new Set<string>()
    for (const item of items) {
      if (item.itemId.length === 0 || seen.has(item.itemId)) {
        throw invalid('batch itemId must be unique and non-empty')
      }
      seen.add(item.itemId)
      try {
        options.beforeItem?.(item)
        const bot = createBotUnlocked(store, { ...item, catalog })
        store.db.prepare('INSERT INTO batch_create_items VALUES (?, ?, ?)').run(requestId, item.itemId, bot.botId)
        created.push(bot)
      } catch (error) {
        failures.push({
          itemId: item.itemId,
          reason: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const result: BatchCreateResult = { requestId, bots: created, failures }
    store.db.prepare(
      'INSERT INTO batch_creates (request_id, payload_digest, result_json, created_at) VALUES (?, ?, ?, ?)',
    ).run(requestId, digest, JSON.stringify(result), Date.now())
    return result
  })
}

export function retryBatchCreateFailures(
  store: HostStore,
  requestId: string,
  items: readonly BatchCreateItem[],
  catalog: readonly ModelCatalogEntry[],
): BatchCreateResult {
  const digest = batchPayloadDigest(items)
  return store.transact(() => {
    const existing = store.db.prepare(
      'SELECT payload_digest, result_json FROM batch_creates WHERE request_id = ?',
    ).get(requestId) as { payload_digest: string, result_json: string } | undefined
    if (existing === undefined) throw notFound('batch_create', requestId)
    if (existing.payload_digest !== digest) throw payloadConflict(requestId)
    const previous = JSON.parse(existing.result_json) as BatchCreateResult
    if (previous.failures.length === 0) return previous
    const failedIds = new Set(previous.failures.map(item => item.itemId))
    const created = [...previous.bots]
    const failures: { itemId: string, reason: string }[] = []
    for (const item of items) {
      if (!failedIds.has(item.itemId)) continue
      try {
        const linked = store.db.prepare('SELECT bot_id FROM batch_create_items WHERE request_id=? AND item_id=?').get(requestId, item.itemId) as { bot_id: string } | undefined
        const bot = linked === undefined ? createBotUnlocked(store, { ...item, catalog }) : getBot(store, linked.bot_id)
        if (linked === undefined) store.db.prepare('INSERT INTO batch_create_items VALUES (?, ?, ?)').run(requestId, item.itemId, bot.botId)
        if (!created.some(existing => existing.botId === bot.botId)) created.push(bot)
      } catch (error) {
        failures.push({
          itemId: item.itemId,
          reason: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const result: BatchCreateResult = { requestId, bots: created, failures }
    store.db.prepare(
      'UPDATE batch_creates SET result_json = ? WHERE request_id = ?',
    ).run(JSON.stringify(result), requestId)
    return result
  })
}

function batchPayloadDigest(items: readonly BatchCreateItem[]): string {
  return digestStableJson({ items: items.map(item => ({
    itemId: item.itemId,
    name: item.name,
    defaultProviderId: item.defaultProviderId ?? null,
    defaultModelId: item.defaultModelId ?? null,
    defaultEffort: item.defaultEffort ?? null,
    ...botRuntimeDigestFields(item),
  })) })
}

/** Preserve request identities written before profiles had these fields. */
export function botRuntimeDigestFields(input: Pick<CreateBotInput, 'systemPrompt' | 'defaultCwd'>) {
  return {
    ...(input.systemPrompt == null ? {} : { systemPrompt: input.systemPrompt }),
    ...(input.defaultCwd == null ? {} : { defaultCwd: input.defaultCwd }),
  }
}

export function requireActiveBot(store: HostStore, botId: string): BotRecord {
  const bot = getBot(store, botId)
  if (bot.lifecycleState !== 'active') throw denied(`bot "${botId}" is not active`)
  return bot
}

export function setBotLifecycle(
  store: HostStore,
  botId: string,
  lifecycleState: BotLifecycleState,
  extra: { readonly name?: string, readonly avatar?: AvatarSpec } = {},
): BotRecord {
  const bot = getBot(store, botId)
  const name = extra.name ?? bot.name
  const avatar = serializeAvatar(extra.avatar ?? bot.avatarSpec)
  store.db.prepare(`
    UPDATE bots SET
      name = ?, avatar_kind = ?, avatar_hue_index = ?, avatar_resource_ref = ?, avatar_spec_json = ?,
      lifecycle_state = ?, version = version + 1, updated_at = ?
    WHERE bot_id = ?
  `).run(
    name,
    avatar.kind,
    avatar.hueIndex,
    avatar.resourceRef,
    avatar.json,
    lifecycleState,
    Date.now(),
    botId,
  )
  return getBot(store, botId)
}

export function createBotUnlocked(store: HostStore, input: CreateBotInput): BotRecord {
  const name = requireName(input.name)
  const now = Date.now()
  const botId = randomUUID()
  const avatar = input.avatarSpec === undefined
    ? { kind: 'hue' as const, hueIndex: nextHue(store) }
    : requireAvatarSpec(input.avatarSpec)
  const defaults = resolveDefaults(input, input.catalog ?? [])
  insertBot(store, {
    botId, name, avatar, defaults, now,
    systemPrompt: requireSystemPrompt(input.systemPrompt ?? null),
    defaultCwd: input.defaultCwd ?? null,
  })
  const settings = readSettings(store)
  if (settings.primaryBotId === null) {
    store.db.prepare(
      'UPDATE workspace_settings SET primary_bot_id = ?, version = version + 1 WHERE id = 1',
    ).run(botId)
    store.appendEvent('workspace/primary-bot', { botId })
  }
  store.appendEvent('bot/created', { botId })
  return getBot(store, botId)
}

function insertBot(
  store: HostStore,
  input: {
    botId: string
    name: string
    avatar: AvatarSpec
    defaults: ReturnType<typeof resolveDefaults>
    systemPrompt: string | null
    defaultCwd: string | null
    now: number
  },
): void {
  const avatar = serializeAvatar(input.avatar)
  store.db.prepare(`
    INSERT INTO bots (
      bot_id, name, avatar_kind, avatar_hue_index, avatar_resource_ref, avatar_spec_json,
      default_provider_id, default_model_id, default_effort, skill_filter_policy,
      readiness_state, lifecycle_state, version, created_at, updated_at, system_prompt, default_cwd
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'active', 0, ?, ?, ?, ?)
  `).run(
    input.botId,
    input.name,
    avatar.kind,
    avatar.hueIndex,
    avatar.resourceRef,
    avatar.json,
    input.defaults.providerId,
    input.defaults.modelId,
    input.defaults.effort,
    input.defaults.readiness,
    input.now,
    input.now,
    input.systemPrompt,
    input.defaultCwd,
  )
}

function nextHue(store: HostStore): number {
  const rows = store.db.prepare(
    `SELECT avatar_hue_index FROM bots
     WHERE lifecycle_state != 'deleted_tombstone' AND avatar_kind = 'hue' AND avatar_hue_index IS NOT NULL`,
  ).all() as { avatar_hue_index: number }[]
  return pickIdentityHue(rows.map(row => row.avatar_hue_index))
}

function resolveDefaults(
  input: {
    defaultProviderId?: string | null
    defaultModelId?: string | null
    defaultEffort?: string | null
  },
  catalog: readonly ModelCatalogEntry[],
): {
  providerId: string | null
  modelId: string | null
  effort: string | null
  readiness: ModelReadiness
  lifecycleState: 'active'
} {
  const providerId = emptyToNull(input.defaultProviderId)
  const modelId = emptyToNull(input.defaultModelId)
  if (providerId === null || modelId === null) {
    return {
      providerId,
      modelId,
      effort: null,
      readiness: 'model_unavailable',
      lifecycleState: 'active',
    }
  }
  const model = catalog.find(entry => entry.providerId === providerId && entry.modelId === modelId)
  if (model === undefined) {
    return {
      providerId,
      modelId,
      effort: emptyToNull(input.defaultEffort),
      readiness: 'model_unavailable',
      lifecycleState: 'active',
    }
  }
  const requested = emptyToNull(input.defaultEffort)
  const effort = requested !== null && model.efforts.includes(requested)
    ? requested
    : model.defaultEffort ?? (model.efforts[0] ?? null)
  return {
    providerId,
    modelId,
    effort,
    readiness: 'ready',
    lifecycleState: 'active',
  }
}

function requireName(name: string): string {
  const trimmed = name.trim()
  if (trimmed.length === 0) throw invalid('bot name is required')
  return trimmed
}

function emptyToNull(value: string | null | undefined): string | null {
  if (value === undefined || value === null || value.length === 0) return null
  return value
}

export { DEFAULT_PERMISSION_PRESET_REF }
