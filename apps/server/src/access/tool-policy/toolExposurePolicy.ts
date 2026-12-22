import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { isExodusMcpToolAllowed } from "@exodus/provider-core/server/toolCeiling";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const TOOL_SEARCH_NAME = "tool_search";
export const RoomInviteMemberToolName = "exodus_room_invite_member";
export const RoomInviteRosterToolName = "exodus_room_invite_recipients";
export const RoomReplyToInviterToolName = "exodus_room_reply_to_inviter";
export const StartWorkerToolName = "exodus_start_worker";
export const RequestProjectAccessToolName = "exodus_request_project_access";
export const ExtensionAssistantToolName = "exodus_extensions";
export const MatterToolName = "exodus_matters";
export const ManagedSkillFileToolName = "exodus_skill_file";
export const ExternalMcpToolsName = "exodus_mcp_tools";
export const ExternalMcpCallName = "exodus_mcp_call";
export const OrganizeDocumentsToolName = "exodus_organize_documents";
export const FileDraftToolName = "exodus_file_draft";
export const HostsListToolName = "exodus_hosts_list";
export const RemoteWorkspaceReadToolName = "exodus_remote_workspace_read";
export const RemoteWorkspaceInspectToolName = "exodus_remote_workspace_inspect";
export const RemoteWorkerAcceptToolName = "exodus_remote_worker_accept";
export const RemoteWorkerStatusToolName = "exodus_remote_worker_status";
export const RemoteWorkerStopToolName = "exodus_remote_worker_stop";
export const EXODUS_DIRECT_TOOLS_HEADER = "x-exodus-direct-tools";

export type ToolExposureTier = "direct" | "deferred" | "forbidden";

export type PolicySessionKind = ExecutionCallerContext["kind"] | "native_thread" | "outside_client";

export type McpToolExposureMode = "deferred" | "catalog" | "direct" | "default";

export const EXODUS_TOOL_CATEGORIES = [
  "discovery",
  "persona_self_write",
  "bot_management",
  "worker_dispatch",
  "conversation_core",
  "conversation_history",
  "conversation_rich",
  "conversation_attachment",
  "appearance_and_environment",
  "project_orchestration",
  "project_repository",
  "project_pull_request",
  "project_issue",
  "project_preview",
  "project_device",
] as const;

export type ExodusToolCategory = (typeof EXODUS_TOOL_CATEGORIES)[number];

export interface ExodusToolExposureHints {
  /** Legacy non-Exodus threads receive these tools directly instead of behind tool_search. */
  readonly nativeDirect?: boolean;
  /** Whether ephemeral Workers are allowed to invoke this tool when otherwise permitted. */
  readonly allowEphemeralWorker?: boolean;
}

export class ExodusToolCategoryTag extends Context.Service<
  ExodusToolCategoryTag,
  ExodusToolCategory
>()("@exodus/server/access/tool-policy/toolExposurePolicy/ExodusToolCategoryTag") {}

export class ExodusToolExposureHintsTag extends Context.Service<
  ExodusToolExposureHintsTag,
  ExodusToolExposureHints
>()("@exodus/server/access/tool-policy/toolExposurePolicy/ExodusToolExposureHintsTag") {}

export interface ExodusToolRegistrationDescriptor {
  readonly name: string;
  readonly description?: string | undefined;
  readonly annotations: Context.Context<never>;
}

export interface ExodusToolCatalogEntry {
  readonly name: string;
  readonly description: string;
  readonly category: ExodusToolCategory;
  readonly nativeDirect: boolean;
  readonly allowEphemeralWorker: boolean;
}

export interface ExodusToolCatalog {
  readonly entries: ReadonlyArray<ExodusToolCatalogEntry>;
  readonly byName: ReadonlyMap<string, ExodusToolCatalogEntry>;
}

export class ToolCatalogValidationError extends Schema.TaggedError<
  ToolCatalogValidationError,
  { readonly brand: unique symbol }
