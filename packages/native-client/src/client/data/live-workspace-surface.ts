import {
  parseWorkspaceResult,
  type SurfaceResult,
  type WorkspaceSurfaceMethod,
  type WorkspaceSurfacePort,
  type WorkspaceSurfaceResults,
} from '@exodus/protocol'
import type { NativeRpcCaller } from './host-rpc.ts'

async function callWorkspace<K extends WorkspaceSurfaceMethod>(
  rpc: NativeRpcCaller,
  method: K,
  request: unknown,
): Promise<WorkspaceSurfaceResults[K]> {
  try {
    const response = await rpc.call('/api', `exodus-workspace/${method}`, { args: { request } })
    if (!response.ok) {
      const code = response.error?.code ?? ''
      const reason = code === 'remote-access/denied' || code === 'gateway/bad-request'
        ? 'service_unavailable'
        : 'transport_error'
      return { status: 'unavailable', dataSource: 'live', reason } as WorkspaceSurfaceResults[K]
    }
    return parseWorkspaceResult(method, response.value)
  } catch {
    return { status: 'unavailable', dataSource: 'live', reason: 'transport_error' } as WorkspaceSurfaceResults[K]
  }
}

export function createLiveWorkspaceSurface(rpc: NativeRpcCaller): WorkspaceSurfacePort {
  return {
    dataSource: 'live',
    tree: request => callWorkspace(rpc, 'tree', request),
    readFile: request => callWorkspace(rpc, 'readFile', request),
    gitDiff: request => callWorkspace(rpc, 'gitDiff', request),
    ideContext: request => callWorkspace(rpc, 'ideContext', request),
    listDirectories: request => callWorkspace(rpc, 'listDirectories', request),
  }
}

function unwiredWorkspaceResult<T>(): Promise<SurfaceResult<T>> {
  return Promise.resolve({
    status: 'unavailable',
    dataSource: 'live',
    reason: 'service_unavailable',
  })
}

export const unwiredWorkspaceSurface: WorkspaceSurfacePort = {
  dataSource: 'live',
  tree: () => unwiredWorkspaceResult(),
  readFile: () => unwiredWorkspaceResult(),
  gitDiff: () => unwiredWorkspaceResult(),
  ideContext: () => unwiredWorkspaceResult(),
  listDirectories: () => unwiredWorkspaceResult(),
}
