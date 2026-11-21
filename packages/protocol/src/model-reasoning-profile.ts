import type { ModelProviderProtocol } from './model-connections.ts'

export const MODEL_REASONING_EFFORTS = ['off', 'low', 'medium', 'high', 'xhigh'] as const
export type ModelReasoningEffort = (typeof MODEL_REASONING_EFFORTS)[number]

type ReasoningProfile = {
  readonly efforts: readonly ModelReasoningEffort[]
  readonly defaultEffort: ModelReasoningEffort | null
}

const STANDARD = ['low', 'medium', 'high'] as const
const HYBRID = ['off', ...STANDARD] as const

// These are normalized catalog hints. Route metadata can specify the exact
// options for a particular provider or model revision.
const MODEL_PROFILES = [
  [/^deepseek-chat$/, ['off', 'low', 'high'], 'off'],
  [/^deepseek-(?:reasoner|r1)(?:[-:]|$)/, ['medium', 'high'], 'high'],
  [/^deepseek-(?:flash|v3[.-][12]|v4)(?:[-.:]|$)/, ['off', 'low', 'high'], 'high'],
  [/^o1-(?:mini|preview)(?:[-:]|$)/, ['high'], 'high'],
  [/^o[13]-pro(?:[-:]|$)/, ['high'], 'high'],
  [/^o[134](?:[-:]|$)/, STANDARD, 'medium'],
  [/^gpt-5(?:\.\d+)?-chat(?:[-:]|$)/, [], null],
  [/^gpt-5\.2-pro(?:[-:]|$)/, ['medium', 'high', 'xhigh'], 'high'],
  [/^gpt-5(?:\.\d+)?-pro(?:[-:]|$)/, ['high'], 'high'],
  [/^gpt-5\.1-codex(?:[-:]|$)/, [...STANDARD, 'xhigh'], 'medium'],
  [/^gpt-5\.1(?:[-:]|$)/, HYBRID, 'off'],
  [/^gpt-5\.[234](?:[-:]|$)/, MODEL_REASONING_EFFORTS, 'off'],
  [/^gpt-5\.[5-9](?:[-:]|$)/, MODEL_REASONING_EFFORTS, 'medium'],
  [/^gpt-5(?:[-.]|$)/, STANDARD, 'medium'],
  [/^claude-(?:3-7|(?:opus|sonnet|haiku)-4)(?:[-:]|$)/, HYBRID, 'medium'],
  [/^claude-(?:opus|sonnet|haiku)-5(?:[-:]|$)/, [...STANDARD, 'xhigh'], 'high'],
  [/^gemini-2\.5-flash(?:[-:]|$)/, HYBRID, 'medium'],
  [/^gemini-2\.5-pro(?:[-:]|$)/, STANDARD, 'medium'],
  [/^gemini-3-pro(?:[-:]|$)/, ['low', 'high'], 'high'],
  [/^gemini-4-(?:neon|hydrogen)(?:[-:]|$)/, [...STANDARD, 'xhigh'], 'high'],
  [/^gemini-[34](?:[-.]|$)/, STANDARD, 'high'],
  [/^qwen3.*(?:instruct|non-thinking)/, [], null],
  [/^(?:qwq|qwen3.*thinking)(?:[-:]|$)/, ['high'], 'high'],
  [/^qwen3(?:[-.:]|$)/, ['off', 'high'], 'high'],
  [/^grok-.*non-reasoning(?:[-:]|$)/, [], null],
  [/^grok-3-mini(?:[-:]|$)/, ['low', 'high'], 'high'],
  [/^grok-4\.3(?:[-:]|$)/, HYBRID, 'low'],
  [/^grok-4\.[6-9](?:[-:]|$)/, [...STANDARD, 'xhigh'], 'high'],
  [/^grok-4(?:[-.]|$)/, STANDARD, 'high'],
] as const satisfies readonly (readonly [RegExp, ReasoningProfile['efforts'], ReasoningProfile['defaultEffort']])[]

export function inferModelReasoningProfile(
  modelId: string,
  protocol: ModelProviderProtocol | null,
): ReasoningProfile {
  const id = modelId.trim().toLowerCase().split('/').at(-1) ?? ''
  if (protocol !== 'gemini' || id.startsWith('gemini-')) {
    const rule = MODEL_PROFILES.find(([pattern]) => pattern.test(id))
    if (rule !== undefined) return { efforts: rule[1], defaultEffort: rule[2] }
  }
  return { efforts: [], defaultEffort: null }
}
