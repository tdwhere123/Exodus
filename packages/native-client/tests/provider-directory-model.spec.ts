import type { ProviderDirectoryEntry } from '@exodus/protocol'
import { expect, it } from 'vitest'
import { compareProviders, providerAuthLabel, providerStatus } from '../src/client/profile/provider-directory-model.ts'

const route: ProviderDirectoryEntry = {
  providerId: 'openai', displayName: 'OpenAI', registered: true, declared: false, defaultBaseURL: null,
  nativeAuth: { envNames: ['OPENAI_API_KEY'], oauth: true }, configError: null,
}

it('prioritizes configuration errors, then registration, then actual successful requests', () => {
  expect(providerStatus({ ...route, configError: 'broken' }, { openai: 1 }).label).toBe('不可用')
  expect(providerStatus({ ...route, registered: false }, { openai: 1 }).label).toBe('未配置')
  expect(providerStatus(route, {}).label).toBe('凭据已配置 · 尚未验证')
  expect(providerStatus(route, { openai: 1 })).toMatchObject({ label: '模型可用 · 最近成功', lastSuccessAt: 1 })
  expect(providerStatus({ ...route, providerId: 'toString' }, {}).label).toBe('凭据已配置 · 尚未验证')
  expect(providerAuthLabel(route)).toBe('支持 OAuth（登录状态待核验） · OPENAI_API_KEY')
  expect(compareProviders({ ...route, providerId: 'deepseek-official' }, route)).toBeLessThan(0)
})
