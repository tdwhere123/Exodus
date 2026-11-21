import {
  parseModelConnectionResult,
  type ModelConnectionMethod,
  type ModelConnectionRequests,
  type ModelConnectionResults,
  type ModelConnectionsSurfacePort,
  type SurfaceResult,
} from '@exodus/protocol'
import type { NativeRpcCaller } from './host-rpc.ts'

async function invokeModelRpc<K extends ModelConnectionMethod>(
  rpc: NativeRpcCaller,
  method: K,
  request: ModelConnectionRequests[K],
): Promise<SurfaceResult<ModelConnectionResults[K]>> {
  try {
    const result = await rpc.call('/api', `exodus-models/${method}`, { args: { request } })
    if (!result.ok) {
      const code = result.error?.code ?? ''
      const message = result.error?.message ?? `Model RPC exodus-models/${method} rejected`
      if (code === 'gateway/not-found' || code === 'gateway/unavailable') {
        return { status: 'unavailable', dataSource: 'live', reason: 'service_unavailable' }
      }
      return { status: 'denied', dataSource: 'live', reason: message }
    }
    return {
      status: 'ok',
      dataSource: 'live',
      value: parseModelConnectionResult(method, result.value),
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { status: 'denied', dataSource: 'live', reason }
  }
}

export function createLiveModelConnectionsSurface(rpc: NativeRpcCaller): ModelConnectionsSurfacePort {
  return {
    dataSource: 'live',
    listConnections: () => invokeModelRpc(rpc, 'listConnections', {}),
    setApiKey: request => invokeModelRpc(rpc, 'setApiKey', request),
    clearApiKey: request => invokeModelRpc(rpc, 'clearApiKey', request),
    saveRoute: request => invokeModelRpc(rpc, 'saveRoute', request),
    deleteCustomRoute: request => invokeModelRpc(rpc, 'deleteCustomRoute', request),
    testConnection: request => invokeModelRpc(rpc, 'testConnection', request),
    importCredentialFile: request => invokeModelRpc(rpc, 'importCredentialFile', request),
    getAccountState: () => invokeModelRpc(rpc, 'getAccountState', {}),
    startAccountSignIn: request => invokeModelRpc(rpc, 'startAccountSignIn', request),
    cancelAccountSignIn: request => invokeModelRpc(rpc, 'cancelAccountSignIn', request),
    signOutAccount: () => invokeModelRpc(rpc, 'signOutAccount', {}),
  }
}
