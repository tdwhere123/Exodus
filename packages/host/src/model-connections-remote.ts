import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService, type InvocationDescriptor } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import {
  MODEL_CONNECTION_METHODS,
  parseModelConnectionRequest,
  parseModelConnectionResult,
  type ModelConnectionMethod,
  type ModelConnectionRequests,
} from '@exodus/protocol'
import { ModelConnectionsController } from './configurable-llm-adapter.ts'
import type { DeepSeekAccountBridgeConfig } from './deepseek-account-bridge.ts'
import type { NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

export type MountedModelConnections = {
  readonly controller: ModelConnectionsController
  readonly ready: Promise<void>
  dispose(): Promise<void>
}

/** Dedicated Typert namespace `exodus-models` for provider/credential configuration. */
export function mountModelConnections(
  ctx: Context,
  store: HostStore,
  native: NativeRuntime,
  accountConfig?: DeepSeekAccountBridgeConfig,
): MountedModelConnections {
  const controller = new ModelConnectionsController(ctx, store, native, accountConfig)
  const fiber = ctx.plugin({
    name: 'exodus-models-remote',
    inject: ['typert'],
    apply(child: Context) {
      new ExodusModelsRemote(child, controller)
      const invocations: InvocationDescriptor[] = MODEL_CONNECTION_METHODS.map(modelInvocation)
      child.typert.register({
        package: '@exodus/host-models',
        face: 'host',
        schemas: [],
        model: { services: [], events: [], objects: [] },
        invocations,
      })
    },
  })
  return {
    controller,
    ready: Promise.resolve(fiber).then(() => controller.ready),
    async dispose() {
      await fiber.dispose()
      await controller.dispose()
    },
  }
}

class ExodusModelsRemote extends TypertRemoteService {
  constructor(ctx: Context, private readonly controller: ModelConnectionsController) {
    super(ctx, 'exodusModelsRemote', { namespace: 'exodus-models' })
  }

  async invokeModelCommand(request: unknown): Promise<unknown> {
    const invocation = this.requireOwner()
    const method = invocation.request.method as ModelConnectionMethod
    await this.controller.ready
    return dispatch(this.controller, method, request)
  }

  private requireOwner(): NonNullable<Context['invocation']> {
    const invocation = this.ctx.invocation
    if (invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'trusted owner principal required', {})
    }
    return invocation
  }
}

function modelInvocation(method: ModelConnectionMethod): InvocationDescriptor {
  return {
    id: `@exodus/host#models.${method}`,
    service: 'exodusModelsRemote',
    namespace: 'exodus-models',
    method,
    implementation: 'invokeModelCommand',
    invocation: { kind: 'direct' },
    parameters: [{
      name: 'request',
      wire: 'request',
      source: 'json',
      codec: {
        mode: 'strict',
        typeSymbol: `ModelConnectionRequests[${method}]`,
        create: () => ({ parse: value => parseModelConnectionRequest(method, value) }),
      },
    }],
    result: {
      mode: 'strict',
      typeSymbol: `ModelConnectionResults[${method}]`,
      create: () => ({ parse: value => parseModelConnectionResult(method, value) }),
    },
  }
}

function dispatch<K extends ModelConnectionMethod>(
  controller: ModelConnectionsController,
  method: K,
  value: unknown,
): Promise<unknown> {
  const request = parseModelConnectionRequest(method, value)
  const input = <M extends ModelConnectionMethod>(_: M) => request as unknown as ModelConnectionRequests[M]
  switch (method) {
    case 'listConnections': return controller.listConnections()
    case 'setApiKey': return controller.setApiKey(input('setApiKey'))
    case 'clearApiKey': return controller.clearApiKey(input('clearApiKey'))
    case 'saveRoute': return controller.saveRoute(input('saveRoute'))
    case 'deleteCustomRoute': return controller.deleteCustomRoute(input('deleteCustomRoute'))
    case 'testConnection': return controller.testConnection(input('testConnection'))
    case 'importCredentialFile': return controller.importCredentialFile(input('importCredentialFile'))
    case 'getAccountState': return controller.getAccountState()
    case 'startAccountSignIn': return controller.startAccountSignIn(input('startAccountSignIn'))
    case 'cancelAccountSignIn': return controller.cancelAccountSignIn(input('cancelAccountSignIn'))
    case 'signOutAccount': return controller.signOutAccount()
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    exodusModelsRemote: ExodusModelsRemote
  }
}
