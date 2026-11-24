import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import { EnvironmentAuthorizationError } from "../identity/auth.ts";
import { ExodusRpcGroup } from "../exodus/rpc.ts";
import { collaborationRpcs } from "./rpc/rpcCollaboration.ts";
import { delegationRpcs } from "./rpc/rpcDelegation.ts";
import { environmentSurfaceRpcs } from "./rpc/rpcEnvironmentSurfaces.ts";
import { executionRpcs } from "./rpc/rpcExecution.ts";
import { WS_METHODS } from "./rpc/rpcMethods.ts";
import { projectAndVcsRpcs } from "./rpc/rpcProjectAndVcs.ts";
import {
  WsServerRefreshProvidersRpc,
  WsSubscribeServerConfigRpc,
  serverRpcs,
} from "./rpc/rpcServer.ts";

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
  ...executionRpcs,
  ...delegationRpcs,
)
  .merge(ExodusRpcGroup)
  .middleware(RpcScopeAuthorization);
