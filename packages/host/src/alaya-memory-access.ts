import { botId, roomId, sourceRef, type MemoryRef, type SourceRef } from '@exodus/protocol'
import { isRetiredMemory } from './alaya-engine-schema.ts'
import type { AlayaAclKernel, AlayaWorkspaceId } from './alaya-ports.ts'
import type { AlayaCaller } from './alaya-source-access.ts'
import { HostError } from './errors.ts'
import type { HostStore } from './store.ts'

export const ownerMemoryCaller = { kind: 'owner_admin', scope: { kind: 'user_admin', lens: { kind: 'all' } } } as const

export function scopeForAlayaWorkspace(workspaceId: AlayaWorkspaceId) {
  return workspaceId.startsWith('exodus_room_')
    ? { kind: 'room_shared', roomId: roomId(workspaceId.slice('exodus_room_'.length)) } as const
    : { kind: 'bot', botId: botId(workspaceId.slice('exodus_bot_'.length)) } as const
}

export function authorizeAlayaMemory(
  store: HostStore, acl: AlayaAclKernel, caller: AlayaCaller,
  workspaceId: AlayaWorkspaceId, memoryRef: MemoryRef, pointers: readonly string[],
): readonly SourceRef[] | null {
  if (isRetiredMemory(store, memoryRef) || pointers.length === 0) return null
  const refs = new Set<SourceRef>()
  const lookup = store.db.prepare(`SELECT source_ref, source_version FROM alaya_sources
    WHERE workspace_id = ? AND (alaya_source_id = ? OR alaya_root_id = ? OR source_ref = ?)`)
  const latest = store.db.prepare('SELECT MAX(source_version) AS version FROM alaya_sources WHERE source_ref = ?')
  for (const pointer of pointers) {
    const rows = lookup.all(workspaceId, pointer, pointer, pointer) as { source_ref: string, source_version: number }[]
    if (rows.length === 0) return null
    for (const row of rows) {
      if ((latest.get(row.source_ref) as { version: number }).version !== row.source_version) return null
      refs.add(sourceRef(row.source_ref))
    }
  }
  const sourceRefs = [...refs]
  const candidate = { workspaceId, memoryRef, sourceRefs }
  try {
    const scope = scopeForAlayaWorkspace(workspaceId)
    acl.indexMemoryObject({
      ...candidate, scope, originGroup: scope.kind === 'bot' ? 'bot_understanding' : 'shared_knowledge',
      excerpt: '', body: '', updatedAt: null,
    })
  } catch (error) {
    if (error instanceof HostError) return null
    throw error
  }
  return acl.filterAuthorizedMemories(caller, [candidate]).allowed.length === 0 ? null : sourceRefs
}
