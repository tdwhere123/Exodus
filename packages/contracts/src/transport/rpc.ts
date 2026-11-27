import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import { EnvironmentAuthorizationError } from "../identity/auth.ts";
import { ExodusCommandRpcGroup, ExodusQueryRpcGroup } from "../exodus/rpc.ts";
import { collaborationRpcs } from "./rpc/rpcCollaboration.ts";
import { WsSecretsAnswerRequestRpc, workflowAndScheduledTaskRpcs } from "./rpc/rpcDelegation.ts";
import { previewAndDeviceRpcs, terminalRpcs } from "./rpc/rpcEnvironmentSurfaces.ts";
import { executionRpcs } from "./rpc/rpcExecution.ts";
import { WS_METHODS } from "./rpc/rpcMethods.ts";
import { gitAndReviewRpcs, projectWorkspaceRpcs, sourceControlRpcs } from "./rpc/rpcProjectAndVcs.ts";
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

export const CollaborationRpcGroup = RpcGroup.make(
  ...collaborationRpcs,
  ...workflowAndScheduledTaskRpcs,
  ...sourceControlRpcs,
).middleware(RpcScopeAuthorization);

export const ProjectWorkspaceRpcGroup = RpcGroup.make(...projectWorkspaceRpcs).middleware(
  RpcScopeAuthorization,
);

export const GitTerminalRpcGroup = RpcGroup.make(...gitAndReviewRpcs, ...terminalRpcs).middleware(
  RpcScopeAuthorization,
);

export const SystemDevicePreviewRpcGroup = RpcGroup.make(
  ...serverRpcs,
  ...previewAndDeviceRpcs,
).middleware(RpcScopeAuthorization);

export const OrchestrationRpcGroup = RpcGroup.make(
  ...executionRpcs,
  WsSecretsAnswerRequestRpc,
).middleware(RpcScopeAuthorization);

export const AuthorizedExodusCommandRpcGroup =
  ExodusCommandRpcGroup.middleware(RpcScopeAuthorization);
export const AuthorizedExodusQueryRpcGroup = ExodusQueryRpcGroup.middleware(RpcScopeAuthorization);

export const WS_DOMAIN_RPC_GROUPS = [
  CollaborationRpcGroup,
  ProjectWorkspaceRpcGroup,
  GitTerminalRpcGroup,
  SystemDevicePreviewRpcGroup,
  OrchestrationRpcGroup,
  AuthorizedExodusCommandRpcGroup,
  AuthorizedExodusQueryRpcGroup,
] as const;

export const WsRpcGroup = RpcGroup.make().merge(...WS_DOMAIN_RPC_GROUPS);
