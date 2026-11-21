import type {
  ModelProviderConnectionView,
  ModelProviderProtocol,
  ProviderDirectoryEntry,
} from '@exodus/protocol'

const providerOrder = new Map([
  ['deepseek', 0], ['openai', 1], ['anthropic', 2], ['google', 3], ['gemini', 3], ['openrouter', 4],
])

export function compareProviders(a: ProviderDirectoryEntry, b: ProviderDirectoryEntry): number {
  const rank = (entry: ProviderDirectoryEntry) => providerOrder.get(entry.providerId.toLowerCase().split('-')[0]!) ?? 100
  return rank(a) - rank(b) || a.displayName.localeCompare(b.displayName) || a.providerId.localeCompare(b.providerId)
}

export function compareConnections(a: ModelProviderConnectionView, b: ModelProviderConnectionView): number {
  const group = (conn: ModelProviderConnectionView) => (!conn.managedByExodus ? 0 : !conn.isCustom ? 1 : 2)
  const rank = (conn: ModelProviderConnectionView) => providerOrder.get(conn.providerId.toLowerCase().split('-')[0]!) ?? 100
  return group(a) - group(b)
    || rank(a) - rank(b)
    || a.displayName.localeCompare(b.displayName)
    || a.providerId.localeCompare(b.providerId)
}

export function providerStatus(provider: ProviderDirectoryEntry, successes: Readonly<Record<string, number>>) {
  if (provider.configError !== null) return { label: '不可用', tone: 'unavailable' as const }
  if (!provider.registered) return { label: '未配置', tone: 'unverified' as const }
  if (Object.hasOwn(successes, provider.providerId)) {
    return { label: '模型可用 · 最近成功', tone: 'available' as const, lastSuccessAt: successes[provider.providerId] }
  }
  return { label: '凭据已配置 · 尚未验证', tone: 'configured' as const }
}

export function connectionStatus(
  conn: ModelProviderConnectionView,
  successes: Readonly<Record<string, number>>,
): { readonly label: string; readonly tone: 'available' | 'configured' | 'unverified' | 'unavailable'; readonly lastSuccessAt?: number } {
  if (conn.configError !== null) return { label: '不可用', tone: 'unavailable' }
  if (!conn.enabled) return { label: '已停用', tone: 'unverified' }
  if (conn.registered && Object.hasOwn(successes, conn.providerId)) {
    const lastSuccessAt = successes[conn.providerId]
    return {
      label: '模型可用 · 最近成功',
      tone: 'available',
      ...(lastSuccessAt !== undefined ? { lastSuccessAt } : {}),
    }
  }
  if (conn.registered) {
    if (conn.keylessAllowed && !conn.credential.configured && conn.managedByExodus) {
      return { label: '本地免密就绪', tone: 'available' }
    }
    return { label: '已就绪', tone: 'configured' }
  }
  return { label: '待配置密钥', tone: 'unverified' }
}

export function formatProtocolLabel(protocol: ModelProviderProtocol | null): string {
  switch (protocol) {
    case 'openai_compatible': return 'OpenAI 兼容'
    case 'anthropic_messages': return 'Anthropic Messages'
    case 'gemini': return 'Google Gemini'
    default: return '宿主原生'
  }
}

export function formatCredentialSourceLabel(source: string | null): string {
  switch (source) {
    case 'file': return '本地安全存储'
    case 'env': return '环境变量'
    case 'project-env': return '项目 .env'
    case 'user-env': return '用户 .env'
    case 'native': return '宿主原生'
    default: return source ?? '已配置'
  }
}

export function providerAuthLabel(provider: ProviderDirectoryEntry): string {
  const labels: string[] = []
  if (provider.nativeAuth?.oauth) labels.push('支持 OAuth（登录状态待核验）')
  if (provider.nativeAuth?.envNames.length) labels.push(provider.nativeAuth.envNames.join(' / '))
  return labels.join(' · ')
}
