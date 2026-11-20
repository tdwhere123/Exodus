import { parseSkillFilterPolicy, type BotSkillsView, type SkillFilterPolicy } from '@exodus/protocol'
import { mainBindingForBot } from './bindings.ts'
import { denied, invalid } from './errors.ts'
import { getBot } from './identity.ts'
import type { NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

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
