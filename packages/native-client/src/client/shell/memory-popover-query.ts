import type { MemoryPage, MemoryScope, MemorySurfacePort, SurfaceResult } from '@exodus/protocol'

type MemoryResult = SurfaceResult<MemoryPage>

type QueryKey = {
  readonly principal: string
  readonly scopeKey: string
  readonly grantVersion: number | null
  readonly viewGeneration: number
}
export type MemoryPopoverQueryState = {
  readonly key: QueryKey
  readonly result: MemoryResult | null
  readonly loadingMore: boolean
}

export function memoryScopeKey(scope: MemoryScope): string {
  if (scope.kind === 'bot') return JSON.stringify([scope.kind, scope.botId])
  if (scope.kind === 'room_shared') return JSON.stringify([scope.kind, scope.roomId])
  return JSON.stringify([scope.kind, scope.lens])
}

export function memoryQueryNotice(result: Exclude<MemoryResult, { status: 'ok' }>): string {
  if (result.status === 'denied') return '无权查看此范围'
  if (result.reason === 'alaya_not_configured') return '长期记忆未开启'
  if (result.reason === 'alaya_not_connected') return 'Alaya 未连接'
  if (result.reason === 'version_mismatch') return '记忆授权或数据版本已变更'
  return '暂时无法读取记忆'
}

export function formatMemoryTime(updatedAt: number | null): string {
  if (updatedAt === null) return '时间未标明'
  const date = new Date(updatedAt)
  if (Number.isNaN(date.getTime())) return '时间不可核实'
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function createMemoryPopoverQuery(port: MemorySurfacePort) {
  const principal = `owner:${port.dataSource}`
  const grants = new Map<string, number | null>()
  let generation = 0

  return {
    start(scope: MemoryScope, query: string, onChange: (state: MemoryPopoverQueryState) => void) {
      const scopeKey = memoryScopeKey(scope)
      const viewGeneration = ++generation
      let key: QueryKey = { principal, scopeKey, grantVersion: grants.get(scopeKey) ?? null, viewGeneration }
      let result: MemoryResult | null = null
      let pending = false
      const isCurrent = () => generation === viewGeneration
      const unavailable = (reason: 'transport_error' | 'version_mismatch'): MemoryResult =>
        ({ status: 'unavailable', reason, dataSource: port.dataSource })
      const publish = (loadingMore = false) => onChange({ key, result, loadingMore })

      const load = async (continuation: string | null, refetched = false): Promise<void> => {
        if (!isCurrent() || pending) return
        pending = true
        publish(continuation !== null)
        let page: MemoryResult
        try {
          page = query ? await port.search(scope, query, continuation) : await port.listRecent(scope, 5)
        } catch {
          page = unavailable('transport_error')
        }
        if (!isCurrent()) return
        pending = false
        if (page.status === 'ok') {
          if (scope.kind !== 'user_admin' && page.value.items.some(item => memoryScopeKey(item.scope) !== key.scopeKey)) {
            page = unavailable('version_mismatch')
          } else {
            const { grantVersion } = page.value
            const previous = grants.get(scopeKey)
            grants.set(scopeKey, grantVersion)
            key = { ...key, grantVersion }
            if (previous !== undefined && previous !== grantVersion) {
              result = null
              if (!refetched) return load(null, true)
              page = unavailable('version_mismatch')
            }
          }
        }
        if (page.status === 'ok' && result?.status === 'ok' && continuation !== null) {
          const previous = result.value
          const items = new Map(previous.items.map(item => [item.memoryRef, item]))
          for (const item of page.value.items) items.set(item.memoryRef, item)
          const completeness = [previous.completeness, page.value.completeness].includes('partial') ? 'partial'
            : [previous.completeness, page.value.completeness].includes('unknown') ? 'unknown' : 'complete'
          page = { ...page, value: { ...page.value, items: [...items.values()], completeness } }
        }
        result = page
        publish()
      }

      return {
        loadFirst: () => load(null),
        loadMore: () => {
          if (result?.status === 'ok' && result.value.continuation !== null) return load(result.value.continuation)
        },
        cancel: () => { if (isCurrent()) generation++ },
      }
    },
  }
}
