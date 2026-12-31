import { AutomationProposalToolName } from "@exodus/contracts/automation";
import { WorkflowPlanProposalToolName } from "@exodus/contracts/workflow";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { isExodusMcpToolAllowed } from "@exodus/provider-core/server/toolCeiling";

import {
  EventReadToolName,
  EventSearchToolName,
  ExtensionAssistantToolName,
  ExternalMcpCallName,
  ExternalMcpToolsName,
  FileDraftToolName,
  HostsListToolName,
  ManagedSkillFileToolName,
  MatterToolName,
  ContinueContextToolName,
  OrganizeDocumentsToolName,
  PublicFeedToolName,
  RemoteWorkerAcceptToolName,
  RemoteWorkerStatusToolName,
  RemoteWorkerAnswerToolName,
  RemoteWorkerStopToolName,
  RemoteWorkspaceInspectToolName,
  RemoteWorkspaceReadToolName,
  RequestProjectAccessToolName,
  RoomInviteMemberToolName,
  RoomInviteRosterToolName,
  RoomReplyToInviterToolName,
  TOOL_SEARCH_NAME,
  type ExodusToolCatalog,
  type ExodusToolCatalogEntry,
  type ExodusToolCategory,
} from "../../tool-policy/toolCatalog.ts";

export type ToolExposureTier = "direct" | "deferred" | "forbidden";

export type PolicySessionKind = ExecutionCallerContext["kind"] | "native_thread" | "outside_client";

export type McpToolExposureMode = "deferred" | "catalog" | "direct" | "default";

export interface ToolExposureSessionContext {
  readonly kind: PolicySessionKind;
  readonly projectId: ProjectId | null;
  readonly isMainBot: boolean;
  readonly hasActiveProjectGrant: boolean;
  readonly deferredToolSearchEnabled: boolean;
  readonly allowedToolIds: ReadonlySet<string> | undefined;
  readonly failClosed?: boolean;
}

const PROJECT_SCOPED_CATEGORIES: ReadonlySet<ExodusToolCategory> = new Set([
  "project_orchestration",
  "project_repository",
  "project_pull_request",
  "project_issue",
  "project_preview",
  "project_device",
]);

const PERSONA_BEARING_KINDS: ReadonlySet<PolicySessionKind> = new Set([
  "bot_main",
  "room_member",
  "bot_fork",
]);

export function isExodusExecutionKind(kind: PolicySessionKind): boolean {
  return PERSONA_BEARING_KINDS.has(kind) || kind === "ephemeral_worker";
}

export function parseMcpToolExposureMode(
  headerValue: string | ReadonlyArray<string> | undefined,
): McpToolExposureMode {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  switch (raw?.trim()) {
    case "deferred":
      return "deferred";
    case "catalog":
      return "catalog";
    case "direct":
      return "direct";
    default:
      return "default";
  }
}

function resolveNamedToolExposureTier(
  entry: ExodusToolCatalogEntry,
  session: ToolExposureSessionContext,
  toolName: string,
): ToolExposureTier | undefined {
  if (
    toolName === RemoteWorkerAcceptToolName ||
    toolName === RemoteWorkerStatusToolName ||
    toolName === RemoteWorkerStopToolName ||
    toolName === RemoteWorkerAnswerToolName ||
    toolName === RemoteWorkspaceInspectToolName
  ) {
    return session.kind === "outside_client" ? "direct" : "forbidden";
  }
  if (toolName === ContinueContextToolName) {
    return session.kind === "bot_main" && session.allowedToolIds !== undefined
      ? "direct"
      : "forbidden";
  }
  if (toolName === HostsListToolName) {
    return PERSONA_BEARING_KINDS.has(session.kind) ? "direct" : "forbidden";
  }
  if (toolName === RemoteWorkspaceReadToolName) {
    return PERSONA_BEARING_KINDS.has(session.kind) && session.allowedToolIds !== undefined
      ? "deferred"
      : "forbidden";
  }
  if (toolName === RequestProjectAccessToolName) {
    return session.kind === "bot_main" || session.kind === "room_member" ? "direct" : "forbidden";
  }
  if (
    toolName === RoomInviteMemberToolName ||
    toolName === RoomInviteRosterToolName ||
    toolName === RoomReplyToInviterToolName
  ) {
    return session.kind === "room_member" && session.allowedToolIds !== undefined
      ? "direct"
      : "forbidden";
  }
  if (
    toolName === AutomationProposalToolName ||
    toolName === ExtensionAssistantToolName ||
    toolName === MatterToolName ||
    toolName === PublicFeedToolName
  ) {
    return session.kind === "bot_main" && session.allowedToolIds !== undefined
      ? "deferred"
      : "forbidden";
  }
  if (
    toolName === ExternalMcpToolsName ||
    toolName === ExternalMcpCallName ||
    toolName === ManagedSkillFileToolName
  ) {
    return isExodusExecutionKind(session.kind) &&
      session.allowedToolIds !== undefined &&
      (session.kind !== "ephemeral_worker" || entry.allowEphemeralWorker)
      ? "deferred"
      : "forbidden";
  }
  if (toolName === EventSearchToolName || toolName === EventReadToolName) {
    if (session.allowedToolIds === undefined) return "forbidden";
    if (PERSONA_BEARING_KINDS.has(session.kind)) return "deferred";
    if (session.kind === "ephemeral_worker" && entry.allowEphemeralWorker) return "direct";
    return "forbidden";
  }
  if (toolName === OrganizeDocumentsToolName) {
    return PERSONA_BEARING_KINDS.has(session.kind) && session.allowedToolIds !== undefined
      ? "deferred"
      : "forbidden";
  }
  if (toolName === WorkflowPlanProposalToolName) {
    return session.kind === "bot_main" && session.allowedToolIds !== undefined
      ? "deferred"
      : "forbidden";
  }
  if (toolName === FileDraftToolName) {
    return PERSONA_BEARING_KINDS.has(session.kind) &&
      session.projectId !== null &&
      session.hasActiveProjectGrant
      ? "deferred"
      : "forbidden";
  }
  return undefined;
}

