import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { ExodusRpcGroup } from "./exodus/rpc.ts";
import { collaborationRpcs } from "./transport/rpcCollaboration.ts";
import { environmentSurfaceRpcs } from "./transport/rpcEnvironmentSurfaces.ts";
import { WS_METHODS } from "./transport/rpcMethods.ts";
import { orchestrationRpcs } from "./transport/rpcOrchestration.ts";
import { projectAndVcsRpcs } from "./transport/rpcProjectAndVcs.ts";
import {
  WsServerRefreshProvidersRpc,
  WsSubscribeServerConfigRpc,
  serverRpcs,
} from "./transport/rpcServer.ts";

export { WS_METHODS, WsServerRefreshProvidersRpc, WsSubscribeServerConfigRpc };

export class RpcScopeAuthorization extends RpcMiddleware.Service<RpcScopeAuthorization>()(
  "t3/contracts/RpcScopeAuthorization",
  { error: EnvironmentAuthorizationError },
) {}

export const WsRpcGroup = RpcGroup.make(
  ...collaborationRpcs,
  ...serverRpcs,
  ...projectAndVcsRpcs,
  ...environmentSurfaceRpcs,
  ...orchestrationRpcs,
)
  .merge(ExodusRpcGroup)
  .middleware(RpcScopeAuthorization);
