import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService, type InvocationDescriptor } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import {
  WORKSPACE_SURFACE_METHODS,
  parseWorkspaceRequest,
  parseWorkspaceResult,
  type WorkspaceSurfaceMethod,
  type WorkspaceSurfaceRequests,
} from '@exodus/protocol'
import type { ExodusHost } from './plugin.ts'
import { listDirectories } from './workspace-directories.ts'
import {
  readWorkspaceFile,
  readWorkspaceGitDiffView,
  readWorkspaceIdeContext,
  readWorkspaceTree,
} from './workspace-surface.ts'

/** Dedicated Typert namespace `exodus-workspace` for authorized read-only IDE & @file workspace reads. */
export function mountWorkspaceRemote(ctx: Context, host: ExodusHost) {
  return ctx.plugin({
    name: 'exodus-workspace-remote',
    inject: ['typert'],
    apply(child: Context) {
      new ExodusWorkspaceRemote(child, host)
      const invocations: InvocationDescriptor[] = WORKSPACE_SURFACE_METHODS.map(workspaceInvocation)
      child.typert.register({
        package: '@exodus/workspace',
        face: 'host',
        schemas: [],
        model: { services: [], events: [], objects: [] },
        invocations,
      })
    },
  })
}

class ExodusWorkspaceRemote extends TypertRemoteService {
  constructor(ctx: Context, private readonly host: ExodusHost) {
    super(ctx, 'exodusWorkspaceRemote', { namespace: 'exodus-workspace' })
  }

  async invokeWorkspace(request: unknown): Promise<unknown> {
    const invocation = this.requireOwner()
    const method = invocation.request.method as WorkspaceSurfaceMethod
    await this.host.ready
    return dispatchWorkspace(this.host, method, request)
  }

  private requireOwner(): NonNullable<Context['invocation']> {
    const invocation = this.ctx.invocation
    if (invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'trusted owner principal required', {})
    }
    return invocation
  }
}

function workspaceInvocation(method: WorkspaceSurfaceMethod): InvocationDescriptor {
  return {
    id: `@exodus/workspace#${method}`,
    service: 'exodusWorkspaceRemote',
    namespace: 'exodus-workspace',
    method,
    implementation: 'invokeWorkspace',
    invocation: { kind: 'direct' },
    parameters: [{
      name: 'request',
      wire: 'request',
      source: 'json',
      codec: {
        mode: 'strict',
        typeSymbol: `WorkspaceSurfaceRequests[${method}]`,
        create: () => ({ parse: value => parseWorkspaceRequest(method, value) }),
      },
    }],
    result: {
      mode: 'strict',
      typeSymbol: `WorkspaceSurfaceResults[${method}]`,
      create: () => ({ parse: value => parseWorkspaceResult(method, value) }),
    },
  }
}

function dispatchWorkspace<K extends WorkspaceSurfaceMethod>(
  host: ExodusHost,
  method: K,
  value: unknown,
): unknown {
  const request = parseWorkspaceRequest(method, value)
  const input = <M extends WorkspaceSurfaceMethod>(_: M) => request as unknown as WorkspaceSurfaceRequests[M]
  switch (method) {
    case 'tree': return readWorkspaceTree(host, input('tree'))
    case 'readFile': return readWorkspaceFile(host, input('readFile'))
    case 'gitDiff': return readWorkspaceGitDiffView(host, input('gitDiff'))
    case 'ideContext': return readWorkspaceIdeContext(host, input('ideContext'))
    case 'listDirectories': return listDirectories(host, input('listDirectories'))
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    exodusWorkspaceRemote: ExodusWorkspaceRemote
  }
}
