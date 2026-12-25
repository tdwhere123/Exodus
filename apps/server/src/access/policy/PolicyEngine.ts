/** Single Policy Decision Point (PDP) for Exodus server. Callers outside `access/policy/**` must use this entry. */
import type { AuthorizationDecision } from "@exodus/contracts/access";
import type { BotProjectGrant } from "@exodus/contracts/protocol/identity";
import {
  allowDecision,
  denyDecision,
  isAllowedDecision,
  isDeniedDecision,
  type PolicyDecision,
} from "./internal/decision.ts";
import {
  assertAllProjectsList,
  authorizeMcpTarget,
  isMcpTargetVisible,
  McpObservationRuleAuthorizer,
  requireNativeProjectCreation,
  type McpObservationRuleAuthorizerFn,
} from "./internal/mcpAuthorization.ts";
import {
  EnvironmentAuthPolicy,
  environmentAuthPolicyLayer,
  makeEnvironmentAuthPolicy,
  requiredScopeForDeviceList,
  requiredScopeForRpcMethod,
  RPC_REQUIRED_SCOPES,
  rpcAuthorizationError,
  rpcAuthorizationLayer,
} from "./internal/rpcAndAuthPolicy.ts";
import {
  applyWorkerToolCeiling,
  projectWorkTools,
  restrictLiveTools,
  restrictProjectTools,
  workerProjectReadTools,
} from "./internal/toolAccess.ts";
import {
  isExodusExecutionKind,
  isToolCallableByPolicy,
  isToolListedByPolicy,
  isToolSearchableByPolicy,
  listDirectToolNamesForSession,
  parseMcpToolExposureMode,
  resolveToolExposureTier,
  type McpToolExposureMode,
  type PolicySessionKind,
  type ToolExposureSessionContext,
  type ToolExposureTier,
} from "./internal/toolExposure.ts";
import {
  AllowManagedNamedProject,
  checkProjectAccessDirectory,
  checkProjectWorkspaceAdmission,
  makeIsServerInternalPath,
  projectWorkspaceRejection,
  validateTrackedFolderEntries,
  type ProjectWorkspaceAdmissionOptions,
} from "./internal/workspaceBoundary.ts";

export {
  // Unified decision contract
  allowDecision,
  denyDecision,
  isAllowedDecision,
  isDeniedDecision,
  type PolicyDecision,
  // 1. Workspace & server-internal path boundary
  AllowManagedNamedProject,
  checkProjectAccessDirectory,
  checkProjectWorkspaceAdmission,
  makeIsServerInternalPath,
  projectWorkspaceRejection,
  validateTrackedFolderEntries,
  type ProjectWorkspaceAdmissionOptions,
  // 2. Tool access, live restriction & worker ceiling
  applyWorkerToolCeiling,
  projectWorkTools,
  restrictProjectTools,
  workerProjectReadTools,
  // 3. Tool exposure & callability policy
  isExodusExecutionKind,
  isToolCallableByPolicy,
  isToolListedByPolicy,
  isToolSearchableByPolicy,
  listDirectToolNamesForSession,
  parseMcpToolExposureMode,
  resolveToolExposureTier,
  type McpToolExposureMode,
  type PolicySessionKind,
  type ToolExposureSessionContext,
  type ToolExposureTier,
  // 4. MCP target & operation authorization
  assertAllProjectsList,
  authorizeMcpTarget,
  isMcpTargetVisible,
  McpObservationRuleAuthorizer,
  requireNativeProjectCreation,
  type McpObservationRuleAuthorizerFn,
  // 5. RPC scope & environment auth policy
  requiredScopeForDeviceList,
  requiredScopeForRpcMethod,
  RPC_REQUIRED_SCOPES,
  rpcAuthorizationError,
};

/**
 * Grouped PolicyEngine PDP facade for callers that prefer domain-namespaced calls.
 */
export const PolicyEngine = {
  projectGrants: {
    authorize(grant: Pick<BotProjectGrant, "status"> | undefined): AuthorizationDecision {
      if (!grant) return { decision: "deny", reason: "project_grant_missing" };
      if (grant.status !== "active") return { decision: "deny", reason: "project_grant_revoked" };
      return { decision: "allow", subject: "exodus" };
    },
  },
  workspace: {
    checkAdmission: checkProjectWorkspaceAdmission,
    checkAccessDirectory: checkProjectAccessDirectory,
    projectWorkspaceRejection,
    validateTrackedFolderEntries,
    makeIsServerInternalPath,
  },
  tools: {
    restrictProjectTools,
    restrictLiveTools,
    applyWorkerToolCeiling,
    resolveExposureTier: resolveToolExposureTier,
    isCallable: isToolCallableByPolicy,
    isSearchable: isToolSearchableByPolicy,
    isListed: isToolListedByPolicy,
    listDirectNames: listDirectToolNamesForSession,
    parseExposureMode: parseMcpToolExposureMode,
    isExodusExecutionKind,
  },
  mcp: {
    authorizeTarget: authorizeMcpTarget,
    isTargetVisible: isMcpTargetVisible,
    requireNativeProjectCreation,
    assertAllProjectsList,
  },
  rpc: {
    requiredScopeForMethod: requiredScopeForRpcMethod,
    requiredScopeForDeviceList,
    authorizationError: rpcAuthorizationError,
    layer: rpcAuthorizationLayer,
    REQUIRED_SCOPES: RPC_REQUIRED_SCOPES,
  },
  auth: {
    EnvironmentAuthPolicy,
    make: makeEnvironmentAuthPolicy,
    layer: environmentAuthPolicyLayer,
  },
} as const;
