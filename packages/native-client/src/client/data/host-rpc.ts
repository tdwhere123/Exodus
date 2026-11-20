import { hostPort, type ExodusHostPort } from '@exodus/protocol'

export type NativeRpcCaller = {
  call(
    channel: string,
    endpoint: string,
    payload: unknown,
    signal?: AbortSignal,
  ): Promise<
    | { readonly ok: true, readonly value: unknown }
    | { readonly ok: false, readonly error: { readonly code?: string, readonly message?: string } }
  >
}

export function createLiveHostPort(rpc: NativeRpcCaller): ExodusHostPort {
  return hostPort('live', async (method, request) => {
    // Connection RPC carries Typert `args`; the Host command body is the `request` parameter.
    const result = await rpc.call('/api', `exodus/${method}`, { args: { request } })
    if (!result.ok) {
      const code = result.error?.code ? `${result.error.code}: ` : ''
      throw new Error(`${code}${result.error?.message ?? `Host RPC exodus/${method} rejected`}`)
    }
    return result.value
  })
}
