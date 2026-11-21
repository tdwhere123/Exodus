import { expect, it } from 'vitest'
import {
  BUILTIN_MODEL_PROVIDER_TEMPLATES, CUSTOM_GATEWAY_PRESETS, MODEL_REASONING_EFFORTS,
  inferModelReasoningProfile, parseModelConnectionRequest, parseModelConnectionResult,
} from '../src/index.ts'

it.each([
  ['deepseek-chat', 'off'],
  ['deepseek-ai/DeepSeek-R1', 'high'],
  ['openai/o3', 'medium'],
  ['gpt-5.2', 'off'],
  ['anthropic/claude-sonnet-4', 'medium'],
  ['models/gemini-2.5-flash', 'medium'],
  ['qwen3:8b', 'high'],
  ['qwq-32b', 'high'],
  ['grok-4.6', 'high'],
])('infers a supported default reasoning effort for %s', (id, expected) => {
  const { efforts, defaultEffort } = inferModelReasoningProfile(id, null)
  expect(defaultEffort).toBe(expected)
  expect(efforts).toContain(defaultEffort)
  expect(MODEL_REASONING_EFFORTS).toEqual(expect.arrayContaining([...efforts]))
})

it('keeps reasoning off the catalog for non-thinking models and exposes hybrid preset options', () => {
  for (const id of ['gpt-4o', 'qwen3-235b-instruct-2507', 'grok-4-1-fast-non-reasoning']) {
    expect(inferModelReasoningProfile(id, 'openai_compatible')).toEqual({ efforts: [], defaultEffort: null })
  }
  expect(BUILTIN_MODEL_PROVIDER_TEMPLATES.find(template => template.providerId === 'openrouter')?.models
    .find(model => model.id.includes('claude'))?.efforts).toContain('off')
  expect(CUSTOM_GATEWAY_PRESETS.find(preset => preset.presetId === 'ollama')?.models
    .find(model => model.id.startsWith('qwen3:'))?.efforts).toContain('off')
})

it('validates CLI import and DeepSeek account RPC payloads', () => {
  const importRequest = { providerId: 'deepseek', filePath: '/tmp/example-credentials.json' }
  expect(parseModelConnectionRequest('importCredentialFile', importRequest)).toEqual(importRequest)
  expect(() => parseModelConnectionRequest('importCredentialFile', { ...importRequest, apiKey: 'unexpected' }))
    .toThrow(/undeclared/)
  expect(parseModelConnectionRequest('getAccountState', {})).toEqual({})
  expect(parseModelConnectionRequest('signOutAccount', {})).toEqual({})
  expect(parseModelConnectionRequest('startAccountSignIn', { callbackOrigin: 'http://localhost:1234' }))
    .toEqual({ callbackOrigin: 'http://localhost:1234' })
  expect(parseModelConnectionRequest('cancelAccountSignIn', { attemptId: 'attempt' })).toEqual({ attemptId: 'attempt' })
  expect(() => parseModelConnectionRequest('cancelAccountSignIn', { attemptId: null })).toThrow()
  const state = {
    available: true, signedIn: false, signingIn: false, attemptId: null, signInUrl: null,
    userName: null, contact: null, avatarUrl: null, balanceText: null, error: null,
  }
  for (const method of ['getAccountState', 'startAccountSignIn', 'cancelAccountSignIn', 'signOutAccount'] as const) {
    expect(parseModelConnectionResult(method, state)).toEqual(state)
    expect(() => parseModelConnectionResult(method, { ...state, token: 'unexpected' })).toThrow(/undeclared/)
  }
})
