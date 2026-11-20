import { booleanCheck, list, literal, nonEmptyString, nullable, shape, textString, typedParser, variant } from './validation.ts'

export type ProviderDirectoryEntry = {
  readonly providerId: string
  readonly displayName: string
  readonly registered: boolean
  readonly declared: boolean
  readonly defaultBaseURL: string | null
  readonly nativeAuth: { readonly oauth: boolean; readonly envNames: readonly string[] } | null
  readonly configError: string | null
}

export type SkillFilterPolicy =
  | { readonly mode: 'all' }
  | { readonly mode: 'allow'; readonly skills: readonly string[] }

export type BotSkillsView = {
  readonly available: readonly { readonly name: string; readonly description: string; readonly source: string }[]
  readonly policy: SkillFilterPolicy
  readonly missing: readonly string[]
}

const parsePolicyValue = typedParser<SkillFilterPolicy>(variant('mode', {
  all: shape({ mode: literal('all') }),
  allow: shape({ mode: literal('allow'), skills: list(nonEmptyString) }),
}, 'skill filter mode'), policy => {
  if (policy.mode === 'allow' && new Set(policy.skills).size !== policy.skills.length) {
    throw new Error('duplicate skill name in allow list')
  }
})

export function parseSkillFilterPolicy(value: unknown): SkillFilterPolicy {
  if (typeof value !== 'string') throw new Error('skill filter policy must be JSON text')
  return parsePolicyValue(JSON.parse(value))
}

export const parseProviderDirectoryEntry = typedParser<ProviderDirectoryEntry>(shape({
  providerId: nonEmptyString,
  displayName: nonEmptyString,
  registered: booleanCheck,
  declared: booleanCheck,
  defaultBaseURL: nullable(nonEmptyString),
  nativeAuth: nullable(shape({ oauth: booleanCheck, envNames: list(nonEmptyString) })),
  configError: nullable(nonEmptyString),
}))

export const parseBotSkillsView = typedParser<BotSkillsView>(shape({
  available: list(shape({ name: nonEmptyString, description: textString, source: nonEmptyString })),
  policy: parsePolicyValue,
  missing: list(nonEmptyString),
}))
