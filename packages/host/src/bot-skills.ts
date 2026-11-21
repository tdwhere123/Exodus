import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, UserMessage } from '@deepseek-ai/dsh-session'
import { escapeText } from '@deepseek-ai/dsh-skill'
import { parseSkillFilterPolicy, type BotSkillsView, type SessionBinding, type SkillFilterPolicy } from '@exodus/protocol'
import { mainBindingForBot } from './bindings.ts'
import { denied, invalid } from './errors.ts'
import { getBot } from './identity.ts'
import type { NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

type CatalogEntry = { readonly name: string; readonly description: string }

export async function readBotSkills(store: HostStore, native: NativeRuntime, botId: string): Promise<BotSkillsView> {
  const bot = getBot(store, botId)
  if (bot.lifecycleState === 'deleted_tombstone') throw denied('deleted Bot has no Skill policy')
  const policy = parsePolicy(bot.skillFilterPolicy)
  const available = await native.listSkills(skillCwd(store, botId))
  const current = getBot(store, botId)
  if (current.lifecycleState === 'deleted_tombstone') throw denied('deleted Bot has no Skill policy')
  const currentPolicy = current.version === bot.version ? policy : parsePolicy(current.skillFilterPolicy)
  return { available, policy: currentPolicy, missing: missingSkills(currentPolicy, available) }
}

export async function validateBotSkillPolicy(store: HostStore, native: NativeRuntime, botId: string, text: string): Promise<string> {
  const policy = parsePolicy(text)
  if (policy.mode === 'allow' && policy.skills.length > 0) {
    const cwd = skillCwd(store, botId)
    const missing = missingSkills(policy, await native.listSkills(cwd))
    if (missing.length > 0) throw invalid(`unknown skill: ${missing.join(', ')}`)
    // DSH can serve a cached catalog while the selected file is already gone.
    for (const name of policy.skills) {
      if (!await native.isSkillLoadable(cwd, name)) throw invalid(`unknown skill: ${name}`)
    }
  }
  return JSON.stringify(policy)
}

/**
 * Resolve runtime Skill filter policy for a SessionBinding.
 * Public ephemeral Workers stay strictly unaffected by any caller Bot's private filter.
 */
export function resolveBindingSkillPolicy(store: HostStore, binding: SessionBinding): SkillFilterPolicy | null {
  if (binding.kind === 'ephemeral_worker' || binding.botId === null) return null
  const bot = getBot(store, binding.botId)
  return parsePolicy(bot.skillFilterPolicy)
}

export function shouldMaskSkillTool(store: HostStore, binding: SessionBinding, hasCwd: boolean): boolean {
  if (!hasCwd) return true
  const policy = resolveBindingSkillPolicy(store, binding)
  return policy !== null && policy.mode === 'allow' && policy.skills.length === 0
}

export function assertSkillToolAllowed(store: HostStore, binding: SessionBinding, rawArgs: unknown): void {
  const policy = resolveBindingSkillPolicy(store, binding)
  if (policy === null || policy.mode === 'all') return
  const name = typeof (rawArgs as { name?: unknown } | null)?.name === 'string'
    ? (rawArgs as { name: string }).name
    : ''
  if (!policy.skills.includes(name)) {
    throw denied(`skill "${name}" is not allowed by Bot skillFilterPolicy`)
  }
}

export function enforcePreStepSkillPolicy(
  store: HostStore,
  binding: SessionBinding,
  session: Session,
  decision: PreStepDecision,
): PreStepDecision {
  if (decision.kind !== 'enter') return decision
  const policy = resolveBindingSkillPolicy(store, binding)
  if (policy === null || policy.mode === 'all') return decision

  const allowed = new Set(policy.skills)
  const latestCatalog = readLatestCommittedCatalog(session)
  let changed = false
  const filteredMessages: UserMessage[] = []

  for (const message of decision.messages) {
    const source = message.source as { kind?: unknown; name?: unknown; entries?: unknown; incomplete?: unknown }
    if (source.kind === 'skill-invocation') {
      if (typeof source.name !== 'string' || !allowed.has(source.name)) {
        return { kind: 'reject' }
      }
      filteredMessages.push(message)
      continue
    }
    if (source.kind === 'skill-catalog') {
      const entries = parseCatalogEntries(source.entries)
      if (entries === undefined) {
        filteredMessages.push(message)
        continue
      }
      const incomplete = source.incomplete === true
      const kept = entries.filter(entry => allowed.has(entry.name))
      if (latestCatalog !== undefined && sameCatalog(latestCatalog.entries, latestCatalog.incomplete, kept, incomplete)) {
        changed = true
        continue
      }
      if (latestCatalog === undefined && kept.length === 0 && !incomplete) {
        changed = true
        continue
      }
      if (kept.length !== entries.length) {
        changed = true
        filteredMessages.push(buildFilteredCatalogMessage(kept, latestCatalog !== undefined, incomplete))
        continue
      }
    }
    filteredMessages.push(message)
  }

  return changed ? { ...decision, messages: filteredMessages } : decision
}

function readLatestCommittedCatalog(session: Session): { readonly entries: readonly CatalogEntry[]; readonly incomplete: boolean } | undefined {
  const events = session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.type !== 'user/message') continue
    const source = event.data.source as { kind?: unknown; entries?: unknown; incomplete?: unknown }
    if (source.kind !== 'skill-catalog') continue
    const entries = parseCatalogEntries(source.entries)
    if (entries !== undefined) return { entries, incomplete: source.incomplete === true }
  }
  return undefined
}

