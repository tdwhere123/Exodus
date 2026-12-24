import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import { EnvironmentAuthorizationError } from "../../access/session/auth.ts";
import { ExodusCommandRpcGroup, ExodusQueryRpcGroup } from "./exodusRpc.ts";
import { collaborationRpcs } from "./rpcCollaboration.ts";
import { executionHostRpcs } from "./rpcExecutionHosts.ts";
import { WsSecretsAnswerRequestRpc, workflowRpcs } from "./rpcDelegation.ts";
import { previewAndDeviceRpcs, terminalRpcs } from "./rpcEnvironmentSurfaces.ts";
import { executionRpcs } from "./rpcExecution.ts";
import { WS_METHODS } from "../command/rpcMethods.ts";
import { gitAndReviewRpcs, projectWorkspaceRpcs, sourceControlRpcs } from "./rpcProjectAndVcs.ts";
import { workspaceCollaborationRpcs } from "./rpcWorkspaceCollaboration.ts";
import { WORKSPACE_COLLAB_METHODS } from "../../workspace/files/collaboration.ts";
import {
  WsServerRefreshProvidersRpc,
  WsSubscribeServerConfigRpc,
  accountRpcs,
  serverRpcs,
  serverSelfUpdateRpcs,
} from "./rpcServer.ts";

export {
  WORKSPACE_COLLAB_METHODS,
  WS_METHODS,
  WsServerRefreshProvidersRpc,
  WsSubscribeServerConfigRpc,
};

export class RpcScopeAuthorization extends RpcMiddleware.Service<RpcScopeAuthorization>()(
  "t3/contracts/RpcScopeAuthorization",
  { error: EnvironmentAuthorizationError },
) {}

export const CollaborationRpcGroup = RpcGroup.make(
  ...collaborationRpcs,
  ...executionHostRpcs,
  ...workflowRpcs,
  ...sourceControlRpcs,
).middleware(RpcScopeAuthorization);

export const ProjectWorkspaceRpcGroup = RpcGroup.make(...projectWorkspaceRpcs).middleware(
  RpcScopeAuthorization,
);

export const GitTerminalRpcGroup = RpcGroup.make(...gitAndReviewRpcs, ...terminalRpcs).middleware(
  RpcScopeAuthorization,
);

export const AccountRpcGroup = RpcGroup.make(...accountRpcs).middleware(RpcScopeAuthorization);

export const WorkspaceCollaborationRpcGroup = RpcGroup.make(
  ...workspaceCollaborationRpcs,
).middleware(RpcScopeAuthorization);

export const ServerSelfUpdateRpcGroup = RpcGroup.make(...serverSelfUpdateRpcs).middleware(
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
  WorkspaceCollaborationRpcGroup,
  GitTerminalRpcGroup,
  SystemDevicePreviewRpcGroup,
  AccountRpcGroup,
  OrchestrationRpcGroup,
  AuthorizedExodusCommandRpcGroup,
  AuthorizedExodusQueryRpcGroup,
] as const;

export const WsRpcGroup = RpcGroup.make().merge(...WS_DOMAIN_RPC_GROUPS);