>()("ToolCatalogValidationError", {
  code: Schema.Literals([
    "invalid_tool_id",
    "missing_category",
    "invalid_category",
    "duplicate_tool_id",
  ]),
  toolName: Schema.String,
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

export interface ToolExposureSessionContext {
  readonly kind: PolicySessionKind;
  readonly projectId: ProjectId | null;
  readonly isMainBot: boolean;
  readonly hasActiveProjectGrant: boolean;
  readonly deferredToolSearchEnabled: boolean;
  readonly allowedToolIds: ReadonlySet<string> | undefined;
  readonly failClosed?: boolean;
}

const VALID_EXODUS_TOOL_CATEGORIES: ReadonlySet<string> = new Set(EXODUS_TOOL_CATEGORIES);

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

export function isValidExodusToolCategory(value: unknown): value is ExodusToolCategory {
  return typeof value === "string" && VALID_EXODUS_TOOL_CATEGORIES.has(value);
}

export function readDeclaredExodusToolCategory(
  annotations: Context.Context<never>,
): ExodusToolCategory | undefined {
  const category = Context.getOrUndefined(annotations, ExodusToolCategoryTag);
  return isValidExodusToolCategory(category) ? category : undefined;
}

export function validateToolCatalogEntry(
  existingToolNames: ReadonlySet<string>,
  descriptor: ExodusToolRegistrationDescriptor,
): ExodusToolCatalogEntry {
  if (descriptor.name.trim().length === 0) {
    throw new ToolCatalogValidationError({
      code: "invalid_tool_id",
      toolName: descriptor.name,
      detail: "MCP tool registration requires a non-empty tool ID.",
    });
  }
  if (existingToolNames.has(descriptor.name)) {
    throw new ToolCatalogValidationError({
      code: "duplicate_tool_id",
      toolName: descriptor.name,
      detail: `Duplicate MCP tool ID "${descriptor.name}" is already registered.`,
    });
  }
  const declaredCategory: unknown = Context.getOrUndefined(
    descriptor.annotations,
    ExodusToolCategoryTag,
  );
  if (declaredCategory === undefined) {
    throw new ToolCatalogValidationError({
      code: "missing_category",
      toolName: descriptor.name,
      detail: `MCP tool "${descriptor.name}" is missing a required ExodusToolCategory annotation.`,
    });
  }
  if (!isValidExodusToolCategory(declaredCategory)) {
    throw new ToolCatalogValidationError({
      code: "invalid_category",
      toolName: descriptor.name,
      detail: `MCP tool "${descriptor.name}" declared invalid ExodusToolCategory "${String(declaredCategory)}".`,
    });
  }
  const hints = Context.getOrUndefined(descriptor.annotations, ExodusToolExposureHintsTag);
  return {
    name: descriptor.name,
    description: descriptor.description ?? "",
    category: declaredCategory,
    nativeDirect: hints?.nativeDirect === true,
    allowEphemeralWorker: hints?.allowEphemeralWorker ?? true,
  };
}

export function buildToolCatalog(
  descriptors: Iterable<ExodusToolRegistrationDescriptor>,
): ExodusToolCatalog {
  const seenNames = new Set<string>();
  const entries: Array<ExodusToolCatalogEntry> = [];
  const byName = new Map<string, ExodusToolCatalogEntry>();
  for (const descriptor of descriptors) {
    const entry = validateToolCatalogEntry(seenNames, descriptor);
    seenNames.add(entry.name);
    entries.push(entry);
    byName.set(entry.name, entry);
  }
  return { entries, byName };
}

const isToolCatalogValidationError = Schema.is(ToolCatalogValidationError);

export function validateToolCatalog(
  descriptors: Iterable<ExodusToolRegistrationDescriptor>,
): Effect.Effect<ExodusToolCatalog, ToolCatalogValidationError> {
  return Effect.try({
    try: () => buildToolCatalog(descriptors),
    catch: (error) =>
      isToolCatalogValidationError(error)
        ? error
        : new ToolCatalogValidationError({
            code: "invalid_tool_id",
            toolName: "",
            detail: error instanceof Error ? error.message : String(error),
          }),
  });
}

export function getCatalogToolCategory(
  catalog: ExodusToolCatalog,
  toolName: string,
): ExodusToolCategory | undefined {
  return catalog.byName.get(toolName)?.category;
}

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
    toolName === RemoteWorkspaceInspectToolName
  ) {
    return session.kind === "outside_client" ? "direct" : "forbidden";
  }
  if (toolName === HostsListToolName || toolName === RemoteWorkspaceReadToolName) {
    return PERSONA_BEARING_KINDS.has(session.kind) ? "direct" : "forbidden";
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
  if (toolName === ExtensionAssistantToolName || toolName === MatterToolName) {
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
  if (toolName === OrganizeDocumentsToolName) {
    return PERSONA_BEARING_KINDS.has(session.kind) && session.allowedToolIds !== undefined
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