function parseCatalogEntries(raw: unknown): readonly CatalogEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const entries: CatalogEntry[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return undefined
    const { name, description } = item as { name?: unknown; description?: unknown }
    if (typeof name !== 'string' || !name || typeof description !== 'string') return undefined
    entries.push({ name, description })
  }
  return entries
}

function sameCatalog(
  left: readonly CatalogEntry[],
  leftIncomplete: boolean,
  right: readonly CatalogEntry[],
  rightIncomplete: boolean,
): boolean {
  if (leftIncomplete !== rightIncomplete || left.length !== right.length) return false
  return left.every((entry, idx) => entry.name === right[idx]?.name && entry.description === right[idx]?.description)
}

function buildFilteredCatalogMessage(entries: readonly CatalogEntry[], isUpdate: boolean, incomplete: boolean): UserMessage {
  const lines = entries.map(entry => `- \`${entry.name}\`: ${escapeText(entry.description)}`)
  const header = isUpdate
    ? 'The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:'
    : entries.length === 0
      ? 'No skills are currently available through the `skill` tool.'
      : 'A skill is a reusable set of task-specific instructions. The following skills are available in this session:'
  const guidance = entries.length === 0
    ? 'No skills are currently available through the `skill` tool. Do not use names from earlier skill catalogs.'
    : "If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions."
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        header,
        '',
        '<available_skills>',
        ...lines,
        '</available_skills>',
        '',
        guidance,
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      ...(isUpdate ? { update: true as const } : {}),
      entries,
      ...(incomplete ? { incomplete: true as const } : {}),
    } as never,
  })
}

function parsePolicy(text: unknown): SkillFilterPolicy {
  if (text === null) return { mode: 'all' }
  try { return parseSkillFilterPolicy(text) }
  catch (error) { throw invalid(`invalid Skill filter: ${error instanceof Error ? error.message : String(error)}`) }
}

function skillCwd(store: HostStore, botId: string): string | null {
  const main = mainBindingForBot(store, botId)
    ?? store.db.prepare("SELECT cwd FROM session_bindings WHERE bot_id = ? AND kind = 'bot_main' ORDER BY version DESC LIMIT 1")
      .get(botId) as { cwd: string | null } | undefined
  return main?.cwd ?? null
}

function missingSkills(policy: SkillFilterPolicy, available: BotSkillsView['available']): string[] {
  if (policy.mode === 'all') return []
  const names = new Set(available.map(skill => skill.name))
  return policy.skills.filter(name => !names.has(name))
}
