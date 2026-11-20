import type { ProviderDirectoryEntry } from '@exodus/protocol'

const providerOrder = new Map([
  ['deepseek', 0], ['openai', 1], ['anthropic', 2], ['google', 3], ['gemini', 3],
])

export function compareProviders(a: ProviderDirectoryEntry, b: ProviderDirectoryEntry): number {
  const rank = (entry: ProviderDirectoryEntry) => providerOrder.get(entry.providerId.toLowerCase().split('-')[0]!) ?? 100
  return rank(a) - rank(b) || a.displayName.localeCompare(b.displayName) || a.providerId.localeCompare(b.providerId)
}

export function providerStatus(provider: ProviderDirectoryEntry, successes: Readonly<Record<string, number>>) {
  if (provider.configError !== null) return { label: '不可用', tone: 'unavailable' }
  if (!provider.registered) return { label: '未配置', tone: 'unverified' }
  if (Object.hasOwn(successes, provider.providerId)) {
    return { label: '模型可用 · 最近成功', tone: 'available', lastSuccessAt: successes[provider.providerId] }
  }
  return { label: '凭据已配置 · 尚未验证', tone: 'configured' }
}

export function providerAuthLabel(provider: ProviderDirectoryEntry): string {
  const labels: string[] = []
  if (provider.nativeAuth?.oauth) labels.push('支持 OAuth（登录状态待核验）')
  if (provider.nativeAuth?.envNames.length) labels.push(provider.nativeAuth.envNames.join(' / '))
  return labels.join(' · ')
}