export function resolveToolExposureTier(
  catalog: ExodusToolCatalog,
  session: ToolExposureSessionContext,
  toolName: string,
): ToolExposureTier {
  if (session.failClosed === true) return "forbidden";
  const entry = catalog.byName.get(toolName);
  if (entry === undefined) return "forbidden";
  if (entry.category === "discovery") {
    if (session.kind === "outside_client" || !session.deferredToolSearchEnabled) {
      return "forbidden";
    }
    if (
      session.allowedToolIds !== undefined &&
      !isExodusMcpToolAllowed(session.allowedToolIds, toolName)
    ) {
      return "forbidden";
    }
    return "direct";
  }

  if (
    session.allowedToolIds !== undefined &&
    !isExodusMcpToolAllowed(session.allowedToolIds, toolName)
  ) {
    return "forbidden";
  }
  const namedTier = resolveNamedToolExposureTier(entry, session, toolName);
  if (namedTier !== undefined) return namedTier;
  if (entry.category === "persona_self_write") {
    return PERSONA_BEARING_KINDS.has(session.kind) ? "direct" : "forbidden";
  }
  if (entry.category === "conversation_history") {
    return PERSONA_BEARING_KINDS.has(session.kind) ? "direct" : "forbidden";
  }
  if (entry.category === "bot_management") {
    return session.kind === "bot_main" && session.isMainBot ? "direct" : "forbidden";
  }
  if (entry.category === "worker_dispatch") {
    if (!PERSONA_BEARING_KINDS.has(session.kind)) return "forbidden";
    return session.projectId === null || session.hasActiveProjectGrant ? "deferred" : "forbidden";
  }
  // Exodus bindings admit Workers only through `exodus_start_worker`.
  // Native ADE `delegate_task` stays on `native_thread` / outside clients.
  if (toolName === "delegate_task" && isExodusExecutionKind(session.kind)) {
    return "forbidden";
  }
  if (session.kind === "outside_client") return "direct";
  if (session.kind === "native_thread") {
    return entry.nativeDirect ? "direct" : "deferred";
  }
  if (session.kind === "ephemeral_worker" && !entry.allowEphemeralWorker) return "forbidden";
  // Standing frozen admission never includes task_status. A wake snapshot is the only writer
  // that puts it in allowedToolIds; an open project grant is not a grant for this tool.
  if (toolName === "task_status" && isExodusExecutionKind(session.kind)) {
    if (session.allowedToolIds === undefined) return "forbidden";
    if (PERSONA_BEARING_KINDS.has(session.kind) && session.projectId === null) return "direct";
    return session.projectId !== null && session.hasActiveProjectGrant ? "deferred" : "forbidden";
  }
  if (entry.category === "conversation_core") return "direct";
  if (
    entry.category === "conversation_rich" ||
    entry.category === "conversation_attachment" ||
    entry.category === "appearance_and_environment"
  ) {
    return "deferred";
  }
  if (PROJECT_SCOPED_CATEGORIES.has(entry.category)) {
    return session.projectId !== null && session.hasActiveProjectGrant ? "deferred" : "forbidden";
  }
  return "forbidden";
}

export function isToolCallableByPolicy(
  catalog: ExodusToolCatalog,
  session: ToolExposureSessionContext,
  toolName: string,
): boolean {
  return resolveToolExposureTier(catalog, session, toolName) !== "forbidden";
}

export function isToolSearchableByPolicy(
  catalog: ExodusToolCatalog,
  session: ToolExposureSessionContext,
  toolName: string,
): boolean {
  return (
    toolName !== TOOL_SEARCH_NAME &&
    resolveToolExposureTier(catalog, session, toolName) !== "forbidden"
  );
}

export function isToolListedByPolicy(
  catalog: ExodusToolCatalog,
  session: ToolExposureSessionContext,
  toolName: string,
  options: {
    readonly mode: McpToolExposureMode;
    readonly isDeferredLoaded: boolean;
  },
): boolean {
  const tier = resolveToolExposureTier(catalog, session, toolName);
  if (tier === "forbidden") return false;
  if (toolName === TOOL_SEARCH_NAME) {
    return options.mode === "deferred";
  }
  switch (options.mode) {
    case "direct":
      return tier === "direct";
    case "deferred":
      return tier === "direct" || options.isDeferredLoaded;
    case "catalog":
      return true;
    case "default":
      return isExodusExecutionKind(session.kind) ? tier === "direct" : true;
  }
}

export function listDirectToolNamesForSession(
  catalog: ExodusToolCatalog,
  session: ToolExposureSessionContext,
  toolNames: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return toolNames.filter(
    (name) =>
      name !== TOOL_SEARCH_NAME && resolveToolExposureTier(catalog, session, name) === "direct",
  );
}
